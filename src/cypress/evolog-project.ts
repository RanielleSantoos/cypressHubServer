import { isAbsolute } from 'node:path';

export const evologIntegrationKey = 'evolog-cypress';

export function remoteCypressEnabled(): boolean {
  return process.env.CYPRESS_EXECUTION_MODE?.trim() === 'remote';
}

export function cypressEnvironment(): 'qas' | 'dev' | null {
  const environment = process.env.CYPRESS_RUN_ENV?.trim();
  return environment === 'qas' || environment === 'dev' ? environment : null;
}

export function configuredRunEnvironment(): string | undefined {
  return remoteCypressEnabled()
    ? (process.env.CYPRESS_AGENT_TOKEN?.trim() ? cypressEnvironment() ?? undefined : undefined)
    : localCypressConfig()?.environment;
}

export function localCypressConfig(): { root: string; environment: string } | null {
  const root = process.env.CYPRESS_PROJECT_DIR?.trim();
  const environment = cypressEnvironment();
  if (!root || !isAbsolute(root) || !environment) return null;
  return { root, environment };
}
