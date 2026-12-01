import { readdir, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const maxPdfBytes = 20 * 1024 * 1024;
export const isPdf = (file: string) => extname(file).toLowerCase() === '.pdf';

export function isInside(root: string, path: string): boolean {
  const distance = relative(root, path);
  return distance !== '' && distance !== '..' && !distance.startsWith('..' + sep) && !isAbsolute(distance);
}

export function agentReportsDirectory(): string {
  return resolve(process.env.CYPRESS_AGENT_REPORT_DIR?.trim() || '.cypress-agent-reports');
}

export async function localReportsDirectory(configured: string): Promise<string | null> {
  const root = await realpath(configured).catch(() => null);
  if (!root) throw new Error('Não foi possível acessar o projeto Cypress configurado.');
  const directory = await realpath(join(root, 'cypress', 'relatorios')).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('Não foi possível acessar a pasta de relatórios.');
  });
  if (directory && !isInside(root, directory)) throw new Error('A pasta de relatórios deve permanecer dentro do projeto Cypress.');
  return directory;
}

export function decodeReportPath(id: string): string | null {
  const path = /^[A-Za-z0-9_-]+$/.test(id) ? Buffer.from(id, 'base64url').toString('utf8') : '';
  if (!isPdf(path) || path.split('/').some((part) => !part || part.startsWith('.') || /[\\:\u0000-\u001f]/.test(part))) return null;
  return path;
}

export async function scanReports(directory: string) {
  const reports: { path: string; updatedAt: string; size: number; version: string }[] = [];
  const scan = async (folder: string): Promise<void> => {
    for (const file of await readdir(folder, { withFileTypes: true })) {
      if (file.name.startsWith('.')) continue;
      const path = join(folder, file.name);
      if (file.isDirectory()) {
        await scan(path);
        continue;
      }
      if (!file.isFile() || !isPdf(file.name)) continue;
      const metadata = await stat(path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      if (!metadata?.isFile()) continue;
      reports.push({
        path: relative(directory, path).split(sep).join('/'), updatedAt: metadata.mtime.toISOString(), size: metadata.size,
        version: `${metadata.mtimeMs}:${metadata.ctimeMs}:${metadata.size}`,
      });
    }
  };
  await scan(directory);
  return reports;
}
