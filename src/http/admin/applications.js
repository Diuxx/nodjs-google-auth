const element = id => document.querySelector(`#${id}`);
const ui = {
  message: element('message'), login: element('login'), add: element('add'),
  refresh: element('refresh'),
  applications: element('applications'), rows: element('applications-rows'),
  editor: element('editor'), editorForm: element('editor-form'), editorTitle: element('editor-title'),
  editorError: element('editor-error'), id: element('app-id'), origins: element('app-origins'),
  requiresDrive: element('app-requires-drive'), multiple: element('app-multiple'),
  binary: element('app-binary'), binarySettings: element('binary-settings'), binarySize: element('binary-size'),
  binaryTypes: [...document.querySelectorAll('[name="binary-type"]')],
  name: element('app-name'), description: element('app-description'),
  iconField: element('app-icon-field'), iconPreview: element('app-icon-preview'), iconFile: element('app-icon'),
  iconChoose: element('app-icon-choose'), iconRemove: element('app-icon-remove'),
  colors: [...document.querySelectorAll('[name="color"]')],
  revocation: element('revocation'), revocationForm: element('revocation-form'),
  revocationTitle: element('revocation-title'), revocationError: element('revocation-error')
};
const API_URL = '/api/admin/applications';
// Application visée par la fenêtre ouverte ; null pour un ajout.
let selectedApp = null;
const ICON_MAX_BYTES = 200 * 1024;
const DEFAULT_COLOR = 'gris';
// Image affichée dans l'aperçu, et fichier à envoyer : undefined pour ne rien changer, null pour la retirer.
let icon = { url: null, change: undefined };

function show({ message, login = false, refresh = false, applications = false }) {
  ui.message.textContent = message;
  ui.login.hidden = !login;
  ui.refresh.hidden = !refresh;
  ui.add.hidden = !applications;
  ui.applications.hidden = !applications;
  if (!applications) ui.rows.replaceChildren();
}

function showLoadError(code) {
  if (code === 'UNAUTHENTICATED') {
    show({ message: 'Connectez-vous avec un compte administrateur.', login: true });
  } else if (code === 'ADMIN_REQUIRED') {
    show({ message: 'Ce compte n’est pas administrateur. Déconnectez-vous depuis le menu utilisateur pour en utiliser un autre.' });
  } else {
    show({ message: 'Impossible de charger les applications.', refresh: true });
  }
}

function cellWith(...children) {
  const cell = document.createElement('td');
  cell.append(...children);
  return cell;
}

function badge(text, style) {
  const label = document.createElement('span');
  label.className = `nz-badge ${style}`;
  label.textContent = text;
  return label;
}

const iconUrl = app => app.hasIcon ? `${API_URL}/${encodeURIComponent(app.id)}/icon?v=${app.updatedAt}` : null;

function showIcon(tile, url, name) {
  const content = document.createElement(url ? 'img' : 'span');
  if (url) {
    content.src = url;
    content.alt = '';
  } else {
    content.textContent = name.trim().charAt(0).toLocaleUpperCase('fr');
  }
  tile.replaceChildren(content);
}

function applicationHeading(app) {
  const tile = document.createElement('span');
  tile.className = 'tile';
  tile.setAttribute('aria-hidden', 'true');
  showIcon(tile, iconUrl(app), app.name);
  const name = document.createElement('strong');
  name.textContent = app.name;
  const id = document.createElement('small');
  id.textContent = app.id;
  const text = document.createElement('span');
  text.append(name, id);
  const layout = document.createElement('div');
  layout.className = 'cell-app';
  layout.dataset.color = app.color;
  layout.append(tile, text);
  const heading = document.createElement('th');
  heading.scope = 'row';
  heading.append(layout);
  return heading;
}

function originLine(origin) {
  const line = document.createElement('div');
  line.textContent = new URL(origin).host;
  return line;
}

function actionButton(text, style, app, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `nz-button ${style}`;
  button.textContent = text;
  button.setAttribute('aria-label', `${text} ${app.name}`);
  button.addEventListener('click', () => onClick(app, button));
  return button;
}

function fileSettings(app) {
  const cell = cellWith(app.multiple ? 'Plusieurs JSON' : 'Un JSON');
  if (app.binaryFiles) {
    const summary = document.createElement('small');
    summary.className = 'muted binary-summary';
    const formats = ui.binaryTypes.filter(input => app.binaryTypes.includes(input.value));
    summary.textContent = formats.map(input => input.labels[0].textContent).join(', ') + ' · ' + app.binaryMaxMiB + ' Mio';
    cell.append(summary);
  }
  return cell;
}

