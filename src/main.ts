import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { configure } from './configure';
import { remoteCypressEnabled } from './cypress/evolog-project';

const logger = new ConsoleLogger({ json: true });

function startLocalAgent(env: NodeJS.ProcessEnv): void {
  const agent = fork(join(__dirname, 'cypress', 'cypress-agent.js'), [], {
    env, execArgv: ['--env-file=.env.agent'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
  });
  agent.once('error', (error) => logger.error({ event: 'cypress_agent_failed', message: error.message }));
  agent.once('exit', (code, signal) => {
    if (code !== 0) logger.warn({ event: 'cypress_agent_exited', code, signal });
  });
  agent.unref();
  agent.channel?.unref();
}

async function bootstrap(): Promise<void> {
  // Keep the shell environment separate from the API's .env for the agent.
  const agentEnv = process.argv.includes('--load-env') ? { ...process.env } : undefined;
  if (agentEnv && existsSync('.env')) process.loadEnvFile('.env');
  if (process.env.HUB_DATABASE !== 'oracle' && !process.env.DATABASE_URL) {
    throw new Error('Configure DATABASE_URL no ambiente ou no arquivo .env.');
  }
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT deve ser um inteiro entre 1 e 65535.');
  }
  const { AppModule } = await import('./app.module.js');
  const app = await NestFactory.create(AppModule, { logger });
  configure(app, process.env.FRONTEND_ORIGIN ?? 'http://localhost:4200');
  app.enableShutdownHooks();
  await app.listen(port, process.env.HOST ?? '127.0.0.1');
  if (agentEnv && remoteCypressEnabled() && process.env.CYPRESS_AGENT_AUTOSTART === 'true') {
    startLocalAgent(agentEnv);
  }
}

bootstrap().catch((error: unknown) => {
  logger.error({
    event: 'startup_failed',
    message: error instanceof Error ? error.message : 'Falha ao iniciar a API.',
  });
  process.exitCode = 1;
});
