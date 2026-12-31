-- Record refund reversals as new rows; preserve original payment allocations.
-- Applying this migration does not rewrite existing records.
CREATE TABLE IF NOT EXISTS payment_refund_allocations (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL,
  schedule_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  test_run TEXT,
  UNIQUE(payment_id, schedule_id)
);
CREATE INDEX IF NOT EXISTS idx_refund_alloc_schedule ON payment_refund_allocations(schedule_id);

CREATE VIEW IF NOT EXISTS v_effective_payment_allocations AS
 SELECT id, payment_id, schedule_id, amount_cents FROM phase2_allocations
 UNION ALL
 SELECT id, payment_id, schedule_id, -amount_cents FROM payment_refund_allocations;

DROP TRIGGER IF EXISTS phase2_allocation_check;
DROP TRIGGER IF EXISTS phase2_allocation_update;
DROP TRIGGER IF EXISTS phase2_payment_voided;

CREATE TRIGGER IF NOT EXISTS phase2_allocation_check BEFORE INSERT ON phase2_allocations
BEGIN
 SELECT RAISE(ABORT,'phase2:overpayment') WHERE NOT EXISTS (
   SELECT 1 FROM payment_schedule s WHERE s.id=NEW.schedule_id
   AND COALESCE(s.amount_cents,s.amount*100) >= NEW.amount_cents +
     COALESCE((SELECT SUM(a.amount_cents) FROM v_effective_payment_allocations a JOIN payments p ON p.id=a.payment_id
               WHERE a.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0)
 );
 SELECT RAISE(ABORT,'phase2:allocation_exceeds_payment') WHERE NOT EXISTS (
   SELECT 1 FROM payments p WHERE p.id=NEW.payment_id AND p.voided_at IS NULL AND p.kind!='refund'
   AND COALESCE(p.amount_cents,p.amount*100) >= NEW.amount_cents +
     COALESCE((SELECT SUM(a.amount_cents) FROM phase2_allocations a WHERE a.payment_id=NEW.payment_id),0)
 );
END;

CREATE TRIGGER IF NOT EXISTS phase2_allocation_update AFTER INSERT ON phase2_allocations
BEGIN
 UPDATE phase2_schedule SET
   paid_cents=COALESCE((SELECT SUM(a.amount_cents) FROM v_effective_payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0),
   status=CASE
     WHEN COALESCE((SELECT SUM(a.amount_cents) FROM v_effective_payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0) >= (SELECT COALESCE(amount_cents,amount*100) FROM payment_schedule WHERE id=NEW.schedule_id) THEN 'paid'
     WHEN COALESCE((SELECT SUM(a.amount_cents) FROM v_effective_payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0) > 0 THEN 'partial'
     ELSE 'unpaid' END,
   updated_at=NEW.created_at
 WHERE id=NEW.schedule_id;
END;

CREATE TRIGGER IF NOT EXISTS phase2_payment_voided AFTER UPDATE OF voided_at ON payments
WHEN OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL
BEGIN
 UPDATE phase2_schedule SET
   paid_cents=COALESCE((SELECT SUM(a.amount_cents) FROM v_effective_payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=phase2_schedule.id AND p.voided_at IS NULL),0),
   status=CASE
     WHEN COALESCE((SELECT SUM(a.amount_cents) FROM v_effective_payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=phase2_schedule.id AND p.voided_at IS NULL),0) = 0 THEN 'unpaid'
     WHEN COALESCE((SELECT SUM(a.amount_cents) FROM v_effective_payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=phase2_schedule.id AND p.voided_at IS NULL),0) >= (SELECT COALESCE(amount_cents,amount*100) FROM payment_schedule WHERE id=phase2_schedule.id) THEN 'paid'
     ELSE 'partial' END,
   updated_at=NEW.voided_at
 WHERE id IN (SELECT schedule_id FROM v_effective_payment_allocations WHERE payment_id=NEW.id);

 INSERT OR IGNORE INTO pos_ledger(id,source_type,source_id,kind,shift_id,method,amount_cents,business_date,is_sample,created_at,created_by,test_run)
 SELECT 'void-'||l.id,l.source_type,l.source_id,'reversal',NULL,l.method,-l.amount_cents,date(NEW.voided_at,'+8 hours'),l.is_sample,NEW.voided_at,NEW.voided_by,l.test_run
 FROM pos_ledger l WHERE l.source_type='event_payment' AND l.source_id=NEW.id AND l.kind='payment';
END;


CREATE TRIGGER IF NOT EXISTS payment_refund_allocation_check BEFORE INSERT ON payment_refund_allocations
BEGIN
 SELECT RAISE(ABORT,'payment:stale') WHERE NEW.amount_cents > COALESCE((SELECT SUM(v.amount_cents) FROM v_effective_payment_allocations v JOIN payments p ON p.id=v.payment_id WHERE v.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0);
 SELECT RAISE(ABORT,'payment:refund_allocation') WHERE NOT EXISTS (
   SELECT 1 FROM payments p WHERE p.id=NEW.payment_id AND p.voided_at IS NULL AND p.kind='refund'
   AND COALESCE(p.amount_cents,p.amount*100) >= NEW.amount_cents +
       COALESCE((SELECT SUM(r.amount_cents) FROM payment_refund_allocations r WHERE r.payment_id=NEW.payment_id),0)
 );
END;

CREATE TRIGGER IF NOT EXISTS payment_refund_allocation_update AFTER INSERT ON payment_refund_allocations
BEGIN
 UPDATE phase2_schedule SET
   paid_cents=COALESCE((SELECT SUM(v.amount_cents) FROM v_effective_payment_allocations v JOIN payments p ON p.id=v.payment_id WHERE v.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0),
   status=CASE WHEN COALESCE((SELECT SUM(v.amount_cents) FROM v_effective_payment_allocations v JOIN payments p ON p.id=v.payment_id WHERE v.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0)=0 THEN 'unpaid' WHEN COALESCE((SELECT SUM(v.amount_cents) FROM v_effective_payment_allocations v JOIN payments p ON p.id=v.payment_id WHERE v.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0)>=(SELECT COALESCE(amount_cents,amount*100) FROM payment_schedule WHERE id=NEW.schedule_id) THEN 'paid' ELSE 'partial' END,
   updated_at=NEW.created_at
 WHERE id=NEW.schedule_id;
END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_refund_exceeds BEFORE INSERT ON phase2_assertions
WHEN NEW.code='refund_exceeds' BEGIN SELECT RAISE(ABORT,'payment:refund_exceeds'); END;
CREATE TRIGGER IF NOT EXISTS phase2_assert_payment_stale BEFORE INSERT ON phase2_assertions
WHEN NEW.code='payment_stale' BEGIN SELECT RAISE(ABORT,'payment:stale'); END;
