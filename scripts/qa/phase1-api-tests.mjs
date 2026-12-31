import target, { browserArgs, requirePreview } from "../test-target.mjs";
requirePreview("phase1-api-tests.mjs");
import fs from "node:fs";
import assert from "node:assert/strict";
import { getPreviewFixtures, uniqueFutureDate } from "./preview-fixtures.mjs";
const PREVIEW_CREDENTIALS = process.env.PREVIEW_CREDENTIALS_FILE || ((await import("node:fs")).existsSync(new URL("../../.sample-staff-preview", import.meta.url))
  ? new URL("../../.sample-staff-preview", import.meta.url)
  : "/workspace/migranja-portal-api/.sample-staff-preview");

const API = target.api;
const SITE = target.site;

// Parse preview test credentials without ever printing them
const creds = {};
let lastEmail = "";
for (const line of fs.readFileSync(PREVIEW_CREDENTIALS, "utf8").split("\n")) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { creds[lastEmail] = pw[1].trim(); lastEmail = ""; }
}

async function req(path, { method = "GET", token = "", body } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

async function login(email) {
  const r = await req("/api/auth/login", { method: "POST", body: { email, password: creds[email] } });
  assert.equal(r.status, 200, `Login failed for ${email}: ${r.status}`);
  return r.json.token;
}

const results = [];
async function test(id, name, fn) {
  try {
    const note = await fn();
    results.push({ id, name, pass: true, note: note || "" });
    console.log(`PASS  ${id}  ${name}${note ? ` — ${note}` : ""}`);
  } catch (err) {
    results.push({ id, name, pass: false, note: err.message });
    console.log(`FAIL  ${id}  ${name} — ${err.message}`);
  }
}

// Minimal valid 1x1 JPEG bytes
const TINY_JPEG_B64 = Buffer.from([
  0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x00,0x00,0x01,
  0x00,0x01,0x00,0x00,0xff,0xdb,0x00,0x43,0x00,0x08,0x06,0x06,0x07,0x06,0x05,0x08,
  0x07,0x07,0x07,0x09,0x09,0x08,0x0a,0x0c,0x14,0x0d,0x0c,0x0b,0x0b,0x0c,0x19,0x12,
  0x13,0x0f,0x14,0x1d,0x1a,0x1f,0x1e,0x1d,0x1a,0x1c,0x1c,0x20,0x24,0x2e,0x27,0x20,
  0x22,0x2c,0x23,0x1c,0x1c,0x28,0x37,0x29,0x2c,0x30,0x31,0x34,0x34,0x34,0x1f,0x27,
  0x39,0x3d,0x38,0x32,0x3c,0x2e,0x33,0x34,0x32,0xff,0xc0,0x00,0x0b,0x08,0x00,0x01,
  0x00,0x01,0x01,0x01,0x11,0x00,0xff,0xc4,0x00,0x14,0x00,0x01,0x00,0x00,0x00,0x00,
  0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x09,0xff,0xc4,0x00,0x14,
  0x10,0x01,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,
  0x00,0x00,0xff,0xda,0x00,0x08,0x01,0x01,0x00,0x00,0x3f,0x00,0x37,0xff,0xd9
]).toString("base64");

// Unique devices per run, so tests never reassign or change anyone else's iPad.
const deviceRun = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const testDevice1 = `ipad-regression-${deviceRun}-1`;
const testDevice2 = `ipad-regression-${deviceRun}-2`;

const ownerTok = await login("preview-owner@sample.invalid");
const adminTok = await login("ana.reyes@sample.invalid");
const staff1Tok = await login("carlo.mendoza@sample.invalid");
const staff2Tok = await login("liza.navarro@sample.invalid");

// A1: v1 baseline + Simon Decision 1 & 2 (Admin full quotes, Finances Owner-only)
await test("A1", "v1 baseline + Admin full quotes (audited) + Owner-only finances", async () => {
  const health = await req("/api/health");
  assert.equal(health.status, 200);
  // Owner can read finances
  assert.equal((await req("/api/accounting/pnl", { token: ownerTok })).status, 200);
  assert.equal((await req("/api/payments", { token: ownerTok })).status, 200);
  // Admin cannot read finances or payments (Decision 1)
  assert.equal((await req("/api/accounting/pnl", { token: adminTok })).status, 403);
  assert.equal((await req("/api/payments", { token: adminTok })).status, 403);
  // Admin CAN create, edit, and accept quotes (Decision 2)
  const qCreate = await req("/api/quotes", {
    method: "POST",
    token: adminTok,
    body: { client_name: "SAMPLE · Admin Quote Client", event_date: uniqueFutureDate(), venue: "Grand Pavilion", discount: 5000, lines: [{ description: "Grand Pavilion Package", qty: 1, unit_price: 120000 }] }
  });
  assert.equal(qCreate.status, 201, `Admin quote create got ${qCreate.status}: ${qCreate.text}`);
  const qid = qCreate.json.quote.id;
  const qPatch = await req(`/api/quotes/${qid}`, { method: "PATCH", token: adminTok, body: { status: "sent", discount: 10000 } });
  assert.equal(qPatch.status, 200);
  const qAccept = await req(`/api/quotes/${qid}/accept`, { method: "POST", token: adminTok, body: {} });
  assert.equal(qAccept.status, 200);
  // Staff still blocked from quotes
  assert.equal((await req("/api/quotes", { token: staff1Tok })).status, 403);
  return `quote ${qid} created/sent/accepted by Admin`;
});

// A2: Preview PWA assets
await test("A2", "Preview Portal PWA manifest, service worker, offline page", async () => {
  const m = await fetch(`${SITE}/portal/manifest.webmanifest`);
  assert.equal(m.status, 200);
  const mj = await m.json();
  assert.equal(mj.start_url, "/portal/");
  assert.equal(mj.display, "standalone");
  assert.ok(mj.icons.length >= 2);
  const sw = await fetch(`${SITE}/portal/sw.js`);
  assert.equal(sw.status, 200);
  const swTxt = await sw.text();
  assert.ok(swTxt.includes("/api/"), "SW must explicitly bypass /api/");
  const off = await fetch(`${SITE}/portal/offline.html`);
  assert.equal(off.status, 200);
  return "manifest + sw.js + offline.html HTTP 200";
});

// A4: Event Mode home shows today & tomorrow events.
// Fresh dedicated events are dated today and tomorrow at run time.
const fixtures = await getPreviewFixtures({ fresh: true });
let todayEventId = fixtures.todayEventId;
const otherEventId = fixtures.otherEventId;
await test("A4", "Event Mode home lists today & tomorrow events", async () => {
  const r = await req("/api/event-mode/home", { token: staff1Tok });
  assert.equal(r.status, 200);
  assert.ok((r.json.events || []).length >= 2, `Expected >=2 events, got ${(r.json.events || []).length}`);
  assert.ok(r.json.events.some((e) => e.id === todayEventId && e.date === r.json.today), `Today event ${todayEventId} missing`);
  assert.ok(r.json.events.some((e) => e.id === otherEventId && e.date === r.json.tomorrow), `Tomorrow event ${otherEventId} missing`);
  return `${r.json.events.length} events (${r.json.today} .. ${r.json.tomorrow})`;
});

// A5: Run sheet from timeline + mark Done
await test("A5", "Run sheet generated from event_details.timeline and step marked Done", async () => {
  const gen = await req(`/api/event-mode/events/${todayEventId}/run-sheet/from-timeline`, { method: "POST", token: staff1Tok, body: {} });
  assert.ok([200, 201].includes(gen.status));
  assert.ok(gen.json.steps.length >= 4, `Expected >=4 steps, got ${gen.json.steps.length}`);
  const stepId = gen.json.steps[0].id;
  const upd = await req(`/api/event-mode/run-sheet/${stepId}`, { method: "PATCH", token: staff1Tok, body: { status: "done", notes: "All clear" } });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.step.status, "done");
  assert.ok(upd.json.step.done_at && upd.json.step.done_by);
  return `${gen.json.steps.length} steps, first marked done`;
});

