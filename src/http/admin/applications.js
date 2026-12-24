const element = id => document.querySelector(`#${id}`);
const ui = {
  message: element('message'), login: element('login'), add: element('add'),
  refresh: element('refresh'), logout: element('logout'),
  applications: element('applications'), rows: element('applications-rows'),
  editor: element('editor'), editorForm: element('editor-form'), editorTitle: element('editor-title'),
  editorError: element('editor-error'), id: element('app-id'), origins: element('app-origins'),
  requiresDrive: element('app-requires-drive'), multiple: element('app-multiple'),
  revocation: element('revocation'), revocationForm: element('revocation-form'),
  revocationTitle: element('revocation-title'), revocationError: element('revocation-error')
};
const API_URL = '/api/admin/applications';
// Application visée par la fenêtre ouverte ; null pour un ajout.
let selectedApp = null;

function show({ message, login = false, logout = false, refresh = false, applications = false }) {
  ui.message.textContent = message;
  ui.login.hidden = !login;
  ui.logout.hidden = !logout;
  ui.refresh.hidden = !refresh;
  ui.add.hidden = !applications;
  ui.applications.hidden = !applications;
  if (!applications) ui.rows.replaceChildren();
}

function showLoadError(code) {
  if (code === 'UNAUTHENTICATED') {
    show({ message: 'Connectez-vous avec un compte administrateur.', login: true });
  } else if (code === 'ADMIN_REQUIRED') {
    show({ message: 'Ce compte n’est pas administrateur. Déconnectez-vous pour en utiliser un autre.', logout: true });
  } else {
    show({ message: 'Impossible de charger les applications.', refresh: true });
  }
}

function cellWith(...children) {
  const cell = document.createElement('td');
  cell.append(...children);
  return cell;
}

function chip(text, style) {
  const label = document.createElement('span');
  label.className = `chip ${style}`;
  label.textContent = text;
  return label;
}

function originLine(origin) {
  const line = document.createElement('div');
  line.textContent = origin;
  return line;
}

function actionButton(text, app, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'count-button';
  button.textContent = text;
  button.setAttribute('aria-label', `${text} ${app.id}`);
  button.addEventListener('click', () => onClick(app, button));
  return button;
}

function applicationRow(app) {
  const revoked = app.revokedAt !== null;
  const actions = cellWith(
    actionButton('Modifier', app, openEditor),
    revoked ? actionButton('Réautoriser', app, reauthorize) : actionButton('Révoquer', app, openRevocation)
  );
  actions.className = 'row-actions';
  const row = document.createElement('tr');
  row.append(
    cellWith(app.id),
    cellWith(...app.origins.map(originLine)),
    cellWith(app.requiresDrive ? 'Requis' : 'Facultatif'),
    cellWith(app.multiple ? 'Multi-fichiers' : 'Fichier unique'),
    cellWith(revoked ? chip('Révoquée', 'inactive') : chip('Autorisée', 'enabled')),
    actions
  );
  return row;
}

async function loadApplications() {
  ui.refresh.disabled = true;
  try {
    const response = await fetch(API_URL, { cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) {
      showLoadError(result.error?.code);
      return;
    }
    ui.rows.replaceChildren(...result.applications.map(applicationRow));
    const active = result.applications.filter(app => app.revokedAt === null).length;
    show({
      message: result.applications.length
        ? `${active} application${active > 1 ? 's' : ''} autorisée${active > 1 ? 's' : ''}. Les changements s’appliquent immédiatement.`
        : 'Aucune application déclarée pour le moment.',
      refresh: true, logout: true, applications: true
    });
  } catch {
    showLoadError();
  } finally {
    ui.refresh.disabled = false;
  }
}

async function send(method, url, body) {
  const response = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  if (response.ok) return;
  const result = await response.json().catch(() => null);
  throw new Error(result?.error?.message ?? 'Enregistrement impossible.');
}

const updateApplication = (app, changes) => send('PATCH', `${API_URL}/${encodeURIComponent(app.id)}`, changes);

function openEditor(app = null) {
  selectedApp = app;
  ui.editorForm.reset();
  ui.editorError.hidden = true;
  ui.editorTitle.textContent = app ? `Modifier ${app.id}` : 'Ajouter une application';
  ui.id.disabled = Boolean(app);
  if (app) {
    ui.id.value = app.id;
    ui.origins.value = app.origins.join('\n');
    ui.requiresDrive.checked = app.requiresDrive;
    ui.multiple.checked = app.multiple;
  }
  ui.editor.showModal();
}

function openRevocation(app) {
  selectedApp = app;
  ui.revocationError.hidden = true;
  ui.revocationTitle.textContent = `Révoquer ${app.id}`;
  ui.revocation.showModal();
}

async function reauthorize(app, button) {
  button.disabled = true;
  try {
    await updateApplication(app, { revoked: false });
    await loadApplications();
  } catch (error) {
    ui.message.textContent = error.message;
    button.disabled = false;
  }
}

function readOrigins() {
  // Une barre finale vient souvent d'un copier-coller ; le serveur exige l'origine exacte.
  return ui.origins.value.split(/\s+/).filter(Boolean).map(origin => origin.replace(/\/$/, ''));
}

function saveApplication() {
  const settings = {
    origins: readOrigins(), requiresDrive: ui.requiresDrive.checked, multiple: ui.multiple.checked
  };
  return selectedApp
    ? updateApplication(selectedApp, settings)
    : send('POST', API_URL, { id: ui.id.value.trim(), ...settings });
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
      await loadApplications();
    } catch (error) {
      errorMessage.textContent = error.message;
      errorMessage.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  form.querySelector('[data-close]').addEventListener('click', () => dialog.close());
}

async function logout() {
  ui.logout.disabled = true;
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await loadApplications();
  } catch {
    ui.message.textContent = 'Déconnexion impossible.';
  } finally {
    ui.logout.disabled = false;
  }
}

submitDialog(ui.editor, ui.editorForm, ui.editorError, saveApplication);
submitDialog(ui.revocation, ui.revocationForm, ui.revocationError,
  () => updateApplication(selectedApp, { revoked: true }));
ui.add.addEventListener('click', () => openEditor());
ui.refresh.addEventListener('click', loadApplications);
ui.logout.addEventListener('click', logout);

// Le retour OAuth ajoute ?auth=connected, qui ne prouve pas la connexion.
const url = new URL(location.href);
if (url.searchParams.has('auth')) {
  url.searchParams.delete('auth');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
loadApplications();
