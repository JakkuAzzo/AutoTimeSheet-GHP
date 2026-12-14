ALTER TABLE xero_activity_operations ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 0 CHECK(reviewed IN (0,1));
CREATE TABLE xero_activity_operation_reviews (
  operation_id TEXT PRIMARY KEY, reviewer_oid TEXT NOT NULL, reviewer_upn TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('effect_confirmed','no_effect_confirmed','unknown_risk_accepted')),
  note TEXT NOT NULL, reviewed_at TEXT NOT NULL
);
DROP INDEX xero_activity_active_target;
CREATE UNIQUE INDEX xero_activity_active_target ON xero_activity_operations(tenant_id,target_id)
WHERE state='pending' OR (state IN ('unresolved','partially_confirmed') AND reviewed=0) OR (state='confirmed' AND acknowledged=0);
