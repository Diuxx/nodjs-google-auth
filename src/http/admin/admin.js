const ui = {
  message: document.querySelector('#message'),
  login: document.querySelector('#login'),
  refresh: document.querySelector('#refresh'),
  logout: document.querySelector('#logout'),
  accounts: document.querySelector('#accounts'),
  rows: document.querySelector('#accounts-rows')
};
const dateFormatter = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });

function show({ message, login = false, logout = false, refresh = false, accounts = false }) {
  ui.message.textContent = message;
  ui.login.hidden = !login;
  ui.logout.hidden = !logout;
  ui.refresh.hidden = !refresh;
  ui.accounts.hidden = !accounts;
  if (!accounts) ui.rows.replaceChildren();
}

function textCell(text) {
  const cell = document.createElement('td');
  cell.textContent = text;
  return cell;
}

function statusCell(isActive, activeLabel, inactiveLabel) {
  const cell = document.createElement('td');
  const chip = document.createElement('span');
  chip.className = isActive ? 'chip enabled' : 'chip inactive';
  chip.textContent = isActive ? activeLabel : inactiveLabel;
  cell.append(chip);
  return cell;
}

function accountRow(account) {
  const row = document.createElement('tr');
  row.append(
    textCell(account.email),
    textCell(account.name || '—'),
    textCell(dateFormatter.format(account.firstLoginAt)),
    textCell(dateFormatter.format(account.lastLoginAt)),
    statusCell(account.hasActiveSession, 'Active', 'Expirée'),
    statusCell(account.driveConnected, 'Connecté', 'Non connecté')
  );
  return row;
}

function showError(code) {
  if (code === 'UNAUTHENTICATED') {
    show({ message: 'Connectez-vous avec un compte administrateur.', login: true });
  } else if (code === 'ADMIN_REQUIRED') {
    show({ message: 'Ce compte n’est pas administrateur. Déconnectez-vous pour en utiliser un autre.', logout: true });
  } else {
    show({ message: 'Impossible de charger les comptes.', refresh: true });
  }
}

async function loadAccounts() {
  ui.refresh.disabled = true;
  try {
    const response = await fetch('/api/admin/users', { cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) {
      showError(result.error?.code);
      return;
    }
    ui.rows.replaceChildren(...result.users.map(accountRow));
    const count = result.users.length;
    show({
      message: `${count} compte${count > 1 ? 's' : ''}, du plus récemment connecté au plus ancien.`,
      refresh: true, logout: true, accounts: true
    });
  } catch {
    showError();
  } finally {
    ui.refresh.disabled = false;
  }
}

async function logout() {
  ui.logout.disabled = true;
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await loadAccounts();
  } catch {
    ui.message.textContent = 'Déconnexion impossible.';
  } finally {
    ui.logout.disabled = false;
  }
}

ui.refresh.addEventListener('click', loadAccounts);
ui.logout.addEventListener('click', logout);

// Le retour OAuth ajoute ?auth=connected, qui ne prouve pas la connexion.
const url = new URL(location.href);
if (url.searchParams.has('auth')) {
  url.searchParams.delete('auth');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
loadAccounts();
