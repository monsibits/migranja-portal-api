// Recheck 1: refunds, overpayments and chosen-installment spillover. Only new sample records are created.
import fs from "node:fs";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { requirePreview } from "../test-target.mjs";
import { login, req } from "./phase4-preview-client.mjs";
requirePreview("e2e-refund-tests.mjs");

const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
fs.mkdirSync("/workspace/migranja-v2/e2e-fix/final", { recursive: true });
const out = { run, events: {}, contracts: {}, quotes: {}, payments: {}, schedules: {} };
const save = () => fs.writeFileSync("/workspace/migranja-v2/e2e-fix/final/refund-records.json", JSON.stringify(out, null, 2));
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
const owner = await login("owner");
const day = new Date(Date.UTC(2033, 0, 1) + (Math.floor(Date.now() / 1000) % 1500) * 86400000).toISOString().slice(0, 10);

async function setup(label) {
  const title = `SAMPLE e2e payment ${run} ${label}`;
  const ev = await req(owner, "POST", "/api/events", { date: day, client: title, title, type: "Other", venue: "Any", pax: 10, status: "Completed", test_run: run });
  assert.equal(ev.status, 201, JSON.stringify(ev.data));
  out.events[ev.data.event.id] = title;
  const ct = await req(owner, "POST", "/api/contracts", { client_name: title, event_id: ev.data.event.id, event_date: day, venue: "Any", total: 12000, deposit_due: 4000, terms: "SAMPLE" });
  assert.equal(ct.status, 201, JSON.stringify(ct.data));
  out.contracts[ct.data.contract.id] = title;
  const sched = await req(owner, "POST", "/api/payment-schedules", { contract_id: ct.data.contract.id, event_id: ev.data.event.id, uuid: crypto.randomUUID(), installments: [
    { kind: "deposit", due_date: day, amount: "3000.00" },
    { kind: "progress", due_date: new Date(Date.parse(day) + 7 * 86400000).toISOString().slice(0, 10), amount: "4000.00" },
    { kind: "balance", due_date: new Date(Date.parse(day) + 14 * 86400000).toISOString().slice(0, 10), amount: "5000.00" }
  ] });
  assert.equal(sched.status, 201, JSON.stringify(sched.data));
  save();
  const list = await req(owner, "GET", `/api/payment-schedules?contract_id=${ct.data.contract.id}`);
  const rows = (list.data.installments || []).slice().sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
  for (const r of rows) out.schedules[r.id] = run;
  save();
  return { event: ev.data.event, contract: ct.data.contract, rows };
}

const links = [];
async function pay(s, amount, kind = "balance", index = null, extra = {}) {
  const body = { client_name: s.contract.client_name, amount, kind, method: "cash", event_id: s.event.id, received_at: day, notes: run, ...extra };
  if (index !== null) body.schedule_id = s.rows[index].id;
  const r = await req(owner, "POST", "/api/payments", body);
  if (r.data?.payment?.id) { out.payments[r.data.payment.id] = run; save(); }
  return r;
}
async function client(s) {
  const l = await req(owner, "POST", "/api/client-links", { contract_id: s.contract.id, test_run: run });
  assert.equal(l.status, 201, "client link creation failed");
  links.push(l.data.link.id);
  return l.data.token;
}
async function check(s, token, expected, paid) {
  const ownerView = await req(owner, "GET", `/api/events/${s.event.id}/sheet`);
  assert.equal(ownerView.status, 200);
  const ownerRows = [...ownerView.data.payment_schedule].sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
  assert.deepEqual(ownerRows.map(r => r.paid_cents / 100), expected);
  const list = await req(owner, "GET", `/api/payment-schedules?contract_id=${s.contract.id}`);
  const ids = new Map(list.data.installments.map(r => [r.id, r]));
  assert.deepEqual(s.rows.map(r => {
    const row = ids.get(r.id);
    return row.status;
  }), expected.map((v, i) => v === 0 ? "unpaid" : v * 100 === s.rows[i].amount_cents ? "paid" : "partial"));
  if (token) {
    const c = await req(null, "POST", "/api/client/view", { token, test_run: run });
    assert.equal(c.status, 200);
    assert.deepEqual(c.data.document.schedule.map(r => r.paid), expected);
    assert.equal(c.data.document.balance.paid, paid);
  }
}
async function paymentCount(s) {
  const r = await req(owner, "GET", `/api/payments?event=${encodeURIComponent(s.event.id)}`);
  return r.data.payments.length;
}

