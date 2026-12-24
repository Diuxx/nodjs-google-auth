import { hashToken } from '../lib/crypto.js';

export function createRepositories(db, clock = () => Date.now()) {
  const now = () => clock();

  function saveClientAppOrigins(appId, origins) {
    db.prepare('DELETE FROM client_app_origins WHERE app_id=?').run(appId);
    const insert = db.prepare('INSERT INTO client_app_origins (origin, app_id) VALUES (?, ?)');
    for (const origin of origins) insert.run(origin, appId);
  }

  function findExportTokenApps(tokenId) {
    return db.prepare('SELECT app_id FROM export_token_apps WHERE token_id=? ORDER BY app_id').pluck().all(tokenId);
  }

  return {
    statistics: {
      overview() {
        return db.prepare(`SELECT
          (SELECT COUNT(*) FROM users) AS totalUsers,
          (SELECT COUNT(DISTINCT user_id) FROM sessions WHERE expires_at > @now) AS activeUsers,
          (SELECT COUNT(*) FROM drive_credentials) AS connectedDrives`).get({ now: now() });
      }
    },
    users: {
      // updated_at n'est modifié que par upsert, donc à chaque connexion Google.
      listAccounts() {
        return db.prepare(`SELECT u.id, u.email, u.display_name AS name,
          u.created_at AS firstLoginAt, u.updated_at AS lastLoginAt,
          EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.expires_at > @now) AS hasActiveSession,
          EXISTS (SELECT 1 FROM drive_credentials d WHERE d.user_id = u.id) AS driveConnected
          FROM users u ORDER BY u.updated_at DESC, u.id DESC`).all({ now: now() })
          .map(account => ({
            ...account,
            hasActiveSession: Boolean(account.hasActiveSession),
            driveConnected: Boolean(account.driveConnected)
          }));
      },
      upsert(googleUser) {
        db.prepare(`INSERT INTO users (google_sub, email, display_name, picture_url, created_at, updated_at)
          VALUES (@sub, @email, @name, @picture, @now, @now)
          ON CONFLICT(google_sub) DO UPDATE SET email=excluded.email,
            display_name=excluded.display_name, picture_url=excluded.picture_url,
            updated_at=excluded.updated_at`).run({ ...googleUser, now: now() });
        return db.prepare('SELECT id, google_sub AS googleSub, email, display_name AS name, picture_url AS picture FROM users WHERE google_sub = ?').get(googleUser.sub);
      },
      findById(userId) {
        return db.prepare('SELECT id, google_sub AS googleSub, email, display_name AS name, picture_url AS picture FROM users WHERE id = ?').get(userId);
      },
      findByGoogleSub(sub) {
        return db.prepare('SELECT id, google_sub AS googleSub, email, display_name AS name, picture_url AS picture FROM users WHERE google_sub = ?').get(sub);
      }
    },
    sessions: {
      create(token, userId, expiresAt) {
        db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), userId, expiresAt);
      },
      find(token) {
        if (!token || typeof token !== 'string') return undefined;
        return db.prepare(`SELECT u.id, u.google_sub AS googleSub, u.email, u.display_name AS name, u.picture_url AS picture
          FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).get(hashToken(token), now());
      },
      remove(token) {
        if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hashToken(token));
      }
    },
    flows: {
      create(flow) {
        db.prepare(`INSERT INTO oauth_flows
          (state_hash, browser_hash, flow_type, app_id, return_to, code_verifier, nonce, user_id, expires_at)
          VALUES (@stateHash, @browserHash, @type, @appId, @returnTo, @codeVerifier, @nonce, @userId, @expiresAt)`).run(flow);
      },
      consume(state) {
        if (!state || typeof state !== 'string') return undefined;
        return db.prepare(`DELETE FROM oauth_flows WHERE state_hash=? RETURNING
          browser_hash AS browserHash, flow_type AS type, app_id AS appId, return_to AS returnTo,
          code_verifier AS codeVerifier, nonce, user_id AS userId, expires_at AS expiresAt`).get(hashToken(state));
      }
    },
    clientApps: {
      list() {
        const originsByApp = new Map();
        for (const { appId, origin } of db.prepare('SELECT app_id AS appId, origin FROM client_app_origins ORDER BY rowid').all()) {
          originsByApp.set(appId, [...(originsByApp.get(appId) ?? []), origin]);
        }
        return db.prepare(`SELECT id, requires_drive AS requiresDrive, multiple, created_at AS createdAt,
          updated_at AS updatedAt, revoked_at AS revokedAt FROM client_apps ORDER BY id`).all()
          .map(app => ({
            ...app,
            origins: originsByApp.get(app.id) ?? [],
            requiresDrive: Boolean(app.requiresDrive),
            multiple: Boolean(app.multiple)
          }));
      },
      create(app) {
        db.transaction(() => {
          db.prepare(`INSERT INTO client_apps (id, requires_drive, multiple, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)`).run(app.id, Number(app.requiresDrive), Number(app.multiple), now(), now());
          saveClientAppOrigins(app.id, app.origins);
        })();
      },
      update(app) {
        db.transaction(() => {
          db.prepare(`UPDATE client_apps SET requires_drive=@requiresDrive, multiple=@multiple, updated_at=@now,
            revoked_at=CASE WHEN @revoked THEN COALESCE(revoked_at, @now) END WHERE id=@id`).run({
            id: app.id, requiresDrive: Number(app.requiresDrive), multiple: Number(app.multiple),
            revoked: Number(app.revoked), now: now()
          });
          saveClientAppOrigins(app.id, app.origins);
        })();
      }
    },
    exportTokens: {
      list(userId) {
        return db.prepare(`SELECT id, name, created_at AS createdAt, expires_at AS expiresAt,
          last_used_at AS lastUsedAt FROM export_tokens WHERE user_id=? ORDER BY id`).all(userId)
          .map(token => ({ ...token, apps: findExportTokenApps(token.id) }));
      },
      create({ userId, name, tokenHash, apps, expiresAt }) {
        return db.transaction(() => {
          const id = db.prepare(`INSERT INTO export_tokens (user_id, name, token_hash, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?)`).run(userId, name, tokenHash, now(), expiresAt).lastInsertRowid;
          const insertApp = db.prepare('INSERT INTO export_token_apps (token_id, app_id) VALUES (?, ?)');
          for (const appId of apps) insertApp.run(id, appId);
          return id;
        })();
      },
      remove(userId, tokenId) {
        return db.prepare('DELETE FROM export_tokens WHERE id=? AND user_id=?').run(tokenId, userId).changes > 0;
      },
      findByHash(tokenHash) {
        const token = db.prepare(`SELECT id, user_id AS userId, expires_at AS expiresAt
          FROM export_tokens WHERE token_hash=?`).get(tokenHash);
        return token && { ...token, apps: findExportTokenApps(token.id) };
      },
      markUsed(tokenId) {
        db.prepare('UPDATE export_tokens SET last_used_at=? WHERE id=?').run(now(), tokenId);
      }
    },
    drive: {
      getEncryptedToken(userId) {
        return db.prepare('SELECT refresh_token_encrypted AS value FROM drive_credentials WHERE user_id=?').get(userId)?.value;
      },
      saveEncryptedToken(userId, encrypted) {
        db.prepare(`INSERT INTO drive_credentials(user_id,refresh_token_encrypted,updated_at) VALUES(?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET refresh_token_encrypted=excluded.refresh_token_encrypted,
          updated_at=excluded.updated_at`).run(userId, encrypted, now());
      },
      disconnect(userId) {
        db.prepare('DELETE FROM drive_credentials WHERE user_id=?').run(userId);
      }
    },
    sync: {
      getFileId(userId, appId) {
        return db.prepare('SELECT drive_file_id AS fileId FROM sync_files WHERE user_id=? AND app_id=?').get(userId, appId)?.fileId;
      },
      saveFileId(userId, appId, fileId) {
        db.prepare(`INSERT INTO sync_files(user_id,app_id,drive_file_id) VALUES (?,?,?)
          ON CONFLICT(user_id,app_id) DO UPDATE SET drive_file_id=excluded.drive_file_id`).run(userId, appId, fileId);
      },
      clearFileId(userId, appId) {
        db.prepare('DELETE FROM sync_files WHERE user_id=? AND app_id=?').run(userId, appId);
      }
    },
    prune() {
      db.prepare('DELETE FROM sessions WHERE expires_at<?').run(now());
      db.prepare('DELETE FROM oauth_flows WHERE expires_at<?').run(now());
    }
  };
}
