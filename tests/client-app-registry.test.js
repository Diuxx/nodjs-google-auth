import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { createRepositories } from '../src/db/repositories.js';
import { createAuthService } from '../src/auth/auth-service.js';
import { createClientAppRegistry } from '../src/lib/client-app-registry.js';
import { createApp } from '../src/http/app.js';

const BASE_URL = 'https://auth.example.org';
const TODO = 'https://todo.example.org';
const PECULE = 'https://pecule.example.org';
const DECLARED_APPS = JSON.stringify([
  { id: 'todo', origins: [TODO] },
  { id: 'pecule', origins: [PECULE, 'https://www.pecule.example.org'], requiresDrive: true, multiple: true }
]);

function configFor(clientAppsJson) {
  return loadConfig({
    NODE_ENV: 'production', PUBLIC_BASE_URL: BASE_URL,
    GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret',
    TOKEN_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString('base64'),
    ADMIN_EMAILS: 'admin@example.org',
    ...(clientAppsJson === undefined ? {} : { CLIENT_APPS_JSON: clientAppsJson })
  });
}

function start(filename, clientAppsJson) {
  const config = configFor(clientAppsJson);
  const database = openDatabase(filename, { importedClientApps: config.importedClientApps });
  const repo = createRepositories(database);
  return { config, database, repo, registry: createClientAppRegistry({ config, repo }) };
}

function temporaryDatabase(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'identity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, 'identity.sqlite');
}

async function fixture(t, exchangeCode) {
  const service = start(':memory:', DECLARED_APPS);
  const { config, database, repo, registry } = service;
  const google = {
    buildAuthorizationUrl: (_flow, state) => `https://accounts.google.com/authorize?state=${state}`,
    exchangeCode
  };
  const auth = createAuthService({ config, repo, google });
  for (const name of ['admin', 'member']) {
    const user = repo.users.upsert({ sub: name, email: `${name}@example.org`, name, picture: null });
    repo.sessions.create(`${name}-session`, user.id, Date.now() + 60_000);
  }
  const sync = {
    get: async (_userId, appId) => ({ appId }),
    listFiles: async (_userId, appId) => ({ appId, files: [] })
  };
  const app = await createApp({ config, repo, auth, google, sync, drive: {}, database, clientAppRegistry: registry });
  t.after(async () => { await app.close(); database.close(); });
  const request = (method, url, { session = 'admin-session', origin = BASE_URL, payload } = {}) => app.inject({
    method, url, payload,
    headers: origin ? { origin } : {},
    cookies: session ? { '__Host-nicolabz_sid': session } : {}
  });
  return { ...service, app, auth, request };
}

test('La migration conserve une base version 1 et importe CLIENT_APPS_JSON une seule fois', t => {
  const filename = temporaryDatabase(t);
  const legacy = new Database(filename);
  legacy.exec(readFileSync(new URL('../src/db/migrations/001-initial.sql', import.meta.url), 'utf8'));
  legacy.exec(`INSERT INTO users (google_sub, email, created_at, updated_at) VALUES ('sub', 'user@example.org', 1, 1);
    INSERT INTO sync_files VALUES (1, 'pecule', 'drive-file-id');`);
  legacy.pragma('user_version = 1');
  legacy.close();

  const first = start(filename, DECLARED_APPS);
  assert.deepEqual(first.registry.list().map(({ id, origins, requiresDrive, multiple, revokedAt }) =>
    ({ id, origins, requiresDrive, multiple, revokedAt })), [
    { id: 'pecule', origins: [PECULE, 'https://www.pecule.example.org'], requiresDrive: true, multiple: true, revokedAt: null },
    { id: 'todo', origins: [TODO], requiresDrive: false, multiple: false, revokedAt: null }
  ]);
  assert.equal(first.repo.sync.getFileId(1, 'pecule'), 'drive-file-id');
  first.registry.update('pecule', { revoked: true });
  first.registry.add({ id: 'budget', origins: ['https://budget.example.org'], multiple: true });
  first.database.close();

  // La variable toujours présente, puis modifiée, puis retirée ne change plus rien.
  for (const declared of [DECLARED_APPS, '[{"id":"other","origins":["https://other.example.org"]}]', undefined]) {
    const next = start(filename, declared);
    assert.deepEqual([...next.config.clientApps.apps.keys()], ['budget', 'todo', 'demo']);
    assert.ok(next.config.clientApps.multipleApps.has('budget'));
    assert.equal(next.config.clientApps.origins.has(PECULE), false);
    next.database.close();
  }
});

