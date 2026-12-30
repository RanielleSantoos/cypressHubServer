import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, Recurrence, ReportDeliveryStatus, ReportDestination, ScheduleRunStatus } from '@prisma/client';
import { configuredRunEnvironment, evologIntegrationKey } from '../cypress/evolog-project';
import { PrismaService } from '../prisma.service';
import { CreateScheduleDto, CreateScreenDto, CreateTestDto, ExecutionPeriod, RunCypressDto, RunSummaryDto, ScheduleDto, ScreenDto, TestDto, WorkspaceDto } from './workspace.dto';

const screenFields = { id: true, name: true, route: true, sourceDirectory: true } as const;
const testFields = { id: true, name: true, screenId: true, specPath: true, specAvailable: true, caseCount: true } as const;
const byName = [{ name: 'asc' }, { id: 'asc' }] as const;
const scheduleFields = {
  id: true, startAt: true, recurrence: true, browser: true, workers: true, reportDestinations: true, screenId: true, testId: true,
  runEnvironment: true, runStatus: true, runStartedAt: true, runFinishedAt: true, runExitCode: true, runError: true,
  runSummary: true, reportJiraUrl: true, reportQaJiraUrl: true, reportEmailStatus: true, reportEmailError: true,
  reportPublishStatus: true, reportPublishError: true,
  reportJiraAttachmentStatus: true, reportJiraCommentStatus: true,
  screenTargets: { select: { screenId: true }, orderBy: { screenId: 'asc' } },
} as const satisfies Prisma.ScheduleSelect;

function toScheduleDto({ screenTargets, runSummary, ...schedule }: Prisma.ScheduleGetPayload<{ select: typeof scheduleFields }>): ScheduleDto {
  return { ...schedule, runSummary: runSummary as RunSummaryDto | null, screenIds: screenTargets.map(({ screenId }) => screenId) };
}

function executionScheduleWhere({ from, until, modulePrefix }: ExecutionPeriod): Prisma.ScheduleWhereInput {
  const range = { gte: from, lt: until };
  const where: Prisma.ScheduleWhereInput = {
    runStatus: { not: null },
    OR: [{ runStartedAt: range }, { runStartedAt: null, startAt: range }],
  };
  if (modulePrefix === undefined) return where;

  const prefix = modulePrefix?.replace(/[\\%_]/g, (character) => '\\' + character);
  const screen: Prisma.ScreenWhereInput = { sourceDirectory: prefix === undefined ? null : { startsWith: prefix } };
  const singleTargets: Prisma.ScheduleWhereInput[] = [
    { screen },
    { screenId: null, test: { screen } },
  ];
  if (prefix !== undefined) {
    singleTargets.push({ screenId: null, test: { screenId: null, specPath: { startsWith: prefix } } });
  }
  where.AND = [{ OR: [
    { screenTargets: { some: { screen } } },
    { screenTargets: { none: {} }, OR: singleTargets },
  ] }];
  return where;
}

@Injectable()
export class WorkspaceService {
  constructor(private readonly prisma: PrismaService) {}

