// QA round 2 part A regression checks. Preview only.
import target, { browserArgs, requirePreview } from "../test-target.mjs";
requirePreview("phase1-round2-tests.mjs");
import fs from "node:fs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { getPreviewFixtures, manilaDate } from "./preview-fixtures.mjs";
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
await login("owner"); await login("staff"); await login("staff2");

const run = await req(`/api/event-mode/events/${EV}/checklists`, { method: "POST", token: tokens.staff, body: { phase: "walkaround", template_id: "tpl-em-walkaround" } });
assert.equal(run.status, 201, run.text);
const items = run.json.checklist.items;
const itemNow = async (id) => (await bundle()).checklists.flatMap((c) => c.items).find((i) => i.id === id);
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function change(role, id, done, at, note) {
  const r = await sync(tokens[role], [{ client_uuid: uuid(), entity: "checklist_item", created_at: at, payload: { id, done, note, changed_at: at } }]);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.results[0].ok, true, r.text);
  return r.json.results[0];
}

await test("R2-2", "Changes older than 30 days are skipped and audited as conflicts", async () => {
  const item = items[0];
  await change("staff2", item.id, 1, ago(3600_000), "SAMPLE recent change");
  const stale = ago(31 * 86400_000);
  const r = await change("staff", item.id, 0, stale, "SAMPLE stale change");
  assert.equal(r.superseded, true, JSON.stringify(r));
  const after = await itemNow(item.id);
  assert.equal(Number(after.done), 1);
  assert.equal(after.notes, "SAMPLE recent change");
  // An untouched item also rejects a stale change.
  const untouched = items[1];
  assert.equal((await change("staff", untouched.id, 1, stale, "SAMPLE stale untouched")).superseded, true);
  assert.equal(Number((await itemNow(untouched.id)).done), 0);
  // Other entity types.
  const b = await bundle();
  const step = b.run_sheet[0];
  const rs = await sync(tokens.staff, [{ client_uuid: uuid(), entity: "run_sheet_step", created_at: stale, payload: { id: step.id, status: "done" } }]);
  assert.equal(rs.json.results[0].superseded, true, rs.text);
  const audit = await req("/api/audit", { token: tokens.owner });
  assert.equal(audit.status, 200, audit.text);
  const text = JSON.stringify(audit.json);
  assert.ok(text.includes(item.id) && text.includes("conflict_skipped"), "stale conflict missing from audit log");
  const rows = [];
  const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { if (v.action) rows.push(v); Object.values(v).forEach(walk); } };
  walk(audit.json);
  const found = rows.find((a) => a.action === "conflict_skipped" && a.entity_id === item.id);
  assert.ok(found, "conflict_skipped entry not found");
  assert.ok(String(found.detail).includes(stale), found.detail);
  return "31-day-old changes skipped for existing and untouched items and run sheet; original time audited";
});

await test("R2-4", "A client clock one minute fast does not block the next real edit", async () => {
  const item = items[2];
  const before = Date.now();
  await change("staff2", item.id, 1, new Date(Date.now() + 60_000).toISOString(), "SAMPLE fast clock");
  const first = await itemNow(item.id);
  assert.equal(Number(first.done), 1);
  assert.ok(Date.parse(first.client_changed_at) >= before - 5000);
  assert.ok(Date.parse(first.client_changed_at) <= Date.now() + 1000, `stored future time ${first.client_changed_at}`);
  await sleep(1100);
  const second = await change("staff", item.id, 0, new Date().toISOString(), "SAMPLE later real edit");
  assert.equal(second.superseded, false, JSON.stringify(second));
  const after = await itemNow(item.id);
  assert.equal(Number(after.done), 0);
  assert.equal(after.notes, "SAMPLE later real edit");
  return "fast timestamp clamped to server receipt; edit one second later applied";
});

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
await test("R2-3", "Large and progressive JPEGs lose EXIF, GPS, XMP and other metadata", async () => {
  const notes = [];
  for (const [name, method] of [["r2-camera-large.jpg", "direct"], ["r2-camera-progressive.jpg", "sync"]]) {
    const src = fixture(name);
    assert.ok(src.length > 130_000);
    for (const marker of ["R2CameraModel", "R2XMPLocation", "R2IPTCLocation", "R2PrivateComment"]) assert.ok(src.includes(Buffer.from(marker)));
    const payload = { entity: "event", entity_id: EV, event_id: EV, mime: "image/jpeg", filename: name, data_base64: src.toString("base64") };
    let id;
    if (method === "direct") {
      const up = await req("/api/attachments", { method: "POST", token: tokens.staff, body: payload });
      assert.equal(up.status, 201, up.text);
      id = up.json.attachment.id;
    } else {
      const up = await sync(tokens.staff, [{ client_uuid: uuid(), entity: "attachment", payload }]);
      assert.equal(up.json.results[0].ok, true, up.text);
      id = up.json.results[0].entity_id;
    }
    const f = await req(`/api/attachments/${id}/file`, { token: tokens.staff, raw: true });
    assert.equal(f.status, 200);
    for (const marker of ["R2CameraModel", "R2CameraMake", "R2XMPLocation", "R2IPTCLocation", "R2PrivateComment", "R2BetweenScans", "R2TrailingMetadata", "Exif\0\0"]) {
      assert.ok(!f.buf.includes(Buffer.from(marker)), `${name} retained ${marker}`);
    }
    assert.equal(f.buf.readUInt16BE(0), 0xffd8);
    assert.equal(f.buf.readUInt16BE(f.buf.length - 2), 0xffd9);
    notes.push(`${name}: ${src.length} -> ${f.buf.length} bytes`);
  }
  return notes.join("; ");
});

