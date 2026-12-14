CREATE TABLE IF NOT EXISTS xero_activity_operations (
  operation_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, target_id TEXT NOT NULL,
  action TEXT NOT NULL, request_fingerprint TEXT NOT NULL,
  actor_oid TEXT NOT NULL, actor_upn TEXT NOT NULL, actor_name TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','confirmed','rejected','unresolved','partially_confirmed')),
  phase TEXT NOT NULL CHECK(phase IN ('started','authorised')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS xero_activity_active_target ON xero_activity_operations(tenant_id,target_id)
WHERE state IN ('pending','unresolved','partially_confirmed');
