# Usage and Operations

## Requirements and Development

- Node.js `>=22.13.0` and npm.
- A Google Cloud project with an OAuth web client.
- For local development, copy `.env.example` to `.env`, set the Google OAuth
  credentials, and generate `TOKEN_ENCRYPTION_KEY_BASE64` with `npm run secret`.
  Do not commit `.env`.

Install dependencies, run the tests, and start the development server:

```sh
npm install
npm test
node --env-file=.env --watch src/server.js
```

The API listens on port `3000` by default. `npm run dev` also opens a browser
using a Windows-specific command. `npm start` starts without watch mode and
expects its environment to have already been supplied. `npm run check` checks
JavaScript syntax.

## Production Deployment

The supplied service installer targets Debian or Ubuntu with rootless Podman,
systemd user services (Quadlet), Nginx, and Certbot. Run it from a normal SSH
account, not as root. The account needs working rootless Podman, `sudo`, and
OpenSSL; the script installs Nginx, Certbot, and curl if missing. Point the
public domain's DNS at the server and allow HTTP and HTTPS before deployment.
The installer configures the host's Nginx site and obtains a certificate; review
the script and the existing host configuration before running it.

```sh
./ops/deploy-service.sh --domain auth.example.org --email admin@example.org
```

On first installation, the script prompts for Google credentials, an optional
email allowlist, and the admin emails. Add applications afterwards from
[`/admin/applications`](#managing-applications). It generates an encryption key and writes the configuration to
`~/.config/nicolabz-identity/identity.env` with mode `600`. Use
`./ops/deploy-service.sh --help` for all options; `--configure-env` revisits
the interactive configuration. Reconfiguration retains an existing encryption key.

The installer uses one container listening on port `3000`, published only as
`127.0.0.1:3001` on the host. Nginx terminates HTTPS and proxies to that host
port. The SQLite database is in
`/var/volumes/nicolabz-identity/identity.sqlite`, bind-mounted at `/app/data`;
configuration and credentials are kept outside the data directory. The script
enables user lingering and creates a rootless Quadlet service.

Production `PUBLIC_BASE_URL` and configured application origins must use
HTTPS. Applications should be on the same site as the API for the session
cookie's `SameSite=Lax` behavior; locally, use `localhost` consistently instead
of mixing it with `127.0.0.1`.

### Standalone Podman

For an existing reverse proxy without the installer-managed Quadlet, prepare
`~/.config/nicolabz-identity/identity.env` from
`ops/production.env.example`. Restrict it to the deploying user, set the
Google credentials and `ADMIN_EMAILS`, and set
`TOKEN_ENCRYPTION_KEY_BASE64` to a new key from `npm run secret` **only for a
new installation**. Do not replace the key of an existing installation.
Keep `PORT=3000`: `3001` is the published host port, not the container port.

```sh
./ops/deploy-podman.sh
```

Run this command from the repository root as the rootless Podman user. The
script binds `127.0.0.1:3001` to container port `3000` and uses the same host
data directory. `ENV_FILE` may select another environment file. Configure
HTTPS and the reverse proxy separately. This standalone mode refuses to run
when the installer-managed Quadlet file exists; use the redeployment command
below for that service.

### Verification, updates, and backups

```sh
systemctl --user status nicolabz-identity.service
journalctl --user -u nicolabz-identity.service -n 100 --no-pager
curl -fsS http://127.0.0.1:3001/health
curl -fsS https://auth.example.org/health
```

The service and journal commands apply to the Quadlet installation. For
standalone Podman, use `podman ps` and
`podman logs --tail 100 nicolabz-identity`. A successful health response checks
the API and SQLite only; test `/demo` with an admin Google account separately.

Back up SQLite and the encryption key securely before updating. The backup
script takes the target directory as its only argument:

```sh
./ops/backup-service.sh "$HOME/backups"
```

It writes `nicolabz-identity-YYYY-MM-DD-HHMMSS.sqlite` after an integrity
check, without stopping the service. It uses SQLite's online backup from the
deployed application image, so `sqlite3` is not needed on the host. It also
works while the service is stopped, and never deletes older backups.

To restore a backup, stop the service and replace the database. Move the `-wal`
and `-shm` files away too: they belong to the replaced database.

```sh
systemctl --user stop nicolabz-identity.service
mkdir -p "$HOME/identity-before-restore"
mv /var/volumes/nicolabz-identity/identity.sqlite* "$HOME/identity-before-restore/"
cp "$HOME/backups/nicolabz-identity-YYYY-MM-DD-HHMMSS.sqlite" \
  /var/volumes/nicolabz-identity/identity.sqlite
systemctl --user start nicolabz-identity.service
```

Back up the encryption key separately and do not print or publish the
environment file. After updating the checkout, redeploy the Quadlet service:

```sh
./ops/redeploy-service.sh
```

The redeployment script builds the image, restarts the service, and checks
`127.0.0.1:3001/health`. `--skip-build` reuses the existing image. It does not
change the environment, Nginx, certificate, or SQLite data. For standalone
Podman, run `./ops/deploy-podman.sh` again instead.

Neither installer automatically migrates or deletes the old named Podman
volume `nicolabz-identity-data`. If it contains needed data, plan and verify a
backup and migration before using the new host directory. Keep a compatible
previous image and database backup for rollback.

`./ops/clean-service.sh --dry-run` displays the Quadlet cleanup plan. Normal
cleanup preserves SQLite data and credentials. Its optional `--purge` mode is
destructive and requires explicit confirmation; review its help and backups
before using it.

## Home Page Applications

The public home page presents every authorized application, in ID order, with the
name, description, icon, and color entered at
[`/admin/applications`](#managing-applications). Each card links to the first
origin of the application. Adding or revoking an application updates the page
immediately.

`GET /api/public/applications` exposes the same information with the application
ID, `requiresDrive`, and `multiple`, excluding the internal demo. It does not
expose the other origins, credentials, or file names. `requiresDrive: false` means
Drive is optional at login, not forbidden. Protect the service at the reverse proxy
if this information should not be public.

The privacy page at `/confidentialite` and the terms of service at `/conditions` are
linked from every page, as Google requires to publish the OAuth application. Their
date, publisher, and contact address are in `src/http/privacy/`; update them when they
change. The privacy page states the default 14-day session; update it if
`SESSION_DAYS` changes.

The header shows the Drive state of the signed-in account. **Drive à réautoriser**
appears once Google has refused the stored token, which the service only detects
when it uses Drive, and disappears after a new authorization.

## Service Page

Admins see the service status, aggregate statistics, and API routes at
`/admin/service`. Other visitors are redirected to the home page.

## Admin Page

Set `ADMIN_EMAILS` to one or more comma-separated Google account emails to
enable `/admin`, a read-only list of every account that has completed a Google
login:

```dotenv
ADMIN_EMAILS=admin@example.org
```

- The page shows each account's email, name, first and latest login, whether it
  has an unexpired session, and whether a Drive credential is stored.
- After an admin signs in, **Service**, **Comptes**, **Applications**, and **Accès**
  links appear in the header, and **Démo** in the user menu. Other visitors do not
  see them, and the server redirects them away from `/admin/service` and `/demo`.
- Refused logins are not recorded, and the application used is not tracked.
- When `ADMIN_EMAILS` is empty or absent, the admin routes and `/demo` are not
  registered and return `404`.
- If `ALLOWED_EMAILS` is set, every admin email must also be in it; otherwise
  the service refuses to start.
- Admin rights are checked on each request. Restart the service after changing
  `ADMIN_EMAILS`; no new login is needed for the change to apply.

No additional Google redirect URI is required.

## Managing Applications

Admins listed in `ADMIN_EMAILS` manage the authorized applications at
`/admin/applications`. Changes are stored in SQLite and apply immediately,
without a restart.

| Setting | Rule |
| --- | --- |
| ID | Lowercase letter, then up to 39 characters among `a-z`, `0-9`, `_`, `-`. Immutable: it names the Drive files. `demo` is reserved |
| Name | Shown on the home page, 1–40 characters. Defaults to the capitalized ID |
| Description | Shown on the home page, 120 characters at most |
| Icon | SVG, PNG, or WebP, 200 KiB at most, preferably square. Without one, the initial of the name is shown |
| Color | Background of the icon: `peche`, `vert`, `prune`, `bleu`, or `gris` |
| Origins | The home page opens the first one. Exact origins without a path, each used by one application. HTTPS only in production; `http://localhost` is accepted in development. The `PUBLIC_BASE_URL` origin is reserved |
| `requiresDrive` | Requests Drive at the next login; existing sessions are unchanged |
| `multiple` | Enables named JSON files. Disabling it blocks access without deleting files |
| `binaryFiles` | Allows binary storage. Off by default |
| `binaryMaxMiB` | Per-file limit in whole MiB, from 1 to 5,242,880. Defaults to 250 |
| `binaryTypes` | Unique, nonempty list of supported MIME types. Defaults to PDF and HTML |

Revoking an application refuses its logins and API requests at once, including
Google logins in progress. It does not delete Drive files or end user sessions,
which are shared by all applications. Reauthorizing restores the same settings.
A revoked application keeps its ID and origins reserved, and there is no
permanent deletion, so that another application cannot take over its files.

Names, descriptions, icons, and colors use SQLite schema version 4. Back up SQLite
before this update: earlier versions refuse to open a migrated database. Existing
applications get their capitalized ID as name, and no description or icon.

### Migrating from CLIENT_APPS_JSON

The first start that creates the applications table (SQLite schema version 2)
imports `CLIENT_APPS_JSON` once, if it is set. Later values are ignored, and the
service logs a reminder while the variable is present. It must still be valid
if present; remove it once the new version is confirmed.

Back up SQLite before this update: earlier versions refuse to open a migrated
database. To roll back, restore that backup and keep `CLIENT_APPS_JSON` in the
environment. Without `ADMIN_EMAILS`, imported applications keep working but
cannot be changed.

## Exporting Data

A program without a browser or a signed-in user, such as a scheduled job, can
download all the JSON documents of an application with an export token. Access is
read-only and limited to the data of the admin who created the token; nobody can
export another account's data.

Create a token at `/admin/access`: give it a name, select one or more authorized
applications, and choose when it expires. The token starts with `nzx_` and is
displayed once; only its hash is stored. It cannot be edited: delete it and create
another to change its applications. Each account can have up to 10 tokens. The page
shows the last use, to spot forgotten tokens.

```sh
read -rs TOKEN
curl -sS -H "Authorization: Bearer $TOKEN" https://auth.example.org/api/export/pecule
```

```json
{
  "appId": "pecule",
  "exportedAt": "2026-12-24T07:00:00.000Z",
  "files": [
    { "name": null, "version": 42, "updatedAt": "2026-12-23T21:10:00.000Z", "data": {} },
    { "name": "2026-12.json", "version": 3, "updatedAt": "2026-12-23T21:12:00.000Z", "data": {} }
  ]
}
```

- `name` is `null` for the single document, listed first. Named files follow in
  alphabetical order, even when `multiple` is disabled. `files` is empty when
  nothing is stored.
- The export contains the last synchronized data, not necessarily today's. Check
  each `updatedAt` and report data that is too old.
- If one file cannot be read, the whole export fails: there is no partial result.
  Each file is consistent with its own version, without a lock across files.
- Limits: 200 files, 50 MiB, 35 seconds, and one export at a time per token.
- A token stops working when it expires or is deleted, or when its account is
  removed from `ADMIN_EMAILS` or `ALLOWED_EMAILS`. Revoking an application blocks
  its export; reauthorizing it restores access.
- Session cookies are ignored, and CORS does not allow the `Authorization` header,
  so web pages cannot use this route.

The owner's Drive authorization must stay valid. While the Google consent screen
is in testing mode, it generally expires after 7 days; exports then return
`409 DRIVE_RECONNECT_REQUIRED` until the owner reconnects Drive.

Export tokens use SQLite schema version 3. Back up SQLite before this update:
earlier versions refuse to open a migrated database.

## Google Cloud

Configure the Google OAuth consent screen and a **Web application** OAuth
client. Enable the **Google Drive API** when any application uses Drive. Add
the scopes actually used by the server under the consent screen's **Data
Access**:

- `openid`, `email`, and `profile` for Google identity.
- `https://www.googleapis.com/auth/drive.appdata` for application sync data.
- `https://www.googleapis.com/auth/drive.file` only for the admin `/demo`
  feature that creates visible text files in the user's Drive.

For OAuth redirect URIs, retain the existing server callbacks; no new callback
or browser-side Google client is needed:

```text
https://auth.example.org/auth/google/callback
https://auth.example.org/auth/drive/callback
```

Use the corresponding `http://localhost:3000` callback URLs for local
development. While the consent screen is in testing mode, add each test
account. Google publication and verification requirements depend on the
requested scopes and project audience; follow the requirements shown for the
Cloud project.

## Per-Application Drive Policy

Each application's `requiresDrive` setting, edited in
[Managing Applications](#managing-applications), controls whether its initial
Google login also requests the Drive `appDataFolder` scope. It is off by
default, which requests identity only. The browser continues to send
the same `app` and `return_to` parameters; it cannot enable or disable Drive.
The internal `demo` app is not part of this setting.

When `requiresDrive` is true, the server requests `drive.appdata` during the
Google login with offline access, verifies that Drive scope was granted, and
encrypts any returned refresh token before storing it in SQLite. An existing
stored refresh token is retained if Google does not return a replacement. If
neither is available, login fails with `MISSING_REFRESH_TOKEN` rather than
creating a session that cannot use Drive.

Drive authorization remains separately available through
`/auth/drive/start?app=<id>&return_to=<url>` for applications that do not
require Drive at login and for reauthorization. That flow requires an
authenticated session and verifies that the Google account's stable `sub`
matches the signed-in account. It requests offline access and explicit consent.
If a required-Drive login cannot obtain a refresh token, sign in through an
identity-only application first, then use the separate Drive authorization
flow to reauthorize.

Google consent refusal does not establish a new session or store Drive
credentials. An existing session remains intact. `POST /api/drive/disconnect`
attempts to revoke Google's token and removes the local encrypted credential
even if Google has already revoked it. It does not delete sync indexes or
Drive documents. An externally revoked or expired token can be reauthorized
through the separate Drive flow.

Login and authorization do not synchronize application data. Sync occurs
only when a client explicitly calls the sync API. Existing encrypted credentials and sync documents remain in
place when the policy is changed.

After changing the environment configuration, restart or redeploy the server;
application settings do not need it. Keep the same OAuth client, callback URLs, SQLite database, and encryption key.

## Application Integration

Applications start Google login using the existing routes:

```js
const url = new URL('https://auth.example.org/auth/google/start');
url.searchParams.set('app', 'pecule');
url.searchParams.set('return_to', location.href);
location.assign(url.href);
```

Use the configured app ID as the sync namespace, include
`credentials: 'include'` in browser API requests, and send the returned sync
version with each write. A `409 SYNC_CONFLICT` requires the client to reload
and resolve the conflict; the server does not merge documents automatically.

## HTTP Routes

Paths are relative to `PUBLIC_BASE_URL`. The Service page lists these functional
routes; the tables below describe their contracts. Static assets are listed
separately. JSON examples are illustrative, not live service data.

### Access and browser requests

- **Public** routes do not require a session.
- **Session** means an authenticated session cookie. Browser API calls from
  an application should use `credentials: 'include'`.
- **Allowed origin** means the request's `Origin` must belong to an
  authorized application or be the reserved `PUBLIC_BASE_URL` origin for the demo.
  For sync routes, the origin must belong to the requested `appId`.
- **Service origin** means the exact `PUBLIC_BASE_URL` origin, not another
  registered application's origin.
- **Export token** means an `Authorization: Bearer nzx_...` header. See
  [Exporting Data](#exporting-data).
- **Drive** means a stored Drive credential for the signed-in user; an expired
  or revoked authorization can still require reconnection.
- **Multi** additionally requires `multiple: true` for that application.

The internal `demo` app is reserved and cannot use sync routes. CORS allows
credentials and the methods `GET`, `PUT`, `POST`, `PATCH`, `DELETE`, and
`OPTIONS` for configured origins; it does not replace the per-route checks
above. JSON request bodies use `Content-Type: application/json`. The general
request body limit is 1 MiB; the demo text endpoint has a smaller limit.

### Service, session, and dashboard

| Method | Route | Access | Success |
| --- | --- | --- | --- |
| GET | `/` | Public | HTML home page |
| GET | `/confidentialite` | Public | HTML privacy page |
| GET | `/conditions` | Public | HTML terms of service |
| GET | `/login` | Public | `302` to the Google login start, returning to `/` |
| GET | `/login/drive` | Public redirect; destination requires a session | `302` to the Drive authorization start, returning to `/` |
| GET | `/health` | Public | `200` with `{"status":"ok"}` after a local SQLite check |
| GET | `/api/public/status` | Public | `200` with local checks |
| GET | `/api/public/applications` | Public | `200` with the authorized applications, excluding `demo` |
| GET | `/api/public/applications/:appId/icon` | Public | `200` with the icon; `404` without one or once revoked |
| GET | `/api/session` | Public | `200` with session state; `user` is `null` when anonymous |
| POST | `/api/logout` | Allowed origin | `200` with `{"ok":true}`; removes the current session if present |
| POST | `/api/drive/disconnect` | Session, allowed origin | `200` with `{"ok":true}`; removes the local Drive credential |
| GET | `/api/home/access` | Service origin | `200` with `{"isAdmin":false}`; controls the administration menu |

`GET /api/public/status` returns `{"status":"ok","checks":{"api":"ok","sqlite":"ok"}}`.
`GET /api/admin/status` adds
`"statistics":{"totalUsers":0,"activeUsers":0,"connectedDrives":0,"registeredApplications":0}`.
These checks do not test Google services.
`GET /api/public/applications` returns
`{"applications":[{"id":"pecule","name":"Pécule","description":"...","color":"peche","url":"https://pecule.example.org","iconUrl":"/api/public/applications/pecule/icon?v=1","requiresDrive":true,"multiple":true}]}`,
where `iconUrl` is `null` without an icon.
The anonymous session response is
`{"authenticated":false,"user":null,"driveConnected":false,"driveReconnectRequired":false}`.
When signed in, `user` contains `id`, `email`, `name`, and `picture`; `driveConnected`
only indicates that a local credential exists, and `driveReconnectRequired` that
Google refused it the last time it was used.

### Administration

These routes exist only when `ADMIN_EMAILS` is set.

| Method | Path | Access | Response |
| --- | --- | --- | --- |
| GET | `/admin` | Public shell without account data | HTML admin page |
| GET | `/admin/applications` | Public shell without application data | HTML application manager |
| GET | `/admin/service` | Admin session; others are redirected to `/` | HTML service page |
| GET | `/admin/access` | Public shell without token data | HTML export token manager |
| GET | `/admin/login` | Public | `302` to the Google login start, returning to `/admin`, or to `/admin/applications` with `?page=applications`, or to `/admin/access` with `?page=access` |
| GET | `/api/admin/status` | Admin session, service origin | `200` with local checks and aggregate statistics |
| GET | `/api/admin/users` | Admin session, service origin | `200` with `{"users":[...]}`, latest login first |
| GET | `/api/admin/applications` | Admin session, service origin | `200` with `{"applications":[...]}`, including revoked ones |
| GET | `/api/admin/applications/:appId/icon` | Admin session, service origin | `200` with the icon, including for a revoked application |
| POST | `/api/admin/applications` | Admin session, service origin | Optional `name`, `description`, `color`, `icon`, `binaryFiles`, `binaryMaxMiB`, and `binaryTypes`, with `{"id":"pecule","origins":["https://pecule.example.org"],"requiresDrive":true,"multiple":true}`; `201` with `{"application":{...}}` |
| PATCH | `/api/admin/applications/:appId` | Admin session, service origin | Any of `name`, `description`, `color`, `icon`, `origins`, `requiresDrive`, `multiple`, `binaryFiles`, `binaryMaxMiB`, `binaryTypes`, `revoked`; `200` with `{"application":{...}}` |
| GET | `/api/admin/export-tokens` | Admin session, service origin | `200` with `{"exportTokens":[...]}`, only those of the signed-in admin |
| POST | `/api/admin/export-tokens` | Admin session, service origin | `{"name":"Cortex","apps":["pecule"],"expiresInDays":365}`; `201` with `{"token":"nzx_...","exportToken":{...}}` |
| DELETE | `/api/admin/export-tokens/:id` | Admin session, service origin | `200` with `{"ok":true}`; `404` for another admin's token |
| GET | `/api/export/:appId` | Export token, Drive | `200` with every document of the application |

Each user contains `id`, `email`, `name`, `firstLoginAt`, `lastLoginAt`
(milliseconds since the Unix epoch), `hasActiveSession`, and `driveConnected`.
Each application contains `id`, `name`, `description`, `color`, `hasIcon`, `origins`, `requiresDrive`, `multiple`,
`binaryFiles`, `binaryMaxMiB`, `binaryTypes`,
`createdAt`, `updatedAt`, and `revokedAt` (`null` when authorized). `icon` is sent
as the Base64 content of the file, or `null` to remove it.
Each export token contains `id`, `name`, `apps`, `createdAt`, `expiresAt` (`null`
when permanent), and `lastUsedAt` (`null` when never used). On creation, `name` has
1–60 characters, `apps` lists 1–20 distinct authorized applications, and
`expiresInDays` is 1–3650, `null` for no expiration, or 365 when omitted.
A signed-in account that is not an admin receives `403 ADMIN_REQUIRED`.
Requests from other origins, including registered applications, receive
`403 ORIGIN_FORBIDDEN`.

### OAuth and demo

| Method | Route | Access | Success |
| --- | --- | --- | --- |
| GET | `/auth/google/start?app=<id>&return_to=<url>` | Public | `302` to Google for identity, with Drive scope if configured |
| GET | `/auth/google/callback` | Google OAuth flow | `302` to the approved return URL with `auth=connected` |
| GET | `/auth/drive/start?app=<id>&return_to=<url>` | Session | `302` to Google for Drive authorization |
| GET | `/auth/drive/callback` | Google OAuth flow, same session | `302` to the approved return URL with `drive=connected` |
| GET | `/demo` | Admin session; others are redirected to `/` | HTML demo; `/demo/` redirects to it |
| GET | `/demo/login` | Public | `302` to the demo's Google login start |
| GET | `/demo/drive` | Admin session; others are redirected to `/` | `302` to the demo's Drive authorization start |
| POST | `/api/demo/text-file` | Admin session, service origin, Drive | `201` with the created visible Drive text file |

The OAuth start routes require a registered `app` and an absolute `return_to`
URL with an origin registered for that app. Encode query values when building
the URL. Callbacks are invoked by Google and require the active browser-bound
flow; they are not general-purpose login endpoints. Google consent refusal
returns `400 GOOGLE_AUTH_DECLINED`. The separate Drive flow also verifies
that the Google account matches the signed-in account.

The demo text request is `{"filename":"example.txt","content":"Hello"}`.
The filename must be a simple `.txt` name of at most 100 characters, without
`..`; content is limited to 16 KiB UTF-8. A successful response has the form
`{"id":"<drive-id>","name":"example.txt","url":"https://drive.google.com/file/d/<drive-id>/view"}`.
This creates a visible file in My Drive and does not delete it automatically.

### Synchronization

All sync routes require a session, the origin registered for `:appId`, and
Drive access. `:appId` identifies the application; `:name` is a validated
JSON filename. Multi-file routes additionally require the app's `multiple`
setting. See [Multiple JSON Files](#multiple-json-files) for naming rules,
examples, conflict handling, and deletion precautions.

| Method | Route | Access | Request and success |
| --- | --- | --- | --- |
| GET | `/api/sync/:appId` | Session, app origin, Drive | `200` with the single document, or version `0` and `null` data if absent |
| PUT | `/api/sync/:appId` | Session, app origin, Drive | `{"version":N,"data":{}}`; `200` with the updated document |
| GET | `/api/sync/:appId/files` | Session, app origin, Drive, multi | `200` with `{"appId":"pecule","files":["comptes.json"]}` |
| GET | `/api/sync/:appId/files/:name` | Session, app origin, Drive, multi | `200` with the named document; `404` if absent |
| PUT | `/api/sync/:appId/files/:name` | Session, app origin, Drive, multi | `{"version":N,"data":{}}`; `200` with the created or updated document |
| PATCH | `/api/sync/:appId/files/:name` | Session, app origin, Drive, multi | `{"version":N,"name":"new.json"}`; `200` with the renamed document |
| DELETE | `/api/sync/:appId/files/:name?version=N` | Session, app origin, Drive, multi | `200` with `{"ok":true}`; permanently deletes the file |

Write `data` must be a JSON object or array. Use version `0` to create a
document and the latest returned version to update it. Named-file rename and
delete require a version of at least `1`. A single-document response contains
`appId`, `version`, `updatedAt`, and `data`; named-document responses also
contain `name`.

### Errors

Application errors handled by the server return JSON in this shape:
`{"error":{"code":"SYNC_CONFLICT","message":"..."}}`. Common cases include:

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `VALIDATION_FAILED` | Invalid request body or query parameters |
| 400 | `INVALID_APPLICATION` | Invalid application ID, origin, or option |
| 400 | `INVALID_ICON` | The application icon is not an SVG, PNG, or WebP image |
| 400 | `INVALID_SYNC_FILENAME` | Invalid named-file source or destination |
| 400 | `GOOGLE_AUTH_DECLINED` | Google login or authorization was refused |
| 401 | `UNAUTHENTICATED` | A required session is missing |
| 401 | `INVALID_EXPORT_TOKEN` | The export token is missing, unknown, deleted, or expired, or its account is no longer an allowed admin |
| 403 | `ADMIN_REQUIRED` | The signed-in account is not listed in `ADMIN_EMAILS` |
| 403 | `EXPORT_NOT_ALLOWED` | The application is unknown, revoked, or not selected for this export token |
| 403 | `ORIGIN_FORBIDDEN` | The request origin is not allowed for the route |
| 403 | `MULTIPLE_SYNC_DISABLED` | Multi-file mode is disabled for this app |
| 404 | `UNKNOWN_APP` / `SYNC_FILE_NOT_FOUND` | App or named file not found |
| 404 | `EXPORT_TOKEN_NOT_FOUND` | No such token for the signed-in admin |
| 409 | `EXPORT_TOKEN_LIMIT` | The account already has 10 export tokens |
| 409 | `APPLICATION_EXISTS` / `ORIGIN_ALREADY_USED` / `RESERVED_APPLICATION` | Application ID or origin already used or reserved |
| 409 | `SYNC_CONFLICT` | The supplied version is stale |
| 409 | `SYNC_FILENAME_EXISTS` / `DUPLICATE_DRIVE_FILES` | Destination exists or Drive contains duplicate names |
| 409 | `DRIVE_NOT_CONNECTED` / `DRIVE_RECONNECT_REQUIRED` / `DRIVE_ACCESS_DENIED` | Drive authorization is missing, expired, or denied |
| 413 | `PAYLOAD_TOO_LARGE` / `TEXT_FILE_TOO_LARGE` | The applicable request or text content limit was exceeded |
| 413 | `ICON_TOO_LARGE` | The application icon exceeds 200 KiB |
| 413 | `EXPORT_TOO_LARGE` | The export exceeds 200 files or 50 MiB |
| 429 | `EXPORT_IN_PROGRESS` | An export is already running with this token |
| 502 | `DRIVE_API_FAILED` / `GOOGLE_NETWORK_FAILED` | Google Drive failed or could not be reached |
| 504 | `EXPORT_TIMEOUT` | The export took more than 35 seconds |

`UNKNOWN_APP` may also be a `400` when starting an OAuth flow with an
undeclared app or creating an export token. Other OAuth, validation, and provider errors can also occur.
Do not treat a failed or timed-out write as proof that Drive did not apply it.

### Static assets

The server also provides `/favicon.svg`, `/home/*`, and `/layout/*` styles and
scripts, and the design system files under `/theme/*` and `/fonts/*`. `/admin/*` and
`/demo/*` assets are served only when `ADMIN_EMAILS` is set.

### Design system

All pages share the header in `src/http/layout/` and follow the application shell
of [nicolabz-design-system](https://github.com/Diuxx/nicolabz-design-system). Its
files are copied, unmodified, into `src/http/theme/nicolabz/`, because it is not
published to npm. To update them from a local checkout:

```sh
npm run sync:design-system -- ../nicolabz-design-system
```

## Multiple JSON Files

Enable `multiple` for each application that needs several files, in
[Managing Applications](#managing-applications). It is off by default, which
disables the named-file routes. It is independent of `requiresDrive`: an app can request Drive during login
or use the existing separate Drive authorization flow.

The routes and access requirements are listed under
[Synchronization](#synchronization).

Names must start with an ASCII letter or digit and contain only ASCII letters,
digits, `_`, or `-` before the lowercase `.json` extension. The base name is
1–96 characters. Names are case-sensitive; Drive IDs are never supplied by
the client.

Create `comptes.json` by sending `PUT /api/sync/pecule/files/comptes.json`
with `Content-Type: application/json`:

```json
{"version":0,"data":{"accounts":[]}}
```

The response contains the filename, new version, timestamp and data:

```json
{"appId":"pecule","name":"comptes.json","version":1,"updatedAt":"2026-01-01T00:00:00.000Z","data":{"accounts":[]}}
```

For updates, send the last known version. Stale versions return
`409 SYNC_CONFLICT` without writing. Lists include all pages, sorted by name.
If Drive contains duplicate folder or file names, the API reports
`409 DUPLICATE_DRIVE_FILES` instead of choosing one.

To rename a file, send `PATCH /api/sync/pecule/files/comptes.json` with
`{"version":1,"name":"accounts.json"}`. The response has the same shape as
a read, with the new name and incremented version. Renaming to the same name
checks the version but leaves the document unchanged. An occupied target
returns `409 SYNC_FILENAME_EXISTS`; a missing source returns
`404 SYNC_FILE_NOT_FOUND`.

To delete the renamed document, send
`DELETE /api/sync/pecule/files/accounts.json?version=2`. A successful deletion
returns `{"ok":true}`. This permanently deletes the Drive file rather than
moving it to the trash. Confirm the user's intent and keep a backup if needed.
After a timeout or lost response, re-read before retrying; recreating a name
starts its version at 1, so a version is not a permanent file identity. A
stale request can therefore match a replacement with the same name and
version. A timed-out Drive operation may also complete after a later read;
verify its outcome before retrying or reusing the name.

The server creates a folder named `nicolabz.<appId>` inside each user's
private `appDataFolder` on the first write. The Google OAuth client and this
space are shared across applications: folder names are an organization
mechanism, while the API enforces session and origin isolation. Reads and
lists do not create folders or files.

Existing single-file routes and their `nicolabz.<appId>.json` documents stay
available even when `multiple` is enabled. No data is moved or copied
automatically. To switch an existing client, explicitly read its old document
and copy it into a new named file using the API, verifying the result before
making any separate cleanup decision.

The service provides no automatic migration or automatic sync. Files previously
created directly under `appDataFolder` by the separate metadata-based
multi-file implementation are not migrated or listed by these routes; they
remain untouched and require an explicit, verified migration. The service
uses in-memory locks within one server process; do not run multiple writing
instances against the same data. Drive writes outside this process are not
protected by an atomic compare-and-swap. The existing 1 MiB HTTP request body
limit applies to each write.

## Resumable binary storage

Back up SQLite and the encryption key before deployment. Startup migrates
to schema v6 even when binary storage is disabled. A pre-v6 server refuses
this database. For rollback, restore the matching pre-upgrade backup.

Open `/admin/applications`, edit the app and enable **Autoriser le stockage
de fichiers binaires**. Select the per-file size and formats, then save.
The settings persist in SQLite and take effect on the next request without
restarting. Existing apps start disabled. Disabling access keeps files
and settings intact. Changing size or types affects new uploads and the
next chunk of pending uploads, leaving existing downloads available.
A chunk already forwarded to Google can finish. Older untyped transfers
must restart with POST.

For example, PATCH `/api/admin/applications/learn` with
`{"binaryFiles":true,"binaryMaxMiB":250,"binaryTypes":["application/pdf","text/html"]}`.
Other supported types are `image/png`, `image/jpeg`, `image/webp` and `image/gif`.
The API checks the declared MIME type and first-block signature. HTML must
start with an HTML doctype or html element within the first 8 KiB, allowing
leading whitespace, a UTF-8 BOM and comments. Signature checks do not sanitize
documents. Downloads remain opaque attachments.

The exact app origin, active Identity session and Drive authorization are
required. Neither `multiple` nor `requiresDrive` enables binary transfers.
Login and Drive consent alone never start a transfer.

Send cookies with `credentials: 'include'` and set `X-Identity-User` to the
decimal user ID from `GET /api/session` associated with the **original**
local library. Stop on `ACCOUNT_CHANGED`. Never change the header to retry
an old account's queue. The API derives ownership from the cookie.

Use `/api/sync/:appId/blobs` as the base URL. The digest is the lowercase
64-character SHA-256 hex of the original bytes. All offsets are zero-based.

| Method | Relative URL | Request and response |
|---|---|---|
| GET | base | `{ "files": [{ "digest": "...", "size": 42, "verified": true }] }` |
| POST | `/:digest` | JSON `{"size":42,"mediaType":"application/pdf"}` starts, probes or deduplicates a nonempty file |
| PUT | `/:digest?offset=N` | Raw `application/octet-stream` bytes at the returned offset |
| GET | `/:digest?offset=N` | One block of up to 1 MiB, HTTP 200. Advance by its byte length |
| DELETE | `/:digest` | Permanently removes the file and local transfer record. Returns `{"ok":true}` even if absent |

POST and PUT return `{ "size": 42, "offset": 0, "chunkSize": 1048576, "complete": false }`
with the current values. Upload exactly the smaller of the remaining bytes
and `chunkSize`. After a lost response, `UPLOAD_EXPIRED` or `OFFSET_CONFLICT`,
repeat POST and resume at the offset acknowledged by Drive. An expired
session may restart at zero. Use bounded retries with backoff. Only update
the application catalogue once `complete` is true. Before accepting restored
bytes verify the total size and SHA-256 locally. A mismatch blocks reads
and successful completion. Inspect the original before explicit removal
of an unverified file.

Files live at `nicolabz.<appId>.<digest>.bin` in the user's private
`appDataFolder`. Keep titles, MIME types and references in the app's
versioned JSON. JSON exports exclude binary content. Remove a binary only
when no catalogue entry uses it. SQLite keeps the encrypted upload URL,
user and application IDs, digest, size, MIME type, offset and expiry. Records expire
after seven days and are pruned on startup and hourly. Drive disconnection
clears them. Use a single writing instance as for JSON writes. The existing
1 MiB request limit applies per chunk.

## Data and Troubleshooting

- Refresh tokens are encrypted with `TOKEN_ENCRYPTION_KEY_BASE64`; keep that
  key separate from the SQLite volume and back it up securely.
- Login does not change `drive_credentials` for apps without `requiresDrive`.
- Drive sync JSON files live in the user's private `appDataFolder`. The
  visible `/demo` text upload is separate and uses `drive.file`.
- If Drive reports `DRIVE_RECONNECT_REQUIRED`, use the separate Drive
  authorization flow and grant access to the same Google account.
- If an app reports `DRIVE_PERMISSION_MISSING`, verify that the
  `drive.appdata` scope is declared in Google Cloud and that the application
  has `requiresDrive: true` when Drive is required during login.
- `MISSING_REFRESH_TOKEN` means no new refresh token was returned and no
  encrypted one was stored for that account. Reauthorize Drive through an
  identity-only login as described above.
