CREATE TABLE request_decision_audit (
  event_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL,
  actor_oid TEXT NOT NULL,
  actor_upn TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'reject')),
  previous_status TEXT NOT NULL,
  resulting_status TEXT NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN ('time_off', 'legacy_confirmed')),
  expected_updated_at TEXT NOT NULL,
  expected_version TEXT NOT NULL,
  note TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE INDEX idx_request_decisions_record ON request_decision_audit(record_id, occurred_at);
CREATE TRIGGER request_decision_audit_no_update BEFORE UPDATE ON request_decision_audit BEGIN
  SELECT RAISE(ABORT, 'Request decision audit is immutable');
END;
CREATE TRIGGER request_decision_audit_no_delete BEFORE DELETE ON request_decision_audit BEGIN
  SELECT RAISE(ABORT, 'Request decision audit cannot be deleted');
END;
