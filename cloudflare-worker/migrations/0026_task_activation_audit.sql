-- Preserve the complete previous record when an old pending task is made
-- active. The trigger and update run in the same database transaction.
CREATE TABLE task_activation_audit (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL,
  previous_status TEXT NOT NULL,
  previous_updated_at TEXT NOT NULL,
  resulting_status TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  previous_record_json TEXT NOT NULL
);
CREATE INDEX idx_task_activation_record ON task_activation_audit(record_id, audit_id);
CREATE TRIGGER audit_task_activation AFTER UPDATE OF status ON records
WHEN OLD.kind = 'tasks' AND lower(trim(OLD.status)) = 'pending approval' AND NEW.status = 'Active'
BEGIN
  INSERT INTO task_activation_audit (record_id, previous_status, previous_updated_at, resulting_status, changed_at, previous_record_json)
  VALUES (OLD.record_id, OLD.status, OLD.updated_at, NEW.status, NEW.updated_at,
    json_object('record_id', OLD.record_id, 'owner_oid', OLD.owner_oid, 'owner_upn', OLD.owner_upn,
      'employee_name', OLD.employee_name, 'kind', OLD.kind, 'action', OLD.action, 'status', OLD.status,
      'start_date', OLD.start_date, 'end_date', OLD.end_date, 'record_date', OLD.record_date,
      'submitted_at', OLD.submitted_at, 'updated_at', OLD.updated_at, 'issue', OLD.issue,
      'payload_json', OLD.payload_json, 'created_at', OLD.created_at));
END;
CREATE TRIGGER task_activation_audit_no_update BEFORE UPDATE ON task_activation_audit BEGIN
  SELECT RAISE(ABORT, 'Task activation audit is immutable');
END;
CREATE TRIGGER task_activation_audit_no_delete BEFORE DELETE ON task_activation_audit BEGIN
  SELECT RAISE(ABORT, 'Task activation audit cannot be deleted');
END;
