import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import driver, { type BindParameters } from 'oracledb';
import { configuredRunEnvironment, evologIntegrationKey } from '../cypress/evolog-project';
import { CreateScheduleDto, CreateScreenDto, CreateTestDto, ExecutionPeriod, RunCypressDto, ScheduleDto, ScreenDto, TestDto } from '../workspace/workspace.dto';
import { evologProject } from './catalog';
import { OracleDatabase, Query } from './database';

type StoredSchedule = {
  ID: string; START_MS: number; RECURRENCE: ScheduleDto['recurrence']; RUN_ENV: string | null;
  RUN_STATUS: ScheduleDto['runStatus']; STARTED_MS: number | null; FINISHED_MS: number | null;
  SETTINGS_JSON: string; RESULT_JSON: string | null; CANCELLED_MS: number | null;
};

export function scheduleDto(row: StoredSchedule): ScheduleDto {
  const settings = JSON.parse(row.SETTINGS_JSON);
  return {
    ...settings, workers: settings.workers ?? 1, id: row.ID, startAt: new Date(row.START_MS), recurrence: row.RECURRENCE,
    runEnvironment: row.RUN_ENV, runStatus: row.CANCELLED_MS != null ? 'CANCELLED' : row.RUN_STATUS,
    runStartedAt: row.STARTED_MS === null ? null : new Date(row.STARTED_MS),
    runFinishedAt: row.FINISHED_MS === null ? null : new Date(row.FINISHED_MS),
    runExitCode: null, runError: null, runSummary: null, reportEmailError: null, reportPublishError: null,
    reportJiraAttachmentStatus: null, reportJiraCommentStatus: null,
    ...JSON.parse(row.RESULT_JSON ?? '{}'),
    ...(row.CANCELLED_MS != null && {
      reportEmailStatus: settings.reportEmailStatus ? 'SKIPPED' : null,
      reportPublishStatus: settings.reportPublishStatus ? 'SKIPPED' : null,
    }),
  };
}

async function project(db: Query, projectId: string) {
  const [row] = await db.rows<{ INTEGRATION_KEY: string | null }>(
    'SELECT INTEGRATION_KEY FROM CH_PROJECT WHERE ID = :projectId', { projectId });
  if (!row) throw new NotFoundException('Projeto não encontrado.');
  return row;
}

function screens(db: Query, projectId: string) {
  return db.rows<ScreenDto>(`SELECT ID "id", NAME "name", ROUTE "route", SOURCE_DIRECTORY "sourceDirectory"
    FROM CH_SCREEN WHERE PROJECT_ID = :projectId ORDER BY NAME, ID`, { projectId });
}

export async function tests(db: Query, projectId: string, screenId?: string) {
  const rows = await db.rows<Omit<TestDto, 'specAvailable'> & { available: number }>(
    `SELECT ID "id", NAME "name", SCREEN_ID "screenId", SPEC_PATH "specPath", AVAILABLE "available", CASE_COUNT "caseCount"
     FROM CH_TEST WHERE PROJECT_ID = :projectId ${screenId ? 'AND SCREEN_ID = :screenId' : ''} ORDER BY NAME, ID`,
    screenId ? { projectId, screenId } : { projectId });
  return rows.map(({ available, ...row }) => ({ ...row, specAvailable: Boolean(available) }));
}

async function validateTargets(db: Query, projectId: string, input: RunCypressDto) {
  if ([input.screenId, input.screenIds, input.testId].filter(Boolean).length > 1) {
    throw new BadRequestException('Escolha apenas um tipo de alvo.');
  }
  if (input.testId) {
    const rows = await db.rows('SELECT ID FROM CH_TEST WHERE PROJECT_ID = :projectId AND ID = :id FOR UPDATE',
      { projectId, id: input.testId });
    if (!rows.length) throw new BadRequestException('O teste informado deve pertencer ao projeto.');
  }
  const ids = input.screenIds ?? (input.screenId ? [input.screenId] : []);
  if (!ids.length) return;
  const requested = new Set(ids);
  const selected = (await screens(db, projectId)).filter(row => requested.has(row.id));
  if (selected.length !== ids.length) throw new BadRequestException('As telas informadas devem pertencer ao projeto.');
  if (new Set(selected.map(row => row.sourceDirectory?.split('/')[2])).size > 1) {
    throw new BadRequestException('Selecione telas de um único módulo.');
  }
}

