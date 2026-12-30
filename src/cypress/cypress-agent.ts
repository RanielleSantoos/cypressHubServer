import { readFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { AgentJob, AgentResult } from './cypress-agent-protocol';
import { CypressExecutor, CypressRunError, RunnerConfig, runFailure } from './cypress-executor';
import { isInside, localReportsDirectory, maxPdfBytes, scanReports } from './cypress-reports-files';
import { discoverSpecs } from './discover-specs';
import { localCypressConfig } from './evolog-project';

const pollMs = 5_000;
const catalogRefreshMs = 60_000;
const executor = new CypressExecutor();

class AgentHttpError extends Error {
  constructor(readonly status: number) {
    super(`A API do Hub respondeu com HTTP ${status}.`);
  }
}

type CallHub = <T = void>(path: string, init?: RequestInit) => Promise<T>;

function postJson(value: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

function createClient(environment: string): CallHub {
  const configuredUrl = process.env.CYPRESS_HUB_URL?.trim();
  const url = configuredUrl ? URL.parse(configuredUrl) : null;
  const loopback = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    || url.username || url.password || url.search || url.hash) {
    throw new Error('Configure CYPRESS_HUB_URL com a URL HTTPS do Hub. HTTP é aceito em loopback.');
  }
  const token = process.env.CYPRESS_AGENT_TOKEN?.trim();
  if (!token) throw new Error('Configure CYPRESS_AGENT_TOKEN no agente.');
  const base = new URL(url);
  base.pathname = url.pathname.replace(/\/+$/, '') + '/api/cypress/agent/';

  return async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('X-Cypress-Environment', environment);
    const response = await fetch(new URL(path, base), {
      ...init, headers, redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AgentHttpError(response.status);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  };
}

async function snapshotReports(root: string) {
  const directory = await localReportsDirectory(root);
  return { directory, files: directory ? await scanReports(directory) : [] };
}

async function uploadReports(call: CallHub, job: AgentJob, root: string, previous: Map<string, string>): Promise<void> {
  const { directory, files } = await snapshotReports(root);
  if (!directory) return;
  for (const file of files) {
    if (previous.get(file.path) === file.version) continue;
    try {
      if (file.size > maxPdfBytes) throw new Error('O arquivo excede 20 MiB.');
      const path = await realpath(resolve(directory, ...file.path.split('/')));
      if (!isInside(directory, path)) throw new Error('O arquivo está fora da pasta de relatórios.');
      const body = new Uint8Array(await readFile(path));
      const id = Buffer.from(file.path).toString('base64url');
      await call(`runs/${job.id}/reports/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body });
    } catch (error) {
      console.error(`Falha ao transferir o PDF de ${job.id}:`, error instanceof Error ? error.message : String(error));
    }
  }
}

async function runJob(config: RunnerConfig, call: CallHub, job: AgentJob): Promise<void> {
  let heartbeat: Promise<void> | undefined;
  const controller = new AbortController();
  const { signal } = controller;
  const runPath = `runs/${job.id}`;
  let progress: number | undefined;
  const renew = () => call(`${runPath}/heartbeat`, postJson({ progress }));
  const sendHeartbeat = () => {
    if (heartbeat || signal.aborted) return;
    heartbeat = renew().catch((error: unknown) => {
      if (error instanceof AgentHttpError && error.status === 409) {
        controller.abort();
        console.log(`Execução ${job.id} cancelada ou sem reserva ativa.`);
        return;
      }
      console.error(`Falha no heartbeat de ${job.id}:`, error);
    }).finally(() => { heartbeat = undefined; });
  };
  const timer = setInterval(sendHeartbeat, pollMs);

  const result: AgentResult = {
    exitCode: null, error: job.error, summary: null,
    emailStatus: null, emailError: null, publishStatus: null, publishError: null,
  };
  const email = job.reportDestinations.includes('EMAIL');
  const issues = { dev: job.reportJiraUrl, qa: job.reportQaJiraUrl ?? null };
  const flags = [
    ...(job.reportDestinations.includes('JIRA') ? ['--jira'] : []),
    ...(job.reportDestinations.includes('CONFLUENCE') ? ['--confluence'] : []),
  ];

  try {
    console.log(`Execução Cypress recebida: ${job.id}`);
    const previous = await snapshotReports(config.root).then(({ files }) => new Map(files.map((file) => [file.path, file.version])))
      .catch((error: unknown) => { console.error('Falha ao ler os PDFs antes da execução:', error); return null; });
    let reportRoot: string | null = null;
    if (!result.error) {
      try {
        const run = await executor.launch(config, job.browser, job.specs, job.workers, signal, (percent) => {
          const firstAdvance = percent > 0 && !progress;
          progress = percent;
          if (firstAdvance) sendHeartbeat();
        });
        result.exitCode = run.exitCode;
        result.summary = run.summary;
        result.error = runFailure(run.exitCode, run.summary);
        if (run.summary) reportRoot = run.root;
      } catch (error) {
        result.error = error instanceof CypressRunError ? error.message : 'Falha ao preparar a execução do Cypress.';
      }
    }

    await heartbeat;
    if (signal.aborted) return;
    await renew();
    const missingReport = 'A execução não gerou um novo relatório para enviar.';
    if (email) {
      result.emailError = reportRoot ? (await executor.deliverReport(reportRoot, config.environment, 'report:email', [], issues, signal)).error : missingReport;
      result.emailStatus = reportRoot ? (result.emailError ? 'FAILED' : 'SENT') : 'SKIPPED';
    }
    if (signal.aborted) return;
    if (flags.length) {
      const { reportJiraUrl } = job;
      if (reportRoot && reportJiraUrl) {
        await renew();
        const delivery = await executor.deliverReport(reportRoot, config.environment, 'report:publish', [...flags, reportJiraUrl], issues, signal);
        result.publishError = delivery.error;
        result.jiraAttachmentStatus = delivery.jiraAttachmentStatus;
        result.jiraCommentStatus = delivery.jiraCommentStatus;
        result.publishStatus = result.publishError ? 'FAILED' : 'SENT';
      } else {
        result.publishStatus = 'SKIPPED';
        result.publishError = reportRoot ? 'O agendamento não tem um link da tarefa do Jira.' : missingReport;
      }
    }

    if (previous && !job.error && !signal.aborted) {
      await uploadReports(call, job, config.root, previous).catch((error: unknown) => console.error('Falha ao listar PDFs:', error));
    }
    if (signal.aborted) return;
    const complete = () => call(`${runPath}/finish`, postJson(result));
    try {
      await complete();
    } catch (error) {
      if (error instanceof AgentHttpError && error.status < 500) throw error;
      await wait(1_000);
      await complete();
    }
  } finally {
    clearInterval(timer);
    await heartbeat;
  }
}

async function main(): Promise<void> {
  const config = localCypressConfig();
  if (!config) throw new Error('Configure CYPRESS_PROJECT_DIR e CYPRESS_RUN_ENV no agente.');
  const call = createClient(config.environment);
  let running = true;
  const stop = () => { running = false; };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (process.connected) process.once('disconnect', stop);
  // O F5 inicia os dois processos em paralelo. Reutilize a primeira consulta do catálogo.
  const checkCatalog = () => call<{ requested: boolean }>('catalog');
  let initialCatalog: { requested: boolean } | undefined;
  let nextWarning = 0;
  while (running && !initialCatalog) {
    try {
      initialCatalog = await checkCatalog();
    } catch (error) {
      if (!(error instanceof Error) || (error.cause as NodeJS.ErrnoException | undefined)?.code !== 'ECONNREFUSED') {
        console.error('Falha na consulta inicial do catálogo Cypress:', error);
        break;
      }
      if (Date.now() >= nextWarning) {
        console.warn(`Aguardando a API do Hub em ${process.env.CYPRESS_HUB_URL} (ECONNREFUSED). Verifique se a API está em execução.`);
        nextWarning = Date.now() + 30_000;
      }
      await wait(1_000);
    }
  }
  if (!running) return;
  console.log(`Agente Cypress ativo para ${config.environment}.`);

  const syncCatalog = async () => {
    let lastSync = 0;
    while (running) {
      try {
        const { requested } = initialCatalog ?? await checkCatalog();
        initialCatalog = undefined;
        if (requested || Date.now() - lastSync >= catalogRefreshMs) {
          const specs = await discoverSpecs(config.root);
          await call('catalog', postJson({
            specs: specs.map(({ path }) => path),
            caseLists: specs.map(spec => ({ cases: spec.cases ?? [] })),
            caseCounts: specs.map(({ caseCount }) => caseCount ?? null),
          }));
          lastSync = Date.now();
        }
      } catch (error) {
        console.error('Falha na sincronização do catálogo Cypress:', error);
      }
      if (running) await wait(pollMs);
    }
  };

  const catalog = syncCatalog();
  while (running) {
    try {
      const { job } = await call<{ job: AgentJob | null }>('claim', { method: 'POST' });
      if (job) await runJob(config, call, job);
    } catch (error) {
      console.error('Falha no processamento da fila Cypress:', error);
    }
    if (running) await wait(pollMs);
  }
  await catalog;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
