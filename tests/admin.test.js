import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/database.js';
import { createRepositories } from '../src/db/repositories.js';
import { createAuthService } from '../src/auth/auth-service.js';
import { createApp } from '../src/http/app.js';

const BASE_URL = 'https://auth.example.org';
const NOW = 1_700_000_000_000;

function configFor(overrides = {}) {
  return loadConfig({
    NODE_ENV: 'production',
    PUBLIC_BASE_URL: BASE_URL,
    GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'test-secret',
    TOKEN_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString('base64'),
    CLIENT_APPS_JSON: '[{"id":"todo","origins":["https://todo.example.org"]}]',
    ...overrides
  });
}

async function fixture(t, overrides = { ADMIN_EMAILS: 'Admin@Example.org' }) {
  const config = configFor(overrides);
  const database = openDatabase(':memory:');
  let time = NOW;
  const clock = () => time;
  const repo = createRepositories(database, clock);
  const google = { buildAuthorizationUrl: () => 'https://accounts.google.com/o/oauth2/v2/auth' };
  const auth = createAuthService({ config, repo, google, clock });

  const admin = repo.users.upsert({ sub: 'sub-admin', email: 'admin@example.org', name: 'Admin', picture: null });
  time += 1000;
  const member = repo.users.upsert({ sub: 'sub-member', email: 'member@example.org', name: null, picture: null });
  repo.sessions.create('admin-session', admin.id, NOW + 60_000);
  repo.sessions.create('member-session', member.id, NOW + 60_000);
  repo.drive.saveEncryptedToken(member.id, 'encrypted-refresh');

  const app = await createApp({ config, repo, auth, google, sync: {}, drive: {}, database });
  t.after(async () => { await app.close(); database.close(); });
  const listUsers = (session, headers = {}) => app.inject({
    method: 'GET', url: '/api/admin/users', headers,
    cookies: session ? { '__Host-nicolabz_sid': session } : {}
  });
  return { app, repo, admin, member, listUsers, advance: ms => { time += ms; } };
}

test('ADMIN_EMAILS est facultatif, normalisé et cohérent avec ALLOWED_EMAILS', () => {
  assert.equal(configFor().adminEmails.size, 0);
  assert.deepEqual([...configFor({ ADMIN_EMAILS: ' A@Example.org, b@example.org ,' }).adminEmails],
    ['a@example.org', 'b@example.org']);
  assert.throws(() => configFor({ ADMIN_EMAILS: 'pas-une-adresse' }), /ADMIN_EMAILS/);
  assert.throws(() => configFor({ ADMIN_EMAILS: 'a@example.org', ALLOWED_EMAILS: 'b@example.org' }), /ALLOWED_EMAILS/);
  assert.doesNotThrow(() => configFor({ ADMIN_EMAILS: 'a@example.org', ALLOWED_EMAILS: 'A@example.org,b@example.org' }));
});

test('Sans ADMIN_EMAILS, les routes admin n’existent pas', async t => {
  const { app } = await fixture(t, {});
  for (const url of ['/admin', '/admin/login', '/admin/admin.js', '/api/admin/users']) {
    assert.equal((await app.inject({ method: 'GET', url })).statusCode, 404);
  }
});

test('La liste des comptes est réservée aux administrateurs', async t => {
  const { listUsers } = await fixture(t);
  const anonymous = await listUsers();
  assert.equal(anonymous.statusCode, 401);
  const member = await listUsers('member-session');
  assert.equal(member.statusCode, 403);
  assert.equal(member.json().error.code, 'ADMIN_REQUIRED');
  assert.doesNotMatch(anonymous.body + member.body, /example\.org/);
});

test('L’administrateur voit les comptes sans donnée sensible, du plus récent au plus ancien', async t => {
  const { listUsers, admin, member } = await fixture(t);
  const response = await listUsers('admin-session');
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.json(), { users: [
    { id: member.id, email: 'member@example.org', name: null, firstLoginAt: NOW + 1000, lastLoginAt: NOW + 1000,
      hasActiveSession: true, driveConnected: true },
    { id: admin.id, email: 'admin@example.org', name: 'Admin', firstLoginAt: NOW, lastLoginAt: NOW,
      hasActiveSession: true, driveConnected: false }
  ] });
});

test('Une reconnexion met à jour la dernière connexion et une session expirée devient inactive', async t => {
  const { repo, admin, advance } = await fixture(t);
  advance(120_000);
  repo.users.upsert({ sub: 'sub-admin', email: 'admin@example.org', name: 'Admin', picture: null });
  const [latest] = repo.users.listAccounts();
  assert.equal(latest.id, admin.id);
  assert.equal(latest.firstLoginAt, NOW);
  assert.equal(latest.lastLoginAt, NOW + 121_000);
  assert.equal(latest.hasActiveSession, false);
});

test('Une application cliente ne peut pas lire les comptes avec la session de l’administrateur', async t => {
  const { listUsers } = await fixture(t);
  for (const origin of ['https://todo.example.org', 'https://evil.example', 'null']) {
    const response = await listUsers('admin-session', { origin });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().error.code, 'ORIGIN_FORBIDDEN');
  }
  assert.equal((await listUsers('admin-session', { origin: BASE_URL })).statusCode, 200);
});

test('La page admin est servie sans donnée et sa connexion revient sur /admin', async t => {
  const { app } = await fixture(t);
  const page = await app.inject({ method: 'GET', url: '/admin' });
  assert.equal(page.statusCode, 200);
  assert.match(page.headers['content-type'], /^text\/html/);
  assert.doesNotMatch(page.body, /example\.org/);
  assert.doesNotMatch(page.body, /<script(?![^>]*src=)[^>]*>/);

  const login = await app.inject({ method: 'GET', url: '/admin/login' });
  const start = new URL(login.headers.location);
  assert.equal(start.origin + start.pathname, `${BASE_URL}/auth/google/start`);
  assert.equal(start.searchParams.get('return_to'), `${BASE_URL}/admin`);
  const google = await app.inject({ method: 'GET', url: start.pathname + start.search });
  assert.equal(google.statusCode, 302);
  assert.match(google.headers.location, /^https:\/\/accounts\.google\.com\//);
});

test('Le menu d’administration est signalé au seul administrateur, depuis le service uniquement', async t => {
  const { app } = await fixture(t);
  const access = (session, headers = {}) => app.inject({
    method: 'GET', url: '/api/home/access', headers,
    cookies: session ? { '__Host-nicolabz_sid': session } : {}
  });
  assert.deepEqual((await access('admin-session')).json(), { isAdmin: true });
  assert.deepEqual((await access('member-session')).json(), { isAdmin: false });
  assert.deepEqual((await access()).json(), { isAdmin: false });
  assert.equal((await access('admin-session', { origin: 'https://todo.example.org' })).statusCode, 403);

  for (const url of ['/', '/demo']) {
    const page = await app.inject({ method: 'GET', url });
    for (const path of ['/admin', '/admin/applications', '/admin/access']) {
      assert.ok(page.body.includes(`<a class="nz-nav-link" href="${path}" data-admin hidden>`));
    }
  }
});
