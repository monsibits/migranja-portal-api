// Follow-up tests for the Phase 4 slice 1 findings: impossible dates, sample events,
// one low-stock rule, and overdue-payment links that highlight one installment.
// Created records are written to P4F_RECORDS so the preview cleanup can remove them by id.
import fs from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { browserArgs, requirePreview } from "../test-target.mjs";
import { API, ORIGIN, credentials, login, req } from "./phase4-preview-client.mjs";
requirePreview("phase4-followup-tests.mjs");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "/workspace/newyear-qa/node_modules/playwright");

const run = `p2qa-${Date.now()}-${Math.random().toString(16).slice(2, 6).padEnd(4, "0")}`;
const recordsFile = process.env.P4F_RECORDS || "/workspace/migranja-v2/phase4-slice2/followup-records.json";
const created = { run, events: {}, inventory_items: {} };
const save = () => fs.writeFileSync(recordsFile, JSON.stringify(created, null, 2));
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
const owner = await login("owner");
const admin = await login("admin");

const bad = ["2026-02-30", "2026-02-29", "2026-13-01", "2026-04-31", "2026-00-10"];
const datePaths = (d) => [
  `/api/oversight?week=${d}`,
  `/api/events?from=${d}`, `/api/events?to=${d}`,
  `/api/shifts?from=${d}`, `/api/shifts?to=${d}`,
  `/api/attendance?from=${d}`, `/api/attendance?to=${d}`,
  `/api/reports/pnl?from=${d}`, `/api/expenses?to=${d}`,
  `/api/event-mode/home?date=${d}`
];
await test("A1: impossible dates return 400 on week, from, to and date", async () => {
  for (const d of bad) for (const path of datePaths(d)) {
    const r = await req(owner, "GET", path);
    assert.equal(r.status, 400, `${path} returned ${r.status}`);
    assert.equal(r.data.kpis, undefined, `${path} returned dashboard data`);
  }
});
await test("A1: real dates, including a leap day, still return 200", async () => {
  for (const path of ["/api/oversight?week=2026-02-28", "/api/oversight?week=2028-02-29", "/api/events?from=2026-02-28&to=2028-02-29", "/api/event-mode/home?date=2028-02-29"]) {
    const r = await req(owner, "GET", path);
    assert.equal(r.status, 200, `${path} returned ${r.status}`);
  }
  const moved = await req(owner, "GET", "/api/oversight?week=2026-03-02");
  assert.equal(moved.status, 200);
});

const eventBody = (title, extra = {}) => ({ date: "2027-03-17", client: title, title, type: "Other", venue: "Any", pax: 10, status: "Completed", ...extra });
await test("A2: events created by a sample user or a preview test run are stored as sample", async () => {
  const a = await req(owner, "POST", "/api/events", eventBody(`SAMPLE followup ${run} owner`));
  assert.equal(a.status, 201, JSON.stringify(a.data));
  created.events[a.data.event.id] = a.data.event.title; save();
  assert.equal(a.data.event.is_sample, 1, "sample owner event was not marked sample");
  const b = await req(admin, "POST", "/api/events", eventBody(`SAMPLE followup ${run} test run`, { test_run: run }));
  assert.equal(b.status, 201, JSON.stringify(b.data));
  created.events[b.data.event.id] = b.data.event.title; save();
  assert.equal(b.data.event.is_sample, 1, "test run event was not marked sample");
  const badMarker = await req(owner, "POST", "/api/events", eventBody(`SAMPLE followup ${run} bad marker`, { test_run: "not-a-run" }));
  assert.equal(badMarker.status, 400);
  if (badMarker.data.event?.id) { created.events[badMarker.data.event.id] = badMarker.data.event.title; save(); }
});

const lowOf = (r) => r.data.kpis.find((k) => k.id === "low_stock").value;
await test("A3: oversight and the dashboard share one low-stock rule, reorder 0 is not tracked", async () => {
  const before = {
    oversight: lowOf(await req(owner, "GET", "/api/oversight")),
    dashboard: (await req(owner, "GET", "/api/dashboard")).data.kpis.lowStock,
    stock: (await req(owner, "GET", "/api/inventory/stock")).data.low.length
  };
  const zero = await req(owner, "POST", "/api/inventory/items", { name: `SAMPLE followup ${run} reorder zero`, category: "SAMPLE", unit: "pc", qty_on_hand: 0, reorder_level: 0, notes: run });
  assert.equal(zero.status, 201, JSON.stringify(zero.data));
  const zeroItem = zero.data.item || zero.data.inventory;
  created.inventory_items[zeroItem.id] = zeroItem.name; save();
  const afterZero = {
    oversight: lowOf(await req(owner, "GET", "/api/oversight")),
    dashboard: (await req(owner, "GET", "/api/dashboard")).data.kpis.lowStock,
    stock: (await req(owner, "GET", "/api/inventory/stock")).data
  };
  assert.equal(afterZero.oversight, before.oversight, "reorder 0 counted in oversight");
  assert.equal(afterZero.dashboard, before.dashboard, "reorder 0 counted on the dashboard");
  assert.ok(!afterZero.stock.low.some((x) => (x.item_id || x.id) === zeroItem.id), "reorder 0 listed as low stock");

  const low = await req(owner, "POST", "/api/inventory/items", { name: `SAMPLE followup ${run} low stock`, category: "SAMPLE", unit: "pc", qty_on_hand: 1, reorder_level: 2, notes: run });
  assert.equal(low.status, 201, JSON.stringify(low.data));
  const lowItem = low.data.item || low.data.inventory;
  created.inventory_items[lowItem.id] = lowItem.name; save();
  const afterLow = {
    oversight: lowOf(await req(owner, "GET", "/api/oversight")),
    dashboard: (await req(owner, "GET", "/api/dashboard")).data.kpis.lowStock,
    stock: (await req(owner, "GET", "/api/inventory/stock")).data.low
  };
  assert.equal(afterLow.oversight, before.oversight + 1, "tracked low item missing from oversight");
  assert.equal(afterLow.dashboard, before.dashboard + 1, "tracked low item missing from the dashboard");
  assert.equal(afterLow.oversight, afterLow.dashboard, "oversight and dashboard low-stock counts differ");
  assert.ok(afterLow.stock.some((x) => (x.item_id || x.id) === lowItem.id), "tracked low item missing from inventory low list");
  assert.ok(afterLow.stock.every((x) => Number(x.reorder_level) > 0), "inventory low list includes reorder 0");
});

