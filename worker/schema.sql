-- Max Mode List - Cloudflare D1 schema
-- Run once: Cloudflare dashboard > Storage & Databases > D1 > your database > Console (paste & run)
-- or:  npx wrangler d1 execute maxmode --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  discord_id TEXT UNIQUE NOT NULL,
  username TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'pending' CHECK (role IN ('pending','member','admin')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  site_name TEXT NOT NULL DEFAULT 'Max Mode List',
  tagline TEXT DEFAULT 'A community list of the hardest max modes',
  logo_url TEXT,
  about TEXT DEFAULT 'Welcome to the list!',
  discord_invite TEXT,
  main_cutoff INTEGER NOT NULL DEFAULT 75,
  extended_cutoff INTEGER NOT NULL DEFAULT 150,
  top_points INTEGER NOT NULL DEFAULT 2000,
  decay_percent REAL NOT NULL DEFAULT 3
);
INSERT OR IGNORE INTO site_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS maxmodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  verifier TEXT,
  game TEXT,
  verifier_id TEXT,
  link_id TEXT,
  list TEXT NOT NULL CHECK (list IN ('median','absolute')),
  position INTEGER NOT NULL,
  skill_points INTEGER NOT NULL DEFAULT 0, -- no longer used; points come from the position (see points_override)
  points_override INTEGER,
  rng INTEGER NOT NULL DEFAULT 0 CHECK (rng BETWEEN 0 AND 10),
  thumbnail_url TEXT,
  video_url TEXT,
  description TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_modes_list_pos ON maxmodes (list, position);

CREATE TABLE IF NOT EXISTS completions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  mode_id TEXT NOT NULL,
  proof_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, mode_id)
);

CREATE TABLE IF NOT EXISTS packs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  reward TEXT,
  reward_points INTEGER NOT NULL DEFAULT 0,
  list TEXT NOT NULL DEFAULT 'both' CHECK (list IN ('both','median','absolute')),
  thumbnail_url TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pack_modes (
  pack_id TEXT NOT NULL,
  mode_id TEXT NOT NULL,
  PRIMARY KEY (pack_id, mode_id)
);

CREATE TABLE IF NOT EXISTS changelog (
  id TEXT PRIMARY KEY,
  list TEXT NOT NULL CHECK (list IN ('median','absolute')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS titles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#ffd166',
  description TEXT
);
CREATE TABLE IF NOT EXISTS user_titles (
  user_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  PRIMARY KEY (user_id, title_id)
);

CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attempts_ip ON login_attempts (ip);
