-- Pin the final workbook version at route resolution, before staging begins.
-- Existing route rows have no trustworthy baseline and are therefore not
-- eligible for a fenced publisher; the resolver fails closed on NULL.
ALTER TABLE timesheet_delivery_routes ADD COLUMN destination_etag TEXT;
