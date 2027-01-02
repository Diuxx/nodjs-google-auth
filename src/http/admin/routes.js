import { readFileSync } from 'node:fs';
import { BINARY_TYPES, MAX_MIB } from '../../lib/binary-policy.js';
import { APP_COLORS } from '../../lib/app-presentation.js';
import { googleStartUrl } from '../google-start.js';
import { sendIcon } from '../icon.js';
import { readPage } from '../layout/page.js';
import { requireCondition } from '../../lib/errors.js';

const pages = [
  { route: '/admin', filename: 'index.html', loginPath: '/admin/login' },
  { route: '/admin/applications', filename: 'applications.html', loginPath: '/admin/login?page=applications' },
  { route: '/admin/access', filename: 'access.html', loginPath: '/admin/login?page=access' }
].map(({ route, filename, loginPath }) => ({
  route,
  contentType: 'text/html; charset=utf-8',
  content: readPage(new URL(filename, import.meta.url), { currentPath: route, loginPath })
}));
const assets = [
  ...['admin', 'dashboard', 'applications'].map(name => (
    { route: `/admin/${name}.css`, filename: `${name}.css`, contentType: 'text/css; charset=utf-8' })),
  ...['admin', 'applications', 'access'].map(name => (
    { route: `/admin/${name}.js`, filename: `${name}.js`, contentType: 'text/javascript; charset=utf-8' }))
].map(asset => ({
  ...asset,
  content: readFileSync(new URL(asset.filename, import.meta.url))
}));

const appSettings = {
  name: { type: 'string', maxLength: 40, pattern: '\\S' },
  description: { type: 'string', maxLength: 120 },
  color: { enum: APP_COLORS },
  // Fichier SVG, PNG ou WebP en base64 ; null retire l'icône.
  icon: { type: ['string', 'null'] },
  origins: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', maxLength: 255 } },
  requiresDrive: { type: 'boolean' },
  multiple: { type: 'boolean' },
  binaryFiles: { type: 'boolean' },
  binaryMaxMiB: { type: 'integer', minimum: 1, maximum: MAX_MIB },
  binaryTypes: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: BINARY_TYPES } }
};
const createAppSchema = {
  body: {
    type: 'object', required: ['id', 'origins'], additionalProperties: false,
    properties: { id: { type: 'string', maxLength: 40 }, ...appSettings }
  }
};
const updateAppSchema = {
  body: {
    type: 'object', minProperties: 1, additionalProperties: false,
    properties: { ...appSettings, revoked: { type: 'boolean' } }
  }
};

const createExportTokenSchema = {
  body: {
    type: 'object', required: ['name', 'apps'], additionalProperties: false,
    properties: {
      name: { type: 'string', maxLength: 60, pattern: '\\S' },
      apps: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string', maxLength: 40 } },
      expiresInDays: { type: ['integer', 'null'], minimum: 1, maximum: 3650, default: 365 }
    }
  }
};
const exportTokenIdSchema = {
  params: { type: 'object', properties: { id: { type: 'integer', minimum: 1 } } }
};
const loginReturnPaths = new Map([
  ['applications', '/admin/applications'],
  ['access', '/admin/access']
]);

/**
 * Les pages servies ne contiennent aucune donnée : elles proviennent
 * uniquement de /api/admin/*, qui vérifie les droits à chaque requête.
 */
export function registerAdminRoutes(app, { config, repo, clientAppRegistry, exportTokens, requireAdmin, requireAdminRead }) {
  // Le navigateur envoie toujours Origin sur une écriture : son absence est refusée.
  function requireAdminWrite(request) {
    requireCondition(request.headers.origin === config.publicBaseUrl,
      403, 'ORIGIN_FORBIDDEN', 'Origine non autorisée.');
    return requireAdmin(request);
  }

  for (const asset of [...pages, ...assets]) {
    app.get(asset.route, (_request, reply) => reply
      .header('Cache-Control', 'no-store')
      .type(asset.contentType)
      .send(asset.content));
  }

  app.get('/admin/login', (request, reply) => {
    const returnPath = loginReturnPaths.get(request.query.page) ?? '/admin';
    return reply.redirect(googleStartUrl(config.publicBaseUrl, 'login', returnPath));
  });

  app.get('/api/admin/users', async (request, reply) => {
    requireAdminRead(request);
    return reply.header('Cache-Control', 'no-store').send({ users: repo.users.listAccounts() });
  });

  app.get('/api/admin/applications', async (request, reply) => {
    requireAdminRead(request);
    return reply.header('Cache-Control', 'no-store').send({ applications: clientAppRegistry.list() });
  });

  app.get('/api/admin/applications/:appId/icon', async (request, reply) => {
    requireAdminRead(request);
    return sendIcon(reply, clientAppRegistry.findIcon(request.params.appId));
  });

  app.post('/api/admin/applications', { schema: createAppSchema }, async (request, reply) => {
    requireAdminWrite(request);
    return reply.code(201).send({ application: clientAppRegistry.add(request.body) });
  });

  app.patch('/api/admin/applications/:appId', { schema: updateAppSchema }, async request => {
    requireAdminWrite(request);
    return { application: clientAppRegistry.update(request.params.appId, request.body) };
  });

  // Chaque administrateur ne voit et ne gère que ses propres jetons.
  app.get('/api/admin/export-tokens', async (request, reply) => {
    const user = requireAdminRead(request);
    return reply.header('Cache-Control', 'no-store').send({ exportTokens: exportTokens.list(user.id) });
  });

  app.post('/api/admin/export-tokens', { schema: createExportTokenSchema }, async (request, reply) => {
    const user = requireAdminWrite(request);
    return reply.code(201).header('Cache-Control', 'no-store').send(exportTokens.create(user.id, request.body));
  });

  app.delete('/api/admin/export-tokens/:id', { schema: exportTokenIdSchema }, async (request, reply) => {
    const user = requireAdminWrite(request);
    exportTokens.remove(user.id, request.params.id);
    return reply.header('Cache-Control', 'no-store').send({ ok: true });
  });
}
