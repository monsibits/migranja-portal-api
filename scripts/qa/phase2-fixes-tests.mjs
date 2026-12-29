import fs from "node:fs";
import crypto from "node:crypto";
import target, { requirePreview } from "../test-target.mjs";
requirePreview("phase2-fixes-tests.mjs");

const API = target.api;
const ORIGIN = target.site;
const PREVIEW_CREDENTIALS = process.env.PREVIEW_CREDENTIALS_FILE || (
  fs.existsSync(new URL("../../.sample-staff-preview", import.meta.url))
    ? new URL("../../.sample-staff-preview", import.meta.url)
    : "/workspace/migranja-portal-api/.sample-staff-preview"
);

const byEmail = {};
let lastEmail = "";
for (const line of fs.readFileSync(PREVIEW_CREDENTIALS, "utf8").split(/\r?\n/)) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { byEmail[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
const findCred = (pat) => {
  const email = Object.keys(byEmail).find((e) => pat.test(e));
  if (!email) throw new Error(`Missing preview credential matching ${pat}`);
  return { email, password: byEmail[email] };
};
const creds = {
  owner: findCred(/qa-owner/i),
  admin: findCred(/ana|admin/i)
};

async function login(role) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify(creds[role])
  });
  const d = await res.json();
  if (!res.ok) throw new Error(`login ${role} failed (${res.status}): ${JSON.stringify(d)}`);
  return d;
}

async function req(token, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("json") ? await res.json().catch(() => ({})) : await res.text();
  return { status: res.status, data, ct };
}
import assert from "node:assert/strict";

import assert from "node:assert/strict";
const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
console.log(`Fixes test_run=${run}`);
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.message}`); }
}
const users = {};
try {
  for (const role of ["owner", "admin"]) users[role] = await login(role);
  await test("P2-2 Admin creates an event without fees; Owner amounts are preserved", async () => {
    const date = () => new Date(Date.UTC(2045, 0, 1) + crypto.randomInt(0, 3650) * 86400000).toISOString().slice(0, 10);
    const body = { date: date(), client: `${run} admin client`, title: `SAMPLE · ${run} admin event`, type: "Other", pax: 30, venue: "Any", status: "Completed" };
    const r = await req(users.admin.token, "POST", "/api/events", body);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const id = r.data.event.id;
    const list = await req(users.owner.token, "GET", "/api/events");
    assert.equal(list.status, 200);
    const saved = list.data.events.find((e) => e.id === id);
    assert.ok(saved, "created event is listed");
    assert.equal(saved.fee ?? null, null);
    assert.equal(saved.deposit ?? null, null);

    const forbidden = await req(users.admin.token, "POST", "/api/events", { ...body, date: date(), fee: 100 });
    assert.ok([400, 403].includes(forbidden.status), `Admin fee setting returned ${forbidden.status}`);

    const owner = await req(users.owner.token, "POST", "/api/events", {
      ...body, date: date(), title: `SAMPLE · ${run} accounting`, fee: 120, deposit: 20
    });
    assert.equal(owner.status, 201, JSON.stringify(owner.data));
    assert.equal(owner.data.event.fee, 120);
    assert.equal(owner.data.event.deposit, 20);
  });

  await test("P2-4 invalid test markers return 400", async () => {
    for (const [method, path, body] of [
      ["GET", "/api/pos/catalog?test_run=invalid-marker"],
      ["POST", "/api/pos/catalog", { uuid: crypto.randomUUID(), name: `${run} invalid`, category: "food", price: "1.00", test_run: "invalid-marker" }],
      ["POST", "/api/stock-counts", { test_run: "invalid-marker" }]
    ]) {
      const r = await req(users.owner.token, method, path, body);
      assert.equal(r.status, 400, `${method} ${path}: ${JSON.stringify(r.data)}`);
      assert.equal(r.data.error, "Invalid test marker.");
    }
    assert.equal((await req(users.owner.token, "GET", `/api/pos/catalog?test_run=${run}`)).status, 200);
  });

  await test("P2-5 legacy exports deny financial reports to Admin with 403", async () => {
    for (const table of ["payments", "expenses", "finances", "quotes"]) {
      const r = await req(users.admin.token, "GET", `/api/reports/export?table=${table}&format=csv`);
      assert.equal(r.status, 403, `${table}: ${JSON.stringify(r.data)}`);
      const owner = await req(users.owner.token, "GET", `/api/reports/export?table=${table}&format=csv`);
      assert.equal(owner.status, 200, `Owner ${table}`);
    }
    assert.equal((await req(users.admin.token, "GET", "/api/reports/export?table=events&format=csv")).status, 200);
    assert.equal((await req(users.admin.token, "GET", "/api/reports/export?table=unknown&format=csv")).status, 400);
    assert.equal((await req(users.admin.token, "GET", "/api/reports/export?table=__proto__&format=csv")).status, 400);
  });
} finally {
  for (const u of Object.values(users)) await req(u.token, "POST", "/api/auth/logout", {}).catch(() => {});
}
console.log(`${passed}/${passed + failed} fix tests passed (test_run=${run}).`);
if (failed) process.exit(1);
