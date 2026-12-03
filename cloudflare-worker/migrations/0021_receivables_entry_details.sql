ALTER TABLE receivables_cell_records ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE receivables_cell_records ADD COLUMN deleted_at TEXT;
ALTER TABLE receivables_cell_records ADD COLUMN deleted_by TEXT;
