CREATE TABLE public_announcement (
  id INTEGER PRIMARY KEY CHECK (id = 1), message TEXT NOT NULL,
  starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, enabled INTEGER NOT NULL,
  version INTEGER NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
);
CREATE TABLE public_announcement_audit (
  id TEXT PRIMARY KEY, message TEXT NOT NULL, starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL, enabled INTEGER NOT NULL, version INTEGER NOT NULL,
  updated_at TEXT NOT NULL, actor_oid TEXT NOT NULL, actor_upn TEXT NOT NULL
);
