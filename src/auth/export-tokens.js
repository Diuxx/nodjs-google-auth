import { hashToken, randomToken } from '../lib/crypto.js';
import { requireCondition } from '../lib/errors.js';

const TOKEN_PATTERN = /^nzx_[A-Za-z0-9_-]{43}$/;
const MAX_TOKENS_PER_USER = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Jetons d'export en lecture seule, toujours limités aux données de leur propriétaire. */
export function createExportTokens({ config, repo, clock = () => Date.now() }) {
  const exporting = new Set();

  function requireActiveApp(appId) {
    requireCondition(appId !== 'demo' && config.clientApps.apps.has(appId),
      400, 'UNKNOWN_APP', `Application inconnue ou révoquée : ${appId}`);
  }

  return {
    list(userId) {
      return repo.exportTokens.list(userId);
    },
    /** Le jeton en clair n'existe que dans cette réponse ; `expiresInDays` à null le rend permanent. */
    create(userId, { name, apps, expiresInDays }) {
      apps.forEach(requireActiveApp);
      requireCondition(repo.exportTokens.list(userId).length < MAX_TOKENS_PER_USER,
        409, 'EXPORT_TOKEN_LIMIT', `Un compte ne peut pas avoir plus de ${MAX_TOKENS_PER_USER} jetons.`);
      const token = `nzx_${randomToken()}`;
      const id = repo.exportTokens.create({
        userId, name: name.trim(), tokenHash: hashToken(token), apps,
        expiresAt: expiresInDays === null ? null : clock() + expiresInDays * DAY_MS
      });
      return { token, exportToken: repo.exportTokens.list(userId).find(item => item.id === id) };
    },
    remove(userId, tokenId) {
      requireCondition(repo.exportTokens.remove(userId, tokenId),
        404, 'EXPORT_TOKEN_NOT_FOUND', 'Jeton introuvable.');
    },
    /** Retourne le jeton enregistré s'il est encore valable, sinon undefined. */
    find(token) {
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return undefined;
      const found = repo.exportTokens.findByHash(hashToken(token));
      return found && (found.expiresAt === null || found.expiresAt > clock()) ? found : undefined;
    },
    /** Un seul export à la fois par jeton ; le verrou est rendu quelle que soit l'issue. */
    async runExclusive(tokenId, operation) {
      requireCondition(!exporting.has(tokenId),
        429, 'EXPORT_IN_PROGRESS', 'Un export est déjà en cours avec ce jeton.');
      exporting.add(tokenId);
      try {
        repo.exportTokens.markUsed(tokenId);
        return await operation();
      } finally {
        exporting.delete(tokenId);
      }
    }
  };
}
