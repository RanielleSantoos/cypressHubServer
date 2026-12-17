import { inspectSpec } from './count-spec-tests';
import type { SpecCase } from './spec-cases';
import { BadRequestException, Controller, Get, HttpCode, Injectable, NotFoundException, Optional, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { access, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { OracleCatalog } from '../oracle/catalog';
import { PrismaService } from '../prisma.service';
import { discoverSpecs, DiscoveredSpec } from './discover-specs';
import { configuredRunEnvironment, evologIntegrationKey, remoteCypressEnabled } from './evolog-project';

const projectFields = { id: true, name: true } as const;
const agentPollTimeoutMs = 8_000;
const remoteSyncTimeoutMs = 30_000;

export class CatalogDto {
  @ApiProperty({ type: 'object', properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string' } } })
  project!: { id: string; name: string };

  @ApiProperty()
  configured!: boolean;

  @ApiProperty()
  specs!: number;

  @ApiProperty()
  screens!: number;
}

@Injectable()
export class CypressCatalogService {
  private remoteCases = new Map<string, SpecCase[]>();

  async listCases(path: string): Promise<SpecCase[]> {
    if (typeof path !== 'string' || !path || path.length > 1000) throw new BadRequestException('Spec inválida.');
    if (remoteCypressEnabled()) {
      const cases = this.remoteCases.get(path);
      if (!cases) throw new ServiceUnavailableException('Sincronize o catálogo com o agente atualizado para consultar os casos.');
      return cases;
    }
    const root = process.env.CYPRESS_PROJECT_DIR?.trim();
    if (!root || !isAbsolute(root)) throw new ServiceUnavailableException('Projeto Cypress não configurado.');
    try {
      const files = await discoverSpecs(root, { countCases: false });
      const file = files.find(entry => entry.path === path);
      if (file) return inspectSpec(file.path, await readFile(join(root, file.path), 'utf8')).cases;
    } catch {
      throw new ServiceUnavailableException('Não foi possível ler a spec no projeto Cypress.');
    }
    throw new NotFoundException('Spec não encontrada no projeto Cypress.');
  }

  private remoteSync?: {
    result: Promise<CatalogDto>;
    acknowledge: () => void;
    resolve: (catalog: CatalogDto) => void;
  };

  constructor(private readonly prisma: PrismaService, @Optional() private readonly oracle?: OracleCatalog) {}

  async status(): Promise<CatalogDto> {
    if (this.oracle) return this.oracle.status();
    const project = await this.project();
    const [specs, screens] = await Promise.all([
      this.prisma.testCase.count({ where: { projectId: project.id, specPath: { not: null }, specAvailable: true } }),
      this.prisma.screen.count({ where: { projectId: project.id } }),
    ]);
    const configured = remoteCypressEnabled() ? Boolean(configuredRunEnvironment()) : Boolean(process.env.CYPRESS_PROJECT_DIR?.trim());
    return { project, configured, specs, screens };
  }

  async sync(): Promise<CatalogDto> {
    if (remoteCypressEnabled()) return this.requestRemoteSync();
    const root = process.env.CYPRESS_PROJECT_DIR?.trim();
    if (!root || !isAbsolute(root)) {
      throw new BadRequestException('Configure CYPRESS_PROJECT_DIR com o caminho absoluto do evologCypress.');
    }

    let specs: DiscoveredSpec[];
    try {
      const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>; devDependencies?: Record<string, string>;
      };
      if (!(manifest.dependencies?.cypress || manifest.devDependencies?.cypress)) {
        throw new Error('Missing Cypress dependency');
      }
      await access(join(root, 'cypress.config.js'));
      specs = await discoverSpecs(root);
    } catch {
      throw new BadRequestException('Não foi possível ler o projeto Cypress configurado. Confira a pasta e as permissões.');
    }
    return this.saveSpecs(specs);
  }

  acknowledgeRemoteSync(): boolean {
    if (!this.remoteSync) return false;
    this.remoteSync.acknowledge();
    return true;
  }

  private requestRemoteSync(): Promise<CatalogDto> {
    if (!configuredRunEnvironment()) throw new ServiceUnavailableException('Configure o agente Cypress no Hub.');
    if (this.remoteSync) return this.remoteSync.result;

    let pollTimeout: NodeJS.Timeout;
    let syncTimeout: NodeJS.Timeout;
    let complete!: (catalog: CatalogDto) => void;
    const result = new Promise<CatalogDto>((resolve, reject) => {
      pollTimeout = setTimeout(() => reject(new ServiceUnavailableException(
        'O agente Cypress não está respondendo. Verifique se ele está em execução.',
      )), agentPollTimeoutMs).unref();
      syncTimeout = setTimeout(() => reject(new ServiceUnavailableException(
        'O agente Cypress recebeu o pedido, mas não concluiu a sincronização. Consulte o log do agente.',
      )), remoteSyncTimeoutMs).unref();
      complete = resolve;
    }).finally(() => {
      clearTimeout(pollTimeout);
      clearTimeout(syncTimeout);
      this.remoteSync = undefined;
    });
    this.remoteSync = { result, acknowledge: () => clearTimeout(pollTimeout), resolve: complete };
    return result;
  }

  async saveSpecs(specs: DiscoveredSpec[]): Promise<CatalogDto> {
    if (!specs.length) throw new BadRequestException('Nenhum spec encontrado em cypress/e2e.');
    if (specs.some((spec) => spec.path.length > 1000)) throw new BadRequestException('O caminho de um spec excede 1000 caracteres.');

    if (this.oracle) await this.oracle.save(specs);
    else await this.savePostgres(specs);
    const catalog = await this.status();
    if (remoteCypressEnabled()) {
      this.remoteCases = new Map(specs.flatMap(spec => spec.cases ? [[spec.path, spec.cases] as const] : []));
    }
    this.remoteSync?.resolve(catalog);
    return catalog;
  }

  private async savePostgres(specs: DiscoveredSpec[]): Promise<void> {
    const { id: projectId } = await this.project();
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId}::uuid FOR UPDATE`;
      const screens = new Map<string, string>();

      for (const spec of specs) {
        if (spec.screenDirectory && spec.screenName && !screens.has(spec.screenDirectory)) {
          const screen = await tx.screen.upsert({
            where: { projectId_sourceDirectory: { projectId, sourceDirectory: spec.screenDirectory } },
            create: { projectId, sourceDirectory: spec.screenDirectory, name: spec.screenName },
            update: {},
            select: { id: true },
          });
          screens.set(spec.screenDirectory, screen.id);
        }

        const screenId = spec.screenDirectory ? screens.get(spec.screenDirectory) : undefined;
        await tx.testCase.upsert({
          where: { projectId_specPath: { projectId, specPath: spec.path } },
          create: { projectId, name: spec.name, specPath: spec.path, screenId, caseCount: spec.caseCount },
          update: { specAvailable: true, caseCount: spec.caseCount },
        });
      }

      await tx.testCase.updateMany({
        where: { projectId, specPath: { not: null, notIn: specs.map((spec) => spec.path) }, specAvailable: true },
        data: { specAvailable: false },
      });
    }, { timeout: 15000 });
  }

  private async project(): Promise<CatalogDto['project']> {
    const project = await this.prisma.project.findUnique({ where: { integrationKey: evologIntegrationKey }, select: projectFields });
    if (!project) throw new NotFoundException('Projeto evologCypress indisponível. Aplique as migrations locais.');
    return project;
  }
}

@ApiTags('Integração Cypress')
@Controller('cypress')
export class CypressCatalogController {
  constructor(private readonly catalog: CypressCatalogService) {}

  @Get()
  @ApiOkResponse({ type: CatalogDto })
  status(): Promise<CatalogDto> {
    return this.catalog.status();
  }

  @Get('cases')
  listCases(@Query('spec') path: string): Promise<SpecCase[]> {
    return this.catalog.listCases(path);
  }

  @Post('sync')
  @HttpCode(200)
  @ApiOkResponse({ type: CatalogDto })
  sync(): Promise<CatalogDto> {
    return this.catalog.sync();
  }
}
