import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const CURRENT_SCHEMA_VERSION = 3;

function readMigration(filename) {
  return fs.readFileSync(new URL(`./migrations/${filename}`, import.meta.url), 'utf8');
}

// Requêtes volontairement figées avec la migration, indépendantes des dépôts qui évolueront.
function importClientApps(db, apps) {
  const now = Date.now();
  const insertApp = db.prepare(`INSERT INTO client_apps (id, requires_drive, multiple, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`);
  const insertOrigin = db.prepare('INSERT INTO client_app_origins (origin, app_id) VALUES (?, ?)');
  for (const app of apps) {
    insertApp.run(app.id, Number(app.requiresDrive ?? false), Number(app.multiple ?? false), now, now);
    for (const origin of app.origins) insertOrigin.run(origin, app.id);
  }
}

/** `importedClientApps` n'est lu que lors de la migration qui crée la table des applications. */
export function openDatabase(filename, { importedClientApps = [] } = {}) {
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const db = new Database(filename);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const version = db.pragma('user_version', { simple: true });
  if (version > CURRENT_SCHEMA_VERSION) {
    db.close();
    throw new Error(`La base SQLite est plus récente que ce serveur (version ${version}).`);
  }
  if (version < 1) {
    db.transaction(() => {
      db.exec(readMigration('001-initial.sql'));
      db.pragma('user_version = 1');
    })();
  }
  if (version < 2) {
    db.transaction(() => {
      db.exec(readMigration('002-client-apps.sql'));
      importClientApps(db, importedClientApps);
      db.pragma('user_version = 2');
    })();
  }
  if (version < 3) {
    db.transaction(() => {
      db.exec(readMigration('003-export-tokens.sql'));
      db.pragma('user_version = 3');
    })();
  }
  return db;
}
