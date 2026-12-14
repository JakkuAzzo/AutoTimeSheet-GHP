CREATE TABLE activity_test_marker(marker TEXT PRIMARY KEY);
CREATE TABLE activity_test_provider_calls(operation_id TEXT PRIMARY KEY, calls INTEGER NOT NULL);
CREATE TRIGGER activity_test_abort BEFORE INSERT ON portal_activity
WHEN NEW.event_type = 'timesheet_submitted' AND NEW.target_id LIKE 'activity-fixture-rollback-%'
BEGIN SELECT RAISE(ABORT, 'synthetic rollback'); END;
