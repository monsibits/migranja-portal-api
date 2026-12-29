-- Phase 2: POS and money tracking. Additive and safe to repeat.

CREATE TABLE IF NOT EXISTS pos_counters (
  id TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, revoked_at TEXT, revoked_by TEXT, revoke_reason TEXT, last_seen_at TEXT, pending_count INTEGER NOT NULL DEFAULT 0
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_device_sessions (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, session_id TEXT NOT NULL, user_id TEXT NOT NULL, UNIQUE(device_id,session_id)
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_items (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, price_cents INTEGER NOT NULL CHECK(typeof(price_cents)='integer' AND price_cents>=0), cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(typeof(cost_cents)='integer' AND cost_cents>=0), inventory_item_id TEXT, active INTEGER NOT NULL DEFAULT 1, version_id TEXT NOT NULL, updated_at TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_catalog_versions (
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL, name TEXT NOT NULL, price_cents INTEGER NOT NULL, cost_cents INTEGER NOT NULL, inventory_item_id TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_shifts (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, user_id TEXT NOT NULL, user_name TEXT, status TEXT NOT NULL CHECK(status IN ('open','closed')), opening_cents INTEGER NOT NULL CHECK(opening_cents>=0), opened_at TEXT NOT NULL, closed_at TEXT, closed_by TEXT, closed_by_name TEXT, counted_cents INTEGER, expected_cents INTEGER, variance_cents INTEGER, variance_note TEXT, close_exception TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_sales (
  id TEXT PRIMARY KEY, receipt_no TEXT NOT NULL UNIQUE, shift_id TEXT NOT NULL, device_id TEXT NOT NULL, user_id TEXT NOT NULL, cashier_name TEXT, channel TEXT NOT NULL CHECK(channel IN ('event','expo','walk-in')), event_id TEXT, subtotal_cents INTEGER NOT NULL CHECK(subtotal_cents>=0), discount_cents INTEGER NOT NULL CHECK(discount_cents>=0), total_cents INTEGER NOT NULL CHECK(total_cents=subtotal_cents-discount_cents AND total_cents>=0), discount_reason TEXT, discount_by TEXT, discount_by_name TEXT, discount_type TEXT, discount_value INTEGER, cost_cents INTEGER NOT NULL DEFAULT 0, offline INTEGER NOT NULL DEFAULT 0, client_order_at TEXT, local_ref TEXT, replaces_sale_id TEXT, voided_at TEXT, voided_by TEXT, void_reason TEXT, business_date TEXT NOT NULL
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_sale_lines (
  id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, item_id TEXT NOT NULL, version_id TEXT NOT NULL, name TEXT NOT NULL, qty INTEGER NOT NULL CHECK(qty>0), price_cents INTEGER NOT NULL, cost_cents INTEGER NOT NULL, line_total_cents INTEGER NOT NULL, inventory_item_id TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_payments (
  id TEXT PRIMARY KEY, sale_id TEXT NOT NULL UNIQUE, method TEXT NOT NULL CHECK(method IN ('cash','gcash','card','bank')), amount_cents INTEGER NOT NULL CHECK(amount_cents>=0), tendered_cents INTEGER NOT NULL, change_cents INTEGER NOT NULL CHECK(change_cents>=0), reference TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_ledger (
  id TEXT PRIMARY KEY, source_type TEXT NOT NULL, source_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('payment','reversal')), shift_id TEXT, method TEXT NOT NULL, amount_cents INTEGER NOT NULL, business_date TEXT NOT NULL, UNIQUE(source_type,source_id,kind)
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_void_requests (
  id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS pos_reviews (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, entity_id TEXT NOT NULL, user_id TEXT, device_id TEXT, shift_id TEXT, payload_json TEXT, message TEXT, status TEXT NOT NULL DEFAULT 'open', resolved_at TEXT, resolved_by TEXT, resolution_note TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS phase2_idempotency (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, operation TEXT NOT NULL, request_hash TEXT NOT NULL, result_id TEXT NOT NULL
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS phase2_schedule (
  id TEXT PRIMARY KEY, schedule_type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'unpaid', paid_cents INTEGER NOT NULL DEFAULT 0, updated_at TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS phase2_allocations (
  id TEXT PRIMARY KEY, payment_id TEXT NOT NULL, schedule_id TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>0), UNIQUE(payment_id,schedule_id)
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS phase2_payment_meta (
  id TEXT PRIMARY KEY, schedule_id TEXT, reason TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS stock_counts (
  id TEXT PRIMARY KEY, location_id TEXT, status TEXT NOT NULL CHECK(status IN ('submitted','approved','rejected')), notes TEXT, counted_by TEXT NOT NULL, approved_by TEXT, approved_at TEXT, review_note TEXT, client_order_at TEXT
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
);

CREATE TABLE IF NOT EXISTS stock_count_lines (
  id TEXT PRIMARY KEY, count_id TEXT NOT NULL, inventory_item_id TEXT NOT NULL, name TEXT NOT NULL, expected_qty INTEGER NOT NULL, counted_qty INTEGER NOT NULL CHECK(counted_qty>=0), variance_qty INTEGER NOT NULL, cost_cents INTEGER NOT NULL DEFAULT 0
  , is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT, test_run TEXT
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
