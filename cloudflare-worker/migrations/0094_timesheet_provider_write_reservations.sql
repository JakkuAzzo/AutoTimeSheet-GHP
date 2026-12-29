-- A reservation is consumed before the first provider checkout. A lost
-- response or a failed checkout is held for reconciliation, not retried.
CREATE TABLE IF NOT EXISTS timesheet_provider_write_reservations (
 attempt_id TEXT PRIMARY KEY REFERENCES timesheet_publication_attempts(attempt_id),
 flow_run_id TEXT NOT NULL, generation TEXT NOT NULL, stage_item_id TEXT NOT NULL,
 stage_etag TEXT NOT NULL, destination_item_id TEXT NOT NULL,
 destination_etag TEXT NOT NULL, reserved_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS timesheet_provider_write_reservations_no_update BEFORE UPDATE ON timesheet_provider_write_reservations BEGIN SELECT RAISE(ABORT,'provider write reservation is immutable'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_provider_write_reservations_no_delete BEFORE DELETE ON timesheet_provider_write_reservations BEGIN SELECT RAISE(ABORT,'provider write reservation is immutable'); END;
