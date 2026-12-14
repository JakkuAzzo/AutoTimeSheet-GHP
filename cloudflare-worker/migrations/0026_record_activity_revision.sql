ALTER TABLE records ADD COLUMN activity_revision INTEGER NOT NULL DEFAULT 1;
-- All existing record mutation routes advance the revision, including queue updates.
CREATE TRIGGER records_activity_revision AFTER UPDATE ON records
WHEN NEW.activity_revision = OLD.activity_revision
BEGIN UPDATE records SET activity_revision = OLD.activity_revision + 1 WHERE record_id = NEW.record_id; END;
-- A failed compare-and-set must abort its D1 batch before activity is inserted.
CREATE TABLE IF NOT EXISTS activity_batch_assertion (value INTEGER NOT NULL CONSTRAINT activity_mutation_changed CHECK (value = 1));
