// E2E-3: recording a payment allocates it in the same step.
import fs from "node:fs";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { requirePreview } from "../test-target.mjs";
import { login, req } from "./phase4-preview-client.mjs";
requirePreview("e2e-payment-tests.mjs");

const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const out = { run, events: {}, contracts: {}, quotes: {}, payments: {}, schedules: {} };
const save = () => fs.writeFileSync("/workspace/migranja-v2/e2e-fix/payment-records.json", JSON.stringify(out, null, 2));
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
    { kind: "deposit", due_date: day, amount: "4000.00" },
    { kind: "balance", due_date: new Date(Date.parse(day) + 7 * 86400000).toISOString().slice(0, 10), amount: "8000.00" }
  ] });
  assert.equal(sched.status, 201, JSON.stringify(sched.data));
  save();
  const list = await req(owner, "GET", `/api/payment-schedules?contract_id=${ct.data.contract.id}`);
  const rows = (list.data.installments || []).slice().sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
  for (const r of rows) out.schedules[r.id] = run;
  save();
  return { event: ev.data.event, contract: ct.data.contract, rows };
}

await test("E2E-3: a recorded payment is allocated to the oldest due installment", async () => {
  const s = await setup("oldest");
  const pay = await req(owner, "POST", "/api/payments", { client_name: s.contract.client_name, amount: 4000, kind: "downpayment", method: "cash", event_id: s.event.id, contract_id: s.contract.id, received_at: day });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  out.payments[pay.data.payment.id] = run; save();
  assert.equal(pay.data.warning, null);
  assert.equal(pay.data.allocations.length, 1);
  assert.equal(pay.data.allocations[0].schedule_id, s.rows[0].id);
  const after = await req(owner, "GET", `/api/payment-schedules?contract_id=${s.contract.id}`);
  const deposit = after.data.installments.find((x) => x.id === s.rows[0].id);
  assert.equal(deposit.paid_cents, 400000);
  assert.equal(deposit.status, "paid");
  assert.equal(deposit.overdue, false);
});

await test("E2E-3: a chosen installment receives the payment", async () => {
  const s = await setup("chosen");
  const balance = s.rows[1];
  const pay = await req(owner, "POST", "/api/payments", { client_name: s.contract.client_name, amount: 1000, kind: "balance", method: "cash", event_id: s.event.id, contract_id: s.contract.id, schedule_id: balance.id, received_at: day });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  out.payments[pay.data.payment.id] = run; save();
  assert.equal(pay.data.allocations[0].schedule_id, balance.id);
  const after = await req(owner, "GET", `/api/payment-schedules?contract_id=${s.contract.id}`);
  assert.equal(after.data.installments.find((x) => x.id === balance.id).paid_cents, 100000);
  assert.equal(after.data.installments.find((x) => x.id === s.rows[0].id).paid_cents, 0);
});

await test("E2E-3: a payment with no installment is saved with a warning", async () => {
  const title = `SAMPLE e2e payment ${run} none`;
  const ev = await req(owner, "POST", "/api/events", { date: day, client: title, title, type: "Other", venue: "Any", pax: 10, status: "Completed", test_run: run });
  assert.equal(ev.status, 201, JSON.stringify(ev.data));
  out.events[ev.data.event.id] = title; save();
  const pay = await req(owner, "POST", "/api/payments", { client_name: title, amount: 500, kind: "downpayment", method: "cash", event_id: ev.data.event.id, received_at: day });
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  out.payments[pay.data.payment.id] = run; save();
  assert.match(pay.data.warning || "", /not allocated/);
  assert.equal(pay.data.allocations.length, 0);
});

console.log(`run ${run}`);
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
