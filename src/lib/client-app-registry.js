import { binaryPolicy } from './binary-policy.js';
import { buildClientApps, registerDemoApp, replaceClientApps } from './client-apps.js';
import { DEFAULT_APP_COLOR, defaultAppName, parseIcon } from './app-presentation.js';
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
    replaceClientApps(config.clientApps, build(list().filter(app => app.revokedAt === null)));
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
    listActive: () => list().filter(app => app.revokedAt === null),
    findIcon: appId => repo.clientApps.findIcon(appId),
    // `icon` est le contenu du fichier en base64, ou null pour la retirer.
    add({ id, origins, requiresDrive = false, multiple = false, binaryFiles, binaryMaxMiB, binaryTypes,
      name = defaultAppName(id), description = '', color = DEFAULT_APP_COLOR, icon = null }) {
      const app = {
        ...binaryPolicy({ binaryFiles, binaryMaxMiB, binaryTypes }),
        id, origins, requiresDrive, multiple, name: name.trim(), description: description.trim(), color,
        icon: icon && parseIcon(icon)
      };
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
        ...binaryPolicy({ ...current, ...changes }),
        id: appId,
        name: (changes.name ?? current.name).trim(),
        description: (changes.description ?? current.description).trim(),
        color: changes.color ?? current.color,
        icon: changes.icon && parseIcon(changes.icon),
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
