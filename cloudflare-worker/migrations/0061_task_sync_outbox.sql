-- Capture only managed portal tasks. Existing rows are not backfilled: their
-- Microsoft 365 provenance must be reconciled before any provider action.
CREATE TABLE IF NOT EXISTS task_sync_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('upsert', 'delete')),
  snapshot_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'dispatching', 'unknown', 'confirmed', 'failed')),
  queued_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  provider_item_id TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_task_sync_outbox_record ON task_sync_outbox(record_id, id);
CREATE INDEX IF NOT EXISTS idx_task_sync_outbox_state ON task_sync_outbox(state, id);

CREATE TRIGGER IF NOT EXISTS queue_managed_task_insert AFTER INSERT ON records
WHEN NEW.kind = 'tasks' AND CASE WHEN json_valid(NEW.payload_json) THEN json_extract(NEW.payload_json, '$.taskVisibility') IN ('private', 'all_staff') ELSE 0 END
BEGIN
  INSERT INTO task_sync_outbox(record_id, operation, snapshot_json, queued_at, updated_at)
  VALUES (NEW.record_id, 'upsert', json_object('recordId', NEW.record_id, 'ownerOid', NEW.owner_oid, 'ownerUpn', NEW.owner_upn,
    'employeeName', NEW.employee_name, 'status', NEW.status, 'recordDate', NEW.record_date, 'payload', json(NEW.payload_json)),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER IF NOT EXISTS queue_managed_task_update AFTER UPDATE ON records
WHEN OLD.kind = 'tasks'
  AND NEW.status <> 'Deleted'
  AND CASE WHEN json_valid(NEW.payload_json) THEN json_extract(NEW.payload_json, '$.taskVisibility') IN ('private', 'all_staff') ELSE 0 END
  AND (OLD.payload_json IS NOT NEW.payload_json OR OLD.status IS NOT NEW.status OR OLD.record_date IS NOT NEW.record_date)
BEGIN
  INSERT INTO task_sync_outbox(record_id, operation, snapshot_json, queued_at, updated_at)
  VALUES (NEW.record_id, 'upsert', json_object('recordId', NEW.record_id, 'ownerOid', NEW.owner_oid, 'ownerUpn', NEW.owner_upn,
      'employeeName', NEW.employee_name, 'status', NEW.status, 'recordDate', NEW.record_date, 'payload', json(NEW.payload_json)),
    strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
