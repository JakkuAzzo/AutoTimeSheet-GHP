-- Email acceptance is independent of workbook dispatch. Never backfill legacy
-- saves, whose browser may already have submitted the notice.
CREATE TABLE IF NOT EXISTS timesheet_change_notices (
  notice_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL,
  owner_revision INTEGER NOT NULL CHECK (owner_revision>0),
  record_revision INTEGER NOT NULL CHECK (record_revision>0),
  editor_oid TEXT NOT NULL,
  manual_fingerprint TEXT,
  state TEXT NOT NULL CHECK (state IN ('ready','sending','accepted','rejected','uncertain')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts>=0),
  updated_at TEXT NOT NULL,
  last_actor_oid TEXT,
  UNIQUE(record_id,record_revision)
);
CREATE TABLE IF NOT EXISTS timesheet_change_notice_events (
  notice_id TEXT NOT NULL REFERENCES timesheet_change_notices(notice_id),
  attempt INTEGER NOT NULL,
  state TEXT NOT NULL,
  actor_oid TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY(notice_id,attempt,state)
);
CREATE TRIGGER IF NOT EXISTS timesheet_change_notice_transition BEFORE UPDATE ON timesheet_change_notices
WHEN NEW.record_id<>OLD.record_id OR NEW.notice_id<>OLD.notice_id OR
  NEW.owner_revision<>OLD.owner_revision OR NEW.record_revision<>OLD.record_revision OR
  NEW.editor_oid<>OLD.editor_oid OR NEW.manual_fingerprint IS NOT OLD.manual_fingerprint OR NEW.last_actor_oid IS NULL OR NOT (
    (OLD.state IN ('ready','rejected') AND NEW.state='sending' AND NEW.attempts=OLD.attempts+1)
    OR (OLD.state='sending' AND NEW.state IN ('rejected','accepted','uncertain')
        AND NEW.attempts=OLD.attempts AND NEW.last_actor_oid=OLD.last_actor_oid)
  )
BEGIN
  SELECT RAISE(ABORT,'invalid timesheet notice transition');
END;
CREATE TRIGGER IF NOT EXISTS timesheet_change_notice_event AFTER UPDATE ON timesheet_change_notices
BEGIN
  INSERT INTO timesheet_change_notice_events(notice_id,attempt,state,actor_oid,recorded_at)
    VALUES(NEW.notice_id,NEW.attempts,NEW.state,NEW.last_actor_oid,NEW.updated_at);
END;
