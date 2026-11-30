import { isAbsolute } from 'node:path';

export const evologIntegrationKey = 'evolog-cypress';

export function localCypressConfig(): { root: string; environment: string } | null {
  const root = process.env.CYPRESS_PROJECT_DIR?.trim();
  const environment = process.env.CYPRESS_RUN_ENV?.trim();
  if (!root || !isAbsolute(root) || (environment !== 'qas' && environment !== 'dev')) return null;
  return { root, environment };
}
