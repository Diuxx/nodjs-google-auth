import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { createRepositories } from '../src/db/repositories.js';
import { createExportTokens } from '../src/auth/export-tokens.js';
import { createClientAppRegistry } from '../src/lib/client-app-registry.js';
import { createGoogleDrive } from '../src/drive/google-drive.js';
import { createSyncService } from '../src/sync/sync-service.js';
import { createApp } from '../src/http/app.js';

const BASE_URL = 'https://auth.example.org';
const BATCH = 'https://batch.example.org';
const NOW = 1_800_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const TOKENS_URL = '/api/admin/export-tokens';

// Drive en mémoire : chaque compte ne voit que ses fichiers, seules les lectures sont acceptées.
function createFakeDrive() {
  const files = [];
  const calls = [];
  const state = { intercept: null, activeReads: 0, maxActiveReads: 0, accessTokens: 0 };
  let nextId = 0;

  function add(owner, file) {
    const entry = { id: `id-${++nextId}`, parent: 'appDataFolder', mimeType: 'application/json', owner, ...file };
    files.push(entry);
    return entry;
  }

  return {
    files, calls, state,
    addSingle: (owner, appId, version, data) => add(owner, {
      name: `nicolabz.${appId}.json`, document: storedDocument(appId, version, data)
    }),
    addNamed(owner, appId, name, version, data) {
      const folderName = `nicolabz.${appId}`;
      const folder = files.find(file => file.owner === owner && file.name === folderName)
        ?? add(owner, { name: folderName, mimeType: FOLDER_MIME });
      return add(owner, { name, parent: folder.id, document: storedDocument(appId, version, data) });
    },
    google: { oauthClientForDrive: refreshToken => {
      state.accessTokens += 1;
      return { getAccessToken: async () => ({ token: refreshToken }) };
    } },
    async http(url, { method, headers, signal }) {
      assert.equal(method, 'GET', 'Un export n’écrit jamais dans Drive');
      const { pathname, searchParams } = new URL(url);
      const owner = headers.Authorization.slice('Bearer '.length);
      const query = searchParams.get('q');
      const kind = query ? 'search' : searchParams.has('alt') ? 'read' : 'metadata';
      calls.push({ kind, query });
      const intercepted = await state.intercept?.({ kind, query, signal });
      if (intercepted) return intercepted;
      if (query) {
        const [, parent] = /'([^']+)' in parents/.exec(query);
        const [, mimeType] = /mimeType = '([^']+)'/.exec(query);
        const name = /name = '([^']+)'/.exec(query)?.[1];
        return Response.json({ files: files.filter(file => file.owner === owner && file.parent === parent &&
          file.mimeType === mimeType && (!name || file.name === name))
          .map(file => ({ id: file.id, name: file.name, ...(file.document ? { size: sizeOf(file) } : {}) })) });
      }
      const file = files.find(item => item.owner === owner && item.id === pathname.split('/').pop());
      if (!file) return new Response('', { status: 404 });
      if (kind === 'metadata') return Response.json({ size: sizeOf(file) });
      state.activeReads += 1;
      state.maxActiveReads = Math.max(state.maxActiveReads, state.activeReads);
      await new Promise(resolve => setImmediate(resolve));
      state.activeReads -= 1;
      return Response.json(file.document);
    }
  };
}

const storedDocument = (appId, version, data) => ({
  schemaVersion: 1, appId, version, updatedAt: '2026-12-23T21:10:00.000Z', data
});
const sizeOf = file => String(file.size ?? JSON.stringify(file.document).length);

function configFor(overrides) {
  return loadConfig({
    NODE_ENV: 'production', PUBLIC_BASE_URL: BASE_URL,
    GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret',
    TOKEN_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString('base64'),
    ADMIN_EMAILS: 'admin@example.org,other@example.org',
    CLIENT_APPS_JSON: JSON.stringify([
      { id: 'batch-and-co', origins: [BATCH] },
      { id: 'pecule', origins: ['https://pecule.example.org'], multiple: true }
    ]),
    ...overrides
  });
}

