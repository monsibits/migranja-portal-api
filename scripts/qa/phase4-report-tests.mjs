// Phase 4 slice 2 post-event report tests. Export independent preview rows first with
// node scripts/qa/phase4-report-d1-export.mjs.
import fs from "node:fs";
import assert from "node:assert/strict";
import { requirePreview } from "../test-target.mjs";
import { API, ORIGIN, login, req } from "./phase4-preview-client.mjs";
import { qaRateHeaders } from "./qa-rate-key.mjs";
requirePreview("phase4-report-tests.mjs");

const dir = "/workspace/migranja-v2/phase4-slice2";
const fixtureFile = process.env.P4R_FIXTURE || `${dir}/report-records.json`;
const fixture = JSON.parse(fs.readFileSync(fixtureFile, "utf8"));
const snapshot = JSON.parse(fs.readFileSync(process.env.P4R_SNAPSHOT || `${dir}/report-snapshot.json`, "utf8"));
assert.equal(snapshot.database, "preview");
assert.equal(snapshot.event_id, fixture.event_id);
const T = snapshot.tables;
const id = fixture.event_id;
const path = `/api/post-event-report/${encodeURIComponent(id)}`;
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
const tokens = { owner: await login("owner"), admin: await login("admin"), staff: await login("staff") };
async function csv(token, p = path) {
  const r = await fetch(`${API}${p}?format=csv`, { headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...qaRateHeaders() } });
  return { status: r.status, text: await r.text(), cache: r.headers.get("cache-control") };
}
const financePattern = /"finances"|"payments_cents"|"refunds_cents"|"pos_total_cents"|"profit_cents"|Finances \(PHP\)|Event profit|₱/;

await test("D7: Owner report matches an independent recompute from D1", async () => {
  const r = await req(tokens.owner, "GET", path);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.headers.get("cache-control"), "no-store");
  const x = r.data.report;
  assert.equal(x.timezone, "Asia/Manila");
  assert.equal(x.event.id, id);
  assert.equal(x.event.date, T.events[0].date);
  assert.deepEqual([x.run_sheet.total, x.run_sheet.completed], [T.run_sheet_steps.length, T.run_sheet_steps.filter((s) => s.status === "done").length]);

  const done = (c) => ["done", "inspected", "completed"].includes(c.status) || Boolean(c.signed_off_at);
  const kind = (c) => c.phase ?? c.kind;
  for (const [name, list] of Object.entries({
    checklists: T.checklists.filter((c) => !["walkaround", "turnover"].includes(kind(c))),
    walkarounds: T.checklists.filter((c) => kind(c) === "walkaround")
  })) assert.deepEqual([x[name].total, x[name].completed], [list.length, list.filter(done).length], name);
  const turns = T.checklists.filter((c) => kind(c) === "turnover");
  assert.deepEqual([x.turnovers.total, x.turnovers.completed], [turns.length, turns.filter((c) => c.signed_off_at).length]);
  for (const c of [...x.checklists.items, ...x.walkarounds.items, ...x.turnovers.items]) {
    const items = T.checklist_items.filter((i) => i.checklist_id === c.id);
    assert.deepEqual([c.items_total, c.items_done], [items.length, items.filter((i) => Number(i.done) === 1).length]);
  }
  const resolved = T.incidents.filter((i) => ["resolved", "closed"].includes(i.status)).length;
  assert.deepEqual([x.incidents.open_count, x.incidents.resolved_count], [T.incidents.length - resolved, resolved]);
  assert.deepEqual([x.arrivals.total, x.arrivals.completed], [T.event_arrivals.length, T.event_arrivals.filter((a) => a.arrived_at).length]);
  assert.equal(x.photos.count, T.attachments.filter((a) => a.mime.startsWith("image/")).length);
  assert.equal(x.signatures.count, T.signatures.length + T.checklists.filter((c) => c.signed_off_at).length);
  assert.equal(x.signatures.contracts.length, T.contracts.length);
  for (const c of T.contracts) {
    const expected = c.status === "cancelled" ? "Cancelled" : c.status === "signed" || T.signatures.some((s) => s.contract_id === c.id) ? "Signed" : "Awaiting signature";
    assert.equal(x.signatures.contracts.find((y) => y.id === c.id).signature_status, expected);
  }
  assert.equal(x.staff.total, T.shifts.length);
  for (const s of T.shifts) {
    const times = T.attendance.filter((a) => a.staff_id === s.staff_id && a.date === s.date && a.time_in).map((a) => a.time_in).sort();
    const expected = !times.length ? "not_clocked_in" : times[0] > s.start ? "late" : "on_time";
    assert.equal(x.staff.items.find((a) => a.id === s.id).attendance.status, expected);
  }
  const incomplete = T.checklists.some((c) => !done(c)) || T.incidents.length > resolved;
  assert.equal(x.status, incomplete ? "Incomplete" : "Complete");

  const sum = (list, fn) => list.reduce((n, row) => n + Number(fn(row) || 0), 0);
  const pay = T.payments.filter((p) => !p.voided_at);
  const cents = (p) => p.amount_cents ?? Math.round(Number(p.amount) * 100);
  const sales = T.pos_sales.filter((p) => !p.voided_at && p.channel === "event");
  const payments = sum(pay.filter((p) => p.kind !== "refund"), cents);
  const refunds = sum(pay.filter((p) => p.kind === "refund"), cents);
  const pos = sum(sales, (p) => p.total_cents);
  const contract = Math.round(Number(T.events[0].contract_total ?? T.events[0].fee ?? 0) * 100);
  const f = x.finances;
  assert.deepEqual(f.payments.concat(f.refunds).map((p) => p.id).sort(), pay.map((p) => p.id).sort());
  assert.deepEqual(f.pos_sales.map((p) => p.id).sort(), sales.map((p) => p.id).sort());
  assert.equal(f.payments_cents, payments);
  assert.equal(f.refunds_cents, refunds);
  assert.equal(f.net_payments_cents, payments - refunds);
  assert.equal(f.pos_count, sales.length);
  assert.equal(f.pos_total_cents, pos);
  assert.equal(f.profit.balance_cents, contract - payments + refunds);
  const profit = contract - Math.round(sum(T.expenses.filter((e) => !e.voided_at), (e) => e.amount) * 100)
    - Math.round(sum(T.labor, (l) => l.labor) * 100) + pos - sum(sales, (p) => p.cost_cents);
  assert.equal(f.profit.profit_cents, profit);
  const accounting = await req(tokens.owner, "GET", `/api/accounting/event-profit/${encodeURIComponent(id)}`);
  assert.equal(accounting.status, 200);
  assert.equal(f.profit.profit_cents, Math.round(accounting.data.event.margin * 100));
  assert.equal(f.profit.balance_cents, Math.round(accounting.data.event.balance * 100));
});

