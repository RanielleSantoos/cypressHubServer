import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma, ReportDeliveryStatus, ReportDestination, ScheduleBrowser, ScheduleRunStatus } from '@prisma/client';
import { spawn } from 'node:child_process';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { PrismaService } from '../prisma.service';
import { discoverSpecs } from './discover-specs';
import { evologIntegrationKey, localCypressConfig } from './evolog-project';
import { readMochawesomeSummary } from './mochawesome-summary';

const pollIntervalMs = 5_000;
const heartbeatTimeoutMs = 30_000;
const interruptedRun = 'Execução interrompida. O executor local parou de responder.';

const targetFields = {
  id: true, projectId: true, browser: true, testId: true, screenId: true, reportDestinations: true, reportJiraUrl: true,
  screenTargets: { select: { screenId: true } },
} as const satisfies Prisma.ScheduleSelect;

type Target = Prisma.ScheduleGetPayload<{ select: typeof targetFields }>;
type RunnerConfig = NonNullable<ReturnType<typeof localCypressConfig>>;

class CypressRunError extends Error {}

@Injectable()
export class LocalCypressRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(LocalCypressRunner.name);
  private timer?: NodeJS.Timeout;
  private polling?: Promise<void>;
  private active?: Promise<void>;
  private activeRunId?: string;

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    const config = localCypressConfig();
    await this.expireInterruptedRuns(new Date())
      .catch(() => this.logger.error('Falha ao verificar execuções interrompidas.'));
    this.timer = setInterval(() => {
      if (this.polling) return;
      this.polling = this.poll(config)
        .catch(() => this.logger.error('Falha ao consultar ou atualizar a fila local de agendamentos.'))
        .finally(() => { this.polling = undefined; });
    }, pollIntervalMs);
    this.timer.unref();
    if (config) this.logger.log(`Executor local habilitado. Ambiente Cypress: ${config.environment}.`);
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.polling;
    await this.active;
  }

  private async poll(config: RunnerConfig | null): Promise<void> {
    const now = new Date();
    if (this.activeRunId) {
      await this.prisma.schedule.updateMany({
        where: {
          id: this.activeRunId, runStatus: ScheduleRunStatus.RUNNING,
          runHeartbeatAt: { gt: new Date(now.getTime() - heartbeatTimeoutMs) },
        },
        data: { runHeartbeatAt: now },
      });
    }
    await this.expireInterruptedRuns(now);
    if (!config || this.active) return;

    this.active = this.runNext(config)
      .catch(() => this.logger.error('Falha ao iniciar ou finalizar o agendamento local.'))
      .finally(() => {
        this.activeRunId = undefined;
        this.active = undefined;
      });
  }

  private async expireInterruptedRuns(now: Date): Promise<void> {
    const expired = {
      runStatus: ScheduleRunStatus.RUNNING,
      OR: [{ runHeartbeatAt: null }, { runHeartbeatAt: { lte: new Date(now.getTime() - heartbeatTimeoutMs) } }],
    } satisfies Prisma.ScheduleWhereInput;
    const schedules = await this.prisma.schedule.findMany({
      where: expired, select: { id: true, reportEmailStatus: true, reportPublishStatus: true },
    });
    for (const schedule of schedules) {
      const result = await this.prisma.schedule.updateMany({
        where: { ...expired, id: schedule.id },
        data: {
          runStatus: ScheduleRunStatus.FAILED,
          runFinishedAt: now, runHeartbeatAt: null, runError: interruptedRun,
          ...(schedule.reportEmailStatus === ReportDeliveryStatus.PENDING && {
            reportEmailStatus: ReportDeliveryStatus.SKIPPED, reportEmailError: interruptedRun,
          }),
          ...(schedule.reportPublishStatus === ReportDeliveryStatus.PENDING && {
            reportPublishStatus: ReportDeliveryStatus.SKIPPED, reportPublishError: interruptedRun,
          }),
        },
      });
      if (result.count) this.logger.warn(`Agendamento ${schedule.id}: ${interruptedRun}`);
    }
  }

  private async runNext(config: RunnerConfig): Promise<void> {
    const pending = {
      runStatus: ScheduleRunStatus.PENDING,
      runEnvironment: config.environment,
      project: { integrationKey: evologIntegrationKey },
      startAt: { lte: new Date() },
    } satisfies Prisma.ScheduleWhereInput;

    const schedule = await this.prisma.schedule.findFirst({
      where: pending, orderBy: [{ startAt: 'asc' }, { id: 'asc' }], select: targetFields,
    });
    if (!schedule) return;

    const startedAt = new Date();
    const claimed = await this.prisma.schedule.updateMany({
      where: { ...pending, id: schedule.id },
      data: { runStatus: ScheduleRunStatus.RUNNING, runStartedAt: startedAt, runHeartbeatAt: startedAt },
    });
    if (!claimed.count) return;
    this.activeRunId = schedule.id;

    this.logger.log(`Iniciando Cypress para o agendamento ${schedule.id}.`);
    const emailRequested = schedule.reportDestinations.includes(ReportDestination.EMAIL);
    const publishFlags = [
      ...(schedule.reportDestinations.includes(ReportDestination.JIRA) ? ['--jira'] : []),
      ...(schedule.reportDestinations.includes(ReportDestination.CONFLUENCE) ? ['--confluence'] : []),
    ];
    const publishRequested = publishFlags.length > 0;
    let reportRoot: string | null = null;
    let summary: Awaited<ReturnType<typeof readMochawesomeSummary>> = null;
    let exitCode: number | null = null;
    let error: string | null = null;
    try {
      const specs = await this.findSpecs(schedule);
      const result = await this.launch(config, schedule.browser, specs);
      exitCode = result.exitCode;
      summary = result.summary;
      if (summary) reportRoot = result.root;
      if (exitCode !== 0) {
        error = summary?.failures[0]?.message ?? (summary?.failed
          ? `${summary.failed} teste(s) falharam. O relatório não detalhou a causa.`
          : 'O Cypress encerrou com erro sem registrar a causa no relatório.');
      }
    } catch (cause) {
      error = cause instanceof CypressRunError ? cause.message : 'Falha ao preparar a execução local do Cypress.';
    }

    const emailStatus = this.deliveryStatus(emailRequested, Boolean(reportRoot));
    const publishStatus = this.deliveryStatus(publishRequested, Boolean(reportRoot && schedule.reportJiraUrl));
    const missingReport = 'A execução não gerou um novo relatório para enviar.';
    const finishedAt = new Date();
    const finished = await this.prisma.schedule.updateMany({
      where: {
        id: schedule.id, runStatus: ScheduleRunStatus.RUNNING,
        runHeartbeatAt: { gt: new Date(finishedAt.getTime() - heartbeatTimeoutMs) },
      },
      data: {
        runStatus: error ? ScheduleRunStatus.FAILED : ScheduleRunStatus.PASSED,
        runFinishedAt: finishedAt, runHeartbeatAt: null, runExitCode: exitCode, runError: error,
        runSummary: summary ?? Prisma.DbNull,
        reportEmailStatus: emailStatus,
        reportEmailError: emailStatus === ReportDeliveryStatus.SKIPPED ? missingReport : null,
        reportPublishStatus: publishStatus,
        reportPublishError: publishStatus === ReportDeliveryStatus.SKIPPED
          ? reportRoot ? 'O agendamento não tem um link da tarefa do Jira.' : missingReport : null,
      },
    });
    if (!finished.count) return;
    this.activeRunId = undefined;
    if (error) this.logger.warn(`Agendamento ${schedule.id}: ${error}`);
    else this.logger.log(`Agendamento ${schedule.id} concluído.`);
    if (reportRoot && emailStatus === ReportDeliveryStatus.SENDING) {
      await this.deliverReport(schedule.id, reportRoot, config.environment, 'report:email');
    }
    if (reportRoot && schedule.reportJiraUrl && publishStatus === ReportDeliveryStatus.SENDING) {
      await this.deliverReport(schedule.id, reportRoot, config.environment, 'report:publish', [...publishFlags, schedule.reportJiraUrl]);
    }
  }

  private async findSpecs(schedule: Target): Promise<string[]> {
    const screenIds = schedule.screenId ? [schedule.screenId] : schedule.screenTargets.map(({ screenId }) => screenId);
    if (!schedule.testId && !screenIds.length) throw new CypressRunError('Selecione uma tela ou um teste do catálogo.');

    const tests = await this.prisma.testCase.findMany({
      where: {
        projectId: schedule.projectId, specAvailable: true, specPath: { not: null },
        ...(schedule.testId ? { id: schedule.testId } : { screenId: { in: screenIds } }),
      },
      orderBy: { specPath: 'asc' },
      select: { specPath: true, screenId: true },
    });
    const screensWithSpecs = new Set(tests.map(({ screenId }) => screenId));
    if (!tests.length || screenIds.some((id) => !screensWithSpecs.has(id))) {
      throw new CypressRunError('Há alvos sem specs disponíveis. Sincronize o catálogo antes de agendar novamente.');
    }
    return tests.flatMap(({ specPath }) => specPath === null ? [] : [specPath]);
  }

  private async launch(config: RunnerConfig, browser: ScheduleBrowser, specs: string[]) {
    const root = await realpath(config.root).catch(() => null);
    if (!root) throw new CypressRunError('Não foi possível acessar CYPRESS_PROJECT_DIR.');
    const e2e = join(root, 'cypress', 'e2e');
    const cli = join(root, 'node_modules', 'cypress', 'bin', 'cypress');
    if (await realpath(e2e).catch(() => null) !== e2e) {
      throw new CypressRunError('Não foi possível ler a pasta cypress/e2e do evologCypress.');
    }
    await access(cli).catch(() => { throw new CypressRunError('Instale as dependências do evologCypress com npm ci.'); });

    const available = new Set((await discoverSpecs(root)).map(({ path }) => path));
    // Cypress treats --spec as a comma-separated list of glob patterns.
    if (specs.some((spec) => !available.has(spec) || /[,\\*?\[\]{}()!]/.test(spec))) {
      throw new CypressRunError('Um spec foi movido ou tem um nome incompatível. Confira os arquivos e sincronize o catálogo.');
    }

    const reportPath = join(root, 'cypress', 'reports', 'index.json');
    const previousReport = await this.reportVersion(reportPath);
    const args = [cli, 'run', '--posix-exit-codes', '--browser', browser.toLowerCase(), '--spec', specs.join(',')];
    const exitCode = await this.childProcess(process.execPath, args, root, config.environment, 'Cypress');
    const currentReport = await this.reportVersion(reportPath);
    const summary = currentReport && currentReport !== previousReport
      ? await readMochawesomeSummary(reportPath).catch(() => null) : null;
    return { root, exitCode, summary };
  }

  private async reportVersion(path: string): Promise<string | null> {
    const report = await stat(path).catch(() => null);
    return report?.isFile() && report.size > 0 ? `${report.mtimeMs}:${report.ctimeMs}:${report.size}` : null;
  }

  private deliveryStatus(requested: boolean, ready: boolean): ReportDeliveryStatus | null {
    if (!requested) return null;
    return ready ? ReportDeliveryStatus.SENDING : ReportDeliveryStatus.SKIPPED;
  }

  private async deliverReport(
    scheduleId: string, root: string, environment: string, script: 'report:email' | 'report:publish', scriptArgs: string[] = [],
  ): Promise<void> {
    this.logger.log(`Executando npm run ${script} para o agendamento ${scheduleId}.`);
    const windows = process.platform === 'win32';
    const command = windows ? process.execPath : 'npm';
    const args = windows ? [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : [];
    args.push('run', script);
    if (scriptArgs.length) args.push('--', ...scriptArgs);
    let error: string | null = null;
    try {
      const code = await this.childProcess(command, args, root, environment, script);
      if (code !== 0) error = `${script} terminou com código ${code}. Os detalhes do envio estão no log da API.`;
    } catch (cause) {
      error = cause instanceof CypressRunError ? cause.message : `Falha ao executar ${script}.`;
    }
    const status = error ? ReportDeliveryStatus.FAILED : ReportDeliveryStatus.SENT;
    await this.prisma.schedule.update({
      where: { id: scheduleId },
      data: script === 'report:email'
        ? { reportEmailStatus: status, reportEmailError: error }
        : { reportPublishStatus: status, reportPublishError: error },
    });
    if (error) this.logger.warn(`Agendamento ${scheduleId}: ${error}`);
    else this.logger.log(`${script} concluído para o agendamento ${scheduleId}.`);
  }

  private childProcess(command: string, args: string[], root: string, environment: string, label: string): Promise<number> {
    // The IDE can set ELECTRON_RUN_AS_NODE, which prevents Cypress from starting Electron.
    const excludedEnv = new Set(['DATABASE_URL', 'ELECTRON_RUN_AS_NODE', 'ENVIRONMENT', 'PATH']);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !excludedEnv.has(name.toUpperCase())));
    env.ENVIRONMENT = environment;
    const path = Object.entries(process.env).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
    env.PATH = path ? `${dirname(process.execPath)}${delimiter}${path}` : dirname(process.execPath);
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: root, env, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'],
      });
      child.once('error', () => reject(new CypressRunError(`Não foi possível iniciar ${label}.`)));
      child.once('close', (code) => {
        if (code === null) reject(new CypressRunError(`O processo ${label} foi interrompido.`));
        else resolve(code);
      });
    });
  }
}
