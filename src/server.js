import { loadConfig } from './config.js';
import { createClientAppRegistry } from './lib/client-app-registry.js';
import { openDatabase } from './db/database.js';
import { createRepositories } from './db/repositories.js';
import { createGoogleAuth } from './auth/google-auth.js';
import { createAuthService } from './auth/auth-service.js';
import { createGoogleDrive } from './drive/google-drive.js';
import { createSyncService } from './sync/sync-service.js';
import { createApp } from './http/app.js';

const config = loadConfig();
const database = openDatabase(config.databasePath, { importedClientApps: config.importedClientApps });
const repo = createRepositories(database);
repo.prune();
const clientAppRegistry = createClientAppRegistry({ config, repo });
const cleanupTimer = setInterval(repo.prune, 60 * 60 * 1000);
cleanupTimer.unref();
const google = createGoogleAuth(config);
const auth = createAuthService({ config, repo, google });
const drive = createGoogleDrive({ config, repo, google });
const sync = createSyncService({ drive });
const app = await createApp({ config, repo, auth, google, sync, drive, database, clientAppRegistry });
if (config.importedClientApps.length) {
  app.log.warn('CLIENT_APPS_JSON n’est importé qu’une fois, à la création de la table des applications. Il est ignoré ensuite et peut être retiré.');
}
if (!config.adminEmails.size) {
  app.log.warn('ADMIN_EMAILS est vide : la page d’administration des applications est indisponible.');
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(cleanupTimer);
  try {
    await app.close();
    database.close();
    process.exitCode = 0;
  } catch (error) {
    app.log.error(error);
    process.exitCode = 1;
  }
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

try {
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error);
  database.close();
  process.exitCode = 1;
}