  async get(projectId: string, period?: ExecutionPeriod): Promise<WorkspaceDto> {
    const workspace = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: {
        screens: { select: screenFields, orderBy: [...byName] },
        tests: { select: testFields, orderBy: [...byName] },
        schedules: {
          where: period && executionScheduleWhere(period),
          select: scheduleFields,
          orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!workspace) throw new NotFoundException('Projeto não encontrado.');
    return { ...workspace, schedules: workspace.schedules.map(toScheduleDto) };
  }

  async listScreens(projectId: string): Promise<ScreenDto[]> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { screens: { select: screenFields, orderBy: [...byName] } },
    });
    if (!project) throw new NotFoundException('Projeto não encontrado.');
    return project.screens;
  }

  async listScreenTests(projectId: string, screenId: string): Promise<TestDto[]> {
    const screen = await this.prisma.screen.findUnique({
      where: { projectId_id: { projectId, id: screenId } },
      select: { tests: { select: testFields, orderBy: [...byName] } },
    });
    if (!screen) throw new NotFoundException('Tela não encontrada neste projeto.');
    return screen.tests;
  }

  async createScreen(projectId: string, input: CreateScreenDto): Promise<ScreenDto> {
    await this.requireProject(projectId);
    return this.prisma.screen.create({ data: { projectId, ...input }, select: screenFields });
  }

  async createTest(projectId: string, input: CreateTestDto): Promise<TestDto> {
    await this.requireProject(projectId);
    await this.checkReferences(projectId, input.screenId);
    return this.writeWithReferences(() => this.prisma.testCase.create({
      data: { projectId, ...input },
      select: testFields,
    }));
  }

  async createSchedule(projectId: string, input: CreateScheduleDto, _user?: string): Promise<ScheduleDto> {
    const project = await this.requireProject(projectId);
    const { recurrence, startAt: requestedStart, ...target } = input;
    const startAt = new Date(requestedStart);
    if (!Number.isFinite(startAt.getTime()) || startAt.getTime() <= Date.now()) {
      throw new BadRequestException('Informe uma data futura.');
    }
    const environment = project.integrationKey === evologIntegrationKey && recurrence === Recurrence.ONCE
      && (target.screenIds || target.screenId || target.testId) ? configuredRunEnvironment() : undefined;
    return this.writeSchedule(projectId, target, startAt, recurrence, environment);
  }

  async enqueueCypressRun(input: RunCypressDto, _user?: string): Promise<ScheduleDto> {
    if (!input.screenIds && !input.screenId && !input.testId) {
      throw new BadRequestException('Selecione uma tela ou um teste do catálogo.');
    }
    const environment = configuredRunEnvironment();
    if (!environment) throw new ServiceUnavailableException('Configure o executor Cypress e o CYPRESS_RUN_ENV.');
    const project = await this.prisma.project.findUnique({
      where: { integrationKey: evologIntegrationKey }, select: { id: true },
    });
    if (!project) throw new NotFoundException('Projeto evologCypress indisponível. Aplique as migrations locais.');
    return this.writeSchedule(project.id, input, new Date(), Recurrence.ONCE, environment);
  }

  async getCypressRun(id: string): Promise<ScheduleDto> {
    const schedule = await this.prisma.schedule.findUnique({
      where: { id, project: { integrationKey: evologIntegrationKey }, runStatus: { not: null } }, select: scheduleFields,
    });
    if (!schedule) throw new NotFoundException('Execução do Cypress não encontrada.');
    return toScheduleDto(schedule);
  }

  private async writeSchedule(
    projectId: string, input: RunCypressDto, startAt: Date, recurrence: Recurrence, environment?: string,
  ): Promise<ScheduleDto> {
    const { screenIds, ...target } = input;
    if ([target.testId, target.screenId, screenIds].filter(Boolean).length > 1) {
      throw new BadRequestException('Escolha apenas um tipo de alvo.');
    }
    if (screenIds) {
      const screens = await this.prisma.screen.findMany({
        where: { projectId, id: { in: screenIds } },
        select: { sourceDirectory: true },
      });
      if (screens.length !== screenIds.length) throw new BadRequestException('As telas informadas devem pertencer ao projeto.');
      if (new Set(screens.map(({ sourceDirectory }) => sourceDirectory?.split('/')[2])).size > 1) {
        throw new BadRequestException('Selecione telas de um único módulo por agendamento.');
      }
    } else {
      await this.checkReferences(projectId, target.screenId, target.testId);
    }

    const publish = input.reportDestinations?.some((destination) => destination !== ReportDestination.EMAIL);
    if (environment && publish && !input.reportJiraUrl) {
      throw new BadRequestException('Informe o link do Jira do Dev para publicar o relatório.');
    }
    const data = {
      projectId, ...target, startAt, recurrence,
      ...(environment && {
        runEnvironment: environment,
        runStatus: ScheduleRunStatus.PENDING,
        reportEmailStatus: input.reportDestinations?.includes(ReportDestination.EMAIL) ? ReportDeliveryStatus.PENDING : null,
        reportPublishStatus: publish ? ReportDeliveryStatus.PENDING : null,
      }),
    };
    if (!screenIds) {
      return toScheduleDto(await this.writeWithReferences(() => this.prisma.schedule.create({ data, select: scheduleFields })));
    }

    return this.writeWithReferences(() => this.prisma.$transaction(async (tx) => {
      const schedule = await tx.schedule.create({ data, select: { id: true } });
      await tx.scheduleScreen.createMany({
        data: screenIds.map((screenId) => ({ projectId, screenId, scheduleId: schedule.id })),
      });
      return toScheduleDto(await tx.schedule.findUniqueOrThrow({ where: { id: schedule.id }, select: scheduleFields }));
    }));
  }

  async removeTest(projectId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Lock the referenced row so a concurrent schedule cannot appear before deletion.
      const [test] = await tx.$queryRaw<{ specPath: string | null }[]>`
        SELECT "specPath" FROM "TestCase" WHERE id = ${id}::uuid AND "projectId" = ${projectId}::uuid FOR UPDATE
      `;
      if (!test) throw new NotFoundException('Teste não encontrado neste projeto.');
      if (test.specPath) throw new ConflictException('O catálogo sincroniza este teste com o repositório Cypress.');
      const schedule = await tx.schedule.findFirst({ where: { projectId, testId: id }, select: { id: true } });
      if (schedule) {
        throw new ConflictException('Remova o agendamento deste teste antes de excluí-lo.');
      }
      await tx.testCase.delete({ where: { id } });
    });
  }

  async cancelRun(projectId: string, id: string, _user?: string): Promise<void> {
    const count = await this.prisma.$executeRaw`
      UPDATE "Schedule" SET "runStatus" = 'CANCELLED', "runFinishedAt" = NOW(), "runHeartbeatAt" = NULL,
        "reportEmailStatus" = CASE WHEN "reportEmailStatus" = 'PENDING' THEN 'SKIPPED' ELSE "reportEmailStatus" END,
        "reportPublishStatus" = CASE WHEN "reportPublishStatus" = 'PENDING' THEN 'SKIPPED' ELSE "reportPublishStatus" END
      WHERE id = ${id}::uuid AND "projectId" = ${projectId}::uuid AND "runStatus" = 'RUNNING'
    `;
    if (!count) throw new ConflictException('A execução não está mais em andamento. Atualize a lista.');
  }

  async removeSchedule(projectId: string, id: string, _user?: string): Promise<void> {
    const result = await this.prisma.schedule.deleteMany({
      where: {
        projectId, id,
        AND: [
          { OR: [{ runStatus: null }, { runStatus: ScheduleRunStatus.PENDING }] },
          { OR: [{ reportEmailStatus: null }, { reportEmailStatus: { not: ReportDeliveryStatus.SENDING } }] },
          { OR: [{ reportPublishStatus: null }, { reportPublishStatus: { not: ReportDeliveryStatus.SENDING } }] },
        ],
      },
    });
    if (result.count) return;
    const schedule = await this.prisma.schedule.findUnique({ where: { id, projectId }, select: { id: true } });
    if (!schedule) throw new NotFoundException('Agendamento não encontrado neste projeto.');
    throw new ConflictException('O agendamento já iniciou. Atualize a lista para verificar a execução.');
  }

  private async requireProject(id: string): Promise<{ integrationKey: string | null }> {
    const project = await this.prisma.project.findUnique({ where: { id }, select: { integrationKey: true } });
    if (!project) throw new NotFoundException('Projeto não encontrado.');
    return project;
  }

  private async checkReferences(projectId: string, screenId?: string | null, testId?: string | null): Promise<void> {
    if (screenId && !await this.prisma.screen.findUnique({ where: { id: screenId, projectId }, select: { id: true } })) {
      throw new BadRequestException('A tela informada deve pertencer ao projeto.');
    }
    if (testId && !await this.prisma.testCase.findUnique({ where: { id: testId, projectId }, select: { id: true } })) {
      throw new BadRequestException('O teste informado deve pertencer ao projeto.');
    }
  }

  private async writeWithReferences<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new ConflictException('O alvo deixou de existir. Atualize a lista e tente novamente.');
      }
      throw error;
    }
  }
}
