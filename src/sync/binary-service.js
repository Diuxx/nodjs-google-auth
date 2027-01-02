import { checkUpload, requireBinaryAccess } from '../lib/binary-policy.js';
import { AppError, requireCondition } from '../lib/errors.js';
import { createKeyedMutex } from './keyed-mutex.js';

export const chunkSize = 1024 * 1024;

function progress(size, offset) {
  return { size, offset, complete: offset === size, chunkSize };
}

function checkFile(file, size) {
  requireCondition(file.verified && file.size === size, 409, 'BINARY_MISMATCH',
    'Taille ou empreinte Drive incorrecte. Vérifie le fichier avant de réessayer.');
}

export function createBinaryService({ drive, uploads, cipher, clientApps }) {
  const mutex = createKeyedMutex();

  async function transfer(key, pending, data) {
    const { size, offset, encrypted } = pending;
    const result = await drive.transfer(key, cipher.decrypt(encrypted), size, offset, data);
    if (!result) {
      uploads.clear(key);
      return null;
    }
    if (result.file) {
      uploads.clear(key);
      checkFile(result.file, size);
      return progress(size, size);
    }
    uploads.advance(key, result.offset);
    return progress(size, result.offset);
  }

  async function begin(key, { size, mediaType }) {
    checkUpload(requireBinaryAccess(clientApps, key.appId), size, mediaType);
    const pending = uploads.find(key);
    if (pending?.mediaType) {
      requireCondition(pending.mediaType === mediaType, 409, 'BINARY_TYPE_CONFLICT', 'Le format du transfert a changé.');
      requireCondition(pending.size === size, 409, 'BINARY_SIZE_CONFLICT', 'Une autre taille est déjà enregistrée.');
      const status = await transfer(key, pending);
      if (status) return status;
    }
    // A final chunk may have succeeded even if its response was lost.
    const existing = await drive.find(key);
    if (existing) {
      checkFile(existing, size);
      return progress(size, size);
    }
    const url = await drive.start(key, size);
    uploads.start(key, cipher.encrypt(url), size, mediaType);
    return progress(size, 0);
  }

  async function write(key, offset, data) {
    const pending = uploads.find(key);
    const expired = () => new AppError(409, 'UPLOAD_EXPIRED', 'Réinitialise le transfert pour reprendre.');
    if (!pending?.mediaType) throw expired();
    requireCondition(offset === pending.offset, 409, 'OFFSET_CONFLICT', 'Vérifie la position du transfert.');
    requireCondition(data.length === Math.min(chunkSize, pending.size - offset),
      400, 'INVALID_CHUNK_SIZE', 'Taille du bloc incorrecte.');
    checkUpload(requireBinaryAccess(clientApps, key.appId), pending.size, pending.mediaType, offset === 0 ? data : null);
    const result = await transfer(key, pending, data);
    if (!result) throw expired();
    return result;
  }

  async function read(key, offset) {
    const file = await drive.find(key);
    requireCondition(file, 404, 'BINARY_NOT_FOUND', 'Fichier introuvable.');
    checkFile(file, file.size);
    requireCondition(offset < file.size, 416, 'INVALID_OFFSET', 'Position hors du fichier.');
    return drive.download(key, file, offset, Math.min(chunkSize, file.size - offset));
  }

  async function remove(key) {
    const file = await drive.find(key);
    if (file) await drive.remove(key, file);
    uploads.clear(key);
    return { ok: true };
  }

  function serialized(action) {
    return (key, ...args) => mutex.run(`${key.userId}:${key.appId}:${key.digest}`, () => action(key, ...args));
  }

  return {
    begin: serialized(begin), write: serialized(write), remove: serialized(remove), read,
    async list(key) {
      const files = await drive.list(key);
      return { files: files.map(({ digest, size, verified }) => ({ digest, size, verified })) };
    }
  };
}