await test("D7: Owner CSV contains the same financial figures", async () => {
  const r = await csv(tokens.owner);
  assert.equal(r.status, 200);
  assert.equal(r.cache, "no-store");
  const x = (await req(tokens.owner, "GET", path)).data.report;
  assert.ok(r.text.includes(`Finances (PHP),Payments,${(x.finances.payments_cents / 100).toFixed(2)},`));
  assert.ok(r.text.includes(`Finances (PHP),POS sales,${(x.finances.pos_total_cents / 100).toFixed(2)},`));
  assert.equal(r.text.split("\n").find((line) => line.startsWith("Finances (PHP),Event profit,")), `Finances (PHP),Event profit,${(x.finances.profit.profit_cents / 100).toFixed(2)},`);
  for (const p of T.pos_sales.filter((p) => p.voided_at || p.channel !== "event")) {
    assert.ok(!r.text.includes({"p2qa-1798689451537-f86c-pos1": "SAMPLE-POS-105", "p2qa-1798689451537-f86c-pos2": "SAMPLE-POS-106", "p2qa-1798689451537-f86c-pos3": "SAMPLE-POS-107"}[p.id] + ","), `excluded sale ${p.id} exported`);
  }
});

await test("D7: Admin and assigned Staff get operational reports and CSV without money", async () => {
  const owner = (await req(tokens.owner, "GET", path)).data.report;
  for (const role of ["admin", "staff"]) {
    const r = await req(tokens[role], "GET", `${path}?role=owner`);
    assert.equal(r.status, 200, `${role}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.report.finances, undefined);
    assert.doesNotMatch(JSON.stringify(r.data), financePattern);
    assert.deepEqual(r.data.report.run_sheet, owner.run_sheet);
    const c = await csv(tokens[role], `${path}`);
    assert.equal(c.status, 200);
    assert.doesNotMatch(c.text, financePattern);
    assert.ok(c.text.includes("Run sheet,Completed,"));
    if (role === "staff") assert.equal(r.data.report.feedback, undefined);
  }
});

await test("D7: Staff cannot open another event's report; signed-out requests are rejected", async () => {
  const all = (await req(tokens.owner, "GET", "/api/post-event-report")).data.events;
  const mine = (await req(tokens.staff, "GET", "/api/post-event-report")).data.events;
  const mineIds = new Set(mine.map((e) => e.id));
  assert.ok(mineIds.has(id));
  const other = all.find((e) => !mineIds.has(e.id));
  assert.ok(other, "no unassigned event available");
  const p = `/api/post-event-report/${encodeURIComponent(other.id)}`;
  assert.equal((await req(tokens.staff, "GET", p)).status, 403);
  const c = await csv(tokens.staff, p);
  assert.equal(c.status, 403);
  assert.doesNotMatch(c.text, financePattern);
  assert.equal((await req(null, "GET", path)).status, 401);
  assert.equal((await csv(null)).status, 401);
});

await test("D7: Owner and Admin share one internal feedback record; Staff cannot save or see it", async () => {
  fixture.records.post_event_feedback = [id];
  fs.writeFileSync(fixtureFile, JSON.stringify(fixture, null, 2));
  assert.equal((await req(tokens.staff, "PUT", `${path}/feedback`, { note: "SAMPLE staff", rating: 3 })).status, 403);
  assert.equal((await req(tokens.admin, "PUT", `${path}/feedback`, { note: "SAMPLE admin feedback", rating: 4, test_run: fixture.run })).status, 200);
  assert.equal((await req(tokens.owner, "PUT", `${path}/feedback`, { note: "SAMPLE confidential feedback", rating: 5 })).status, 200);
  assert.equal((await req(tokens.owner, "PUT", `${path}/feedback`, { note: "SAMPLE bad", rating: 6 })).status, 400);
  const admin = (await req(tokens.admin, "GET", path)).data.report;
  assert.equal(admin.feedback.note, "SAMPLE confidential feedback");
  assert.equal(admin.feedback.rating, 5);
  assert.doesNotMatch(JSON.stringify((await req(tokens.staff, "GET", path)).data), /confidential feedback/);
  assert.doesNotMatch((await csv(tokens.staff)).text, /confidential feedback/);
});

await test("Fix round: last feedback editor, date error text and oversight role checks", async () => {
  const names = {};
  for (const role of ["admin", "owner"]) {
    assert.equal((await req(tokens[role], "PUT", `${path}/feedback`, { note: "SAMPLE confidential feedback", rating: 5 })).status, 200);
    const f = (await req(tokens.owner, "GET", path)).data.report.feedback;
    assert.ok(f.saved_by, `${role} not shown as editor`);
    names[role] = f.saved_by;
  }
  assert.notEqual(names.admin, names.owner);

  for (const date of ["2026-02-30", "not-a-date"]) {
    const r = await req(tokens.owner, "POST", "/api/event-staff", { event_id: id, staff_id: "3f19e8c2-6a54-4b80-9d27-c1e5a0b84731", role: "Server", date, call_time: "09:00", end_time: "10:00" });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.equal(r.data.error, "Please enter a valid date.");
    const edit = await req(tokens.owner, "PATCH", `/api/event-staff/${encodeURIComponent(fixture.records.shifts[0])}`, { date });
    assert.equal(edit.status, 400, JSON.stringify(edit.data));
    assert.equal(edit.data.error, "Please enter a valid date.");
  }
  for (const role of ["admin", "staff"]) {
    for (const q of ["", "?week=2026-02-30", "?week=2026-12-28", "?from=bad"]) {
      const r = await req(tokens[role], "GET", `/api/oversight${q}`);
      assert.equal(r.status, 403, `${role} /api/oversight${q}: ${r.status}`);
      assert.equal(r.data.kpis, undefined);
    }
  }
  assert.equal((await req(tokens.owner, "GET", "/api/oversight?week=2026-02-30")).status, 400);
  assert.equal((await req(null, "GET", "/api/oversight")).status, 401);
});

await test("D7: operational download for offline use contains no money, even for the Owner", async () => {
  const r = await req(tokens.owner, "GET", `${path}?operational=1`);
  assert.equal(r.status, 200);
  assert.equal(r.data.report.finances, undefined);
  assert.doesNotMatch(JSON.stringify(r.data), financePattern);
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
