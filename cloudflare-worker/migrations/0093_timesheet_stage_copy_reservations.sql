CREATE TABLE IF NOT EXISTS timesheet_stage_copy_reservations (
 attempt_id TEXT PRIMARY KEY, flow_run_id TEXT NOT NULL, record_id TEXT NOT NULL,
 generation TEXT NOT NULL, destination_drive_id TEXT NOT NULL, destination_item_id TEXT NOT NULL,
 destination_parent_id TEXT NOT NULL, destination_etag TEXT NOT NULL,
 stage_folder_id TEXT NOT NULL, reserved_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS timesheet_stage_copy_reservations_no_update BEFORE UPDATE ON timesheet_stage_copy_reservations BEGIN SELECT RAISE(ABORT,'stage reservation is immutable'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_stage_copy_reservations_no_delete BEFORE DELETE ON timesheet_stage_copy_reservations BEGIN SELECT RAISE(ABORT,'stage reservation is immutable'); END;
CREATE TABLE IF NOT EXISTS timesheet_stage_copy_receipts (
 attempt_id TEXT PRIMARY KEY REFERENCES timesheet_stage_copy_reservations(attempt_id),
 item_id TEXT NOT NULL, item_etag TEXT NOT NULL, baseline_sha256 TEXT NOT NULL, verified_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS timesheet_stage_copy_receipts_no_update BEFORE UPDATE ON timesheet_stage_copy_receipts BEGIN SELECT RAISE(ABORT,'stage copy receipt is immutable'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_stage_copy_receipts_no_delete BEFORE DELETE ON timesheet_stage_copy_receipts BEGIN SELECT RAISE(ABORT,'stage copy receipt is immutable'); END;
