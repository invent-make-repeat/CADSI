-- Comments on a published snapshot. One row per comment; the author is the Cloudflare Access identity, never typed.
CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot   TEXT NOT NULL,
  node_id    TEXT,            -- doc node the comment is on (null for a model point)
  px REAL, py REAL, pz REAL,  -- model point in CAD millimetres (null for a doc node)
  body       TEXT NOT NULL,
  author     TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS comments_snapshot ON comments (snapshot, id);
