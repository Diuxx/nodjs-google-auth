import { requireCondition } from './errors.js';

export const MAX_MIB = 5 * 1024 * 1024;
export const DEFAULT_TYPES = ['application/pdf', 'text/html'];

function htmlDocument(data) {
  let start = data.toString('utf8', 0, 8192).trimStart();
  while (start.startsWith('<!--')) {
    const end = start.indexOf('-->', 4);
    if (end < 0) return false;
    start = start.slice(end + 3).trimStart();
  }
  return /^(?:<!doctype\s+html|<html)(?:\s|>)/i.test(start);
}

const signatures = {
  'application/pdf': data => data.subarray(0, 5).equals(Buffer.from('%PDF-')),
  'text/html': htmlDocument,
  'image/png': data => data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/jpeg': data => data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')),
  'image/webp': data => data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP',
  'image/gif': data => /^GIF8[79]a$/.test(data.toString('latin1', 0, 6))
};
export const BINARY_TYPES = Object.keys(signatures);

export function binaryPolicy({ binaryFiles = false, binaryMaxMiB = 250, binaryTypes = DEFAULT_TYPES }) {
  requireCondition(typeof binaryFiles === 'boolean' && Number.isInteger(binaryMaxMiB) &&
    binaryMaxMiB >= 1 && binaryMaxMiB <= MAX_MIB, 400, 'INVALID_APPLICATION', 'Limite de fichier invalide.');
  requireCondition(Array.isArray(binaryTypes) && binaryTypes.length > 0 &&
    new Set(binaryTypes).size === binaryTypes.length && binaryTypes.every(type => BINARY_TYPES.includes(type)),
    400, 'INVALID_APPLICATION', 'Sélectionne au moins un format valide.');
  return { binaryFiles, binaryMaxMiB, binaryTypes };
}

export function requireBinaryAccess(clientApps, appId) {
  const policy = clientApps.binaryPolicies.get(appId);
  requireCondition(policy?.binaryFiles, 403, 'BINARY_DISABLED', 'Stockage binaire désactivé.');
  return policy;
}

export function checkUpload(policy, size, mediaType, firstBlock) {
  requireCondition(size <= policy.binaryMaxMiB * 1024 ** 2, 413, 'BINARY_TOO_LARGE',
    `La taille maximale par fichier est de ${policy.binaryMaxMiB} Mio.`);
  requireCondition(policy.binaryTypes.includes(mediaType), 415, 'BINARY_TYPE_FORBIDDEN', 'Format non autorisé.');
  if (firstBlock) {
    requireCondition(signatures[mediaType](firstBlock), 415, 'BINARY_TYPE_MISMATCH',
      'Le début du fichier ne correspond pas au format annoncé.');
  }
}
