import fs from "node:fs";
import crypto from "node:crypto";
import target, { requirePreview } from "../test-target.mjs";
requirePreview("accounting-preview-tests.mjs");

const API = target.api;
const ORIGIN = target.site;
const PREVIEW_CREDENTIALS = process.env.PREVIEW_CREDENTIALS_FILE || (
  fs.existsSync(new URL("../../.sample-staff-preview", import.meta.url))
    ? new URL("../../.sample-staff-preview", import.meta.url)
    : "/workspace/migranja-portal-api/.sample-staff-preview"
);

const byEmail = {};
let lastEmail = "";
for (const line of fs.readFileSync(PREVIEW_CREDENTIALS, "utf8").split(/\r?\n/)) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { byEmail[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
const findCred = (pat) => {
  const email = Object.keys(byEmail).find((e) => pat.test(e));
  if (!email) throw new Error(`Missing preview credential matching ${pat}`);
  return { email, password: byEmail[email] };
};
const creds = {
  owner: findCred(/qa-owner/i),
  admin: findCred(/ana|admin/i)
};

async function login(role) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify(creds[role])
  });
  const d = await res.json();
  if (!res.ok) throw new Error(`login ${role} failed (${res.status}): ${JSON.stringify(d)}`);
  return d;
}

async function req(token, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("json") ? await res.json().catch(() => ({})) : await res.text();
  return { status: res.status, data, ct };
}
import assert from "node:assert/strict";

