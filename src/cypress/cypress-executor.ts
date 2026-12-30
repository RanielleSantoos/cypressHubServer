import type { ScheduleBrowser } from '@prisma/client';
import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { AgentDeliveryStatus } from './cypress-agent-protocol';
import { discoverSpecs } from './discover-specs';
import { readMochawesomeSummary } from './mochawesome-summary';

export type RunnerConfig = { root: string; environment: string };
export type ReportIssues = { dev: string | null; qa: string | null };
export class CypressRunError extends Error {}

export type RunSummary = NonNullable<Awaited<ReturnType<typeof readMochawesomeSummary>>>;

export function runFailure(exitCode: number, summary: RunSummary | null): string | null {
  if (exitCode === 0) return null;
  return summary?.failures[0]?.message ?? (summary?.failed
    ? `${summary.failed} teste(s) falharam. O relatório não detalhou a causa.`
    : 'O Cypress encerrou com erro sem registrar a causa no relatório.');
}

// Give each spec an equal share. Reserve 100% for a confirmed result.
export function progressTracker(specs: number, publish: (percent: number) => void) {
  const progress = new Map<number, { finished: number; fraction: number }>();
  let last = -1;
  return (line: string, worker = 0) => {
    const match = /^HUB_PROGRESS (start|end|(\d+)\/(\d+))$/.exec(line.trim());
    if (!match) return false;
    const current = progress.get(worker) ?? { finished: 0, fraction: 0 };
    if (match[1] === 'end') current.finished++;
    current.fraction = Number(match[3]) > 0 ? Math.min(1, Number(match[2]) / Number(match[3])) : 0;
    progress.set(worker, current);
    const completed = [...progress.values()].reduce((total, spec) => total + spec.finished + spec.fraction, 0);
    const percent = Math.min(99, Math.floor(100 * completed / specs));
    if (percent > last) {
      last = percent;
      publish(percent);
    }
    return true;
  };
}

