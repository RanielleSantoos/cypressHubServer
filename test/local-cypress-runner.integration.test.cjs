const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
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

test('dispara um agendamento local uma vez e persiste o resultado', async () => {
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
  try {
    await promisify(execFile)(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: database.href },
    });

    const spec = 'cypress/e2e/modulo/menu/tela/demo.cy.js';
    const cliDirectory = join(root, 'node_modules', 'cypress', 'bin');
    await mkdir(cliDirectory, { recursive: true });
    await mkdir(join(root, 'cypress/e2e/modulo/menu/tela'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({
      dependencies: { cypress: 'test' }, scripts: { 'report:email': 'node delivery.cjs', 'report:publish': 'node delivery.cjs' },
    }));
    await writeFile(join(root, 'delivery.cjs'), `
      require('node:fs').appendFileSync('deliveries.jsonl', JSON.stringify({
        command: process.env.npm_lifecycle_event, args: process.argv.slice(2), environment: process.env.ENVIRONMENT,
      }) + '\\n');
    `);
    await writeFile(join(root, 'cypress.config.js'), '');
    await writeFile(join(root, spec), '');
    await writeFile(join(cliDirectory, 'cypress'), `
      const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
      appendFileSync('runs.jsonl', JSON.stringify({
        args: process.argv.slice(2), environment: process.env.ENVIRONMENT,
        hasBackendDatabaseUrl: Boolean(process.env.DATABASE_URL),
        electronRunAsNode: Boolean(process.env.ELECTRON_RUN_AS_NODE),
      }) + '\\n');
      if (process.argv.includes('electron')) {
        setTimeout(() => {}, 7_000);
        mkdirSync('cypress/reports', { recursive: true });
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
    const base = (await app.getUrl()) + '/api';

    async function request(path, method, expected, body) {
      const response = await fetch(base + path, {
        method, body: body && JSON.stringify(body), headers: body && { 'Content-Type': 'application/json' },
      });
      const result = await response.json();
      assert.equal(response.status, expected, JSON.stringify(result));
      return result;
    }

    const { project } = await request('/cypress/sync', 'POST', 200);
    const workspace = `/projects/${project.id}/workspace`;
    const { screens } = await request(workspace, 'GET', 200);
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
    const schedule = await request(workspace + '/schedules', 'POST', 201, {
      startAt: new Date(Date.now() + 500).toISOString(), recurrence: 'ONCE', screenIds: [screens[0].id],
      browser: 'ELECTRON', reportDestinations: ['EMAIL', 'CONFLUENCE'], reportJiraUrl,
    });
    assert.equal(schedule.runStatus, 'PENDING');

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
    assert.equal(result.reportPublishStatus, 'SENT', result.reportPublishError);
    assert.ok(Date.parse(result.runStartedAt) >= Date.parse(schedule.startAt));
    assert.ok(Date.parse(result.runFinishedAt) >= Date.parse(result.runStartedAt));
    const runs = (await readFile(join(root, 'runs.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(runs, [{
      args: ['run', '--posix-exit-codes', '--browser', 'electron', '--spec', spec],
      environment: 'qas', hasBackendDatabaseUrl: false, electronRunAsNode: false,
    }]);
    const deliveries = (await readFile(join(root, 'deliveries.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(deliveries, [
      { command: 'report:email', args: [], environment: 'qas' },
      { command: 'report:publish', args: ['--confluence', reportJiraUrl], environment: 'qas' },
    ]);

    const stale = await request(workspace + '/schedules', 'POST', 201, {
      startAt: new Date(Date.now() + 500).toISOString(), recurrence: 'ONCE', screenIds: [screens[0].id],
      browser: 'CHROME', reportDestinations: ['EMAIL'],
    });
    const staleDeadline = Date.now() + 15_000;
    do {
      await wait(200);
      const { schedules } = await request(workspace, 'GET', 200);
      result = schedules.find(({ id }) => id === stale.id);
    } while (['PENDING', 'SENDING'].includes(result.reportEmailStatus) && Date.now() < staleDeadline);
    assert.equal(result.reportEmailStatus, 'SKIPPED', result.reportEmailError);
    assert.equal(result.runSummary, null);
    assert.equal((await readFile(join(root, 'deliveries.jsonl'), 'utf8')).trim().split('\n').length, 2);
  } finally {
    try {
      if (app) await app.close();
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.$disconnect();
      await rm(root, { recursive: true, force: true });
    }
  }
});