// Run without other tests writing to preview, because report totals are shared.
const uuid = () => crypto.randomUUID();
const suffix = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const run = `p2qa-${suffix}`;
const device = `${run}-accounting`;
console.log(`Accounting preview test_run=${run}`);
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.message}`); }
}
let owner, admin, event, day, shift, item, legacy, scheduled, expense;
const sales = {};
async function call(method, path, body, expected = [200, 201], token = owner?.token) {
  const r = await req(token, method, path, body);
  assert.ok(expected.includes(r.status), `${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
const cents = (n) => Math.round(Number(n) * 100);
async function snapshot() {
  const q = `?from=${day}&to=${day}`;
  const pnl = await call("GET", "/api/accounting/pnl" + q);
  const cf = await call("GET", "/api/accounting/cashflow" + q);
  const ep = await call("GET", `/api/accounting/event-profit/${event.id}`);
  const list = await call("GET", "/api/accounting/event-profit");
  return { pnl, cf, event: ep.event, listed: list.events.find((e) => e.event_id === event.id), other: list.pos_non_event };
}
function delta(a, b) {
  return {
    income: cents(b.pnl.income) - cents(a.pnl.income),
    expenses: cents(b.pnl.expenses) - cents(a.pnl.expenses),
    net: cents(b.pnl.net) - cents(a.pnl.net),
    cashIn: cents(b.cf.totals.in) - cents(a.cf.totals.in),
    cashOut: cents(b.cf.totals.out) - cents(a.cf.totals.out)
  };
}
async function listEventPayments() {
  return (await call("GET", `/api/payments?event=${event.id}`)).payments;
}
async function sell(channel) {
  const body = {
    uuid: uuid(), device_id: device, shift_id: shift.id, channel,
    ...(channel === "event" ? { event_id: event.id } : {}),
    lines: [{ item_id: item.id, qty: 1 }], payment: { method: "cash", tendered: "20.00" }, test_run: run
  };
  const first = await call("POST", "/api/pos/sales", body, [201]);
  const retry = await call("POST", "/api/pos/sales", body, [200]);
  assert.equal(retry.sale.id, first.sale.id);
  return first.sale;
}

try {
  owner = await login("owner");
  admin = await login("admin");
  day = (await call("GET", "/api/pos/reports/summary")).to;
  const date = new Date(Date.UTC(2040, 0, 1) + crypto.randomInt(0, 3650 * 5) * 86400000).toISOString().slice(0, 10);
  event = (await call("POST", "/api/events", {
    date, client: `${run} accounting client`, title: `SAMPLE · ${run} accounting`,
    type: "Other", pax: 20, venue: "Any", status: "Completed", fee: 1000, deposit: 0
  }, [201])).event;

  await test("V1 existing event payment, refund and expense reports", async () => {
    const a = await snapshot();
    legacy = (await call("POST", "/api/payments", {
      event_id: event.id, client_name: `${run} accounting client`, kind: "downpayment",
      amount: 400, method: "bank", received_at: day, notes: run
    }, [201])).payment;
    const refund = (await call("POST", "/api/payments", {
      event_id: event.id, client_name: `${run} accounting client`, kind: "refund",
      amount: 50, method: "bank", received_at: day, notes: run
    }, [201])).payment;
    expense = (await call("POST", "/api/expenses", {
      event_id: event.id, date: day, category: "other", amount: 70, method: "cash", payee: run, notes: run
    }, [201])).expense;
    const b = await snapshot();
    assert.deepEqual(delta(a, b), { income: 35000, expenses: 7000, net: 28000, cashIn: 40000, cashOut: 12000 });
    assert.equal(b.event.collected, 350);
    assert.equal(b.event.direct, 70);
    assert.equal(b.event.margin, 930);
    for (const d of b.cf.days) {
      assert.equal(typeof d.sampleIn, "number");
      assert.equal(typeof d.sampleOut, "number");
    }
    assert.match(legacy.receipt_no, /^MG-OR-S-/);
    assert.ok(refund.id);
  });

  await test("B19 scheduled event payment is recorded once", async () => {
    const a = await snapshot();
    const contract = (await call("POST", "/api/contracts", {
      client_name: `${run} accounting client`, event_id: event.id, total: 1000, deposit_due: 500, status: "signed"
    }, [201])).contract;
    const b0 = await snapshot();
    assert.deepEqual(delta(a, b0), { income: 0, expenses: 0, net: 0, cashIn: 0, cashOut: 0 });
    const body = { uuid: uuid(), contract_id: contract.id, amount: "200.00", method: "bank", test_run: run };
    scheduled = (await call("POST", "/api/payment-schedules/payments", body, [201])).payment;
    await call("POST", "/api/payment-schedules/payments", body, [200]);
    const b = await snapshot();
    assert.deepEqual(delta(b0, b), { income: 20000, expenses: 0, net: 20000, cashIn: 20000, cashOut: 0 });
    assert.equal(b.event.collected, 550);
  });

  await test("B19 POS sales and retries do not duplicate existing income", async () => {
    const a = await snapshot();
    const paymentsBefore = (await listEventPayments()).map((p) => p.id).sort();
    item = (await call("POST", "/api/pos/catalog", {
      uuid: uuid(), name: `${run} accounting item`, category: "food", price: "12.50", cost: "3.00", test_run: run
    }, [201])).item;
    shift = (await call("POST", "/api/pos/shifts/open", { uuid: uuid(), device_id: device, opening: "0.00", test_run: run })).shift;
    for (const channel of ["event", "expo", "walk-in"]) sales[channel] = await sell(channel);
    const b = await snapshot();
    assert.deepEqual(delta(a, b), { income: 3750, expenses: 0, net: 3750, cashIn: 3750, cashOut: 0 });
    assert.equal(b.pnl.event_payments_cents, a.pnl.event_payments_cents);
    assert.equal(b.pnl.pos_cents - a.pnl.pos_cents, 3750);
    assert.equal(b.pnl.income_cents, b.pnl.event_payments_cents + b.pnl.pos_cents);
    for (const e of [b.event, b.listed]) {
      assert.equal(e.collected, 562.50);
      assert.equal(e.pos_revenue_cents, 1250);
      assert.equal(e.balance, a.event.balance);
    }
    assert.equal(b.event.margin - a.event.margin, 9.50);
    assert.equal(b.other.expo_cents - a.other.expo_cents, 1250);
    assert.equal(b.other.walkin_cents - a.other.walkin_cents, 1250);
    assert.deepEqual((await listEventPayments()).map((p) => p.id).sort(), paymentsBefore);
  });

  await test("B19 voiding POS sale leaves existing event income unchanged", async () => {
    const a = await snapshot();
    await call("POST", `/api/pos/sales/${sales.event.id}/void`, { uuid: uuid(), reason: "Accounting test void", test_run: run });
    const b = await snapshot();
    assert.deepEqual(delta(a, b), { income: -1250, expenses: 0, net: -1250, cashIn: 0, cashOut: 1250 });
    assert.equal(b.event.collected, 550);
    assert.equal(b.event.pos_revenue_cents, 0);
  });

  await test("B19 voiding existing income leaves POS sales unchanged", async () => {
    const a = await snapshot();
    await call("POST", `/api/payments/${legacy.id}/void`, {});
    const b = await snapshot();
    assert.deepEqual(delta(a, b), { income: -40000, expenses: 0, net: -40000, cashIn: -40000, cashOut: 0 });
    assert.equal(b.pnl.pos_cents, a.pnl.pos_cents);
    assert.equal(b.event.collected, 150);
    await call("POST", `/api/payment-schedules/payments/${scheduled.id}/void`, { uuid: uuid(), reason: "Accounting test void", test_run: run });
    const c = await snapshot();
    assert.deepEqual(delta(b, c), { income: -20000, expenses: 0, net: -20000, cashIn: -20000, cashOut: 0 });
    assert.equal(c.pnl.pos_cents, a.pnl.pos_cents);
    assert.equal(c.event.collected, -50);
    assert.equal((await call("GET", "/api/pos/reports/reconciliation")).balanced, true);
  });

  await test("V1 accounting reports remain Owner-only", async () => {
    for (const path of ["/api/accounting/pnl", "/api/accounting/cashflow", "/api/accounting/event-profit", `/api/accounting/event-profit/${event.id}`]) {
      await call("GET", path, undefined, [403], admin.token);
    }
  });
} catch (e) {
  failed++;
  console.error("FAIL  setup:", e.message);
} finally {
  if (shift && owner) {
    try {
      const s = (await call("GET", `/api/pos/shifts/${shift.id}`)).shift;
      if (s.status === "open") await call("POST", `/api/pos/shifts/${shift.id}/close`, { uuid: uuid(), device_id: device, counted_cents: s.expected_cents, test_run: run });
    } catch (e) { failed++; console.error("FAIL  closing shift:", e.message); }
  }
  for (const u of [owner, admin]) if (u) await req(u.token, "POST", "/api/auth/logout", {}).catch(() => {});
}
console.log(`${passed}/${passed + failed} accounting preview tests passed (test_run=${run}).`);
if (failed) process.exit(1);
