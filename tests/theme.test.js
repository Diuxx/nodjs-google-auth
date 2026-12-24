import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/http/app.js';

const PAGES = ['/', '/demo', '/admin', '/admin/applications', '/admin/access'];

async function createTestApp(t) {
  const config = loadConfig({
    NODE_ENV: 'production', PUBLIC_BASE_URL: 'https://auth.example.org',
    GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret',
    TOKEN_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString('base64'), ADMIN_EMAILS: 'admin@example.org'
  });
  const app = await createApp({ config, repo: {}, auth: {}, google: {}, sync: {}, drive: {}, database: {} });
  t.after(() => app.close());
  return url => app.inject({ method: 'GET', url });
}

test('Toutes les pages partagent le header du design system et signalent la page courante', async t => {
  const get = await createTestApp(t);
  for (const url of PAGES) {
    const { body } = await get(url);
    assert.equal(body.match(/<header class="nz-header">/g).length, 1);
    assert.doesNotMatch(body, /<!-- layout:/);
    assert.deepEqual([...body.matchAll(/href="([^"]+)" aria-current="page"/g)].map(match => match[1]), [url]);
    const links = [...body.matchAll(/class="nz-nav-link" href="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(links, PAGES);
  }
});

test('La connexion depuis le header d’une page admin y revient', async t => {
  const get = await createTestApp(t);
  assert.match((await get('/')).body, /data-login href="\/demo\/login"/);
  assert.match((await get('/admin/access')).body, /data-login href="\/admin\/login\?page=access"/);
});

test('Chaque ressource et chaque icône citée par les pages est servie', async t => {
  const get = await createTestApp(t);
  const sprite = (await get('/theme/icons.svg')).body;
  for (const url of PAGES) {
    const { body } = await get(url);
    const assets = [...body.matchAll(/(?:src|<link[^>]*href)="([^"]+)"/g)].map(match => match[1]);
    for (const asset of new Set(assets)) assert.equal((await get(asset)).statusCode, 200, asset);
    for (const [, icon] of body.matchAll(/icons\.svg#([a-z0-9-]+)/g)) assert.ok(sprite.includes(`id="${icon}"`), icon);
  }
  // Importée par components.css.
  assert.equal((await get('/theme/tables.css')).statusCode, 200);
});
