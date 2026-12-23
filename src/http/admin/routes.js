import { readFileSync } from 'node:fs';
import { requireCondition } from '../../lib/errors.js';

const assets = [
  { route: '/admin', filename: 'index.html', contentType: 'text/html; charset=utf-8' },
  { route: '/admin/admin.css', filename: 'admin.css', contentType: 'text/css; charset=utf-8' },
  { route: '/admin/admin.js', filename: 'admin.js', contentType: 'text/javascript; charset=utf-8' }
].map(asset => ({
  ...asset,
  content: readFileSync(new URL(asset.filename, import.meta.url))
}));

/**
 * La page servie ne contient aucune donnée : la liste des comptes provient
 * uniquement de /api/admin/users, qui vérifie les droits à chaque requête.
 */
export function registerAdminRoutes(app, { config, repo, requireUser }) {
  function requireAdmin(request) {
    const user = requireUser(request);
    requireCondition(config.adminEmails.has(user.email.toLowerCase()),
      403, 'ADMIN_REQUIRED', 'Ce compte n’est pas administrateur.');
    return user;
  }

  // CORS autorise les applications clientes à lire l'API avec le cookie de session.
  // Un GET de même origine n'envoie pas d'en-tête Origin ; tout autre appel lisible en envoie un.
  function requireServiceOrigin(request) {
    const { origin } = request.headers;
    requireCondition(origin === undefined || origin === config.publicBaseUrl,
      403, 'ORIGIN_FORBIDDEN', 'Origine non autorisée.');
  }

  for (const asset of assets) {
    app.get(asset.route, (_request, reply) => reply
      .header('Cache-Control', 'no-store')
      .type(asset.contentType)
      .send(asset.content));
  }

  app.get('/admin/login', (_request, reply) => {
    // L'application interne « demo » est la seule associée à l'origine du service.
    const url = new URL('/auth/google/start', config.publicBaseUrl);
    url.searchParams.set('app', 'demo');
    url.searchParams.set('return_to', new URL('/admin', config.publicBaseUrl).href);
    return reply.redirect(url.href);
  });

  app.get('/api/admin/users', async (request, reply) => {
    requireServiceOrigin(request);
    requireAdmin(request);
    return reply.header('Cache-Control', 'no-store').send({ users: repo.users.listAccounts() });
  });
}