function executionRows(db: Query, projectId: string, period?: ExecutionPeriod): Promise<StoredSchedule[]> {
  const clauses = ['s.PROJECT_ID = :projectId', '(s.CANCELLED_MS IS NULL OR s.STARTED_MS IS NOT NULL)'];
  const binds: BindParameters = { projectId };
  if (period) {
    clauses.push('(s.RUN_STATUS IS NOT NULL OR s.CANCELLED_MS IS NOT NULL)',
      'COALESCE(s.STARTED_MS, s.START_MS) >= :fromMs', 'COALESCE(s.STARTED_MS, s.START_MS) < :untilMs');
    binds.fromMs = period.from.getTime();
    binds.untilMs = period.until.getTime();
    if (period.modulePrefix !== undefined) {
      const manual = period.modulePrefix === null;
      const screenMatch = manual ? 'sc.SOURCE_DIRECTORY IS NULL' : 'SUBSTR(sc.SOURCE_DIRECTORY, 1, LENGTH(:prefix)) = :prefix';
      const specMatch = manual ? '' : 'OR (t.SCREEN_ID IS NULL AND SUBSTR(t.SPEC_PATH, 1, LENGTH(:prefix)) = :prefix)';
      if (!manual) binds.prefix = period.modulePrefix;
      const targets = "JSON_TABLE(s.SETTINGS_JSON, '$.screenIds[*]' COLUMNS (SCREEN_ID VARCHAR2(36) PATH '$'))";
      clauses.push(`(
        EXISTS (SELECT 1 FROM CH_SCREEN sc
          WHERE sc.PROJECT_ID = s.PROJECT_ID AND ${screenMatch}
            AND sc.ID IN (SELECT target.SCREEN_ID FROM ${targets} target))
        OR (NOT EXISTS (SELECT 1 FROM ${targets} target) AND (
          EXISTS (SELECT 1 FROM CH_SCREEN sc
            WHERE sc.PROJECT_ID = s.PROJECT_ID AND ${screenMatch} AND sc.ID = s.SCREEN_ID)
          OR (s.SCREEN_ID IS NULL AND EXISTS (SELECT 1 FROM CH_TEST t
            WHERE t.PROJECT_ID = s.PROJECT_ID AND t.ID = s.TEST_ID
              AND (EXISTS (SELECT 1 FROM CH_SCREEN sc
                WHERE sc.PROJECT_ID = s.PROJECT_ID AND ${screenMatch} AND sc.ID = t.SCREEN_ID)
                ${specMatch})))
        ))
      )`);
    }
  }
  return db.rows<StoredSchedule>(`SELECT s.* FROM CH_SCHEDULE s WHERE ${clauses.join(' AND ')} ORDER BY s.START_MS, s.ID`, binds);
}

@Injectable()
export class OracleWorkspace {
  constructor(private readonly database: OracleDatabase) {}

  get(projectId: string, period?: ExecutionPeriod) {
    return this.database.transaction(async db => {
      await project(db, projectId);
      const rows = await executionRows(db, projectId, period);
      return { screens: await screens(db, projectId), tests: await tests(db, projectId), schedules: rows.map(scheduleDto) };
    });
  }

  listScreens(projectId: string) {
    return this.database.transaction(async db => {
      await project(db, projectId);
      return screens(db, projectId);
    });
  }

  listScreenTests(projectId: string, screenId: string) {
    return this.database.transaction(async db => {
      const rows = await db.rows('SELECT ID FROM CH_SCREEN WHERE PROJECT_ID = :projectId AND ID = :screenId', { projectId, screenId });
      if (!rows.length) throw new NotFoundException('Tela não encontrada neste projeto.');
      return tests(db, projectId, screenId);
    });
  }

  createScreen(projectId: string, input: CreateScreenDto) {
    return this.database.transaction(async db => {
      await project(db, projectId);
      const id = randomUUID();
      await db.write('INSERT INTO CH_SCREEN (ID, PROJECT_ID, NAME, ROUTE) VALUES (:id, :projectId, :title, :route)',
        { id, projectId, title: input.name, route: input.route });
      return { id, name: input.name, route: input.route, sourceDirectory: null };
    });
  }

  createTest(projectId: string, input: CreateTestDto) {
    return this.database.transaction(async db => {
      await project(db, projectId);
      await validateTargets(db, projectId, input);
      const id = randomUUID();
      const screenId = input.screenId ?? null;
      await db.write('INSERT INTO CH_TEST (ID, PROJECT_ID, NAME, SCREEN_ID) VALUES (:id, :projectId, :title, :screenId)',
        { id, projectId, title: input.name, screenId });
      return { id, name: input.name, screenId, specPath: null, specAvailable: true, caseCount: null };
    });
  }

  createSchedule(projectId: string, input: CreateScheduleDto, user?: string) {
    return this.database.transaction(async db => {
      const { INTEGRATION_KEY } = await project(db, projectId);
      const start = Date.parse(input.startAt);
      if (!Number.isFinite(start) || start <= Date.now()) throw new BadRequestException('Informe uma data futura.');
      const runnable = INTEGRATION_KEY === evologIntegrationKey && input.recurrence === 'ONCE'
        && Boolean(input.screenId || input.screenIds || input.testId);
      return this.save(db, projectId, input, user, start, input.recurrence, runnable);
    });
  }

  enqueueCypressRun(input: RunCypressDto, user?: string) {
    return this.database.transaction(async db => {
      if (!input.testId && !input.screenId && !input.screenIds) throw new BadRequestException('Selecione uma tela ou um teste.');
      return this.save(db, (await evologProject(db)).id, input, user, Date.now(), 'ONCE', true);
    });
  }

