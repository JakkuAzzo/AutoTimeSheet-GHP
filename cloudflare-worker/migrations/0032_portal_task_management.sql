-- Sidecar metadata leaves the original task records and their audit history intact.
CREATE TABLE portal_task_management (
  record_id TEXT PRIMARY KEY REFERENCES records(record_id),
  assignee_upn TEXT NOT NULL DEFAULT '',
  progress TEXT NOT NULL DEFAULT 'to_do' CHECK (progress IN ('to_do','in_progress','completed')),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  updated_by_oid TEXT NOT NULL,
  updated_by_upn TEXT NOT NULL
);
CREATE INDEX idx_portal_task_assignee ON portal_task_management(assignee_upn, record_id);
INSERT INTO portal_task_management (record_id, progress, updated_at, updated_by_oid, updated_by_upn)
  SELECT record_id, CASE WHEN lower(trim(status)) IN ('completed','complete','done') THEN 'completed'
    WHEN lower(trim(status)) IN ('in progress','in-progress','in_progress') THEN 'in_progress' ELSE 'to_do' END,
    updated_at, owner_oid, owner_upn FROM records WHERE kind = 'tasks' AND status <> 'Deleted';
CREATE TRIGGER portal_task_management_on_create AFTER INSERT ON records
WHEN NEW.kind = 'tasks'
BEGIN
  INSERT INTO portal_task_management (record_id, assignee_upn, updated_at, updated_by_oid, updated_by_upn)
  VALUES (NEW.record_id, CASE WHEN json_valid(NEW.payload_json) THEN COALESCE(json_extract(NEW.payload_json, '$.assigneeUpn'), '') ELSE '' END,
    NEW.updated_at, NEW.owner_oid, NEW.owner_upn);
END;
CREATE TABLE portal_task_management_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL,
  previous_assignee_upn TEXT NOT NULL,
  assignee_upn TEXT NOT NULL,
  previous_progress TEXT NOT NULL,
  progress TEXT NOT NULL,
  previous_version INTEGER NOT NULL,
  version INTEGER NOT NULL,
  changed_at TEXT NOT NULL,
  changed_by_oid TEXT NOT NULL,
  changed_by_upn TEXT NOT NULL
);
CREATE INDEX idx_portal_task_management_audit ON portal_task_management_audit(record_id, id);
CREATE TRIGGER portal_task_management_audit_change AFTER UPDATE ON portal_task_management
BEGIN
  INSERT INTO portal_task_management_audit (record_id, previous_assignee_upn, assignee_upn, previous_progress, progress, previous_version, version, changed_at, changed_by_oid, changed_by_upn)
  VALUES (OLD.record_id, OLD.assignee_upn, NEW.assignee_upn, OLD.progress, NEW.progress, OLD.version, NEW.version, NEW.updated_at, NEW.updated_by_oid, NEW.updated_by_upn);
END;
CREATE TRIGGER portal_task_management_audit_no_update BEFORE UPDATE ON portal_task_management_audit BEGIN
  SELECT RAISE(ABORT, 'Task management audit is immutable');
END;
CREATE TRIGGER portal_task_management_audit_no_delete BEFORE DELETE ON portal_task_management_audit BEGIN
  SELECT RAISE(ABORT, 'Task management audit cannot be deleted');
END;
