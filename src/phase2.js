/**
 * Phase 2: point of sale, cash shifts, event payment schedules and stock counts.
 * Enabled only on the preview environment.
 */
import {
  allow, clientIp, fileResponse, getDemoMode, isoNow, json, originAllowed,
  randomId, readJson, sha256Hex, toCsv, toXlsx
} from "./index.js";

class P2Error extends Error {
  constructor(message, status = 400, code = "invalid") {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function p2Fail(message, status = 400, code = "invalid") { throw new P2Error(message, status, code); }

const P2_METHODS = ["cash", "gcash", "card", "bank"];
const P2_ERRORS = {
  session_revoked: [401, "Your session has ended. Please sign in again."],
  device_revoked: [403, "This iPad was revoked by the Owner. Queued sales remain on the iPad."],
  shift_closed: [409, "This shift is closed or belongs to another cashier. Open a shift on this iPad first."],
  shift_changed: [409, "The cash shift changed. Review the current totals and try again."],
  duplicate_void: [409, "This record is already voided."],
  overpayment: [409, "The payment exceeds the remaining balance."],
  allocation_exceeds_payment: [409, "The allocation exceeds the remaining amount of this payment."],
  catalog_changed: [409, "The catalog changed. Refresh and try again."],
  count_reviewed: [409, "This stock count has already been reviewed."],
  already_scheduled: [409, "A payment schedule already exists for this event or contract."],
  test_failure: [500, "The transaction failed and no changes were saved."],
  review_closed: [409, "This item has already been reviewed."],
  receipt_conflict: [409, "Another receipt was just issued. Please try again."]
};

function p2Day(value = isoNow()) {
  return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 10);
}
function p2Local(value) {
  if (!value) return null;
  return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 19) + "+08:00";
}
function p2AddDays(day, n) {
  return new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
}
function p2ValidDay(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) p2Fail("Enter a valid date (YYYY-MM-DD).");
  const d = new Date(v + "T00:00:00Z");
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== v) p2Fail("Enter a valid date (YYYY-MM-DD).");
  return v;
}
function p2Text(v, label, { required = false, max = 300 } = {}) {
  if (v === undefined || v === null || v === "") {
    if (required) p2Fail(`Enter ${label}.`);
    return "";
  }
  if (typeof v !== "string") p2Fail(`Enter ${label} as text.`);
  const s = v.trim();
  if (required && !s) p2Fail(`Enter ${label}.`);
  if (s.length > max) p2Fail(`${label[0].toUpperCase() + label.slice(1)} is too long.`);
  return s;
}
function p2Id(v, label = "record") {
  if (typeof v !== "string" || !/^[A-Za-z0-9_.:-]{1,120}$/.test(v)) p2Fail(`Enter a valid ${label} ID.`);
  return v;
}
function p2Int(v, label, min = 0, max = 1000000000) {
  if (!Number.isSafeInteger(v) || v < min || v > max) p2Fail(`Enter a valid whole number for ${label}.`);
  return v;
}
function p2Decimal(v, label) {
  if (typeof v !== "string" || !/^\d{1,10}(\.\d{1,2})?$/.test(v.trim())) {
    p2Fail(`Enter ${label} as a non-negative amount with at most two decimal places.`);
  }
  const [whole, frac = ""] = v.trim().split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}
function p2Money(obj, base, opts = {}) {
  const label = opts.label || base.replace(/_/g, " ");
  const ck = base + "_cents";
  const hasC = obj[ck] !== undefined;
  const hasD = obj[base] !== undefined;
  if (hasC && hasD) p2Fail(`Send ${label} only once.`);
  let n;
  if (hasC) n = obj[ck];
  else if (hasD) n = p2Decimal(obj[base], label);
  else if (opts.required === false) return opts.fallback ?? 0;
  else p2Fail(`Enter ${label}.`);
  return p2Int(n, label, opts.min ?? 0, opts.max ?? 1000000000);
}
function p2Reference(v) {
  const s = p2Text(v, "transaction reference", { max: 60 });
  if (s.replace(/[\s-]/g, "").match(/\d{12,}/)) p2Fail("Enter only a short transaction reference, not a card or account number.");
  return s;
}
function p2Canonical(v) {
  if (Array.isArray(v)) return "[" + v.map(p2Canonical).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ":" + p2Canonical(v[k])).join(",") + "}";
  return JSON.stringify(v ?? null);
}
function p2Owner(c) {
  if (c.user.role !== "owner") p2Fail("You do not have access to this.", 403, "forbidden");
}
function p2Manager(c) {
  if (!["owner", "admin"].includes(c.user.role)) p2Fail("You do not have access to this.", 403, "forbidden");
}
function p2Clamp(v, now) {
  const t = v ? Date.parse(v) : NaN;
  const n = Date.parse(now);
  return new Date(Number.isFinite(t) ? Math.min(t, n) : n).toISOString();
}
function p2Sum(rows, fn) { return rows.reduce((a, r) => a + Number(fn(r) || 0), 0); }

function p2Context(request, env, user, url, body = {}) {
  const st = (sql, ...args) => env.DB.prepare(sql).bind(...args.map(a => a === undefined ? null : a));
  const c = {
    request, env, user, url, body, now: isoNow(), st,
    test: null, device: null, demo: true,
    sample: env.PREVIEW_MODE === "1" || user.is_sample ? 1 : 0,
    one: (sql, ...args) => st(sql, ...args).first(),
    all: async (sql, ...args) => (await st(sql, ...args).all()).results || []
  };
  c.day = p2Day(c.now);
  const run = body.test_run ?? url.searchParams.get("test_run");
  if (run !== null && run !== undefined && run !== "") {
    if (env.PREVIEW_MODE !== "1" || typeof run !== "string" || !/^p2qa-\d{13}-[a-f0-9]{4}$/.test(run)) p2Fail("Invalid test marker.");
    c.test = run;
  }
  c.filter = (alias = "") => c.demo ? "1=1" : `IFNULL(${alias ? alias + "." : ""}is_sample,0)=0`;
  c.meta = () => ({ is_sample: c.sample, created_at: c.now, created_by: c.user.id, test_run: c.test });
  c.ins = (table, obj) => {
    const row = { ...c.meta(), ...obj };
    const keys = Object.keys(row);
    return st(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, ...keys.map(k => row[k]));
  };
  c.bulk = (table, rows) => {
    if (!rows.length) return null;
    const full = rows.map(r => ({ ...c.meta(), ...r }));
    const keys = Object.keys(full[0]);
    for (const r of full) for (const k of Object.keys(r)) if (!keys.includes(k)) keys.push(k);
    return st(`INSERT INTO ${table} (${keys.join(",")}) SELECT ${keys.map(k => `json_extract(value,'$.${k}')`).join(",")} FROM json_each(?)`, JSON.stringify(full.map(r => Object.fromEntries(keys.map(k => [k, r[k] ?? null])))));
  };
  c.check = (code, badSql, ...args) => st(
    `INSERT INTO phase2_assertions(id,code,is_sample,created_at,created_by,test_run) SELECT ?,?, ?,?,?,? WHERE ${badSql}`,
    randomId(), code, c.sample, c.now, c.user.id, c.test, ...args
  );
  c.audit = (action, entity, id, before, after) => st(
    "INSERT INTO audit_log(id,at,user_id,role,action,entity,entity_id,detail,ip,is_sample) VALUES(?,?,?,?,?,?,?,?,?,?)",
    randomId(), c.now, c.user.id, c.user.role, "phase2." + action, entity, id,
    JSON.stringify({ device_id: c.device?.id || c.body.device_id || null, before: before ?? null, after: after ?? null, ...(c.test ? { test_run: c.test } : {}) }),
    clientIp(request), c.sample
  );
  return c;
}

async function p2Device(c, { required = false } = {}) {
  const raw = c.body.device_id || c.url.searchParams.get("device_id");
  if (!raw) {
    if (required) p2Fail("A device ID is required.");
    return null;
  }
  const id = p2Id(raw, "device");
  let d = await c.one("SELECT * FROM pos_devices WHERE id=?", id);
  if (d?.revoked_at) p2Fail(P2_ERRORS.device_revoked[1], 403, "device_revoked");
  const bound = await c.one("SELECT id,user_id FROM devices WHERE id=?", id);
  if (bound && bound.user_id !== c.user.id && c.user.role !== "owner") {
    p2Fail("This iPad is registered to another staff account. Ask the Owner to reset it.", 403, "device_bound");
  }
  if (!d) {
    if (!c.test && /^p2qa-\d{13}-[a-f0-9]{4}/.test(id)) p2Fail("The test device requires its test marker.");
    const name = p2Text(c.body.device_name, "device name", { max: 120 }) || "Mi Granja iPad";
    const row = { ...c.meta(), id, name, last_seen_at: c.now };
    const keys = Object.keys(row);
    await c.env.DB.batch([
      c.st(`INSERT OR IGNORE INTO pos_devices (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`, ...keys.map(k => row[k])),
    ]);
    d = await c.one("SELECT * FROM pos_devices WHERE id=?", id);
    if (d.created_at === c.now) {
      await c.audit("device_register", "pos_devices", id, null, { name }).run();
    }
  }
  if (d.test_run && c.test && d.test_run !== c.test) p2Fail("This device belongs to another test run.", 409);
  if (c.request.method !== "GET" && d.test_run && !c.test && c.user.role !== "owner") c.test = d.test_run;
  c.device = d;
  const linked = await c.one("SELECT id FROM pos_device_sessions WHERE device_id=? AND session_id=?", id, c.user.session_id);
  if (!linked) {
    await c.env.DB.batch([
      c.st(`INSERT OR IGNORE INTO pos_device_sessions(id,device_id,session_id,user_id,is_sample,created_at,created_by,test_run)
            SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM pos_devices WHERE id=? AND revoked_at IS NULL)
            AND EXISTS(SELECT 1 FROM sessions WHERE id=?)`,
        randomId(), id, c.user.session_id, c.user.id, c.sample, c.now, c.user.id, d.test_run || null, id, c.user.session_id),
      c.st(`DELETE FROM sessions WHERE id=? AND EXISTS(SELECT 1 FROM pos_devices WHERE id=? AND revoked_at IS NOT NULL)`, c.user.session_id, id)
    ]);
  }
  const current = await c.one("SELECT d.revoked_at, EXISTS(SELECT 1 FROM sessions WHERE id=?) AS active FROM pos_devices d WHERE d.id=?", c.user.session_id, id);
  if (current?.revoked_at) p2Fail(P2_ERRORS.device_revoked[1], 403, "device_revoked");
  if (!current?.active) p2Fail(P2_ERRORS.session_revoked[1], 401, "session_revoked");
  return d;
}

async function p2PrepareKey(c, operation) {
  const uuid = c.body.uuid;
  if (typeof uuid !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) {
    p2Fail("A unique request UUID is required.");
  }
  if (c.body.user_id !== undefined && c.body.user_id !== c.user.id) {
    p2Fail("This action belongs to another user.", 403, "wrong_user");
  }
  c.uuid = uuid;
  c.operation = operation;
  c.hash = await sha256Hex(p2Canonical({ operation, body: c.body }));
  return p2Prior(c);
}
async function p2Prior(c) {
  const p = await c.one("SELECT * FROM phase2_idempotency WHERE id=?", c.uuid);
  if (!p) return null;
  if (p.user_id !== c.user.id || p.operation !== c.operation || p.request_hash !== c.hash) {
    p2Fail("This request UUID was already used for a different request.", 409, "idempotency_conflict");
  }
  return p.result_id;
}