export class CypressExecutor {
  async launch(config: RunnerConfig, browser: ScheduleBrowser, specs: string[], requestedWorkers = 1, signal?: AbortSignal, onProgress?: (percent: number) => void) {
    const root = await realpath(config.root).catch(() => null);
    if (!root) throw new CypressRunError('Não foi possível acessar CYPRESS_PROJECT_DIR.');
    const e2e = join(root, 'cypress', 'e2e');
    const cli = join(root, 'node_modules', 'cypress', 'bin', 'cypress');
    if (await realpath(e2e).catch(() => null) !== e2e) {
      throw new CypressRunError('Não foi possível ler a pasta cypress/e2e do evologCypress.');
    }
    await access(cli).catch(() => { throw new CypressRunError('Instale as dependências do evologCypress com npm ci.'); });

    const available = new Set((await discoverSpecs(root, { countCases: false })).map(({ path }) => path));
    // Cypress treats --spec as a comma-separated list of glob patterns.
    if (!specs.length || specs.some((spec) => !available.has(spec) || /[,\\*?\[\]{}()!]/.test(spec))) {
      throw new CypressRunError('Um spec foi movido ou tem um nome incompatível. Confira os arquivos e sincronize o catálogo.');
    }

    const selectedSpecs = [...new Set(specs)];
    const workers = Math.min(requestedWorkers, selectedSpecs.length);
    const reportPath = join(root, 'cypress', 'reports', 'index.json');
    const previousReport = await this.reportVersion(reportPath);
    const args = [cli, 'run', '--posix-exit-codes', '--browser', browser.toLowerCase(), '--spec', selectedSpecs.join(',')];
    if (workers > 1) args.push('--workers', String(workers));
    const track = onProgress && progressTracker(selectedSpecs.length, onProgress);
    const progressDir = onProgress && workers > 1
      ? await mkdtemp(join(tmpdir(), 'hub-cypress-progress-')).catch(() => undefined) : undefined;
    const workerTrack = progressDir && onProgress && progressTracker(selectedSpecs.length, onProgress);
    const offsets = Array<number>(workers).fill(0);
    const pollProgress = () => {
      if (!workerTrack || !progressDir || signal?.aborted) return;
      for (const [worker, offset] of offsets.entries()) {
        let events: string;
        try {
          events = readFileSync(join(progressDir, `${worker}.log`), 'utf8').slice(offset);
        } catch {
          continue;
        }
        const end = events.lastIndexOf('\n');
        if (end < 0) continue;
        offsets[worker] += end + 1;
        for (const line of events.slice(0, end).split('\n')) workerTrack(line, worker);
      }
    };
    const timer = progressDir && setInterval(pollProgress, 1000).unref();
    let exitCode: number;
    try {
      exitCode = await this.childProcess(process.execPath, args, root, config.environment, 'Cypress', signal,
        track ? { HUB_PROGRESS: '1', HUB_PROGRESS_DIR: progressDir } : undefined, track);
      pollProgress();
    } finally {
      if (timer) clearInterval(timer);
      if (progressDir) await rm(progressDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const currentReport = await this.reportVersion(reportPath);
    const summary = currentReport && currentReport !== previousReport
      ? await readMochawesomeSummary(reportPath).catch(() => null) : null;
    return { root, exitCode, summary };
  }

  private async reportVersion(path: string): Promise<string | null> {
    const report = await stat(path).catch(() => null);
    return report?.isFile() && report.size > 0 ? `${report.mtimeMs}:${report.ctimeMs}:${report.size}` : null;
  }

  async deliverReport(
    root: string, environment: string, script: 'report:email' | 'report:publish', scriptArgs: string[] = [],
    issues?: ReportIssues, signal?: AbortSignal,
  ): Promise<{ error: string | null; jiraAttachmentStatus: AgentDeliveryStatus | null; jiraCommentStatus: AgentDeliveryStatus | null }> {
    const windows = process.platform === 'win32';
    const command = windows ? process.execPath : 'npm';
    const args = windows ? [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : [];
    args.push('run', script);
    if (scriptArgs.length) args.push('--', ...scriptArgs);
    let error: string | null = null;
    let jiraAttachmentStatus: AgentDeliveryStatus | null = null;
    let jiraCommentStatus: AgentDeliveryStatus | null = null;
    const trackJira = script === 'report:publish' && scriptArgs.includes('--jira');
    try {
      const code = await this.childProcess(command, args, root, environment, script, signal, {
        CYPRESS_HUB_REPORT_DEV_JIRA_URL: issues?.dev ?? '',
        CYPRESS_HUB_REPORT_QA_JIRA_URL: issues?.qa ?? '',
        CYPRESS_HUB_REPORT_JIRA_STEPS: trackJira ? '1' : '',
      }, trackJira ? (line) => {
        const event = /^CYPRESS_HUB_JIRA (attachments|comment) (SENT|FAILED|SKIPPED)$/.exec(line);
        if (!event) return false;
        const status = event[2] as AgentDeliveryStatus;
        if (event[1] === 'attachments') jiraAttachmentStatus = status;
        else jiraCommentStatus = status;
        return true;
      } : undefined);
      if (code !== 0) error = `${script} terminou com código ${code}. Consulte o log do executor para detalhes.`;
    } catch (cause) {
      error = cause instanceof CypressRunError ? cause.message : `Falha ao executar ${script}.`;
    }
    return { error, jiraAttachmentStatus, jiraCommentStatus };
  }

  private childProcess(
    command: string, args: string[], root: string, environment: string, label: string, signal?: AbortSignal, overrides?: NodeJS.ProcessEnv,
    consumeOutput?: (line: string) => boolean,
  ): Promise<number> {
    // The IDE can set ELECTRON_RUN_AS_NODE, which prevents Cypress from starting Electron.
    const excludedEnv = new Set(['CYPRESS_AGENT_TOKEN', 'DATABASE_URL', 'ELECTRON_RUN_AS_NODE', 'ENVIRONMENT', 'PATH']);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => {
      const key = name.toUpperCase();
      return !excludedEnv.has(key) && !key.startsWith('EVOLOG_AUTH_') && !key.startsWith('ORACLE_SESSION_');
    }));
    env.ENVIRONMENT = environment;
    const path = Object.entries(process.env).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
    env.PATH = path ? `${dirname(process.execPath)}${delimiter}${path}` : dirname(process.execPath);
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        detached: !!signal && process.platform !== 'win32',
        cwd: root, env: { ...env, ...overrides }, windowsHide: true, stdio: ['ignore', consumeOutput ? 'pipe' : 'inherit', 'inherit'],
      });
      // Cypress inicia o navegador em subprocessos. Pare somente a árvore desta execução.
      const stop = () => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
        if (process.platform === 'win32') {
          execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
            ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, (error) => {
              if (error && child.exitCode === null && child.signalCode === null) {
                console.error(`Falha ao encerrar subprocessos de ${label}.`, error);
                child.kill();
              }
            });
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') console.error(error); }
        }
      };
      signal?.addEventListener('abort', stop, { once: true });
      if (child.stdout && consumeOutput) {
        createInterface({ input: child.stdout }).on('line', (line) => {
          if (!consumeOutput(line)) console.log(line);
        });
      }
      child.once('error', () => reject(new CypressRunError(`Não foi possível iniciar ${label}.`)));
      child.once('close', (code) => {
        signal?.removeEventListener('abort', stop);
        if (signal?.aborted || code === null) reject(new CypressRunError(`O processo ${label} foi interrompido.`));
        else resolve(code);
      });
    });
  }
}
