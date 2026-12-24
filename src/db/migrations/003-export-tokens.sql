CREATE TABLE export_tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER
);
CREATE INDEX export_tokens_user_idx ON export_tokens(user_id);

CREATE TABLE export_token_apps (
  token_id INTEGER NOT NULL REFERENCES export_tokens(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL REFERENCES client_apps(id) ON DELETE CASCADE,
  PRIMARY KEY (token_id, app_id)
);
