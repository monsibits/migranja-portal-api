// E2E-1 and E2E-2: Staff see only assigned events, and payment proofs stay Owner-only.
import fs from "node:fs";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { requirePreview } from "../test-target.mjs";
import { API, ORIGIN, login, req } from "./phase4-preview-client.mjs";
import { qaRateHeaders } from "./qa-rate-key.mjs";
requirePreview("e2e-access-tests.mjs");

const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const recordsFile = process.env.E2E_RECORDS || "/workspace/migranja-v2/e2e-fix/access-records.json";
const created = { run, events: {}, shifts: {}, quotes: {}, contracts: {}, proofs: {}, attachments: {} };
const save = () => fs.writeFileSync(recordsFile, JSON.stringify(created, null, 2));
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
const CARLO = "3f19e8c2-6a54-4b80-9d27-c1e5a0b84731";
const owner = await login("owner");
const admin = await login("admin");
const staff = await login("staff");
const day = new Date(Date.UTC(2032, 0, 1) + (Math.floor(Date.now()/1000) % 2000) * 86400000).toISOString().slice(0, 10);
const exif = Buffer.from("Exif\0\0SAMPLE", "latin1");
const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, exif.length + 2]), exif]);
const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.from([0xff, 0xd9])]).toString("base64");

async function makeEvent(label) {
  const title = `SAMPLE e2e access ${run} ${label}`;
  const r = await req(owner, "POST", "/api/events", { date: day, client: title, title, type: "Other", venue: "Any", pax: 10, status: "Completed", test_run: run });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  created.events[r.data.event.id] = title; save();
  return r.data.event;
}
const assigned = await makeEvent("assigned");
const other = await makeEvent("unassigned");
const made = await req(owner, "POST", "/api/event-staff", { event_id: assigned.id, staff_id: CARLO, role: "Coordinator", call_time: "09:00", end_time: "12:00" });
assert.equal(made.status, 201, JSON.stringify(made.data));
created.shifts[made.data.assignment.id] = run; save();

const photo = await req(staff, "POST", "/api/attachments", { entity: "event", entity_id: assigned.id, event_id: assigned.id, mime: "image/jpeg", data_base64: jpeg, filename: "sample.jpg" });
assert.equal(photo.status, 201, JSON.stringify(photo.data));
created.attachments[photo.data.attachment.id] = run; save();

const quote = await req(owner, "POST", "/api/quotes", { client_name: `SAMPLE e2e access ${run}`, event_date: day, venue: "Any", event_id: assigned.id, lines: [{ label: "SAMPLE package", qty: 1, unit_price: 1000 }] });
assert.equal(quote.status, 201, JSON.stringify(quote.data));
created.quotes[quote.data.quote.id] = quote.data.quote.client_name; save();
const contract = await req(owner, "POST", "/api/contracts", { client_name: `SAMPLE e2e access ${run}`, quote_id: quote.data.quote.id, event_id: assigned.id, event_date: day, venue: "Any", total: 1000, deposit_due: 500, terms: "SAMPLE" });
assert.equal(contract.status, 201, JSON.stringify(contract.data));
created.contracts[contract.data.contract.id] = contract.data.contract.client_name; save();
const link = await req(owner, "POST", "/api/client-links", { contract_id: contract.data.contract.id, test_run: run });
assert.equal(link.status, 201, JSON.stringify(link.data));
const proofUp = await fetch(`${API}/api/client/proof`, {
  method: "POST",
  headers: { Origin: ORIGIN, "Content-Type": "application/json", ...qaRateHeaders() },
  body: JSON.stringify({ token: link.data.token || link.data.link?.token, file_base64: jpeg, filename: "proof.jpg", test_run: run })
});
const proofBody = await proofUp.json();
assert.equal(proofUp.status, 201, JSON.stringify(proofBody));
created.proofs[proofBody.proof.id] = run; save();

