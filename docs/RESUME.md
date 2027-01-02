# Architecture Summary

Nicolabz Identity is a Node.js 22+ Fastify API for Google OpenID Connect
sessions shared across allowlisted browser applications, with optional
per-application Google Drive authorization and explicit JSON synchronization.

- `src/server.js` composes configuration, SQLite, OAuth, Drive, sync, and HTTP.
- `src/lib/client-apps.js` validates app IDs and origins and builds the
  in-memory lookups; `src/lib/client-app-registry.js` persists apps in SQLite
  and refreshes those lookups in place after each change, without a restart.
  `requiresDrive` and multi-file sync option `multiple` default to `false`.
- `src/auth/` handles authorization-code OAuth with `state`, `nonce`, PKCE,
  identity verification, and encrypted Drive refresh-token persistence.
- `src/auth/export-tokens.js` manages hashed read-only tokens for
  `GET /api/export/:appId`, limited to their owner's data and selected apps.
- `src/db/` stores users, client applications, export tokens, opaque sessions, temporary OAuth flows, encrypted
  Drive credentials, and per-app Drive file IDs.
- `src/drive/` reads and writes JSON in each user's Drive `appDataFolder`;
  multi-file apps use per-app folders.
- Binary policies are managed per application in `/admin/applications`.
  `src/lib/binary-policy.js` validates upload limits, formats and signatures. `src/http/binary-routes.js`
  verifies the session, origin and expected account. `src/sync/binary-service.js`
  serializes transfers per user, application and digest. `src/drive/binary-drive.js`
  uses resumable uploads and range reads. SQLite v6 keeps encrypted session URLs
  and progress in `binary_uploads`, never the file contents.
- `src/sync/` exposes explicit versioned sync with conflict detection; login
  does not synchronize data.
- `src/http/` provides Fastify routes, CORS/origin enforcement, cookies, the
  public home page, `/confidentialite` privacy page, `/conditions` terms of service, and the optional admin pages
  restricted to `ADMIN_EMAILS`: `/admin` account list, `/admin/applications`
  manager, `/admin/access` export tokens, `/admin/service` dashboard, and `/demo`.
- `src/lib/app-presentation.js` validates the icon and lists the colors of the
  application cards shown on the home page.
- `src/http/layout/` holds the header and head shared by every page;
  `src/http/theme/nicolabz/` is an unmodified copy of the Nicolabz design system,
  updated with `npm run sync:design-system`.

Configuration is supplied through environment variables. `CLIENT_APPS_JSON` is
imported once, when the applications table is created, then ignored. Tests use the Node.js built-in test runner (`npm test`).
See [USAGE.md](./USAGE.md) for Google Cloud and deployment configuration.
