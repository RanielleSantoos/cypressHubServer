import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiAcceptedResponse, ApiBadRequestResponse, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorDto } from '../api-error';
import { RunCypressDto, ScheduleDto } from '../workspace/workspace.dto';
import { WorkspaceService } from '../workspace/workspace.service';

@ApiTags('Integração Cypress')
@ApiBadRequestResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({ type: ApiErrorDto })
@Controller('cypress/runs')
export class CypressRunsController {
  constructor(private readonly workspace: WorkspaceService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ type: ScheduleDto })
  @ApiServiceUnavailableResponse({ type: ApiErrorDto })
  run(@Body() input: RunCypressDto, @Req() request: { evologUserId?: string }): Promise<ScheduleDto> {
    return this.workspace.enqueueCypressRun(input, request.evologUserId);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ScheduleDto })
  get(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string): Promise<ScheduleDto> {
    return this.workspace.getCypressRun(id);
  }
}
