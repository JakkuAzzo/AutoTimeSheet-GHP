-- Preferences are private to the verified profile owner. Empty uses existing defaults.
ALTER TABLE profile_settings ADD COLUMN notification_preferences TEXT NOT NULL DEFAULT '{}';
