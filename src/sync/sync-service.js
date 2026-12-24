import { AppError, requireCondition } from '../lib/errors.js';
import { createKeyedMutex } from './keyed-mutex.js';

const emptyDocument = (appId) => ({ appId, version: 0, updatedAt: null, data: null });
// Nginx coupe à 45 s : le service doit répondre avant, avec une erreur explicite.
const EXPORT_TIMEOUT_MS = 35_000;
const EXPORT_MAX_FILES = 200;
const EXPORT_MAX_BYTES = 50 * 1024 * 1024;
const EXPORT_PARALLEL_READS = 4;
const FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}\.json$/;

export function validFileName(name) {
  return typeof name === 'string' && FILE_NAME_PATTERN.test(name);
}

function requireFileName(name) {
  requireCondition(validFileName(name), 400, 'INVALID_SYNC_FILENAME',
    'Nom de fichier JSON invalide.');
}

function validateWrite(expectedVersion, data) {
  requireCondition(Number.isSafeInteger(expectedVersion) && expectedVersion >= 0,
    400, 'INVALID_VERSION', 'Version attendue invalide.');
  requireCondition(data !== null && typeof data === 'object',
    400, 'INVALID_DATA', 'Les données doivent être un objet ou un tableau JSON.');
}

function nextDocument(appId, currentVersion, data, clock) {
  requireCondition(currentVersion < Number.MAX_SAFE_INTEGER, 409, 'SYNC_VERSION_LIMIT',
    'La version du document ne peut plus être incrémentée.');
  return {
    schemaVersion: 1,
    appId,
    version: currentVersion + 1,
    updatedAt: clock().toISOString(),
    data
  };
}

function requireExpectedVersion(remote, expectedVersion) {
  const currentVersion = remote?.version ?? 0;
  if (currentVersion !== expectedVersion) {
    throw new AppError(409, 'SYNC_CONFLICT', `Version distante ${currentVersion} (version envoyée ${expectedVersion}). Recharge avant de fusionner.`);
  }
  return currentVersion;
}

function requireStoredFileNames(names) {
  requireCondition(names.every(validFileName), 502, 'INVALID_DRIVE_DOCUMENT',
    'Nom de fichier de synchronisation Google Drive non reconnu.');
}

async function listValidatedFiles(drive, userId, appId) {
  const files = await drive.listFiles(userId, appId);
  requireStoredFileNames(files);
  return files;
}

function compareExportedFiles(a, b) {
  if (a.name === null || b.name === null) return a.name === null ? -1 : 1;
  return a.name < b.name ? -1 : 1;
}

function requireExportableSize(entries) {
  const bytes = entries.reduce((total, entry) => total + entry.size, 0);
  requireCondition(entries.length <= EXPORT_MAX_FILES && bytes <= EXPORT_MAX_BYTES, 413, 'EXPORT_TOO_LARGE',
    `Export trop volumineux (maximum ${EXPORT_MAX_FILES} fichiers et ${EXPORT_MAX_BYTES / 1024 / 1024} Mio).`);
}

/** Conserve l'ordre des éléments ; la première erreur fait échouer l'ensemble. */
async function mapInParallel(items, limit, operation) {
  const results = new Array(items.length);
  let next = 0;
  async function work() {
    while (next < items.length) {
      const index = next++;
      results[index] = await operation(items[index]);
    }
  }
  await Promise.all(Array.from({ length: limit }, work));
  return results;
}

/** Rend la main au délai maximal même si l'opération ne réagit pas à l'interruption. */
async function runWithTimeout(timeoutMs, callerSignal, operation) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new AppError(504, 'EXPORT_TIMEOUT',
    'L’export a pris trop de temps. Réessaie plus tard.')), timeoutMs);
  const stop = new AbortController();
  const signal = AbortSignal.any([timeout.signal, stop.signal, ...(callerSignal ? [callerSignal] : [])]);
  const interrupted = new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    return await Promise.race([interrupted, operation(signal)]);
  } finally {
    clearTimeout(timer);
    // Après un échec, les lectures encore en cours ne servent plus à rien.
    stop.abort();
  }
}

