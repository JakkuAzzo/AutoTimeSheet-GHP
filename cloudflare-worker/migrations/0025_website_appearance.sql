CREATE TABLE website_appearance (id INTEGER PRIMARY KEY CHECK(id = 1), settings TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
CREATE TABLE website_appearance_audit (id TEXT PRIMARY KEY, settings TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL, actor_oid TEXT NOT NULL, actor_upn TEXT NOT NULL);
