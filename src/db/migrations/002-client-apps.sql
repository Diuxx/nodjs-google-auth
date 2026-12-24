CREATE TABLE client_apps (
  id TEXT PRIMARY KEY,
  requires_drive INTEGER NOT NULL CHECK (requires_drive IN (0, 1)),
  multiple INTEGER NOT NULL CHECK (multiple IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE client_app_origins (
  origin TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES client_apps(id) ON DELETE CASCADE
);
CREATE INDEX client_app_origins_app_idx ON client_app_origins(app_id);
