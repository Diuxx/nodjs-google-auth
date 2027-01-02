import { AppError, requireCondition } from '../lib/errors.js';

const mime = 'application/octet-stream';
const fields = 'id,name,size,sha256Checksum';
const invalid = () => new AppError(502, 'INVALID_DRIVE_RESPONSE', 'Réponse de transfert Drive invalide.');
const prefix = appId => `nicolabz.${appId}.`;
const filename = key => prefix(key.appId) + key.digest + '.bin';

function sessionUrl(value, uploadUrl) {
  // A resumable URL is a server-side credential. Never follow redirects with it.
  if (!URL.canParse(value)) throw invalid();
  const url = new URL(value);
  if (url.origin + url.pathname !== uploadUrl || url.username || url.password || url.hash
      || !url.searchParams.get('upload_id')) throw invalid();
  return url.href;
}

function metadata(file, appId) {
  if (typeof file?.name !== 'string') throw invalid();
  const size = Number(file.size);
  const digest = file.name.slice(prefix(appId).length, -4);
  if (!file.name.startsWith(prefix(appId)) || !file.name.endsWith('.bin') ||
      !/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(size) || size <= 0 ||
      typeof file.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(file.id)) throw invalid();
  return { id: file.id, digest, size, verified: file.sha256Checksum === digest };
}

export function createBinaryDrive({ request, listEntries, apiUrl, uploadUrl }) {
  async function list({ userId, appId, digest }) {
    const filter = digest ? `name = '${filename({ appId, digest })}'` : `name contains '${prefix(appId)}'`;
    const query = `'appDataFolder' in parents and trashed = false and mimeType = '${mime}' and ${filter}`;
    const files = await listEntries(userId, query, {}, fields);
    return files.map(file => metadata(file, appId));
  }

  async function find(key) {
    const files = await list(key);
    requireCondition(files.length <= 1, 409, 'DUPLICATE_DRIVE_FILES', 'Plusieurs fichiers Drive correspondent.');
    if (files.length && files[0].digest !== key.digest) throw invalid();
    return files[0];
  }

  async function start(key, size) {
    const response = await request(key.userId, 'POST', `${uploadUrl}?uploadType=resumable&fields=${fields}`, {
      resumable: true, contentType: 'application/json',
      headers: { 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size) },
      body: JSON.stringify({ name: filename(key), mimeType: mime, parents: ['appDataFolder'] })
    });
    if (!response.ok) throw invalid();
    return sessionUrl(response.headers.get('location'), uploadUrl);
  }

  async function transfer(key, url, size, offset, body) {
    // An empty PUT probes Google's committed offset after a lost response.
    const range = body ? `bytes ${offset}-${offset + body.length - 1}/${size}` : `bytes */${size}`;
    const response = await request(key.userId, 'PUT', sessionUrl(url, uploadUrl), {
      resumable: true, contentType: mime, headers: { 'Content-Range': range }, body: body ?? Buffer.alloc(0)
    });
    if ([400, 404, 410].includes(response.status)) return null;
    if (response.status === 308) {
      const received = response.headers.get('range');
      if (received === null) return { offset: 0 };
      const match = /^bytes=0-(\d+)$/.exec(received);
      const next = match && Number(match[1]) + 1;
      if (!Number.isSafeInteger(next) || next >= size) throw invalid();
      return { offset: next };
    }
    if (![200, 201].includes(response.status)) throw invalid();
    const file = metadata(await response.json().catch(() => { throw invalid(); }), key.appId);
    if (file.digest !== key.digest) throw invalid();
    return { file };
  }

  async function download(key, file, offset, length) {
    const end = offset + length - 1;
    const response = await request(key.userId, 'GET', `${apiUrl}/${file.id}?alt=media`, {
      headers: { Range: `bytes=${offset}-${end}` }
    });
    const full = response.status === 200 && length === file.size;
    const partial = response.status === 206 &&
      response.headers.get('content-range') === `bytes ${offset}-${end}/${file.size}`;
    if ((!full && !partial) || !response.body) {
      await response.body?.cancel();
      throw invalid();
    }
    // A chunked HTTP response can omit Content-Length. Bound the actual bytes read.
    const data = Buffer.alloc(length);
    let received = 0;
    for await (const chunk of response.body) {
      if (received + chunk.length > length) throw invalid();
      data.set(chunk, received);
      received += chunk.length;
    }
    if (received !== length) throw invalid();
    return data;
  }

  async function remove(key, file) {
    await request(key.userId, 'DELETE', `${apiUrl}/${file.id}`);
  }

  return { list, find, start, transfer, download, remove };
}
