-- Phase 3: one immutable contract_versions row per version. Preview only.

CREATE TABLE contract_versions_history (
  id TEXT PRIMARY KEY,
  contract_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  content_json TEXT,
  snapshot_json TEXT,
  document_hash TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT,
  UNIQUE (contract_id, version)
);

CREATE VIEW IF NOT EXISTS contract_current_content AS
SELECT c.id AS contract_id, c.quote_id, c.is_sample, c.created_by,
json_object(
 'number', c.number, 'quote_id', c.quote_id, 'client_name', c.client_name,
 'event_date', c.event_date, 'venue', c.venue,
 'total', c.total, 'total_cents', c.total_cents,
 'deposit_due', c.deposit_due, 'deposit_due_cents', c.deposit_due_cents,
 'terms', c.terms,
 'lines', json((SELECT json_group_array(json_object('label', q.label, 'qty', q.qty, 'unit_price', q.unit_price, 'amount', q.amount, 'amount_cents', q.amount_cents))
   FROM (SELECT label, qty, unit_price, amount, amount_cents FROM quote_lines WHERE quote_id = c.quote_id ORDER BY sort_order ASC, rowid ASC) q))
) AS content_json
FROM contracts c;

INSERT INTO contract_versions_history (id, contract_id, version, content_json, is_sample, created_at, created_by, test_run)
SELECT lower(hex(randomblob(16))), v.contract_id, v.version, k.content_json, v.is_sample, v.created_at, v.created_by, v.test_run
FROM contract_versions v LEFT JOIN contract_current_content k ON k.contract_id = v.contract_id;

DROP TABLE contract_versions;
ALTER TABLE contract_versions_history RENAME TO contract_versions;

ALTER TABLE signature_documents ADD COLUMN contract_version_id TEXT;

-- Older contracts get their first version when first shown for signing or when first edited.
CREATE TRIGGER IF NOT EXISTS trg_contract_version_insert AFTER INSERT ON contracts
BEGIN
  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), k.contract_id, 1, k.content_json, COALESCE(k.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), k.created_by
  FROM contract_current_content k WHERE k.contract_id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_contract_version_update BEFORE UPDATE ON contracts
WHEN OLD.number IS NOT NEW.number OR OLD.quote_id IS NOT NEW.quote_id OR OLD.client_name IS NOT NEW.client_name OR OLD.event_date IS NOT NEW.event_date OR OLD.venue IS NOT NEW.venue OR OLD.total IS NOT NEW.total OR OLD.total_cents IS NOT NEW.total_cents OR OLD.deposit_due IS NOT NEW.deposit_due OR OLD.deposit_due_cents IS NOT NEW.deposit_due_cents OR OLD.terms IS NOT NEW.terms
BEGIN
  SELECT RAISE(ABORT, 'contract:electronically_signed')
  WHERE EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = OLD.id);

  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), OLD.id, 1, json_object(
 'number', OLD.number, 'quote_id', OLD.quote_id, 'client_name', OLD.client_name,
 'event_date', OLD.event_date, 'venue', OLD.venue,
 'total', OLD.total, 'total_cents', OLD.total_cents,
 'deposit_due', OLD.deposit_due, 'deposit_due_cents', OLD.deposit_due_cents,
 'terms', OLD.terms,
 'lines', json((SELECT json_group_array(json_object('label', q.label, 'qty', q.qty, 'unit_price', q.unit_price, 'amount', q.amount, 'amount_cents', q.amount_cents))
   FROM (SELECT label, qty, unit_price, amount, amount_cents FROM quote_lines WHERE quote_id = OLD.quote_id ORDER BY sort_order ASC, rowid ASC) q))
), COALESCE(OLD.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), OLD.created_by
  WHERE NOT EXISTS (SELECT 1 FROM contract_versions v WHERE v.contract_id = OLD.id);

  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), NEW.id, MAX(v.version) + 1, json_object(
 'number', NEW.number, 'quote_id', NEW.quote_id, 'client_name', NEW.client_name,
 'event_date', NEW.event_date, 'venue', NEW.venue,
 'total', NEW.total, 'total_cents', NEW.total_cents,
 'deposit_due', NEW.deposit_due, 'deposit_due_cents', NEW.deposit_due_cents,
 'terms', NEW.terms,
 'lines', json((SELECT json_group_array(json_object('label', q.label, 'qty', q.qty, 'unit_price', q.unit_price, 'amount', q.amount, 'amount_cents', q.amount_cents))
   FROM (SELECT label, qty, unit_price, amount, amount_cents FROM quote_lines WHERE quote_id = NEW.quote_id ORDER BY sort_order ASC, rowid ASC) q))
), COALESCE(NEW.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), NEW.created_by
  FROM contract_versions v WHERE v.contract_id = NEW.id
  HAVING COUNT(*) > 0;
END;

