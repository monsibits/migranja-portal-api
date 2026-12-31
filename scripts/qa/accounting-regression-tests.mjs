// Offline accounting regression tests. Uses only an in-memory SQLite database.
import { requirePreview } from "../test-target.mjs";
requirePreview("accounting-regression-tests.mjs");
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const current = read("../../src/ops.js");
const slice = (s, start, end) => {
  const a = s.indexOf(start), b = s.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `Could not find ${start}`);
  return s.slice(a, b);
};
const day = "2026-12-30";
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e}`); }
}

function database({ migrated = true } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(read("./fixtures/accounting-schema.sql"));
  if (migrated) db.exec(read("../../migrations/0008_phase2_pos.sql"));
  const insert = (table, row) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    const full = { ...row };
    for (const c of cols) {
      if (full[c.name] !== undefined) continue;
      if (c.notnull && c.dflt_value === null) full[c.name] = /INT|REAL/i.test(c.type) ? 0 : "x";
    }
    const keys = Object.keys(full);
    db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => full[k]));
  };
  return { db, insert };
}

function load(source, db, demo = true) {
  const listBy = async (env, request, sql, params = []) => db.prepare(sql).all(...params).map((r) => ({ ...r }));
  const ctx = vm.createContext({
    URL, Date, Number, Math, Object, String, Set, Map, Array, JSON,
    todayISO: () => day,
    getDemoMode: async () => demo,
    listBy,
    pesosFromCents: (n) => Number(n) / 100,
    json: (body, status) => ({ body: JSON.parse(JSON.stringify(body)), status })
  });
  const helpers = slice(current, "function periodParams(request)", "async function pnlReport");
  // The extracted sections run as a classic script, so remove top-level exports.
  const script = helpers + "\n" + slice(current, "function withPesos(", "function stripMoneyFields(") + "\n" + source;
  vm.runInContext(script.replace(/^export (?=(?:async )?function\b)/gm, ""), ctx);
  const env = { DB: { prepare(sql) { return { bind(...args) { return { first: async () => { const r = db.prepare(sql).get(...args); return r ? { ...r } : null; } }; } }; } } };
  const user = { id: "owner", role: "owner" };
  return async (name, query = `from=${day}&to=${day}`) => {
    const request = { url: `https://migranja-portal-preview.migranja-events.workers.dev/api/accounting/${name}?${query}` };
    let r;
    if (name === "pnl") r = await ctx.pnlReport(env, request, user);
    else if (name === "cashflow") r = await ctx.cashflowReport(env, request, user);
    else if (name === "event-profit") r = await ctx.eventProfitList(env, request, user);
    else if (name.startsWith("event-profit/")) r = await ctx.eventProfitOne(env, request, user, name.split("/")[1]);
    assert.equal(r.status, 200);
    return r.body;
  };
}
const nowSource = slice(current, "async function pnlReport", "async function listHrStaff");
const oldSource = read("./fixtures/accounting-before-phase2.js");

function baseline(insert) {
  insert("events", { id: "ev", date: day, status: "Confirmed", fee: 1000, contract_total: 1000, is_sample: 1 });
  insert("events", { id: "ev-real", date: day, status: "Confirmed", fee: 700, is_sample: 0 });
  const pay = (id, o) => insert("payments", { id, receipt_no: id, event_id: "ev", kind: "downpayment", method: "cash", received_at: day, created_at: day, is_sample: 1, ...o });
  pay("p1", { amount: 400, amount_cents: 40000 });
  pay("p2", { amount: 100, amount_cents: 10000, kind: "refund" });
  pay("p3", { amount: 900, amount_cents: 90000, voided_at: day });
  pay("p4", { amount: 200, amount_cents: 20000, event_id: "ev-real", is_sample: 0 });
  pay("p5", { amount: 800, amount_cents: 80000, received_at: "2026-12-29" });
  insert("expenses", { id: "e1", date: day, category: "food", amount: 50, amount_cents: 5000, event_id: "ev", is_sample: 1 });
  insert("expenses", { id: "e2", date: day, category: "food", amount: 20, amount_cents: 2000, event_id: "ev-real", is_sample: 0 });
  insert("expenses", { id: "e3", date: day, category: "food", amount: 300, amount_cents: 30000, event_id: "ev", voided_at: day, is_sample: 1 });
  insert("petty_cash", { id: "pc1", date: day, kind: "in", amount: 30, amount_cents: 3000, reason: "top up", is_sample: 1 });
  insert("petty_cash", { id: "pc2", date: day, kind: "out", amount: 10, amount_cents: 1000, reason: "supplies", is_sample: 0 });
  insert("users", { id: "staff", email: "staff@example.invalid", name: "Staff", role: "staff" });
  insert("staff_profiles", { user_id: "staff", daily_rate: 60, is_sample: 1 });
  insert("shifts", { id: "sh", date: day, staff_id: "staff", start: "09:00", end: "17:00", role: "staff", event_id: "ev", is_sample: 1 });
  insert("payroll_periods", { id: "pp", start_date: day, end_date: day, status: "paid", is_sample: 1 });
  insert("payroll_lines", { id: "pl", period_id: "pp", user_id: "staff", gross: 60, is_sample: 1 });
}
function sale(insert, id, channel, total, cost = 0, event = channel === "event" ? "ev" : null, sample = 1) {
  insert("pos_sales", {
    id, receipt_no: id, shift_id: "s", device_id: "d", user_id: "owner", channel, event_id: event,
    subtotal_cents: total, discount_cents: 0, total_cents: total, cost_cents: cost,
    business_date: day, created_at: day + "T01:00:00.000Z", is_sample: sample
  });
  insert("pos_ledger", { id: "sale-" + id, source_type: "pos_sale", source_id: id, kind: "payment", shift_id: "s", method: "cash", amount_cents: total, business_date: day, is_sample: sample });
}
function compareSubset(oldValue, newValue, path = "") {
  if (Array.isArray(oldValue)) {
    assert.equal(newValue.length, oldValue.length, path);
    oldValue.forEach((v, i) => compareSubset(v, newValue[i], `${path}[${i}]`));
  } else if (oldValue && typeof oldValue === "object") {
    for (const k of Object.keys(oldValue)) compareSubset(oldValue[k], newValue?.[k], `${path}.${k}`);
  } else assert.deepEqual(newValue, oldValue, path);
}
const reports = ["pnl", "cashflow", "event-profit", "event-profit/ev", "event-profit/ev-real"];

