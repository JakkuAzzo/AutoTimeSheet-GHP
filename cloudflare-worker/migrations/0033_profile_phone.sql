-- Optional staff contact number, scoped to the authenticated profile owner.
ALTER TABLE profile_settings ADD COLUMN phone TEXT NOT NULL DEFAULT '';
