# Project Reference

## Purpose

Nicolabz Identity is a Node.js service that authenticates browser applications
with Google OpenID Connect and provides a central, session-based API for
application-specific JSON synchronization in each user's Google Drive.

It is a web API, not a general-purpose OpenID Connect provider.

## Architecture

- `src/server.js` composes configuration, SQLite repositories, Google OAuth,
  Drive access, synchronization, and Fastify HTTP routes.
- `src/config.js` validates environment configuration.
- `src/lib/client-app-registry.js` manages application IDs, allowed browser
  origins, and options. SQLite is the source of truth; admins edit it from
  `/admin/applications`. `CLIENT_APPS_JSON` is only a one-time import.
- `src/auth/` implements Google authorization-code flows, PKCE, identity
  verification, sessions, and Drive authorization.
- `src/auth/export-tokens.js` and `src/http/export/` provide read-only exports
  for programs. Tokens are stored hashed and only give access to their owner's
  data, for the selected applications.
- `src/db/` owns the SQLite schema and repositories. Drive refresh tokens are
  encrypted before persistence.
- `src/drive/` accesses the Drive API. Sync documents use the private
  `appDataFolder`; the internal `/demo` also supports visible text-file uploads.
- `src/sync/` implements explicit versioned reads and writes with conflict
  detection. Login does not trigger synchronization.
- `src/http/` contains Fastify routes, CORS/origin checks, cookies, and the
  integrated demo and status pages.

## Conventions and Constraints

- Registered applications are stored server-side and are keyed by unique,
  immutable IDs. Revoked applications keep their ID and origins reserved. Their origins must be exact and cannot be shared by other applications.
- The `demo` application ID and the API's public origin are reserved.
- OAuth flows use `state`, `nonce`, PKCE, a browser-bound cookie, and a
  short-lived, one-use database record.
- Browser sessions are opaque server-side tokens. Google refresh tokens are
  encrypted with the configured token-encryption key.
- Drive authorization and data synchronization are separate concerns. Never
  synchronize or alter user documents merely because a login or consent flow
  completed.
- Keep changes compatible with existing environment configurations and SQLite
  data unless a task explicitly requires a migration.

## Development

- Runtime: Node.js `>=22.13.0`.
- Dependencies are declared in `package.json`.
- Run tests with `npm test`; run the syntax check with `npm run check`.
- Keep project documentation in English. See `docs/USAGE.md` for verified
  configuration and operation instructions.
