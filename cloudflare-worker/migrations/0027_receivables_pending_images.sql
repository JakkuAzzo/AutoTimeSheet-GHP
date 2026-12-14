-- A durable inventory for uploads that may have reached SharePoint before a D1 failure.
CREATE TABLE IF NOT EXISTS receivables_pending_images (
  upload_id TEXT PRIMARY KEY, entry_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
  image_path TEXT NOT NULL, actor_oid TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS receivables_pending_images_entry ON receivables_pending_images(tenant_id,entry_id);