  private async save(db: Query, projectId: string, input: RunCypressDto, user: string | undefined,
    start: number, recurrence: ScheduleDto['recurrence'], runnable: boolean) {
    if (!user) throw new UnauthorizedException();
    await validateTargets(db, projectId, input);
    const environment = runnable ? configuredRunEnvironment() : null;
    if (runnable && !environment) throw new ServiceUnavailableException('Configure o executor Cypress.');
    const destinations = input.reportDestinations ?? [];
    const publish = destinations.some(destination => destination !== 'EMAIL');
    if (runnable && publish && !input.reportJiraUrl) throw new BadRequestException('Informe o link do Jira do Dev.');
    const settings = {
      screenId: input.screenId ?? null, screenIds: [...(input.screenIds ?? [])].sort(), testId: input.testId ?? null,
      browser: input.browser ?? 'CHROME', workers: input.workers ?? 1, reportDestinations: destinations,
      reportJiraUrl: input.reportJiraUrl ?? null, reportQaJiraUrl: input.reportQaJiraUrl ?? null,
      reportEmailStatus: runnable && destinations.includes('EMAIL') ? 'PENDING' : null,
      reportPublishStatus: runnable && publish ? 'PENDING' : null,
    };
    const id = randomUUID();
    await db.write(`INSERT INTO CH_SCHEDULE (ID, PROJECT_ID, CREATED_BY, CREATED_MS, START_MS, RECURRENCE,
      TEST_ID, SCREEN_ID, SETTINGS_JSON, RUN_ENV, RUN_STATUS)
      VALUES (:id, :projectId, :actor, :createdMs, :startMs, :frequency, :testId, :screenId, :settings, :env, :state)`,
      { id, projectId, actor: user, createdMs: Date.now(), startMs: start, frequency: recurrence,
        testId: settings.testId, screenId: settings.screenId, settings: { val: JSON.stringify(settings), type: driver.CLOB },
        env: environment ?? null, state: runnable ? 'PENDING' : null });
    const [row] = await db.rows<StoredSchedule>('SELECT * FROM CH_SCHEDULE WHERE ID = :id', { id });
    return scheduleDto(row);
  }

  getCypressRun(id: string) {
    return this.database.transaction(async db => {
      const [row] = await db.rows<StoredSchedule>(`SELECT * FROM CH_SCHEDULE WHERE ID = :id AND PROJECT_ID = :projectId
        AND (RUN_STATUS IS NOT NULL OR STARTED_MS IS NOT NULL)`, { id, projectId: (await evologProject(db)).id });
      if (!row) throw new NotFoundException('Execução do Cypress não encontrada.');
      return scheduleDto(row);
    });
  }

  cancelRun(projectId: string, id: string, user?: string) {
    return this.database.transaction(async db => {
      if (!user) throw new UnauthorizedException();
      const count = await db.write(`UPDATE CH_SCHEDULE SET CANCELLED_MS = :ms, CANCELLED_BY = :actor,
        FINISHED_MS = :ms, RUN_STATUS = NULL, HEARTBEAT_MS = NULL
        WHERE ID = :id AND PROJECT_ID = :projectId AND CANCELLED_MS IS NULL AND RUN_STATUS = 'RUNNING'`,
        { ms: Date.now(), actor: user, id, projectId });
      if (!count) throw new ConflictException('A execução não está mais em andamento. Atualize a lista.');
    });
  }

  removeSchedule(projectId: string, id: string, user?: string) {
    return this.database.transaction(async db => {
      if (!user) throw new UnauthorizedException();
      const count = await db.write(`UPDATE CH_SCHEDULE SET CANCELLED_MS = :ms, CANCELLED_BY = :actor
        WHERE ID = :id AND PROJECT_ID = :projectId AND CANCELLED_MS IS NULL AND (RUN_STATUS IS NULL OR RUN_STATUS = 'PENDING')`,
        { ms: Date.now(), actor: user, id, projectId });
      if (count) return;
      const rows = await db.rows('SELECT ID FROM CH_SCHEDULE WHERE ID = :id AND PROJECT_ID = :projectId AND CANCELLED_MS IS NULL',
        { id, projectId });
      if (!rows.length) throw new NotFoundException('Agendamento não encontrado.');
      throw new ConflictException('A execução já foi reservada ou concluída.');
    });
  }

  removeTest(projectId: string, id: string) {
    return this.database.transaction(async db => {
      const [test] = await db.rows<{ SPEC_PATH: string | null }>(
        'SELECT SPEC_PATH FROM CH_TEST WHERE ID = :id AND PROJECT_ID = :projectId FOR UPDATE', { id, projectId });
      if (!test) throw new NotFoundException('Teste não encontrado neste projeto.');
      if (test.SPEC_PATH) throw new ConflictException('Teste vinculado ao catálogo.');
      await db.write('DELETE FROM CH_TEST WHERE ID = :id AND PROJECT_ID = :projectId', { id, projectId });
    });
  }
}

