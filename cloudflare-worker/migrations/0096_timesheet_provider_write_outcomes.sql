-- Recorded only by the internal publisher after independent final readback.
CREATE TABLE IF NOT EXISTS timesheet_provider_write_outcomes (
 attempt_id TEXT PRIMARY KEY REFERENCES timesheet_provider_write_reservations(attempt_id),
 published_etag TEXT NOT NULL, verification_digest TEXT NOT NULL, verified_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS timesheet_provider_write_outcomes_no_update BEFORE UPDATE ON timesheet_provider_write_outcomes BEGIN SELECT RAISE(ABORT,'provider write outcome is immutable'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_provider_write_outcomes_no_delete BEFORE DELETE ON timesheet_provider_write_outcomes BEGIN SELECT RAISE(ABORT,'provider write outcome is immutable'); END;
