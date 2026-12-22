import {
  BadRequestException, Body, CanActivate, ConflictException, Controller, ExecutionContext, ForbiddenException, Get, HttpCode,
  NotFoundException, Param, ParseUUIDPipe, PayloadTooLargeException, Post, Req, UnauthorizedException, UnsupportedMediaTypeException, UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Prisma, ScheduleRunStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsBoolean, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { dirname, resolve } from 'node:path';
import type { AgentDeliveryStatus, AgentJob, AgentResult } from './cypress-agent-protocol';
import { agentReportsDirectory, decodeReportPath, isInside, maxPdfBytes } from './cypress-reports-files';
import { CatalogDto, CypressCatalogService } from './cypress.controller';
import { describeSpec } from './discover-specs';
import { configuredRunEnvironment, remoteCypressEnabled } from './evolog-project';
import { recordProgress } from './run-progress';
import { LocalCypressRunner } from './local-cypress-runner';
import { WithoutHubSession } from '../auth/auth.guard';

class SpecCaseDto {
  @IsString() @MaxLength(2000) name!: string;
  @IsString() @MaxLength(4000) suite!: string;
  @IsInt() @Min(1) line!: number;
  @IsBoolean() dynamic!: boolean;
}

class SpecListDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => SpecCaseDto) cases!: SpecCaseDto[];
}

class AgentCatalogDto {
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => SpecListDto)
  caseLists?: SpecListDto[];


  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(1000, { each: true })
  @Matches(/^cypress\/e2e\/(?:[^.\/\\:\x00-\x1f][^\/\\:\x00-\x1f]*\/)*[^.\/\\:\x00-\x1f][^\/\\:\x00-\x1f]*\.cy\.(?:js|jsx|ts|tsx)$/i, { each: true })
  specs!: string[];

  @IsOptional()
  @IsArray()
  caseCounts?: (number | null)[];
}

class HeartbeatDto {
  @IsOptional() @IsInt() @Min(0) @Max(99)
  progress?: number;
}

class FailureDto {
  @IsString() @MaxLength(300) name!: string;
  @IsString() @MaxLength(300) message!: string;
}

class SummaryDto {
  @IsInt() @Min(0) passed!: number;
  @IsInt() @Min(0) failed!: number;
  @IsInt() @Min(0) notRun!: number;
  @IsArray() @ValidateNested({ each: true }) @Type(() => FailureDto) failures!: FailureDto[];
  @IsArray() @IsString({ each: true }) @MaxLength(300, { each: true }) notRunTests!: string[];
}

const deliveryStatuses = ['SENT', 'FAILED', 'SKIPPED'];

class AgentResultDto implements AgentResult {
  @IsOptional() @IsInt() @Min(0) @Max(2147483647) exitCode!: number | null;
  @IsOptional() @IsString() @MaxLength(300) error!: string | null;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => SummaryDto) summary!: SummaryDto | null;
  @IsOptional() @IsIn(deliveryStatuses) emailStatus!: AgentDeliveryStatus | null;
  @IsOptional() @IsString() @MaxLength(300) emailError!: string | null;
  @IsOptional() @IsIn(deliveryStatuses) publishStatus!: AgentDeliveryStatus | null;
  @IsOptional() @IsString() @MaxLength(300) publishError!: string | null;
  @IsOptional() @IsIn(deliveryStatuses) jiraAttachmentStatus?: AgentDeliveryStatus | null;
  @IsOptional() @IsIn(deliveryStatuses) jiraCommentStatus?: AgentDeliveryStatus | null;
}

const uuid = new ParseUUIDPipe({ version: '4' });

class CypressAgentGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const environment = configuredRunEnvironment();
    if (!remoteCypressEnabled() || !environment) throw new NotFoundException();
    const { headers } = context.switchToHttp().getRequest<IncomingMessage>();
    const expected = Buffer.from('Bearer ' + process.env.CYPRESS_AGENT_TOKEN!.trim());
    const received = Buffer.from(headers.authorization ?? '');
    if (received.length !== expected.length || !timingSafeEqual(expected, received)) throw new UnauthorizedException();
    if (headers['x-cypress-environment'] !== environment) throw new ForbiddenException('O ambiente do agente difere do ambiente do Hub.');
    return true;
  }
}

@ApiExcludeController()
@WithoutHubSession()
@UseGuards(CypressAgentGuard)
@Controller('cypress/agent')
export class CypressAgentController {
  constructor(private readonly runner: LocalCypressRunner, private readonly catalog: CypressCatalogService) {}