async function fixture(t, { env = {}, exportTimeoutMs } = {}) {
  const config = configFor(env);
  const database = openDatabase(':memory:', { importedClientApps: config.importedClientApps });
  let time = NOW;
  const clock = () => time;
  const repo = createRepositories(database, clock);
  const registry = createClientAppRegistry({ config, repo });
  const users = {};
  for (const name of ['admin', 'other', 'member']) {
    users[name] = repo.users.upsert({ sub: name, email: `${name}@example.org`, name, picture: null });
    repo.sessions.create(`${name}-session`, users[name].id, NOW + 1000 * DAY_MS);
    repo.drive.saveEncryptedToken(users[name].id, config.cipher.encrypt(name));
  }
  const fake = createFakeDrive();
  const drive = createGoogleDrive({ config, repo, google: fake.google, http: fake.http });
  const sync = createSyncService({ drive, clock: () => new Date(time), exportTimeoutMs });
  const exportTokens = createExportTokens({ config, repo, clock });
  const app = await createApp({ config, repo, auth: {}, google: fake.google, sync, drive, database,
    clientAppRegistry: registry, exportTokens });
  t.after(async () => { await app.close(); database.close(); });

  const request = (method, url, { session = 'admin-session', origin = BASE_URL, payload } = {}) => app.inject({
    method, url, payload,
    headers: origin ? { origin } : {},
    cookies: session ? { '__Host-nicolabz_sid': session } : {}
  });
  const createToken = async (payload = {}, options = {}) => (await request('POST', TOKENS_URL, {
    payload: { name: 'Cortex', apps: ['batch-and-co'], ...payload }, ...options
  })).json();
  const exportApp = (token, appId = 'batch-and-co', headers = {}) => app.inject({
    method: 'GET', url: `/api/export/${appId}`,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }
  });
  return { app, config, database, repo, registry, users, fake, request, createToken, exportApp,
    advance: ms => { time += ms; } };
}

const codeOf = response => [response.statusCode, response.json().error?.code];

