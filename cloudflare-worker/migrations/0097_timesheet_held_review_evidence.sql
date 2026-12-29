-- Evidence only; this table does not authorize a queue or release an import hold.
CREATE TABLE IF NOT EXISTS timesheet_held_review_evidence (
  record_id TEXT PRIMARY KEY REFERENCES records(record_id) ON DELETE CASCADE,
  owner_revision INTEGER NOT NULL,
  source_base64 TEXT NOT NULL,
  review_ids_json TEXT NOT NULL
);
