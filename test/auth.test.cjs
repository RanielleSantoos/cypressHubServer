const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { after, before, mock, test } = require('node:test');
const { Test } = require('@nestjs/testing');
const oracledb = require('oracledb');
const { AppModule } = require('../dist/app.module');
const { OracleSessionStore } = require('../dist/auth/oracle-session-store');
const { configure } = require('../dist/configure');
const { PrismaService } = require('../dist/prisma.service');

const origin = 'https://hub.example.test';
const validator = 'https://auth.example.test/hub/login';
const email = 'qa@example.test';
const password = ' senha-de-teste ';
const sessions = new Map();
const http = fetch;
let app;
let url;
let validationCount = 0;

const prisma = {
  schedule: { findMany: async () => [] },
  project: { findMany: async () => [] },
  $transaction: async (operations) => {
    for (const run of operations) run();
  },
  hubSession: {
    findFirst: async ({ where }) => {
      const record = sessions.get(where.tokenHash);
      return record && record.expiresAt > where.expiresAt.gt ? { tokenHash: record.tokenHash } : null;
    },
    create: ({ data }) => () => sessions.set(data.tokenHash, data),
    deleteMany: ({ where }) => {
      if (where.tokenHash) return Promise.resolve(sessions.delete(where.tokenHash));
      return () => {
        for (const record of sessions.values()) {
          if (record.expiresAt <= where.OR[0].expiresAt.lte || record.tokenHash === where.OR[1]?.tokenHash) {
            sessions.delete(record.tokenHash);
          }
        }
      };
    },
  },
};

before(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'production',
    FRONTEND_ORIGIN: origin,
    HUB_AUTH_MODE: 'evolog',
    EVOLOG_AUTH_URL: validator,
    EVOLOG_AUTH_TOKEN: 'test-service-token',
  });
  mock.method(globalThis, 'fetch', async (target, init) => {
    assert.equal(String(target), validator);
    assert.equal(init.headers.Authorization, 'Bearer test-service-token');
    assert.equal(init.redirect, 'error');
    const input = JSON.parse(init.body);
    validationCount++;
    if (input.email === 'outage@example.test') return new Response('internal detail', { status: 500 });
    if (input.email === 'mfa@example.test') {
      return Response.json({ userId: 'employee-99', authenticationComplete: false, hubAccess: true });
    }
    if (input.email === 'unlicensed@example.test') {
      return Response.json({ userId: 'employee-98', authenticationComplete: true, hubAccess: false });
    }
    if (input.email !== email || input.password !== password) return new Response(null, { status: 401 });
    return Response.json({ userId: 'employee-42', authenticationComplete: true, hubAccess: true, extra: 'ignored' });
  });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService).useValue(prisma)
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  configure(app, origin);
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});

after(async () => {
  mock.restoreAll();
  await app?.close();
});