export function createSyncService({ drive, mutex = createKeyedMutex(), clock = () => new Date(),
  exportTimeoutMs = EXPORT_TIMEOUT_MS }) {
  return {
    async get(userId, appId) {
      const { document } = await drive.read(userId, appId);
      return document ? {
        appId, version: document.version, updatedAt: document.updatedAt, data: document.data
      } : emptyDocument(appId);
    },
    async put(userId, appId, expectedVersion, data) {
      validateWrite(expectedVersion, data);

      return mutex.run(`${userId}:${appId}`, async () => {
        const { fileId, document: remote } = await drive.read(userId, appId);
        const currentVersion = requireExpectedVersion(remote, expectedVersion);
        const document = nextDocument(appId, currentVersion, data, clock);
        await drive.write(userId, appId, fileId, document);
        return { appId, version: document.version, updatedAt: document.updatedAt, data: document.data };
      });
    },
    async listFiles(userId, appId) {
      return { appId, files: await listValidatedFiles(drive, userId, appId) };
    },
    async countFiles(userId, appId) {
      const legacy = Number(await drive.hasLegacyFile(userId, appId));
      const named = (await listValidatedFiles(drive, userId, appId)).length;
      return { legacy, named, total: legacy + named };
    },
    /** Lecture seule et complète : un fichier illisible fait échouer tout l'export. */
    async exportApp(userId, appId, { signal: callerSignal } = {}) {
      return runWithTimeout(exportTimeoutMs, callerSignal, async signal => {
        const exportedAt = clock().toISOString();
        const reader = drive.openReader(userId, appId, signal);
        const entries = await reader.list();
        requireStoredFileNames(entries.map(entry => entry.name).filter(name => name !== null));
        requireExportableSize(entries);
        entries.sort(compareExportedFiles);
        const files = await mapInParallel(entries, EXPORT_PARALLEL_READS, async ({ id, name }) => {
          const { version, updatedAt, data } = await reader.read(id);
          return { name, version, updatedAt, data };
        });
        return { appId, exportedAt, files };
      });
    },
    async getFile(userId, appId, name) {
      requireFileName(name);
      const { document } = await drive.readFile(userId, appId, name);
      requireCondition(document, 404, 'SYNC_FILE_NOT_FOUND', 'Fichier de synchronisation introuvable.');
      return { appId, name, version: document.version, updatedAt: document.updatedAt, data: document.data };
    },
    async putFile(userId, appId, name, expectedVersion, data) {
      requireFileName(name);
      validateWrite(expectedVersion, data);
      return mutex.run(`${userId}:${appId}`, async () => {
        const { fileId, folderId, document: remote } = await drive.readFile(userId, appId, name);
        const currentVersion = requireExpectedVersion(remote, expectedVersion);
        const document = nextDocument(appId, currentVersion, data, clock);
        await drive.writeFile(userId, appId, name, folderId, fileId, document);
        return { appId, name, version: document.version, updatedAt: document.updatedAt, data: document.data };
      });
    },
    async renameFile(userId, appId, name, newName, expectedVersion) {
      requireFileName(name);
      requireFileName(newName);
      requireCondition(Number.isSafeInteger(expectedVersion) && expectedVersion >= 1,
        400, 'INVALID_VERSION', 'Version attendue invalide.');
      return mutex.run(`${userId}:${appId}`, async () => {
        const { fileId, document: remote } = await drive.readFile(userId, appId, name);
        requireCondition(remote, 404, 'SYNC_FILE_NOT_FOUND', 'Fichier de synchronisation introuvable.');
        requireExpectedVersion(remote, expectedVersion);
        if (name === newName) {
          return { appId, name, version: remote.version, updatedAt: remote.updatedAt, data: remote.data };
        }
        const target = await drive.readFile(userId, appId, newName);
        requireCondition(!target.fileId, 409, 'SYNC_FILENAME_EXISTS', 'Un fichier porte déjà ce nom.');
        const document = nextDocument(appId, remote.version, remote.data, clock);
        await drive.renameFile(userId, fileId, newName, document);
        return { appId, name: newName, version: document.version, updatedAt: document.updatedAt, data: document.data };
      });
    },
    async deleteFile(userId, appId, name, expectedVersion) {
      requireFileName(name);
      requireCondition(Number.isSafeInteger(expectedVersion) && expectedVersion >= 1,
        400, 'INVALID_VERSION', 'Version attendue invalide.');
      return mutex.run(`${userId}:${appId}`, async () => {
        const { fileId, document: remote } = await drive.readFile(userId, appId, name);
        requireCondition(remote, 404, 'SYNC_FILE_NOT_FOUND', 'Fichier de synchronisation introuvable.');
        requireExpectedVersion(remote, expectedVersion);
        await drive.deleteFile(userId, fileId);
        return { ok: true };
      });
    }
  };
}
