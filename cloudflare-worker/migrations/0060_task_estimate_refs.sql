-- Opaque references avoid placing canonical email identifiers in task URLs.
-- Mappings are filled lazily when authorised staff browse indexed estimates.
CREATE TABLE IF NOT EXISTS task_estimate_refs (
  reference TEXT PRIMARY KEY,
  canonical_id TEXT NOT NULL UNIQUE REFERENCES estimate_index(canonical_id) ON DELETE CASCADE
);