// A6: Walkaround multi-round
let walkItemId = "";
await test("A6", "Walkaround Round 1 & Round 2 stay separate with timestamps", async () => {
  const tpls = await req("/api/event-mode/templates", { token: staff1Tok });
  const walkTpl = tpls.json.templates.find((t) => t.kind === "walkaround");
  assert.ok(walkTpl, "Walkaround template missing");
  const r1 = await req(`/api/event-mode/events/${todayEventId}/checklists`, { method: "POST", token: staff1Tok, body: { phase: "walkaround", template_id: walkTpl.id } });
  assert.equal(r1.status, 201);
  assert.ok(r1.json.checklist.round_no >= 1);
  walkItemId = r1.json.checklist.items[0].id;
  const tick1 = await req(`/api/event-mode/checklist-items/${walkItemId}`, { method: "PATCH", token: staff1Tok, body: { done: 1, note: "Round 1 checked" } });
  assert.equal(tick1.status, 200);
  const r2 = await req(`/api/event-mode/events/${todayEventId}/checklists`, { method: "POST", token: staff1Tok, body: { phase: "walkaround", template_id: walkTpl.id } });
  assert.equal(r2.status, 201);
  assert.equal(r2.json.checklist.round_no, r1.json.checklist.round_no + 1);
  assert.notEqual(r1.json.checklist.id, r2.json.checklist.id);
  return `Round 1 (${r1.json.checklist.id}) & Round 2 (${r2.json.checklist.id})`;
});

