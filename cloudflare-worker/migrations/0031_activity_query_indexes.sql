CREATE INDEX IF NOT EXISTS portal_activity_actor_scope ON portal_activity(actor_oid COLLATE NOCASE,id DESC);
CREATE INDEX IF NOT EXISTS xero_operation_actor_scope ON xero_activity_operations(actor_oid COLLATE NOCASE,created_at DESC,operation_id DESC);
CREATE INDEX IF NOT EXISTS xero_operation_review_order ON xero_activity_operations(created_at DESC,operation_id DESC);
CREATE INDEX IF NOT EXISTS receivables_pending_actor_scope ON receivables_pending_images(actor_oid COLLATE NOCASE,created_at DESC,upload_id DESC);
CREATE INDEX IF NOT EXISTS receivables_pending_review_order ON receivables_pending_images(created_at DESC,upload_id DESC);
