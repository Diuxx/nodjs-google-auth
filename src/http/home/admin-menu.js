// Simple confort d'affichage : les données restent protégées par /api/admin/users.
const adminLink = document.querySelector('#admin-link');

try {
  const response = await fetch('/api/home/access', { cache: 'no-store' });
  const access = response.ok ? await response.json() : null;
  adminLink.hidden = access?.isAdmin !== true;
} catch {
  adminLink.hidden = true;
}
