import fs from "node:fs";
import crypto from "node:crypto";
import target, { requirePreview } from "../test-target.mjs";
requirePreview("phase3-slice1-api-tests.mjs");

const API = target.api;
const ORIGIN = target.site;
const credFile = fs.existsSync(new URL("../../.sample-staff-preview", import.meta.url))
  ? new URL("../../.sample-staff-preview", import.meta.url)
  : "/workspace/migranja-portal-api/.sample-staff-preview";
const byEmail = {};
let lastEmail = "";
for (const line of fs.readFileSync(credFile, "utf8").split(/\r?\n/)) {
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
const creds = { owner: findCred(/qa-owner|owner/i), admin: findCred(/ana|admin/i), staff1: findCred(/carlo/i) };

async function login(role) {
  const res = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: JSON.stringify(creds[role]) });
  const d = await res.json();
  if (!res.ok) throw new Error(`login ${role} failed (${res.status})`);
  return d.token;
}
async function req(token, method, path, body, extra = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...extra },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
const view = (token, extraPath = "") => req(null, "POST", `/api/client/view${extraPath}`, { token, test_run: run });

const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const runsFile = "/workspace/migranja-v2/phase3/runs/api-runs.json";
const saved = fs.existsSync(runsFile) ? JSON.parse(fs.readFileSync(runsFile, "utf8")) : { runs: [], quotes: {}, contracts: {} };
saved.runs.push(run);
fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));

