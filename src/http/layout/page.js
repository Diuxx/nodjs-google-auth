import { readFileSync } from 'node:fs';

const readFragment = name => readFileSync(new URL(name, import.meta.url), 'utf8').trimEnd();
const head = readFragment('head.html');
const header = readFragment('header.html');

/** Complète une page avec les ressources et le header communs, une fois pour toutes au démarrage. */
export function readPage(url, { currentPath, loginPath = '/demo/login' }) {
  const isAdminPage = currentPath.startsWith('/admin');
  const pageHeader = header
    .replace('data-login href=""', `data-login href="${loginPath}"`)
    // Ailleurs, header.js n'affiche ces liens qu'à l'administrateur connecté.
    .replaceAll(' data-admin hidden', isAdminPage ? '' : ' data-admin hidden')
    .replace(`class="nz-nav-link" href="${currentPath}"`, `class="nz-nav-link" href="${currentPath}" aria-current="page"`);
  return readFileSync(url, 'utf8')
    .replace('  <!-- layout:head -->', head)
    .replace('    <!-- layout:header -->', pageHeader);
}