try {
  await test("RC1-1: refunds reopen the latest installments first on Owner and client screens", async () => {
    const s = await setup("refund");
    const token = await client(s);
    let r = await pay(s, 12000);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    await check(s, token, [3000, 4000, 5000], 12000);
    r = await pay(s, 6000, "refund");
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.deepEqual(r.data.refund_allocations, [
      { schedule_id: s.rows[2].id, amount_cents: 500000 },
      { schedule_id: s.rows[1].id, amount_cents: 100000 }
    ]);
    await check(s, token, [3000, 3000, 0], 6000);
    r = await pay(s, 1000);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    await check(s, token, [3000, 4000, 0], 7000);
    r = await pay(s, 7000, "refund");
    assert.equal(r.status, 201, JSON.stringify(r.data));
    await check(s, token, [0, 0, 0], 0);
  });

  await test("RC1-2: a refund above the net amount received returns 400 and saves nothing", async () => {
    const s = await setup("excess refund");
    const token = await client(s);
    assert.equal((await pay(s, 2000)).status, 201);
    assert.equal((await pay(s, 500, "refund")).status, 201);
    for (const extra of [{}, { receipt_no: `SAMPLE-${run}-REFUND` }]) {
      const r = await pay(s, 1501, "refund", null, extra);
      assert.equal(r.status, 400, JSON.stringify(r.data));
      assert.match(r.data.error, /more than the net amount received/i);
    }
    const concurrent = await Promise.all([pay(s, 1000, "refund"), pay(s, 1000, "refund")]);
    assert.equal(concurrent.filter(r => r.status === 201).length, 1, JSON.stringify(concurrent.map(r => ({ status: r.status, data: r.data.error }))));
    assert.ok(concurrent.every(r => [201, 400, 409].includes(r.status)));
    assert.equal(await paymentCount(s), 3);
    await check(s, token, [500, 0, 0], 500);
  });

  await test("RC1-3: overpaying a fully paid contract returns a clear 400 and saves nothing", async () => {
    const s = await setup("overpayment");
    assert.equal((await pay(s, 12000)).status, 201);
    for (const [index, extra] of [[null, {}], [2, {}], [null, { receipt_no: `SAMPLE-${run}-OVER` }]]) {
      const r = await pay(s, 100, "balance", index, extra);
      assert.equal(r.status, 400, JSON.stringify(r.data));
      assert.match(r.data.error, /already fully paid/i);
    }
    assert.equal(await paymentCount(s), 1);
    const partial = await setup("partial overpayment");
    assert.equal((await pay(partial, 11000)).status, 201);
    const r = await pay(partial, 1001);
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.match(r.data.error, /remaining contract balance/i);
    assert.equal(await paymentCount(partial), 1);
  });

  await test("RC1-4: excess on a chosen installment carries to the next open installments", async () => {
    const s = await setup("spillover");
    let r = await pay(s, 10000, "balance", 1);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.warning, null);
    assert.equal(r.data.unallocated_cents, 0);
    assert.deepEqual(r.data.allocations, [
      { schedule_id: s.rows[1].id, amount_cents: 400000 },
      { schedule_id: s.rows[2].id, amount_cents: 500000 },
      { schedule_id: s.rows[0].id, amount_cents: 100000 }
    ]);
    await check(s, null, [1000, 4000, 5000], 10000);
    const t = await setup("forward spillover");
    r = await pay(t, 4000, "balance", 0);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    await check(t, null, [3000, 1000, 0], 4000);
  });
} finally {
  for (const id of links) await req(owner, "POST", `/api/client-links/${encodeURIComponent(id)}/revoke`, {});
}

console.log(`run ${run}`);
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
