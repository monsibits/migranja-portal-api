// QA round 2 low-priority UI regression checks. Preview only.
import target, { browserArgs, requirePreview } from "../test-target.mjs";
requirePreview("phase1-low-tests.mjs");
import fs from "node:fs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { getPreviewFixtures } from "./preview-fixtures.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright").catch(() => import("/workspace/newyear-qa/node_modules/playwright/index.mjs"));
const PREVIEW_CREDENTIALS = process.env.PREVIEW_CREDENTIALS_FILE || ((await import("node:fs")).existsSync(new URL("../../.sample-staff-preview", import.meta.url))
  ? new URL("../../.sample-staff-preview", import.meta.url)
  : "/workspace/migranja-portal-api/.sample-staff-preview");

const API = target.api;
const SITE = target.site;
const PORTAL = SITE + "/portal/";
const BROWSER_TRACE = process.env.BROWSER_TRACE_FILE || "";
let EV = "";
const TAG = "R2-" + Date.now();

const creds = {};
let lastEmail = "";
for (const line of fs.readFileSync(PREVIEW_CREDENTIALS, "utf8").split("\n")) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { creds[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
const EMAIL = { owner: "qa-owner@sample.invalid", admin: "ana.reyes@sample.invalid", staff: "carlo.mendoza@sample.invalid", staff2: "liza.navarro@sample.invalid" };

async function req(path, { method = "GET", token = "", body, raw = false } = {}) {
  const headers = { Origin: SITE };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (raw) return { status: res.status, buf: Buffer.from(await res.arrayBuffer()) };
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const tokens = {};
async function login(role) {
  const email = EMAIL[role];
  const r = await req("/api/auth/login", { method: "POST", body: { email, password: creds[email] } });
  assert.equal(r.status, 200, `login ${role}`);
  tokens[role] = r.json.token;
  return r.json;
}
const results = [];
async function test(id, name, fn) {
  try {
    const note = await fn();
    results.push({ id, pass: true });
    console.log(`PASS  ${id}  ${name}${note ? ` — ${note}` : ""}`);
  } catch (err) {
    results.push({ id, pass: false });
    console.log(`FAIL  ${id}  ${name} — ${err.message}`);
  }
}
const uuid = () => crypto.randomUUID();
const bundle = async (token = tokens.staff) => (await req(`/api/event-mode/event/${EV}`, { token })).json;
const ownerRun = Date.now();
async function sync(token, ops, device = "qa-r1b-dev-r2-" + ownerRun + (token === tokens.staff2 ? "-2" : "-1")) {
  return req("/api/sync", { method: "POST", token, body: { device_id: device, device_name: "SAMPLE R1B device", ops } });
}

const fixtures = await getPreviewFixtures({ fresh: true, withRunSheet: true });
EV = fixtures.todayEventId;
const me = await login("admin"); await login("staff");

const run = await req(`/api/event-mode/events/${EV}/checklists`, { method: "POST", token: tokens.staff, body: { phase: "walkaround", template_id: "tpl-em-walkaround" } });
assert.equal(run.status, 201, run.text);
const items = run.json.checklist.items;
const device = { device_id: "qa-r1b-dev-low-" + Date.now(), device_name: "SAMPLE R1B device" };
const created = await req("/api/incidents", { method: "POST", token: tokens.admin, body: { ...device, event_id: EV, type: "other", severity: "low", detail: "SAMPLE incident for resolution note" } });
let incidentId = created.json?.incident?.id;
if (!incidentId) {
  const u = uuid();
  const r = await req("/api/sync", { method: "POST", token: tokens.admin, body: { ...device, ops: [{ client_uuid: u, entity: "incident", created_at: new Date().toISOString(), payload: { event_id: EV, type: "other", severity: "low", detail: "SAMPLE incident for resolution note" } }] } });
  assert.equal(r.json?.results?.[0]?.ok, true, r.text);
  incidentId = r.json.results[0].entity_id;
}
assert.ok(incidentId);

const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, serviceWorkers: "allow" });
const errors = [];
ctx.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
try {
  const page = await ctx.newPage();
  await page.goto(PORTAL, { waitUntil: "domcontentloaded" });
  const email = "ana.reyes@sample.invalid";
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', creds[email]);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
  const open = async (section) => {
    await page.goto(PORTAL + `?test=${Date.now()}#/event-mode?event=${encodeURIComponent(EV)}&section=${section}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-em-section]", { timeout: 20000 });
  };

  await test("R2-6", "Incident card displays the saved resolution note as text", async () => {
    await open("incidents");
    await page.click(`[data-resolve-inc="${incidentId}"]`);
    const note = "SAMPLE replaced the faulty cable\n<b>Checked twice</b>";
    await page.fill('[name="resolution_notes"]', note);
    await page.getByRole("button", { name: "Mark resolved", exact: true }).last().click();
    const shown = page.locator(".em-resolution-note").filter({ hasText: "SAMPLE replaced the faulty cable" });
    await shown.waitFor({ state: "visible", timeout: 20000 });
    await page.waitForLoadState("networkidle").catch(() => {});
    const saved = (await bundle(tokens.admin)).incidents.find((i) => i.id === incidentId);
    assert.equal(saved.resolution_notes, note);
    await open("incidents");
    await shown.waitFor({ state: "visible", timeout: 20000 });
    assert.ok((await shown.textContent()).includes(note));
    assert.equal(await shown.locator("b").count(), 0);
    return "resolution saved through the form and shown as escaped text after reopening";
  });

  await test("R2-7", "Run sheet and arrival disclosure headers are at least 44px", async () => {
    const sizes = [];
    for (const viewport of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(viewport);
      for (const [section, label] of [["runsheet", "Add run sheet step"], ["arrivals", "Add expected arrival"]]) {
        await open(section);
        const summary = page.locator("summary").filter({ hasText: label });
        await summary.waitFor({ state: "visible" });
        const box = await summary.boundingBox();
        assert.ok(box && box.height >= 44, `${label}: ${box && box.height}`);
        await summary.click();
        assert.equal(await summary.evaluate((el) => el.parentElement.open), true);
        sizes.push(`${label} ${Math.round(box.height)}px`);
      }
    }
    return sizes.join(", ");
  });

  await test("R2-EXPIRED", "An expired offline change remains visible in the device's skipped list", async () => {
    const item = items[0];
    const at = new Date(Date.now() - 31 * 86400_000).toISOString();
    const u = uuid();
    const result = await page.evaluate(async ({ userId, u, at, itemId }) => {
      const db = await import("/assets/js/portal/offline-db.js");
      const { api } = await import("/assets/js/portal/api.js");
      await db.flushSyncQueue(userId, api);
      await db.enqueueOp(userId, "checklist_item", { id: itemId, done: 1, note: "SAMPLE expired device change", changed_at: at }, u);
      return api("/api/auth/me").then(async () => {
        const res = await db.flushSyncQueue(userId, api);
        return {
          res: (res.results || []).find((r) => r.client_uuid === u),
          expiredNow: res.expiredNow,
          pending: await db.getPendingCount(userId),
          failed: await db.getFailedOps(userId)
        };
      });
    }, { userId: me.user.id, u, at, itemId: item.id });
    assert.equal(result.res?.result?.skip_reason, "expired", JSON.stringify(result));
    assert.equal(result.expiredNow, 1);
    assert.equal(result.pending, 0);
    assert.equal(result.failed.length, 1);
    const saved = (await bundle(tokens.admin)).checklists.flatMap((c) => c.items).find((i) => i.id === item.id);
    assert.equal(Number(saved.done), 0);
    await open("incidents");
    const skipped = page.locator("[data-em-failed] [data-em-skipped]");
    await skipped.waitFor({ state: "visible", timeout: 20000 });
    assert.match(await skipped.innerText(), /older than 30 days and was not applied/);
    assert.match(await skipped.innerText(), /SAMPLE expired device change/);
    return "expired change not applied; persistent notice shown on the device without retrying";
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  for (const t of Object.values(tokens)) await req("/api/auth/logout", { method: "POST", token: t, body: {} });
}
const failed = results.filter((r) => !r.pass).length;
console.log(`Low-priority Suite Summary: ${results.length - failed}/${results.length} passed.`);
if (failed) process.exitCode = 1;
