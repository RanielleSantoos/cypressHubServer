import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma, ReportDeliveryStatus, ReportDestination, ScheduleRunStatus } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CypressExecutor, CypressRunError, ReportIssues, RunnerConfig, runFailure } from './cypress-executor';
import { evologIntegrationKey, localCypressConfig, remoteCypressEnabled } from './evolog-project';
import { readMochawesomeSummary } from './mochawesome-summary';

import { recordProgress } from './run-progress';

const pollIntervalMs = 5_000;
const heartbeatTimeoutMs = 30_000;
const interruptedRun = 'Execução interrompida. O executor Cypress parou de responder.';

const targetFields = {
  id: true, projectId: true, browser: true, workers: true, testId: true, screenId: true, reportDestinations: true, reportJiraUrl: true,
  reportQaJiraUrl: true,
  screenTargets: { select: { screenId: true } },
} as const satisfies Prisma.ScheduleSelect;

type Target = Prisma.ScheduleGetPayload<{ select: typeof targetFields }>;

@Injectable()
export class LocalCypressRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(LocalCypressRunner.name);
  private readonly executor = new CypressExecutor();
  private timer?: NodeJS.Timeout;
  private polling?: Promise<void>;
  private active?: Promise<void>;
  private activeRun?: { id: string; controller: AbortController };

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    const config = remoteCypressEnabled() ? null : localCypressConfig();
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
    const run = this.activeRun;
    if (run) {
      const heartbeat = await this.prisma.schedule.updateMany({
        where: {
          id: run.id, runStatus: ScheduleRunStatus.RUNNING,
          runHeartbeatAt: { gt: new Date(now.getTime() - heartbeatTimeoutMs) },
        },
        data: { runHeartbeatAt: now },
      });
      if (!heartbeat.count) run.controller.abort();
    }
    await this.expireInterruptedRuns(now);
    if (!config || this.active) return;

    this.active = this.runNext(config)
      .catch(() => this.logger.error('Falha ao iniciar ou finalizar o agendamento local.'))
      .finally(() => {
        this.activeRun = undefined;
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

  async claimRemote(environment: string) {
    const schedule = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE "integrationKey" = ${evologIntegrationKey} FOR UPDATE`;
      const busy = await tx.schedule.findFirst({
        where: { project: { integrationKey: evologIntegrationKey }, runStatus: ScheduleRunStatus.RUNNING }, select: { id: true },
      });
      return busy ? null : this.claim(environment, tx);
    });
    if (!schedule) return null;

    const { id, browser, workers, reportDestinations, reportJiraUrl, reportQaJiraUrl } = schedule;
    try {
      return { id, browser, workers, reportDestinations, reportJiraUrl, reportQaJiraUrl, specs: await this.findSpecs(schedule), error: null };
    } catch (error) {
      return {
        id, browser, workers, reportDestinations, reportJiraUrl, reportQaJiraUrl, specs: [],
        error: error instanceof CypressRunError ? error.message : 'Falha ao consultar os specs do catálogo.',
      };
    }
  }

  async updateRemoteRun(id: string, environment: string, data: Prisma.ScheduleUpdateManyMutationInput): Promise<boolean> {
    const now = new Date();
    const result = await this.prisma.schedule.updateMany({
      where: {
        id, project: { integrationKey: evologIntegrationKey }, runEnvironment: environment,
        runStatus: ScheduleRunStatus.RUNNING, runHeartbeatAt: { gt: new Date(now.getTime() - heartbeatTimeoutMs) },
      },
      data,
    });
    return result.count === 1;
  }

  private async claim(environment: string, db: Prisma.TransactionClient): Promise<Target | null> {
    const pending = {
      runStatus: ScheduleRunStatus.PENDING,
      runEnvironment: environment,
      project: { integrationKey: evologIntegrationKey },
      startAt: { lte: new Date() },
    } satisfies Prisma.ScheduleWhereInput;

    const schedule = await db.schedule.findFirst({
      where: pending, orderBy: [{ startAt: 'asc' }, { id: 'asc' }], select: targetFields,
    });
    if (!schedule) return null;

    const startedAt = new Date();
    const claimed = await db.schedule.updateMany({
      where: { ...pending, id: schedule.id },
      data: { runStatus: ScheduleRunStatus.RUNNING, runStartedAt: startedAt, runHeartbeatAt: startedAt },
    });
    return claimed.count ? schedule : null;
  }

  private async runNext(config: RunnerConfig): Promise<void> {
    const schedule = await this.claim(config.environment, this.prisma);
    if (!schedule) return;
    const controller = new AbortController();
    this.activeRun = { id: schedule.id, controller };

    this.logger.log(`Iniciando Cypress para o agendamento ${schedule.id}.`);
    const emailRequested = schedule.reportDestinations.includes(ReportDestination.EMAIL);
    const issues = { dev: schedule.reportJiraUrl, qa: schedule.reportQaJiraUrl };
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
      const result = await this.executor.launch(config, schedule.browser, specs, schedule.workers, controller.signal,
        (percent) => recordProgress(schedule.id, percent));
      exitCode = result.exitCode;
      summary = result.summary;
      if (summary) reportRoot = result.root;
      error = runFailure(exitCode, summary);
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
    this.activeRun = undefined;
    if (error) this.logger.warn(`Agendamento ${schedule.id}: ${error}`);
    else this.logger.log(`Agendamento ${schedule.id} concluído.`);
    if (reportRoot && emailStatus === ReportDeliveryStatus.SENDING) {
      await this.deliverReport(schedule.id, reportRoot, config.environment, 'report:email', issues);
    }
    if (reportRoot && schedule.reportJiraUrl && publishStatus === ReportDeliveryStatus.SENDING) {
      await this.deliverReport(schedule.id, reportRoot, config.environment, 'report:publish', issues, [...publishFlags, schedule.reportJiraUrl]);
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

  private deliveryStatus(requested: boolean, ready: boolean): ReportDeliveryStatus | null {
    if (!requested) return null;
    return ready ? ReportDeliveryStatus.SENDING : ReportDeliveryStatus.SKIPPED;
  }

  private async deliverReport(
    scheduleId: string, root: string, environment: string, script: 'report:email' | 'report:publish',
    issues: ReportIssues, scriptArgs: string[] = [],
  ): Promise<void> {
    this.logger.log(`Executando npm run ${script} para o agendamento ${scheduleId}.`);
    const { error, jiraAttachmentStatus, jiraCommentStatus } =
      await this.executor.deliverReport(root, environment, script, scriptArgs, issues);
    const status = error ? ReportDeliveryStatus.FAILED : ReportDeliveryStatus.SENT;
    await this.prisma.schedule.update({
      where: { id: scheduleId },
      data: script === 'report:email'
        ? { reportEmailStatus: status, reportEmailError: error }
        : {
          reportPublishStatus: status, reportPublishError: error,
          reportJiraAttachmentStatus: jiraAttachmentStatus, reportJiraCommentStatus: jiraCommentStatus,
        },
    });
    if (error) this.logger.warn(`Agendamento ${scheduleId}: ${error}`);
    else this.logger.log(`${script} concluído para o agendamento ${scheduleId}.`);
  }

}
