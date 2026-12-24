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
the API and SQLite only; test `/demo` with a Google account separately.

Back up SQLite and the encryption key securely before updating. For a live
SQLite database, use SQLite's online backup rather than copying only the
database file while WAL is active. For example, with the `sqlite3` CLI:

```sh
mkdir -p "$HOME/backups"
sqlite3 /var/volumes/nicolabz-identity/identity.sqlite \
  ".backup '$HOME/backups/nicolabz-identity-$(date +%F-%H%M%S).sqlite'"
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

The public home page and `GET /api/public/applications` expose registered
application IDs and their `requiresDrive` and `multiple` settings, excluding
the internal demo. They do not expose origins, credentials, or file names.
`requiresDrive: false` means Drive is optional at login, not forbidden.
Protect the service at the reverse proxy if application IDs or settings
should not be public.

The **Compter mes fichiers** button counts JSON sync files only for the
currently signed-in Google account. It explicitly reads Drive on demand;
it does not create, change, or synchronize files. A count includes the
classic single-file document and any named multi-file documents, even if
multi-file mode is currently disabled. An unavailable or revoked Drive
authorization produces an unavailable count, not zero.

The count endpoint requires a session and the exact `PUBLIC_BASE_URL` origin,
and does not expose file names or counts to other application origins.

## Admin Page

Set `ADMIN_EMAILS` to one or more comma-separated Google account emails to
enable `/admin`, a read-only list of every account that has completed a Google
login:

```dotenv
ADMIN_EMAILS=admin@example.org
```

- The page shows each account's email, name, first and latest login, whether it
  has an unexpired session, and whether a Drive credential is stored.
- After an admin signs in, **Comptes**, **Applications**, and **Accès** links
  appear in the header of the home page and `/demo`. Other visitors do not see them.
- Refused logins are not recorded, and the application used is not tracked.
- When `ADMIN_EMAILS` is empty or absent, the admin routes are not registered
  and return `404`.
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
| Origins | Exact origins without a path, each used by one application. HTTPS only in production; `http://localhost` is accepted in development. The `PUBLIC_BASE_URL` origin is reserved |
| `requiresDrive` | Requests Drive at the next login; existing sessions are unchanged |
| `multiple` | Enables named JSON files. Disabling it blocks access without deleting files |

Revoking an application refuses its logins and API requests at once, including
Google logins in progress. It does not delete Drive files or end user sessions,
which are shared by all applications. Reauthorizing restores the same settings.
A revoked application keeps its ID and origins reserved, and there is no
permanent deletion, so that another application cannot take over its files.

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
- `https://www.googleapis.com/auth/drive.file` only for the internal `/demo`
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

Paths are relative to `PUBLIC_BASE_URL`. The dashboard lists these functional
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
| GET | `/` | Public | HTML dashboard |
| GET | `/health` | Public | `200` with `{"status":"ok"}` after a local SQLite check |
| GET | `/api/public/status` | Public | `200` with local checks and aggregate statistics |
| GET | `/api/public/applications` | Public | `200` with registered app IDs and options, excluding `demo` |
| GET | `/api/session` | Public | `200` with session state; `user` is `null` when anonymous |
| POST | `/api/logout` | Allowed origin | `200` with `{"ok":true}`; removes the current session if present |
| POST | `/api/drive/disconnect` | Session, allowed origin | `200` with `{"ok":true}`; removes the local Drive credential |
| GET | `/api/home/access` | Service origin | `200` with `{"isAdmin":false}`; controls the administration menu |
| POST | `/api/home/applications/:appId/file-count` | Session, service origin, Drive | `200` with counts for the signed-in user |