async function p2Write(c, operation, result, build, created = 201) {
  const prior = await p2PrepareKey(c, operation);
  if (prior) return p2Result(c, await result(c, prior), true, 200);
  try {
    const { id, statements } = await build(c);
    const batch = [c.ins("phase2_idempotency", {
      id: c.uuid, user_id: c.user.id, operation, request_hash: c.hash, result_id: id
    })];
    batch.push(c.check("session_revoked", "NOT EXISTS(SELECT 1 FROM sessions WHERE id=? AND user_id=?)", c.user.session_id, c.user.id));
    if (c.device) batch.push(c.check("device_revoked", "EXISTS(SELECT 1 FROM pos_devices WHERE id=? AND revoked_at IS NOT NULL)", c.device.id));
    batch.push(...statements.filter(Boolean));
    if (c.test && c.body.simulate_failure === true) batch.push(c.check("test_failure", "1=1"));
    await c.env.DB.batch(batch);
    return p2Result(c, await result(c, id), false, created);
  } catch (err) {
    if (err instanceof P2Error) throw err;
    const again = await p2Prior(c);
    if (again) return p2Result(c, await result(c, again), true, 200);
    const msg = String(err?.message || err);
    const m = msg.match(/phase2:([a-z_]+)/);
    if (m && P2_ERRORS[m[1]]) p2Fail(P2_ERRORS[m[1]][1], P2_ERRORS[m[1]][0], m[1]);
    if (/UNIQUE constraint failed: pos_shifts.device_id/.test(msg)) {
      p2Fail("This iPad already has an open shift. Close it before opening another shift or changing cashier.", 409, "shift_open");
    }
    throw err;
  }
}
function p2Result(c, data, deduped, status) {
  if (data instanceof Response) return data;
  return json({ ...data, deduped, server_time: c.now, timezone: "Asia/Manila" }, status, c.request);
}
function p2Ok(c, data, status = 200) {
  return json({ ...data, server_time: c.now, timezone: "Asia/Manila" }, status, c.request);
}

function p2Item(row, user) {
  const out = {
    id: row.id, name: row.name, category: row.category, price_cents: row.price_cents,
    inventory_item_id: row.inventory_item_id, active: row.active, version_id: row.version_id,
    is_sample: row.is_sample
  };
  if (user.role === "owner") out.cost_cents = row.cost_cents;
  return out;
}

async function p2ShiftView(c, id) {
  const s = await c.one("SELECT * FROM pos_shifts WHERE id=?", id);
  if (!s) p2Fail("Shift not found.", 404, "not_found");
  const entries = await c.all("SELECT method,kind,amount_cents FROM pos_ledger WHERE shift_id=?", id);
  const methods = Object.fromEntries(P2_METHODS.map(m => [m, { received_cents: 0, reversed_cents: 0, net_cents: 0 }]));
  for (const e of entries) {
    const m = methods[e.method];
    if (!m) continue;
    if (e.kind === "payment") m.received_cents += e.amount_cents;
    else m.reversed_cents += -e.amount_cents;
    m.net_cents += e.amount_cents;
  }
  const out = {
    id: s.id, device_id: s.device_id, user_id: s.user_id, user_name: s.user_name,
    status: s.status, opening_cents: s.opening_cents,
    opened_at: s.opened_at, opened_at_manila: p2Local(s.opened_at),
    closed_at: s.closed_at, closed_at_manila: p2Local(s.closed_at),
    closed_by: s.closed_by, closed_by_name: s.closed_by_name,
    methods, expected_cents: s.status === "closed" ? s.expected_cents : s.opening_cents + methods.cash.net_cents,
    counted_cents: s.counted_cents, variance_cents: s.variance_cents,
    variance_note: s.variance_note, close_exception: s.close_exception, is_sample: s.is_sample
  };
  return out;
}
async function p2AccessShift(c, id) {
  const s = await c.one("SELECT * FROM pos_shifts WHERE id=?", id);
  if (!s || (!c.demo && s.is_sample)) p2Fail("Shift not found.", 404, "not_found");
  if (c.user.role !== "owner" && s.user_id !== c.user.id) p2Fail("You do not have access to this shift.", 403, "forbidden");
  return s;
}

async function p2SalesOut(c, sales) {
  if (!sales.length) return [];
  const ids = JSON.stringify(sales.map(s => s.id));
  const lines = await c.all("SELECT * FROM pos_sale_lines WHERE sale_id IN (SELECT value FROM json_each(?)) ORDER BY rowid", ids);
  const pays = await c.all("SELECT * FROM pos_payments WHERE sale_id IN (SELECT value FROM json_each(?))", ids);
  const owner = c.user.role === "owner";
  return sales.map(s => {
    const p = pays.find(x => x.sale_id === s.id);
    const out = {
      id: s.id, receipt_no: s.receipt_no, label: "Sales slip — not an official receipt",
      shift_id: s.shift_id, device_id: s.device_id, user_id: s.user_id, cashier_name: s.cashier_name,
      channel: s.channel, event_id: s.event_id, subtotal_cents: s.subtotal_cents,
      discount_cents: s.discount_cents, total_cents: s.total_cents,
      discount_reason: s.discount_reason, discount_by_name: s.discount_by_name,
      offline: Boolean(s.offline), local_ref: s.local_ref, replaces_sale_id: s.replaces_sale_id,
      created_at: s.created_at, created_at_manila: p2Local(s.created_at), business_date: p2Day(s.created_at),
      client_order_at: s.client_order_at,
      voided_at: s.voided_at, voided_at_manila: p2Local(s.voided_at), voided_by: s.voided_by,
      voided_by_name: s.voided_by_name || null, void_reason: s.void_reason, is_sample: s.is_sample,
      lines: lines.filter(l => l.sale_id === s.id).map(l => ({
        id: l.id, item_id: l.item_id, name: l.name, qty: l.qty, price_cents: l.price_cents,
        line_total_cents: l.line_total_cents, version_id: l.version_id,
        ...(owner ? { cost_cents: l.cost_cents } : {})
      })),
      payment: p ? {
        id: p.id, method: p.method, amount_cents: p.amount_cents,
        tendered_cents: p.tendered_cents, change_cents: p.change_cents, reference: p.reference
      } : null
    };
    if (owner) {
      out.cost_cents = s.cost_cents;
      out.review_flags = [];
    }
    return out;
  });
}
async function p2LoadSale(c, id) {
  const s = await c.one("SELECT s.*,u.name AS voided_by_name FROM pos_sales s LEFT JOIN users u ON u.id=s.voided_by WHERE s.id=?", id);
  if (!s || (!c.demo && s.is_sample)) p2Fail("Sale not found.", 404, "not_found");
  if (c.user.role !== "owner" && s.user_id !== c.user.id) p2Fail("Sale not found.", 404, "not_found");
  return s;
}
async function p2SaleResult(c, id) {
  const review = await c.one("SELECT * FROM pos_reviews WHERE id=? AND kind='old_offline_sale'", "old-" + id);
  if (review) {
    const saved = await c.one("SELECT id FROM pos_sales WHERE id=?", id);
    if (!saved) return { status: "review", review_id: review.id, message: "This offline sale is older than 30 days and was kept for Owner review." };
  }
  const s = await p2LoadSale(c, id);
  const [sale] = await p2SalesOut(c, [s]);
  if (c.user.role === "owner") {
    sale.review_flags = await c.all(
      `SELECT id,kind,message,status FROM pos_reviews WHERE entity_id=? OR id IN
       (SELECT 'neg-'||id FROM pos_sale_lines WHERE sale_id=?)`, id, id);
  }
  return { status: "recorded", sale };
}

async function p2CatalogSave(c, id = null) {
  p2Owner(c);
  return p2Write(c, id ? "catalog.update:" + id : "catalog.create", async (ctx, key) => {
    const row = await ctx.one("SELECT * FROM pos_items WHERE id=?", key);
    return { item: p2Item(row, ctx.user) };
  }, async () => {
    const b = c.body;
    const old = id ? await c.one("SELECT * FROM pos_items WHERE id=?", id) : null;
    if (id && !old) p2Fail("Item not found.", 404);
    const merged = { ...(old || {}), ...b };
    if (b.price !== undefined && b.price_cents === undefined) delete merged.price_cents;
    if (b.cost !== undefined && b.cost_cents === undefined) delete merged.cost_cents;
    const name = p2Text(merged.name, "item name", { required: true, max: 160 });
    const category = merged.category || "add-on";
    if (!["add-on", "food", "expo"].includes(category)) p2Fail("Choose add-on, food or expo.");
    const price = p2Money(merged, "price", { max: 100000000 });
    const cost = p2Money(merged, "cost", { required: false, max: 100000000 });
    const inv = merged.inventory_item_id || null;
    if (inv && !await c.one("SELECT id FROM inventory_items WHERE id=?", p2Id(inv, "inventory item"))) p2Fail("Inventory item not found.");
    const active = merged.active === undefined ? 1 : merged.active;
    if (![0, 1, true, false].includes(active)) p2Fail("Enter a valid active status.");
    const key = id || randomId();
    const version = randomId();
    const test = old ? old.test_run : c.test;
    const statements = [
      c.ins("pos_catalog_versions", { id: version, item_id: key, name, price_cents: price, cost_cents: cost, inventory_item_id: inv, test_run: test })
    ];
    if (old) {
      statements.unshift(c.check("catalog_changed", "NOT EXISTS(SELECT 1 FROM pos_items WHERE id=? AND version_id=?)", id, old.version_id));
      statements.push(c.st("UPDATE pos_items SET name=?,category=?,price_cents=?,cost_cents=?,inventory_item_id=?,active=?,version_id=?,updated_at=? WHERE id=?",
        name, category, price, cost, inv, active ? 1 : 0, version, c.now, id));
    } else {
      statements.push(c.ins("pos_items", { id: key, name, category, price_cents: price, cost_cents: cost, inventory_item_id: inv, active: active ? 1 : 0, version_id: version, updated_at: c.now }));
    }
    statements.push(c.audit(old ? "catalog_update" : "catalog_create", "pos_items", key,
      old ? { name: old.name, price_cents: old.price_cents, cost_cents: old.cost_cents, active: old.active, inventory_item_id: old.inventory_item_id } : null,
      { name, price_cents: price, cost_cents: cost, active: active ? 1 : 0, inventory_item_id: inv }));
    return { id: key, statements };
  }, id ? 200 : 201);
}

async function p2Bootstrap(c, register = false) {
  if (register) await p2Device(c, { required: true });
  else await p2Device(c);
  if (c.device && register) {
    const eventDevice = c.body.event_device_id ? p2Id(c.body.event_device_id, "device") : null;
    const pending = c.body.pending_count === undefined ? c.device.pending_count : p2Int(c.body.pending_count, "pending count", 0, 100000);
    await c.st("UPDATE pos_devices SET last_seen_at=?,pending_count=?,event_device_id=COALESCE(?,event_device_id) WHERE id=?",
      c.now, pending, eventDevice, c.device.id).run();
  }
  const items = await c.all(`SELECT * FROM pos_items WHERE ${c.filter()} ${c.user.role === "owner" ? "" : "AND active=1"} ORDER BY category,name`);
  const events = await c.all(`SELECT id,date,title,client,venue,is_sample FROM events WHERE ${c.filter()} AND status!='Cancelled' AND date>=? ORDER BY date LIMIT 300`, p2AddDays(c.day, -30));
  let shift = null, blocked = null;
  if (c.device) {
    const open = await c.one("SELECT id,user_id,user_name FROM pos_shifts WHERE device_id=? AND status='open'", c.device.id);
    if (open) {
      if (open.user_id === c.user.id || c.user.role === "owner") shift = await p2ShiftView(c, open.id);
      else blocked = { id: open.id, user_name: open.user_name };
    }
  }
  const shifts = await c.all(`SELECT id FROM pos_shifts WHERE ${c.filter()} ${c.user.role === "owner" ? "" : "AND user_id=?"} ORDER BY opened_at DESC LIMIT 20`,
    ...(c.user.role === "owner" ? [] : [c.user.id]));
  const history = [];
  for (const s of shifts.slice(0, 10)) history.push(await p2ShiftView(c, s.id));
  return p2Ok(c, {
    user_id: c.user.id, role: c.user.role,
    items: items.map(i => p2Item(i, c.user)),
    events: events.map(e => ({ id: e.id, date: e.date, title: e.title || e.client || "Event", venue: e.venue })),
    methods: P2_METHODS, shift, blocked_shift: blocked, shifts: history,
    device: c.device ? { id: c.device.id, name: c.device.name } : null,
    today: c.day
  });
}