test('Le service démarre sans CLIENT_APPS_JSON', t => {
  const { config, database } = start(':memory:');
  t.after(() => database.close());
  assert.deepEqual([...config.clientApps.apps.keys()], ['demo']);
});

test('Un import en échec laisse la base inchangée', t => {
  const filename = temporaryDatabase(t);
  const duplicated = [{ id: 'todo', origins: [TODO] }, { id: 'todo', origins: [PECULE] }];
  assert.throws(() => openDatabase(filename, { importedClientApps: duplicated }));
  const { database, registry } = start(filename, DECLARED_APPS);
  t.after(() => database.close());
  assert.equal(registry.list().length, 2);
});

test('L’API des applications est réservée à l’administrateur et à l’origine du service', async t => {
  const { request, registry } = await fixture(t);
  const payload = { id: 'budget', origins: ['https://budget.example.org'] };
  const calls = [['GET', '/api/admin/applications'], ['POST', '/api/admin/applications', payload],
    ['PATCH', '/api/admin/applications/todo', { revoked: true }]];
  for (const [method, url, body] of calls) {
    assert.equal((await request(method, url, { session: null, payload: body })).statusCode, 401);
    assert.equal((await request(method, url, { session: 'member-session', payload: body })).json().error.code, 'ADMIN_REQUIRED');
    assert.equal((await request(method, url, { origin: TODO, payload: body })).json().error.code, 'ORIGIN_FORBIDDEN');
    if (method !== 'GET') {
      assert.equal((await request(method, url, { origin: null, payload: body })).json().error.code, 'ORIGIN_FORBIDDEN');
    }
  }
  assert.deepEqual(registry.list().map(app => [app.id, app.revokedAt]), [['pecule', null], ['todo', null]]);
});

test('Une application ajoutée est utilisable immédiatement', async t => {
  const { request } = await fixture(t);
  const origin = 'https://budget.example.org';
  assert.equal((await request('GET', '/api/sync/budget', { origin })).statusCode, 404);
  const created = await request('POST', '/api/admin/applications', { payload: { id: 'budget', origins: [origin], multiple: true } });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().application.multiple, true);
  const sync = await request('GET', '/api/sync/budget/files', { origin });
  assert.equal(sync.statusCode, 200);
  assert.equal(sync.headers['access-control-allow-origin'], origin);
  const publicList = (await request('GET', '/api/public/applications')).json().applications;
  assert.deepEqual(publicList.map(app => app.id), ['budget', 'pecule', 'todo']);
});

test('La révocation bloque l’application aussitôt et la réautorisation rend ses réglages', async t => {
  const { request } = await fixture(t);
  const login = `/auth/google/start?app=pecule&return_to=${encodeURIComponent(PECULE)}`;
  const revoke = revoked => request('PATCH', '/api/admin/applications/pecule', { payload: { revoked } });

  assert.ok((await revoke(true)).json().application.revokedAt);
  const refused = await request('GET', '/api/sync/pecule', { origin: PECULE });
  assert.equal(refused.statusCode, 404);
  assert.equal(refused.headers['access-control-allow-origin'], undefined);
  assert.equal((await request('GET', login)).json().error.code, 'UNKNOWN_APP');
  assert.equal((await request('GET', '/api/sync/todo', { origin: TODO })).statusCode, 200);

  assert.equal((await revoke(false)).json().application.revokedAt, null);
  assert.equal((await request('GET', '/api/sync/pecule/files', { origin: PECULE })).statusCode, 200);
  assert.equal((await request('GET', login)).statusCode, 302);
});

