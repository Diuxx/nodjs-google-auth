import { AppError, requireCondition } from '../../lib/errors.js';

function bearerToken(request) {
  return /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
}

/**
 * Appelée par des programmes, jamais par une page web : la session est ignorée
 * et CORS n'autorise pas l'en-tête Authorization.
 */
export function registerExportRoutes(app, { config, repo, sync, exportTokens, isAllowed, isAdmin }) {
  function requireExportToken(request) {
    const token = exportTokens.find(bearerToken(request));
    const user = token && repo.users.findById(token.userId);
    requireCondition(user && isAllowed(user) && isAdmin(user),
      401, 'INVALID_EXPORT_TOKEN', 'Jeton d’export absent, invalide ou expiré.');
    return token;
  }

  // Sans route HEAD, qui lirait tout Drive pour ne rien renvoyer.
  app.get('/api/export/:appId', { exposeHeadRoute: false }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const token = requireExportToken(request);
    const { appId } = request.params;
    // Même réponse dans tous les cas, pour ne pas révéler quelles applications existent.
    requireCondition(token.apps.includes(appId) && config.clientApps.apps.has(appId),
      403, 'EXPORT_NOT_ALLOWED', 'Ce jeton ne donne pas accès à cette application.');

    const disconnection = new AbortController();
    reply.raw.once('close', () => disconnection.abort(
      new AppError(499, 'CLIENT_DISCONNECTED', 'Le client a interrompu la requête.')));
    return exportTokens.runExclusive(token.id,
      () => sync.exportApp(token.userId, appId, { signal: disconnection.signal }));
  });
}