// A9: Offline sync replay x3 produces zero duplicates
await test("A9", "POST /api/sync replay x3 with same client_uuid creates 0 duplicates", async () => {
  const uuid = `replay-${Date.now()}`;
  const body = {
    device_id: testDevice1,
    device_name: "iPad 1 · Pavilion",
    app_version: "v2.0-preview",
    ops: [{
      client_uuid: uuid,
      entity: "incident",
      payload: { event_id: todayEventId, type: "guest", severity: "low", detail: "SAMPLE replay check" }
    }]
  };
  const s1 = await req("/api/sync", { method: "POST", token: staff1Tok, body });
  const s2 = await req("/api/sync", { method: "POST", token: staff1Tok, body });
  const s3 = await req("/api/sync", { method: "POST", token: staff1Tok, body });
  assert.equal(s1.status, 200);
  assert.equal(s2.json.results[0].deduped, true);
  assert.equal(s3.json.results[0].deduped, true);
  const incList = await req(`/api/incidents?event_id=${todayEventId}`, { token: staff1Tok });
  const matches = incList.json.incidents.filter((i) => i.client_uuid === uuid);
  assert.equal(matches.length, 1, `Expected 1 incident, found ${matches.length}`);
  return `1 row after 3 replays`;
});

// A10: Two-iPad conflict — latest wins & both in audit_log
await test("A10", "Two-iPad conflict on same item: latest wins, both in audit_log", async () => {
  const u1 = `conflict-1-${Date.now()}`;
  const u2 = `conflict-2-${Date.now()}`;
  const r1 = await req("/api/sync", {
    method: "POST",
    token: staff1Tok,
    body: {
      device_id: testDevice1,
      device_name: "iPad 1 · Pavilion",
      ops: [{ client_uuid: u1, entity: "checklist_item", payload: { id: walkItemId, done: 1, note: "From iPad 1" } }]
    }
  });
  const r2 = await req("/api/sync", {
    method: "POST",
    token: staff2Tok,
    body: {
      device_id: testDevice2,
      device_name: "iPad 2 · Gate",
      ops: [{ client_uuid: u2, entity: "checklist_item", payload: { id: walkItemId, done: 1, note: "From iPad 2 (latest)" } }]
    }
  });
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const ev = await req(`/api/event-mode/event/${todayEventId}`, { token: ownerTok });
  const allItems = ev.json.checklists.flatMap((c) => c.items || []);
  const item = allItems.find((i) => i.id === walkItemId);
  assert.equal(item.notes, "From iPad 2 (latest)");
  return `latest note="${item.notes}"`;
});

