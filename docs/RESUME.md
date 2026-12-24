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
- `src/sync/` exposes explicit versioned sync with conflict detection; login
  does not synchronize data.
- `src/http/` provides Fastify routes, CORS/origin enforcement, cookies, the
  status page, the internal `/demo`, and the optional `/admin`
  account list, `/admin/applications` manager, and `/admin/access` export tokens,
  restricted to `ADMIN_EMAILS`.
- `src/http/layout/` holds the header and head shared by every page;
  `src/http/theme/nicolabz/` is an unmodified copy of the Nicolabz design system,
  updated with `npm run sync:design-system`.

Configuration is supplied through environment variables. `CLIENT_APPS_JSON` is
imported once, when the applications table is created, then ignored. Tests use the Node.js built-in test runner (`npm test`).
See [USAGE.md](./USAGE.md) for Google Cloud and deployment configuration.
