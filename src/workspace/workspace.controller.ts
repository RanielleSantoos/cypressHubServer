import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBadRequestResponse, ApiConflictResponse, ApiCreatedResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import { ApiErrorDto } from '../api-error';
import { CreateScheduleDto, CreateScreenDto, CreateTestDto, ExecutionPeriod, ExecutionQueryDto, ScheduleDto, ScreenDto, TestDto, WorkspaceDto } from './workspace.dto';
import { progressFor } from '../cypress/run-progress';
import { WorkspaceService } from './workspace.service';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Área de trabalho')
@ApiParam({ name: 'projectId', format: 'uuid' })
@ApiBadRequestResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({ type: ApiErrorDto })
@Controller('projects/:projectId/workspace')
export class WorkspaceController {
  constructor(private readonly workspace: WorkspaceService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: WorkspaceDto })
  get(@Param('projectId', uuid) projectId: string): Promise<WorkspaceDto> {
    return this.getWithProgress(projectId);
  }

  @Get('executions')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: WorkspaceDto })
  executions(@Param('projectId', uuid) projectId: string, @Query() query: ExecutionQueryDto): Promise<WorkspaceDto> {
    const from = new Date(query.from);
    const until = new Date(query.until);
    if (!(from < until)) throw new BadRequestException('Informe um intervalo de execução válido.');
    const modulePrefix = query.moduleId === 'manual' ? null
      : query.moduleId ? 'cypress/e2e/' + query.moduleId.slice('folder:'.length) + '/' : undefined;
    return this.getWithProgress(projectId, { from, until, modulePrefix });
  }

  private async getWithProgress(projectId: string, period?: ExecutionPeriod): Promise<WorkspaceDto> {
    const workspace = await this.workspace.get(projectId, period);
    for (const schedule of workspace.schedules) {
      if (schedule.runStatus === 'RUNNING') schedule.runProgress = progressFor(schedule.id);
    }
    return workspace;
  }

  @Get('screens')
  @ApiOkResponse({ type: [ScreenDto] })
  listScreens(@Param('projectId', uuid) projectId: string): Promise<ScreenDto[]> {
    return this.workspace.listScreens(projectId);
  }

  @Get('screens/:screenId/tests')
  @ApiParam({ name: 'screenId', format: 'uuid' })
  @ApiOkResponse({ type: [TestDto] })
  listScreenTests(@Param('projectId', uuid) projectId: string, @Param('screenId', uuid) screenId: string): Promise<TestDto[]> {
    return this.workspace.listScreenTests(projectId, screenId);
  }

  @Post('screens')
  @ApiCreatedResponse({ type: ScreenDto })
  createScreen(@Param('projectId', uuid) projectId: string, @Body() input: CreateScreenDto): Promise<ScreenDto> {
    return this.workspace.createScreen(projectId, input);
  }

  @Post('tests')
  @ApiCreatedResponse({ type: TestDto })
  createTest(@Param('projectId', uuid) projectId: string, @Body() input: CreateTestDto): Promise<TestDto> {
    return this.workspace.createTest(projectId, input);
  }

  @Post('schedules')
  @ApiCreatedResponse({ type: ScheduleDto })
  createSchedule(@Param('projectId', uuid) projectId: string, @Body() input: CreateScheduleDto,
    @Req() request: { evologUserId?: string }): Promise<ScheduleDto> {
    return this.workspace.createSchedule(projectId, input, request.evologUserId);
  }

  @Delete('tests/:id')
  @HttpCode(204)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ type: ApiErrorDto })
  removeTest(@Param('projectId', uuid) projectId: string, @Param('id', uuid) id: string): Promise<void> {
    return this.workspace.removeTest(projectId, id);
  }

  @Post('schedules/:id/cancel')
  @HttpCode(204)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse()
  @ApiConflictResponse({ type: ApiErrorDto })
  cancelRun(@Param('projectId', uuid) projectId: string, @Param('id', uuid) id: string,
    @Req() request: { evologUserId?: string }): Promise<void> {
    return this.workspace.cancelRun(projectId, id, request.evologUserId);
  }

  @Delete('schedules/:id')
  @HttpCode(204)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse()
  removeSchedule(@Param('projectId', uuid) projectId: string, @Param('id', uuid) id: string,
    @Req() request: { evologUserId?: string }): Promise<void> {
    return this.workspace.removeSchedule(projectId, id, request.evologUserId);
  }
}