const results = [];
async function test(id, fn) {
  try { await fn(); results.push({ id, ok: true }); console.log(`PASS  ${id}`); }
  catch (err) { results.push({ id, ok: false, error: String(err && err.message || err) }); console.error(`FAIL  ${id}: ${err && err.message || err}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const [tOwner, tAdmin, tStaff] = await Promise.all([login("owner"), login("admin"), login("staff1")]);
const state = {};

await test("Setup: two sample clients with quotes and a contract", async () => {
  const qa = await req(tAdmin, "POST", "/api/quotes", {  client_name: `${run} Client A`, contact: "0917-000-0001", event_date: "2027-03-14", venue: "Grand Pavilion", discount: 1000, notes: `${run} INTERNAL NOTE A`, lines: [{ label: `${run} Package A`, qty: 1, unit_price: 50000 }] });
  assert(qa.status === 201, `quote A ${qa.status} ${JSON.stringify(qa.data)}`);
  const qb = await req(tOwner, "POST", "/api/quotes", {  client_name: `${run} Client B`, contact: "0917-000-0002", event_date: "2027-04-20", venue: "Garden", notes: `${run} INTERNAL NOTE B`, lines: [{ label: `${run} Package B`, qty: 1, unit_price: 80000 }] });
  assert(qb.status === 201, `quote B ${qb.status} ${JSON.stringify(qb.data)}`);
  state.qa = qa.data.quote; state.qb = qb.data.quote;
  const ca = await req(tOwner, "POST", "/api/contracts", {  client_name: `${run} Client A`, quote_id: state.qa.id, event_date: "2027-03-14", venue: "Grand Pavilion", total: 49000, deposit_due: 24500, terms: "Fifty percent reservation, balance due seven days before the event.", status: "signed" });
  assert(ca.status === 201, `contract A ${ca.status} ${JSON.stringify(ca.data)}`);
  state.ca = ca.data.contract;
  const sch = await req(tOwner, "POST", "/api/payment-schedules", {  uuid: crypto.randomUUID(), contract_id: state.ca.id, kind: "reservation", due_date: "2027-01-15", amount: 24500, test_run: run });
  assert(sch.status === 201 || sch.status === 200, `schedule ${sch.status} ${JSON.stringify(sch.data)}`);
  saved.quotes[state.qa.id] = state.qa.client_name;
  saved.quotes[state.qb.id] = state.qb.client_name;
  saved.contracts[state.ca.id] = state.ca.client_name;
  fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));
});

await test("Links: Owner and Admin create, Staff cannot, list never returns a token or hash", async () => {
  const a = await req(tOwner, "POST", "/api/client-links", {  quote_id: state.qa.id, test_run: run });
  assert(a.status === 201 && /^[A-Za-z0-9_-]{43}$/.test(a.data.token) && a.data.path === `/client/#${a.data.token}`, `owner create ${a.status} ${JSON.stringify(a.data.link)}`);
  state.linkA = a.data;
  const days = (Date.parse(a.data.link.expires_at) - Date.now()) / 86400000;
  assert(days > 29.9 && days < 30.1, `default expiry ${days}`);
  const b = await req(tAdmin, "POST", "/api/client-links", {  quote_id: state.qb.id, test_run: run });
  assert(b.status === 201, `admin create ${b.status}`);
  state.linkB = b.data;
  const c = await req(tAdmin, "POST", "/api/client-links", {  contract_id: state.ca.id, test_run: run });
  assert(c.status === 201, `admin contract link ${c.status}`);
  state.linkC = c.data;
  const st = await req(tStaff, "POST", "/api/client-links", {  quote_id: state.qa.id, test_run: run });
  assert(st.status === 403, `staff create ${st.status}`);
  const stList = await req(tStaff, "GET", "/api/client-links");
  assert(stList.status === 403, `staff list ${stList.status}`);
  const both = await req(tOwner, "POST", "/api/client-links", {  quote_id: state.qa.id, contract_id: state.ca.id });
  assert(both.status === 400, `both docs ${both.status}`);
  const list = await req(tAdmin, "GET", `/api/client-links?quote_id=${state.qa.id}`);
  const text = JSON.stringify(list.data);
  assert(list.status === 200 && list.data.links.length >= 1, "list");
  assert(!text.includes(state.linkA.token) && !/token_hash/.test(text), "list leaked token or hash");
  for (const l of list.data.links) assert(!("total" in l) && !("amount" in l), "link list exposes amounts");
});

await test("C1: a link opens only its own client's documents; altered tokens show nothing", async () => {
  const a = await view(state.linkA.token);
  assert(a.status === 200 && a.data.document.client_name === `${run} Client A`, `view A ${a.status}`);
  assert(a.data.document.quote && a.data.document.quote.number === state.qa.number, "view A quote number");
  assert(!JSON.stringify(a.data).includes("Client B") && !JSON.stringify(a.data).includes("Package B"), "A saw B");
  const b = await view(state.linkB.token);
  assert(b.status === 200 && b.data.document.client_name === `${run} Client B` && !JSON.stringify(b.data).includes("Client A"), "view B");
  const c = await view(state.linkC.token);
  assert(c.status === 200 && c.data.document.contract && c.data.document.contract.number === state.ca.number && c.data.document.client_name === `${run} Client A`, "contract link view");
  const t = state.linkA.token;
  const altered = t.slice(0, -1) + (t.endsWith("A") ? "B" : "A");
  const bad = await view(altered);
  const junk = await view("not-a-token");
  assert(bad.status === 404 && junk.status === 404 && bad.data.message === junk.data.message && !bad.data.document, "altered token");
  state.generic = bad.data.message;
  const q = await view(state.linkA.token, `?token=${state.linkA.token}`);
  assert(q.status === 404 && !q.data.document, "query token accepted");
  const g = await req(null, "GET", `/api/client/view`);
  assert(g.status === 405, `GET view ${g.status}`);
  assert(a.headers.get("cache-control") === "no-store" && a.headers.get("referrer-policy") === "no-referrer", "view headers");
});

await test("C3: client view has only client-safe fields", async () => {
  const a = await view(state.linkA.token);
  const d = a.data.document;
  const keys = (o) => Object.keys(o || {}).sort().join(",");
  assert(keys(d) === "balance,client_name,contract,event_date,link_expires_at,quote,schedule,venue", `doc keys ${keys(d)}`);
  assert(keys(d.quote) === "discount,lines,number,status,subtotal,total,valid_until", `quote keys ${keys(d.quote)}`);
  for (const l of d.quote.lines) assert(keys(l) === "amount,label,qty,unit_price", `line keys ${keys(l)}`);
  if (d.contract) assert(keys(d.contract) === "deposit_due,number,signed_at,status,terms,total", `contract keys ${keys(d.contract)}`);
  for (const s of d.schedule) assert(keys(s) === "amount,due_date,kind,paid,remaining,status", `schedule keys ${keys(s)}`);
  assert(keys(d.balance) === "balance,paid,total", `balance keys ${keys(d.balance)}`);
  const text = JSON.stringify(a.data);
  for (const bad of ["INTERNAL NOTE", "0917-000", "cost", "margin", "created_by", "token", "Client B", "notes", "lead_id", "client_id"]) {
    assert(!text.toLowerCase().includes(bad.toLowerCase()), `client view contains ${bad}`);
  }
  assert(d.schedule.length >= 1 && d.balance.total === 49000, `schedule/balance ${JSON.stringify(d.balance)} ${d.schedule.length}`);
});

await test("C8: revocation is checked on every view request", async () => {
  const before = await view(state.linkB.token);
  assert(before.status === 200, "B before revoke");
  const stRev = await req(tStaff, "POST", `/api/client-links/${state.linkB.link.id}/revoke`, {});
  assert(stRev.status === 403, `staff revoke ${stRev.status}`);
  const rev = await req(tAdmin, "POST", `/api/client-links/${state.linkB.link.id}/revoke`, {});
  assert(rev.status === 200 && rev.data.link.state === "revoked", `revoke ${rev.status}`);
  const after = await view(state.linkB.token);
  assert(after.status === 404 && after.data.message === state.generic && !after.data.document, "revoked link still opens");
  const again = await view(state.linkB.token);
  assert(again.status === 404, "revoked link second view");
  const a = await view(state.linkA.token);
  assert(a.status === 200, "other link unaffected");
});

await test("C1: expired links show the same generic unavailable message", async () => {
  const { localClientPortal } = await import("./phase3-offline-fixtures.mjs");
  const p = localClientPortal();
  try {
    assert((await p.view()).status === 200, "active link opens before expiry");
    const expires = new Date().toISOString();
    p.db.prepare("UPDATE client_links SET expires_at = ?").run(expires);
    const expired = await p.view();
    assert(expired.status === 404 && expired.data.message === state.generic && !expired.data.document, `expired offline ${expired.status}`);
    const missing = await p.view({ token: "x" });
    assert(JSON.stringify(expired.data) === JSON.stringify(missing.data), "expired and invalid responses differ");
  } finally { p.db.close(); }

  const file = process.env.PHASE3_EXPIRED_FIXTURE || "/workspace/migranja-v2/phase3/runs/expired.json";
  if (fs.existsSync(file)) {
    const f = JSON.parse(fs.readFileSync(file, "utf8"));
    const r = await view(f.token);
    assert(r.status === 404 && r.data.message === state.generic && !r.data.document, `expired preview ${r.status}`);
    console.log("      preview expired link checked");
  } else {
    console.log("      no saved preview expired fixture; offline expiry checked");
  }
});

await test("Rate limit preview: 31 attempts in a separate test bucket return 429", async () => {
  const limitRun = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
  saved.runs.push(limitRun);
  fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));
  // Keep one connection so all attempts leave through the same address.
  const https = await import("node:https");
  const connection = new https.Agent({ keepAlive: true, maxSockets: 1 });
  const send = (body) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const r = https.request(API + "/api/client/view", {
      method: "POST", agent: connection,
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }
    }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => { let parsed = {}; try { parsed = JSON.parse(text); } catch {} resolve({ status: res.statusCode, data: parsed }); });
    });
    r.on("error", reject);
    r.end(data);
  });
  try {
    for (let i = 1; i <= 30; i++) {
      const r = await send({ token: "x", test_run: limitRun });
      assert(r.status === 404, "attempt " + i + ": " + r.status);
    }
    const blocked = await send({ token: state.linkA.token, test_run: limitRun });
    assert(blocked.status === 429 && !blocked.data.document, "attempt 31: " + blocked.status);
  } finally { connection.destroy(); }
  const other = await view(state.linkA.token);
  assert(other.status === 200, `separate bucket ${other.status}`);
});

await test("Admin still cannot see finances", async () => {
  for (const p of ["/api/payments", "/api/accounting/pnl", "/api/finance/summary"]) {
    const r = await req(tAdmin, "GET", p);
    assert(r.status === 403 || r.status === 404, `admin ${p} ${r.status}`);
  }
});

const passed = results.filter((r) => r.ok).length;
fs.writeFileSync("/workspace/migranja-v2/phase3/runs/api-state.json", JSON.stringify({ run, linkA: state.linkA && state.linkA.link.id, tokenA: state.linkA && state.linkA.token, linkC: state.linkC && state.linkC.link.id, tokenC: state.linkC && state.linkC.token, generic: state.generic }, null, 2));
console.log(`\nPHASE 3 SLICE 1 API SUITE: ${passed}/${results.length} passed (test_run=${run})`);
if (passed !== results.length) process.exit(1);
