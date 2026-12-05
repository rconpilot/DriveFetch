CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  refresh_token TEXT NOT NULL,
  api_key_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  url TEXT NOT NULL,
  filename TEXT NOT NULL DEFAULT 'download',
  size INTEGER,
  type TEXT NOT NULL DEFAULT 'application/octet-stream',
  supports_range INTEGER NOT NULL DEFAULT 0,
  session_uri TEXT NOT NULL DEFAULT '',
  offset INTEGER NOT NULL DEFAULT 0,
  hashed_to INTEGER NOT NULL DEFAULT 0,
  md5_state TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  drive_id TEXT NOT NULL DEFAULT '',
  web_link TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status, updated_at);
