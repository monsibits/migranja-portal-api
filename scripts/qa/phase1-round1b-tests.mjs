// QA round 1 part B regression checks (F7-F18 plus the two extra items). Preview only.
import target, { browserArgs, requirePreview } from "../test-target.mjs";
requirePreview("phase1-round1b-tests.mjs");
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
const TAG = "R1B-" + Date.now();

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
async function sync(token, ops, device = "qa-r1b-dev-staff") {
  return req("/api/sync", { method: "POST", token, body: { device_id: device, device_name: "SAMPLE R1B device", ops } });
}
const JPEG = fs.readFileSync(fileURLToPath(new URL("./fixtures/photo.jpg", import.meta.url))).toString("base64");

EV = (await getPreviewFixtures({ fresh: true, withRunSheet: true })).todayEventId;

// ---------------- API checks ----------------
await login("owner"); await login("admin"); await login("staff"); await login("staff2");

await test("F10", "Conflicts resolve by client change time; both changes audited", async () => {
  const run = await req(`/api/event-mode/events/${EV}/checklists`, { method: "POST", token: tokens.staff, body: { phase: "walkaround", template_id: "tpl-em-walkaround" } });
  assert.equal(run.status, 201, run.text);
  const item = run.json.checklist.items[0];
  const newer = new Date(Date.now() - 60_000).toISOString();
  const older = new Date(Date.now() - 600_000).toISOString();
  const b = await sync(tokens.staff2, [{ client_uuid: uuid(), entity: "checklist_item", created_at: newer, payload: { id: item.id, done: 1, changed_at: newer } }], "qa-r1b-dev-staff2");
  assert.equal(b.json.results[0].ok, true, b.text);
  const a = await sync(tokens.staff, [{ client_uuid: uuid(), entity: "checklist_item", created_at: older, payload: { id: item.id, done: 0, changed_at: older } }]);
  assert.equal(a.json.results[0].ok, true, a.text);
  const after = (await bundle()).checklists.flatMap((c) => c.items).find((i) => i.id === item.id);
  assert.equal(Number(after.done), 1, "older offline change overwrote the newer one");
  assert.equal(a.json.results[0].superseded, true, "older change not reported as superseded");
  // Future clock is clamped to server time, so a later real change still wins.
  const future = new Date(Date.now() + 3 * 3600_000).toISOString();
  const item2 = run.json.checklist.items[1];
  await sync(tokens.staff, [{ client_uuid: uuid(), entity: "checklist_item", payload: { id: item2.id, done: 1, changed_at: future } }]);
  await new Promise((r) => setTimeout(r, 1100));
  const later = new Date().toISOString();
  await sync(tokens.staff2, [{ client_uuid: uuid(), entity: "checklist_item", payload: { id: item2.id, done: 0, changed_at: later } }], "qa-r1b-dev-staff2");
  const after2 = (await bundle()).checklists.flatMap((c) => c.items).find((i) => i.id === item2.id);
  assert.equal(Number(after2.done), 0, "future client clock was not clamped");
  // Run sheet step conflict
  const step = await req(`/api/event-mode/events/${EV}/run-sheet`, { method: "POST", token: tokens.staff, body: { title: `SAMPLE ${TAG} conflict step`, time: "10:00" } });
  const sid = step.json.step.id;
  await sync(tokens.staff2, [{ client_uuid: uuid(), entity: "run_sheet_step", payload: { id: sid, status: "done", changed_at: newer } }], "qa-r1b-dev-staff2");
  await sync(tokens.staff, [{ client_uuid: uuid(), entity: "run_sheet_step", payload: { id: sid, status: "delayed", changed_at: older } }]);
  const st = (await bundle()).run_sheet.find((s) => s.id === sid);
  assert.equal(st.status, "done", "older run sheet change overwrote newer");
  return `item kept newer done=1 (older superseded), future clock clamped, run sheet kept newer done`;
});

