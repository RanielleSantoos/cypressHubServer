import { BadRequestException, Controller, DefaultValuePipe, Get, NotFoundException, Param, ParseBoolPipe, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiProduces, ApiProperty, ApiQuery, ApiTags } from '@nestjs/swagger';
import { open, realpath } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { agentReportsDirectory, decodeReportPath, isInside, localReportsDirectory, scanReports } from './cypress-reports-files';
import { remoteCypressEnabled } from './evolog-project';

class CypressReportDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  path!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

function reportFilename(path: string): string {
  const filename = basename(path);
  const extension = filename.slice(-4);
  const name = filename.slice(0, -4).replace(/(?:\s+-\s+[a-f0-9]{8}-[a-f0-9]{4}|\s+\(\d+\)|\s*~\s*\d+)+$/i, '').trimEnd();
  return name ? name + extension : filename;
}

async function reportsDirectory(): Promise<string | null> {
  if (remoteCypressEnabled()) {
    return realpath(agentReportsDirectory()).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
  }
  const configured = process.env.CYPRESS_PROJECT_DIR?.trim();
  if (!configured || !isAbsolute(configured)) {
    throw new BadRequestException('Configure CYPRESS_PROJECT_DIR para visualizar os relat?rios.');
  }
  return localReportsDirectory(configured).catch((error: Error) => {
    throw new BadRequestException(error.message);
  });
}

@ApiTags('Relatórios Cypress')
@Controller('cypress/reports')
export class CypressReportsController {
  @Get()
  @ApiOkResponse({ type: [CypressReportDto] })
  async list(): Promise<CypressReportDto[]> {
    const directory = await reportsDirectory();
    if (!directory) return [];

    const reports = (await scanReports(directory)).map(({ path, updatedAt }) => ({
      id: Buffer.from(path).toString('base64url'), path, filename: reportFilename(path), updatedAt,
    }));
    return reports.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.path.localeCompare(right.path));
  }

  @Get(':id')
  @ApiProduces('application/pdf')
  @ApiQuery({ name: 'download', required: false, type: Boolean, description: 'Enviar como anexo com o nome do documento.' })
  async view(
    @Param('id') id: string,
    @Query('download', new DefaultValuePipe(false), ParseBoolPipe) download: boolean,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<StreamableFile> {
    const path = decodeReportPath(id);
    if (!path) throw new NotFoundException('Relat?rio n?o encontrado.');
    const sections = path.split('/');

    const directory = await reportsDirectory();
    if (!directory) throw new NotFoundException('Relatório não encontrado.');
    const file = resolve(directory, ...sections);
    const canonical = await realpath(file).catch(() => null);
    if (!canonical || !isInside(directory, canonical) || relative(directory, canonical).split(sep).join('/') !== path) {
      throw new NotFoundException('Relatório não encontrado.');
    }
    const handle = await open(canonical, 'r').catch(() => null);
    if (!handle) throw new NotFoundException('Relatório não encontrado.');
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile()) throw new NotFoundException('Relatório não encontrado.');
      const header = Buffer.alloc(5);
      await handle.read(header, 0, header.length, 0);
      if (header.toString('ascii') !== '%PDF-') throw new BadRequestException('O arquivo não é um PDF válido.');

      const filename = encodeURIComponent(reportFilename(path))
        .replace(/['()*]/g, (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase());
      response.setHeader('Cache-Control', 'no-store');
      return new StreamableFile(handle.createReadStream({ start: 0 }), {
        type: 'application/pdf',
        disposition: download ? `attachment; filename*=UTF-8''${filename}` : 'inline',
        length: metadata.size,
      });
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
}
