import { CypressReportsController } from './cypress/cypress-reports.controller';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthConfig } from './auth/auth-config';
import { AuthController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { EvologAuthenticator } from './auth/evolog-authenticator';
import { LoginAttempts } from './auth/login-attempts';
import { OracleSessionStore } from './auth/oracle-session-store';
import { PostgresSessionStore, SessionStore } from './auth/session-store';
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

import { OracleDatabase } from './oracle/database';
import { OracleCatalog, OracleProjects } from './oracle/catalog';
import { OracleWorkspace } from './oracle/workspace';
import { OracleRunner } from './oracle/runner';

const persistence = process.env.HUB_DATABASE === 'oracle' ? [
  OracleDatabase, OracleCatalog,
  { provide: ProjectsService, useClass: OracleProjects },
  { provide: WorkspaceService, useClass: OracleWorkspace },
  { provide: LocalCypressRunner, useClass: OracleRunner },
] : [ProjectsService, WorkspaceService, LocalCypressRunner];

@Module({
  controllers: [
    HealthController, ProjectsController, WorkspaceController, CypressCatalogController, CypressReportsController,
    CypressRunsController, CypressAgentController, AuthController,
  ],
  providers: [
    PrismaService, ...persistence, CypressCatalogService,
    AuthConfig, AuthService, EvologAuthenticator, LoginAttempts, { provide: APP_GUARD, useClass: AuthGuard },
    {
      provide: SessionStore,
      inject: [AuthConfig, PrismaService],
      useFactory: (config: AuthConfig, prisma: PrismaService) => config.oracle
        ? new OracleSessionStore(config.oracle.schema, config.oracle.pool)
        : new PostgresSessionStore(prisma),
    },
  ],
})
export class AppModule {}