let signedItem = null;
await test("F13", "Staff cannot upload a photo to a signed-off checklist item", async () => {
  const run = await req(`/api/event-mode/events/${EV}/checklists`, { method: "POST", token: tokens.staff, body: { phase: "turnover", template_id: "tpl-em-turnover" } });
  assert.equal(run.status, 201, run.text);
  const items = run.json.checklist.items;
  for (const it of items) {
    if (Number(it.requires_photo) === 1) {
      const up = await req("/api/attachments", { method: "POST", token: tokens.staff, body: { entity: "checklist_item", entity_id: it.id, event_id: EV, mime: "image/jpeg", data_base64: JPEG } });
      assert.equal(up.status, 201, up.text);
    }
    const t = await req(`/api/event-mode/checklist-items/${it.id}`, { method: "PATCH", token: tokens.staff, body: { done: 1 } });
    assert.equal(t.status, 200, t.text);
  }
  const so = await req(`/api/event-mode/checklists/${run.json.checklist.id}/sign-off`, { method: "POST", token: tokens.admin, body: {} });
  assert.equal(so.status, 200, so.text);
  signedItem = items[0];
  const staffUp = await req("/api/attachments", { method: "POST", token: tokens.staff, body: { entity: "checklist_item", entity_id: signedItem.id, event_id: EV, mime: "image/jpeg", data_base64: JPEG } });
  assert.equal(staffUp.status, 403, `staff upload got ${staffUp.status}`);
  const syncUp = await sync(tokens.staff, [{ client_uuid: uuid(), entity: "attachment", payload: { entity: "checklist_item", entity_id: signedItem.id, event_id: EV, mime: "image/jpeg", data_base64: JPEG } }]);
  assert.equal(syncUp.json.results[0].status, 403, syncUp.text);
  const adminUp = await req("/api/attachments", { method: "POST", token: tokens.admin, body: { entity: "checklist_item", entity_id: signedItem.id, event_id: EV, mime: "image/jpeg", data_base64: JPEG } });
  assert.equal(adminUp.status, 201, adminUp.text);
  return "staff 403 direct and via sync; admin still allowed";
});

await test("F14", "Photo-required tick syncs even when queued before its photo", async () => {
  const run = await req(`/api/event-mode/events/${EV}/checklists`, { method: "POST", token: tokens.staff, body: { phase: "turnover", template_id: "tpl-em-turnover" } });
  const it = run.json.checklist.items.find((i) => Number(i.requires_photo) === 1);
  assert.ok(it, "no photo-required item");
  const r = await sync(tokens.staff, [
    { client_uuid: uuid(), entity: "checklist_item", payload: { id: it.id, done: 1 } },
    { client_uuid: uuid(), entity: "attachment", payload: { entity: "checklist_item", entity_id: it.id, event_id: EV, mime: "image/jpeg", data_base64: JPEG } }
  ]);
  assert.ok(r.json.results.every((x) => x.ok), r.text);
  assert.equal(r.json.results[0].entity_id, it.id, "results not in request order");
  const after = (await bundle()).checklists.flatMap((c) => c.items).find((i) => i.id === it.id);
  assert.equal(Number(after.done), 1, "item stayed unticked");
  return "batch [tick, photo] -> both ok, item ticked";
});

await test("F15", "Device id stays bound to its user; Owner can reset", async () => {
  const dev = "qa-r1b-dev-bind-" + Date.now();
  const reg = (role) => req("/api/devices/register", { method: "POST", token: tokens[role], body: { device_id: dev, device_name: "SAMPLE R1B bind" } });
  assert.equal((await reg("staff")).status, 200);
  const other = await reg("staff2");
  assert.equal(other.status, 403, `staff2 re-register got ${other.status}`);
  const otherSync = await sync(tokens.staff2, [], dev);
  assert.equal(otherSync.status, 403, `staff2 sync got ${otherSync.status}`);
  assert.equal((await reg("staff")).status, 200);
  const list = async () => ((await req("/api/devices", { token: tokens.owner })).json.devices || []).find((d) => d.id === dev);
  const ownerRow = await list();
  assert.equal(ownerRow.user_id, "3f19e8c2-6a54-4b80-9d27-c1e5a0b84731", "device owner changed");
  assert.equal((await req(`/api/devices/${dev}/reset`, { method: "POST", token: tokens.staff, body: {} })).status, 403);
  assert.equal((await req(`/api/devices/${dev}/reset`, { method: "POST", token: tokens.admin, body: {} })).status, 403);
  assert.equal((await req(`/api/devices/${dev}/reset`, { method: "POST", token: tokens.owner, body: {} })).status, 200);
  assert.equal(await list(), undefined);
  assert.equal((await reg("staff2")).status, 200, "staff2 could not register after reset");
  assert.equal((await list()).user_id, "5b02d7a9-8e16-4f45-a3c8-9f6d12b4e078");
  return "other user 403; owner reset 200; staff/admin reset 403; re-register after reset ok";
});