function applicationRow(app) {
  const revoked = app.revokedAt !== null;
  const actions = document.createElement('div');
  actions.className = 'row-actions';
  actions.append(
    actionButton('Modifier', 'nz-button-secondary', app, openEditor),
    revoked ? actionButton('Réautoriser', 'nz-button-ghost', app, reauthorize)
      : actionButton('Révoquer', 'nz-button-ghost', app, openRevocation)
  );
  const row = document.createElement('tr');
  row.append(
    applicationHeading(app),
    cellWith(app.description || badge('Description manquante', 'nz-badge-warning')),
    cellWith(...app.origins.map(originLine)),
    cellWith(app.requiresDrive ? 'Requis' : 'Facultatif'),
    fileSettings(app),
    cellWith(revoked ? badge('Révoquée', 'nz-badge-error') : badge('Autorisée', 'nz-badge-success')),
    cellWith(actions)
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
        ? `${active} application${active > 1 ? 's' : ''} autorisée${active > 1 ? 's' : ''}. Elles apparaissent sur l’accueil dès leur ajout.`
        : 'Aucune application déclarée pour le moment.',
      applications: true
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

const selectedColor = () => ui.colors.find(input => input.checked)?.value ?? DEFAULT_COLOR;

function refreshPreview() {
  ui.iconField.dataset.color = selectedColor();
  ui.iconRemove.hidden = !icon.url;
  showIcon(ui.iconPreview, icon.url, ui.name.value);
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result));
    reader.addEventListener('error', () => reject(new Error('Lecture de l’image impossible.')));
    reader.readAsDataURL(file);
  });
}

async function chooseIcon() {
  const [file] = ui.iconFile.files;
  // Vidé pour pouvoir choisir à nouveau le même fichier.
  ui.iconFile.value = '';
  if (!file) return;
  ui.editorError.hidden = true;
  try {
    if (file.size > ICON_MAX_BYTES) throw new Error('L’icône dépasse 200 Ko.');
    const url = await readAsDataUrl(file);
    icon = { url, change: url.slice(url.indexOf(',') + 1) };
    refreshPreview();
  } catch (error) {
    ui.editorError.textContent = error.message;
    ui.editorError.hidden = false;
  }
}

function removeIcon() {
  icon = { url: null, change: null };
  refreshPreview();
  ui.iconChoose.focus();
}

function updateBinaryFields() {
  const enabled = ui.binary.checked;
  ui.binarySettings.hidden = !enabled;
  ui.binarySize.disabled = !enabled;
  const missing = enabled && !ui.binaryTypes.some(input => input.checked);
  ui.binaryTypes[0].setCustomValidity(missing ? 'Choisissez au moins un format.' : '');
}

function openEditor(app = null) {
  selectedApp = app;
  icon = { url: app && iconUrl(app), change: undefined };
  ui.editorForm.reset();
  ui.editorError.hidden = true;
  ui.editorTitle.textContent = app ? `Modifier ${app.name}` : 'Ajouter une application';
  ui.id.disabled = Boolean(app);
  if (app) {
    ui.id.value = app.id;
    ui.name.value = app.name;
    ui.description.value = app.description;
    ui.origins.value = app.origins.join('\n');
    ui.requiresDrive.checked = app.requiresDrive;
    ui.multiple.checked = app.multiple;
    ui.binary.checked = app.binaryFiles;
    ui.binarySize.value = app.binaryMaxMiB;
    for (const input of ui.binaryTypes) input.checked = app.binaryTypes.includes(input.value);
  }
  updateBinaryFields();
  for (const input of ui.colors) input.checked = input.value === (app?.color ?? DEFAULT_COLOR);
  refreshPreview();
  ui.editor.showModal();
}

function openRevocation(app) {
  selectedApp = app;
  ui.revocationError.hidden = true;
  ui.revocationTitle.textContent = `Révoquer ${app.name}`;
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
    name: ui.name.value.trim(), description: ui.description.value.trim(), color: selectedColor(),
    ...(icon.change === undefined ? {} : { icon: icon.change }),
    binaryFiles: ui.binary.checked,
    ...(ui.binary.checked ? {
      binaryMaxMiB: ui.binarySize.valueAsNumber,
      binaryTypes: ui.binaryTypes.filter(input => input.checked).map(input => input.value)
    } : {}),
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

submitDialog(ui.editor, ui.editorForm, ui.editorError, saveApplication);
submitDialog(ui.revocation, ui.revocationForm, ui.revocationError,
  () => updateApplication(selectedApp, { revoked: true }));
ui.binary.addEventListener('change', updateBinaryFields);
ui.binarySettings.addEventListener('change', updateBinaryFields);
ui.name.addEventListener('input', refreshPreview);
for (const input of ui.colors) input.addEventListener('change', refreshPreview);
ui.iconChoose.addEventListener('click', () => ui.iconFile.click());
ui.iconFile.addEventListener('change', chooseIcon);
ui.iconRemove.addEventListener('click', removeIcon);
ui.add.addEventListener('click', () => openEditor());
ui.refresh.addEventListener('click', loadApplications);

// Le retour OAuth ajoute ?auth=connected, qui ne prouve pas la connexion.
const url = new URL(location.href);
if (url.searchParams.has('auth')) {
  url.searchParams.delete('auth');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
loadApplications();
