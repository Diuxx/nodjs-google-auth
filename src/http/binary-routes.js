import { requireCondition } from '../lib/errors.js';
import { requireBinaryAccess } from '../lib/binary-policy.js';
import { chunkSize } from '../sync/binary-service.js';

const path = '/api/sync/:appId/blobs';
const item = path + '/:digest';
const params = {
  type: 'object', required: ['digest'],
  properties: { digest: { type: 'string', pattern: '^[a-f0-9]{64}$' } }
};
const position = {
  type: 'object', required: ['offset'],
  properties: { offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } }
};
const start = {
  type: 'object', required: ['size', 'mediaType'], additionalProperties: false,
  properties: {
    size: { type: 'integer', minimum: 1, maximum: 5 * 1024 ** 4 },
    mediaType: { type: 'string', minLength: 1, maxLength: 100 }
  }
};

export async function registerBinaryRoutes(app, { config, binary, requireSyncAccess }) {
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: chunkSize },
    (_request, body, done) => done(null, body));
  app.decorateRequest('binaryKey', null);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = requireSyncAccess(request);
    const { appId, digest } = request.params;
    requireBinaryAccess(config.clientApps, appId);
    // A cookie may have switched accounts since the browser queued this request.
    requireCondition(request.headers['x-identity-user'] === String(user.id),
      409, 'ACCOUNT_CHANGED', 'Vérifie le compte connecté.');
    request.binaryKey = { userId: user.id, appId, digest };
    if (request.method === 'POST') {
      requireCondition(request.headers['content-type']?.split(';')[0].trim() === 'application/json',
        415, 'INVALID_METADATA_TYPE', 'Les métadonnées doivent être en JSON.');
    }
    if (request.method === 'PUT') {
      requireCondition(request.headers['content-type'] === 'application/octet-stream',
        415, 'INVALID_BINARY_TYPE', 'Un bloc binaire est requis.');
    }
  });

  app.get(path, request => binary.list(request.binaryKey));
  app.post(item, { schema: { params, body: start } },
    request => binary.begin(request.binaryKey, request.body));
  app.put(item, { schema: { params, querystring: position }, bodyLimit: chunkSize },
    request => binary.write(request.binaryKey, request.query.offset, request.body));
  app.get(item, { schema: { params, querystring: position } }, async (request, reply) => {
    const data = await binary.read(request.binaryKey, request.query.offset);
    return reply.type('application/octet-stream').header('Content-Disposition', 'attachment').send(data);
  });
  app.delete(item, { schema: { params } }, request => binary.remove(request.binaryKey));
}