await test("F16", "Server strips EXIF/GPS metadata from direct API uploads", async () => {
  const src = fs.readFileSync(fileURLToPath(new URL("./fixtures/exif-small.jpg", import.meta.url)));
  assert.ok(src.includes(Buffer.from("QACamModel")));
  const up = await req("/api/attachments", { method: "POST", token: tokens.staff, body: { entity: "event", entity_id: EV, event_id: EV, mime: "image/jpeg", filename: "r1b-exif.jpg", data_base64: src.toString("base64") } });
  assert.equal(up.status, 201, up.text);
  const f = await req(`/api/attachments/${up.json.attachment.id}/file`, { token: tokens.staff, raw: true });
  assert.equal(f.status, 200);
  assert.ok(!f.buf.includes(Buffer.from("QACamModel")) && !f.buf.includes(Buffer.from("Exif\0\0")), "EXIF retained");
  assert.ok(f.buf[0] === 0xff && f.buf[1] === 0xd8 && f.buf[f.buf.length - 2] === 0xff && f.buf[f.buf.length - 1] === 0xd9, "not a valid JPEG envelope");
  return `served ${f.buf.length} bytes without EXIF (source ${src.length})`;
});

await test("INC-PHOTO", "Photo queued for an offline-created incident attaches to that incident", async () => {
  const incUuid = uuid();
  const r = await sync(tokens.staff, [
    { client_uuid: uuid(), entity: "attachment", payload: { entity: "incident", entity_id: `client:${incUuid}`, event_id: EV, mime: "image/jpeg", data_base64: JPEG } },
    { client_uuid: incUuid, entity: "incident", payload: { event_id: EV, type: "guest", severity: "low", detail: `SAMPLE ${TAG} offline incident with photo` } }
  ]);
  assert.ok(r.json.results.every((x) => x.ok), r.text);
  const incId = r.json.results[1].entity_id;
  const b = await bundle();
  const inc = b.incidents.find((i) => i.id === incId);
  assert.equal((inc.attachments || []).length, 1, "photo not attached to incident");
  assert.ok(!b.attachments.some((a) => a.entity === "event" && a.id === inc.attachments[0].id));
  const missing = await sync(tokens.staff, [{ client_uuid: uuid(), entity: "attachment", payload: { entity: "incident", entity_id: `client:${uuid()}`, event_id: EV, mime: "image/jpeg", data_base64: JPEG } }]);
  assert.equal(missing.json.results[0].status, 409);
  return "photo stored before its incident in the batch still attached to the incident";
});

