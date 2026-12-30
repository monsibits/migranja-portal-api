-- Phase 3: client links, signatures and payment proofs. Additive and safe to repeat.

CREATE TABLE IF NOT EXISTS client_links (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  quote_id TEXT,
  contract_id TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT,
  CHECK ((quote_id IS NOT NULL AND contract_id IS NULL) OR (quote_id IS NULL AND contract_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_client_links_quote ON client_links(quote_id);
CREATE INDEX IF NOT EXISTS idx_client_links_contract ON client_links(contract_id);

CREATE TABLE IF NOT EXISTS signatures (
  id TEXT PRIMARY KEY,
  link_id TEXT,
  contract_id TEXT NOT NULL,
  signer_name TEXT NOT NULL,
  signed_at TEXT NOT NULL,
  image_key TEXT,
  document_hash TEXT,
  consent_text TEXT,
  ip TEXT,
  user_agent TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT
);

CREATE TABLE IF NOT EXISTS payment_proofs (
  id TEXT PRIMARY KEY,
  link_id TEXT,
  contract_id TEXT,
  quote_id TEXT,
  attachment_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by TEXT,
  reviewed_at TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT
);
