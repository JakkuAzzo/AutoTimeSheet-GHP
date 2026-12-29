-- Immutable evidence; an authorization does not bypass provider verification.
CREATE TABLE IF NOT EXISTS timesheet_reviewed_queue_authorizations (
  authorization_id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES records(record_id),
  generation TEXT NOT NULL, owner_revision INTEGER NOT NULL, source_base64 TEXT NOT NULL,
  payload_json TEXT NOT NULL, review_ids_json TEXT NOT NULL, versions_json TEXT NOT NULL,
  manifest_json TEXT NOT NULL, period_settings_json TEXT NOT NULL, cycle_start TEXT NOT NULL, cycle_end TEXT NOT NULL,
  authorized_by TEXT NOT NULL, authorized_at TEXT NOT NULL, UNIQUE(record_id,generation)
);
CREATE TRIGGER IF NOT EXISTS reviewed_queue_authorization_no_update BEFORE UPDATE ON timesheet_reviewed_queue_authorizations BEGIN SELECT RAISE(ABORT,'reviewed queue authorization is immutable'); END;
CREATE TRIGGER IF NOT EXISTS reviewed_queue_authorization_no_delete BEFORE DELETE ON timesheet_reviewed_queue_authorizations BEGIN SELECT RAISE(ABORT,'reviewed queue authorization is immutable'); END;
