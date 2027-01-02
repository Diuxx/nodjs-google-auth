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
        return db.prepare(`SELECT id, name, description, color, icon IS NOT NULL AS hasIcon,
          requires_drive AS requiresDrive, multiple, binary_files AS binaryFiles,
          binary_max_mib AS binaryMaxMiB, binary_types AS binaryTypes, created_at AS createdAt,
          updated_at AS updatedAt, revoked_at AS revokedAt FROM client_apps ORDER BY id`).all()
          .map(app => ({
            ...app,
            origins: originsByApp.get(app.id) ?? [],
            hasIcon: Boolean(app.hasIcon),
            requiresDrive: Boolean(app.requiresDrive),
            multiple: Boolean(app.multiple),
            binaryFiles: Boolean(app.binaryFiles),
            binaryTypes: JSON.parse(app.binaryTypes)
          }));
      },
      // `icon` vaut { type, data }, ou null sans icône.
      findIcon(appId) {
        return db.prepare(`SELECT icon_type AS type, icon AS data, revoked_at AS revokedAt
          FROM client_apps WHERE id=? AND icon IS NOT NULL`).get(appId);
      },
      create(app) {
        db.transaction(() => {
          db.prepare(`INSERT INTO client_apps
            (id, name, description, color, icon_type, icon, requires_drive, multiple, binary_files, binary_max_mib, binary_types, created_at, updated_at)
            VALUES (@id, @name, @description, @color, @iconType, @icon, @requiresDrive, @multiple, @binaryFiles, @binaryMaxMiB, @binaryTypes, @now, @now)`).run({
            id: app.id, name: app.name, description: app.description, color: app.color,
            iconType: app.icon?.type ?? null, icon: app.icon?.data ?? null,
            binaryFiles: Number(app.binaryFiles), binaryMaxMiB: app.binaryMaxMiB, binaryTypes: JSON.stringify(app.binaryTypes),
            requiresDrive: Number(app.requiresDrive), multiple: Number(app.multiple), now: now()
          });
          saveClientAppOrigins(app.id, app.origins);
        })();
      },
      // Sans propriété `icon`, l'icône enregistrée est conservée.
      update(app) {
        db.transaction(() => {
          if (app.icon !== undefined) {
            db.prepare('UPDATE client_apps SET icon_type=?, icon=? WHERE id=?')
              .run(app.icon?.type ?? null, app.icon?.data ?? null, app.id);
          }
          db.prepare(`UPDATE client_apps SET name=@name, description=@description, color=@color, requires_drive=@requiresDrive, multiple=@multiple,
            binary_files=@binaryFiles, binary_max_mib=@binaryMaxMiB, binary_types=@binaryTypes, updated_at=@now,
            revoked_at=CASE WHEN @revoked THEN COALESCE(revoked_at, @now) END WHERE id=@id`).run({
            id: app.id, name: app.name, description: app.description, color: app.color,
            binaryFiles: Number(app.binaryFiles), binaryMaxMiB: app.binaryMaxMiB, binaryTypes: JSON.stringify(app.binaryTypes),
            requiresDrive: Number(app.requiresDrive), multiple: Number(app.multiple),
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
          updated_at=excluded.updated_at, reconnect_required=0`).run(userId, encrypted, now());
      },
      markReconnectRequired(userId) {
        db.prepare('UPDATE drive_credentials SET reconnect_required=1 WHERE user_id=?').run(userId);
      },
      isReconnectRequired(userId) {
        return Boolean(db.prepare('SELECT reconnect_required AS value FROM drive_credentials WHERE user_id=?').get(userId)?.value);
      },
      disconnect(userId) {
        db.prepare('DELETE FROM drive_credentials WHERE user_id=?').run(userId);
      }
    },
    uploads: {
      find({ userId, appId, digest }) {
        return db.prepare(`SELECT url_encrypted AS encrypted, size, media_type AS mediaType, next_offset AS offset
          FROM binary_uploads WHERE user_id=? AND app_id=? AND digest=? AND expires_at>?`)
          .get(userId, appId, digest, now());
      },
      start({ userId, appId, digest }, encrypted, size, mediaType) {
        const expires = now() + 7 * 24 * 60 * 60 * 1000;
        db.prepare(`INSERT INTO binary_uploads(user_id, app_id, digest, url_encrypted, size, media_type, next_offset, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, 0, ?)
          ON CONFLICT(user_id, app_id, digest) DO UPDATE SET url_encrypted=excluded.url_encrypted,
          size=excluded.size, media_type=excluded.media_type, next_offset=0, expires_at=excluded.expires_at`)
          .run(userId, appId, digest, encrypted, size, mediaType, expires);
      },
      advance({ userId, appId, digest }, offset) {
        db.prepare('UPDATE binary_uploads SET next_offset=? WHERE user_id=? AND app_id=? AND digest=?')
          .run(offset, userId, appId, digest);
      },
      clear({ userId, appId, digest }) {
        db.prepare('DELETE FROM binary_uploads WHERE user_id=? AND app_id=? AND digest=?').run(userId, appId, digest);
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
      db.prepare('DELETE FROM binary_uploads WHERE expires_at<=?').run(now());
      db.prepare('DELETE FROM sessions WHERE expires_at<?').run(now());
      db.prepare('DELETE FROM oauth_flows WHERE expires_at<?').run(now());
    }
  };
}
