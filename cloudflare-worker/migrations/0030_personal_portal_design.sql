CREATE TABLE personal_portal_design (
  actor_oid TEXT PRIMARY KEY, theme TEXT NOT NULL CHECK(theme IN ('default','classic','heritage','modern')),
  version INTEGER NOT NULL CHECK(version > 0), updated_at TEXT NOT NULL
);