async function p2BuildSale(c, opts = {}) {
  const b = opts.body || c.body;
  const seller = opts.seller || c.user;
  const id = opts.id || randomId();
  const shiftId = p2Id(opts.shift_id || b.shift_id, "shift");
  const deviceId = opts.device_id || p2Id(b.device_id, "device");
  const shift = await c.one("SELECT * FROM pos_shifts WHERE id=?", shiftId);
  if (!shift) p2Fail("Open a cash shift before selling.", 409, "shift_closed");
  if (shift.device_id !== deviceId) p2Fail("This shift belongs to another iPad.", 403, "wrong_device");
  if (!opts.approved && shift.user_id !== seller.id) p2Fail("This shift belongs to another cashier. Close it and open a new shift.", 403, "wrong_cashier");
  if (shift.status !== "open") p2Fail("This shift is closed. Send the sale to the Owner for review or open another shift.", 409, "shift_closed");

  if (b.user_id !== undefined && b.user_id !== seller.id) p2Fail("This sale belongs to another user.", 403, "wrong_user");
  const channel = b.channel;
  if (!["event", "expo", "walk-in"].includes(channel)) p2Fail("Choose an event, expo or walk-in sale.");
  let eventId = null;
  if (channel === "event") {
    if (Array.isArray(b.event_id)) p2Fail("Link the sale to exactly one event.");
    eventId = p2Id(b.event_id, "event");
    const ev = await c.one(`SELECT id FROM events WHERE id=? AND status!='Cancelled' AND ${c.filter()}`, eventId);
    if (!ev) p2Fail("Event not found.", 404);
  } else if (b.event_id) p2Fail("Expo and walk-in sales cannot also be linked to an event.");
  if (b.event_ids !== undefined) p2Fail("Link the sale to exactly one event.");

  if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > 50) p2Fail("Add between 1 and 50 items to the sale.");
  const offline = b.offline === true;
  const itemIds = b.lines.map(l => p2Id(l && l.item_id, "item"));
  const items = await c.all("SELECT * FROM pos_items WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(itemIds));
  const versionIds = b.lines.filter(l => l.version_id).map(l => p2Id(l.version_id, "catalog version"));
  const versions = versionIds.length ? await c.all("SELECT * FROM pos_catalog_versions WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(versionIds)) : [];
  const statements = [];
  const lines = [];
  let changed = false;
  const test = opts.test ?? c.test ?? shift.test_run ?? null;

  for (const l of b.lines) {
    const item = items.find(i => i.id === l.item_id);
    if (!item || (!c.demo && item.is_sample)) p2Fail("Item not found.", 404);
    const qty = p2Int(l.qty, "quantity", 1, 10000);
    let v = { id: item.version_id, name: item.name, price_cents: item.price_cents, cost_cents: item.cost_cents, inventory_item_id: item.inventory_item_id };
    if (l.version_id) {
      const saved = versions.find(x => x.id === l.version_id && x.item_id === item.id);
      if (!saved) p2Fail("Catalog version not found.", 409, "catalog_changed");
      if (offline || opts.approved) {
        v = saved;
        if (saved.id !== item.version_id || !item.active) changed = true;
      } else if (saved.id !== item.version_id) {
        p2Fail("The catalog changed. Refresh and try again.", 409, "catalog_changed");
      }
    }
    if (!item.active && !offline && !opts.approved) p2Fail("This item is no longer available.", 409, "catalog_changed");
    if (l.price_cents !== undefined && l.price_cents !== v.price_cents) p2Fail("The submitted price does not match the saved catalog price.", 409, "price_mismatch");
    if (l.price !== undefined && p2Decimal(l.price, "price") !== v.price_cents) p2Fail("The submitted price does not match the saved catalog price.", 409, "price_mismatch");
    if (!offline && !opts.approved) {
      statements.push(c.check("catalog_changed", "NOT EXISTS(SELECT 1 FROM pos_items WHERE id=? AND version_id=? AND active=1)", item.id, item.version_id));
    }
    lines.push({
      id: randomId(), sale_id: id, item_id: item.id, version_id: v.id, name: v.name, qty,
      price_cents: v.price_cents, cost_cents: v.cost_cents, line_total_cents: v.price_cents * qty,
      inventory_item_id: v.inventory_item_id || null, created_by: seller.id, test_run: test
    });
  }
  const subtotal = p2Sum(lines, l => l.line_total_cents);
  p2Int(subtotal, "subtotal", 0, 1000000000);
  let discount = 0, discountReason = null, discountType = null, discountValue = null;
  if (b.discount !== undefined && b.discount !== null) {
    if (!["owner", "admin"].includes(seller.role)) p2Fail("Only the Owner or an Admin can apply a discount.", 403, "forbidden");
    const d = b.discount;
    if (typeof d !== "object" || Array.isArray(d)) p2Fail("Enter a valid discount.");
    discountReason = p2Text(d.reason, "discount reason", { required: true, max: 300 });
    if (d.type === "fixed") {
      discount = p2Money(d, "amount", { label: "discount" });
      discountType = "fixed";
      discountValue = discount;
    } else if (d.type === "percent") {
      const bp = d.basis_points !== undefined ? p2Int(d.basis_points, "discount percentage", 0, 10000) : p2Decimal(d.percent, "discount percentage");
      p2Int(bp, "discount percentage", 0, 10000);
      discount = Number((BigInt(subtotal) * BigInt(bp) + 5000n) / 10000n);
      discountType = "percent";
      discountValue = bp;
    } else p2Fail("Choose a fixed or percentage discount.");
    if (discount > subtotal) p2Fail("The discount cannot exceed the sale subtotal.");
  }
  const total = subtotal - discount;
  if (b.total_cents !== undefined && b.total_cents !== total) p2Fail("The submitted total does not match the calculated total.", 409, "price_mismatch");

  const pay = b.payment;
  if (!pay || typeof pay !== "object" || !P2_METHODS.includes(pay.method)) p2Fail("Choose cash, GCash, card or bank.");
  for (const k of ["card_number", "account_number", "cvv", "card"]) {
    if (pay[k] !== undefined) p2Fail("Record only a short transaction reference, not card or account details.");
  }
  const reference = p2Reference(pay.reference);
  let tendered = total;
  if (pay.method === "cash") {
    tendered = p2Money(pay, "tendered", { label: "cash received" });
    if (tendered < total) p2Fail("Cash received is less than the total.");
  } else if (reference === "" && pay.reference) {
    p2Fail("Enter a valid transaction reference.");
  }
  const change = tendered - total;

  let replaces = null;
  if (b.replaces_sale_id) {
    const old = await c.one("SELECT id,user_id,voided_at FROM pos_sales WHERE id=?", p2Id(b.replaces_sale_id, "sale"));
    if (!old || (c.user.role !== "owner" && old.user_id !== c.user.id && old.user_id !== seller.id)) p2Fail("Original sale not found.", 404);
    if (!old.voided_at) p2Fail("Void the original sale before ringing up its replacement.", 409);
    replaces = old.id;
    statements.push(c.check("duplicate_void", "EXISTS(SELECT 1 FROM pos_sales WHERE replaces_sale_id=?)", old.id));
  }

  statements.unshift(c.check("shift_closed", "NOT EXISTS(SELECT 1 FROM pos_shifts WHERE id=? AND device_id=? AND status='open')", shiftId, deviceId));
  const counter = c.sample ? "POS-S" : "POS";
  const prefix = c.sample ? "MG-POS-S-" : "MG-POS-";
  statements.push(c.st(`INSERT INTO pos_counters(id,value,is_sample,created_at,created_by)
     VALUES(?,1,?,?,?) ON CONFLICT(id) DO UPDATE SET value=pos_counters.value+1`, counter, c.sample, c.now, c.user.id));
  const cost = p2Sum(lines, l => l.cost_cents * l.qty);
  const sale = {
    ...c.meta(), id, shift_id: shiftId, device_id: deviceId, user_id: seller.id, cashier_name: seller.name,
    channel, event_id: eventId, subtotal_cents: subtotal, discount_cents: discount, total_cents: total,
    discount_reason: discountReason, discount_by: discountReason ? seller.id : null,
    discount_by_name: discountReason ? seller.name : null, discount_type: discountType, discount_value: discountValue,
    cost_cents: cost, offline: offline ? 1 : 0,
    client_order_at: offline ? p2Clamp(b.client_created_at, c.now) : null,
    local_ref: offline ? p2Text(b.local_ref, "local reference", { max: 80 }) || null : null,
    replaces_sale_id: replaces, business_date: c.day, created_by: seller.id, test_run: test
  };
  const keys = Object.keys(sale);
  statements.push(c.st(
    `INSERT INTO pos_sales (${keys.join(",")},receipt_no) SELECT ${keys.map(() => "?").join(",")},
       ? || CASE WHEN value<10000 THEN printf('%04d',value) ELSE CAST(value AS TEXT) END FROM pos_counters WHERE id=?`,
    ...keys.map(k => sale[k]), prefix, counter));
  statements.push(c.bulk("pos_sale_lines", lines));
  statements.push(c.ins("pos_payments", {
    id: "pay-" + id, sale_id: id, method: pay.method, amount_cents: total,
    tendered_cents: tendered, change_cents: change, reference: pay.method === "cash" ? "" : reference,
    created_by: seller.id, test_run: test
  }));
  statements.push(c.ins("pos_ledger", {
    id: "sale-" + id, source_type: "pos_sale", source_id: id, kind: "payment", shift_id: shiftId,
    method: pay.method, amount_cents: total, business_date: c.day, created_by: seller.id, test_run: test
  }));
  if (changed) {
    statements.push(c.ins("pos_reviews", {
      id: "price-" + id, kind: "price_changed", entity_id: id, user_id: seller.id, device_id: deviceId,
      shift_id: shiftId, message: "Offline sale kept the catalog price from the iPad; the catalog has since changed.",
      test_run: test
    }));
  }
  statements.push(c.audit("sale", "pos_sales", id, null, {
    channel, event_id: eventId, subtotal_cents: subtotal, discount_cents: discount, total_cents: total,
    method: pay.method, offline, seller_id: seller.id, replaces_sale_id: replaces
  }));
  if (discountReason) {
    statements.push(c.audit("discount", "pos_sales", id, { total_cents: subtotal }, {
      discount_cents: discount, reason: discountReason, given_by: seller.id, given_by_name: seller.name
    }));
  }
  return { id, statements };
}

async function p2CreateSale(c) {
  await p2Device(c, { required: true });
  const b = c.body;
  if (b.discount !== undefined && b.discount !== null && !["owner", "admin"].includes(c.user.role)) {
    p2Fail("Only the Owner or an Admin can apply a discount.", 403, "forbidden");
  }
  return p2Write(c, "sale", p2SaleResult, async () => {
    const old = b.offline === true && typeof b.client_created_at === "string" &&
      Number.isFinite(Date.parse(b.client_created_at)) &&
      Date.parse(b.client_created_at) < Date.parse(c.now) - 30 * 86400000;
    if (old) {
      const id = randomId();
      const shift = await c.one("SELECT * FROM pos_shifts WHERE id=?", p2Id(b.shift_id, "shift"));
      if (!shift || shift.user_id !== c.user.id || shift.device_id !== c.device.id) {
        p2Fail("This sale does not belong to your shift on this iPad.", 403, "wrong_cashier");
      }
      const payload = p2SafePayload(b);
      return {
        id,
        statements: [
          c.ins("pos_reviews", {
            id: "old-" + id, kind: "old_offline_sale", entity_id: id, user_id: c.user.id,
            device_id: c.device.id, shift_id: shift.id, payload_json: JSON.stringify(payload),
            message: "Offline sale older than 30 days kept for Owner review.", test_run: c.test || shift.test_run
          }),
          c.audit("offline_review", "pos_reviews", "old-" + id, null, { status: "open", kind: "old_offline_sale" })
        ]
      };
    }
    return p2BuildSale(c);
  });
}

// Retain only the fields needed to review a sale; never retain arbitrary payment details.
function p2SafePayload(b) {
  const out = {
    uuid: b.uuid, device_id: b.device_id, shift_id: b.shift_id, channel: b.channel,
    event_id: b.event_id || null, offline: true, client_created_at: b.client_created_at || null,
    local_ref: typeof b.local_ref === "string" ? b.local_ref.slice(0, 80) : null,
    lines: Array.isArray(b.lines) ? b.lines.slice(0, 50).map(l => ({
      item_id: l?.item_id, qty: l?.qty, ...(l?.version_id ? { version_id: l.version_id } : {}),
      ...(l?.price_cents !== undefined ? { price_cents: l.price_cents } : {})
    })) : []
  };
  if (b.discount) out.discount = {
    type: b.discount.type, reason: b.discount.reason,
    ...(b.discount.amount_cents !== undefined ? { amount_cents: b.discount.amount_cents } : {}),
    ...(b.discount.amount !== undefined ? { amount: b.discount.amount } : {}),
    ...(b.discount.basis_points !== undefined ? { basis_points: b.discount.basis_points } : {}),
    ...(b.discount.percent !== undefined ? { percent: b.discount.percent } : {})
  };
  if (b.payment) out.payment = {
    method: b.payment.method,
    ...(b.payment.tendered_cents !== undefined ? { tendered_cents: b.payment.tendered_cents } : {}),
    ...(b.payment.tendered !== undefined ? { tendered: b.payment.tendered } : {}),
    reference: p2Reference(b.payment.reference)
  };
  if (b.replaces_sale_id) out.replaces_sale_id = b.replaces_sale_id;
  if (b.test_run) out.test_run = b.test_run;
  return out;
}

async function p2OpenShift(c) {
  await p2Device(c, { required: true });
  return p2Write(c, "shift.open", async (ctx, id) => ({ shift: await p2ShiftView(ctx, id) }), async () => {
    const opening = p2Money(c.body, "opening", { label: "opening cash" });
    const existing = await c.one("SELECT id FROM pos_shifts WHERE device_id=? AND status='open'", c.device.id);
    if (existing) p2Fail("This iPad already has an open shift. Close it before opening another shift or changing cashier.", 409, "shift_open");
    const id = randomId();
    return {
      id, statements: [
        c.ins("pos_shifts", {
          id, device_id: c.device.id, user_id: c.user.id, user_name: c.user.name,
          status: "open", opening_cents: opening, opened_at: c.now, test_run: c.test || c.device.test_run || null
        }),
        c.audit("shift_open", "pos_shifts", id, null, { status: "open", opening_cents: opening })
      ]
    };
  });
}

async function p2CloseShift(c, id) {
  await p2Device(c);
  await p2AccessShift(c, id);
  return p2Write(c, "shift.close:" + id, async (ctx, key) => ({ shift: await p2ShiftView(ctx, key) }), async () => {
    const s = await p2ShiftView(c, id);
    if (s.status !== "open") p2Fail("This shift is already closed.", 409, "shift_closed");
    if (c.user.role !== "owner" && (!c.device || c.device.id !== s.device_id)) p2Fail("Close this shift on the iPad where it was opened.", 403);
    const counted = p2Money(c.body, "counted", { label: "counted cash" });
    const note = p2Text(c.body.note, "variance note", { max: 500 });
    const device = await c.one("SELECT * FROM pos_devices WHERE id=?", s.device_id);
    const reported = c.body.pending_count === undefined ? 0 : p2Int(c.body.pending_count, "pending count", 0, 100000);
    const pending = Math.max(reported, c.device?.id === s.device_id ? reported : (device?.pending_count || 0), c.body.pending_count === undefined ? (device?.pending_count || 0) : 0);
    let exception = null;
    if (pending > 0) {
      if (c.user.role === "owner" && typeof c.body.owner_exception === "string" && c.body.owner_exception.trim()) {
        exception = p2Text(c.body.owner_exception, "exception reason", { required: true, max: 500 });
      } else p2Fail(`${pending} item(s) on this iPad have not synced. Sync them before closing, or ask the Owner to approve closing with an exception.`, 409, "unsynced_sales");
    }
    const variance = counted - s.expected_cents;
    if (variance !== 0 && !note) p2Fail("Enter a note explaining the cash difference.", 400, "variance_note_required");
    const expectedSql = "(opening_cents + COALESCE((SELECT SUM(amount_cents) FROM pos_ledger WHERE shift_id=pos_shifts.id AND method='cash'),0))";
    return {
      id,
      statements: [
        c.check("shift_closed", "NOT EXISTS(SELECT 1 FROM pos_shifts WHERE id=? AND status='open')", id),
        c.check("shift_changed", `NOT EXISTS(SELECT 1 FROM pos_shifts WHERE id=? AND ${expectedSql}=?)`, id, s.expected_cents),
        c.st(`UPDATE pos_shifts SET status='closed',closed_at=?,closed_by=?,closed_by_name=?,counted_cents=?,
          expected_cents=?,variance_cents=?,variance_note=?,close_exception=? WHERE id=?`,
          c.now, c.user.id, c.user.name, counted, s.expected_cents, variance, note || null, exception, id),
        c.audit("shift_close", "pos_shifts", id, { status: "open" }, {
          status: "closed", counted_cents: counted, expected_cents: s.expected_cents,
          variance_cents: variance, note, pending, exception
        })
      ]
    };
  }, 200);
}

function p2WholeSale(b) {
  if (b.line_id !== undefined || b.line_ids !== undefined || b.lines !== undefined || b.partial !== undefined) {
    p2Fail("There are no line voids. Void the whole sale and ring it again.", 400, "line_void_unsupported");
  }
}

async function p2VoidSale(c, id) {
  p2Owner(c);
  p2WholeSale(c.body);
  await p2Device(c);
  const sale = await p2LoadSale(c, id);
  return p2Write(c, "sale.void:" + id, p2SaleResult, async () => {
    const reason = p2Text(c.body.reason, "void reason", { required: true, max: 500 });
    if (sale.voided_at) p2Fail("This sale is already voided.", 409, "duplicate_void");
    let shift = await c.one("SELECT * FROM pos_shifts WHERE id=? AND status='open'", sale.shift_id);
    if (c.body.shift_id && (!shift || shift.id !== c.body.shift_id)) {
      if (shift && c.body.shift_id !== shift.id) p2Fail("Record this void in the original shift while it is still open.", 409);
      shift = await c.one("SELECT * FROM pos_shifts WHERE id=? AND status='open'", p2Id(c.body.shift_id, "shift"));
    }
    if (!shift) shift = await c.one("SELECT * FROM pos_shifts WHERE device_id=? AND status='open'", sale.device_id);
    if (!shift) p2Fail("The original shift is closed. Open a current cash shift to record this reversal.", 409, "current_shift_required");
    if (!shift.id) p2Fail("Open a cash shift.", 409);
    const target = await c.one("SELECT revoked_at FROM pos_devices WHERE id=?", shift.device_id);
    if (target?.revoked_at) p2Fail("The reversal shift is on a revoked iPad. Choose another open shift.", 409);
    const pay = await c.one("SELECT * FROM pos_payments WHERE sale_id=?", id);
    return {
      id,
      statements: [
        c.check("duplicate_void", "NOT EXISTS(SELECT 1 FROM pos_sales WHERE id=? AND voided_at IS NULL)", id),
        c.check("shift_closed", "NOT EXISTS(SELECT 1 FROM pos_shifts WHERE id=? AND status='open')", shift.id),
        c.st("UPDATE pos_sales SET voided_at=?,voided_by=?,void_reason=? WHERE id=?", c.now, c.user.id, reason, id),
        c.ins("pos_ledger", {
          id: "void-" + id, source_type: "pos_sale", source_id: id, kind: "reversal",
          shift_id: shift.id, method: pay.method, amount_cents: -sale.total_cents,
          business_date: c.day, test_run: sale.test_run || c.test
        }),
        c.st("UPDATE pos_void_requests SET status='approved' WHERE sale_id=? AND status='pending'", id),
        c.audit("sale_void", "pos_sales", id, { voided: false, total_cents: sale.total_cents }, {
          voided: true, reason, reversal_shift_id: shift.id, receipt_no: sale.receipt_no
        })
      ]
    };
  }, 200);
}

async function p2RequestVoid(c, id) {
  p2WholeSale(c.body);
  await p2Device(c);
  const sale = await p2LoadSale(c, id);
  return p2Write(c, "sale.void_request:" + id, async (ctx, key) => ({
    request: await ctx.one("SELECT id,sale_id,reason,status,created_at FROM pos_void_requests WHERE id=?", key)
  }), async () => {
    const reason = p2Text(c.body.reason, "void reason", { required: true, max: 500 });
    if (sale.voided_at) p2Fail("This sale is already voided.", 409, "duplicate_void");
    const existing = await c.one("SELECT id FROM pos_void_requests WHERE sale_id=? AND status='pending'", id);
    if (existing) p2Fail("A void request for this sale is already waiting for the Owner.", 409);
    const key = randomId();
    return {
      id: key, statements: [
        c.check("duplicate_void", "NOT EXISTS(SELECT 1 FROM pos_sales WHERE id=? AND voided_at IS NULL)", id),
        c.ins("pos_void_requests", { id: key, sale_id: id, reason, status: "pending", test_run: sale.test_run || c.test }),
        c.audit("void_request", "pos_sales", id, null, { request_id: key, reason, status: "pending" })
      ]
    };
  });
}

async function p2ListSales(c) {
  const from = c.url.searchParams.get("from") ? p2ValidDay(c.url.searchParams.get("from")) : null;
  const to = c.url.searchParams.get("to") ? p2ValidDay(c.url.searchParams.get("to")) : null;
  const shiftId = c.url.searchParams.get("shift_id") ? p2Id(c.url.searchParams.get("shift_id"), "shift") : null;
  const channel = c.url.searchParams.get("channel") || null;
  const clauses = [c.filter("s")];
  const args = [];
  if (c.user.role !== "owner") { clauses.push("s.user_id=?"); args.push(c.user.id); }
  if (from) { clauses.push("s.business_date>=?"); args.push(from); }
  if (to) { clauses.push("s.business_date<=?"); args.push(to); }
  if (shiftId) { clauses.push("s.shift_id=?"); args.push(shiftId); }
  if (channel && ["event", "expo", "walk-in"].includes(channel)) { clauses.push("s.channel=?"); args.push(channel); }
  const rows = await c.all(
    `SELECT s.*, u.name AS voided_by_name FROM pos_sales s LEFT JOIN users u ON u.id=s.voided_by
     WHERE ${clauses.join(" AND ")} ORDER BY s.created_at DESC LIMIT 300`, ...args);
  const sales = await p2SalesOut(c, rows);
  return p2Ok(c, { sales });
}

async function p2GetReceipt(c, id) {
  const s = await p2LoadSale(c, id);
  const [sale] = await p2SalesOut(c, [s]);
  const reprint = c.url.searchParams.get("reprint") === "1";
  return p2Ok(c, {
    receipt: {
      ...sale,
      document_label: "Sales slip — not an official receipt",
      sample_label: sale.is_sample ? "SAMPLE" : "",
      reprint,
      copy_label: reprint ? "REPRINT" : "ORIGINAL",
      bir_note: "Non-official sales slip. Official BIR receipts and invoices are issued outside this system."
    }
  });
}

async function p2ListShifts(c) {
  const deviceId = c.url.searchParams.get("device_id") ? p2Id(c.url.searchParams.get("device_id"), "device") : null;
  const clauses = [c.filter()];
  const args = [];
  if (c.user.role !== "owner") { clauses.push("user_id=?"); args.push(c.user.id); }
  if (deviceId) { clauses.push("device_id=?"); args.push(deviceId); }
  const rows = await c.all(`SELECT id FROM pos_shifts WHERE ${clauses.join(" AND ")} ORDER BY opened_at DESC LIMIT 100`, ...args);
  const shifts = [];
  for (const r of rows) shifts.push(await p2ShiftView(c, r.id));
  return p2Ok(c, { shifts });
}

async function p2ListVoidRequests(c) {
  const clauses = [c.filter("r")];
  const args = [];
  if (c.user.role !== "owner") { clauses.push("s.user_id=?"); args.push(c.user.id); }
  const rows = await c.all(
    `SELECT r.id, r.sale_id, r.reason, r.status, r.created_at, r.created_by,
            s.receipt_no, s.total_cents, s.cashier_name, u.name AS requested_by_name
     FROM pos_void_requests r
     JOIN pos_sales s ON s.id=r.sale_id
     LEFT JOIN users u ON u.id=r.created_by
     WHERE ${clauses.join(" AND ")} ORDER BY r.created_at DESC LIMIT 100`, ...args);
  return p2Ok(c, { requests: rows });
}


// --- Slice 2: Payment schedules, stock counts, device revocation, reviews, Owner reports ---

async function p2ListSchedules(c) {
  if (c.user.role === "staff") p2Fail("You do not have access to event payment schedules.", 403, "forbidden");
  const eventId = c.url.searchParams.get("event_id") ? p2Id(c.url.searchParams.get("event_id"), "event") : null;
  const contractId = c.url.searchParams.get("contract_id") ? p2Id(c.url.searchParams.get("contract_id"), "contract") : null;
  const quoteId = c.url.searchParams.get("quote_id") ? p2Id(c.url.searchParams.get("quote_id"), "quote") : null;
  const clauses = [c.filter("s")];
  const args = [];
  if (eventId) { clauses.push("s.event_id=?"); args.push(eventId); }
  if (contractId) { clauses.push("s.contract_id=?"); args.push(contractId); }
  if (quoteId) { clauses.push("ct.quote_id=?"); args.push(quoteId); }
  // Admin sees only schedules linked to quotes/contracts they can access (full quote access), no finance totals.
  if (c.user.role === "admin") {
    clauses.push("(ct.quote_id IS NOT NULL OR e.quote_id IS NOT NULL)");
  }
  const rows = await c.all(
    `SELECT s.id, s.event_id, s.contract_id, s.kind, s.due_date,
            COALESCE(s.amount_cents, s.amount*100) AS amount_cents, s.notes, s.is_sample, s.created_at,
            COALESCE(x.schedule_type, s.kind) AS schedule_type,
            COALESCE(x.paid_cents, 0) AS paid_cents,
            COALESCE(x.status, 'unpaid') AS status,
            ct.number AS contract_number, ct.quote_id, ct.client_name AS contract_client,
            e.title AS event_title, e.client AS event_client, e.date AS event_date
     FROM payment_schedule s
     LEFT JOIN phase2_schedule x ON x.id=s.id
     LEFT JOIN contracts ct ON ct.id=s.contract_id
     LEFT JOIN events e ON e.id=s.event_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY s.due_date ASC, s.created_at ASC LIMIT 500`, ...args);
  const installments = rows.map(r => {
    const remaining = Math.max(0, Number(r.amount_cents || 0) - Number(r.paid_cents || 0));
    const overdue = Boolean(remaining > 0 && r.due_date && r.due_date < c.day);
    return {
      id: r.id, event_id: r.event_id, contract_id: r.contract_id, quote_id: r.quote_id || null,
      contract_number: r.contract_number || null,
      client_name: r.contract_client || r.event_client || "",
      event_title: r.event_title || r.event_client || "",
      event_date: r.event_date || null,
      kind: r.kind, schedule_type: r.schedule_type, due_date: r.due_date,
      amount_cents: Number(r.amount_cents || 0),
      paid_cents: Number(r.paid_cents || 0),
      remaining_cents: remaining,
      status: remaining === 0 && Number(r.amount_cents || 0) > 0 ? "paid" : (Number(r.paid_cents || 0) > 0 ? "partial" : "unpaid"),
      overdue,
      due_today: Boolean(remaining > 0 && r.due_date === c.day),
      notes: r.notes || "",
      is_sample: r.is_sample
    };
  });
  const out = { installments, today: c.day };
  if (c.user.role === "owner") {
    out.totals = {
      scheduled_cents: p2Sum(installments, i => i.amount_cents),
      paid_cents: p2Sum(installments, i => i.paid_cents),
      remaining_cents: p2Sum(installments, i => i.remaining_cents),
      overdue_cents: p2Sum(installments.filter(i => i.overdue), i => i.remaining_cents)
    };
  }
  return p2Ok(c, out);
}

async function p2OverdueSchedules(c) {
  if (c.user.role === "staff") p2Fail("You do not have access to event payment schedules.", 403, "forbidden");
  const res = await p2ListSchedules(c);
  const data = await res.json();
  const overdue = (data.installments || []).filter(i => i.overdue);
  const dueToday = (data.installments || []).filter(i => i.due_today);
  const out = { overdue, due_today: dueToday, today: c.day };
  if (c.user.role === "owner") {
    out.overdue_total_cents = p2Sum(overdue, i => i.remaining_cents);
  }
  return p2Ok(c, out);
}

async function p2CreateSchedule(c) {
  p2Owner(c);
  return p2Write(c, "schedule.create", async (ctx, key) => {
    const rows = await ctx.all(
      `SELECT s.id, s.event_id, s.contract_id, s.kind, s.due_date, COALESCE(s.amount_cents, s.amount*100) AS amount_cents,
              s.notes, x.status, x.paid_cents
       FROM payment_schedule s JOIN phase2_schedule x ON x.id=s.id
       WHERE s.contract_id=? OR (s.contract_id IS NULL AND s.event_id=?)
       ORDER BY s.due_date ASC`, key.split("|")[0] || null, key.split("|")[1] || null);
    return { installments: rows };
  }, async () => {
    const b = c.body;
    let contract = null;
    let eventId = b.event_id ? p2Id(b.event_id, "event") : null;
    let contractId = b.contract_id ? p2Id(b.contract_id, "contract") : null;
    if (contractId) {
      contract = await c.one("SELECT * FROM contracts WHERE id=?", contractId);
      if (!contract) p2Fail("Contract not found.", 404);
      if (!eventId) eventId = contract.event_id || null;
    }
    if (!contractId && !eventId) p2Fail("Select a contract or event.");
    if (eventId && !await c.one("SELECT id FROM events WHERE id=?", eventId)) p2Fail("Event not found.", 404);

    let items = b.installments;
    if (!items && contract) {
      // Auto-generate 50% deposit, 25% progress, 25% balance from contract total
      const total = Number(contract.total_cents ?? (contract.total * 100));
      if (total <= 0) p2Fail("Contract total must be greater than zero.");
      const dep = Number(contract.deposit_due_cents ?? (contract.deposit_due * 100)) || Math.round(total * 0.5);
      const rem = Math.max(0, total - dep);
      const prog = Math.floor(rem / 2);
      const bal = rem - prog;
      const evDate = contract.event_date || p2AddDays(c.day, 30);
      items = [
        { kind: "deposit", amount_cents: dep, due_date: c.day, notes: "Reservation deposit" },
        ...(prog > 0 ? [{ kind: "progress", amount_cents: prog, due_date: p2AddDays(evDate, -14), notes: "Progress payment" }] : []),
        ...(bal > 0 ? [{ kind: "balance", amount_cents: bal, due_date: p2AddDays(evDate, -7), notes: "Final balance" }] : [])
      ];
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > 20) p2Fail("Add between 1 and 20 installments.");
    const statements = [];
    if (contractId) {
      statements.push(c.check("already_scheduled", "EXISTS(SELECT 1 FROM payment_schedule WHERE contract_id=?)", contractId));
    } else {
      statements.push(c.check("already_scheduled", "EXISTS(SELECT 1 FROM payment_schedule WHERE event_id=? AND contract_id IS NULL)", eventId));
    }
    let totalSched = 0;
    const createdIds = [];
    for (const it of items) {
      const kind = p2Text(it?.kind || "progress", "installment type", { required: true, max: 40 }).toLowerCase();
      if (!["deposit", "downpayment", "reservation", "progress", "balance", "security_deposit"].includes(kind)) {
        p2Fail("Choose deposit, progress or balance for each installment.");
      }
      const amt = p2Money(it || {}, "amount", { label: "installment amount", min: 1 });
      const due = p2ValidDay(it?.due_date || c.day);
      const notes = p2Text(it?.notes, "notes", { max: 400 });
      const sid = randomId();
      createdIds.push(sid);
      totalSched += amt;
      statements.push(c.st(
        `INSERT INTO payment_schedule(id,event_id,contract_id,kind,due_date,amount,notes,is_sample,created_at,amount_cents)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
        sid, eventId, contractId, kind, due, Math.round(amt / 100), notes, c.sample, c.now, amt
      ));
      statements.push(c.ins("phase2_schedule", {
        id: sid, schedule_type: kind, status: "unpaid", paid_cents: 0, updated_at: c.now
      }));
    }
    if (contract) {
      const cTotal = Number(contract.total_cents ?? (contract.total * 100));
      if (cTotal > 0 && totalSched > cTotal) p2Fail("Scheduled installments cannot exceed the contract total.");
    }
    const key = `${contractId || ""}|${eventId || ""}`;
    statements.push(c.audit("schedule_create", "payment_schedule", contractId || eventId, null, {
      contract_id: contractId, event_id: eventId, count: createdIds.length, total_cents: totalSched
    }));
    return { id: key, statements };
  });
}

async function p2RecordEventPayment(c) {
  p2Owner(c);
  return p2Write(c, "event_payment.create", async (ctx, id) => {
    const payment = await ctx.one("SELECT * FROM payments WHERE id=?", id);
    const allocations = await ctx.all("SELECT * FROM phase2_allocations WHERE payment_id=?", id);
    return { payment, allocations };
  }, async () => {
    const b = c.body;
    const amt = p2Money(b, "amount", { label: "payment amount", min: 1 });
    const method = String(b.method || "cash").trim().toLowerCase();
    if (!["cash", "gcash", "maya", "bank", "card", "check"].includes(method)) p2Fail("Choose a valid payment method.");
    const kind = String(b.kind || "downpayment").trim().toLowerCase();
    if (!["reservation", "downpayment", "deposit", "progress", "balance", "security_deposit", "refund"].includes(kind)) {
      p2Fail("Choose a valid payment kind.");
    }
    const received = b.received_at ? p2ValidDay(b.received_at) : c.day;
    const notes = p2Text(b.notes, "notes", { max: 1000 });
    const reference = p2Reference(b.reference);
    let eventId = b.event_id ? p2Id(b.event_id, "event") : null;
    let contractId = b.contract_id ? p2Id(b.contract_id, "contract") : null;
    let quoteId = b.quote_id ? p2Id(b.quote_id, "quote") : null;
    let clientName = p2Text(b.client_name, "client name", { max: 160 });

    if (contractId) {
      const ct = await c.one("SELECT * FROM contracts WHERE id=?", contractId);
      if (!ct) p2Fail("Contract not found.", 404);
      if (!eventId) eventId = ct.event_id || null;
      if (!quoteId) quoteId = ct.quote_id || null;
      if (!clientName) clientName = ct.client_name || "";
    }
    if (eventId && !clientName) {
      const ev = await c.one("SELECT client,title FROM events WHERE id=?", eventId);
      if (!ev) p2Fail("Event not found.", 404);
      clientName = ev.client || ev.title || "";
    }

    const allocs = Array.isArray(b.allocations) ? b.allocations : (b.schedule_id ? [{ schedule_id: b.schedule_id, amount_cents: amt }] : []);
    let allocSum = 0;
    const parsedAllocs = [];
    for (const a of allocs) {
      const sid = p2Id(a?.schedule_id, "installment");
      const aAmt = p2Money(a || {}, "amount", { label: "allocation amount", min: 1 });
      const sched = await c.one("SELECT * FROM payment_schedule WHERE id=?", sid);
      if (!sched) p2Fail("Installment not found.", 404);
      if (!contractId && sched.contract_id) contractId = sched.contract_id;
      if (!eventId && sched.event_id) eventId = sched.event_id;
      allocSum += aAmt;
      parsedAllocs.push({ schedule_id: sid, amount_cents: aAmt });
    }
    if (allocSum > amt) p2Fail("Allocations cannot exceed the payment amount.");

    const id = randomId();
    const counter = c.sample ? "OR-S" : "OR";
    const prefix = c.sample ? "MG-OR-S-" : "MG-OR-";
    // Initialize OR counter from existing payments max if not yet set
    const maxRow = await c.one(
      c.sample
        ? "SELECT receipt_no AS n FROM payments WHERE receipt_no LIKE 'MG-OR-S-%' ORDER BY LENGTH(receipt_no) DESC, receipt_no DESC LIMIT 1"
        : "SELECT receipt_no AS n FROM payments WHERE receipt_no LIKE 'MG-OR-%' AND receipt_no NOT LIKE 'MG-OR-S-%' ORDER BY LENGTH(receipt_no) DESC, receipt_no DESC LIMIT 1"
    );
    const seedVal = (maxRow && maxRow.n ? Number(String(maxRow.n).split("-").pop()) || 0 : 0) + 1;
    const statements = [
      c.st(`INSERT INTO pos_counters(id,value,is_sample,created_at,created_by)
            VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=MAX(pos_counters.value+1, excluded.value)`,
        counter, seedVal, c.sample, c.now, c.user.id),
      c.st(
        `INSERT INTO payments(id,receipt_no,or_number,event_id,quote_id,contract_id,client_name,kind,amount,method,received_at,notes,created_at,created_by,is_sample,amount_cents)
         SELECT ?, ? || CASE WHEN value<10000 THEN printf('%04d',value) ELSE CAST(value AS TEXT) END,
                ? || CASE WHEN value<10000 THEN printf('%04d',value) ELSE CAST(value AS TEXT) END,
                ?,?,?,?,?,?,?,?,?,?,?,?,?
         FROM pos_counters WHERE id=?`,
        id, prefix, prefix, eventId, quoteId, contractId, clientName, kind, Math.round(amt / 100), method,
        received, reference ? (notes ? `${notes} (Ref: ${reference})` : `Ref: ${reference}`) : notes,
        c.now, c.user.id, c.sample, amt, counter
      ),
      c.ins("phase2_payment_meta", { id, schedule_id: parsedAllocs[0]?.schedule_id || null, reason: reference || null }),
      c.ins("pos_ledger", {
        id: "evpay-" + id, source_type: "event_payment", source_id: id, kind: "payment",
        shift_id: null, method: P2_METHODS.includes(method) ? method : "bank",
        amount_cents: kind === "refund" ? -amt : amt, business_date: received
      })
    ];
    for (const a of parsedAllocs) {
      statements.push(c.ins("phase2_allocations", {
        id: randomId(), payment_id: id, schedule_id: a.schedule_id, amount_cents: a.amount_cents
      }));
    }
    statements.push(c.audit("event_payment", "payments", id, null, {
      event_id: eventId, contract_id: contractId, amount_cents: amt, method, kind, allocations: parsedAllocs
    }));
    return { id, statements };
  });
}

async function p2AllocatePayment(c) {
  p2Owner(c);
  return p2Write(c, "event_payment.allocate", async (ctx, id) => {
    const alloc = await ctx.one("SELECT * FROM phase2_allocations WHERE id=?", id);
    const sched = alloc ? await ctx.one("SELECT s.*, x.paid_cents, x.status FROM payment_schedule s LEFT JOIN phase2_schedule x ON x.id=s.id WHERE s.id=?", alloc.schedule_id) : null;
    return { allocation: alloc, installment: sched };
  }, async () => {
    const payId = p2Id(c.body.payment_id, "payment");
    const schedId = p2Id(c.body.schedule_id, "installment");
    const amt = p2Money(c.body, "amount", { label: "allocation amount", min: 1 });
    const pay = await c.one("SELECT * FROM payments WHERE id=?", payId);
    if (!pay || pay.voided_at) p2Fail("Active payment not found.", 404);
    const sched = await c.one("SELECT * FROM payment_schedule WHERE id=?", schedId);
    if (!sched) p2Fail("Installment not found.", 404);
    const id = randomId();
    return {
      id,
      statements: [
        c.ins("phase2_allocations", { id, payment_id: payId, schedule_id: schedId, amount_cents: amt }),
        c.audit("payment_allocate", "phase2_allocations", id, null, { payment_id: payId, schedule_id: schedId, amount_cents: amt })
      ]
    };
  });
}

async function p2VoidEventPayment(c, id) {
  p2Owner(c);
  return p2Write(c, "event_payment.void:" + id, async (ctx, key) => {
    const payment = await ctx.one("SELECT * FROM payments WHERE id=?", key);
    return { payment };
  }, async () => {
    const reason = p2Text(c.body.reason, "void reason", { required: true, max: 500 });
    const pay = await c.one("SELECT * FROM payments WHERE id=?", id);
    if (!pay) p2Fail("Payment not found.", 404);
    if (pay.voided_at) p2Fail("This payment is already voided.", 409, "duplicate_void");
    return {
      id,
      statements: [
        c.check("duplicate_void", "NOT EXISTS(SELECT 1 FROM payments WHERE id=? AND voided_at IS NULL)", id),
        c.st("UPDATE payments SET voided_at=?, voided_by=? WHERE id=?", c.now, c.user.id, id),
        c.st("INSERT OR REPLACE INTO phase2_payment_meta(id,schedule_id,reason,is_sample,created_at,created_by,test_run) VALUES(?,(SELECT schedule_id FROM phase2_payment_meta WHERE id=?),?,?,?,?,?)",
          id, id, reason, pay.is_sample || c.sample, c.now, c.user.id, c.test),
        c.audit("event_payment_void", "payments", id, { voided: false, amount_cents: pay.amount_cents }, { voided: true, reason, receipt_no: pay.receipt_no })
      ]
    };
  }, 200);
}

// --- Stock counts ---

async function p2StockCountSheet(c) {
  const locId = c.url.searchParams.get("location_id") ? p2Id(c.url.searchParams.get("location_id"), "location") : null;
  const locations = await c.all(`SELECT id,name,notes FROM stock_locations WHERE ${c.filter()} ORDER BY name`);
  const clauses = [c.filter()];
  const args = [];
  if (locId) { clauses.push("location_id=?"); args.push(locId); }
  const rows = await c.all(`SELECT id,name,category,unit,qty_on_hand,location_id,unit_cost,is_sample FROM inventory_items WHERE ${clauses.join(" AND ")} ORDER BY category,name`, ...args);
  const owner = c.user.role === "owner";
  return p2Ok(c, {
    locations,
    items: rows.map(r => ({
      id: r.id, name: r.name, category: r.category, unit: r.unit,
      expected_qty: Number(r.qty_on_hand || 0), location_id: r.location_id,
      ...(owner ? { cost_cents: Number(r.unit_cost || 0) * 100 } : {})
    }))
  });
}

async function p2StockCountView(c, id) {
  const sc = await c.one(
    `SELECT sc.*, u.name AS counted_by_name, a.name AS approved_by_name, l.name AS location_name
     FROM stock_counts sc
     LEFT JOIN users u ON u.id=sc.counted_by
     LEFT JOIN users a ON a.id=sc.approved_by
     LEFT JOIN stock_locations l ON l.id=sc.location_id
     WHERE sc.id=?`, id);
  if (!sc || (!c.demo && sc.is_sample)) p2Fail("Stock count not found.", 404);
  if (c.user.role === "staff" && sc.counted_by !== c.user.id) p2Fail("Stock count not found.", 404);
  const lines = await c.all("SELECT * FROM stock_count_lines WHERE count_id=? ORDER BY name", id);
  const owner = c.user.role === "owner";
  const mappedLines = lines.map(l => ({
    id: l.id, inventory_item_id: l.inventory_item_id, name: l.name,
    expected_qty: l.expected_qty, counted_qty: l.counted_qty, variance_qty: l.variance_qty,
    ...(owner ? { cost_cents: l.cost_cents, cost_impact_cents: l.variance_qty * l.cost_cents } : {})
  }));
  return {
    id: sc.id, location_id: sc.location_id, location_name: sc.location_name || "All locations",
    status: sc.status, notes: sc.notes, counted_by: sc.counted_by, counted_by_name: sc.counted_by_name,
    approved_by: sc.approved_by, approved_by_name: sc.approved_by_name,
    approved_at: sc.approved_at, approved_at_manila: p2Local(sc.approved_at),
    review_note: sc.review_note, client_order_at: sc.client_order_at,
    created_at: sc.created_at, created_at_manila: p2Local(sc.created_at),
    lines: mappedLines,
    ...(owner ? { cost_impact_cents: p2Sum(mappedLines, l => l.cost_impact_cents) } : {})
  };
}

async function p2ListStockCounts(c) {
  const clauses = [c.filter()];
  const args = [];
  if (c.user.role === "staff") { clauses.push("counted_by=?"); args.push(c.user.id); }
  const rows = await c.all(`SELECT id FROM stock_counts WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT 100`, ...args);
  const counts = [];
  for (const r of rows) counts.push(await p2StockCountView(c, r.id));
  return p2Ok(c, { counts });
}

async function p2SubmitStockCount(c) {
  await p2Device(c);
  return p2Write(c, "stock_count.submit", async (ctx, id) => ({ count: await p2StockCountView(ctx, id) }), async () => {
    const b = c.body;
    const locId = b.location_id ? p2Id(b.location_id, "location") : null;
    if (locId && !await c.one("SELECT id FROM stock_locations WHERE id=?", locId)) p2Fail("Location not found.", 404);
    const notes = p2Text(b.notes, "notes", { max: 1000 });
    if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > 200) p2Fail("Add at least one counted item.");
    const itemIds = b.lines.map(l => p2Id(l?.inventory_item_id, "inventory item"));
    const items = await c.all("SELECT * FROM inventory_items WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(itemIds));
    const id = randomId();
    const lines = [];
    const seen = new Set();
    for (const l of b.lines) {
      if (seen.has(l.inventory_item_id)) p2Fail("Each item can appear only once in a count sheet.");
      seen.add(l.inventory_item_id);
      const item = items.find(i => i.id === l.inventory_item_id);
      if (!item) p2Fail("Inventory item not found.", 404);
      const counted = p2Int(l.counted_qty, "counted quantity", 0, 1000000);
      // Use client snapshot expected_qty when provided (e.g. offline count started before intervening sales), else current ledger qty.
      const expected = l.expected_qty !== undefined ? p2Int(l.expected_qty, "expected quantity", -1000000, 1000000) : Number(item.qty_on_hand || 0);
      const variance = counted - expected;
      lines.push({
        id: randomId(), count_id: id, inventory_item_id: item.id, name: item.name,
        expected_qty: expected, counted_qty: counted, variance_qty: variance,
        cost_cents: Number(item.unit_cost || 0) * 100
      });
    }
    const clientOrderAt = b.offline ? p2Clamp(b.client_created_at, c.now) : c.now;
    return {
      id,
      statements: [
        c.ins("stock_counts", {
          id, location_id: locId, status: "submitted", notes, counted_by: c.user.id, client_order_at: clientOrderAt
        }),
        c.bulk("stock_count_lines", lines),
        c.audit("stock_count_submit", "stock_counts", id, null, { location_id: locId, line_count: lines.length })
      ]
    };
  });
}

async function p2ReviewStockCount(c, id, decision) {
  p2Manager(c);
  return p2Write(c, `stock_count.${decision}:${id}`, async (ctx, key) => ({ count: await p2StockCountView(ctx, key) }), async () => {
    const sc = await c.one("SELECT * FROM stock_counts WHERE id=?", id);
    if (!sc) p2Fail("Stock count not found.", 404);
    if (sc.status !== "submitted") p2Fail("This stock count has already been reviewed.", 409, "count_reviewed");
    const note = p2Text(c.body.review_note || c.body.note, "review note", { max: 500 });
    const statements = [
      c.check("count_reviewed", "NOT EXISTS(SELECT 1 FROM stock_counts WHERE id=? AND status='submitted')", id),
      c.st("UPDATE stock_counts SET status=?, approved_by=?, approved_at=?, review_note=? WHERE id=?",
        decision === "approve" ? "approved" : "rejected", c.user.id, c.now, note || null, id)
    ];
    if (decision === "approve") {
      const lines = await c.all("SELECT * FROM stock_count_lines WHERE count_id=?", id);
      for (const l of lines) {
        if (l.variance_qty === 0) continue;
        statements.push(c.st(
          `INSERT INTO inventory_moves(id,item_id,kind,qty,signed_qty,event_id,notes,created_at,created_by,is_sample,location_id)
           SELECT ?, id, 'adjust', ?, ?, NULL, ?, ?, ?, ?, location_id FROM inventory_items WHERE id=?`,
          "sc-" + l.id, Math.abs(l.variance_qty), l.variance_qty, `Stock count ${id.slice(0, 8)} adjustment`,
          c.now, c.user.id, sc.is_sample || c.sample, l.inventory_item_id
        ));
        statements.push(c.st(
          "UPDATE inventory_items SET qty_on_hand=qty_on_hand+?, updated_at=? WHERE id=?",
          l.variance_qty, c.now, l.inventory_item_id
        ));
      }
    }
    statements.push(c.audit(`stock_count_${decision}`, "stock_counts", id, { status: "submitted" }, {
      status: decision === "approve" ? "approved" : "rejected", review_note: note
    }));
    return { id, statements };
  }, 200);
}

// --- Device revocation & restore (B25) ---

async function p2ListDevices(c) {
  p2Owner(c);
  const rows = await c.all(
    `SELECT d.*,
            (SELECT COUNT(*) FROM pos_device_sessions ds JOIN sessions s ON s.id=ds.session_id WHERE ds.device_id=d.id) AS active_sessions,
            (SELECT u.name FROM pos_shifts sh JOIN users u ON u.id=sh.user_id WHERE sh.device_id=d.id AND sh.status='open' LIMIT 1) AS open_shift_cashier
     FROM pos_devices d WHERE ${c.filter("d")} ORDER BY d.last_seen_at DESC LIMIT 200`);
  return p2Ok(c, {
    devices: rows.map(d => ({
      ...d,
      last_seen_at_manila: p2Local(d.last_seen_at),
      revoked_at_manila: p2Local(d.revoked_at),
      policy: "Queued sales remain locally on a revoked iPad, are rejected by the server while revoked, and can be recovered only after the Owner restores the device and the same user signs in again."
    }))
  });
}

async function p2RevokeDevice(c, id, restore = false) {
  p2Owner(c);
  return p2Write(c, `device.${restore ? "restore" : "revoke"}:${id}`, async (ctx, key) => ({
    device: await ctx.one("SELECT * FROM pos_devices WHERE id=?", key)
  }), async () => {
    const dev = await c.one("SELECT * FROM pos_devices WHERE id=?", id);
    if (!dev) p2Fail("Device not found.", 404);
    const reason = restore ? p2Text(c.body.reason, "reason", { max: 300 }) : p2Text(c.body.reason, "revocation reason", { required: true, max: 300 });
    const statements = restore ? [
      c.st("UPDATE pos_devices SET revoked_at=NULL, revoked_by=NULL, revoke_reason=NULL WHERE id=?", id),
      c.audit("device_restore", "pos_devices", id, { revoked: Boolean(dev.revoked_at) }, { revoked: false, reason })
    ] : [
      c.st("UPDATE pos_devices SET revoked_at=?, revoked_by=?, revoke_reason=? WHERE id=?", c.now, c.user.id, reason, id),
      c.st("DELETE FROM sessions WHERE id IN (SELECT session_id FROM pos_device_sessions WHERE device_id=?)", id),
      c.st("DELETE FROM pos_device_sessions WHERE device_id=?", id),
      c.audit("device_revoke", "pos_devices", id, { revoked: Boolean(dev.revoked_at) }, { revoked: true, reason, pending_count: dev.pending_count })
    ];
    return { id, statements };
  }, 200);
}

// --- Owner reviews (negative stock, price changes, 31-day offline sales) ---

async function p2ListReviews(c) {
  p2Owner(c);
  const status = c.url.searchParams.get("status") || "";
  const kind = c.url.searchParams.get("kind") || "";
  const clauses = [c.filter("r")];
  const args = [];
  if (status && ["open", "resolved"].includes(status)) { clauses.push("r.status=?"); args.push(status); }
  if (kind) { clauses.push("r.kind=?"); args.push(kind); }
  const rows = await c.all(
    `SELECT r.*, u.name AS user_name, rv.name AS resolved_by_name
     FROM pos_reviews r
     LEFT JOIN users u ON u.id=r.user_id
     LEFT JOIN users rv ON rv.id=r.resolved_by
     WHERE ${clauses.join(" AND ")} ORDER BY r.created_at DESC LIMIT 200`, ...args);
  return p2Ok(c, {
    reviews: rows.map(r => ({
      ...r,
      created_at_manila: p2Local(r.created_at),
      resolved_at_manila: p2Local(r.resolved_at),
      payload: r.payload_json ? (() => { try { return JSON.parse(r.payload_json); } catch { return null; } })() : null
    }))
  });
}

async function p2ResolveReview(c, id) {
  p2Owner(c);
  return p2Write(c, "review.resolve:" + id, async (ctx, key) => ({
    review: await ctx.one("SELECT * FROM pos_reviews WHERE id=?", key)
  }), async () => {
    const rev = await c.one("SELECT * FROM pos_reviews WHERE id=?", id);
    if (!rev) p2Fail("Review item not found.", 404);
    if (rev.status !== "open") p2Fail("This item has already been reviewed.", 409, "review_closed");
    const action = c.body.action || "acknowledge";
    if (!["acknowledge", "approve_sale", "reject_sale"].includes(action)) p2Fail("Choose acknowledge, approve_sale or reject_sale.");
    const note = p2Text(c.body.note, "resolution note", { required: true, max: 500 });
    const statements = [
      c.check("review_closed", "NOT EXISTS(SELECT 1 FROM pos_reviews WHERE id=? AND status='open')", id)
    ];
    if (action === "approve_sale" && rev.kind === "old_offline_sale" && rev.payload_json) {
      const payload = JSON.parse(rev.payload_json);
      const seller = await c.one("SELECT id,name,role FROM users WHERE id=?", rev.user_id) || c.user;
      const shiftId = c.body.shift_id ? p2Id(c.body.shift_id, "shift") : rev.shift_id;
      const targetShift = await c.one("SELECT * FROM pos_shifts WHERE id=?", shiftId);
      if (!targetShift || targetShift.status !== "open") p2Fail("Choose an open shift to record this approved offline sale.", 409, "shift_closed");
      const built = await p2BuildSale(c, {
        id: rev.entity_id, body: payload, seller, shift_id: targetShift.id, device_id: targetShift.device_id, approved: true, test: rev.test_run
      });
      statements.push(...built.statements);
    }
    statements.push(c.st(
      "UPDATE pos_reviews SET status='resolved', resolved_at=?, resolved_by=?, resolution_note=? WHERE id=?",
      c.now, c.user.id, `${action}: ${note}`, id
    ));
    statements.push(c.audit("review_resolve", "pos_reviews", id, { status: "open", kind: rev.kind }, { status: "resolved", action, note }));
    return { id, statements };
  }, 200);
}

// --- Owner reports & exports ---

function p2ReportRange(c) {
  const from = c.url.searchParams.get("from") ? p2ValidDay(c.url.searchParams.get("from")) : `${c.day.slice(0, 8)}01`;
  const to = c.url.searchParams.get("to") ? p2ValidDay(c.url.searchParams.get("to")) : c.day;
  return { from, to };
}

async function p2SummaryReport(c) {
  p2Owner(c);
  const { from, to } = p2ReportRange(c);
  const sales = await c.all(
    `SELECT s.*, p.method FROM pos_sales s LEFT JOIN pos_payments p ON p.sale_id=s.id
     WHERE ${c.filter("s")} AND s.business_date>=? AND s.business_date<=?`, from, to);
  const active = sales.filter(s => !s.voided_at);
  const voided = sales.filter(s => Boolean(s.voided_at));
  const byMethod = Object.fromEntries(P2_METHODS.map(m => [m, { count: 0, net_cents: 0 }]));
  const byChannel = { event: { count: 0, net_cents: 0, cost_cents: 0 }, expo: { count: 0, net_cents: 0, cost_cents: 0 }, "walk-in": { count: 0, net_cents: 0, cost_cents: 0 } };
  for (const s of active) {
    if (byMethod[s.method]) { byMethod[s.method].count++; byMethod[s.method].net_cents += s.total_cents; }
    if (byChannel[s.channel]) {
      byChannel[s.channel].count++;
      byChannel[s.channel].net_cents += s.total_cents;
      byChannel[s.channel].cost_cents += s.cost_cents;
    }
  }
  const netSales = p2Sum(active, s => s.total_cents);
  const totalCost = p2Sum(active, s => s.cost_cents);
  return p2Ok(c, {
    from, to,
    totals: {
      sale_count: active.length,
      void_count: voided.length,
      gross_cents: p2Sum(active, s => s.subtotal_cents),
      discount_cents: p2Sum(active, s => s.discount_cents),
      voided_cents: p2Sum(voided, s => s.total_cents),
      net_cents: netSales,
      cost_cents: totalCost,
      margin_cents: netSales - totalCost
    },
    by_method: byMethod,
    by_channel: byChannel
  });
}

async function p2DiscountsReport(c) {
  p2Owner(c);
  const { from, to } = p2ReportRange(c);
  const rows = await c.all(
    `SELECT id, receipt_no, business_date, created_at, channel, cashier_name,
            discount_by, discount_by_name, discount_type, discount_value,
            discount_reason, subtotal_cents, discount_cents, total_cents, voided_at
     FROM pos_sales
     WHERE ${c.filter()} AND discount_cents>0 AND business_date>=? AND business_date<=?
     ORDER BY created_at DESC LIMIT 500`, from, to);
  const active = rows.filter(r => !r.voided_at);
  return p2Ok(c, {
    from, to,
    total_discount_cents: p2Sum(active, r => r.discount_cents),
    count: active.length,
    discounts: rows.map(r => ({ ...r, created_at_manila: p2Local(r.created_at), voided: Boolean(r.voided_at) }))
  });
}

async function p2ReconciliationReport(c) {
  p2Owner(c);
  const { from, to } = p2ReportRange(c);
  const f = c.filter();
  const salesRows = await c.all(`SELECT id,total_cents,voided_at FROM pos_sales WHERE ${f} AND business_date>=? AND business_date<=?`, from, to);
  const salesNet = p2Sum(salesRows.filter(s => !s.voided_at), s => s.total_cents);
  const voidedCount = salesRows.filter(s => s.voided_at).length;

  const payRows = await c.all(
    `SELECT p.amount_cents, s.voided_at FROM pos_payments p JOIN pos_sales s ON s.id=p.sale_id
     WHERE ${c.filter("s")} AND s.business_date>=? AND s.business_date<=?`, from, to);
  const paymentsNet = p2Sum(payRows.filter(p => !p.voided_at), p => p.amount_cents);

  // Ledger entries for POS sales created in the date range
  const ledgerRows = await c.all(
    `SELECT l.amount_cents, l.kind, l.method FROM pos_ledger l
     JOIN pos_sales s ON s.id=l.source_id
     WHERE l.source_type='pos_sale' AND ${c.filter("s")} AND s.business_date>=? AND s.business_date<=?`, from, to);
  const ledgerNet = p2Sum(ledgerRows, l => l.amount_cents);

  // Check closed shifts in date range: recorded expected_cents vs opening + cash ledger
  const shifts = await c.all(
    `SELECT * FROM pos_shifts WHERE ${f} AND status='closed' AND date(opened_at,'+8 hours')>=? AND date(opened_at,'+8 hours')<=?`, from, to);
  let shiftDiffCents = 0;
  for (const sh of shifts) {
    const cashSum = await c.one("SELECT COALESCE(SUM(amount_cents),0) AS n FROM pos_ledger WHERE shift_id=? AND method='cash'", sh.id);
    const recomputed = Number(sh.opening_cents) + Number(cashSum?.n || 0);
    shiftDiffCents += Number(sh.expected_cents) - recomputed;
  }

  // Check inventory moves for stock-linked POS lines in date range
  const lineQty = await c.one(
    `SELECT COALESCE(SUM(CASE WHEN s.voided_at IS NULL THEN -l.qty ELSE 0 END),0) AS net_qty
     FROM pos_sale_lines l JOIN pos_sales s ON s.id=l.sale_id
     WHERE l.inventory_item_id IS NOT NULL AND ${c.filter("s")} AND s.business_date>=? AND s.business_date<=?`, from, to);
  const moveQty = await c.one(
    `SELECT COALESCE(SUM(m.signed_qty),0) AS net_qty
     FROM inventory_moves m
     WHERE m.id IN (
       SELECT 'p2-'||l.id FROM pos_sale_lines l JOIN pos_sales s ON s.id=l.sale_id WHERE ${c.filter("s")} AND s.business_date>=? AND s.business_date<=?
       UNION ALL
       SELECT 'p2v-'||l.id FROM pos_sale_lines l JOIN pos_sales s ON s.id=l.sale_id WHERE ${c.filter("s")} AND s.business_date>=? AND s.business_date<=?
     )`, from, to, from, to);
  const invDiffQty = Number(lineQty?.net_qty || 0) - Number(moveQty?.net_qty || 0);

  // Check event payment allocations do not exceed schedule paid_cents
  const allocDiff = await c.one(
    `SELECT COALESCE(SUM(ABS(x.paid_cents - COALESCE((
       SELECT SUM(a.amount_cents) FROM ${c.env.PREVIEW_MODE === "1" ? "v_effective_payment_allocations" : "phase2_allocations"} a JOIN payments p ON p.id=a.payment_id
       WHERE a.schedule_id=x.id AND p.voided_at IS NULL),0))),0) AS diff
     FROM phase2_schedule x WHERE ${c.filter("x")}`);

  const differences = [
    { check: "sales_vs_payments", expected_cents: salesNet, actual_cents: paymentsNet, diff_cents: salesNet - paymentsNet },
    { check: "sales_vs_ledger", expected_cents: salesNet, actual_cents: ledgerNet, diff_cents: salesNet - ledgerNet },
    { check: "closed_shifts_cash", expected_cents: 0, actual_cents: shiftDiffCents, diff_cents: shiftDiffCents },
    { check: "inventory_moves_qty", expected_qty: Number(lineQty?.net_qty || 0), actual_qty: Number(moveQty?.net_qty || 0), diff_qty: invDiffQty },
    { check: "schedule_allocations", expected_cents: 0, actual_cents: Number(allocDiff?.diff || 0), diff_cents: Number(allocDiff?.diff || 0) }
  ];
  const balanced = differences.every(d => (d.diff_cents || 0) === 0 && (d.diff_qty || 0) === 0);
  return p2Ok(c, {
    from, to, balanced,
    summary: { sales_net_cents: salesNet, payments_net_cents: paymentsNet, ledger_net_cents: ledgerNet, voided_count: voidedCount, closed_shifts: shifts.length },
    differences
  });
}

async function p2ExportReport(c) {
  p2Owner(c);
  const report = c.url.searchParams.get("report") || "sales";
  const format = c.url.searchParams.get("format") === "xlsx" ? "xlsx" : "csv";
  const { from, to } = p2ReportRange(c);
  let rows = [], columns = [];
  if (report === "sales") {
    const raw = await c.all(
      `SELECT s.receipt_no, s.business_date, s.channel, s.cashier_name, p.method,
              s.subtotal_cents, s.discount_cents, s.total_cents, s.cost_cents, s.voided_at, s.void_reason
       FROM pos_sales s LEFT JOIN pos_payments p ON p.sale_id=s.id
       WHERE ${c.filter("s")} AND s.business_date>=? AND s.business_date<=? ORDER BY s.created_at`, from, to);
    rows = raw.map(r => ({
      receipt_no: r.receipt_no, date: r.business_date, channel: r.channel, cashier: r.cashier_name, method: r.method,
      subtotal: (r.subtotal_cents / 100).toFixed(2), discount: (r.discount_cents / 100).toFixed(2),
      total: (r.total_cents / 100).toFixed(2), cost: (r.cost_cents / 100).toFixed(2),
      status: r.voided_at ? "Voided" : "Completed", void_reason: r.void_reason || ""
    }));
    columns = [
      { key: "receipt_no", label: "Sales slip" }, { key: "date", label: "Date (Manila)" }, { key: "channel", label: "Channel" },
      { key: "cashier", label: "Cashier" }, { key: "method", label: "Method" }, { key: "subtotal", label: "Subtotal (PHP)" },
      { key: "discount", label: "Discount (PHP)" }, { key: "total", label: "Total (PHP)" }, { key: "cost", label: "Cost (PHP)" },
      { key: "status", label: "Status" }, { key: "void_reason", label: "Void reason" }
    ];
  } else if (report === "discounts") {
    const raw = await c.all(
      `SELECT receipt_no, business_date, discount_by_name, discount_reason, subtotal_cents, discount_cents, total_cents, voided_at
       FROM pos_sales WHERE ${c.filter()} AND discount_cents>0 AND business_date>=? AND business_date<=? ORDER BY created_at`, from, to);
    rows = raw.map(r => ({
      receipt_no: r.receipt_no, date: r.business_date, given_by: r.discount_by_name, reason: r.discount_reason,
      subtotal: (r.subtotal_cents / 100).toFixed(2), discount: (r.discount_cents / 100).toFixed(2),
      total: (r.total_cents / 100).toFixed(2), status: r.voided_at ? "Voided" : "Completed"
    }));
    columns = [
      { key: "receipt_no", label: "Sales slip" }, { key: "date", label: "Date (Manila)" }, { key: "given_by", label: "Given by" },
      { key: "reason", label: "Reason" }, { key: "subtotal", label: "Subtotal (PHP)" }, { key: "discount", label: "Discount (PHP)" },
      { key: "total", label: "Total (PHP)" }, { key: "status", label: "Status" }
    ];
  } else if (report === "reconciliation") {
    const rec = await (await p2ReconciliationReport(c)).json();
    rows = rec.differences.map(d => ({
      check: d.check,
      expected: d.expected_cents !== undefined ? (d.expected_cents / 100).toFixed(2) : String(d.expected_qty),
      actual: d.actual_cents !== undefined ? (d.actual_cents / 100).toFixed(2) : String(d.actual_qty),
      difference: d.diff_cents !== undefined ? (d.diff_cents / 100).toFixed(2) : String(d.diff_qty)
    }));
    columns = [
      { key: "check", label: "Check" }, { key: "expected", label: "Expected" },
      { key: "actual", label: "Actual" }, { key: "difference", label: "Difference" }
    ];
  } else {
    p2Fail("Choose sales, discounts or reconciliation.");
  }
  await c.audit("report_export", "pos_reports", report, null, { format, from, to, rows: rows.length }).run();
  if (format === "xlsx") {
    return fileResponse(toXlsx(rows, columns, `pos_${report}`), `pos-${report}-${from}-to-${to}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", c.request);
  }
  return fileResponse(toCsv(rows, columns), `pos-${report}-${from}-to-${to}.csv`, "text/csv; charset=utf-8", c.request);
}

export async function handlePhase2(request, env, user, url) {
  const path = url.pathname;
  const method = request.method;
  const isP2 = path.startsWith("/api/pos/") || path === "/api/pos" ||
    path.startsWith("/api/payment-schedules") || path.startsWith("/api/stock-counts") ||
    path.startsWith("/api/phase2/");
  if (!isP2) return null;
  if (env.PREVIEW_MODE !== "1") return json({ error: "Not found." }, 404, request);
  if (method !== "GET" && !originAllowed(request)) {
    return json({ error: "This request is not allowed from that page." }, 403, request);
  }
  const body = method === "GET" ? {} : ((await readJson(request)) || {});
  const parts = path.split("/").filter(Boolean);

  try {
  const c = p2Context(request, env, user, url, body);
  c.demo = await getDemoMode(env, request);
    // Disallow deletes on financial/POS/stock-count records
    if (method === "DELETE") {
      p2Fail("Completed sales, payments and stock counts cannot be deleted. Use void instead.", 405, "delete_forbidden");
    }

    // Bootstrap / offline bundle
    if (path === "/api/pos/bootstrap" && method === "GET") return await p2Bootstrap(c, false);
    if (path === "/api/pos/bootstrap" && method === "POST") return await p2Bootstrap(c, true);

    // Catalog
    if (path === "/api/pos/catalog" && method === "GET") {
      const items = await c.all(`SELECT * FROM pos_items WHERE ${c.filter()} ${c.user.role === "owner" ? "" : "AND active=1"} ORDER BY category,name`);
      return p2Ok(c, { items: items.map(i => p2Item(i, c.user)) });
    }
    if (path === "/api/pos/catalog" && method === "POST") return await p2CatalogSave(c, null);
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "catalog" && parts[3] && parts.length === 4 && method === "PATCH") {
      return await p2CatalogSave(c, p2Id(parts[3], "item"));
    }

    // Shifts
    if (path === "/api/pos/shifts" && method === "GET") return await p2ListShifts(c);
    if (path === "/api/pos/shifts/open" && method === "POST") return await p2OpenShift(c);
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "shifts" && parts[3] && parts.length === 4 && method === "GET") {
      await p2AccessShift(c, p2Id(parts[3], "shift"));
      return p2Ok(c, { shift: await p2ShiftView(c, parts[3]) });
    }
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "shifts" && parts[3] && parts[4] === "close" && method === "POST") {
      return await p2CloseShift(c, p2Id(parts[3], "shift"));
    }

    // Sales & Voids
    if (path === "/api/pos/sales" && method === "GET") return await p2ListSales(c);
    if (path === "/api/pos/sales" && method === "POST") return await p2CreateSale(c);
    if (path === "/api/pos/void-requests" && method === "GET") return await p2ListVoidRequests(c);
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "sales" && parts[3] && parts.length === 4 && method === "GET") {
      const s = await p2LoadSale(c, p2Id(parts[3], "sale"));
      const [sale] = await p2SalesOut(c, [s]);
      return p2Ok(c, { sale });
    }
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "sales" && parts[3] && parts[4] === "receipt" && method === "GET") {
      return await p2GetReceipt(c, p2Id(parts[3], "sale"));
    }
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "sales" && parts[3] && parts[4] === "void" && method === "POST") {
      return await p2VoidSale(c, p2Id(parts[3], "sale"));
    }
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "sales" && parts[3] && parts[4] === "void-request" && method === "POST") {
      return await p2RequestVoid(c, p2Id(parts[3], "sale"));
    }


    // Devices (Owner revocation / restore)
    if (path === "/api/pos/devices" && method === "GET") return await p2ListDevices(c);
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "devices" && parts[3] && parts[4] === "revoke" && method === "POST") {
      return await p2RevokeDevice(c, p2Id(parts[3], "device"), false);
    }
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "devices" && parts[3] && parts[4] === "restore" && method === "POST") {
      return await p2RevokeDevice(c, p2Id(parts[3], "device"), true);
    }

    // Owner reviews (negative stock, price changes, old offline sales)
    if (path === "/api/pos/reviews" && method === "GET") return await p2ListReviews(c);
    if (parts[0] === "api" && parts[1] === "pos" && parts[2] === "reviews" && parts[3] && parts[4] === "resolve" && method === "POST") {
      return await p2ResolveReview(c, p2Id(parts[3], "review"));
    }

    // Owner POS reports & exports
    if (path === "/api/pos/reports/summary" && method === "GET") return await p2SummaryReport(c);
    if (path === "/api/pos/reports/discounts" && method === "GET") return await p2DiscountsReport(c);
    if (path === "/api/pos/reports/reconciliation" && method === "GET") return await p2ReconciliationReport(c);
    if (path === "/api/pos/reports/export" && method === "GET") return await p2ExportReport(c);

    // Event payment schedules & allocations
    if (path === "/api/payment-schedules" && method === "GET") return await p2ListSchedules(c);
    if (path === "/api/payment-schedules" && method === "POST") return await p2CreateSchedule(c);
    if (path === "/api/payment-schedules/overdue" && method === "GET") return await p2OverdueSchedules(c);
    if (path === "/api/payment-schedules/payments" && method === "POST") return await p2RecordEventPayment(c);
    if (path === "/api/payment-schedules/allocations" && method === "POST") return await p2AllocatePayment(c);
    if (parts[0] === "api" && parts[1] === "payment-schedules" && parts[2] === "payments" && parts[3] && parts[4] === "void" && method === "POST") {
      return await p2VoidEventPayment(c, p2Id(parts[3], "payment"));
    }

    // Stock counts
    if (path === "/api/stock-counts/sheet" && method === "GET") return await p2StockCountSheet(c);
    if (path === "/api/stock-counts" && method === "GET") return await p2ListStockCounts(c);
    if (path === "/api/stock-counts" && method === "POST") return await p2SubmitStockCount(c);
    if (parts[0] === "api" && parts[1] === "stock-counts" && parts[2] && parts.length === 3 && method === "GET") {
      return p2Ok(c, { count: await p2StockCountView(c, p2Id(parts[2], "stock count")) });
    }
    if (parts[0] === "api" && parts[1] === "stock-counts" && parts[2] && parts[3] === "approve" && method === "POST") {
      return await p2ReviewStockCount(c, p2Id(parts[2], "stock count"), "approve");
    }
    if (parts[0] === "api" && parts[1] === "stock-counts" && parts[2] && parts[3] === "reject" && method === "POST") {
      return await p2ReviewStockCount(c, p2Id(parts[2], "stock count"), "reject");
    }

    return json({ error: "Not found." }, 404, request);
  } catch (err) {
    if (err instanceof P2Error) {
      return json({ error: err.message, code: err.code }, err.status, request);
    }
    throw err;
  }
}
