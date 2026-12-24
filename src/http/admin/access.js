const element = id => document.querySelector(`#${id}`);
const ui = {
  message: element('message'), login: element('login'), add: element('add'),
  refresh: element('refresh'), logout: element('logout'),
  tokens: element('tokens'), rows: element('tokens-rows'),
  editor: element('editor'), editorForm: element('editor-form'), editorError: element('editor-error'),
  name: element('token-name'), apps: element('token-apps'), expiry: element('token-expiry'),
  created: element('created'), createdToken: element('created-token'),
  copy: element('copy'), copyStatus: element('copy-status'),
  deletion: element('deletion'), deletionForm: element('deletion-form'),
  deletionTitle: element('deletion-title'), deletionText: element('deletion-text'), deletionError: element('deletion-error')
};
const TOKENS_URL = '/api/admin/export-tokens';
const APPLICATIONS_URL = '/api/admin/applications';
const dateFormat = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
let selectedToken = null;

function show({ message, login = false, logout = false, refresh = false, tokens = false }) {
  ui.message.textContent = message;
  ui.login.hidden = !login;
  ui.logout.hidden = !logout;
  ui.refresh.hidden = !refresh;
  ui.add.hidden = !tokens;
  ui.tokens.hidden = !tokens;
  if (!tokens) ui.rows.replaceChildren();
}

function showLoadError(code) {
  if (code === 'UNAUTHENTICATED') {
    show({ message: 'Connectez-vous avec un compte administrateur.', login: true });
  } else if (code === 'ADMIN_REQUIRED') {
    show({ message: 'Ce compte n’est pas administrateur. Déconnectez-vous pour en utiliser un autre.', logout: true });
  } else {
    show({ message: 'Impossible de charger les jetons.', refresh: true });
  }
}

function cellWith(...children) {
  const cell = document.createElement('td');
  cell.append(...children);
  return cell;
}

function expiryCell({ expiresAt }) {
  if (expiresAt === null) return cellWith('Jamais');
  if (expiresAt > Date.now()) return cellWith(dateFormat.format(expiresAt));
  const label = document.createElement('span');
  label.className = 'chip inactive';
  label.textContent = 'Expiré';
  return cellWith(label);
}

function deleteButton(token) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'count-button';
  button.textContent = 'Supprimer';
  button.setAttribute('aria-label', `Supprimer ${token.name}`);
  button.addEventListener('click', () => openDeletion(token));
  return button;
}

function tokenRow(token) {
  const row = document.createElement('tr');
  row.append(
    cellWith(token.name),
    cellWith(...token.apps.map(appId => {
      const line = document.createElement('div');
      line.textContent = appId;
      return line;
    })),
    cellWith(dateFormat.format(token.createdAt)),
    expiryCell(token),
    cellWith(token.lastUsedAt === null ? 'Jamais' : dateFormat.format(token.lastUsedAt)),
    cellWith(deleteButton(token))
  );
  return row;
}

async function loadTokens() {
  ui.refresh.disabled = true;
  try {
    const response = await fetch(TOKENS_URL, { cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) {
      showLoadError(result.error?.code);
      return;
    }
    const { exportTokens } = result;
    ui.rows.replaceChildren(...exportTokens.map(tokenRow));
    show({
      message: 'Un jeton permet à un programme de lire vos données, et seulement les vôtres.',
      refresh: true, logout: true, tokens: true
    });
    if (!exportTokens.length) {
      ui.message.textContent = 'Aucun jeton pour le moment. Un jeton permet à un programme de lire vos données.';
      ui.tokens.hidden = true;
    }
  } catch {
    showLoadError();
  } finally {
    ui.refresh.disabled = false;
  }
}

async function requestJson(url, { method = 'GET', body } = {}) {
  const response = await fetch(url, {
    method, cache: 'no-store',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error?.message ?? 'Opération impossible.');
  return result;
}

function appChoice(appId) {
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.value = appId;
  const label = document.createElement('label');
  label.className = 'checkbox';
  label.append(checkbox, ` ${appId}`);
  return label;
}

async function openEditor() {
  ui.add.disabled = true;
  try {
    const { applications } = await requestJson(APPLICATIONS_URL);
    const active = applications.filter(app => app.revokedAt === null);
    if (!active.length) {
      ui.message.textContent = 'Déclarez d’abord une application dans l’onglet Applications.';
      return;
    }
    ui.editorForm.reset();
    ui.editorError.hidden = true;
    ui.apps.replaceChildren(...active.map(app => appChoice(app.id)));
    ui.editor.showModal();
  } catch (error) {
    ui.message.textContent = error.message;
  } finally {
    ui.add.disabled = false;
  }
}

async function createToken() {
  const apps = [...ui.apps.querySelectorAll('input:checked')].map(checkbox => checkbox.value);
  if (!apps.length) throw new Error('Choisissez au moins une application.');
  const { token } = await requestJson(TOKENS_URL, {
    method: 'POST',
    body: { name: ui.name.value, apps, expiresInDays: ui.expiry.value ? Number(ui.expiry.value) : null }
  });
  ui.createdToken.value = token;
  ui.copyStatus.textContent = '';
  ui.created.showModal();
}

async function copyToken() {
  try {
    await navigator.clipboard.writeText(ui.createdToken.value);
    ui.copyStatus.textContent = 'Jeton copié.';
  } catch {
    ui.createdToken.select();
    ui.copyStatus.textContent = 'Copie automatique impossible : copiez le texte sélectionné.';
  }
}

function openDeletion(token) {
  selectedToken = token;
  ui.deletionError.hidden = true;
  ui.deletionTitle.textContent = `Supprimer ${token.name}`;
  ui.deletionText.textContent = `${token.name} ne pourra plus lire les données.`;
  ui.deletion.showModal();
}

function submitDialog(dialog, form, errorMessage, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    errorMessage.hidden = true;
    try {
      await action();
      dialog.close();
      await loadTokens();
    } catch (error) {
      errorMessage.textContent = error.message;
      errorMessage.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
}

async function logout() {
  ui.logout.disabled = true;
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await loadTokens();
  } catch {
    ui.message.textContent = 'Déconnexion impossible.';
  } finally {
    ui.logout.disabled = false;
  }
}

submitDialog(ui.editor, ui.editorForm, ui.editorError, createToken);
submitDialog(ui.deletion, ui.deletionForm, ui.deletionError,
  () => requestJson(`${TOKENS_URL}/${selectedToken.id}`, { method: 'DELETE' }));
for (const dialog of [ui.editor, ui.created, ui.deletion]) {
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
}
// Fermée aussi par la touche Échap : le jeton ne reste jamais dans la page.
ui.created.addEventListener('close', () => { ui.createdToken.value = ''; });
ui.copy.addEventListener('click', copyToken);
ui.add.addEventListener('click', openEditor);
ui.refresh.addEventListener('click', loadTokens);
ui.logout.addEventListener('click', logout);

// Le retour OAuth ajoute ?auth=connected, qui ne prouve pas la connexion.
const url = new URL(location.href);
if (url.searchParams.has('auth')) {
  url.searchParams.delete('auth');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
loadTokens();