  @Get('catalog')
  catalogRequest(): { requested: boolean } {
    return { requested: this.catalog.acknowledgeRemoteSync() };
  }

  @Post('catalog')
  @HttpCode(200)
  saveCatalog(@Body() input: AgentCatalogDto): Promise<CatalogDto> {
    const { specs, caseCounts, caseLists } = input;
    if (caseLists && (caseLists.length !== specs.length || caseLists.some(list => !Array.isArray(list?.cases)))) {
      throw new BadRequestException('Envie uma lista de casos para cada spec.');
    }
    if (caseCounts && (caseCounts.length !== specs.length || caseCounts.some((count) =>
      count !== null && (!Number.isInteger(count) || count < 0 || count > 2147483647)))) {
      throw new BadRequestException('Envie uma contagem válida para cada spec do catálogo.');
    }
    return this.catalog.saveSpecs(specs.map((path, index) => ({
      ...describeSpec(path),
      cases: caseLists?.[index].cases,
      caseCount: caseCounts?.[index],
    })));
  }

  @Post('claim')
  @HttpCode(200)
  async claim(): Promise<{ job: AgentJob | null }> {
    return { job: await this.runner.claimRemote(configuredRunEnvironment()!) };
  }

  @Post('runs/:id/heartbeat')
  @HttpCode(204)
  async heartbeat(@Param('id', uuid) id: string, @Body() input: HeartbeatDto): Promise<void> {
    await this.assertActive(id);
    if (input?.progress != null) recordProgress(id, input.progress);
  }

  @Post('runs/:id/finish')
  @HttpCode(204)
  async finish(
    @Param('id', uuid) id: string, @Body() input: AgentResultDto,
  ): Promise<void> {
    if ((input.exitCode !== 0 && !input.error) || (input.exitCode === 0 && input.error)) {
      throw new BadRequestException('Resultado Cypress inválido.');
    }
    const updated = await this.runner.updateRemoteRun(id, configuredRunEnvironment()!, {
      runStatus: input.error ? ScheduleRunStatus.FAILED : ScheduleRunStatus.PASSED,
      runFinishedAt: new Date(), runHeartbeatAt: null, runExitCode: input.exitCode ?? null, runError: input.error ?? null,
      runSummary: input.summary ? { ...input.summary, failures: input.summary.failures.map(({ name, message }) => ({ name, message })) } : Prisma.DbNull,
      reportEmailStatus: input.emailStatus ?? null, reportEmailError: input.emailError ?? null,
      reportPublishStatus: input.publishStatus ?? null, reportPublishError: input.publishError ?? null,
      reportJiraAttachmentStatus: input.jiraAttachmentStatus ?? null,
      reportJiraCommentStatus: input.jiraCommentStatus ?? null,
    });
    if (!updated) throw new ConflictException('A execução não está mais reservada.');
  }

  @Post('runs/:id/reports/:report')
  @HttpCode(204)
  async uploadPdf(
    @Param('id', uuid) id: string, @Param('report') report: string, @Req() request: IncomingMessage,
  ): Promise<void> {
    const name = decodeReportPath(report);
    if (!name || name.length > 1000) throw new BadRequestException('Caminho do relatório inválido.');
    if (request.headers['content-type'] !== 'application/pdf') throw new UnsupportedMediaTypeException();
    const length = Number(request.headers['content-length']);
    if (!Number.isSafeInteger(length) || length < 5) throw new BadRequestException('Tamanho do PDF inválido.');
    if (length > maxPdfBytes) throw new PayloadTooLargeException();
    await this.assertActive(id);

    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of request) {
      received += chunk.length;
      if (received > length) throw new PayloadTooLargeException();
      chunks.push(chunk);
    }
    const content = Buffer.concat(chunks);
    if (received !== length || content.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new BadRequestException('O arquivo não é um PDF válido.');
    }
    const storage = agentReportsDirectory();
    await mkdir(storage, { recursive: true });
    const root = await realpath(storage);
    const target = resolve(root, id, ...name.split('/'));
    const directory = dirname(target);
    if (!isInside(root, target)) throw new BadRequestException('Caminho do relatório inválido.');
    await mkdir(directory, { recursive: true });
    if (await realpath(directory) !== directory) throw new BadRequestException('Caminho do relatório inválido.');
    const temp = resolve(directory, '.' + randomUUID());
    try {
      await writeFile(temp, content, { flag: 'wx' });
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }

  private async assertActive(id: string): Promise<void> {
    if (!await this.runner.updateRemoteRun(id, configuredRunEnvironment()!, { runHeartbeatAt: new Date() })) {
      throw new ConflictException('A execução não está mais reservada.');
    }
  }
}
