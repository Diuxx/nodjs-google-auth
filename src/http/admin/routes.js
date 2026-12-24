import { readFileSync } from 'node:fs';
import { requireCondition } from '../../lib/errors.js';

const assets = [
  { route: '/admin', filename: 'index.html', contentType: 'text/html; charset=utf-8' },
  { route: '/admin/applications', filename: 'applications.html', contentType: 'text/html; charset=utf-8' },
  { route: '/admin/admin.css', filename: 'admin.css', contentType: 'text/css; charset=utf-8' },
  { route: '/admin/admin.js', filename: 'admin.js', contentType: 'text/javascript; charset=utf-8' },
  { route: '/admin/applications.js', filename: 'applications.js', contentType: 'text/javascript; charset=utf-8' }
].map(asset => ({
  ...asset,
  content: readFileSync(new URL(asset.filename, import.meta.url))
}));

const appSettings = {
  origins: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', maxLength: 255 } },
  requiresDrive: { type: 'boolean' },
  multiple: { type: 'boolean' }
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

/**
 * Les pages servies ne contiennent aucune donnée : elles proviennent
 * uniquement de /api/admin/*, qui vérifie les droits à chaque requête.
 */
export function registerAdminRoutes(app, { config, repo, clientAppRegistry, requireUser, isAdmin, requireServiceOrigin }) {
  function requireAdmin(request) {
    const user = requireUser(request);
    requireCondition(isAdmin(user),
      403, 'ADMIN_REQUIRED', 'Ce compte n’est pas administrateur.');
    return user;
  }

  // Le navigateur envoie toujours Origin sur une écriture : son absence est refusée.
  function requireAdminWrite(request) {
    requireCondition(request.headers.origin === config.publicBaseUrl,
      403, 'ORIGIN_FORBIDDEN', 'Origine non autorisée.');
    requireAdmin(request);
  }

  for (const asset of assets) {
    app.get(asset.route, (_request, reply) => reply
      .header('Cache-Control', 'no-store')
      .type(asset.contentType)
      .send(asset.content));
  }

  app.get('/admin/login', (request, reply) => {
    // L'application interne « demo » est la seule associée à l'origine du service.
    const url = new URL('/auth/google/start', config.publicBaseUrl);
    url.searchParams.set('app', 'demo');
    const returnPath = request.query.page === 'applications' ? '/admin/applications' : '/admin';
    url.searchParams.set('return_to', new URL(returnPath, config.publicBaseUrl).href);
    return reply.redirect(url.href);
  });

  app.get('/api/admin/users', async (request, reply) => {
    requireServiceOrigin(request);
    requireAdmin(request);
    return reply.header('Cache-Control', 'no-store').send({ users: repo.users.listAccounts() });
  });

  app.get('/api/admin/applications', async (request, reply) => {
    requireServiceOrigin(request);
    requireAdmin(request);
    return reply.header('Cache-Control', 'no-store').send({ applications: clientAppRegistry.list() });
  });

  app.post('/api/admin/applications', { schema: createAppSchema }, async (request, reply) => {
    requireAdminWrite(request);
    return reply.code(201).send({ application: clientAppRegistry.add(request.body) });
  });

  app.patch('/api/admin/applications/:appId', { schema: updateAppSchema }, async request => {
    requireAdminWrite(request);
    return { application: clientAppRegistry.update(request.params.appId, request.body) };
  });
}