CREATE TRIGGER IF NOT EXISTS trg_quote_lines_version_before_insert BEFORE INSERT ON quote_lines
WHEN EXISTS (SELECT 1 FROM contracts c WHERE c.quote_id = NEW.quote_id)
BEGIN
  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), k.contract_id, 1, k.content_json, COALESCE(k.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), k.created_by
  FROM contract_current_content k
  WHERE k.quote_id = NEW.quote_id
    AND NOT EXISTS (SELECT 1 FROM contract_versions v WHERE v.contract_id = k.contract_id)
    AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = k.contract_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_quote_lines_version_before_update BEFORE UPDATE ON quote_lines
WHEN EXISTS (SELECT 1 FROM contracts c WHERE c.quote_id = OLD.quote_id)
BEGIN
  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), k.contract_id, 1, k.content_json, COALESCE(k.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), k.created_by
  FROM contract_current_content k
  WHERE k.quote_id = OLD.quote_id
    AND NOT EXISTS (SELECT 1 FROM contract_versions v WHERE v.contract_id = k.contract_id)
    AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = k.contract_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_quote_lines_version_before_delete BEFORE DELETE ON quote_lines
WHEN EXISTS (SELECT 1 FROM contracts c WHERE c.quote_id = OLD.quote_id)
BEGIN
  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), k.contract_id, 1, k.content_json, COALESCE(k.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), k.created_by
  FROM contract_current_content k
  WHERE k.quote_id = OLD.quote_id
    AND NOT EXISTS (SELECT 1 FROM contract_versions v WHERE v.contract_id = k.contract_id)
    AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = k.contract_id);
END;


CREATE TRIGGER IF NOT EXISTS trg_quote_lines_version_insert AFTER INSERT ON quote_lines
BEGIN
  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), c.contract_id, c.latest + 1, c.content_json, COALESCE(c.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), c.created_by
  FROM (
    SELECT v.contract_id, v.version AS latest, v.content_json AS old_content, k.content_json,
           k.is_sample, k.created_by
    FROM contract_versions v
    JOIN contract_current_content k ON k.contract_id = v.contract_id
    WHERE k.quote_id = NEW.quote_id
      AND v.version = (SELECT MAX(v2.version) FROM contract_versions v2 WHERE v2.contract_id = v.contract_id)
      AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = v.contract_id)
  ) c
  WHERE c.old_content IS NOT c.content_json;
END;

CREATE TRIGGER IF NOT EXISTS trg_quote_lines_version_update AFTER UPDATE ON quote_lines
BEGIN
  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), c.contract_id, c.latest + 1, c.content_json, COALESCE(c.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), c.created_by
  FROM (
    SELECT v.contract_id, v.version AS latest, v.content_json AS old_content, k.content_json,
           k.is_sample, k.created_by
    FROM contract_versions v
    JOIN contract_current_content k ON k.contract_id = v.contract_id
    WHERE k.quote_id = NEW.quote_id
      AND v.version = (SELECT MAX(v2.version) FROM contract_versions v2 WHERE v2.contract_id = v.contract_id)
      AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = v.contract_id)
  ) c
  WHERE c.old_content IS NOT c.content_json;
END;

CREATE TRIGGER IF NOT EXISTS trg_quote_lines_version_delete AFTER DELETE ON quote_lines
BEGIN
  INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
  SELECT lower(hex(randomblob(16))), c.contract_id, c.latest + 1, c.content_json, COALESCE(c.is_sample, 0), strftime('%Y-%m-%dT%H:%M:%fZ','now'), c.created_by
  FROM (
    SELECT v.contract_id, v.version AS latest, v.content_json AS old_content, k.content_json,
           k.is_sample, k.created_by
    FROM contract_versions v
    JOIN contract_current_content k ON k.contract_id = v.contract_id
    WHERE k.quote_id = OLD.quote_id
      AND v.version = (SELECT MAX(v2.version) FROM contract_versions v2 WHERE v2.contract_id = v.contract_id)
      AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = v.contract_id)
  ) c
  WHERE c.old_content IS NOT c.content_json;
END;

CREATE TRIGGER IF NOT EXISTS trg_contract_versions_delete AFTER DELETE ON contracts
BEGIN
  DELETE FROM contract_versions WHERE contract_id = OLD.id;
END;

-- Sign only the latest version, and only while its content still matches the contract.
CREATE TRIGGER IF NOT EXISTS trg_signature_document_version BEFORE INSERT ON signature_documents
BEGIN
  SELECT RAISE(ABORT, 'contract:version_changed')
  WHERE NEW.contract_version_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM contract_versions v
    JOIN contract_current_content k ON k.contract_id = v.contract_id
    WHERE v.id = NEW.contract_version_id AND v.contract_id = NEW.contract_id
      AND v.document_hash = NEW.document_hash
      AND v.snapshot_json = NEW.snapshot_json
      AND v.content_json = k.content_json
      AND v.version = (SELECT MAX(v2.version) FROM contract_versions v2 WHERE v2.contract_id = NEW.contract_id)
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_signature_documents_immutable BEFORE UPDATE ON signature_documents
BEGIN
  SELECT RAISE(ABORT, 'contract:signed_copy_immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_contract_versions_immutable BEFORE UPDATE ON contract_versions
WHEN OLD.snapshot_json IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'contract:version_immutable');
END;
