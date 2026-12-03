CREATE TABLE IF NOT EXISTS receivables_cell_records (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
  field TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', image_path TEXT NOT NULL DEFAULT '',
  image_type TEXT NOT NULL DEFAULT '', image_hash TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS receivables_cell_records_tenant ON receivables_cell_records(tenant_id, invoice_id, field, created_at);