await test("R2-3-reject", "Uploads whose metadata cannot be removed are rejected and not stored", async () => {
  const good = fixture("r2-camera-progressive.jpg");
  const truncated = good.subarray(0, Math.floor(good.length / 2));
  const badLength = Buffer.from(good);
  badLength[4] = 0xff; badLength[5] = 0xff;
  const before = (await bundle()).attachments.length;
  for (const bad of [truncated, badLength]) {
    const payload = { entity: "event", entity_id: EV, event_id: EV, mime: "image/jpeg", filename: "broken.jpg", data_base64: bad.toString("base64") };
    const up = await req("/api/attachments", { method: "POST", token: tokens.staff, body: payload });
    assert.ok(up.status >= 400 && up.status < 500, `direct ${up.status}: ${up.text}`);
    assert.match(up.json.error, /metadata/i);
    const sy = await sync(tokens.staff, [{ client_uuid: uuid(), entity: "attachment", payload }]);
    assert.equal(sy.json.results[0].ok, false, sy.text);
    assert.ok(sy.json.results[0].status >= 400 && sy.json.results[0].status < 500, sy.text);
  }
  assert.equal((await bundle()).attachments.length, before);
  return "truncated and malformed JPEGs rejected directly and through sync";
});

await test("SEED-DATES", "Event Mode home lists the today and tomorrow sample events", async () => {
  // The seed sets relative dates only when applied. Refresh the two permanent preview samples each run.
  for (const [id, query, offset] of [["evt-em-today", "Mendoza-Reyes Wedding", 0], ["evt-em-tomorrow", "Villa Clara Year-End Dinner", 1]]) {
    const list = await req(`/api/events?q=${encodeURIComponent(query)}`, { token: tokens.owner });
    assert.equal(list.status, 200, list.text);
    const event = (list.json.events || []).find((e) => e.id === id);
    assert.ok(event, `${id} not found`);
    assert.equal(Number(event.is_sample), 1, `${id} is not sample data`);
    const date = manilaDate(offset);
    if (event.date !== date) {
      const moved = await req(`/api/events/${id}`, { method: "PATCH", token: tokens.owner, body: { date } });
      assert.equal(moved.status, 200, moved.text);
    }
  }
  const r = await req("/api/event-mode/home", { token: tokens.staff });
  assert.equal(r.status, 200);
  const today = r.json.events.find((e) => e.id === "evt-em-today");
  const tomorrow = r.json.events.find((e) => e.id === "evt-em-tomorrow");
  assert.equal(today?.date, r.json.today);
  assert.equal(tomorrow?.date, r.json.tomorrow);
  return `${today.date} and ${tomorrow.date}`;
});

const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
async function signedIn() {
  const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, serviceWorkers: "allow" });
  const errors = [];
  const watch = (p) => p.on("pageerror", (e) => errors.push(e.message));
  ctx.on("page", watch);
  const page = await ctx.newPage();
  await page.goto(PORTAL, { waitUntil: "domcontentloaded" });
  await page.fill('input[name="email"]', EMAIL.staff);
  await page.fill('input[name="password"]', creds[EMAIL.staff]);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 20000 });
  return { ctx, page, errors };
}