await test("A4: overdue payment links name the installment", async () => {
  const r = await req(owner, "GET", "/api/oversight");
  const list = r.data.exceptions.overdue_payments;
  assert.ok(list.length, "no overdue payments to check");
  for (const x of list) assert.ok(x.href.includes(`payment=${encodeURIComponent(x.id)}`), `${x.href} does not name ${x.id}`);
});

const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
async function ownerPage() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.route("**/*", (route) => {
    const u = new URL(route.request().url());
    return [new URL(API).host, new URL(ORIGIN).host].includes(u.host) ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
  const c = credentials("owner");
  await page.fill('input[name="email"]', c.email);
  await page.fill('input[name="password"]', c.password);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
  return { context, page };
}
async function highlighted(page, id) {
  const sel = `[data-installment="${id}"]`;
  await page.waitForSelector(`${sel}.is-highlighted`, { timeout: 15000 });
  // The scroll into view is animated, so wait until the row has settled inside the viewport.
  await page.waitForFunction((q) => {
    const row = document.querySelector(q);
    if (!row) return false;
    const box = row.getBoundingClientRect();
    const key = `${Math.round(box.top)}`;
    const same = window.__lastTop === key;
    window.__lastTop = key;
    return same && box.bottom > 0 && box.top < window.innerHeight;
  }, sel, { timeout: 8000, polling: 250 }).catch(() => {});
  return page.$eval(sel, (row) => {
    const box = row.getBoundingClientRect();
    return { current: row.getAttribute("aria-current"), visible: box.bottom > 0 && box.top < window.innerHeight, highlighted: [...row.parentElement.querySelectorAll(".is-highlighted")].length };
  });
}
await test("A4: opening an overdue link highlights and shows that installment on the event sheet", async () => {
  const list = (await req(owner, "GET", "/api/oversight")).data.exceptions.overdue_payments.filter((x) => x.event_id);
  assert.ok(list.length, "no event-linked overdue payment");
  let target = null;
  for (const x of list) {
    if ((await req(owner, "GET", `/api/events/${x.event_id}/sheet`)).status === 200) { target = x; break; }
  }
  assert.ok(target, "no overdue payment links to an event that opens");
  for (const x of list) {
    if ((await req(owner, "GET", `/api/events/${x.event_id}/sheet`)).status === 404) assert.ok(!x.href.startsWith("#/events?"), `${x.href} points at a missing event`);
  }
  const { context, page } = await ownerPage();
  await page.goto(`${ORIGIN}/portal/${target.href}`, { waitUntil: "domcontentloaded" });
  const state = await highlighted(page, target.id);
  assert.equal(state.current, "true");
  assert.equal(state.highlighted, 1, "more than one installment highlighted");
  assert.ok(state.visible, "highlighted installment is not in view");
  await context.close();
});
await test("A4: a contract link with payment highlights that installment", async () => {
  const list = (await req(owner, "GET", "/api/oversight")).data.exceptions.overdue_payments;
  const contracts = (await req(owner, "GET", "/api/contracts")).data.contracts || [];
  let contractId = null, installment = null;
  for (const x of list) {
    for (const c of contracts) {
      if (!x.label.includes(c.number)) continue;
      const sched = await req(owner, "GET", `/api/payment-schedules?contract_id=${encodeURIComponent(c.id)}`);
      if ((sched.data.installments || []).some((s) => s.id === x.id)) { contractId = c.id; installment = x.id; break; }
    }
    if (contractId) break;
  }
  assert.ok(contractId, "no overdue installment tied to a contract");
  const { context, page } = await ownerPage();
  await page.goto(`${ORIGIN}/portal/#/sales?tab=contracts&contract=${encodeURIComponent(contractId)}&payment=${encodeURIComponent(installment)}`, { waitUntil: "domcontentloaded" });
  const state = await highlighted(page, installment);
  assert.equal(state.current, "true");
  assert.equal(state.highlighted, 1);
  assert.ok(state.visible, "highlighted installment is not in view");
  await context.close();
});
await browser.close();
save();
console.log(`run ${run}`);
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
