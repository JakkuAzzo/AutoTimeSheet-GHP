-- Evidence only: this table does not release a queue or authorize publication.
CREATE TABLE IF NOT EXISTS timesheet_direct_receipt_evidence (
 attempt_id TEXT PRIMARY KEY REFERENCES timesheet_provider_write_outcomes(attempt_id),
 record_id TEXT NOT NULL, flow_run_id TEXT NOT NULL, generation TEXT NOT NULL,
 workbook_id TEXT NOT NULL, published_etag TEXT NOT NULL,
 verification_digest TEXT NOT NULL, recorded_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS timesheet_direct_receipt_evidence_validate BEFORE INSERT ON timesheet_direct_receipt_evidence
WHEN NOT EXISTS (
 SELECT 1 FROM timesheet_publication_attempts a
 JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id
 JOIN timesheet_provider_write_reservations w ON w.attempt_id=a.attempt_id
 JOIN timesheet_provider_write_outcomes o ON o.attempt_id=w.attempt_id
 WHERE a.attempt_id=NEW.attempt_id AND a.record_id=NEW.record_id
  AND b.flow_run_id=NEW.flow_run_id AND w.flow_run_id=NEW.flow_run_id
  AND a.generation=NEW.generation AND w.generation=NEW.generation
  AND w.destination_item_id=NEW.workbook_id AND o.published_etag=NEW.published_etag
  AND o.verification_digest=NEW.verification_digest
)
BEGIN SELECT RAISE(ABORT,'direct receipt evidence does not match provider outcome'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_direct_receipt_evidence_no_update BEFORE UPDATE ON timesheet_direct_receipt_evidence BEGIN SELECT RAISE(ABORT,'direct receipt evidence is immutable'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_direct_receipt_evidence_no_delete BEFORE DELETE ON timesheet_direct_receipt_evidence BEGIN SELECT RAISE(ABORT,'direct receipt evidence is immutable'); END;