test('Une base en version 2 est migrée sans perte', t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'identity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'identity.sqlite');
  const legacy = new Database(filename);
  for (const migration of ['001-initial.sql', '002-client-apps.sql']) {
    legacy.exec(readFileSync(new URL(`../src/db/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  legacy.exec(`INSERT INTO users (google_sub, email, created_at, updated_at) VALUES ('sub', 'user@example.org', 1, 1);
    INSERT INTO client_apps VALUES ('pecule', 1, 1, 1, 1, NULL);
    INSERT INTO client_app_origins VALUES ('https://pecule.example.org', 'pecule');
    INSERT INTO sync_files VALUES (1, 'pecule', 'drive-file-id');`);
  legacy.pragma('user_version = 2');
  legacy.close();

  const database = openDatabase(filename);
  t.after(() => database.close());
  const repo = createRepositories(database);
  assert.equal(database.pragma('user_version', { simple: true }), 3);
  assert.deepEqual(repo.clientApps.list().map(app => [app.id, app.origins, app.multiple]),
    [['pecule', ['https://pecule.example.org'], true]]);
  assert.equal(repo.sync.getFileId(1, 'pecule'), 'drive-file-id');
  assert.deepEqual(repo.exportTokens.list(1), []);
});

test('Un jeton est montré une fois, jamais enregistré en clair, et expire après un an par défaut', async t => {
  const { request, database } = await fixture(t);
  const response = await request('POST', TOKENS_URL, {
    payload: { name: '  Cortex ', apps: ['pecule', 'batch-and-co'] }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.headers['cache-control'], 'no-store');
  const { token, exportToken } = response.json();
  assert.match(token, /^nzx_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(exportToken, {
    id: exportToken.id, name: 'Cortex', apps: ['batch-and-co', 'pecule'],
    createdAt: NOW, expiresAt: NOW + 365 * DAY_MS, lastUsedAt: null
  });

  const list = await request('GET', TOKENS_URL);
  assert.equal(list.headers['cache-control'], 'no-store');
  assert.deepEqual(list.json(), { exportTokens: [exportToken] });
  const stored = JSON.stringify(database.prepare('SELECT * FROM export_tokens').all());
  assert.equal(stored.includes(token) || stored.includes(token.slice(4)), false);
});

test('La gestion des jetons est réservée à l’administrateur et à l’origine du service', async t => {
  const { request, createToken, repo, users } = await fixture(t);
  const { exportToken } = await createToken();
  const payload = { name: 'Cortex', apps: ['batch-and-co'] };
  for (const [method, url, body] of [['GET', TOKENS_URL], ['POST', TOKENS_URL, payload],
    ['DELETE', `${TOKENS_URL}/${exportToken.id}`]]) {
    assert.deepEqual(codeOf(await request(method, url, { session: null, payload: body })), [401, 'UNAUTHENTICATED']);
    assert.deepEqual(codeOf(await request(method, url, { session: 'member-session', payload: body })), [403, 'ADMIN_REQUIRED']);
    assert.deepEqual(codeOf(await request(method, url, { origin: BATCH, payload: body })), [403, 'ORIGIN_FORBIDDEN']);
    if (method !== 'GET') {
      assert.deepEqual(codeOf(await request(method, url, { origin: null, payload: body })), [403, 'ORIGIN_FORBIDDEN']);
    }
  }
  assert.equal(repo.exportTokens.list(users.admin.id).length, 1);
});

test('Un administrateur ne voit et ne supprime que ses propres jetons', async t => {
  const { request, createToken } = await fixture(t);
  const { exportToken } = await createToken();
  const url = `${TOKENS_URL}/${exportToken.id}`;
  assert.deepEqual((await request('GET', TOKENS_URL, { session: 'other-session' })).json(), { exportTokens: [] });
  assert.deepEqual(codeOf(await request('DELETE', url, { session: 'other-session' })), [404, 'EXPORT_TOKEN_NOT_FOUND']);
  assert.deepEqual((await request('DELETE', url)).json(), { ok: true });
  assert.deepEqual(codeOf(await request('DELETE', url)), [404, 'EXPORT_TOKEN_NOT_FOUND']);
});

test('Les demandes de jeton invalides sont refusées', async t => {
  const { request, registry, createToken } = await fixture(t);
  registry.update('pecule', { revoked: true });
  const apps = ['batch-and-co'];
  const cases = [
    [{ name: '   ', apps }, 'VALIDATION_FAILED'],
    [{ name: 'x'.repeat(61), apps }, 'VALIDATION_FAILED'],
    [{ name: 'Cortex', apps: [] }, 'VALIDATION_FAILED'],
    [{ name: 'Cortex', apps: ['batch-and-co', 'batch-and-co'] }, 'VALIDATION_FAILED'],
    [{ name: 'Cortex', apps, expiresInDays: 0 }, 'VALIDATION_FAILED'],
    [{ name: 'Cortex', apps: ['inconnue'] }, 'UNKNOWN_APP'],
    [{ name: 'Cortex', apps: ['demo'] }, 'UNKNOWN_APP'],
    [{ name: 'Cortex', apps: ['batch-and-co', 'pecule'] }, 'UNKNOWN_APP']
  ];
  for (const [payload, code] of cases) {
    assert.deepEqual(codeOf(await request('POST', TOKENS_URL, { payload })), [400, code]);
  }
  for (let count = 0; count < 10; count += 1) assert.ok((await createToken()).token);
  assert.equal((await createToken()).error.code, 'EXPORT_TOKEN_LIMIT');
  assert.ok((await createToken({}, { session: 'other-session' })).token);
});

test('Un jeton expiré est refusé, un jeton sans expiration reste valable', async t => {
  const { createToken, exportApp, advance } = await fixture(t);
  const short = await createToken({ expiresInDays: 30 });
  const permanent = await createToken({ expiresInDays: null });
  assert.equal(permanent.exportToken.expiresAt, null);
  advance(30 * DAY_MS - 1);
  assert.equal((await exportApp(short.token)).statusCode, 200);
  advance(1);
  assert.deepEqual(codeOf(await exportApp(short.token)), [401, 'INVALID_EXPORT_TOKEN']);
  assert.equal((await exportApp(permanent.token)).statusCode, 200);
});

test('L’export réunit le fichier unique puis les fichiers nommés, même sans l’option multiple', async t => {
  const { createToken, exportApp, fake, request } = await fixture(t);
  const { token } = await createToken();
  const empty = await exportApp(token);
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.headers['cache-control'], 'no-store');
  assert.deepEqual(empty.json(), { appId: 'batch-and-co', exportedAt: new Date(NOW).toISOString(), files: [] });

  const single = fake.addSingle('admin', 'batch-and-co', 42, { lots: [1] });
  const updatedAt = '2026-12-23T21:10:00.000Z';
  assert.deepEqual((await exportApp(token)).json().files, [{ name: null, version: 42, updatedAt, data: { lots: [1] } }]);

  fake.addNamed('admin', 'batch-and-co', '2026-12.json', 2, [12]);
  fake.addNamed('admin', 'batch-and-co', '2026-11.json', 1, [11]);
  const named = [
    { name: '2026-11.json', version: 1, updatedAt, data: [11] },
    { name: '2026-12.json', version: 2, updatedAt, data: [12] }
  ];
  assert.deepEqual((await exportApp(token)).json().files,
    [{ name: null, version: 42, updatedAt, data: { lots: [1] } }, ...named]);

  // L'identifiant mémorisé du fichier unique ne correspond plus à rien.
  fake.files.splice(fake.files.indexOf(single), 1);
  assert.deepEqual((await exportApp(token)).json().files, named);

  const [stored] = (await request('GET', TOKENS_URL)).json().exportTokens;
  assert.equal(stored.lastUsedAt, NOW);
});

test('Un fichier illisible fait échouer tout l’export', async t => {
  const { createToken, exportApp, fake } = await fixture(t);
  const { token } = await createToken();
  fake.addSingle('admin', 'batch-and-co', 1, { ok: true });
  const broken = fake.addNamed('admin', 'batch-and-co', 'broken.json', 1, {});
  broken.document = { schemaVersion: 1, appId: 'pecule' };
  const response = await exportApp(token);
  assert.deepEqual(codeOf(response), [502, 'INVALID_DRIVE_DOCUMENT']);
  assert.equal(response.json().files, undefined);
});

test('Sans jeton valable, la réponse est toujours 401 et Drive n’est pas lu', async t => {
  const { app, createToken, exportApp, request, fake } = await fixture(t);
  const { token, exportToken } = await createToken();
  const cookieOnly = await request('GET', '/api/export/batch-and-co');
  const wrongScheme = await app.inject({ method: 'GET', url: '/api/export/batch-and-co',
    headers: { authorization: `Basic ${token}` } });
  await request('DELETE', `${TOKENS_URL}/${exportToken.id}`);
  const responses = [cookieOnly, wrongScheme, await exportApp(), await exportApp('nzx_court'),
    await exportApp(`nzx_${'a'.repeat(43)}`), await exportApp(token)];
  for (const response of responses) {
    assert.deepEqual(codeOf(response), [401, 'INVALID_EXPORT_TOKEN']);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  assert.equal(fake.calls.length, 0);
});

test('Une application non cochée, inconnue ou révoquée donne la même réponse 403', async t => {
  const { createToken, exportApp, registry } = await fixture(t);
  const { token } = await createToken();
  const refused = [await exportApp(token, 'pecule'), await exportApp(token, 'inconnue'), await exportApp(token, 'demo')];
  registry.update('batch-and-co', { revoked: true });
  refused.push(await exportApp(token));
  for (const response of refused) {
    assert.deepEqual(codeOf(response), [403, 'EXPORT_NOT_ALLOWED']);
    assert.equal(response.body, refused[0].body);
  }
  registry.update('batch-and-co', { revoked: false });
  assert.equal((await exportApp(token)).statusCode, 200);
});

test('Un compte retiré des administrateurs ou des comptes autorisés perd l’accès', async t => {
  const { createToken, exportApp, config } = await fixture(t);
  const { token } = await createToken();
  config.adminEmails.delete('admin@example.org');
  assert.deepEqual(codeOf(await exportApp(token)), [401, 'INVALID_EXPORT_TOKEN']);
  config.adminEmails.add('admin@example.org');
  config.allowedEmails.add('other@example.org');
  assert.deepEqual(codeOf(await exportApp(token)), [401, 'INVALID_EXPORT_TOKEN']);
  config.allowedEmails.add('admin@example.org');
  assert.equal((await exportApp(token)).statusCode, 200);
});

test('Chaque jeton ne lit que les données de son propriétaire', async t => {
  const { createToken, exportApp, fake } = await fixture(t);
  const first = await createToken();
  const second = await createToken({}, { session: 'other-session' });
  fake.addSingle('admin', 'batch-and-co', 1, { owner: 'admin' });
  fake.addNamed('other', 'batch-and-co', 'one.json', 1, { owner: 'other' });
  const read = async (token, appId) => (await exportApp(token, appId)).json().files.map(file => file.data.owner);
  assert.deepEqual(await read(first.token), ['admin']);
  assert.deepEqual(await read(second.token), ['other']);
  assert.deepEqual(await read(first.token, `batch-and-co?userId=2`), ['admin']);
});

test('Une page web ne peut pas envoyer le jeton', async t => {
  const { app } = await fixture(t);
  const preflight = await app.inject({ method: 'OPTIONS', url: '/api/export/batch-and-co', headers: {
    origin: BATCH, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization'
  } });
  assert.doesNotMatch(preflight.headers['access-control-allow-headers'], /authorization/i);
});

test('Le dossier est cherché une fois, le jeton Google demandé une fois, quatre lectures au plus à la fois', async t => {
  const { createToken, exportApp, fake } = await fixture(t);
  const { token } = await createToken();
  for (let index = 0; index < 12; index += 1) fake.addNamed('admin', 'batch-and-co', `f${index}.json`, 1, {});
  assert.equal((await exportApp(token)).json().files.length, 12);
  assert.equal(fake.calls.filter(call => call.query?.includes(FOLDER_MIME)).length, 1);
  assert.equal(fake.state.accessTokens, 1);
  assert.equal(fake.state.maxActiveReads, 4);
});

test('Les limites sont vérifiées sur les métadonnées, avant tout téléchargement', async t => {
  const { createToken, exportApp, fake } = await fixture(t);
  const { token } = await createToken();
  const single = fake.addSingle('admin', 'batch-and-co', 1, {});
  single.size = 50 * 1024 * 1024 + 1;
  assert.deepEqual(codeOf(await exportApp(token)), [413, 'EXPORT_TOO_LARGE']);
  single.size = 50 * 1024 * 1024;
  assert.equal((await exportApp(token)).statusCode, 200);

  fake.calls.length = 0;
  single.size = undefined;
  for (let index = 0; index < 200; index += 1) fake.addNamed('admin', 'batch-and-co', `f${index}.json`, 1, {});
  assert.deepEqual(codeOf(await exportApp(token)), [413, 'EXPORT_TOO_LARGE']);
  assert.equal(fake.calls.filter(call => call.kind === 'read').length, 0);
  fake.files.pop();
  assert.equal((await exportApp(token)).json().files.length, 200);
});

test('Un second export simultané est refusé, puis de nouveau possible après une erreur Drive', async t => {
  const { createToken, exportApp, fake } = await fixture(t);
  const { token } = await createToken();
  const otherToken = await createToken();
  let release;
  const started = new Promise(resolve => {
    fake.state.intercept = () => new Promise(done => {
      release = () => done(new Response('', { status: 500 }));
      resolve();
    });
  });
  const first = exportApp(token);
  await started;
  assert.deepEqual(codeOf(await exportApp(token)), [429, 'EXPORT_IN_PROGRESS']);
  fake.state.intercept = null;
  assert.equal((await exportApp(otherToken.token)).statusCode, 200);
  release();
  assert.deepEqual(codeOf(await first), [502, 'DRIVE_API_FAILED']);
  assert.equal((await exportApp(token)).statusCode, 200);
});

test('Le délai maximal donne une erreur claire, interrompt Drive et rend le verrou', async t => {
  const { createToken, exportApp, fake } = await fixture(t, { exportTimeoutMs: 30 });
  const { token } = await createToken();
  const signals = [];
  // Ne réagit pas à l'interruption : la réponse ne doit pas en dépendre.
  fake.state.intercept = ({ signal }) => { signals.push(signal); return new Promise(() => {}); };
  assert.deepEqual(codeOf(await exportApp(token)), [504, 'EXPORT_TIMEOUT']);
  assert.ok(signals.length && signals.every(signal => signal.aborted));
  fake.state.intercept = null;
  assert.equal((await exportApp(token)).statusCode, 200);
});

test('La déconnexion du client interrompt l’export et rend le verrou', async t => {
  const { app, createToken, exportApp, fake } = await fixture(t);
  const { token } = await createToken();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const aborted = new Promise(resolve => {
    fake.state.intercept = ({ signal }) => new Promise((_done, reject) => {
      signal.addEventListener('abort', () => { reject(signal.reason); resolve(); });
      client.destroy();
    });
  });
  const client = http.get({
    port: app.server.address().port, path: '/api/export/batch-and-co', headers: { authorization: `Bearer ${token}` }
  });
  client.on('error', () => {});
  await aborted;
  fake.state.intercept = null;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await exportApp(token)).statusCode, 200);
});

test('Drive non connecté ou refusé garde ses codes habituels', async t => {
  const { createToken, exportApp, fake, repo, users } = await fixture(t);
  const { token } = await createToken();
  fake.state.intercept = async () => new Response('', { status: 401 });
  assert.deepEqual(codeOf(await exportApp(token)), [409, 'DRIVE_ACCESS_DENIED']);
  repo.drive.disconnect(users.admin.id);
  assert.deepEqual(codeOf(await exportApp(token)), [409, 'DRIVE_NOT_CONNECTED']);
});

test('Sans ADMIN_EMAILS, ni l’export ni les jetons n’existent', async t => {
  const { request } = await fixture(t, { env: { ADMIN_EMAILS: '' } });
  for (const url of ['/api/export/batch-and-co', TOKENS_URL, '/admin/access']) {
    assert.equal((await request('GET', url)).statusCode, 404);
  }
});

test('La page des accès est servie sans donnée et sa connexion y revient', async t => {
  const { request } = await fixture(t);
  const page = await request('GET', '/admin/access', { session: null });
  assert.equal(page.statusCode, 200);
  assert.doesNotMatch(page.body, /batch-and-co|<script(?![^>]*src=)[^>]*>/);
  assert.equal((await request('GET', '/admin/access.js')).statusCode, 200);
  const login = await request('GET', '/admin/login?page=access', { session: null });
  assert.equal(new URL(login.headers.location).searchParams.get('return_to'), `${BASE_URL}/admin/access`);
});
