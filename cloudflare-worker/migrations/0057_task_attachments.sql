PRAGMA foreign_keys = ON;

-- Metadata and reservations only. File bytes live in a private R2 bucket
-- accessed solely via the authenticated Worker task routes.
CREATE TABLE IF NOT EXISTS task_attachments (
  attachment_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES records(record_id),
  object_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK(size_bytes > 0),
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
  actor_oid TEXT NOT NULL,
  actor_upn TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK(status IN ('uploading','complete','cancelled')),
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_task_attachments_active_unique ON task_attachments(record_id, file_name, sha256, actor_oid) WHERE status IN ('uploading','complete');
CREATE INDEX IF NOT EXISTS idx_task_attachments_record ON task_attachments(record_id, status, created_at);
CREATE TABLE IF NOT EXISTS task_attachment_audit (
  attachment_id TEXT PRIMARY KEY REFERENCES task_attachments(attachment_id),
  record_id TEXT NOT NULL REFERENCES records(record_id),
  actor_oid TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action = 'uploaded'),
  created_at TEXT NOT NULL
);