// ---------------- Browser checks ----------------
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: browserArgs });
async function newCtx(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, serviceWorkers: "allow", ...opts });
  const trace = [];
  ctx.on("request", (r) => {
    if (r.url().startsWith(API) && !["GET", "OPTIONS", "HEAD"].includes(r.method()) && !new URL(r.url()).pathname.startsWith("/api/auth/")) {
      let body = null; try { body = r.postDataJSON(); } catch {}
      trace.push({ method: r.method(), path: new URL(r.url()).pathname, body });
    }
  });
  ctx.on("response", async (r) => {
    if (r.url() === API + "/api/auth/login" && r.status() === 200) {
      try { const j = await r.json(); if (BROWSER_TRACE) fs.appendFileSync(BROWSER_TRACE, JSON.stringify({ path: "/api/auth/login", tokenHash: crypto.createHash("sha256").update(j.token).digest("hex") }) + "\n"); } catch {}
    }
  });
  ctx._trace = trace;
  return ctx;
}
function saveTrace(ctx) {
  if (BROWSER_TRACE) for (const t of ctx._trace) fs.appendFileSync(BROWSER_TRACE, JSON.stringify(t) + "\n");
  ctx._trace.length = 0;
}
async function uiLogin(page, role) {
  await page.goto(PORTAL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[name="email"]', { timeout: 20000 });
  await page.fill('input[name="email"]', EMAIL[role]);
  await page.fill('input[name="password"]', creds[EMAIL[role]]);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
}
async function goSection(page, section) {
  await page.evaluate((h) => { location.hash = h; }, `#/event-mode?event=${EV}&section=${section}`);
  await page.waitForTimeout(300);
  await page.waitForSelector("[data-em-sync-bar]", { timeout: 20000 });
  await page.waitForLoadState("networkidle").catch(() => {});
}
async function fillModal(page, value) {
  await page.waitForSelector(".mg-modal input, .mg-modal textarea", { timeout: 10000 });
  const field = page.locator(".mg-modal textarea, .mg-modal input").first();
  await field.fill(value);
  await page.click("[data-modal-ok]");
  await page.waitForSelector(".mg-modal", { state: "detached", timeout: 10000 }).catch(() => {});
}
async function waitSynced(page) {
  await page.waitForTimeout(800);
  await page.waitForLoadState("networkidle").catch(() => {});
}
const idbQueue = (page) => page.evaluate(async () => {
  const names = (await indexedDB.databases()).map((d) => d.name).filter((n) => n && n.startsWith("mg_event_mode_v2_"));
  const out = [];
  for (const name of names) {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const rows = await new Promise((res) => { const t = db.transaction("queue", "readonly").objectStore("queue").getAll(); t.onsuccess = () => res(t.result || []); });
    out.push(...rows.map((o) => ({ entity: o.entity, status: o.status || "pending", retries: o.retries, error: o.error })));
    db.close();
  }
  return out;
});

// Prepare data for UI: a walkaround run and an open incident on the test event.
const uiRun = await req(`/api/event-mode/events/${EV}/checklists`, { method: "POST", token: tokens.staff, body: { phase: "walkaround", template_id: "tpl-em-walkaround" } });
const uiRunId = uiRun.json.checklist.id;
const uiInc = await req("/api/incidents", { method: "POST", token: tokens.staff, body: { event_id: EV, type: "guest", severity: "low", detail: `SAMPLE ${TAG} resolve me` } });
const uiIncId = uiInc.json.incident.id;
if (!(await bundle()).run_sheet.length) await req(`/api/event-mode/events/${EV}/run-sheet/from-timeline`, { method: "POST", token: tokens.staff, body: {} });

{
  const ctx = await newCtx();
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await uiLogin(page, "staff");

  await test("F7", "Every one-field prompt saves its value (notes, resolution note, iPad name)", async () => {
    const note1 = `SAMPLE ${TAG} walkaround note`;
    await goSection(page, "walkaround");
    const runCard = page.locator(".em-run-card", { has: page.locator(`[data-cl-note]`) }).filter({ hasText: "" });
    const itemBtn = page.locator(`.em-run-card:has([data-signoff]), .em-run-card`).filter({ has: page.locator(`[data-cl-tick="${uiRun.json.checklist.items[0].id}"]`) }).locator("[data-cl-note]").first();
    await itemBtn.click();
    await fillModal(page, note1);
    await waitSynced(page);
    const note2 = `SAMPLE ${TAG} step note`;
    await goSection(page, "runsheet");
    await page.locator("[data-step-note]").first().click();
    await fillModal(page, note2);
    await waitSynced(page);
    const note3 = `SAMPLE ${TAG} resolution`;
    await goSection(page, "incidents");
    await page.locator(`[data-resolve-inc="${uiIncId}"]`).click();
    await fillModal(page, note3);
    await waitSynced(page);
    const devName = `SAMPLE R1B iPad ${TAG.slice(-4)}`;
    await page.locator("[data-em-rename-device]").click();
    await fillModal(page, devName);
    await waitSynced(page);
    const b = await bundle();
    const it = b.checklists.find((c) => c.id === uiRunId).items[0];
    assert.equal(it.notes, note1, `walkaround note saved as ${JSON.stringify(it.notes)}`);
    const step = b.run_sheet[0];
    assert.equal(step.notes, note2, `step note saved as ${JSON.stringify(step.notes)}`);
    const inc = b.incidents.find((i) => i.id === uiIncId);
    assert.equal(inc.resolution_notes, note3, `resolution note saved as ${JSON.stringify(inc.resolution_notes)}`);
    assert.equal(inc.status, "resolved");
    const shown = await page.locator("[data-em-sync-bar]").innerText();
    assert.ok(shown.includes(devName), `device name not shown: ${shown}`);
    return "walkaround note, step note, resolution note and iPad name saved";
  });

  await test("F7-V1", "v1 one-field decline prompt still sends the typed reason", async () => {
    // Shape check in the browser: a single-field modal resolves to an object keyed by field name.
    const shape = await page.evaluate(async () => {
      const m = await import("/assets/js/portal/modules.js");
      const p = m.openModal({ title: "t", input: { label: "Reason", name: "reason" } });
      await new Promise((r) => setTimeout(r, 100));
      document.querySelector(".mg-modal input").value = "abc";
      document.querySelector("[data-modal-ok]").click();
      return await p;
    });
    assert.deepEqual(shape, { reason: "abc" });
    const multi = await page.evaluate(async () => {
      const m = await import("/assets/js/portal/modules.js");
      const p = m.confirmAction("t", "m");
      await new Promise((r) => setTimeout(r, 100));
      document.querySelector("[data-modal-ok]").click();
      return await p;
    });
    assert.equal(multi, true);
    return "single input -> {reason}; confirm -> true";
  });

  await test("F18", "Tap targets >=44px, text >=15px, brief header, Closing last", async () => {
    await goSection(page, "walkaround");
    let brief = await page.evaluate(() => { const b = document.querySelector(".em-brief > summary"); return b ? Math.round(b.getBoundingClientRect().height) : null; });
    if (brief === null) {
      await page.evaluate(() => { location.hash = "#/event-mode?event=evt-em-today&section=runsheet"; });
      await page.waitForSelector("[data-em-sync-bar]", { timeout: 20000 });
      await page.waitForTimeout(800);
      brief = await page.evaluate(() => { const b = document.querySelector(".em-brief > summary"); return b ? Math.round(b.getBoundingClientRect().height) : null; });
      await goSection(page, "walkaround");
    }
    const m = await page.evaluate(() => {
      const cb = [...document.querySelectorAll('.em-check-toggle input[type="checkbox"]')].map((e) => e.getBoundingClientRect());
      const brief = document.querySelector(".em-brief > summary");
      const small = [...document.querySelectorAll("#main *")].filter((e) => e.children.length === 0 && (e.textContent || "").trim() && e.getClientRects().length)
        .map((e) => ({ t: e.textContent.trim().slice(0, 30), px: parseFloat(getComputedStyle(e).fontSize) })).filter((x) => x.px < 15);
      const opts = [...document.querySelectorAll("#cl-tpl option")].map((o) => o.textContent);
      return { cb: cb.map((r) => [Math.round(r.width), Math.round(r.height)]), brief: brief ? Math.round(brief.getBoundingClientRect().height) : null, small, opts };
    });
    assert.ok(m.cb.length && m.cb.every(([w, h]) => w >= 44 && h >= 44), `checkbox sizes ${JSON.stringify(m.cb.slice(0, 3))}`);
    assert.ok(brief !== null && brief >= 44, `brief header ${brief}px`);
    assert.equal(m.small.length, 0, `small text: ${JSON.stringify(m.small.slice(0, 5))}`);
    const closingIdx = m.opts.findIndex((o) => /closing/i.test(o));
    if (closingIdx >= 0) assert.equal(closingIdx, m.opts.length - 1, `template order ${m.opts.join(" | ")}`);
    return `checkboxes ${m.cb[0]}, brief ${brief}px, 0 text <15px, templates: ${m.opts.join(" | ")}`;
  });

  await test("F8", "Offline ticks, notes, run sheet, incidents and arrivals stay visible", async () => {
    await page.evaluate(() => document.querySelector("[data-em-download]").click());
    await page.waitForFunction(() => /Downloaded \d+ event/.test(document.querySelector(".mg-toast")?.textContent || ""), null, { timeout: 15000 });
    await ctx.setOffline(true);
    try {
      await goSection(page, "walkaround");
      const card = page.locator(".em-run-card").filter({ has: page.locator(`[data-cl-tick="${uiRun.json.checklist.items[0].id}"]`) });
      const boxes = card.locator("[data-cl-tick]:not(:disabled)");
      const n = await boxes.count();
      const targets = [];
      for (let i = 0; i < n && targets.length < 3; i++) if (!(await boxes.nth(i).isChecked())) targets.push(await boxes.nth(i).getAttribute("data-cl-tick"));
      assert.ok(targets.length >= 2, "need two unticked items");
      for (const id of targets) {
        await page.locator(`[data-cl-tick="${id}"]`).click();
        await page.waitForTimeout(700);
      }
      for (const id of targets) assert.equal(await page.locator(`[data-cl-tick="${id}"]`).isChecked(), true, `tick ${id} snapped back`);
      // note offline stays visible
      await page.locator(`[data-cl-note="${targets[0]}"]`).click();
      await fillModal(page, `SAMPLE ${TAG} offline note`);
      await page.waitForTimeout(700);
      assert.ok((await card.innerText()).includes(`SAMPLE ${TAG} offline note`), "offline note not shown");
      // run sheet status offline
      await goSection(page, "runsheet");
      const stepBtn = page.locator('[data-step-status="done"]').first();
      const stepId = await stepBtn.getAttribute("data-step-id");
      await stepBtn.click();
      await page.waitForTimeout(700);
      const chip = await page.locator(".em-step-card", { has: page.locator(`[data-step-id="${stepId}"]`) }).first().locator(".chip").first().innerText();
      assert.equal(chip.trim().toLowerCase(), "done", `run sheet status offline shows ${chip}`);
      // incident offline visible
      await goSection(page, "incidents");
      await page.fill('[data-add-incident] textarea[name="detail"]', `SAMPLE ${TAG} offline incident`);
      await page.click('[data-add-incident] button[type="submit"]');
      await page.waitForTimeout(900);
      assert.ok((await page.locator("#main").innerText()).includes(`SAMPLE ${TAG} offline incident`), "offline incident not shown");
      // arrival offline visible
      await goSection(page, "arrivals");
      await page.locator("details.portal-card:has([data-add-arrival]) > summary").first().click();
      await page.fill('[data-add-arrival] input[name="name"]', `SAMPLE ${TAG} offline arrival`);
      await page.click('[data-add-arrival] button[type="submit"]');
      await page.waitForTimeout(900);
      assert.ok((await page.locator("#main").innerText()).includes(`SAMPLE ${TAG} offline arrival`), "offline arrival not shown");
      const q = await idbQueue(page);
      return `${targets.length} offline ticks stayed ticked; offline note, run sheet status, incident and arrival visible; queue ${q.length}`;
    } finally {
      await ctx.setOffline(false);
    }
  });

  await test("F12", "Banner updates after automatic sync on reconnect", async () => {
    await page.waitForFunction(() => !(document.querySelector("[data-em-sync-status]")?.textContent || "").includes("waiting to sync"), null, { timeout: 20000 });
    const txt = await page.locator("[data-em-sync-bar]").innerText();
    assert.ok(!/offline/i.test(txt.split("\n")[0]) || /online/i.test(txt), txt);
    assert.ok(/online/i.test(txt), `banner: ${txt}`);
    return txt.replace(/\s+/g, " ").slice(0, 120);
  });

  await test("INC-PHOTO-UI", "Offline incident photo is queued against the new incident", async () => {
    await ctx.setOffline(true);
    try {
      await goSection(page, "incidents");
      await page.fill('[data-add-incident] textarea[name="detail"]', `SAMPLE ${TAG} offline incident photo`);
      await page.setInputFiles("#inc-photo", fileURLToPath(new URL("./fixtures/photo.jpg", import.meta.url)));
      await page.click('[data-add-incident] button[type="submit"]');
      await page.waitForTimeout(1500);
      const ops = await page.evaluate(async () => {
        const names = (await indexedDB.databases()).map((d) => d.name).filter((n) => n && n.startsWith("mg_event_mode_v2_"));
        const out = [];
        for (const name of names) {
          const db = await new Promise((res) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); });
          const rows = await new Promise((res) => { const t = db.transaction("queue", "readonly").objectStore("queue").getAll(); t.onsuccess = () => res(t.result || []); });
          out.push(...rows.map((o) => ({ entity: o.entity, uuid: o.client_uuid, target: o.payload?.entity, target_id: o.payload?.entity_id, detail: o.payload?.detail })));
          db.close();
        }
        return out;
      });
      const inc = ops.find((o) => o.entity === "incident" && o.detail === `SAMPLE ${TAG} offline incident photo`);
      const photo = ops.find((o) => o.entity === "attachment" && o.target === "incident" && o.target_id === `client:${inc?.uuid}`);
      assert.ok(inc && photo, `queued: ${JSON.stringify(ops)}`);
      const card = page.locator("article.portal-card", { hasText: `SAMPLE ${TAG} offline incident photo` }).first();
      assert.ok(await card.locator("img").count() >= 1, "offline incident photo not shown");
    } finally {
      await ctx.setOffline(false);
    }
    await page.waitForFunction(() => !(document.querySelector("[data-em-sync-status]")?.textContent || "").includes("waiting to sync"), null, { timeout: 25000 });
    const b = await bundle();
    const inc = b.incidents.find((i) => i.detail === `SAMPLE ${TAG} offline incident photo`);
    assert.ok(inc, "incident not synced");
    assert.equal((inc.attachments || []).length, 1, "photo not attached to incident after sync");
    return "photo queued against client incident id and attached to the incident after sync";
  });

  await test("F11", "Server-rejected offline change is marked failed, shown, and can be discarded", async () => {
    // Sign off a fresh turnover, then queue a staff edit offline.
    const run = await req(`/api/event-mode/events/${EV}/checklists`, { method: "POST", token: tokens.staff, body: { phase: "turnover", template_id: "tpl-em-turnover" } });
    const items = run.json.checklist.items;
    for (const it of items) {
      if (Number(it.requires_photo) === 1) await req("/api/attachments", { method: "POST", token: tokens.staff, body: { entity: "checklist_item", entity_id: it.id, event_id: EV, mime: "image/jpeg", data_base64: JPEG } });
      await req(`/api/event-mode/checklist-items/${it.id}`, { method: "PATCH", token: tokens.staff, body: { done: 1 } });
    }
    await req(`/api/event-mode/checklists/${run.json.checklist.id}/sign-off`, { method: "POST", token: tokens.admin, body: {} });
    await page.evaluate(async (itemId) => {
      const db = await import("/assets/js/portal/offline-db.js");
      const me = await (await import("/assets/js/portal/api.js")).api("/api/auth/me");
      await db.enqueueOp(me.user.id, "checklist_item", { id: itemId, note: "SAMPLE R1B rejected edit" });
    }, items[0].id);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForFunction(() => Boolean(document.querySelector("[data-em-failed]")), null, { timeout: 20000 });
    const q1 = await idbQueue(page);
    const failed = q1.filter((o) => o.status === "failed");
    assert.equal(failed.length, 1, JSON.stringify(q1));
    const banner = await page.locator("[data-em-sync-status]").innerText();
    assert.ok(!banner.includes("waiting"), `banner still waiting: ${banner}`);
    await page.locator("[data-em-discard]").first().click();
    await page.waitForSelector(".mg-modal [data-modal-ok]");
    await page.click(".mg-modal [data-modal-ok]");
    await page.waitForFunction(() => !document.querySelector("[data-em-failed]"), null, { timeout: 10000 });
    const q2 = await idbQueue(page);
    assert.equal(q2.length, 0, JSON.stringify(q2));
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(1500);
    assert.equal((await idbQueue(page)).length, 0, "discarded change came back");
    return "403 change marked failed, shown with Discard, removed, not retried";
  });

  await test("TURNOVER-CONFIRM", "Admin sign-off of an incomplete turnover warns with N/M done", async () => {
    const run = await req(`/api/event-mode/events/${EV}/checklists`, { method: "POST", token: tokens.staff, body: { phase: "turnover", template_id: "tpl-em-turnover" } });
    const items = run.json.checklist.items;
    const first = items.find((i) => Number(i.requires_photo) !== 1);
    await req(`/api/event-mode/checklist-items/${first.id}`, { method: "PATCH", token: tokens.staff, body: { done: 1 } });
    const actx = await newCtx();
    const ap = await actx.newPage();
    try {
      await uiLogin(ap, "admin");
      await goSection(ap, "turnover");
      await ap.locator(`[data-signoff="${run.json.checklist.id}"]`).click();
      await ap.waitForSelector(".mg-modal");
      const text = await ap.locator(".mg-modal").innerText();
      assert.ok(text.includes(`1/${items.length}`), `warning text: ${text}`);
      assert.ok(/incomplete/i.test(text), text);
      await ap.click("[data-modal-cancel]");
      await ap.waitForTimeout(500);
      const still = (await bundle()).checklists.find((c) => c.id === run.json.checklist.id);
      assert.ok(!still.signed_off_at, "cancel still signed off");
      await ap.locator(`[data-signoff="${run.json.checklist.id}"]`).click();
      await ap.waitForSelector(".mg-modal [data-modal-ok]");
      await ap.click(".mg-modal [data-modal-ok]");
      await ap.waitForTimeout(1200);
      const signed = (await bundle()).checklists.find((c) => c.id === run.json.checklist.id);
      assert.ok(signed.signed_off_at, "confirm did not sign off");
      return text.replace(/\s+/g, " ").slice(0, 140);
    } finally {
      saveTrace(actx);
      await actx.close();
    }
  });

  await test("F15-UI", "Owner Devices screen has a Reset button that resets a registration", async () => {
    assert.equal((await req("/api/devices/register", { method: "POST", token: tokens.staff, body: { device_id: "qa-r1b-dev-ui-reset", device_name: "SAMPLE R1B reset UI" } })).status, 200);
    const octx = await newCtx();
    const op = await octx.newPage();
    try {
      await uiLogin(op, "owner");
      await op.evaluate(() => { location.hash = "#/devices"; });
      await op.waitForSelector('[data-device-reset="qa-r1b-dev-ui-reset"]', { timeout: 15000 });
      await op.click('[data-device-reset="qa-r1b-dev-ui-reset"]');
      await op.waitForSelector(".mg-modal [data-modal-ok]");
      await op.click(".mg-modal [data-modal-ok]");
      await op.waitForSelector('[data-device-reset="qa-r1b-dev-ui-reset"]', { state: "detached", timeout: 15000 });
      const list = (await req("/api/devices", { token: tokens.owner })).json.devices;
      assert.ok(!list.some((d) => d.id === "qa-r1b-dev-ui-reset"));
      return "Reset button removed the registration";
    } finally {
      saveTrace(octx);
      await octx.close();
    }
  });
  saveTrace(ctx);
  await ctx.close();
}

