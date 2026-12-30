import { requirePreview } from "../test-target.mjs";
requirePreview("phase3-version-followup-offline.mjs");
import assert from "node:assert/strict";
import { localClientPortal } from "./fixtures/phase3-offline.mjs";

const p = localClientPortal();
const RealDate = Date;
let mocked = RealDate.now();
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [mocked])); }
  static now() { return mocked; }
};
const setNow = (value) => { mocked = RealDate.parse(value); };
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
async function followups() {
  const request = new Request("https://preview.example/api/follow-ups", { headers: { Origin: "https://migranja-preview.pages.dev" } });
  const res = await p.handlePhase3(request, p.env, { id: "owner", role: "owner" }, new URL(request.url));
  assert.equal(res.status, 200);
  return res.json();
}
await test("Follow-ups become due at midnight in Manila; undated leads stay separate", async () => {
  p.db.exec(`
    INSERT INTO leads (id,name,status,created_at,is_sample) VALUES
      ('l1','Scheduled','new','2026-12-01T00:00:00Z',1),
      ('l2','Undated','new','2026-12-01T00:00:00Z',1);
    INSERT INTO lead_followups (lead_id,follow_up_on,is_sample,created_at) VALUES ('l1','2027-01-01',1,'2026-12-30T00:00:00Z');
  `);
  setNow("2026-12-31T15:59:59Z");
  let d = await followups();
  assert.equal(d.today, "2026-12-31");
  assert.equal(d.leads.find((l) => l.id === "l1").due, false);
  setNow("2026-12-31T16:00:00Z");
  d = await followups();
  assert.equal(d.today, "2027-01-01");
  assert.equal(d.leads.find((l) => l.id === "l1").due, true);
  assert.ok(!d.leads.some((l) => l.id === "l2"));
  assert.equal(d.no_follow_up_date.find((l) => l.id === "l2").due, false);
  setNow("2027-01-02T00:00:00Z");
  d = await followups();
  assert.equal(d.leads.find((l) => l.id === "l1").due, true);
});
await test("Contract versions: database rejects a signature for an outdated version", async () => {
  p.db.exec(`INSERT INTO contracts (id,number,client_name,total,deposit_due,terms,status,created_at,is_sample)
             VALUES ('c1','C-1','Sample Client',1000,500,'First terms','draft','2026-12-30T00:00:00Z',1);`);
  const versions = () => p.db.prepare("SELECT * FROM contract_versions WHERE contract_id='c1' ORDER BY version").all();
  assert.equal(versions().length, 1);
  p.db.exec("UPDATE contracts SET terms='Second terms' WHERE id='c1'");
  const [v1, v2] = versions();
  assert.equal(v2.version, 2);
  assert.notEqual(v1.id, v2.id);
  p.db.exec("UPDATE contracts SET terms='Second terms', status='draft' WHERE id='c1'");
  assert.equal(versions().length, 2);
  for (const v of [v1, v2]) p.db.prepare("UPDATE contract_versions SET snapshot_json=?, document_hash=? WHERE id=?").run(`{"v":${v.version}}`, `hash-${v.version}`, v.id);
  const insert = (v, hash = `hash-${v.version}`) => p.db.prepare(
    `INSERT INTO signature_documents (signature_id,contract_id,snapshot_json,document_hash,signature_png,signed_at_manila,is_sample,created_at,contract_version_id)
     VALUES ('s1','c1',?,?,'png','now',1,'now',?)`
  ).run(`{"v":${v.version}}`, hash, v.id);
  assert.throws(() => insert(v1), /contract:version_changed/);
  assert.throws(() => insert(v2, "hash-1"), /contract:version_changed/);
  insert(v2);
  assert.throws(() => p.db.exec("UPDATE signature_documents SET snapshot_json='{}' WHERE signature_id='s1'"), /immutable/);
  p.db.exec("DELETE FROM contracts WHERE id='c1'");
  assert.equal(versions().length, 0);
});
globalThis.Date = RealDate;
p.db.close();
console.log(`\nPHASE 3 VERSION AND FOLLOW-UP OFFLINE SUITE: ${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
