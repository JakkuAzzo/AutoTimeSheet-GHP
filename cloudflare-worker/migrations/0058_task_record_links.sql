PRAGMA foreign_keys = ON;

-- References contain identifiers only. Source labels and access are resolved
-- for each viewer, so task visibility never grants access to source records.
CREATE TABLE IF NOT EXISTS task_record_links (
  link_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES records(record_id),
  source_kind TEXT NOT NULL CHECK(source_kind IN ('job-cards','job-cards-archive','estimates','estimates-archive','estimates-index','timesheets','timesheets-sharepoint','invoices','offsite-appointments','offsite-clock','offsite-bookings')),
  source_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT '',
  linked_by_oid TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  UNIQUE(task_id,source_kind,source_id,tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_task_record_links_task ON task_record_links(task_id,linked_at,link_id);