try {
  await test("R2-1", "Offline reopen recovers current data when connection returns, without reloading", async () => {
    const { ctx, page, errors } = await signedIn();
    try {
      await ctx.setOffline(true);
      await page.close();
      const p = await ctx.newPage();
      await p.goto(PORTAL, { waitUntil: "domcontentloaded" });
      await p.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
      await p.waitForFunction(() => /You are offline/.test(document.querySelector("#main")?.innerText || ""), null, { timeout: 20000 });
      await p.evaluate(() => { window.__sameDocument = true; });
      let verified = false, loaded = 0;
      p.on("response", (r) => {
        if (r.url() === API + "/api/auth/me" && r.status() === 200) verified = true;
        if (r.url().startsWith(API + "/api/") && !r.url().includes("/api/auth/") && r.status() === 200) loaded += 1;
      });
      await ctx.setOffline(false);
      await p.waitForFunction(() => {
        const text = document.querySelector("#main")?.innerText || "";
        return text.trim() && !/You are offline/.test(text);
      }, null, { timeout: 20000 });
      await p.waitForLoadState("networkidle").catch(() => {});
      assert.equal(await p.evaluate(() => window.__sameDocument), true, "page reloaded");
      assert.equal(verified, true, "session was not rechecked");
      assert.ok(loaded > 0, "data was not reloaded");
      assert.deepEqual(errors, []);
      return "offline view cleared, session verified and data reloaded in the same page; no page errors";
    } finally { await ctx.close(); }
  });

  await test("R2-1-401", "Offline reopen goes to sign-in if the session was revoked before reconnecting", async () => {
    const { ctx, page, errors } = await signedIn();
    try {
      const token = await page.evaluate(() => JSON.parse(localStorage.getItem("mg_portal_session") || "null")?.token);
      assert.ok(token);
      await ctx.setOffline(true);
      await page.close();
      const p = await ctx.newPage();
      await p.goto(PORTAL, { waitUntil: "domcontentloaded" });
      await p.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
      await p.waitForSelector("[data-offline-view]", { timeout: 20000 });
      const out = await req("/api/auth/logout", { method: "POST", token, body: {} });
      assert.equal(out.status, 200, out.text);
      assert.equal((await req("/api/auth/me", { token })).status, 401, "session was not revoked");
      await ctx.setOffline(false);
      await p.waitForSelector("#login-screen:not([hidden]) input[name=\"email\"]", { timeout: 20000 });
      const state = await p.evaluate(() => ({
        token: localStorage.getItem("mg_portal_session"),
        cached: localStorage.getItem("mg_portal_cached_user"),
        appHidden: document.querySelector("#app-screen").hidden
      }));
      assert.equal(state.token, null);
      assert.equal(state.cached, null);
      assert.equal(state.appHidden, true);
      assert.deepEqual(errors, []);
      return "401 cleared the session and showed sign-in";
    } finally { await ctx.close(); }
  });

  await test("F17-R2", "Uncached portal navigation shows offline page with DevTools offline and network down", async () => {
    const { ctx, page, errors } = await signedIn();
    try {
      const resultsText = [];
      {
        const p = await ctx.newPage();
        const cdp = await ctx.newCDPSession(p);
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        const r = await p.goto(SITE + `/portal/r2-cdp-uncached-${Date.now()}`, { waitUntil: "load" }).catch(() => null);
        const title = await p.title();
        assert.equal(title, "Offline | Mi Granja Events", `DevTools offline: ${r?.status()} ${title}`);
        resultsText.push("DevTools offline");
        await p.close();
      }
      {
        await ctx.setOffline(true);
        const p = await ctx.newPage();
        await p.goto(SITE + `/portal/r2-network-uncached-${Date.now()}`, { waitUntil: "load" }).catch(() => null);
        assert.equal(await p.title(), "Offline | Mi Granja Events");
        resultsText.push("network down");
        await ctx.setOffline(false);
        await p.close();
      }
      // Service worker reports online, but fetching the navigation fails.
      const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
      await sw.evaluate(() => {
        self.__originalFetch = self.fetch;
        self.fetch = (input, init) => String(input.url || input).includes("/portal/r2-fetch-failure") ? Promise.reject(new TypeError("Failed to fetch")) : self.__originalFetch(input, init);
      });
      try {
        const p = await ctx.newPage();
        await p.goto(SITE + "/portal/r2-fetch-failure", { waitUntil: "load" }).catch(() => null);
        assert.equal(await p.title(), "Offline | Mi Granja Events");
        resultsText.push("fetch failure while reporting online");
        await p.close();
      } finally {
        await sw.evaluate(() => { self.fetch = self.__originalFetch; }).catch(() => {});
      }
      assert.deepEqual(errors, []);
      return resultsText.join(", ");
    } finally { await ctx.close(); }
  });
} finally {
  await browser.close();
  for (const t of Object.values(tokens)) await req("/api/auth/logout", { method: "POST", token: t, body: {} });
}
const failed = results.filter((r) => !r.pass);
console.log(`\nRound 2 Suite Summary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length) process.exit(1);
