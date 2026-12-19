CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

SELECT id, path FROM entries ORDER BY created_at DESC;
