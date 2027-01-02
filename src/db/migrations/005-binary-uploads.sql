CREATE TABLE binary_uploads (
  user_id INTEGER NOT NULL REFERENCES drive_credentials(user_id) ON DELETE CASCADE,
  app_id TEXT NOT NULL REFERENCES client_apps(id) ON DELETE CASCADE,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  url_encrypted TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  next_offset INTEGER NOT NULL CHECK (next_offset >= 0 AND next_offset < size),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, app_id, digest)
);
CREATE INDEX binary_uploads_expires_idx ON binary_uploads(expires_at);
