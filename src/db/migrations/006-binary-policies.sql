ALTER TABLE client_apps ADD COLUMN binary_files INTEGER NOT NULL DEFAULT 0 CHECK(binary_files IN (0,1));
ALTER TABLE client_apps ADD COLUMN binary_max_mib INTEGER NOT NULL DEFAULT 250 CHECK(binary_max_mib BETWEEN 1 AND 5242880);
ALTER TABLE client_apps ADD COLUMN binary_types TEXT NOT NULL DEFAULT '["application/pdf","text/html"]'
  CHECK(json_valid(binary_types) AND json_type(binary_types)='array' AND json_array_length(binary_types)>0);

-- Pre-policy sessions have no trusted type. They must restart at byte zero.
ALTER TABLE binary_uploads ADD COLUMN media_type TEXT;
