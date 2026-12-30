-- Phase 3 slice 2: signed copies, proof details and lead follow-up dates. Additive and safe to repeat.

CREATE TABLE IF NOT EXISTS signature_documents (
  signature_id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  document_hash TEXT NOT NULL,
  signature_png TEXT NOT NULL,
  signed_at_manila TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_signatures_contract ON signatures(contract_id);

CREATE TABLE IF NOT EXISTS contract_versions (
  contract_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT
);

CREATE TABLE IF NOT EXISTS payment_proof_files (
  proof_id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  filename TEXT,
  note TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT
);

CREATE TABLE IF NOT EXISTS lead_followups (
  lead_id TEXT PRIMARY KEY,
  follow_up_on TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT
);
