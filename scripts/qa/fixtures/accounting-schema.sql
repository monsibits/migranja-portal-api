CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE announcements (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT,
  updated_by TEXT
);

CREATE TABLE areas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  venue_id TEXT
);

CREATE TABLE attachment_blobs (
  attachment_id TEXT PRIMARY KEY,
  data_base64 TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  event_id TEXT,
  storage_backend TEXT NOT NULL DEFAULT 'd1_preview',
  r2_key TEXT,
  drive_file_id TEXT,
  filename TEXT,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  taken_at TEXT,
  uploaded_by TEXT,
  device_id TEXT,
  client_uuid TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE attendance (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL,
  date TEXT NOT NULL,
  time_in TEXT,
  time_out TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  shift_id TEXT,
  late_minutes INTEGER,
  ot_minutes INTEGER,
  corrected_at TEXT,
  corrected_by TEXT,
  FOREIGN KEY (staff_id) REFERENCES users(id)
);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  user_id TEXT,
  role TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  detail TEXT,
  ip TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  ua TEXT
);

CREATE TABLE cash_advances (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  reason TEXT,
  status TEXT NOT NULL,
  payroll_line_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
, amount_cents INTEGER);

CREATE TABLE checklist_items (
  id TEXT PRIMARY KEY,
  checklist_id TEXT NOT NULL,
  label TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0
, requires_photo INTEGER NOT NULL DEFAULT 0, done_by TEXT, done_at TEXT, client_uuid TEXT, device_id TEXT, updated_at TEXT, client_changed_at TEXT);

CREATE TABLE checklists (
  id TEXT PRIMARY KEY,
  event_id TEXT,
  area_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  assigned_to TEXT,
  due TEXT,
  status TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
, phase TEXT, device_id TEXT, started_at TEXT, completed_at TEXT, signed_off_by TEXT, signed_off_at TEXT, round_no INTEGER NOT NULL DEFAULT 1, client_uuid TEXT);

CREATE TABLE clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact TEXT,
  email TEXT,
  company TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE contracts (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  quote_id TEXT,
  event_id TEXT,
  client_name TEXT NOT NULL,
  event_date TEXT,
  venue TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  deposit_due INTEGER NOT NULL DEFAULT 0,
  terms TEXT,
  status TEXT NOT NULL,
  signed_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  client_id TEXT,
  updated_at TEXT
, total_cents INTEGER, deposit_due_cents INTEGER);

CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  last_sync_at TEXT,
  app_version TEXT,
  pending_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE event_arrivals (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'supplier',
  name TEXT NOT NULL,
  expected_at TEXT,
  arrived_at TEXT,
  arrived_by TEXT,
  notes TEXT,
  client_uuid TEXT,
  device_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
, client_changed_at TEXT);

CREATE TABLE event_details (
  event_id TEXT PRIMARY KEY,
  headcount INTEGER,
  menu TEXT,
  setup TEXT,
  timeline TEXT,
  notes TEXT,
  updated_at TEXT,
  coordinator_id TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT,
  created_by TEXT
);

CREATE TABLE event_item_allocations (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 0,
  returned_qty INTEGER NOT NULL DEFAULT 0,
  damaged_qty INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  client TEXT,
  title TEXT,
  type TEXT,
  package TEXT,
  pax INTEGER,
  venue TEXT,
  status TEXT NOT NULL,
  fee INTEGER,
  deposit INTEGER,
  from_request TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  client_id TEXT,
  package_id TEXT,
  quote_id TEXT,
  coordinator_id TEXT,
  contract_total INTEGER,
  updated_at TEXT
);

CREATE TABLE expenses (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  category TEXT NOT NULL,
  payee TEXT,
  amount INTEGER NOT NULL,
  method TEXT,
  event_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  account_id TEXT,
  vat INTEGER NOT NULL DEFAULT 0,
  receipt_no TEXT,
  approved_by TEXT,
  voided_at TEXT,
  supplier_id TEXT
, amount_cents INTEGER, vat_cents INTEGER);

CREATE TABLE export_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);

CREATE TABLE hk_template_items (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0
, requires_photo INTEGER NOT NULL DEFAULT 0);

CREATE TABLE hk_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  area_id TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
, event_type TEXT);

CREATE TABLE incidents (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other',
  severity TEXT NOT NULL DEFAULT 'medium',
  detail TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  reported_by TEXT,
  resolved_at TEXT,
  resolved_by TEXT,
  resolution_notes TEXT,
  client_uuid TEXT,
  device_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
, client_changed_at TEXT);

CREATE TABLE inventory_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'pc',
  qty_on_hand INTEGER NOT NULL DEFAULT 0,
  reorder_level INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  sku TEXT,
  consumable INTEGER NOT NULL DEFAULT 0,
  unit_cost INTEGER,
  location_id TEXT,
  updated_at TEXT
);

CREATE TABLE inventory_moves (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  qty INTEGER NOT NULL,
  event_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  location_id TEXT,
  signed_qty INTEGER
);

