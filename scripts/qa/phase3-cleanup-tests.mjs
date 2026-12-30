import { requirePreview, resolveTarget } from "../test-target.mjs";
requirePreview("phase3-cleanup-tests.mjs");
import fs from "node:fs";
import assert from "node:assert/strict";
import { localClientPortal } from "./phase3-offline-fixtures.mjs";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.message}`); }
}
const template = fs.readFileSync(new URL("../cleanup/preview-cleanup-template.js", import.meta.url), "utf8");
const run = "p2qa-1798631470170-aaaa";
const other = "p2qa-1798631470170-bbbb";

function setup() {
  const { db } = localClientPortal();
  db.exec("DELETE FROM client_links");
  const now = new Date().toISOString();
  const insert = (table, obj) => {
    const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
    const row = {};
    for (const c of cols) {
      if (c.notnull && c.dflt_value == null) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : "x";
    }
    Object.assign(row, obj);
    const keys = Object.keys(row);
    db.prepare(`INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => row[k]));
  };
  db.exec("DELETE FROM quotes");
  for (const [id, marker] of [["qa", run], ["qb", other], ["qc", null]]) {
    insert("quotes", { id, number: id, client_name: marker ? `${marker} Client` : "Sample preserved client", items: "[]", status: "sent", is_sample: 1, created_at: now });
    insert("client_links", { id: `link-${id}`, token_hash: `hash-${id}`, quote_id: id, expires_at: now, is_sample: 1, created_at: now, test_run: marker });
  }
  insert("audit_log", { id: "audit-1", at: now, action: "client_link.create", is_sample: 1 });
  const known = { events: {}, quotes: { qa: `${run} Client`, qb: `${other} Client` }, templates: {}, sync: [], runs: [run], browsers: [], adminId: null };
  delete known.quotes.qb;
  const sqlCalls = [];
  const one = ({ sql, params = [] }) => {
    const st = db.prepare(sql);
    if (/^\s*DELETE/i.test(sql)) {
      sqlCalls.push(sql);
      return { results: [], meta: { changes: Number(st.run(...params).changes) } };
    }
    return { results: st.all(...params), meta: {} };
  };
  const cloudflare = {
    async request({ path, body }) {
      assert.ok(path.includes("/d1/database/0511bc3e-ed3b-433d-a48f-afb18f34e681/"), "cleanup targeted another database");
      return { success: true, result: body.batch ? body.batch.map(one) : [one(body)] };
    }
  };
  async function cleanup({ dryRun = true, approved = null } = {}) {
    let s = template.replace("__KNOWN__", JSON.stringify(known));
    if (!dryRun) s = s.replace("const dryRun = true;", "const dryRun = false;").replace("const approved = null;", `const approved = ${JSON.stringify(approved)};`);
    return await new Function("cloudflare", `return (${s})();`)(cloudflare);
  }
  return { db, cleanup, sqlCalls, insert, now };
}
const ids = (db, t) => db.prepare(`SELECT id FROM ${t} ORDER BY id`).all().map((r) => r.id);

await test("C6: Phase 3 tests default to preview and require explicit live confirmation", () => {
  assert.equal(resolveTarget([], {}).name, "preview");
  assert.throws(() => resolveTarget(["--target=live"], {}));
  for (const name of ["phase3-slice1-api-tests.mjs", "phase3-slice1-browser-tests.mjs", "phase3-rate-limit-tests.mjs", "phase3-cleanup-tests.mjs"]) {
    const s = fs.readFileSync(new URL(name, import.meta.url), "utf8");
    assert.ok(s.includes(`requirePreview("${name}")`), `${name} lacks the preview guard`);
  }
});

await test("C7: dry run deletes nothing; cleanup deletes only marked client links", async () => {
  const f = setup();
  try {
    const dry = await f.cleanup();
    assert.equal(dry.counts.client_links, 1);
    assert.equal(f.sqlCalls.length, 0);
    assert.deepEqual(ids(f.db, "client_links"), ["link-qa", "link-qb", "link-qc"]);
    await assert.rejects(() => f.cleanup({ dryRun: false, approved: "wrong" }), /differs/);
    const done = await f.cleanup({ dryRun: false, approved: dry.digest });
    assert.deepEqual(done.errors, []);
    assert.equal(done.deleted.client_links, 1);
    assert.deepEqual(ids(f.db, "client_links"), ["link-qb", "link-qc"]);
    assert.deepEqual(ids(f.db, "quotes"), ["qb", "qc"]);
    assert.ok(ids(f.db, "audit_log").includes("audit-1"));
  } finally { f.db.close(); }
});

await test("C7: an unmarked link on a test document is kept and keeps its document", async () => {
  const f = setup();
  try {
    f.insert("client_links", { id: "link-extra", token_hash: "hash-extra", quote_id: "qa", expires_at: f.now, is_sample: 1, created_at: f.now, test_run: null });
    const dry = await f.cleanup();
    assert.equal(dry.counts.quotes || 0, 0);
    assert.ok(dry.uncertain.some((u) => u.table === "client_links" && u.id === "link-extra"));
    await f.cleanup({ dryRun: false, approved: dry.digest });
    assert.ok(ids(f.db, "client_links").includes("link-extra"));
    assert.ok(ids(f.db, "quotes").includes("qa"));
  } finally { f.db.close(); }
});

console.log(`\nPHASE 3 CLEANUP SUITE: ${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
