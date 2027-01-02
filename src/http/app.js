import { registerBinaryRoutes } from './binary-routes.js';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { AppError, requireCondition } from '../lib/errors.js';
import { requireAppOrigin } from '../lib/client-apps.js';
import { registerAdminRoutes } from './admin/routes.js';
import { registerDemoRoutes } from './demo/routes.js';
import { registerExportRoutes } from './export/routes.js';
import { registerHomeRoutes } from './home/routes.js';
import { registerPrivacyRoutes } from './privacy/routes.js';
import { registerServiceRoutes } from './service/routes.js';
import { registerThemeRoutes } from './theme/routes.js';
import { registerDemoTextRoutes } from './demo/text-routes.js';
import { cookieSettings, setSessionCookie, clearSessionCookie, setFlowCookie, clearFlowCookie } from './cookies.js';

export async function createApp({ config, repo, auth, google, sync, drive, binary, database, clientAppRegistry, exportTokens }) {
  const app = Fastify({
    logger: { redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie'] },
    disableRequestLogging: true, // Évite de journaliser les codes OAuth dans les URLs de callback.
    bodyLimit: 1024 * 1024
  });
  const cookies = cookieSettings(config.isProduction);

  await app.register(cookie);
  await app.register(cors, {
    credentials: true,
    origin: (origin, done) => done(null, origin && config.clientApps.origins.has(origin) ? origin : false),
    methods: ['GET', 'PUT', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-Identity-User']
  });
  await app.register(helmet, {
    referrerPolicy: { policy: 'no-referrer' },
    // Photo de profil Google affichée dans le header.
    contentSecurityPolicy: { directives: { imgSrc: ["'self'", 'data:', 'https://*.googleusercontent.com'] } }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    if (error.validation) {
      return reply.code(400).send({ error: { code: 'VALIDATION_FAILED', message: 'Requête invalide.' } });
    }
    if (error.statusCode === 413) {
      return reply.code(413).send({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Document trop volumineux (maximum 1 Mio).' } });
    }
    request.log.error(error);
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Erreur interne du serveur.' } });
  });

  function isAllowed(user) {
    return !config.allowedEmails.size || config.allowedEmails.has(user.email.toLowerCase());
  }

  function currentUser(request) {
    const user = repo.sessions.find(request.cookies[cookies.sessionName]);
    return user && isAllowed(user) ? user : undefined;
  }

  function requireUser(request) {
    const user = currentUser(request);
    requireCondition(user, 401, 'UNAUTHENTICATED', 'Connecte-toi avec Google.');
    return user;
  }

  // CORS autorise les applications clientes à lire l'API avec le cookie de session.
  // Un GET de même origine n'envoie pas d'en-tête Origin ; tout autre appel lisible en envoie un.
  function requireServiceOrigin(request) {
    const { origin } = request.headers;
    requireCondition(origin === undefined || origin === config.publicBaseUrl,
      403, 'ORIGIN_FORBIDDEN', 'Origine non autorisée.');
  }

  function isAdmin(user) {
    return Boolean(user && config.adminEmails.has(user.email.toLowerCase()));
  }

  function requireAdmin(request) {
    const user = requireUser(request);
    requireCondition(isAdmin(user), 403, 'ADMIN_REQUIRED', 'Ce compte n’est pas administrateur.');
    return user;
  }

  function requireAdminRead(request) {
    requireServiceOrigin(request);
    return requireAdmin(request);
  }

  // Pages réservées : les autres visiteurs reviennent à l'accueil, où ils peuvent se connecter.
  async function requireAdminPage(request, reply) {
    if (!isAdmin(currentUser(request))) return reply.header('Cache-Control', 'no-store').redirect('/');
  }

  function requireTrustedOrigin(request) {
    requireCondition(config.clientApps.origins.has(request.headers.origin),
      403, 'ORIGIN_FORBIDDEN', 'Origine non autorisée.');
  }

  function requireSyncAccess(request) {
    requireCondition(request.params.appId !== 'demo', 404, 'UNKNOWN_APP',
      'La démonstration est réservée à la connexion Google.');
    const user = requireUser(request);
    requireAppOrigin(config.clientApps, request.params.appId, request.headers.origin);
    return user;
  }

  function requireMultipleSyncAccess(request) {
    const user = requireSyncAccess(request);
    requireCondition(config.clientApps.multipleApps.has(request.params.appId),
      403, 'MULTIPLE_SYNC_DISABLED', 'La synchronisation multi-fichiers est désactivée pour cette application.');
    return user;
  }

  function beginFlow(type, request, reply) {
    const user = type === 'drive' ? requireUser(request) : null;
    const { browserToken, redirectUrl } = auth.start(type, request.query.app, request.query.return_to, user);
    setFlowCookie(reply, cookies, browserToken);
    return reply.redirect(redirectUrl);
  }

  async function endFlow(type, request, reply) {
    if (request.query.error) {
      throw new AppError(400, 'GOOGLE_AUTH_DECLINED', 'Authentification ou autorisation Google refusée.');
    }
    const oldToken = request.cookies[cookies.sessionName];
    const result = await auth.callback(type, request.query.state, request.query.code,
      request.cookies[cookies.flowName], currentUser(request));
    clearFlowCookie(reply, cookies);
    if (result.sessionToken) {
      repo.sessions.remove(oldToken);
      setSessionCookie(reply, cookies, result.sessionToken, config.sessionDurationMs);
    }
    return reply.redirect(result.returnUrl);
  }

  registerThemeRoutes(app);
  registerHomeRoutes(app, { repo, clientAppRegistry, publicBaseUrl: config.publicBaseUrl });
  registerPrivacyRoutes(app);
  if (config.adminEmails.size) {
    registerAdminRoutes(app, { config, repo, clientAppRegistry, exportTokens, requireAdmin, requireAdminRead });
    registerServiceRoutes(app, { repo, clientApps: config.clientApps, requireAdminPage, requireAdminRead });
    registerDemoRoutes(app, { publicBaseUrl: config.publicBaseUrl, requireAdminPage });
    registerDemoTextRoutes(app, { config, drive, requireAdmin });
    registerExportRoutes(app, { config, repo, sync, exportTokens, isAllowed, isAdmin });
  }

  app.get('/health', async () => {
    database.prepare('SELECT 1').get();
    return { status: 'ok' };
  });
  app.get('/auth/google/start', (request, reply) => beginFlow('login', request, reply));
  app.get('/auth/google/callback', (request, reply) => endFlow('login', request, reply));
  app.get('/auth/drive/start', (request, reply) => beginFlow('drive', request, reply));
  app.get('/auth/drive/callback', (request, reply) => endFlow('drive', request, reply));

  app.get('/api/session', async request => {
    const user = currentUser(request);
    return { authenticated: Boolean(user), user: user ? {
      id: user.id, email: user.email, name: user.name, picture: user.picture
    } : null, driveConnected: Boolean(user && repo.drive.getEncryptedToken(user.id)),
    driveReconnectRequired: Boolean(user && repo.drive.isReconnectRequired(user.id)) };
  });

  // Indique seulement aux pages du service s'il faut afficher le menu d'administration.
  app.get('/api/home/access', async (request, reply) => {
    requireServiceOrigin(request);
    return reply.header('Cache-Control', 'no-store').send({ isAdmin: isAdmin(currentUser(request)) });
  });

  app.post('/api/logout', async (request, reply) => {
    requireTrustedOrigin(request);
    repo.sessions.remove(request.cookies[cookies.sessionName]);
    clearSessionCookie(reply, cookies);
    return { ok: true };
  });

  app.post('/api/drive/disconnect', async (request, reply) => {
    requireTrustedOrigin(request);
    const user = requireUser(request);
    const encrypted = repo.drive.getEncryptedToken(user.id);
    if (encrypted) {
      try { await google.revoke(config.cipher.decrypt(encrypted)); }
      catch (error) { request.log.warn({ message: error.message }, 'Révocation Google impossible (jeton local supprimé)'); }
      repo.drive.disconnect(user.id);
    }
    return { ok: true };
  });

  app.get('/api/sync/:appId', async request => {
    const user = requireSyncAccess(request);
    return sync.get(user.id, request.params.appId);
  });

  app.get('/api/sync/:appId/files', async request => {
    const user = requireMultipleSyncAccess(request);
    return sync.listFiles(user.id, request.params.appId);
  });

  app.get('/api/sync/:appId/files/:name', async request => {
    const user = requireMultipleSyncAccess(request);
    return sync.getFile(user.id, request.params.appId, request.params.name);
  });

  app.put('/api/sync/:appId/files/:name', {
    schema: {
      body: {
        type: 'object', required: ['version', 'data'], additionalProperties: false,
        properties: {
          version: { type: 'integer', minimum: 0 },
          data: { anyOf: [{ type: 'object' }, { type: 'array' }] }
        }
      }
    }
  }, async request => {
    const user = requireMultipleSyncAccess(request);
    return sync.putFile(user.id, request.params.appId, request.params.name,
      request.body.version, request.body.data);
  });

  app.patch('/api/sync/:appId/files/:name', {
    schema: {
      body: {
        type: 'object', required: ['version', 'name'], additionalProperties: false,
        properties: {
          version: { type: 'integer', minimum: 1 },
          name: { type: 'string' }
        }
      }
    }
  }, async request => {
    const user = requireMultipleSyncAccess(request);
    return sync.renameFile(user.id, request.params.appId, request.params.name,
      request.body.name, request.body.version);
  });

  app.delete('/api/sync/:appId/files/:name', {
    schema: {
      querystring: {
        type: 'object', required: ['version'], additionalProperties: false,
        properties: { version: { type: 'integer', minimum: 1 } }
      }
    }
  }, async request => {
    const user = requireMultipleSyncAccess(request);
    return sync.deleteFile(user.id, request.params.appId, request.params.name, request.query.version);
  });

  app.put('/api/sync/:appId', {
    schema: {
      body: {
        type: 'object', required: ['version', 'data'], additionalProperties: false,
        properties: {
          version: { type: 'integer', minimum: 0 },
          data: { anyOf: [{ type: 'object' }, { type: 'array' }] }
        }
      }
    }
  }, async request => {
    const user = requireSyncAccess(request);
    return sync.put(user.id, request.params.appId, request.body.version, request.body.data);
  });

  if (binary) await app.register(registerBinaryRoutes, { config, binary, requireSyncAccess });
  return app;
}
