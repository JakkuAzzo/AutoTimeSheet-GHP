-- Preserve existing audience settings and versions while allowing a verified
-- engineer group to have its own appearance override.
CREATE TABLE website_appearance_audiences_new (
  audience TEXT PRIMARY KEY CHECK(audience IN ('admins','engineers')),
  settings TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1))
);
INSERT INTO website_appearance_audiences_new (audience,settings,version,updated_at,updated_by,enabled)
  SELECT audience,settings,version,updated_at,updated_by,enabled FROM website_appearance_audiences;
DROP TABLE website_appearance_audiences;
ALTER TABLE website_appearance_audiences_new RENAME TO website_appearance_audiences;