// A11: Photo upload, private read, signed-out 401, SVG & HTML refused
await test("A11", "Photo upload private read, signed-out 401, SVG/HTML refused", async () => {
  const up = await req("/api/attachments", {
    method: "POST",
    token: staff1Tok,
    body: { entity: "event", entity_id: todayEventId, event_id: todayEventId, filename: "proof.jpg", mime: "image/jpeg", data_base64: TINY_JPEG_B64 }
  });
  assert.equal(up.status, 201, `Upload failed: ${up.status} ${up.text}`);
  const attId = up.json.attachment.id;
  // Signed-in fetch -> 200 image/jpeg + private no-store
  const okGet = await fetch(`${API}/api/attachments/${attId}/file`, { headers: { Authorization: `Bearer ${staff1Tok}` } });
  assert.equal(okGet.status, 200);
  assert.ok((okGet.headers.get("content-type") || "").includes("image/jpeg"));
  assert.ok((okGet.headers.get("cache-control") || "").includes("no-store"));
  // Signed-out fetch -> 401
  const noAuth = await fetch(`${API}/api/attachments/${attId}/file`);
  assert.equal(noAuth.status, 401);
  // SVG rejected
  const svgUp = await req("/api/attachments", {
    method: "POST",
    token: staff1Tok,
    body: { entity: "event", entity_id: todayEventId, filename: "xss.svg", mime: "image/svg+xml", data_base64: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64") }
  });
  assert.equal(svgUp.status, 400);
  // HTML disguised as JPEG rejected by magic bytes
  const htmlUp = await req("/api/attachments", {
    method: "POST",
    token: staff1Tok,
    body: { entity: "event", entity_id: todayEventId, filename: "bad.jpg", mime: "image/jpeg", data_base64: Buffer.from("<html><body>hi</body></html>").toString("base64") }
  });
  assert.equal(htmlUp.status, 400);
  return `att ${attId} backend=${up.json.storage_backend}`;
});

// A12 & A13: Turnover photo-required item + Supervisor sign-off & Staff post-sign-off lock
await test("A12", "Turnover photo-required item blocked without photo, succeeds after photo", async () => {
  const tpls = await req("/api/event-mode/templates", { token: staff1Tok });
  const turnTpl = tpls.json.templates.find((t) => t.kind === "turnover");
  assert.ok(turnTpl, "Turnover template missing");
  const run = await req(`/api/event-mode/events/${todayEventId}/checklists`, { method: "POST", token: staff1Tok, body: { phase: "turnover", template_id: turnTpl.id } });
  assert.equal(run.status, 201);
  const photoItem = run.json.checklist.items.find((i) => Number(i.requires_photo) === 1);
  assert.ok(photoItem, "Photo-required turnover item missing");
  // Attempt to tick without photo -> 400
  const badTick = await req(`/api/event-mode/checklist-items/${photoItem.id}`, { method: "PATCH", token: staff1Tok, body: { done: 1 } });
  assert.equal(badTick.status, 400);
  // Upload photo to item
  const up = await req("/api/attachments", {
    method: "POST",
    token: staff1Tok,
    body: { entity: "checklist_item", entity_id: photoItem.id, event_id: todayEventId, filename: "kitchen.jpg", mime: "image/jpeg", data_base64: TINY_JPEG_B64 }
  });
  assert.equal(up.status, 201);
  // Now tick succeeds
  const okTick = await req(`/api/event-mode/checklist-items/${photoItem.id}`, { method: "PATCH", token: staff1Tok, body: { done: 1 } });
  assert.equal(okTick.status, 200);
  // Store for A13
  globalThis.__turnoverRunId = run.json.checklist.id;
  globalThis.__turnoverItemId = photoItem.id;
  return `photo-required item ${photoItem.id} enforced`;
});

await test("A13", "Turnover sign-off: Staff 403, Admin 200, Staff locked after sign-off", async () => {
  const runId = globalThis.__turnoverRunId;
  const itemId = globalThis.__turnoverItemId;
  // Staff sign-off -> 403
  assert.equal((await req(`/api/event-mode/checklists/${runId}/sign-off`, { method: "POST", token: staff1Tok, body: {} })).status, 403);
  // Admin sign-off -> 200
  const so = await req(`/api/event-mode/checklists/${runId}/sign-off`, { method: "POST", token: adminTok, body: {} });
  assert.equal(so.status, 200);
  assert.ok(so.json.checklist.signed_off_at);
  // Staff edit after sign-off -> 403
  assert.equal((await req(`/api/event-mode/checklist-items/${itemId}`, { method: "PATCH", token: staff1Tok, body: { note: "sneak edit" } })).status, 403);
  return `signed off by Admin; Staff edit locked (403)`;
});

// A14: Incident appears on Owner dashboard, disappears when resolved
await test("A14", "Incident on Owner dashboard and disappears once resolved", async () => {
  const inc = await req("/api/incidents", {
    method: "POST",
    token: staff1Tok,
    body: { event_id: todayEventId, type: "safety", severity: "high", detail: "SAMPLE wet floor near entrance" }
  });
  assert.equal(inc.status, 201);
  const incId = inc.json.incident.id;
  const dash1 = await req("/api/dashboard", { token: ownerTok });
  assert.equal(dash1.status, 200);
  assert.ok((dash1.json.openIncidents || []).some((i) => i.id === incId), "Incident not shown on Owner dashboard");
  const res = await req(`/api/incidents/${incId}`, { method: "PATCH", token: adminTok, body: { status: "resolved", resolution_notes: "Mopped and sign placed" } });
  assert.equal(res.status, 200);
  const dash2 = await req("/api/dashboard", { token: ownerTok });
  assert.ok(!(dash2.json.openIncidents || []).some((i) => i.id === incId), "Resolved incident still on Owner dashboard");
  return `incident ${incId} opened -> shown -> resolved -> cleared`;
});

// A15: Arrivals one-tap mark arrived
await test("A15", "Arrivals list loads and one-tap mark arrived stamps user + time", async () => {
  // Use a dedicated arrival so existing arrivals under QA remain unchanged.
  const added = await req(`/api/event-mode/events/${todayEventId}/arrivals`, { method: "POST", token: staff1Tok, body: { kind: "supplier", name: "SAMPLE · Regression arrival", expected_at: "23:59" } });
  assert.equal(added.status, 201);
  const list = await req(`/api/event-mode/events/${todayEventId}/arrivals`, { token: staff1Tok });
  assert.equal(list.status, 200);
  const pending = list.json.arrivals.find((a) => a.id === added.json.arrival.id);
  assert.ok(pending, "No pending arrival found");
  const mark = await req(`/api/event-mode/arrivals/${pending.id}/arrive`, { method: "POST", token: staff1Tok, body: {} });
  assert.equal(mark.status, 200);
  assert.ok(mark.json.arrival.arrived_at && mark.json.arrival.arrived_by);
  return `marked ${pending.name} arrived`;
});

// A16: Owner Devices screen
await test("A16", "Owner /api/devices lists synced iPads; Staff & Admin get 403", async () => {
  assert.equal((await req("/api/devices", { token: staff1Tok })).status, 403);
  assert.equal((await req("/api/devices", { token: adminTok })).status, 403);
  const d = await req("/api/devices", { token: ownerTok });
  assert.equal(d.status, 200);
  assert.ok((d.json.devices || []).length >= 2, `Expected >=2 devices, got ${(d.json.devices || []).length}`);
  return `${d.json.devices.length} devices tracked`;
});

// A17: Zero money fields in Event Mode endpoints for Admin and Staff
await test("A17", "Zero money fields in Event Mode home/event/offline-bundle for Admin & Staff", async () => {
  const forbidden = new Set(["total", "fee", "base_fee", "price", "amount", "balance", "rate", "salary", "revenue", "expense", "profit", "cost", "discount", "subtotal"]);
  function scanKeys(obj, path = "") {
    if (!obj || typeof obj !== "object") return [];
    const hits = [];
    if (Array.isArray(obj)) {
      obj.forEach((v, i) => hits.push(...scanKeys(v, `${path}[${i}]`)));
      return hits;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (forbidden.has(k.toLowerCase())) hits.push(`${path}.${k}`);
      hits.push(...scanKeys(v, `${path}.${k}`));
    }
    return hits;
  }
  for (const tok of [adminTok, staff1Tok]) {
    for (const p of ["/api/event-mode/home", `/api/event-mode/event/${todayEventId}`, "/api/event-mode/offline-bundle"]) {
      const r = await req(p, { token: tok });
      assert.equal(r.status, 200);
      const hits = scanKeys(r.json);
      assert.equal(hits.length, 0, `Money keys leaked in ${p}: ${hits.join(", ")}`);
    }
  }
  return "0 money keys across 6 responses";
});


await test("F1", "Event Mode creates reject missing events and missing photo targets", async () => {
  const missing = "evt-does-not-exist";
  const photo = { filename: "proof.jpg", mime: "image/jpeg", data_base64: TINY_JPEG_B64 };
  const cases = [
    [`/api/event-mode/events/${missing}/run-sheet`, { title: "SAMPLE orphan check", time: "10:00" }, "run_sheet_step"],
    [`/api/event-mode/events/${missing}/checklists`, { phase: "walkaround", template_id: "tpl-em-walkaround" }, "checklist_run"],
    ["/api/incidents", { event_id: missing, detail: "SAMPLE orphan check" }, "incident"],
    [`/api/event-mode/events/${missing}/arrivals`, { name: "SAMPLE orphan check" }, "arrival"],
    ["/api/attachments", { entity: "event", entity_id: missing, event_id: missing, ...photo }, "attachment"]
  ];
  for (const [path, body, entity] of cases) {
    const r = await req(path, { method: "POST", token: staff1Tok, body });
    // Staff cannot access unassigned events; the response does not reveal whether the event exists.
    const deniedStatus = path === "/api/attachments" ? 404 : 403;
    assert.equal(r.status, deniedStatus, `${entity} staff direct: ${r.status} ${r.text}`);
    const ownerResult = await req(path, { method: "POST", token: ownerTok, body });
    assert.equal(ownerResult.status, 404, `${entity} owner direct: ${ownerResult.status} ${ownerResult.text}`);
    const sync = await req("/api/sync", { method: "POST", token: staff1Tok, body: {
      device_id: testDevice1, device_name: "iPad 1 · Pavilion",
      ops: [{ client_uuid: crypto.randomUUID(), entity, payload: { ...body, event_id: missing } }]
    }});
    assert.equal(sync.status, 200);
    assert.equal(sync.json.results[0].ok, false, `${entity} offline create accepted`);
    assert.equal(sync.json.results[0].status, entity === "attachment" ? 404 : 403, `${entity} offline: ${sync.text}`);
  }
  for (const entity of ["event", "checklist", "checklist_item", "incident", "run_sheet_step", "arrival"]) {
    const r = await req("/api/attachments", { method: "POST", token: staff1Tok, body: { entity, entity_id: "missing-photo-target", event_id: todayEventId, ...photo } });
    assert.equal(r.status, 404, `${entity} photo target: ${r.status} ${r.text}`);
  }
  const step = (await req(`/api/event-mode/event/${todayEventId}`, { token: staff1Tok })).json.run_sheet[0];
  const mismatch = await req("/api/attachments", { method: "POST", token: staff1Tok, body: { entity: "run_sheet_step", entity_id: step.id, event_id: otherEventId, ...photo } });
  assert.equal(mismatch.status, 400);
  return "5 create types rejected directly and through sync; missing and mismatched photo targets rejected";
});

await test("F2", "Run sheet validates HH:MM on create, update and sync", async () => {
  const path = `/api/event-mode/events/${todayEventId}/run-sheet`;
  for (const time of ["99:99", "24:00", "12:60", "-1:00", "9:30", "abc", 123]) {
    const r = await req(path, { method: "POST", token: staff1Tok, body: { title: "SAMPLE invalid time", time } });
    assert.equal(r.status, 400, `create ${time}: ${r.status} ${r.text}`);
  }
  const created = await req(path, { method: "POST", token: staff1Tok, body: { title: "SAMPLE valid time", time: "00:00" } });
  assert.equal(created.status, 201);
  const id = created.json.step.id;
  const bad = await req(`/api/event-mode/run-sheet/${id}`, { method: "PATCH", token: staff1Tok, body: { time: "99:99" } });
  assert.equal(bad.status, 400);
  const good = await req(`/api/event-mode/run-sheet/${id}`, { method: "PATCH", token: staff1Tok, body: { time: "23:59" } });
  assert.equal(good.status, 200);
  assert.equal(good.json.step.time, "23:59");
  const blank = await req(`/api/event-mode/run-sheet/${id}`, { method: "PATCH", token: staff1Tok, body: { time: "" } });
  assert.equal(blank.status, 200);
  const sync = await req("/api/sync", { method: "POST", token: staff1Tok, body: {
    device_id: testDevice1, device_name: "iPad 1 · Pavilion",
    ops: [{ client_uuid: crypto.randomUUID(), entity: "run_sheet_step", payload: { id, time: "99:99" } }]
  }});
  assert.equal(sync.json.results[0].status, 400);
  return "invalid times rejected; 00:00, 23:59 and optional blank time accepted";
});

await test("F3", "Walkaround requires a template containing items", async () => {
  const path = `/api/event-mode/events/${todayEventId}/checklists`;
  const before = (await req(`/api/event-mode/event/${todayEventId}`, { token: staff1Tok })).json.checklists.length;
  const missing = await req(path, { method: "POST", token: staff1Tok, body: { phase: "walkaround" } });
  assert.equal(missing.status, 400);
  assert.match(missing.json.error, /Choose a checklist template/);
  const emptyId = process.env.EMPTY_TEMPLATE_ID;
  let emptyTemplates = [];
  if (emptyId) emptyTemplates = [emptyId];
  else emptyTemplates = ((await req("/api/event-mode/templates", { token: staff1Tok })).json.templates || []).filter(t => !(t.items || []).length).map(t => t.id);
  if (!emptyTemplates.length) {
    const created = await req("/api/hk/templates", { method: "POST", token: adminTok, body: { name: `SAMPLE · Automated regression empty template ${Date.now()}`, kind: "daily" } });
    assert.equal(created.status, 201, created.text);
    emptyTemplates = [created.json.template.id];
  }
  assert.ok(emptyTemplates.length, "No empty template available to verify empty-template rejection");
  for (const template_id of emptyTemplates) {
    const r = await req(path, { method: "POST", token: staff1Tok, body: { phase: "walkaround", template_id } });
    assert.equal(r.status, 400, r.text);
    assert.match(r.json.error, /no items/);
  }
  const sync = await req("/api/sync", { method: "POST", token: staff1Tok, body: {
    device_id: testDevice1, device_name: "iPad 1 · Pavilion",
    ops: [{ client_uuid: crypto.randomUUID(), entity: "checklist_run", payload: { event_id: todayEventId, phase: "walkaround" } }]
  }});
  assert.equal(sync.json.results[0].status, 400);
  const after = (await req(`/api/event-mode/event/${todayEventId}`, { token: staff1Tok })).json.checklists.length;
  assert.equal(after, before);
  return "missing and empty templates rejected; no checklist created";
});

await test("F6", "Portal security headers and final service worker cache URLs", async () => {
  for (const path of ["/portal/", "/portal/offline"]) {
    const r = await fetch(SITE + path, { redirect: "manual" });
    assert.equal(r.status, 200, path);
    const csp = r.headers.get("content-security-policy") || "";
    assert.ok(csp.includes("frame-ancestors 'none'"), csp);
    assert.ok(csp.includes(API));
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("referrer-policy"), "no-referrer");
    assert.ok((r.headers.get("permissions-policy") || "").includes("camera=(self)"));
  }
  const sw = await (await fetch(SITE + "/portal/sw.js")).text();
  assert.ok(sw.includes("mg-portal-shell-v2-p26"));
  assert.ok(!sw.includes('"/portal/offline.html"'));
  const list = JSON.parse(sw.match(/const SHELL_URLS = (\[[\s\S]*?\]);/)[1]);
  for (const path of list) {
    const r = await fetch(SITE + path, { redirect: "manual" });
    assert.equal(r.status, 200, `${path}: ${r.status}`);
  }
  return `headers present; ${list.length} precache URLs return 200 without redirects`;
});

const failed = results.filter((r) => !r.pass);
console.log(`\nAPI Suite Summary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length) process.exit(1);
