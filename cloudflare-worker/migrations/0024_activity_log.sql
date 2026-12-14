CREATE TABLE IF NOT EXISTS portal_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  actor_oid TEXT NOT NULL,
  actor_upn TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  target_reference TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS portal_activity_order ON portal_activity(id DESC);
