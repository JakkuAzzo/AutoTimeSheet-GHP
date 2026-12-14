ALTER TABLE xero_activity_operations ADD COLUMN acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1));
ALTER TABLE xero_activity_operations ADD COLUMN result_invoice_id TEXT NOT NULL DEFAULT '';
ALTER TABLE xero_activity_operations ADD COLUMN result_invoice_number TEXT NOT NULL DEFAULT '';
DROP INDEX IF EXISTS xero_activity_active_target;
CREATE UNIQUE INDEX xero_activity_active_target ON xero_activity_operations(tenant_id,target_id)
WHERE state IN ('pending','unresolved','partially_confirmed') OR (state='confirmed' AND acknowledged=0);
