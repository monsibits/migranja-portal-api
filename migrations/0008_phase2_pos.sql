-- Phase 2: POS and money tracking. Additive and safe to repeat.

CREATE TABLE IF NOT EXISTS pos_counters (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS pos_devices (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, name TEXT NOT NULL, revoked_at TEXT, revoked_by TEXT, revoke_reason TEXT, last_seen_at TEXT, pending_count INTEGER NOT NULL DEFAULT 0, event_device_id TEXT
);

CREATE TABLE IF NOT EXISTS pos_device_sessions (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, session_id TEXT NOT NULL, user_id TEXT NOT NULL, UNIQUE(device_id,session_id)
);

CREATE TABLE IF NOT EXISTS pos_items (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, price_cents INTEGER NOT NULL CHECK(typeof(price_cents)='integer' AND price_cents>=0), cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(typeof(cost_cents)='integer' AND cost_cents>=0), inventory_item_id TEXT, active INTEGER NOT NULL DEFAULT 1, version_id TEXT NOT NULL, updated_at TEXT
);

CREATE TABLE IF NOT EXISTS pos_catalog_versions (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL, name TEXT NOT NULL, price_cents INTEGER NOT NULL, cost_cents INTEGER NOT NULL, inventory_item_id TEXT
);

CREATE TABLE IF NOT EXISTS pos_shifts (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, user_id TEXT NOT NULL, user_name TEXT, status TEXT NOT NULL CHECK(status IN ('open','closed')), opening_cents INTEGER NOT NULL CHECK(opening_cents>=0), opened_at TEXT NOT NULL, closed_at TEXT, closed_by TEXT, closed_by_name TEXT, counted_cents INTEGER, expected_cents INTEGER, variance_cents INTEGER, variance_note TEXT, close_exception TEXT
);

CREATE TABLE IF NOT EXISTS pos_sales (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, receipt_no TEXT NOT NULL UNIQUE, shift_id TEXT NOT NULL, device_id TEXT NOT NULL, user_id TEXT NOT NULL, cashier_name TEXT, channel TEXT NOT NULL CHECK(channel IN ('event','expo','walk-in')), event_id TEXT, subtotal_cents INTEGER NOT NULL CHECK(subtotal_cents>=0), discount_cents INTEGER NOT NULL CHECK(discount_cents>=0), total_cents INTEGER NOT NULL CHECK(total_cents=subtotal_cents-discount_cents AND total_cents>=0), discount_reason TEXT, discount_by TEXT, discount_by_name TEXT, discount_type TEXT, discount_value INTEGER, cost_cents INTEGER NOT NULL DEFAULT 0, offline INTEGER NOT NULL DEFAULT 0, client_order_at TEXT, local_ref TEXT, replaces_sale_id TEXT, voided_at TEXT, voided_by TEXT, void_reason TEXT, business_date TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pos_sale_lines (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, item_id TEXT NOT NULL, version_id TEXT NOT NULL, name TEXT NOT NULL, qty INTEGER NOT NULL CHECK(qty>0), price_cents INTEGER NOT NULL, cost_cents INTEGER NOT NULL, line_total_cents INTEGER NOT NULL, inventory_item_id TEXT
);

CREATE TABLE IF NOT EXISTS pos_payments (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, sale_id TEXT NOT NULL UNIQUE, method TEXT NOT NULL CHECK(method IN ('cash','gcash','card','bank')), amount_cents INTEGER NOT NULL CHECK(amount_cents>=0), tendered_cents INTEGER NOT NULL, change_cents INTEGER NOT NULL CHECK(change_cents>=0), reference TEXT
);

CREATE TABLE IF NOT EXISTS pos_ledger (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('payment','reversal')), shift_id TEXT, method TEXT NOT NULL, amount_cents INTEGER NOT NULL, business_date TEXT NOT NULL, UNIQUE(source_type,source_id,kind)
);

CREATE TABLE IF NOT EXISTS pos_void_requests (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
);

CREATE TABLE IF NOT EXISTS pos_reviews (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, entity_id TEXT NOT NULL, user_id TEXT, device_id TEXT, shift_id TEXT, payload_json TEXT, message TEXT, status TEXT NOT NULL DEFAULT 'open', resolved_at TEXT, resolved_by TEXT, resolution_note TEXT
);

CREATE TABLE IF NOT EXISTS phase2_idempotency (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, operation TEXT NOT NULL, request_hash TEXT NOT NULL, result_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS phase2_schedule (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, schedule_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'unpaid', paid_cents INTEGER NOT NULL DEFAULT 0, updated_at TEXT
);

CREATE TABLE IF NOT EXISTS phase2_allocations (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, payment_id TEXT NOT NULL, schedule_id TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>0), UNIQUE(payment_id,schedule_id)
);

CREATE TABLE IF NOT EXISTS phase2_payment_meta (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, schedule_id TEXT, reason TEXT
);

CREATE TABLE IF NOT EXISTS stock_counts (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, location_id TEXT, status TEXT NOT NULL CHECK(status IN ('submitted','approved','rejected')), notes TEXT, counted_by TEXT NOT NULL, approved_by TEXT, approved_at TEXT, review_note TEXT, client_order_at TEXT
);

CREATE TABLE IF NOT EXISTS stock_count_lines (is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT, 
  id TEXT PRIMARY KEY, count_id TEXT NOT NULL, inventory_item_id TEXT NOT NULL, name TEXT NOT NULL, expected_qty INTEGER NOT NULL, counted_qty INTEGER NOT NULL CHECK(counted_qty>=0), variance_qty INTEGER NOT NULL, cost_cents INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_one_open_shift ON pos_shifts(device_id) WHERE status='open';

CREATE INDEX IF NOT EXISTS idx_pos_sales_date ON pos_sales(business_date);

CREATE INDEX IF NOT EXISTS idx_pos_lines_sale ON pos_sale_lines(sale_id);

CREATE INDEX IF NOT EXISTS idx_pos_ledger_shift ON pos_ledger(shift_id);

CREATE INDEX IF NOT EXISTS idx_phase2_alloc_schedule ON phase2_allocations(schedule_id);

CREATE TABLE IF NOT EXISTS phase2_assertions (id TEXT PRIMARY KEY, code TEXT NOT NULL, is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT '', created_by TEXT, test_run TEXT);

CREATE TRIGGER IF NOT EXISTS phase2_assert_shift_closed BEFORE INSERT ON phase2_assertions WHEN NEW.code='shift_closed' BEGIN SELECT RAISE(ABORT,'phase2:shift_closed'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_device_revoked BEFORE INSERT ON phase2_assertions WHEN NEW.code='device_revoked' BEGIN SELECT RAISE(ABORT,'phase2:device_revoked'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_duplicate_void BEFORE INSERT ON phase2_assertions WHEN NEW.code='duplicate_void' BEGIN SELECT RAISE(ABORT,'phase2:duplicate_void'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_overpayment BEFORE INSERT ON phase2_assertions WHEN NEW.code='overpayment' BEGIN SELECT RAISE(ABORT,'phase2:overpayment'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_catalog_changed BEFORE INSERT ON phase2_assertions WHEN NEW.code='catalog_changed' BEGIN SELECT RAISE(ABORT,'phase2:catalog_changed'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_count_reviewed BEFORE INSERT ON phase2_assertions WHEN NEW.code='count_reviewed' BEGIN SELECT RAISE(ABORT,'phase2:count_reviewed'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_already_scheduled BEFORE INSERT ON phase2_assertions WHEN NEW.code='already_scheduled' BEGIN SELECT RAISE(ABORT,'phase2:already_scheduled'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_test_failure BEFORE INSERT ON phase2_assertions WHEN NEW.code='test_failure' BEGIN SELECT RAISE(ABORT,'phase2:test_failure'); END;

CREATE TRIGGER IF NOT EXISTS phase2_sale_stock AFTER INSERT ON pos_sale_lines
WHEN NEW.inventory_item_id IS NOT NULL
BEGIN
 INSERT INTO inventory_moves(id,item_id,kind,qty,signed_qty,event_id,notes,created_at,created_by,is_sample,location_id)
 SELECT 'p2-'||NEW.id,i.id,'issue',NEW.qty,-NEW.qty,s.event_id,'POS sale '||s.receipt_no,NEW.created_at,NEW.created_by,NEW.is_sample,i.location_id
 FROM inventory_items i JOIN pos_sales s ON s.id=NEW.sale_id WHERE i.id=NEW.inventory_item_id;
 UPDATE inventory_items SET qty_on_hand=qty_on_hand-NEW.qty,updated_at=NEW.created_at WHERE id=NEW.inventory_item_id;
 INSERT INTO pos_reviews(id,kind,entity_id,user_id,device_id,shift_id,message,is_sample,created_at,created_by,test_run)
 SELECT 'neg-'||NEW.id,'negative_stock',i.id,s.user_id,s.device_id,s.shift_id,
 i.name||' is below zero after sale '||s.receipt_no||' ('||i.qty_on_hand||')',NEW.is_sample,NEW.created_at,NEW.created_by,NEW.test_run
 FROM inventory_items i JOIN pos_sales s ON s.id=NEW.sale_id
 WHERE i.id=NEW.inventory_item_id AND i.qty_on_hand<0;
END;

CREATE TRIGGER IF NOT EXISTS phase2_allocation_check BEFORE INSERT ON phase2_allocations
BEGIN
 SELECT RAISE(ABORT,'phase2:overpayment') WHERE NOT EXISTS (
   SELECT 1 FROM payment_schedule s WHERE s.id=NEW.schedule_id
   AND COALESCE(s.amount_cents,s.amount*100) >= NEW.amount_cents +
     COALESCE((SELECT SUM(a.amount_cents) FROM phase2_allocations a JOIN payments p ON p.id=a.payment_id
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
   paid_cents=COALESCE((SELECT SUM(a.amount_cents) FROM phase2_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0),
   status=CASE
     WHEN COALESCE((SELECT SUM(a.amount_cents) FROM phase2_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0) >= (SELECT COALESCE(amount_cents,amount*100) FROM payment_schedule WHERE id=NEW.schedule_id) THEN 'paid'
     WHEN COALESCE((SELECT SUM(a.amount_cents) FROM phase2_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=NEW.schedule_id AND p.voided_at IS NULL),0) > 0 THEN 'partial'
     ELSE 'unpaid' END,
   updated_at=NEW.created_at
 WHERE id=NEW.schedule_id;
END;

CREATE TRIGGER IF NOT EXISTS phase2_payment_voided AFTER UPDATE OF voided_at ON payments
WHEN OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL
BEGIN
 UPDATE phase2_schedule SET
   paid_cents=COALESCE((SELECT SUM(a.amount_cents) FROM phase2_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=phase2_schedule.id AND p.voided_at IS NULL),0),
   status=CASE
     WHEN COALESCE((SELECT SUM(a.amount_cents) FROM phase2_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=phase2_schedule.id AND p.voided_at IS NULL),0) = 0 THEN 'unpaid'
     WHEN COALESCE((SELECT SUM(a.amount_cents) FROM phase2_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.schedule_id=phase2_schedule.id AND p.voided_at IS NULL),0) >= (SELECT COALESCE(amount_cents,amount*100) FROM payment_schedule WHERE id=phase2_schedule.id) THEN 'paid'
     ELSE 'partial' END,
   updated_at=NEW.voided_at
 WHERE id IN (SELECT schedule_id FROM phase2_allocations WHERE payment_id=NEW.id);

 INSERT OR IGNORE INTO pos_ledger(id,source_type,source_id,kind,shift_id,method,amount_cents,business_date,is_sample,created_at,created_by,test_run)
 SELECT 'void-'||l.id,l.source_type,l.source_id,'reversal',NULL,l.method,-l.amount_cents,date(NEW.voided_at,'+8 hours'),l.is_sample,NEW.voided_at,NEW.voided_by,l.test_run
 FROM pos_ledger l WHERE l.source_type='event_payment' AND l.source_id=NEW.id AND l.kind='payment';
END;

CREATE TRIGGER IF NOT EXISTS phase2_sale_voided AFTER UPDATE OF voided_at ON pos_sales
WHEN OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL
BEGIN
 INSERT INTO inventory_moves(id,item_id,kind,qty,signed_qty,event_id,notes,created_at,created_by,is_sample,location_id)
 SELECT 'p2v-'||l.id,l.inventory_item_id,'return',l.qty,l.qty,NEW.event_id,'POS void '||NEW.receipt_no,NEW.voided_at,NEW.voided_by,l.is_sample,m.location_id
 FROM pos_sale_lines l JOIN inventory_moves m ON m.id='p2-'||l.id WHERE l.sale_id=NEW.id;

 UPDATE inventory_items SET qty_on_hand=qty_on_hand+COALESCE((
   SELECT SUM(l.qty) FROM pos_sale_lines l JOIN inventory_moves m ON m.id='p2-'||l.id
   WHERE l.sale_id=NEW.id AND l.inventory_item_id=inventory_items.id),0),
   updated_at=NEW.voided_at
 WHERE id IN (SELECT inventory_item_id FROM pos_sale_lines WHERE sale_id=NEW.id AND inventory_item_id IS NOT NULL);
END;

CREATE TRIGGER IF NOT EXISTS phase2_scheduled_payment_limit BEFORE INSERT ON payments
WHEN NEW.kind != 'refund' AND EXISTS (
 SELECT 1 FROM payment_schedule s JOIN phase2_schedule x ON x.id=s.id
 WHERE (NEW.contract_id IS NOT NULL AND s.contract_id=NEW.contract_id)
    OR (NEW.event_id IS NOT NULL AND s.event_id=NEW.event_id)
)
BEGIN
 SELECT RAISE(ABORT,'phase2:overpayment') WHERE
 COALESCE(NEW.amount_cents,NEW.amount*100,0) +
 COALESCE((SELECT SUM(CASE WHEN p.kind='refund' THEN -COALESCE(p.amount_cents,p.amount*100) ELSE COALESCE(p.amount_cents,p.amount*100) END)
   FROM payments p WHERE p.voided_at IS NULL AND (
     (NEW.contract_id IS NOT NULL AND p.contract_id=NEW.contract_id) OR
     (NEW.event_id IS NOT NULL AND p.event_id=NEW.event_id))),0)
 >
 COALESCE((SELECT SUM(COALESCE(s.amount_cents,s.amount*100)) FROM payment_schedule s JOIN phase2_schedule x ON x.id=s.id
   WHERE (NEW.contract_id IS NOT NULL AND s.contract_id=NEW.contract_id)
      OR (NEW.event_id IS NOT NULL AND s.event_id=NEW.event_id)),0);
END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_session_revoked BEFORE INSERT ON phase2_assertions WHEN NEW.code='session_revoked' BEGIN SELECT RAISE(ABORT,'phase2:session_revoked'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_shift_changed BEFORE INSERT ON phase2_assertions WHEN NEW.code='shift_changed' BEGIN SELECT RAISE(ABORT,'phase2:shift_changed'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_review_closed BEFORE INSERT ON phase2_assertions WHEN NEW.code='review_closed' BEGIN SELECT RAISE(ABORT,'phase2:review_closed'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_receipt_conflict BEFORE INSERT ON phase2_assertions WHEN NEW.code='receipt_conflict' BEGIN SELECT RAISE(ABORT,'phase2:receipt_conflict'); END;

CREATE TRIGGER IF NOT EXISTS phase2_assert_allocation_exceeds_payment BEFORE INSERT ON phase2_assertions WHEN NEW.code='allocation_exceeds_payment' BEGIN SELECT RAISE(ABORT,'phase2:allocation_exceeds_payment'); END;