{
  const ctx = await newCtx();
  const page = await ctx.newPage();
  await uiLogin(page, "staff");
  await page.evaluate(() => document.querySelector("[data-em-download]")?.click());
  await page.waitForTimeout(500);
  await page.evaluate(() => { location.hash = "#/event-mode"; });
  await page.waitForSelector("[data-em-download]", { timeout: 15000 });
  await page.click("[data-em-download]");
  await page.waitForFunction(() => /Downloaded \d+ event/.test(document.querySelector(".mg-toast")?.textContent || ""), null, { timeout: 15000 });
  await page.evaluate(async () => {
    const db = await import("/assets/js/portal/offline-db.js");
    const me = await (await import("/assets/js/portal/api.js")).api("/api/auth/me");
    window.__uid = me.user.id;
  });
  await ctx.setOffline(true);
  await test("F9", "Reopening /portal/ offline keeps the session and shows cached Event Mode", async () => {
    const p2 = await ctx.newPage();
    await p2.goto(PORTAL, { waitUntil: "domcontentloaded" });
    await p2.waitForTimeout(3000);
    const st = await p2.evaluate(() => ({ login: !document.querySelector("#login-screen")?.hidden, app: !document.querySelector("#app-screen")?.hidden, token: Boolean(localStorage.getItem("mg_portal_session")), text: document.body.innerText.replace(/\s+/g, " ").slice(0, 160) }));
    assert.equal(st.token, true, "token cleared offline");
    assert.equal(st.app, true, `app not shown: ${JSON.stringify(st)}`);
    await p2.evaluate(() => { location.hash = "#/event-mode"; });
    await p2.waitForTimeout(1500);
    const em = await p2.locator("#main").innerText();
    assert.ok(/Today & Tomorrow/i.test(em), em.slice(0, 200));
    await p2.close();
    return "offline reopen kept token and opened the app with cached events";
  });
  await test("F17", "Uncached /portal/ page offline shows the offline page", async () => {
    const p3 = await ctx.newPage();
    const r = await p3.goto(SITE + "/portal/not-cached-r1b", { waitUntil: "domcontentloaded" }).catch(() => null);
    await p3.waitForTimeout(500);
    const title = await p3.title();
    const text = await p3.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 120));
    await p3.close();
    assert.ok(/offline/i.test(title + text), `status ${r && r.status()} title ${title} text ${text}`);
    assert.ok(!/not found|not here/i.test(title), title);
    return `status ${r && r.status()} "${title}"`;
  });
  await ctx.setOffline(true).catch(() => {});
  saveTrace(ctx);
  await ctx.close();
}
await browser.close();
for (const t of Object.values(tokens)) await req("/api/auth/logout", { method: "POST", token: t, body: {} });

const failed = results.filter((r) => !r.pass);
console.log(`\nRound 1B Suite Summary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length) process.exit(1);
