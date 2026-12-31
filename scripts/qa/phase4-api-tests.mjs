// Owner oversight test. Export raw preview D1 rows first with the script printed by
// node scripts/qa/phase4-d1-export.mjs. Set P4_D1_SNAPSHOT to that result.
// P4_FIXTURE is optional and names the marked seeded records.
import fs from "node:fs";
import assert from "node:assert/strict";
import { requirePreview } from "../test-target.mjs";
import { login, req } from "./phase4-preview-client.mjs";
requirePreview("phase4-api-tests.mjs");

const snapshotFile = process.env.P4_D1_SNAPSHOT || "/workspace/migranja-v2/phase4/d1-snapshot.json";
const fixtureFile = process.env.P4_FIXTURE || "/workspace/migranja-v2/phase4/fixture.json";
const snapshot = JSON.parse(fs.readFileSync(snapshotFile, "utf8"));
assert.equal(snapshot.database, "preview");
const T = snapshot.tables;
for (const rows of Object.values(T)) assert.ok(rows.every((r) => r && typeof r === "object"), "incomplete D1 snapshot");
const fixture = fs.existsSync(fixtureFile) ? JSON.parse(fs.readFileSync(fixtureFile, "utf8")) : null;

const manila = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" });
function localDay(value) {
  if (!value) return null;
  const normalized = /(?:Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : value.replace(" ", "T") + (value.includes(" ") || value.includes("T") ? "Z" : "T00:00:00Z");
  const parts = Object.fromEntries(manila.formatToParts(new Date(normalized)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
const add = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
function monday(day) {
  let d = day;
  while (new Date(d + "T12:00:00Z").getUTCDay() !== 1) d = add(d, -1);
  return d;
}
const today = manila.format(new Date());
const demo = !T.settings.length || ["1", "true"].includes(T.settings[0].value);
const rows = (t) => T[t].filter((r) => demo || !r.is_sample);
const sum = (list, fn) => list.reduce((a, r) => a + fn(r), 0);
const rounded = (a, b) => b ? Math.round(a / b * 1000) / 10 : null;
const cents = (r) => r.amount_cents != null ? Number(r.amount_cents) : Math.round(Number(r.amount) * 100);

function expected(week) {
  const start = monday(week), end = add(start, 6);
  const inside = (d) => Boolean(d && d >= start && d <= end);
  const events = new Map(T.events.map((e) => [e.id, e]));
  const contracts = new Map(T.contracts.map((c) => [c.id, c]));
  const schedule = new Map(T.phase2_schedule.map((s) => [s.id, s]));
  const leads = rows("leads").filter((l) => inside(localDay(l.created_at)));
  const won = leads.filter((l) => l.status === "won").length;
  const payments = sum(rows("payments").filter((p) => p.voided_at == null && inside(p.received_at.slice(0, 10))), (p) => p.kind === "refund" ? -cents(p) : cents(p));
  const sales = rows("pos_sales").filter((p) => p.voided_at == null && inside(p.business_date));
  const pos = sum(sales, (p) => Number(p.total_cents));
  const unpaid = rows("payment_schedule").filter((s) => contracts.get(s.contract_id)?.status !== "cancelled" && events.get(s.event_id)?.status !== "Cancelled")
    .map((s) => ({ ...s, remaining: cents(s) - Number(schedule.get(s.id)?.paid_cents || 0) })).filter((s) => s.remaining > 0);
  const overdue = unpaid.filter((s) => s.due_date && s.due_date < today);
  const signed = new Set(T.signatures.map((s) => s.contract_id));
  const unsigned = rows("contracts").filter((c) => !["signed", "cancelled"].includes(c.status) && !signed.has(c.id))
    .map((c) => ({ ...c, day: events.get(c.event_id)?.date ?? c.event_date }));
  const checks = rows("checklists").filter((c) => events.has(c.event_id) && events.get(c.event_id).status !== "Cancelled");
  const phase = (c) => c.phase ?? c.kind;
  const finished = (c) => ["done", "inspected"].includes(c.status) || Boolean(c.signed_off_at);
  const weekChecks = checks.filter((c) => inside(events.get(c.event_id).date));
  const general = weekChecks.filter((c) => !["walkaround", "turnover"].includes(phase(c)));
  const walk = weekChecks.filter((c) => phase(c) === "walkaround");
  const turnover = weekChecks.filter((c) => phase(c) === "turnover");
  const low = rows("inventory_items").filter((i) => {
    const moves = T.inventory_moves.filter((m) => m.item_id === i.id);
    const qty = moves.length ? sum(moves, (m) => {
      if (m.signed_qty != null) return Number(m.signed_qty);
      if (["receive", "return", "adjust"].includes(m.kind)) return Number(m.qty);
      if (["issue", "damage", "loss"].includes(m.kind)) return -Number(m.qty);
      return 0;
    }) : Number(i.qty_on_hand);
    return i.reorder_level > 0 && qty <= i.reorder_level;
  });
  const attendance = rows("attendance").filter((a) => inside(a.date));
  const pct = (list) => ({ value: rounded(list.filter(finished).length, list.length), completed: list.filter(finished).length, total: list.length });
  return {
    start, end,
    kpis: {
      inquiries: { value: leads.length },
      bookings: { value: rows("events").filter((e) => e.status !== "Cancelled" && inside(localDay(e.created_at))).length },
      conversion: { value: rounded(won, leads.length), numerator: won },
      revenue: { value: (payments + pos) / 100, event_payments: payments / 100, pos_sales: pos / 100 },
      unpaid: { value: sum(unpaid, (s) => s.remaining) / 100, count: unpaid.length },
      overdue: { value: sum(overdue, (s) => s.remaining) / 100, count: overdue.length },
      upcoming_events: { value: rows("events").filter((e) => e.status !== "Cancelled" && inside(e.date) && e.date >= today).length },
      awaiting_signature: { value: unsigned.filter((c) => inside(c.day)).length },
      incidents: { value: rows("incidents").filter((i) => inside(localDay(i.created_at))).length },
      checklists: pct(general),
      walkarounds: pct(walk),
      turnovers: { value: turnover.filter((c) => c.signed_off_at).length, total: turnover.length },
      pos_sales: { value: pos / 100, count: sales.length },
      low_stock: { value: low.length },
      attendance: { value: attendance.length, staff: new Set(attendance.map((a) => a.staff_id)).size }
    },
    exceptions: {
      overdue_payments: overdue,
      open_incidents: rows("incidents").filter((i) => i.status === "open"),
      missed_checklists: checks.filter((c) => events.get(c.event_id).date < today && !finished(c)),
      unsigned_contracts: unsigned.filter((c) => c.day && c.day >= today)
    }
  };
}

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.message}`); }
}
const [owner, admin, staff] = await Promise.all(["owner", "admin", "staff"].map(login));
const base = monday(fixture?.week || today);
for (const [i, week] of [base, add(base, -7), add(base, 7)].entries()) {
  const r = await req(owner, "GET", `/api/oversight?week=${add(week, 6)}`);
  const ex = expected(week);
  await test(`Week ${week}: Owner gets Monday-Sunday Manila week`, () => {
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.timezone, "Asia/Manila");
    assert.equal(r.data.today, today);
    assert.deepEqual(r.data.week, { start: ex.start, end: ex.end, previous: add(ex.start, -7), next: add(ex.start, 7) });
    assert.equal(r.data.includes_sample, demo);
    assert.match(r.headers.get("cache-control") || "", /no-store/);
    assert.deepEqual(r.data.kpis.map((k) => k.id).sort(), Object.keys(ex.kpis).sort());
  });
  for (const [id, values] of Object.entries(ex.kpis)) {
    await test(`D1 ${week}: ${id} matches direct D1 records`, () => {
      const k = r.data.kpis?.find((x) => x.id === id);
      assert.ok(k, "missing KPI");
      assert.ok(k.definition, "missing definition");
      for (const [key, value] of Object.entries(values)) assert.deepEqual(k[key], value, `${id}.${key}`);
    });
  }
  if (i === 0) await test("D2: exceptions match D1 and link to their records", () => {
    for (const [group, records] of Object.entries(ex.exceptions)) {
      const actual = r.data.exceptions[group];
      assert.deepEqual(actual.map((x) => x.id).sort(), records.map((x) => x.id).sort(), group);
      for (const record of records) {
        const href = actual.find((x) => x.id === record.id).href;
        assert.ok(href.startsWith("#/"), href);
        const [route, query] = href.slice(2).split("?");
        const p = new URLSearchParams(query);
        if (group === "overdue_payments") {
          const linkedContract = T.contracts.find((c) => c.id === record.contract_id);
          const linkedEvent = record.event_id || linkedContract?.event_id;
          if (linkedEvent && T.events.some((e) => e.id === linkedEvent)) { assert.equal(route, "events"); assert.equal(p.get("sheet"), linkedEvent); assert.equal(p.get("payment"), record.id); }
          else if (record.contract_id) { assert.equal(route, "sales"); assert.equal(p.get("contract"), record.contract_id); assert.equal(p.get("payment"), record.id); }
          else assert.equal(p.get("payment"), record.id);
        } else if (group === "open_incidents") {
          assert.equal(route, "event-mode"); assert.equal(p.get("event"), record.event_id);
          assert.equal(p.get("section"), "incidents"); assert.equal(p.get("incident"), record.id);
        } else if (group === "missed_checklists") {
          assert.equal(p.get("checklist"), record.id);
          const ph = record.phase ?? record.kind;
          if (["walkaround", "turnover"].includes(ph)) { assert.equal(route, "event-mode"); assert.equal(p.get("event"), record.event_id); assert.equal(p.get("section"), ph); }
          else { assert.equal(route, "housekeeping"); assert.equal(p.get("tab"), "jobs"); }
        } else {
          assert.equal(route, "sales"); assert.equal(p.get("tab"), "contracts"); assert.equal(p.get("contract"), record.id);
        }
      }
    }
    if (fixture) {
      for (const [group, keys] of Object.entries({
        overdue_payments: ["overdue", "overdue-contract"],
        open_incidents: ["incident-open"],
        missed_checklists: ["missed-pre", "missed-walkaround", "missed-turnover"],
        unsigned_contracts: ["unsigned"]
      })) for (const key of keys) assert.ok(r.data.exceptions[group].some((x) => x.id === fixture.ids[key]), `seeded ${key} missing`);
      const all = new Set(Object.values(r.data.exceptions).flat().map((x) => x.id));
      for (const key of ["paid", "notdue", "incident-resolved", "missed-finished", "signed", "contract-cancelled"]) assert.ok(!all.has(fixture.ids[key]), `${key} should not be an exception`);
    }
  });
}
for (const [role, token] of [["admin", admin], ["staff", staff]]) {
  await test(`D3: ${role} gets 403 and no financial data`, async () => {
    const r = await req(token, "GET", `/api/oversight?week=${base}&role=owner`);
    assert.equal(r.status, 403);
    assert.deepEqual(Object.keys(r.data), ["error"]);
    assert.doesNotMatch(JSON.stringify(r.data), /₱|revenue|amount|kpis|unpaid/i);
  });
}
await test("D3: unauthenticated request is rejected", async () => {
  const r = await req(null, "GET", "/api/oversight");
  assert.equal(r.status, 401);
  assert.equal(r.data.kpis, undefined);
});
await test("Invalid week returns 400", async () => {
  assert.equal((await req(owner, "GET", "/api/oversight?week=invalid")).status, 400);
});
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
