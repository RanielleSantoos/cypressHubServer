import { CypressReportsController } from './cypress/cypress-reports.controller';
import { Module } from '@nestjs/common';
import { CypressCatalogController, CypressCatalogService } from './cypress/cypress.controller';
import { CypressAgentController } from './cypress/cypress-agent.controller';
import { CypressRunsController } from './cypress/cypress-runs.controller';
import { LocalCypressRunner } from './cypress/local-cypress-runner';
import { HealthController } from './health.controller';
import { PrismaService } from './prisma.service';
import { ProjectsController } from './projects/projects.controller';
import { ProjectsService } from './projects/projects.service';
import { WorkspaceController } from './workspace/workspace.controller';
import { WorkspaceService } from './workspace/workspace.service';

@Module({
  controllers: [
    HealthController, ProjectsController, WorkspaceController, CypressCatalogController, CypressReportsController,
    CypressRunsController, CypressAgentController,
  ],
  providers: [PrismaService, ProjectsService, WorkspaceService, CypressCatalogService, LocalCypressRunner],
})
export class AppModule {}
