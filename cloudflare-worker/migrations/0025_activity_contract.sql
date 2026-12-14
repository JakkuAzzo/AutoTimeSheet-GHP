ALTER TABLE portal_activity ADD COLUMN subject_oid TEXT NOT NULL DEFAULT '';
ALTER TABLE portal_activity ADD COLUMN subject_upn TEXT NOT NULL DEFAULT '';
ALTER TABLE portal_activity ADD COLUMN target_id TEXT NOT NULL DEFAULT '';
ALTER TABLE portal_activity ADD COLUMN reference_type TEXT NOT NULL DEFAULT '';
ALTER TABLE portal_activity ADD COLUMN outcome TEXT NOT NULL DEFAULT 'confirmed';
ALTER TABLE portal_activity ADD COLUMN event_fingerprint TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS portal_activity_actor_order ON portal_activity(actor_oid, actor_upn, id DESC);
CREATE TRIGGER IF NOT EXISTS portal_activity_key_conflict BEFORE INSERT ON portal_activity
WHEN EXISTS (SELECT 1 FROM portal_activity WHERE event_key=NEW.event_key AND event_fingerprint<>NEW.event_fingerprint)
BEGIN SELECT RAISE(ABORT, 'Activity event key conflict'); END;
