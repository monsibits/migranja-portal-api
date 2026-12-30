-- Phase 3: lock signed contracts and the prices of their linked quotes. Preview only.

CREATE TABLE IF NOT EXISTS contract_cancellations (
  contract_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  cancelled_by TEXT,
  created_at TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  test_run TEXT
);

CREATE TRIGGER IF NOT EXISTS trg_signed_contract_status
BEFORE UPDATE OF status ON contracts
WHEN NEW.status IS NOT OLD.status
 AND (OLD.status = 'signed' OR EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = OLD.id))
BEGIN
  SELECT RAISE(ABORT, 'contract:status_locked')
  WHERE NEW.status IS NOT 'cancelled' OR OLD.status = 'cancelled';

  SELECT RAISE(ABORT, 'contract:cancel_reason_required')
  WHERE NOT EXISTS (
    SELECT 1 FROM contract_cancellations c
    WHERE c.contract_id = OLD.id AND length(trim(c.reason)) > 0
  );
END;

CREATE TRIGGER IF NOT EXISTS trg_signed_contract_cancel_audit
AFTER UPDATE OF status ON contracts
WHEN NEW.status = 'cancelled' AND OLD.status IS NOT 'cancelled'
 AND (OLD.status = 'signed' OR EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = OLD.id))
BEGIN
  INSERT INTO audit_log (id, at, user_id, role, action, entity, entity_id, detail, ip, is_sample)
  SELECT lower(hex(randomblob(16))), c.created_at, c.cancelled_by,
         (SELECT role FROM users WHERE id = c.cancelled_by),
         'contract.cancel', 'contracts', NEW.id,
         json_object('from', OLD.status, 'to', 'cancelled', 'reason', c.reason),
         NULL, COALESCE(NEW.is_sample, 0)
  FROM contract_cancellations c WHERE c.contract_id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_signed_contract_delete_cancellation
AFTER DELETE ON contracts
BEGIN
  DELETE FROM contract_cancellations WHERE contract_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_signed_quote_prices
BEFORE UPDATE ON quotes
WHEN EXISTS (
  SELECT 1 FROM contracts c
  WHERE c.quote_id = OLD.id
    AND (c.status = 'signed' OR EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = c.id))
)
AND (
  NEW.items IS NOT OLD.items OR NEW.subtotal IS NOT OLD.subtotal OR
  NEW.discount IS NOT OLD.discount OR NEW.total IS NOT OLD.total OR
  NEW.subtotal_cents IS NOT OLD.subtotal_cents OR
  NEW.discount_cents IS NOT OLD.discount_cents OR
  NEW.total_cents IS NOT OLD.total_cents
)
BEGIN
  SELECT RAISE(ABORT, 'quote:signed_contract');
END;

CREATE TRIGGER IF NOT EXISTS trg_signed_quote_lines_insert
BEFORE INSERT ON quote_lines
WHEN EXISTS (
  SELECT 1 FROM contracts c
  WHERE c.quote_id = NEW.quote_id
    AND (c.status = 'signed' OR EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = c.id))
)
BEGIN
  SELECT RAISE(ABORT, 'quote:signed_contract');
END;

CREATE TRIGGER IF NOT EXISTS trg_signed_quote_lines_update
BEFORE UPDATE ON quote_lines
WHEN EXISTS (
  SELECT 1 FROM contracts c
  WHERE c.quote_id IN (OLD.quote_id, NEW.quote_id)
    AND (c.status = 'signed' OR EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = c.id))
)
BEGIN
  SELECT RAISE(ABORT, 'quote:signed_contract');
END;

CREATE TRIGGER IF NOT EXISTS trg_signed_quote_lines_delete
BEFORE DELETE ON quote_lines
WHEN EXISTS (
  SELECT 1 FROM contracts c
  WHERE c.quote_id = OLD.quote_id
    AND (c.status = 'signed' OR EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = c.id))
)
BEGIN
  SELECT RAISE(ABORT, 'quote:signed_contract');
END;