function post(path, body, headers = {}) {
  return http(url + path, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('protege rotas operacionais e PDFs e mantém a saúde pública', async () => {
  for (const path of ['/api/projects', '/api/v1/projects', '/api/cypress/reports/relatorio']) {
    assert.equal((await http(url + path)).status, 401);
  }
  assert.equal((await http(url + '/api/health')).status, 200);
  assert.equal((await http(url + '/api/docs-json')).status, 404);
  assert.equal((await http(url + '/api/cypress/agent/catalog')).status, 404);
  assert.deepEqual(await (await http(url + '/api/auth/session')).json(), { mode: 'evolog', authenticated: false });
});

test('valida a origem, grava somente os dados de sessão e revoga tokens no logout', async () => {
  const input = { email, password };
  assert.equal((await post('/api/auth/login', input, { Origin: 'https://other.example.test' })).status, 403);
  const login = await post('/api/auth/login', { ...input, email: ' ' + email + ' ' });
  assert.equal(login.status, 204);
  assert.equal(login.headers.get('access-control-allow-credentials'), 'true');
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /^__Host-hub-session=[\w-]{43}; Max-Age=28800; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
  const cookie = setCookie.split(';')[0];
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const hash = createHash('sha256').update(token).digest('hex');
  const record = sessions.get(hash);
  assert.deepEqual(Object.keys(record).sort(), ['evologUserId', 'expiresAt', 'tokenHash']);
  assert.equal(record.evologUserId, 'employee-42');
  const headers = { Cookie: cookie };
  assert.equal((await http(url + '/api/projects', { headers })).status, 200);
  assert.deepEqual(await (await http(url + '/api/auth/session', { headers })).json(), { mode: 'evolog', authenticated: true });
  assert.equal((await post('/api/projects', {}, { ...headers, Origin: 'https://other.example.test' })).status, 403);
  const renewed = await post('/api/auth/login', input, headers);
  assert.equal(renewed.status, 204);
  assert.equal((await http(url + '/api/projects', { headers })).status, 401);
  const newCookie = renewed.headers.get('set-cookie').split(';')[0];

  const logout = await post('/api/auth/logout', {}, { Cookie: newCookie });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(sessions.size, 0);
  assert.equal((await http(url + '/api/projects', { headers: { Cookie: newCookie } })).status, 401);

  const expired = await post('/api/auth/login', input);
  const expiredCookie = expired.headers.get('set-cookie').split(';')[0];
  for (const session of sessions.values()) session.expiresAt = new Date(0);
  assert.equal((await http(url + '/api/projects', { headers: { Cookie: expiredCookie } })).status, 401);
});

test('preserva erros genéricos e limita tentativas repetidas', async () => {
  for (const email of ['mfa@example.test', 'unlicensed@example.test']) {
    const denied = await post('/api/auth/login', { email, password });
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('set-cookie'), null);
  }
  const unavailable = await post('/api/auth/login', { email: 'outage@example.test', password });
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), /internal detail/);
  const missing = { email: 'missing@example.test', password };
  for (let count = 0; count < 10; count++) {
    assert.equal((await post('/api/auth/login', missing)).status, 401);
  }
  const attempts = validationCount;
  assert.equal((await post('/api/v1/auth/login', { ...missing, email: 'MISSING@example.test' })).status, 429);
  assert.equal(validationCount, attempts);
});

test('Oracle usa parâmetros, reaproveita o pool e libera a conexão em caso de falha', async t => {
  const calls = [];
  const execute = t.mock.fn(async (sql, values, options) => {
    calls.push({ sql, values, options });
    if (values.evologUserId === 'fail') throw new Error('detalhes internos');
    return { rows: sql.startsWith('SELECT') ? [[1]] : undefined };
  });
  const connection = { execute, close: t.mock.fn(async () => {}) };
  const pool = { getConnection: t.mock.fn(async () => connection), close: t.mock.fn(async () => {}) };
  const connect = t.mock.method(oracledb, 'createPool', async () => pool);
  const store = new OracleSessionStore('HUB_TEST', {});
  const now = new Date('2026-12-11T12:00:00Z');
  const record = { tokenHash: 'b'.repeat(64), evologUserId: 'employee-test-20', expiresAt: new Date(now.getTime() + 1000) };

  await store.replace(record, now);
  assert.equal(await store.has(record.tokenHash, now), true);
  await store.remove(record.tokenHash);
  assert.match(calls[0].sql, /DELETE FROM HUB_TEST\.CYPRESS_HUB_SESSION/);
  assert.deepEqual(calls[0].values, { now: now.getTime(), previousHash: null });
  assert.equal(calls[0].options.autoCommit, false);
  assert.match(calls[1].sql, /VALUES \(:tokenHash, :evologUserId, :expiresAtMs\)/);
  assert.deepEqual(calls[1].values, {
    tokenHash: record.tokenHash, evologUserId: record.evologUserId, expiresAtMs: record.expiresAt.getTime(),
  });
  assert.equal(calls[1].options.autoCommit, true);
  assert.equal(connect.mock.callCount(), 1);

  await assert.rejects(store.replace({ ...record, evologUserId: 'fail' }, now), {
    message: 'Banco de sessões indisponível.',
  });
  assert.equal(connection.close.mock.callCount(), 4);
  await store.onApplicationShutdown();
  assert.equal(pool.close.mock.callCount(), 1);
});