CREATE TABLE issues (
  id TEXT PRIMARY KEY,
  area_id TEXT,
  event_id TEXT,
  title TEXT NOT NULL,
  detail TEXT,
  status TEXT NOT NULL,
  priority TEXT,
  reported_by TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  assigned_to TEXT,
  updated_at TEXT
);

CREATE TABLE leads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact TEXT,
  source TEXT,
  status TEXT NOT NULL,
  notes TEXT,
  request_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  client_id TEXT,
  assigned_to TEXT,
  event_date TEXT,
  venue TEXT,
  pax INTEGER,
  type TEXT
);

CREATE TABLE leave_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  days REAL,
  reason TEXT,
  status TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE packages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  venue TEXT,
  description TEXT,
  base_fee INTEGER NOT NULL DEFAULT 0,
  inclusions TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  included_pax INTEGER,
  extra_pax_price INTEGER,
  hours INTEGER,
  updated_at TEXT,
  created_by TEXT
, base_fee_cents INTEGER, extra_pax_price_cents INTEGER);

CREATE TABLE payment_schedule (
  id TEXT PRIMARY KEY,
  event_id TEXT,
  contract_id TEXT,
  kind TEXT NOT NULL,
  due_date TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
, amount_cents INTEGER);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  receipt_no TEXT NOT NULL,
  event_id TEXT,
  quote_id TEXT,
  contract_id TEXT,
  client_name TEXT,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  method TEXT,
  received_at TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  voided_at TEXT,
  voided_by TEXT,
  or_number TEXT
, amount_cents INTEGER);

CREATE TABLE payroll_entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  days_worked REAL,
  hours_worked REAL,
  gross INTEGER NOT NULL DEFAULT 0,
  deductions INTEGER NOT NULL DEFAULT 0,
  net INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE payroll_lines (
  id TEXT PRIMARY KEY,
  period_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  days_worked REAL,
  hours_worked REAL,
  gross INTEGER NOT NULL DEFAULT 0,
  sss INTEGER NOT NULL DEFAULT 0,
  philhealth INTEGER NOT NULL DEFAULT 0,
  pagibig INTEGER NOT NULL DEFAULT 0,
  wtax INTEGER NOT NULL DEFAULT 0,
  advances INTEGER NOT NULL DEFAULT 0,
  other_deductions INTEGER NOT NULL DEFAULT 0,
  net INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
, gross_cents INTEGER, sss_cents INTEGER, philhealth_cents INTEGER, pagibig_cents INTEGER, wtax_cents INTEGER, advances_cents INTEGER, other_deductions_cents INTEGER, net_cents INTEGER, advance_ids TEXT, contributions_estimated INTEGER NOT NULL DEFAULT 1);

CREATE TABLE payroll_periods (
  id TEXT PRIMARY KEY,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE petty_cash (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  reason TEXT,
  expense_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  method TEXT
, amount_cents INTEGER);

CREATE TABLE po_lines (
  id TEXT PRIMARY KEY,
  po_id TEXT NOT NULL,
  item_id TEXT,
  label TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  unit_cost INTEGER NOT NULL DEFAULT 0,
  amount INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0
, unit_cost_cents INTEGER, amount_cents INTEGER);

CREATE TABLE purchase_orders (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  supplier_id TEXT,
  status TEXT NOT NULL,
  ordered_at TEXT,
  expected_at TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
, total_cents INTEGER);

CREATE TABLE quote_lines (
  id TEXT PRIMARY KEY,
  quote_id TEXT NOT NULL,
  label TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL DEFAULT 0,
  amount INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0
, unit_price_cents INTEGER, amount_cents INTEGER);

CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  lead_id TEXT,
  request_id TEXT,
  event_id TEXT,
  client_name TEXT NOT NULL,
  contact TEXT,
  event_date TEXT,
  venue TEXT,
  package_id TEXT,
  items TEXT NOT NULL,
  subtotal INTEGER NOT NULL DEFAULT 0,
  discount INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  valid_until TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  client_id TEXT,
  updated_at TEXT
, subtotal_cents INTEGER, discount_cents INTEGER, total_cents INTEGER);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start TEXT NOT NULL
);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  type TEXT,
  pax INTEGER,
  venue TEXT,
  notes TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  decline_reason TEXT,
  package TEXT
);

CREATE TABLE run_sheet_steps (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  time TEXT,
  title TEXT NOT NULL,
  owner TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  done_at TEXT,
  done_by TEXT,
  notes TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  client_uuid TEXT,
  device_id TEXT,
  updated_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
, client_changed_at TEXT);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  token_hash TEXT,
  last_seen_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE setup_tokens (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE shifts (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  role TEXT,
  event_id TEXT,
  created_at TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (staff_id) REFERENCES users(id)
);

CREATE TABLE staff_profiles (
  user_id TEXT PRIMARY KEY,
  daily_rate INTEGER,
  hourly_rate INTEGER,
  employment TEXT,
  start_date TEXT,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  rate_type TEXT,
  rate INTEGER,
  created_at TEXT
, daily_rate_cents INTEGER, hourly_rate_cents INTEGER, rate_cents INTEGER);

CREATE TABLE stock_locations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE suppliers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact TEXT,
  category TEXT,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE sync_ops (
  id TEXT PRIMARY KEY,
  client_uuid TEXT NOT NULL UNIQUE,
  device_id TEXT,
  user_id TEXT,
  entity TEXT NOT NULL,
  entity_id TEXT,
  result_json TEXT,
  received_at TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  event_id TEXT,
  staff_id TEXT NOT NULL,
  title TEXT NOT NULL,
  due TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (staff_id) REFERENCES users(id)
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'staff')),
  title TEXT,
  password_hash TEXT,
  password_salt TEXT,
  password_set_at TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1
