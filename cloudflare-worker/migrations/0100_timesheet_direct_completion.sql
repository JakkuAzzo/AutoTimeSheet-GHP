-- Internal direct-receiver completion. This migration does not add a route or
-- verify the provider; callers must revalidate current source and readback.
CREATE TABLE IF NOT EXISTS timesheet_direct_completions (
 attempt_id TEXT PRIMARY KEY REFERENCES timesheet_direct_receipt_evidence(attempt_id),
 completed_at TEXT NOT NULL CHECK(length(completed_at)=24)
);
CREATE TRIGGER IF NOT EXISTS timesheet_direct_completion_validate BEFORE INSERT ON timesheet_direct_completions
WHEN NOT EXISTS (
 SELECT 1 FROM timesheet_direct_receipt_evidence e
 JOIN timesheet_publication_attempts a ON a.attempt_id=e.attempt_id AND a.record_id=e.record_id AND a.generation=e.generation
 JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id AND b.flow_run_id=e.flow_run_id
 JOIN timesheet_publication_scopes p ON p.record_id=a.record_id AND p.subject_oid=a.subject_oid AND p.pay_month=a.pay_month AND p.desired_revision=a.revision AND p.generation=a.generation
 JOIN dispatch_queue q ON q.record_id=a.record_id
 JOIN timesheet_delivery_routes route ON route.record_id=a.record_id AND route.flow_run_id=b.flow_run_id AND route.generation=a.generation AND route.workbook_id=e.workbook_id
 WHERE e.attempt_id=NEW.attempt_id AND q.status='sending' AND q.last_sent_at IS NULL
 AND EXISTS (SELECT 1 FROM timesheet_delivery_receipts started WHERE started.record_id=a.record_id AND started.flow_run_id=b.flow_run_id AND started.run_started_at=route.run_started_at AND started.event_type='flow_started' AND json_extract(started.evidence_json,'$.generation')=a.generation)
 AND EXISTS (SELECT 1 FROM timesheet_delivery_receipts v WHERE v.record_id=a.record_id AND v.flow_run_id=b.flow_run_id AND v.run_started_at=route.run_started_at AND v.event_type='workbook_verified' AND json_extract(v.evidence_json,'$.generation')=a.generation AND json_extract(v.evidence_json,'$.sourceRowVerification') IN ('source-row-v1','source-row-v2'))
 AND EXISTS (SELECT 1 FROM timesheet_delivery_receipts done WHERE done.record_id=a.record_id AND done.flow_run_id=b.flow_run_id AND done.run_started_at=route.run_started_at AND done.event_type='flow_completed' AND json_extract(done.evidence_json,'$.generation')=a.generation)
)
BEGIN SELECT RAISE(ABORT,'direct completion evidence is incomplete'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_direct_completions_no_update BEFORE UPDATE ON timesheet_direct_completions BEGIN SELECT RAISE(ABORT,'direct completion is immutable'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_direct_completions_no_delete BEFORE DELETE ON timesheet_direct_completions BEGIN SELECT RAISE(ABORT,'direct completion is immutable'); END;

DROP TRIGGER IF EXISTS timesheet_publication_queue_no_unverified_release;
CREATE TRIGGER IF NOT EXISTS timesheet_publication_queue_no_unverified_release BEFORE UPDATE OF status ON dispatch_queue
WHEN OLD.status IN ('sending','sent','failed','uncertain') AND NEW.status IN ('queued','skipped','completed')
 AND EXISTS (SELECT 1 FROM timesheet_publication_scopes p WHERE p.record_id=OLD.record_id)
 AND NOT (NEW.status='completed' AND (
  EXISTS (SELECT 1 FROM timesheet_publication_scopes p JOIN timesheet_publication_completions done
   ON done.subject_oid=p.subject_oid AND done.pay_month=p.pay_month AND done.revision=p.desired_revision
   WHERE p.record_id=OLD.record_id AND done.generation=p.generation AND done.revision=p.published_revision
    AND done.generation=p.published_generation AND done.drive_id=p.published_drive_id AND done.item_id=p.published_item_id AND done.etag=p.published_etag)
  OR (OLD.status='sending' AND OLD.last_sent_at IS NULL AND EXISTS (
   SELECT 1 FROM timesheet_direct_completions done JOIN timesheet_direct_receipt_evidence e ON e.attempt_id=done.attempt_id
   JOIN timesheet_publication_attempts a ON a.attempt_id=e.attempt_id
   JOIN timesheet_publication_scopes p ON p.record_id=a.record_id AND p.subject_oid=a.subject_oid AND p.pay_month=a.pay_month AND p.desired_revision=a.revision AND p.generation=a.generation
   WHERE p.record_id=OLD.record_id AND e.record_id=p.record_id AND e.generation=p.generation)))
 )
BEGIN SELECT RAISE(ABORT,'gmt_timesheet_publication_in_progress'); END;
CREATE TRIGGER IF NOT EXISTS timesheet_direct_completion_queue AFTER INSERT ON timesheet_direct_completions
BEGIN
 UPDATE dispatch_queue SET status='completed',updated_at=NEW.completed_at
 WHERE status='sending' AND last_sent_at IS NULL AND record_id=(SELECT record_id FROM timesheet_direct_receipt_evidence WHERE attempt_id=NEW.attempt_id);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'direct completion queue changed') END;
END;

DROP VIEW IF EXISTS timesheet_publication_locked_subjects;
CREATE VIEW IF NOT EXISTS timesheet_publication_locked_subjects AS
SELECT p.record_id,p.subject_oid,p.subject_upn FROM timesheet_publication_scopes p JOIN dispatch_queue q ON q.record_id=p.record_id
WHERE q.status IN ('sending','sent','failed','uncertain') OR
 (q.status='completed' AND NOT EXISTS (
  SELECT 1 FROM timesheet_publication_completions done JOIN timesheet_publication_attempts a ON a.record_id=p.record_id AND a.subject_oid=done.subject_oid AND a.pay_month=done.pay_month AND a.revision=done.revision AND a.generation=done.generation
  JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id AND b.flow_run_id=done.flow_run_id
  WHERE done.subject_oid=p.subject_oid AND done.pay_month=p.pay_month AND done.revision=p.desired_revision AND done.generation=p.generation
   AND done.revision=p.published_revision AND done.generation=p.published_generation AND done.drive_id=p.published_drive_id AND done.item_id=p.published_item_id AND done.etag=p.published_etag)
  AND NOT EXISTS (SELECT 1 FROM timesheet_direct_completions done JOIN timesheet_direct_receipt_evidence e ON e.attempt_id=done.attempt_id
   JOIN timesheet_publication_attempts a ON a.attempt_id=e.attempt_id AND a.record_id=p.record_id AND a.subject_oid=p.subject_oid AND a.pay_month=p.pay_month AND a.revision=p.desired_revision AND a.generation=p.generation
   JOIN timesheet_publication_run_bindings b ON b.attempt_id=a.attempt_id AND b.flow_run_id=e.flow_run_id
   WHERE e.record_id=p.record_id AND e.generation=p.generation));
