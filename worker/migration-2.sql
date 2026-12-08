-- Run ONCE on an existing database, AFTER migration.sql (D1 console, one statement at a time if it complains).
-- Fresh installs don't need this - schema.sql already has these columns.
ALTER TABLE maxmodes ADD COLUMN points_override INTEGER;
ALTER TABLE site_settings ADD COLUMN top_points INTEGER NOT NULL DEFAULT 2000;
ALTER TABLE site_settings ADD COLUMN decay_percent REAL NOT NULL DEFAULT 3;
