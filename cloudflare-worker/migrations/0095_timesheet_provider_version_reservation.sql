-- A pinned provider version can be consumed by only one publication attempt.
-- This does not exclude competing attempts pinned to different versions.
CREATE UNIQUE INDEX IF NOT EXISTS timesheet_provider_write_version_once
 ON timesheet_provider_write_reservations(destination_item_id,destination_etag);