for (const demo of [true, false]) {
  await test(`V1 accounting reports unchanged without POS (demo ${demo ? "on" : "off"})`, async () => {
    const { db, insert } = database();
    baseline(insert);
    const before = load(oldSource, db, demo), after = load(nowSource, db, demo);
    for (const r of reports) compareSubset(await before(r), await after(r), r);
    db.close();
  });
}
await test("V1 accounting reports work before the Phase 2 migration", async () => {
  const { db, insert } = database({ migrated: false });
  baseline(insert);
  const before = load(oldSource, db, true), after = load(nowSource, db, true);
  for (const r of reports) compareSubset(await before(r), await after(r), r);
  db.close();
});
await test("V1 accounting known totals and refunds", async () => {
  const { db, insert } = database();
  baseline(insert);
  const get = load(nowSource, db, true);
  const p = await get("pnl");
  assert.equal(p.income, 500);
  assert.equal(p.expenses, 130);
  assert.equal(p.net, 370);
  const c = await get("cashflow");
  assert.deepEqual([c.totals.in, c.totals.out, c.totals.net], [630, 240, 390]);
  const e = (await get("event-profit/ev")).event;
  assert.deepEqual([e.direct, e.labor, e.collected, e.margin], [50, 60, 1100, 890]);
  db.close();
});
await test("B19 POS sales are counted once alongside existing event income", async () => {
  const { db, insert } = database();
  baseline(insert);
  const get = load(nowSource, db, true);
  const p0 = await get("pnl"), c0 = await get("cashflow"), e0 = (await get("event-profit/ev")).event, l0 = await get("event-profit");
  sale(insert, "s1", "event", 12345, 2000);
  sale(insert, "s2", "expo", 5000, 1000);
  sale(insert, "s3", "walk-in", 2555, 500);
  // An event-payment ledger entry mirrors an existing payment and must not be added again.
  insert("pos_ledger", { id: "evpay-p1", source_type: "event_payment", source_id: "p1", kind: "payment", method: "cash", amount_cents: 40000, business_date: day, is_sample: 1 });
  const p1 = await get("pnl"), c1 = await get("cashflow"), e1 = (await get("event-profit/ev")).event, l1 = await get("event-profit");
  assert.equal(p1.income_cents - p0.income_cents, 19900);
  assert.equal(p1.event_payments_cents, p0.event_payments_cents);
  assert.equal(c1.totals.in_cents - c0.totals.in_cents, 19900);
  assert.equal(c1.totals.net_cents - c0.totals.net_cents, 19900);
  assert.equal(Math.round((e1.collected - e0.collected) * 100), 12345);
  assert.equal(Math.round((e1.margin - e0.margin) * 100), 10345);
  assert.equal(l1.pos_non_event.expo_cents - l0.pos_non_event.expo_cents, 5000);
  assert.equal(l1.pos_non_event.walkin_cents - l0.pos_non_event.walkin_cents, 2555);
  assert.equal((await get("event-profit/ev-real")).event.pos_revenue_cents, 0);

  db.prepare("UPDATE pos_sales SET voided_at=? WHERE id='s1'").run(day + "T02:00:00.000Z");
  insert("pos_ledger", { id: "void-s1", source_type: "pos_sale", source_id: "s1", kind: "reversal", shift_id: "s", method: "cash", amount_cents: -12345, business_date: day, is_sample: 1 });
  const p2 = await get("pnl"), c2 = await get("cashflow"), e2 = (await get("event-profit/ev")).event;
  assert.equal(p2.income_cents - p0.income_cents, 7555);
  assert.equal(c2.totals.net_cents - c0.totals.net_cents, 7555);
  assert.equal(e2.collected, e0.collected);
  assert.equal(e2.margin, e0.margin);
  db.close();
});
await test("Demo mode off hides sample POS sales", async () => {
  const { db, insert } = database();
  baseline(insert);
  const get = load(nowSource, db, false);
  const p0 = await get("pnl"), c0 = await get("cashflow");
  sale(insert, "hidden", "expo", 9999);
  sale(insert, "shown", "expo", 1111, 0, null, 0);
  assert.equal((await get("pnl")).income_cents - p0.income_cents, 1111);
  assert.equal((await get("cashflow")).totals.net_cents - c0.totals.net_cents, 1111);
  db.close();
});
await test("Fractional centavo event payments and expenses keep exact precision", async () => {
  const { db, insert } = database();
  insert("payments", { id: "f1", receipt_no: "f1", kind: "balance", amount: 10, amount_cents: 1010, received_at: day, is_sample: 1 });
  insert("expenses", { id: "f2", date: day, category: "food", amount: 3, amount_cents: 335, is_sample: 1 });
  const get = load(nowSource, db, true);
  const p = await get("pnl");
  assert.deepEqual([p.income, p.expenses, p.net], [10.10, 3.35, 6.75]);
  db.close();
});

console.log(`${passed}/${passed + failed} accounting regression tests passed.`);
if (failed) process.exit(1);