async function fileStatus(token, id) {
  const res = await fetch(`${API}/api/attachments/${encodeURIComponent(id)}/file`, { headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  return res.status;
}
async function proofAttachmentId() {
  const detail = await req(owner, "GET", `/api/payment-proofs/${proofBody.proof.id}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  const event = await req(owner, "GET", `/api/event-mode/event/${assigned.id}`);
  return { detail, event };
}

await test("E2E-1: Staff home, offline bundle and dashboard list only assigned events", async () => {
  const home = await req(staff, "GET", `/api/event-mode/home?all=1`);
  assert.equal(home.status, 200);
  const ids = (home.data.events || []).map((e) => e.id);
  assert.ok(ids.includes(assigned.id), "assigned event missing from Staff home");
  assert.ok(!ids.includes(other.id), "unassigned event listed on Staff home");
  const bundle = await req(staff, "GET", "/api/event-mode/offline-bundle");
  assert.equal(bundle.status, 200);
  const bundled = (bundle.data.events || []).map((b) => b.event?.id);
  assert.ok(!bundled.includes(other.id), "unassigned event in Staff offline bundle");
  assert.ok((bundle.data.assigned_event_ids || []).includes(assigned.id));
  assert.ok(!(bundle.data.assigned_event_ids || []).includes(other.id));
  const dash = await req(staff, "GET", "/api/dashboard");
  assert.equal(dash.status, 200);
  const upcoming = (dash.data.upcoming || []).map((e) => e.id);
  assert.ok(!upcoming.includes(other.id), "unassigned event on Staff dashboard");
  for (const role of [["owner", owner], ["admin", admin]]) {
    // Start at the test date because this list returns only the first 30 events.
    const all = await req(role[1], "GET", "/api/event-mode/home?all=1&date=" + day);
    const seen = (all.data.events || []).map((e) => e.id);
    assert.ok(seen.includes(other.id), `${role[0]} should still see unassigned events`);
  }
});

await test("E2E-1: Staff cannot read or change an unassigned event", async () => {
  const reads = [
    `/api/event-mode/event/${other.id}`,
    `/api/event-mode/events/${other.id}/arrivals`,
    `/api/incidents?event_id=${other.id}`
  ];
  for (const path of reads) {
    const r = await req(staff, "GET", path);
    assert.equal(r.status, 403, `${path} returned ${r.status}`);
    assert.doesNotMatch(JSON.stringify(r.data), new RegExp(other.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  const incidents = await req(staff, "GET", "/api/incidents");
  assert.ok(!(incidents.data.incidents || []).some((i) => i.event_id === other.id), "incident list includes unassigned event");
  const writes = [
    ["POST", `/api/event-mode/events/${other.id}/run-sheet/from-timeline`, {}],
    ["POST", `/api/event-mode/events/${other.id}/run-sheet`, { title: "SAMPLE step", time: "10:00" }],
    ["POST", `/api/event-mode/events/${other.id}/checklists`, { phase: "walkaround" }],
    ["POST", `/api/event-mode/events/${other.id}/arrivals`, { kind: "supplier", name: "SAMPLE arrival" }],
    ["POST", "/api/incidents", { event_id: other.id, type: "other", severity: "low", detail: "SAMPLE incident" }],
    ["POST", "/api/attachments", { entity: "event", entity_id: other.id, event_id: other.id, mime: "image/jpeg", data_base64: jpeg }]
  ];
  for (const [method, path, body] of writes) {
    const r = await req(staff, method, path, body);
    assert.equal(r.status, 403, `${method} ${path} returned ${r.status} ${JSON.stringify(r.data)}`);
  }
  const sync = await req(staff, "POST", "/api/sync", { device_id: `e2e-${run}`, device_name: "SAMPLE e2e", ops: [
    { client_uuid: crypto.randomUUID(), entity: "incident", payload: { event_id: other.id, type: "other", severity: "low", detail: "SAMPLE sync incident" } }
  ] });
  assert.equal(sync.status, 200);
  assert.equal(sync.data.results[0].ok, false);
  assert.equal(sync.data.results[0].status, 403);
  const ok = await req(staff, "GET", `/api/event-mode/event/${assigned.id}`);
  assert.equal(ok.status, 200, "assigned event should open");
});

await test("E2E-2: payment proofs are Owner-only and excluded from galleries, bundles and reports", async () => {
  const { event } = await proofAttachmentId();
  const detail = await req(owner, "GET", `/api/payment-proofs/${proofBody.proof.id}`);
  const proofAttachment = detail.data.proof?.attachment_id;
  assert.ok(proofAttachment, "Owner proof detail has no attachment id");
  created.attachments[proofAttachment] = run; save();
  const listed = event.data.attachments || [];
  assert.ok(!listed.some((a) => a.entity === "payment_proof"), "gallery includes a payment proof");
  assert.ok(listed.some((a) => a.id === photo.data.attachment.id), "event photo missing from gallery");
  const bundle = await req(owner, "GET", "/api/event-mode/offline-bundle");
  const bundled = (bundle.data.events || []).find((b) => b.event?.id === assigned.id);
  if (bundled) assert.ok(!(bundled.attachments || []).some((a) => a.entity === "payment_proof"), "offline bundle includes a payment proof");
  const report = await req(owner, "GET", `/api/post-event-report/${assigned.id}`);
  assert.equal(report.status, 200, JSON.stringify(report.data));
  for (const [role, token] of [["admin", admin], ["staff", staff]]) {
    assert.equal((await req(token, "GET", "/api/payment-proofs")).status, 403, `${role} proof list`);
    assert.equal((await req(token, "GET", `/api/payment-proofs/${proofBody.proof.id}`)).status, 403, `${role} proof detail`);
    assert.equal((await req(token, "POST", `/api/payment-proofs/${proofBody.proof.id}/reviewed`, {})).status, 403, `${role} proof review`);
  }
  assert.equal(await fileStatus(null, photo.data.attachment.id), 401);
  assert.equal(await fileStatus(staff, photo.data.attachment.id), 200, "assigned Staff should read an event photo");
  assert.equal(await fileStatus(admin, photo.data.attachment.id), 200);
  assert.equal(await fileStatus(owner, photo.data.attachment.id), 200);
  assert.equal(await fileStatus(owner, proofAttachment), 200, "Owner should open the proof file");
  assert.equal(await fileStatus(admin, proofAttachment), 403, "Admin opened a payment proof file");
  assert.equal(await fileStatus(staff, proofAttachment), 403, "Staff opened a payment proof file");
  assert.equal(await fileStatus(null, proofAttachment), 401);
  const staffEvent = await req(staff, "GET", `/api/event-mode/event/${assigned.id}`);
  assert.equal(staffEvent.status, 200);
  assert.ok(!(staffEvent.data.attachments || []).some((a) => a.entity === "payment_proof" || a.id === proofAttachment), "Staff gallery includes the proof");
  const adminEvent = await req(admin, "GET", `/api/event-mode/event/${assigned.id}`);
  assert.ok(!(adminEvent.data.attachments || []).some((a) => a.entity === "payment_proof" || a.id === proofAttachment), "Admin gallery includes the proof");
  const photos = report.data.report?.photos?.count;
  assert.equal(Number(photos), 1, `report counted ${photos} photos`);
});

console.log(`run ${run}`);
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
