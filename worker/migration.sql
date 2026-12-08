-- Run ONCE on an existing database (D1 console, one statement at a time if it complains).
-- Fresh installs don't need this - schema.sql already has these columns.
ALTER TABLE maxmodes RENAME COLUMN creator TO verifier;
ALTER TABLE maxmodes ADD COLUMN game TEXT;
ALTER TABLE maxmodes ADD COLUMN verifier_id TEXT;
ALTER TABLE maxmodes ADD COLUMN link_id TEXT;
