-- Keep the audience version when reverting to inheritance so stale edits cannot
-- recreate a removed override at an old version.
ALTER TABLE website_appearance_audiences ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1));
ALTER TABLE website_appearance_audience_audit ADD COLUMN action TEXT NOT NULL DEFAULT 'save' CHECK(action IN ('save','inherit'));