test('Les réglages modifiés s’appliquent aussitôt', async t => {
  const { request, config } = await fixture(t);
  const moved = 'https://app.pecule.example.org';
  const response = await request('PATCH', '/api/admin/applications/pecule',
    { payload: { origins: [moved], requiresDrive: false, multiple: false } });
  assert.equal(response.statusCode, 200);
  assert.equal((await request('GET', '/api/sync/pecule', { origin: PECULE })).statusCode, 403);
  assert.equal((await request('GET', '/api/sync/pecule', { origin: moved })).statusCode, 200);
  assert.equal((await request('GET', '/api/sync/pecule/files', { origin: moved })).json().error.code, 'MULTIPLE_SYNC_DISABLED');
  assert.equal(config.clientApps.driveRequiredApps.has('pecule'), false);
});

test('Les déclarations invalides, réservées ou en double sont refusées sans rien modifier', async t => {
  const { request, registry } = await fixture(t);
  await request('PATCH', '/api/admin/applications/pecule', { payload: { revoked: true } });
  const before = registry.list();
  const free = 'https://free.example.org';
  const cases = [
    [{ id: 'Budget', origins: [free] }, 'INVALID_APPLICATION'],
    [{ id: 'budget', origins: ['http://free.example.org'] }, 'INVALID_APPLICATION'],
    [{ id: 'budget', origins: [`${free}/path`] }, 'INVALID_APPLICATION'],
    [{ id: 'budget', origins: [] }, 'VALIDATION_FAILED'],
    [{ id: 'todo', origins: [free] }, 'APPLICATION_EXISTS'],
    [{ id: 'pecule', origins: [free] }, 'APPLICATION_EXISTS'],
    [{ id: 'budget', origins: [PECULE] }, 'ORIGIN_ALREADY_USED'],
    [{ id: 'demo', origins: [free] }, 'RESERVED_APPLICATION'],
    [{ id: 'budget', origins: [BASE_URL] }, 'RESERVED_APPLICATION']
  ];
  for (const [payload, code] of cases) {
    assert.equal((await request('POST', '/api/admin/applications', { payload })).json().error.code, code);
  }
  assert.equal((await request('PATCH', '/api/admin/applications/todo', { payload: { origins: [PECULE] } })).json().error.code, 'ORIGIN_ALREADY_USED');
  assert.equal((await request('PATCH', '/api/admin/applications/demo', { payload: { revoked: true } })).statusCode, 404);
  assert.deepEqual(registry.list(), before);
});

test('Une révocation pendant le passage par Google empêche d’ouvrir une session', async t => {
  let registry;
  const service = await fixture(t, async () => {
    registry.update('todo', { revoked: true });
    return { user: { sub: 'new', email: 'new@example.org', name: null, picture: null }, refreshToken: null };
  });
  registry = service.registry;
  const { browserToken, redirectUrl } = service.auth.start('login', 'todo', TODO);
  const state = new URL(redirectUrl).searchParams.get('state');
  await assert.rejects(service.auth.callback('login', state, 'code', browserToken), { code: 'UNKNOWN_APP' });
  assert.equal(service.repo.users.findByGoogleSub('new'), undefined);
});

test('La page des applications est servie sans donnée et sa connexion y revient', async t => {
  const { request } = await fixture(t);
  const page = await request('GET', '/admin/applications', { session: null });
  assert.equal(page.statusCode, 200);
  assert.doesNotMatch(page.body, /todo\.example|<script(?![^>]*src=)[^>]*>/);
  assert.equal((await request('GET', '/admin/applications.js')).statusCode, 200);
  const login = await request('GET', '/admin/login?page=applications', { session: null });
  assert.equal(new URL(login.headers.location).searchParams.get('return_to'), `${BASE_URL}/admin/applications`);
});
