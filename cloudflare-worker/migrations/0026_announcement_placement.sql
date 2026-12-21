ALTER TABLE public_announcement ADD COLUMN placement TEXT NOT NULL DEFAULT 'bottom' CHECK (placement IN ('bottom','top','floating'));
ALTER TABLE public_announcement_audit ADD COLUMN placement TEXT NOT NULL DEFAULT 'bottom' CHECK (placement IN ('bottom','top','floating'));
