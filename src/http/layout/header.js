const menu = document.querySelector('#profile-menu');
const profile = {
  name: menu.querySelector('[data-profile-name]'),
  email: menu.querySelector('[data-profile-email]'),
  initial: menu.querySelector('[data-profile-initial]'),
  icon: menu.querySelector('[data-profile-icon]'),
  login: menu.querySelector('[data-login]'),
  logout: menu.querySelector('[data-logout]')
};
const themeColor = document.querySelector('meta[name="theme-color"]');

async function readJson(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function showProfile(name, user = null) {
  profile.name.textContent = name;
  profile.email.textContent = user ? user.email : 'Connexion via Google';
  profile.initial.textContent = user ? name.charAt(0).toLocaleUpperCase('fr') : '';
  profile.initial.hidden = !user;
  profile.icon.hidden = Boolean(user);
  profile.login.hidden = Boolean(user);
  profile.logout.hidden = !user;
}

async function refreshProfile() {
  try {
    const { user } = await readJson('/api/session');
    showProfile(user ? user.name?.trim() || 'Compte Google' : 'Non connecté', user);
  } catch {
    showProfile('Session indisponible');
  }
}

// Simple confort d'affichage : les données restent protégées par /api/admin/*.
async function refreshAdminLinks() {
  const links = document.querySelectorAll('[data-admin]');
  if (!links.length) return;
  const isAdmin = await readJson('/api/home/access').then(access => access.isAdmin === true, () => false);
  for (const link of links) link.hidden = !isAdmin;
}

async function logout() {
  profile.logout.disabled = true;
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    location.reload();
  } catch {
    profile.email.textContent = 'Déconnexion impossible. Réessayez.';
    menu.open = true;
    profile.logout.disabled = false;
  }
}

function syncThemeColor() {
  themeColor.content = getComputedStyle(document.documentElement).getPropertyValue('--color-background').trim();
}

function refresh() {
  refreshProfile();
  refreshAdminLinks();
}

window.nicolabzTheme.initializeToggle(document.querySelector('[data-theme-toggle]'));
window.nicolabzComponents.initializeDropdown(menu);
window.addEventListener('nicolabz-theme-change', syncThemeColor);
// Émis par la page de démonstration après sa propre déconnexion.
window.addEventListener('session-change', refresh);
profile.logout.addEventListener('click', logout);
syncThemeColor();
refresh();
