import { AppError, requireCondition } from './errors.js';
import { binaryPolicy } from './binary-policy.js';

const APP_ID_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;

function requireValidApp(condition, message) {
  requireCondition(condition, 400, 'INVALID_APPLICATION', message);
}

export function parseClientAppList(raw) {
  let apps;
  try {
    apps = JSON.parse(raw);
  } catch {
    throw new Error('CLIENT_APPS_JSON doit être un tableau JSON valide.');
  }
  if (!Array.isArray(apps) || apps.length === 0) {
    throw new Error('CLIENT_APPS_JSON doit déclarer au moins une application.');
  }
  return apps;
}

export function parseClientApps(raw, isProduction) {
  return buildClientApps(parseClientAppList(raw), isProduction);
}

/** Valide les déclarations et construit les index consultés à chaque requête. */
export function buildClientApps(apps, isProduction) {
  const result = new Map();
  const origins = new Set();
  const driveRequiredApps = new Set();
  const multipleApps = new Set();
  const binaryPolicies = new Map();
  for (const app of apps) {
    requireValidApp(app && typeof app.id === 'string' && APP_ID_PATTERN.test(app.id),
      'Identifiant d’application invalide : une lettre minuscule, puis 39 caractères au plus parmi a-z, 0-9, _ et -.');
    requireCondition(!result.has(app.id), 409, 'APPLICATION_EXISTS', `L’application ${app.id} existe déjà.`);
    const requiresDrive = app.requiresDrive === undefined ? false : app.requiresDrive;
    requireValidApp(typeof requiresDrive === 'boolean', `L’option requiresDrive de ${app.id} doit être un booléen.`);
    const multiple = app.multiple === undefined ? false : app.multiple;
    requireValidApp(typeof multiple === 'boolean', `L’option multiple de ${app.id} doit être un booléen.`);
    requireValidApp(Array.isArray(app.origins) && app.origins.length, `L’application ${app.id} doit déclarer des origines.`);
    const allowed = new Set();
    for (const value of app.origins) {
      let url;
      try { url = new URL(value); } catch { throw new AppError(400, 'INVALID_APPLICATION', `Origine invalide pour ${app.id} : ${value}`); }
      const localHttp = !isProduction && url.protocol === 'http:' && url.hostname === 'localhost';
      requireValidApp((localHttp || url.protocol === 'https:') && url.origin === value && !url.username && !url.password,
        `Origine non autorisée pour ${app.id} : ${value}`);
      requireCondition(!origins.has(value), 409, 'ORIGIN_ALREADY_USED', `L’origine ${value} appartient déjà à une application.`);
      allowed.add(value);
      origins.add(value);
    }
    result.set(app.id, allowed);
    binaryPolicies.set(app.id, binaryPolicy(app));
    if (requiresDrive) driveRequiredApps.add(app.id);
    if (multiple) multipleApps.add(app.id);
  }
  return { apps: result, origins, driveRequiredApps, multipleApps, binaryPolicies };
}

export function validateReturnUrl(clientApps, appId, returnTo) {
  const origins = clientApps.apps.get(appId);
  requireCondition(origins, 400, 'UNKNOWN_APP', 'Application non déclarée.');
  let url;
  try { url = new URL(returnTo); } catch { throw new AppError(400, 'INVALID_RETURN_URL', 'URL de retour invalide.'); }
  requireCondition(origins.has(url.origin) && !url.username && !url.password,
    400, 'INVALID_RETURN_URL', 'URL de retour non autorisée pour cette application.');
  return url.href;
}

export function requireAppOrigin(clientApps, appId, origin) {
  requireCondition(clientApps.apps.has(appId), 404, 'UNKNOWN_APP', 'Application inconnue.');
  requireCondition(clientApps.apps.get(appId).has(origin), 403, 'ORIGIN_FORBIDDEN', 'Origine non autorisée pour cette application.');
}

/**
 * Réserve l'origine de l'API à la page de démonstration interne.
 * Elle n'a jamais besoin d'être déclarée.
 */
export function registerDemoApp(clientApps, publicBaseUrl) {
  const demoAppId = 'demo';
  const origin = new URL(publicBaseUrl).origin;
  requireCondition(!clientApps.apps.has(demoAppId), 409, 'RESERVED_APPLICATION',
    'L’identifiant « demo » est réservé à la page /demo intégrée.');
  requireCondition(!clientApps.origins.has(origin), 409, 'RESERVED_APPLICATION',
    'L’origine PUBLIC_BASE_URL est réservée à la page /demo intégrée.');
  clientApps.apps.set(demoAppId, new Set([origin]));
  clientApps.origins.add(origin);
}

/**
 * Les services gardent une référence vers le même objet : son contenu est
 * remplacé sur place pour que chaque changement s'applique sans redémarrage.
 */
export function replaceClientApps(target, source) {
  target.binaryPolicies = source.binaryPolicies;
  target.apps.clear();
  for (const [id, origins] of source.apps) target.apps.set(id, origins);
  for (const key of ['origins', 'driveRequiredApps', 'multipleApps']) {
    target[key].clear();
    for (const value of source[key]) target[key].add(value);
  }
}
