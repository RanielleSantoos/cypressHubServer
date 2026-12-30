import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Recurrence, ReportDeliveryStatus, ReportDestination, ScheduleBrowser, ScheduleRunStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsArray, IsEnum, IsISO8601, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

class NameDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;
}

export class CreateScreenDto extends NameDto {
  @ApiProperty({ example: '/login', maxLength: 300 })
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  @Matches(/^\/(?!\/)[^\s\\]*$/, { message: 'Informe uma rota que comece com /.' })
  route!: string;
}

export class CreateTestDto extends NameDto {
  @ApiPropertyOptional({ format: 'uuid', type: String, nullable: true })
  @IsOptional()
  @IsUUID('4')
  screenId?: string | null;
}

export class RunCypressDto {
  @ApiPropertyOptional({ enum: ScheduleBrowser, default: ScheduleBrowser.CHROME })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsEnum(ScheduleBrowser)
  browser?: ScheduleBrowser;

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 4, default: 1 })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(4)
  workers?: number;

  @ApiPropertyOptional({ enum: ReportDestination, isArray: true, uniqueItems: true, default: [] })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayUnique()
  @IsEnum(ReportDestination, { each: true })
  reportDestinations?: ReportDestination[];

  @ApiPropertyOptional({ example: 'https://evolog.atlassian.net/browse/EVOLOG-12345' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  @Matches(/^https:\/\/evolog\.atlassian\.net\/browse\/[A-Z][A-Z0-9_]*-\d+\/?$/i)
  reportJiraUrl?: string;

  @ApiPropertyOptional({ example: 'https://evolog.atlassian.net/browse/EVOLOG-67890' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  @Matches(/^https:\/\/evolog\.atlassian\.net\/browse\/[A-Z][A-Z0-9_]*-\d+\/?$/i)
  reportQaJiraUrl?: string;

  @ApiPropertyOptional({ format: 'uuid', type: String, nullable: true })
  @IsOptional()
  @IsUUID('4')
  screenId?: string | null;

  @ApiPropertyOptional({ type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1, uniqueItems: true })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  screenIds?: string[];

  @ApiPropertyOptional({ format: 'uuid', type: String, nullable: true })
  @IsOptional()
  @IsUUID('4')
  testId?: string | null;
}

export class CreateScheduleDto extends RunCypressDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/)
  startAt!: string;

  @ApiProperty({ enum: Recurrence })
  @IsEnum(Recurrence)
  recurrence!: Recurrence;
}

export class ScreenDto extends NameDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  route!: string | null;

  @ApiProperty({ type: String, nullable: true })
  sourceDirectory!: string | null;
}

export class TestDto extends NameDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid', type: String, nullable: true })
  screenId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  specPath!: string | null;

  @ApiProperty()
  specAvailable!: boolean;

  @ApiProperty({ type: Number, nullable: true })
  caseCount!: number | null;
}

export class RunFailureDto {
  @ApiProperty()
  name!: string;

  @ApiProperty()
  message!: string;
}

export class RunSummaryDto {
  @ApiProperty()
  passed!: number;

  @ApiProperty()
  failed!: number;

  @ApiProperty()
  notRun!: number;

  @ApiProperty({ type: [RunFailureDto] })
  failures!: RunFailureDto[];

  @ApiProperty({ type: [String] })
  notRunTests!: string[];
}

export class ScheduleDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  startAt!: Date;

  @ApiProperty({ enum: Recurrence })
  recurrence!: Recurrence;

  @ApiProperty({ enum: ScheduleBrowser })
  browser!: ScheduleBrowser;

  @ApiProperty({ type: 'integer', minimum: 1, maximum: 4, default: 1 })
  workers!: number;

  @ApiProperty({ enum: ReportDestination, isArray: true, uniqueItems: true })
  reportDestinations!: ReportDestination[];

  @ApiProperty({ format: 'uuid', type: String, nullable: true })
  screenId!: string | null;

  @ApiProperty({ type: 'array', items: { type: 'string', format: 'uuid' } })
  screenIds!: string[];

  @ApiProperty({ format: 'uuid', type: String, nullable: true })
  testId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  runEnvironment!: string | null;

  @ApiProperty({ enum: ScheduleRunStatus, nullable: true })
  runStatus!: ScheduleRunStatus | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  runStartedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  runFinishedAt!: Date | null;

  @ApiProperty({ type: Number, nullable: true })
  runExitCode!: number | null;

  @ApiProperty({ type: String, nullable: true })
  runError!: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 99 })
  runProgress?: number;

  @ApiProperty({ type: RunSummaryDto, nullable: true })
  runSummary!: RunSummaryDto | null;

  @ApiProperty({ type: String, nullable: true })
  reportJiraUrl!: string | null;

  @ApiProperty({ type: String, nullable: true })
  reportQaJiraUrl!: string | null;

  @ApiProperty({ enum: ReportDeliveryStatus, nullable: true })
  reportEmailStatus!: ReportDeliveryStatus | null;

  @ApiProperty({ type: String, nullable: true })
  reportEmailError!: string | null;

  @ApiProperty({ enum: ReportDeliveryStatus, nullable: true })
  reportPublishStatus!: ReportDeliveryStatus | null;

  @ApiProperty({ type: String, nullable: true })
  reportPublishError!: string | null;

  @ApiProperty({ enum: ReportDeliveryStatus, nullable: true })
  reportJiraAttachmentStatus!: ReportDeliveryStatus | null;

  @ApiProperty({ enum: ReportDeliveryStatus, nullable: true })
  reportJiraCommentStatus!: ReportDeliveryStatus | null;
}

export class ExecutionQueryDto {
  @ApiProperty({ format: 'date-time', description: 'Início inclusivo do período, com fuso horário.' })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  from!: string;

  @ApiProperty({ format: 'date-time', description: 'Fim exclusivo do período, com fuso horário.' })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  until!: string;

  @ApiPropertyOptional({ example: 'folder:modETMS', description: 'Use manual para as telas cadastradas sem pasta de origem.' })
  @IsOptional()
  @IsString()
  @MaxLength(262)
  @Matches(/^(?:manual|folder:[^/\\\p{C}]+)$/u)
  moduleId?: string;
}

export interface ExecutionPeriod {
  from: Date;
  until: Date;
  modulePrefix?: string | null;
}

export class WorkspaceDto {
  @ApiProperty({ type: [ScreenDto] })
  screens!: ScreenDto[];

  @ApiProperty({ type: [TestDto] })
  tests!: TestDto[];

  @ApiProperty({ type: [ScheduleDto] })
  schedules!: ScheduleDto[];
}
