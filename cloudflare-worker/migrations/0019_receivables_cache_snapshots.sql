-- Immutable SharePoint snapshot paths; the version guards against older concurrent refreshes replacing newer results.
CREATE TABLE IF NOT EXISTS receivables_cache_snapshots (
 tenant_id TEXT PRIMARY KEY,
 snapshot_path TEXT NOT NULL,
 refreshed_at TEXT NOT NULL,
 content_hash TEXT NOT NULL,
 version INTEGER NOT NULL CHECK (version >= 1)
);
