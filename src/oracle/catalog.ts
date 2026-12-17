import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CreateProjectDto, ProjectDto } from '../projects/project.dto';
import type { DiscoveredSpec } from '../cypress/discover-specs';
import { configuredRunEnvironment, evologIntegrationKey } from '../cypress/evolog-project';
import { OracleDatabase, Query } from './database';

export async function evologProject(db: Query, lock = false) {
  const [row] = await db.rows<{ id: string; name: string }>(
    `SELECT ID "id", NAME "name" FROM CH_PROJECT WHERE INTEGRATION_KEY = :keyName${lock ? ' FOR UPDATE' : ''}`,
    { keyName: evologIntegrationKey });
  if (!row) throw new NotFoundException('Projeto evologCypress indisponível.');
  return row;
}

@Injectable()
export class OracleProjects {
  constructor(private readonly database: OracleDatabase) {}

  private async read(db: Query, id?: string): Promise<ProjectDto[]> {
    const rows = await db.rows<{ id: string; name: string; description: string | null; repositoryUrl: string | null; ms: number }>(
      `SELECT ID "id", NAME "name", DESCRIPTION "description", REPOSITORY_URL "repositoryUrl", CREATED_MS "ms"
       FROM CH_PROJECT ${id ? 'WHERE ID = :id' : ''} ORDER BY CREATED_MS DESC, ID DESC`, id ? { id } : {});
    return rows.map(({ ms, ...project }) => ({ ...project, createdAt: new Date(ms), updatedAt: new Date(ms) }));
  }

  list() {
    return this.database.transaction(db => this.read(db));
  }

  find(id: string) {
    return this.database.transaction(async db => {
      const [project] = await this.read(db, id);
      if (!project) throw new NotFoundException('Projeto não encontrado.');
      return project;
    });
  }

  create(input: CreateProjectDto) {
    return this.database.transaction(async db => {
      const id = randomUUID();
      await db.write(`INSERT INTO CH_PROJECT (ID, NAME, DESCRIPTION, REPOSITORY_URL, CREATED_MS)
        VALUES (:id, :title, :description, :url, :ms)`, {
        id, title: input.name, description: input.description ?? null, url: input.repositoryUrl ?? null, ms: Date.now(),
      });
      return (await this.read(db, id))[0];
    });
  }
}

@Injectable()
export class OracleCatalog {
  constructor(private readonly database: OracleDatabase) {}

  status() {
    return this.database.transaction(async db => {
      const project = await evologProject(db);
      const [counts] = await db.rows<{ screens: number; specs: number }>(
        `SELECT (SELECT COUNT(*) FROM CH_SCREEN WHERE PROJECT_ID = :id) "screens",
          (SELECT COUNT(*) FROM CH_TEST WHERE PROJECT_ID = :id AND SPEC_PATH IS NOT NULL AND AVAILABLE = 1) "specs"
          FROM DUAL`, { id: project.id });
      return { project, ...counts, configured: Boolean(configuredRunEnvironment()) };
    });
  }

  async save(specs: DiscoveredSpec[]) {
    await this.database.transaction(async db => {
      const { id: projectId } = await evologProject(db, true);
      const rows = await db.rows<{ ID: string; SOURCE_DIRECTORY: string }>(
        'SELECT ID, SOURCE_DIRECTORY FROM CH_SCREEN WHERE PROJECT_ID = :projectId AND SOURCE_DIRECTORY IS NOT NULL', { projectId });
      const screens = new Map(rows.map(row => [row.SOURCE_DIRECTORY, row.ID]));
      const tests = await db.rows<{ ID: string; SPEC_PATH: string; AVAILABLE: number; CASE_COUNT: number | null }>(
        'SELECT ID, SPEC_PATH, AVAILABLE, CASE_COUNT FROM CH_TEST WHERE PROJECT_ID = :projectId AND SPEC_PATH IS NOT NULL', { projectId });
      const remaining = new Map(tests.map(test => [test.SPEC_PATH, test]));
      for (const spec of specs) {
        const directory = spec.screenDirectory;
        if (directory && spec.screenName && !screens.has(directory)) {
          const id = randomUUID();
          await db.write(`INSERT INTO CH_SCREEN (ID, PROJECT_ID, NAME, SOURCE_DIRECTORY)
            VALUES (:id, :projectId, :title, :directory)`, { id, projectId, title: spec.screenName, directory });
          screens.set(directory, id);
        }
        const prior = remaining.get(spec.path);
        const count = spec.caseCount ?? null;
        if (!prior) {
          await db.write(`INSERT INTO CH_TEST (ID, PROJECT_ID, SCREEN_ID, NAME, SPEC_PATH, CASE_COUNT)
            VALUES (:id, :projectId, :screenId, :title, :spec, :caseCount)`, {
            id: randomUUID(), projectId, screenId: directory ? screens.get(directory) ?? null : null,
            title: spec.name, spec: spec.path, caseCount: count,
          });
        } else if (!prior.AVAILABLE || prior.CASE_COUNT !== count) {
          await db.write('UPDATE CH_TEST SET AVAILABLE = 1, CASE_COUNT = :caseCount WHERE ID = :id',
            { id: prior.ID, caseCount: count });
        }
        remaining.delete(spec.path);
      }
      for (const test of remaining.values()) {
        if (test.AVAILABLE) await db.write('UPDATE CH_TEST SET AVAILABLE = 0 WHERE ID = :id', { id: test.ID });
      }
    });
  }
}

