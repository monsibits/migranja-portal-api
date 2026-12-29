// B28: regression and live isolation.
// Optional: --results=<dir> --before=<live counts.json> --after=<live counts.json>
// Count files are produced separately by read-only queries; this test never contacts live.
import target, { requirePreview } from "../test-target.mjs";
requirePreview("phase2-b28-tests.mjs");
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  B28 ${name}`); }
  catch (e) { failed++; console.error(`FAIL  B28 ${name}: ${e.message}`); }
}
const scripts = ["scripts/smoke.mjs", "scripts/ui-smoke.mjs", ...fs.readdirSync(path.join(root, "scripts/qa"))
  .filter((f) => f.endsWith(".mjs") && f !== "phase2-b28-tests.mjs")
  .map((f) => "scripts/qa/" + f)];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "b28-"));
const preload = path.join(tmp, "mock.mjs");
const creds = path.join(tmp, "credentials");
const out = path.join(tmp, "requests.jsonl");
fs.writeFileSync(creds, ["qa-owner", "ana", "admin", "carlo", "liza"].map((n) => `Email: ${n}@sample.invalid\nPassword: mock-only\n`).join("\n"));
fs.writeFileSync(preload, `
import fs from "node:fs";
globalThis.fetch = async (input) => {
  const url = String(input?.url || input);
  fs.appendFileSync(process.env.B28_OUT, JSON.stringify(url) + "\\n");
  process.exit(42);
};
`);
const smokeCreds = path.join(tmp, "smoke-credentials");
fs.writeFileSync(smokeCreds, "Admin SAMPLE\nEmail: ana@sample.invalid\nPassword: mock-only\n\nOwner SAMPLE\nEmail: qa-owner@sample.invalid\nPassword: mock-only\n");
function run(file, args = [], extra = {}) {
  fs.writeFileSync(out, "");
  const env = { ...process.env };
  for (const k of ["PORTAL_API_URL", "PORTAL_URL", "CONFIRM_LIVE_TESTS"]) delete env[k];
  const r = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, path.join(root, file), ...args], {
    cwd: tmp, encoding: "utf8", timeout: 30000,
    env: { ...env, PREVIEW_CREDENTIALS_FILE: file === "scripts/smoke.mjs" || file === "scripts/ui-smoke.mjs" ? smokeCreds : creds, LIVE_CREDENTIALS_FILE: creds, B28_OUT: out, ...extra }
  });
  const requests = fs.readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  return { ...r, requests };
}

try {
  await test("every committed test script uses the shared preview target", () => {
    for (const required of ["phase2-api-tests.mjs", "phase2-browser-tests.mjs", "accounting-regression-tests.mjs", "accounting-preview-tests.mjs"]) {
      assert.ok(scripts.includes("scripts/qa/" + required), required);
    }
    for (const file of scripts) {
      const s = fs.readFileSync(path.join(root, file), "utf8");
      if (file.endsWith("test-target-tests.mjs")) {
        assert.match(s, /test-target\.mjs/);
        continue;
      }
      assert.match(s, /from ["']\.\.?\/test-target\.mjs["']/, file);
    }
  });

  await test("all test scripts refuse unconfirmed live targets without network access", () => {
    for (const file of scripts) {
      if (file.endsWith("test-target-tests.mjs")) {
        // Fully mocked offline suite; it does not contact either environment.
        const r = run(file);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.requests.length, 0);
        continue;
      }
      for (const [args, env] of [
        [["--target=live"], {}],
        [[], { PORTAL_API_URL: "https://migranja-portal.migranja-events.workers.dev" }],
        [[], { PORTAL_URL: "https://www.migranjaevents.com/portal/" }]
      ]) {
        const r = run(file, args, env);
        assert.equal(r.status, 1, `${file}: ${r.status} ${r.stderr}`);
        assert.equal(r.requests.length, 0, file);
        assert.match(r.stderr, /Refusing to run tests against live|does not match the preview target/, file);
      }
    }
  });

  await test("default API tests start on preview and QA tests refuse confirmed live runs", () => {
    for (const file of ["scripts/smoke.mjs", "scripts/qa/phase1-api-tests.mjs",
      "scripts/qa/phase2-api-tests.mjs", "scripts/qa/accounting-preview-tests.mjs"]) {
      const r = run(file);
      assert.equal(r.status, 42, `${file}: ${r.status} ${r.stderr}`);
      assert.ok(r.requests.length > 0, file);
      for (const u of r.requests) assert.ok([target.api, target.site].includes(new URL(u).origin), `${file}: ${u}`);
    }
    for (const file of scripts.filter((f) => f.startsWith("scripts/qa/") && !f.endsWith("test-target-tests.mjs"))) {
      const r = run(file, ["--target=live"], { CONFIRM_LIVE_TESTS: "yes" });
      assert.equal(r.status, 1, `${file}: ${r.status} ${r.stderr}`);
      assert.equal(r.requests.length, 0, file);
      assert.match(r.stderr, /cannot run against live/, file);
    }
  });

  await test("Phase 2 routes are unavailable outside preview mode", async () => {
    const source = fs.readFileSync(path.join(root, "src/phase2.js"), "utf8");
    const start = source.indexOf("export async function handlePhase2");
    assert.ok(start >= 0);
    const ctx = vm.createContext({ json: (body, status) => ({ body, status }) });
    vm.runInContext(source.slice(start).replace("export async function", "async function"), ctx);
    for (const mode of [undefined, "0", ""]) {
      for (const route of ["/api/pos/catalog", "/api/pos/sales", "/api/payment-schedules", "/api/stock-counts", "/api/phase2/devices"]) {
        for (const method of ["GET", "POST"]) {
          const url = new URL(route, target.api);
          const r = await ctx.handlePhase2({ method }, { PREVIEW_MODE: mode }, { role: "owner" }, url);
          assert.equal(r.status, 404, `${mode} ${method} ${route}`);
        }
      }
    }
  });

  if (arg("results")) await test("recorded regression suites all exited successfully", () => {
    const dir = arg("results");
    const lines = fs.readFileSync(path.join(dir, "status"), "utf8").trim().split("\n");
    assert.ok(lines.includes("done"), "Regression run has not finished");
    const required = ["target", "low", "smoke", "ui", "r2", "r1b", "p1api", "p1browser", "csp"];
    for (const name of required) assert.ok(lines.includes(`${name} exit 0`), `${name}: ${lines.find((l) => l.startsWith(name + " ")) || "missing"}`);
  });

  if (arg("before") || arg("after")) await test("read-only live database counts are unchanged", () => {
    assert.ok(arg("before") && arg("after"), "Provide both --before and --after");
    const before = JSON.parse(fs.readFileSync(arg("before"), "utf8"));
    const after = JSON.parse(fs.readFileSync(arg("after"), "utf8"));
    assert.ok(Object.keys(before).length > 0);
    const diff = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[k] !== after[k]) diff[k] = { before: before[k] ?? null, after: after[k] ?? null };
    }
    assert.deepEqual(diff, {});
    console.log(`      ${Object.keys(before).length} live table counts match`);
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`${passed}/${passed + failed} B28 tests passed.`);
if (failed) process.exit(1);
