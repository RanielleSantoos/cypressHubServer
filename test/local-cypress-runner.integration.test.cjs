const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { promisify } = require('node:util');
const { test } = require('node:test');
const { NestFactory } = require('@nestjs/core');
const { PrismaClient } = require('@prisma/client');
const { AppModule } = require('../dist/app.module');
const { configure } = require('../dist/configure');
const { PrismaService } = require('../dist/prisma.service');

test('persiste execuções do Cypress local e do agente remoto via API', async () => {
  const database = URL.parse(process.env.DATABASE_URL ?? '');
  assert.ok(database?.protocol === 'postgresql:' && ['localhost', '127.0.0.1', '[::1]'].includes(database.hostname)
    && database.pathname === '/cypress_hub_dev'
    && [...database.searchParams].every(([key, value]) => key === 'schema' && value === 'public'),
  'Use apenas o PostgreSQL local cypress_hub_dev para o teste de integração.');

  const schema = 'runner_test_' + randomUUID().replaceAll('-', '');
  const admin = new PrismaClient({ datasourceUrl: database.href });
  database.searchParams.set('schema', schema);
  const root = await mkdtemp(join(tmpdir(), 'hub-cypress-'));
  let app;
  let agent;
  try {
    await promisify(execFile)(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: database.href },
    });

    const spec = 'cypress/e2e/modulo/menu/tela/demo.cy.js';
    const secondSpec = 'cypress/e2e/modulo/menu/tela/segundo.cy.js';
    const cliDirectory = join(root, 'node_modules', 'cypress', 'bin');
    await mkdir(cliDirectory, { recursive: true });
    await mkdir(join(root, 'cypress/e2e/modulo/menu/tela'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({
      dependencies: { cypress: 'test' }, scripts: { 'report:email': 'node delivery.cjs', 'report:publish': 'node delivery.cjs' },
    }));
    await writeFile(join(root, 'delivery.cjs'), `
      require('node:fs').appendFileSync('deliveries.jsonl', JSON.stringify({
        command: process.env.npm_lifecycle_event, args: process.argv.slice(2), environment: process.env.ENVIRONMENT,
        dev: process.env.CYPRESS_HUB_REPORT_DEV_JIRA_URL, qa: process.env.CYPRESS_HUB_REPORT_QA_JIRA_URL,
      }) + '\\n');
      if (process.env.CYPRESS_HUB_REPORT_JIRA_STEPS === '1') {
        console.log('CYPRESS_HUB_JIRA attachments SENT');
        console.log('CYPRESS_HUB_JIRA comment FAILED');
        process.exitCode = 1;
      }
    `);
    await writeFile(join(root, 'cypress.config.js'), '');
    await writeFile(join(root, spec), '');
    await writeFile(join(root, secondSpec), '');
    await writeFile(join(cliDirectory, 'cypress'), `
      const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
      appendFileSync('runs.jsonl', JSON.stringify({
        args: process.argv.slice(2), environment: process.env.ENVIRONMENT,
        hasBackendDatabaseUrl: Boolean(process.env.DATABASE_URL),
        electronRunAsNode: Boolean(process.env.ELECTRON_RUN_AS_NODE),
      }) + '\\n');
      if (process.argv.includes('firefox')) {
        const browser = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'],
          { stdio: 'ignore', windowsHide: true });
        writeFileSync('cancel.pid', JSON.stringify([process.pid, browser.pid]));
        setTimeout(() => {}, 30_000);
      }
      if (process.argv.includes('electron')) {
        if (process.env.HUB_PROGRESS === '1') {
          console.log('HUB_PROGRESS start');
          console.log('HUB_PROGRESS 1/3');
          setTimeout(() => console.log('HUB_PROGRESS 2/3'), 4_000);
        }
        setTimeout(() => {}, 7_000);
        mkdirSync('cypress/reports', { recursive: true });
        mkdirSync('cypress/relatorios', { recursive: true });
        writeFileSync('cypress/relatorios/Execucao.pdf', '%PDF-1.7\\nfixture');
        writeFileSync('cypress/reports/index.json', JSON.stringify({
          stats: { passes: 2, failures: 1, pending: 0, skipped: 1 },
          results: [{ suites: [{ tests: [
            { title: 'Filtro Remetente', fail: true, err: { message: 'Nenhum registro encontrado.' } },
            { title: 'Filtro Produto', skipped: true },
          ] }] }],
        }));
      }
      process.exitCode = 1;
    `);

    process.env.DATABASE_URL = database.href;
    process.env.CYPRESS_PROJECT_DIR = root;
    process.env.CYPRESS_RUN_ENV = 'qas';
    process.env.ELECTRON_RUN_AS_NODE = '1';
    app = await NestFactory.create(AppModule, { logger: false });
    configure(app, 'http://localhost:4200');
    await app.listen(0, '127.0.0.1');
    let base = (await app.getUrl()) + '/api';

    async function request(path, method, expected, body) {
      const response = await fetch(base + path, {
        method, body: body && JSON.stringify(body), headers: body && { 'Content-Type': 'application/json' },
      });
      const result = await response.json();
      assert.equal(response.status, expected, JSON.stringify(result));
      return result;
    }

    {
      const filterProject = await request('/projects', 'POST', 201, { name: 'Teste do filtro de execuções' });
      const executionsPath = '/projects/' + filterProject.id + '/workspace/executions';
      const from = '2026-11-23T03:00:00.000Z';
      const until = '2026-12-23T03:00:00.000Z';
      const period = new URLSearchParams({ from, until });
      const filterDb = app.get(PrismaService);
      const projectId = filterProject.id;
      const [loads, other, manual] = await Promise.all(['modETMS_QA', 'modETMSXQA', null].map((module, index) =>
        filterDb.screen.create({ data: { projectId, name: "Tela " + index,
          sourceDirectory: module && 'cypress/e2e/' + module + '/cadastros/cargas' } }),
      ));
      const [legacyTest, specOnly] = await Promise.all([
        filterDb.testCase.create({ data: { projectId, name: 'Teste antigo', screenId: loads.id } }),
        filterDb.testCase.create({ data: { projectId, name: 'Spec sem tela', specPath: 'cypress/e2e/modETMS_QA/spec.cy.js' } }),
      ]);
      const defaults = { projectId, startAt: new Date(from), recurrence: 'ONCE', runStatus: 'PASSED' };
      const schedule = (data) => filterDb.schedule.create({ data: { ...defaults, ...data } });
      const [linked, file, multiRun, manualRun, otherRun] = await Promise.all([
        schedule({ testId: legacyTest.id, startAt: new Date(Date.parse(from) - 1), runStartedAt: new Date(from) }),
        schedule({ testId: specOnly.id }),
        schedule({}),
        schedule({ screenId: manual.id }),
        schedule({ screenId: other.id }),
        schedule({ screenId: loads.id, runStartedAt: new Date(until) }),
        schedule({ screenId: loads.id, startAt: new Date(Date.parse(from) - 1) }),
        schedule({ screenId: loads.id, runStatus: null }),
      ]);
      await filterDb.scheduleScreen.create({ data: { projectId, scheduleId: multiRun.id, screenId: loads.id } });
      const all = await request(executionsPath + '?' + period, 'GET', 200);
      assert.deepEqual(new Set(all.schedules.map(({ id }) => id)), new Set([linked.id, file.id, multiRun.id, manualRun.id, otherRun.id]));
      assert.equal(all.screens.length, 3);
      period.set('moduleId', 'folder:modETMS_QA');
      const filtered = await request(executionsPath + '?' + period, 'GET', 200);
      assert.deepEqual(new Set(filtered.schedules.map(({ id }) => id)), new Set([linked.id, file.id, multiRun.id]));
      period.set('moduleId', 'manual');
      assert.deepEqual((await request(executionsPath + '?' + period, 'GET', 200)).schedules.map(({ id }) => id), [manualRun.id]);
      await request(executionsPath + '?' + new URLSearchParams({ from: until, until: from }), 'GET', 400);
      await request(executionsPath + '?' + new URLSearchParams({ from: '2026-02-30T03:00:00.000Z', until }), 'GET', 400);
      await request(executionsPath + '?' + new URLSearchParams({ from, until, moduleId: 'folder:another/path' }), 'GET', 400);
    }

    const { project } = await request('/cypress/sync', 'POST', 200);
    const workspace = `/projects/${project.id}/workspace`;
    const { screens, tests } = await request(workspace, 'GET', 200);
    const testId = tests.find(({ specPath }) => specPath === spec).id;
    async function checkCancellation() {
      const run = await request('/cypress/runs', 'POST', 202, {
        testId, browser: 'FIREFOX', reportDestinations: ['EMAIL'],
      });
      const pidFile = join(root, 'cancel.pid');
      const deadline = Date.now() + 16_000;
      let pids;
      while (!pids && Date.now() < deadline) {
        await wait(150);
        const raw = await readFile(pidFile, 'utf8').catch(() => '');
        if (raw) pids = JSON.parse(raw);
      }
      assert.ok(pids, 'Cypress não iniciou');
      for (const pid of pids) process.kill(pid, 0);
      const cancelUrl = base + workspace + '/schedules/' + run.id + '/cancel';
      assert.equal((await fetch(cancelUrl, { method: 'POST' })).status, 204);
      assert.equal((await fetch(cancelUrl, { method: 'POST' })).status, 409);
      const stopDeadline = Date.now() + 10_000;
      for (const pid of pids) {
        while (Date.now() < stopDeadline) {
          try { process.kill(pid, 0); } catch { break; }
          await wait(150);
        }
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      }
      await rm(pidFile);
      const cancelled = await request('/cypress/runs/' + run.id, 'GET', 200);
      assert.equal(cancelled.runStatus, 'CANCELLED');
      assert.ok(cancelled.runFinishedAt);
      assert.equal(cancelled.reportEmailStatus, 'SKIPPED');
    }
    const oldSchedule = await app.get(PrismaService).schedule.create({
      data: { projectId: project.id, screenId: screens[0].id, recurrence: 'ONCE', startAt: new Date(0) },
    });
    const prisma = app.get(PrismaService);
    const startedAt = new Date(Date.now() - 60_000);
    const running = {
      projectId: project.id, screenId: screens[0].id, recurrence: 'ONCE', startAt: startedAt,
      runStatus: 'RUNNING', runStartedAt: startedAt, runEnvironment: 'qas',
    };
    const abandoned = await prisma.schedule.create({
      data: {
        ...running, runHeartbeatAt: startedAt, reportDestinations: ['EMAIL', 'CONFLUENCE'],
        reportEmailStatus: 'PENDING', reportPublishStatus: 'PENDING',
      },
    });
    const legacy = await prisma.schedule.create({ data: running });
    const responsive = await prisma.schedule.create({ data: { ...running, runHeartbeatAt: new Date() } });
    const reportJiraUrl = 'https://evolog.atlassian.net/browse/EVOLOG-123';
    const reportQaJiraUrl = 'https://evolog.atlassian.net/browse/EVOLOG-456';
    const schedule = await request(workspace + '/schedules', 'POST', 201, {
      startAt: new Date(Date.now() + 500).toISOString(), recurrence: 'ONCE', screenIds: [screens[0].id],
      browser: 'ELECTRON', workers: 3, reportDestinations: ['EMAIL', 'JIRA', 'CONFLUENCE'], reportJiraUrl, reportQaJiraUrl,
    });
    assert.equal(schedule.runStatus, 'PENDING');
    assert.equal(schedule.workers, 3);

    const deadline = Date.now() + 25_000;
    let result;
    let heartbeatRenewed = false;
    do {
      await wait(200);
      const { schedules } = await request(workspace, 'GET', 200);
      assert.equal(schedules.find(({ id }) => id === oldSchedule.id).runStatus, null);
      result = schedules.find(({ id }) => id === schedule.id);
      if (!heartbeatRenewed && result.runStatus === 'RUNNING') {
        const execution = await prisma.schedule.findUniqueOrThrow({ where: { id: schedule.id } });
        heartbeatRenewed = execution.runHeartbeatAt > execution.runStartedAt;
      }
    } while (['PENDING', 'SENDING'].includes(result.reportPublishStatus) && Date.now() < deadline);

    assert.ok(heartbeatRenewed);
    const { schedules } = await request(workspace, 'GET', 200);
    for (const { id } of [abandoned, legacy]) {
      const interrupted = schedules.find((item) => item.id === id);
      assert.equal(interrupted.runStatus, 'FAILED');
      assert.match(interrupted.runError, /execução interrompida/i);
      assert.ok(Date.parse(interrupted.runFinishedAt) > startedAt.getTime());
      assert.equal(interrupted.runExitCode, null);
    }
    const abandonedResult = schedules.find(({ id }) => id === abandoned.id);
    assert.equal(abandonedResult.reportEmailStatus, 'SKIPPED');
    assert.equal(abandonedResult.reportPublishStatus, 'SKIPPED');
    assert.equal(schedules.find(({ id }) => id === responsive.id).runStatus, 'RUNNING');

    assert.equal(result.runStatus, 'FAILED', result.runError);
    assert.equal(result.runExitCode, 1);
    assert.equal(result.runError, 'Nenhum registro encontrado.');
    assert.deepEqual(result.runSummary, {
      passed: 2, failed: 1, notRun: 1,
      failures: [{ name: 'Filtro Remetente', message: 'Nenhum registro encontrado.' }], notRunTests: ['Filtro Produto'],
    });
    assert.equal(result.reportEmailStatus, 'SENT', result.reportEmailError);
    assert.equal(result.reportPublishStatus, 'FAILED');
    assert.equal(result.reportJiraAttachmentStatus, 'SENT');
    assert.equal(result.reportJiraCommentStatus, 'FAILED');
    assert.ok(Date.parse(result.runStartedAt) >= Date.parse(schedule.startAt));
    assert.ok(Date.parse(result.runFinishedAt) >= Date.parse(result.runStartedAt));
    const runs = (await readFile(join(root, 'runs.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(runs, [{
      args: ['run', '--posix-exit-codes', '--browser', 'electron', '--spec', `${spec},${secondSpec}`, '--workers', '2'],
      environment: 'qas', hasBackendDatabaseUrl: false, electronRunAsNode: false,
    }]);
    const deliveries = (await readFile(join(root, 'deliveries.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(deliveries, [
      { command: 'report:email', args: [], environment: 'qas', dev: reportJiraUrl, qa: reportQaJiraUrl },
      { command: 'report:publish', args: ['--jira', '--confluence', reportJiraUrl], environment: 'qas', dev: reportJiraUrl, qa: reportQaJiraUrl },
    ]);

    await request('/cypress/runs/' + oldSchedule.id, 'GET', 404);
    await request('/cypress/runs', 'POST', 400, { screenId: screens[0].id, testId });
    const requestedAt = Date.now();
    const stale = await request('/cypress/runs', 'POST', 202, {
      testId, browser: 'CHROME', reportDestinations: ['EMAIL'],
    });
    assert.equal(stale.runStatus, 'PENDING');
    assert.equal(stale.workers, 1);
    assert.equal(stale.runEnvironment, 'qas');
    assert.equal(stale.recurrence, 'ONCE');
    assert.ok(Date.parse(stale.startAt) >= requestedAt);
    const staleDeadline = Date.now() + 15_000;
    do {
      await wait(200);
      result = await request('/v1/cypress/runs/' + stale.id, 'GET', 200);
    } while (['PENDING', 'SENDING'].includes(result.reportEmailStatus) && Date.now() < staleDeadline);
    assert.equal(result.runStatus, 'FAILED');
    assert.equal(result.runExitCode, 1);
    assert.equal(result.reportEmailStatus, 'SKIPPED', result.reportEmailError);
    assert.equal(result.runSummary, null);
    const completedRuns = (await readFile(join(root, 'runs.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(completedRuns, [runs[0], {
      ...runs[0], args: ['run', '--posix-exit-codes', '--browser', 'chrome', '--spec', spec],
    }]);
    assert.equal((await readFile(join(root, 'deliveries.jsonl'), 'utf8')).trim().split('\n').length, 2);

    await checkCancellation();
    await prisma.schedule.update({ where: { id: responsive.id }, data: { runHeartbeatAt: startedAt } });
    await app.close();
    const token = randomUUID();
    process.env.CYPRESS_EXECUTION_MODE = 'remote';
    process.env.CYPRESS_AGENT_TOKEN = token;
    process.env.CYPRESS_AGENT_REPORT_DIR = join(root, 'hub-reports');
    delete process.env.CYPRESS_PROJECT_DIR;
    app = await NestFactory.create(AppModule, { logger: false });
    configure(app, 'http://localhost:4200');
    await app.listen(0, '127.0.0.1');
    const remoteOrigin = await app.getUrl();
    base = remoteOrigin + '/api';

    await request('/cypress/agent/claim', 'POST', 401);
    const headers = { Authorization: `Bearer ${token}`, 'X-Cypress-Environment': 'qas' };
    assert.equal((await fetch(base + '/cypress/agent/claim', {
      method: 'POST', headers: { ...headers, 'X-Cypress-Environment': 'dev' },
    })).status, 403);

    agent = spawn(process.execPath, [require.resolve('../dist/cypress/cypress-agent')], {
      env: { ...process.env, DATABASE_URL: '', CYPRESS_HUB_URL: remoteOrigin, CYPRESS_PROJECT_DIR: root },
      stdio: 'inherit', windowsHide: true,
    });
    const extraSpec = 'cypress/e2e/apenas-api.cy.js';
    await writeFile(join(root, extraSpec), '');
    const remoteCatalog = await request('/cypress/sync', 'POST', 200);
    assert.equal(remoteCatalog.specs, 3);
    const queued = await request('/cypress/runs', 'POST', 202, {
      testId, browser: 'ELECTRON', workers: 4, reportDestinations: ['EMAIL'],
    });
    const remoteDeadline = Date.now() + 25_000;
    let remoteHeartbeat = false;
    const remoteProgress = new Set();
    do {
      await wait(200);
      result = await request('/cypress/runs/' + queued.id, 'GET', 200);
      if (result.runStatus === 'RUNNING') {
        const { schedules } = await request(workspace, 'GET', 200);
        const progress = schedules.find(({ id }) => id === queued.id)?.runProgress;
        if (progress != null) remoteProgress.add(progress);
      }
      if (!remoteHeartbeat && result.runStatus === 'RUNNING') {
        const active = await app.get(PrismaService).schedule.findUniqueOrThrow({ where: { id: queued.id } });
        remoteHeartbeat = active.runHeartbeatAt > active.runStartedAt;
        if (remoteHeartbeat) {
          const competing = await fetch(base + '/cypress/agent/claim', { method: 'POST', headers });
          assert.deepEqual(await competing.json(), { job: null });
        }
      }
    } while (['PENDING', 'RUNNING'].includes(result.runStatus) && Date.now() < remoteDeadline);
    assert.ok(remoteHeartbeat);
    assert.equal(result.workers, 4);
    const agentRuns = (await readFile(join(root, 'runs.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(agentRuns.at(-1).args, ['run', '--posix-exit-codes', '--browser', 'electron', '--spec', spec]);
    assert.deepEqual([...remoteProgress], [33, 66]);
    assert.equal(result.runStatus, 'FAILED', result.runError);
    assert.equal(result.runError, 'Nenhum registro encontrado.');
    assert.equal(result.runSummary.passed, 2);
    assert.equal(result.reportEmailStatus, 'SENT', result.reportEmailError);
    const [pdf] = await request('/cypress/reports', 'GET', 200);
    assert.equal(pdf?.path, queued.id + '/Execucao.pdf');
    const file = await fetch(base + '/cypress/reports/' + pdf.id);
    assert.equal(file.status, 200);
    assert.match(await file.text(), /^%PDF-/);
    assert.equal((await fetch(base + `/cypress/agent/runs/${queued.id}/heartbeat`, { method: 'POST', headers })).status, 409);
    await checkCancellation();
  } finally {
    try {
      if (agent && agent.exitCode === null && agent.signalCode === null) {
        const closed = once(agent, 'close');
        agent.kill();
        await closed;
      }
      if (app) await app.close();
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.$disconnect();
      await rm(root, { recursive: true, force: true });
    }
  }
});
