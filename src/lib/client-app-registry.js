import { buildClientApps, registerDemoApp, replaceClientApps } from './client-apps.js';
import { requireCondition } from './errors.js';

/**
 * Applications autorisées : SQLite fait foi, config.clientApps en est la copie
 * en mémoire, rechargée après chaque écriture.
 */
export function createClientAppRegistry({ config, repo }) {
  function build(apps) {
    const clientApps = buildClientApps(apps, config.isProduction);
    registerDemoApp(clientApps, config.publicBaseUrl);
    return clientApps;
  }

  function load() {
    replaceClientApps(config.clientApps, build(repo.clientApps.list().filter(app => app.revokedAt === null)));
  }

  function list() {
    return repo.clientApps.list();
  }

  function find(appId) {
    return list().find(app => app.id === appId);
  }

  load();

  return {
    list,
    add({ id, origins, requiresDrive = false, multiple = false }) {
      const app = { id, origins, requiresDrive, multiple };
      // Les applications révoquées comptent aussi : leur identifiant et leurs origines restent réservés.
      build([...list(), app]);
      repo.clientApps.create(app);
      load();
      return find(id);
    },
    update(appId, changes) {
      const current = find(appId);
      requireCondition(current, 404, 'UNKNOWN_APP', 'Application inconnue.');
      const app = {
        id: appId,
        origins: changes.origins ?? current.origins,
        requiresDrive: changes.requiresDrive ?? current.requiresDrive,
        multiple: changes.multiple ?? current.multiple,
        revoked: changes.revoked ?? current.revokedAt !== null
      };
      build(list().map(existing => existing.id === appId ? app : existing));
      repo.clientApps.update(app);
      load();
      return find(appId);
    }
  };
}