, password_algo TEXT);

CREATE TABLE venues (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT,
  capacity INTEGER,
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TRIGGER trg_expenses_amount_ai AFTER INSERT ON expenses
WHEN NEW.amount_cents IS NULL AND NEW.amount IS NOT NULL
BEGIN
  UPDATE expenses SET amount_cents = CAST(ROUND(NEW.amount * 100) AS INTEGER), vat_cents = CAST(ROUND(IFNULL(NEW.vat, 0) * 100) AS INTEGER) WHERE id = NEW.id;
END;

CREATE TRIGGER trg_expenses_amount_au AFTER UPDATE OF amount, vat ON expenses
BEGIN
  UPDATE expenses SET amount_cents = CAST(ROUND(NEW.amount * 100) AS INTEGER), vat_cents = CAST(ROUND(IFNULL(NEW.vat, 0) * 100) AS INTEGER) WHERE id = NEW.id;
END;

CREATE TRIGGER trg_payments_amount_ai AFTER INSERT ON payments
WHEN NEW.amount_cents IS NULL AND NEW.amount IS NOT NULL
BEGIN
  UPDATE payments SET amount_cents = CAST(ROUND(NEW.amount * 100) AS INTEGER) WHERE id = NEW.id;
END;

CREATE TRIGGER trg_payments_amount_au AFTER UPDATE OF amount ON payments
WHEN NEW.amount IS NOT NULL
BEGIN
  UPDATE payments SET amount_cents = CAST(ROUND(NEW.amount * 100) AS INTEGER) WHERE id = NEW.id;
END;

CREATE TRIGGER trg_payments_cents_au AFTER UPDATE OF amount_cents ON payments
WHEN NEW.amount_cents IS NOT NULL
BEGIN
  UPDATE payments SET amount = CAST(ROUND(NEW.amount_cents / 100.0) AS INTEGER) WHERE id = NEW.id AND IFNULL(amount, -1) != CAST(ROUND(NEW.amount_cents / 100.0) AS INTEGER);
END;

CREATE TRIGGER trg_quotes_totals_ai AFTER INSERT ON quotes
WHEN NEW.total_cents IS NULL AND NEW.total IS NOT NULL
BEGIN
  UPDATE quotes SET
    subtotal_cents = CAST(ROUND(NEW.subtotal * 100) AS INTEGER),
    discount_cents = CAST(ROUND(NEW.discount * 100) AS INTEGER),
    total_cents = CAST(ROUND(NEW.total * 100) AS INTEGER)
  WHERE id = NEW.id;
END;

CREATE TRIGGER trg_quotes_totals_au AFTER UPDATE OF subtotal, discount, total ON quotes
BEGIN
  UPDATE quotes SET
    subtotal_cents = CAST(ROUND(NEW.subtotal * 100) AS INTEGER),
    discount_cents = CAST(ROUND(NEW.discount * 100) AS INTEGER),
    total_cents = CAST(ROUND(NEW.total * 100) AS INTEGER)
  WHERE id = NEW.id;
END;
CREATE VIEW v_event_balance AS
  SELECT
    e.id AS event_id,
    e.date,
    e.client,
    e.title,
    e.status,
    e.is_sample,
    IFNULL(e.contract_total, e.fee) AS contract_total,
    IFNULL((
      SELECT SUM(IFNULL(p.amount_cents, CAST(ROUND(p.amount * 100) AS INTEGER))) / 100.0 FROM payments p
      WHERE p.event_id = e.id AND p.voided_at IS NULL AND p.kind != 'refund'
    ), 0) - IFNULL((
      SELECT SUM(IFNULL(p.amount_cents, CAST(ROUND(p.amount * 100) AS INTEGER))) / 100.0 FROM payments p
      WHERE p.event_id = e.id AND p.voided_at IS NULL AND p.kind = 'refund'
    ), 0) AS collected,
    IFNULL(e.contract_total, e.fee) - (
      IFNULL((
        SELECT SUM(IFNULL(p.amount_cents, CAST(ROUND(p.amount * 100) AS INTEGER))) / 100.0 FROM payments p
        WHERE p.event_id = e.id AND p.voided_at IS NULL AND p.kind != 'refund'
      ), 0) - IFNULL((
        SELECT SUM(IFNULL(p.amount_cents, CAST(ROUND(p.amount * 100) AS INTEGER))) / 100.0 FROM payments p
        WHERE p.event_id = e.id AND p.voided_at IS NULL AND p.kind = 'refund'
      ), 0)
    ) AS balance
  FROM events e
  WHERE e.status != 'Cancelled';
