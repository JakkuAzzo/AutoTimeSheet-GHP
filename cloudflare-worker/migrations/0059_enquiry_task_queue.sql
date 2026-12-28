-- The source insert and queue entry commit together. Existing enquiries are
-- intentionally not backfilled: the live intake's history needs reconciliation.
CREATE TABLE IF NOT EXISTS enquiry_task_queue (
  enquiry_id TEXT PRIMARY KEY REFERENCES records(record_id),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','created')),
  attempts INTEGER NOT NULL DEFAULT 0,
  queued_at TEXT NOT NULL,
  last_attempt_at TEXT,
  last_error TEXT,
  task_id TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_enquiry_task_queue_pending ON enquiry_task_queue(state,last_attempt_at,queued_at);
CREATE TRIGGER IF NOT EXISTS queue_new_enquiry_task AFTER INSERT ON records
WHEN NEW.kind = 'enquiries'
BEGIN
  INSERT OR IGNORE INTO enquiry_task_queue(enquiry_id,queued_at) VALUES(NEW.record_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

-- The immutable fingerprint allows mailbox retries after staff add notes to
-- the enquiry. It contains no customer text and never overwrites the source.
CREATE TABLE IF NOT EXISTS enquiry_flow_receipts (
  enquiry_id TEXT PRIMARY KEY REFERENCES records(record_id),
  owner_oid TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  first_message_id TEXT NOT NULL,
  received_at TEXT NOT NULL
);
