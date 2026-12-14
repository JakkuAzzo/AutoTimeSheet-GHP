CREATE TABLE IF NOT EXISTS portal_activity_viewers (
  owner_oid TEXT NOT NULL, owner_upn TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '',
  created_by_oid TEXT NOT NULL, created_by_upn TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(owner_oid,owner_upn)
);
CREATE TABLE IF NOT EXISTS portal_activity_access_audit (
  audit_id TEXT PRIMARY KEY, actor_oid TEXT NOT NULL, actor_upn TEXT NOT NULL,
  target_oid TEXT NOT NULL, target_upn TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('grant','revoke')), created_at TEXT NOT NULL
);
