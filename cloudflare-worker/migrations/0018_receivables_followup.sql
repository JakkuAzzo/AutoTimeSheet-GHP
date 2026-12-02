-- Shared Accounts follow-up notes, keyed by immutable Xero organisation and invoice IDs.
CREATE TABLE IF NOT EXISTS receivables_followups (
  tenant_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '', correspondence TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
  next_action_date TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', promised_payment_date TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
  PRIMARY KEY (tenant_id, invoice_id)
);