`GET /api/public/status` returns
`{"status":"ok","checks":{"api":"ok","sqlite":"ok"},"statistics":{"totalUsers":0,"activeUsers":0,"connectedDrives":0,"registeredApplications":0}}`.
These checks do not test Google services.
`GET /api/public/applications` returns
`{"applications":[{"id":"pecule","requiresDrive":true,"multiple":true}]}`.
The anonymous session response is
`{"authenticated":false,"user":null,"driveConnected":false}`. When signed
in, `user` contains `id`, `email`, `name`, and `picture`; `driveConnected`
only indicates that a local credential exists, not that Google still accepts it.

For example, the file-count response is
`{"appId":"pecule","legacy":1,"named":2,"total":3}`. It reads Drive metadata
on demand, including named files when multi-file mode is disabled. See
[Home Page Applications](#home-page-applications).

### Administration

These routes exist only when `ADMIN_EMAILS` is set.

| Method | Path | Access | Response |
| --- | --- | --- | --- |
| GET | `/admin` | Public shell without account data | HTML admin page |
| GET | `/admin/applications` | Public shell without application data | HTML application manager |
| GET | `/admin/access` | Public shell without token data | HTML export token manager |
| GET | `/admin/login` | Public | `302` to the Google login start, returning to `/admin`, or to `/admin/applications` with `?page=applications`, or to `/admin/access` with `?page=access` |
| GET | `/api/admin/users` | Admin session, service origin | `200` with `{"users":[...]}`, latest login first |
| GET | `/api/admin/applications` | Admin session, service origin | `200` with `{"applications":[...]}`, including revoked ones |
| POST | `/api/admin/applications` | Admin session, service origin | `{"id":"pecule","origins":["https://pecule.example.org"],"requiresDrive":true,"multiple":true}`; `201` with `{"application":{...}}` |
| PATCH | `/api/admin/applications/:appId` | Admin session, service origin | Any of `origins`, `requiresDrive`, `multiple`, `revoked`; `200` with `{"application":{...}}` |
| GET | `/api/admin/export-tokens` | Admin session, service origin | `200` with `{"exportTokens":[...]}`, only those of the signed-in admin |
| POST | `/api/admin/export-tokens` | Admin session, service origin | `{"name":"Cortex","apps":["pecule"],"expiresInDays":365}`; `201` with `{"token":"nzx_...","exportToken":{...}}` |
| DELETE | `/api/admin/export-tokens/:id` | Admin session, service origin | `200` with `{"ok":true}`; `404` for another admin's token |
| GET | `/api/export/:appId` | Export token, Drive | `200` with every document of the application |

Each user contains `id`, `email`, `name`, `firstLoginAt`, `lastLoginAt`
(milliseconds since the Unix epoch), `hasActiveSession`, and `driveConnected`.
Each application contains `id`, `origins`, `requiresDrive`, `multiple`,
`createdAt`, `updatedAt`, and `revokedAt` (`null` when authorized).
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
| GET | `/demo` | Public | HTML demo; `/demo/` redirects to it |
| GET | `/demo/login` | Public | `302` to the demo's Google login start |
| GET | `/demo/drive` | Public redirect; destination requires a session | `302` to the demo's Drive authorization start |
| POST | `/api/demo/text-file` | Session, service origin, Drive | `201` with the created visible Drive text file |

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
| 413 | `EXPORT_TOO_LARGE` | The export exceeds 200 files or 50 MiB |
| 429 | `EXPORT_IN_PROGRESS` | An export is already running with this token |
| 502 | `DRIVE_API_FAILED` / `GOOGLE_NETWORK_FAILED` | Google Drive failed or could not be reached |
| 504 | `EXPORT_TIMEOUT` | The export took more than 35 seconds |

`UNKNOWN_APP` may also be a `400` when starting an OAuth flow with an
undeclared app or creating an export token. Other OAuth, validation, and provider errors can also occur.
Do not treat a failed or timed-out write as proof that Drive did not apply it.

### Static assets

The server also provides `/favicon.svg`, `/home/*`, `/demo/*`, and `/layout/*`
styles and scripts, and the design system files under `/theme/*`. `/admin/*`
assets are served only when `ADMIN_EMAILS` is set.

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
