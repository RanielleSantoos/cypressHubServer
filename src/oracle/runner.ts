import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import driver from 'oracledb';
import type { AgentJob } from '../cypress/cypress-agent-protocol';
import { evologProject } from './catalog';
import { OracleDatabase } from './database';
import { scheduleDto, tests } from './workspace';

const leaseMs = 30000;
const active = `ID = :id AND RUN_ENV = :env AND RUN_STATUS = 'RUNNING' AND HEARTBEAT_MS > :cutoff`;

@Injectable()
export class OracleRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private pending?: Promise<void>;
  private readonly logger = new Logger(OracleRunner.name);

  constructor(private readonly database: OracleDatabase) {}

  async onApplicationBootstrap() {
    await this.expire();
    this.timer = setInterval(() => {
      if (this.pending) return;
      this.pending = this.expire().catch(() => this.logger.error('Falha ao verificar execuções interrompidas.'))
        .finally(() => { this.pending = undefined; });
    }, 5000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.pending;
  }

  private expire() {
    return this.database.transaction(async db => {
      const now = Date.now();
      const stale = `RUN_STATUS = 'RUNNING' AND (HEARTBEAT_MS IS NULL OR HEARTBEAT_MS <= :cutoff)`;
      const rows = await db.rows<{ ID: string; SETTINGS_JSON: string }>(
        `SELECT ID, SETTINGS_JSON FROM CH_SCHEDULE WHERE ${stale} FOR UPDATE`, { cutoff: now - leaseMs });
      for (const row of rows) {
        const settings = JSON.parse(row.SETTINGS_JSON);
        const runError = 'Execução interrompida. O executor Cypress parou de responder.';
        const result = {
          runError,
          ...(settings.reportEmailStatus && { reportEmailStatus: 'SKIPPED', reportEmailError: runError }),
          ...(settings.reportPublishStatus && { reportPublishStatus: 'SKIPPED', reportPublishError: runError }),
        };
        await db.write(`UPDATE CH_SCHEDULE SET RUN_STATUS = 'FAILED', FINISHED_MS = :ms,
          HEARTBEAT_MS = NULL, RESULT_JSON = :result WHERE ID = :id AND ${stale}`,
          { ms: now, result: JSON.stringify(result), id: row.ID, cutoff: now - leaseMs });
      }
    });
  }

  claimRemote(environment: string): Promise<AgentJob | null> {
    return this.database.transaction(async db => {
      // Serializa reservas do mesmo projeto entre instâncias da API.
      const { id: projectId } = await evologProject(db, true);
      const busy = await db.rows("SELECT ID FROM CH_SCHEDULE WHERE PROJECT_ID = :projectId AND RUN_STATUS = 'RUNNING'",
        { projectId });
      if (busy.length) return null;
      const [row] = await db.rows<Parameters<typeof scheduleDto>[0]>(
        `SELECT * FROM (SELECT * FROM CH_SCHEDULE WHERE PROJECT_ID = :projectId AND RUN_ENV = :env
          AND RUN_STATUS = 'PENDING' AND CANCELLED_MS IS NULL AND START_MS <= :ms ORDER BY START_MS, ID)
          WHERE ROWNUM = 1`, { projectId, env: environment, ms: Date.now() });
      if (!row) return null;
      const { id, browser, workers, screenId, screenIds, testId, reportDestinations, reportJiraUrl, reportQaJiraUrl } = scheduleDto(row);
      const targets = new Set(screenId ? [screenId] : screenIds);
      const selected = (await tests(db, projectId)).filter(test => test.specAvailable && test.specPath
        && (testId ? test.id === testId : test.screenId && targets.has(test.screenId)));
      const covered = new Set(selected.map(test => test.screenId));
      const missing = !selected.length || [...targets].some(target => !covered.has(target));
      const claimed = await db.write(`UPDATE CH_SCHEDULE SET RUN_STATUS = 'RUNNING', STARTED_MS = :ms, HEARTBEAT_MS = :ms
        WHERE ID = :id AND CANCELLED_MS IS NULL AND RUN_STATUS = 'PENDING'`, { ms: Date.now(), id });
      if (!claimed) return null;
      return {
        id, browser, workers, reportDestinations, reportJiraUrl, reportQaJiraUrl,
        specs: missing ? [] : selected.map(test => test.specPath!).sort(),
        error: missing ? 'Há alvos sem specs disponíveis. Sincronize o catálogo.' : null,
      };
    });
  }

  updateRemoteRun(id: string, environment: string, data: Prisma.ScheduleUpdateManyMutationInput) {
    return this.database.transaction(async db => {
      const now = Date.now();
      const binds = { id, env: environment, cutoff: now - leaseMs, ms: now };
      if (data.runHeartbeatAt instanceof Date) {
        return (await db.write(`UPDATE CH_SCHEDULE SET HEARTBEAT_MS = :ms WHERE ${active}`, binds)) === 1;
      }
      const { runStatus, runFinishedAt, runHeartbeatAt, runSummary, ...fields } = data;
      if (runStatus !== 'FAILED' && runStatus !== 'PASSED') throw new Error('Resultado inválido.');
      const result = JSON.stringify({ ...fields, runSummary: runSummary === Prisma.DbNull ? null : runSummary });
      return (await db.write(`UPDATE CH_SCHEDULE SET RUN_STATUS = :state, FINISHED_MS = :ms,
        HEARTBEAT_MS = NULL, RESULT_JSON = :result WHERE ${active}`,
        { ...binds, state: runStatus, result: { val: result, type: driver.CLOB } })) === 1;
    });
  }
}

