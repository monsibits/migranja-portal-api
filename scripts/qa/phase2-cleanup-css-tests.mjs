import { requirePreview } from "../test-target.mjs";
requirePreview("phase2-cleanup-css-tests.mjs");
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const { preserveWholePosData, assertWholePosData } = await import("../cleanup/preserve-pos-shifts.mjs");
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.message}`); }
}
function fixture() {
  const data = {
    pos_shifts: [{ id: "a" }, { id: "b" }, { id: "c" }],
    pos_sales: [
      { id: "s1", shift_id: "a" }, { id: "s2", shift_id: "a" },
      { id: "s3", shift_id: "b" }, { id: "s4", shift_id: "c" }
    ],
    pos_sale_lines: [
      { id: "l1", sale_id: "s1", item_id: "xss" },
      { id: "l3", sale_id: "s3" }, { id: "l4", sale_id: "s4" }
    ],
    pos_payments: [{ id: "p1", sale_id: "s1" }],
    pos_ledger: [
      { id: "g1", source_type: "pos_sale", source_id: "s1", shift_id: "a" },
      { id: "g2", source_type: "pos_sale", source_id: "s2", shift_id: "a" },
      { id: "g3", source_type: "pos_sale", source_id: "s2", kind: "reversal", shift_id: "b" },
      { id: "g4", source_type: "pos_sale", source_id: "s3", shift_id: "b" },
      { id: "g5", source_type: "pos_sale", source_id: "s4", shift_id: "c" }
    ],
    pos_items: [{ id: "xss" }],
    inventory_moves: [{ id: "p2-l1" }, { id: "p2-l4" }]
  };
  for (const rows of Object.values(data)) rows.forEach((r, i) => { r.__rid = i + 1; });
  const selected = Object.fromEntries(Object.entries(data).map(([t, rows]) => [t, new Set(rows.map((r) => r.__rid))]));
  return { data, selected };
}
const kept = ({ data, selected }) => Object.fromEntries(Object.entries(data).map(([t, rows]) =>
  [t, rows.filter((r) => !selected[t].has(r.__rid)).map((r) => r.id)]));

test("P2-3 a retained sale keeps its whole shift, ledger and linked reversal shift", () => {
  const f = fixture();
  f.selected.pos_sales.delete(1);
  preserveWholePosData(f.data, f.selected);
  const k = kept(f);
  assert.deepEqual(k.pos_shifts, ["a", "b"]);
  assert.deepEqual(k.pos_sales, ["s1", "s2", "s3"]);
  assert.deepEqual(k.pos_ledger, ["g1", "g2", "g3", "g4"]);
  assert.deepEqual(k.pos_payments, ["p1"]);
  assert.deepEqual(k.inventory_moves, ["p2-l1"]);
  assert.deepEqual([...f.selected.pos_shifts], [3], "independent shift is deleted completely");
  assertWholePosData(f.data, f.selected);
});
test("P2-3 a retained ledger row keeps its shift; a fully selected shift is deleted", () => {
  const f = fixture();
  assertWholePosData(f.data, f.selected);
  f.selected.pos_ledger.delete(5);
  assert.throws(() => assertWholePosData(f.data, f.selected), /would split POS records/);
  preserveWholePosData(f.data, f.selected);
  assert.deepEqual(kept(f).pos_shifts, ["c"]);
  assert.deepEqual(kept(f).pos_sales, ["s4"]);
});
test("P2-3 retaining a shift because of a preserved item keeps every child record", () => {
  const f = fixture();
  f.selected.pos_sale_lines.delete(1); // retained sale line containing XSS text
  f.selected.pos_items.delete(1);
  preserveWholePosData(f.data, f.selected);
  assert.deepEqual(kept(f).pos_shifts, ["a", "b"]);
  assert.equal(kept(f).pos_ledger.length, 4);
});

const site = process.env.SITE_REPO || "/workspace/migranja-refresh";
test("P2-1 portal CSS variables are defined and imported styles are cached offline", () => {
  assert.ok(fs.existsSync(path.join(site, "portal/index.html")), "Set SITE_REPO to the site repository");
  const html = fs.readFileSync(path.join(site, "portal/index.html"), "utf8");
  const styles = [];
  const visit = (url) => {
    const file = path.join(site, url);
    if (styles.includes(url)) return;
    styles.push(url);
    const css = fs.readFileSync(file, "utf8");
    for (const m of css.matchAll(/@import\s+(?:url\()?["']([^"']+)["']/g)) {
      visit(path.posix.join(path.posix.dirname(url), m[1]));
    }
  };
  for (const m of html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)) visit(m[1]);
  const jsDir = path.join(site, "assets/js/portal");
  const sources = styles.map((u) => fs.readFileSync(path.join(site, u), "utf8"));
  const all = [...sources, html, ...fs.readdirSync(jsDir).filter((f) => f.endsWith(".js")).map((f) => fs.readFileSync(path.join(jsDir, f), "utf8"))];
  const defined = new Set();
  for (const s of all) {
    for (const m of s.matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]);
    for (const m of s.matchAll(/setProperty\(\s*["'](--[\w-]+)/g)) defined.add(m[1]);
  }
  const missing = [];
  for (const s of all) for (const m of s.matchAll(/var\(\s*(--[\w-]+)/g)) if (!defined.has(m[1])) missing.push(m[1]);
  assert.deepEqual([...new Set(missing)], []);
  const sw = fs.readFileSync(path.join(site, "portal/sw.js"), "utf8");
  const shell = JSON.parse(sw.match(/const SHELL_URLS = (\[[\s\S]*?\]);/)[1]);
  for (const u of styles) assert.ok(shell.includes(u), `${u} is not cached for offline use`);
  const portal = fs.readFileSync(path.join(site, "assets/css/portal.css"), "utf8");
  const modal = portal.match(/\.mg-modal\s*\{([^}]*)\}/)[1];
  assert.match(modal, /background:\s*#ffffff\s*;/);
});
console.log(`${passed}/${passed + failed} cleanup and CSS tests passed.`);
if (failed) process.exit(1);
