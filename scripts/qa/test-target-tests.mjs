// Offline checks for test target selection. All network requests are mocked.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const helper = pathToFileURL(fileURLToPath(new URL("../test-target.mjs", import.meta.url))).href;
let passed = 0;
function run(args, env, code) {
  const base = { ...process.env };
  for (const k of ["PORTAL_API_URL", "PORTAL_URL", "CONFIRM_LIVE_TESTS", "PREVIEW_CREDENTIALS_FILE", "LIVE_CREDENTIALS_FILE"]) delete base[k];
  const prelude = `
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url?.url || url);
      calls.push(u);
      if (u.endsWith("/redirect-live")) return new Response(null, {status:302, headers:{location:"https://www.migranjaevents.com/portal/"}});
      if (u.endsWith("/redirect-preview")) return new Response(null, {status:308, headers:{location:"/portal/"}});
      if (u.startsWith("https://migranja-preview.pages.dev/fail")) throw new TypeError("mock");
      return new Response("mock", {status:200});
    };
  `;
  return spawnSync(process.execPath, ["--input-type=module", "-e", prelude + `\nprocess.argv = [process.argv[0], "test", ...${JSON.stringify(args)}];\n` + code], {
    env: { ...base, ...env }, encoding: "utf8", timeout: 15000
  });
}
function test(name, fn) {
  try { fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { console.error(`FAIL  ${name} — ${e.message}`); process.exitCode = 1; }
}
const load = `const m = await import(${JSON.stringify(helper)});`;
const live = { api: "https://migranja-portal.migranja-events.workers.dev", site: "https://www.migranjaevents.com" };

test("default target is preview", () => {
  const r = run([], {}, load + `console.log(JSON.stringify({...m.default, credentials:m.smokeCredentials()}));`);
  assert.equal(r.status, 0, r.stderr);
  const t = JSON.parse(r.stdout);
  assert.equal(t.name, "preview");
  assert.equal(t.api, "https://migranja-portal-preview.migranja-events.workers.dev");
  assert.equal(t.portal, "https://migranja-preview.pages.dev/portal/");
  assert.match(t.credentials, /\.sample-staff-preview$/);
});
test("live requires both the flag and confirmation", () => {
  for (const [args, env] of [
    [["--target=live"], {}],
    [["--target=live"], {CONFIRM_LIVE_TESTS:"true"}],
    [["--live"], {CONFIRM_LIVE_TESTS:"yes"}],
    [[], {CONFIRM_LIVE_TESTS:"yes", PORTAL_API_URL:live.api}],
    [[], {PORTAL_URL:live.site + "/portal/"}],
    [["--target=other"], {}],
    [["--target"], {}]
  ]) {
    const r = run(args, env, load);
    assert.equal(r.status, 1, JSON.stringify([args, env, r.stdout, r.stderr]));
  }
  const r = run(["--target=live"], {CONFIRM_LIVE_TESTS:"yes"}, load + "console.log(JSON.stringify(m.default));");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).api, live.api);
});
test("preview mode blocks live requests and redirects", () => {
  const r = run([], {}, load + `
    const out = [];
    for (const u of [${JSON.stringify(live.api + "/api/auth/login")}, "https://migranjaevents.com/", "https://migranja-preview.pages.dev/redirect-live", "https://migranja-preview.pages.dev/redirect-preview"]) {
      try { const res = await fetch(u, {method: u.includes("login") ? "POST" : "GET"}); out.push(await res.text()); }
      catch (e) { out.push(e.message); }
    }
    console.log(JSON.stringify({out, calls, args:m.browserArgs}));
  `);
  assert.equal(r.status, 0, r.stderr);
  const t = JSON.parse(r.stdout);
  for (const x of t.out.slice(0, 3)) assert.match(x, /Blocked live request/);
  assert.equal(t.out[3], "mock");
  assert.ok(t.calls.every(u => u.startsWith("https://migranja-preview.pages.dev/")));
  assert.match(t.args[0], /MAP migranjaevents\.com ~NOTFOUND/);
});
test("every test script refuses an unconfirmed live target", () => {
  for (const file of ["../smoke.mjs", "../ui-smoke.mjs", "./preview-fixtures.mjs", "./phase1-api-tests.mjs", "./phase1-browser-tests.mjs", "./phase1-round1b-tests.mjs", "./phase1-round2-tests.mjs", "./phase1-low-tests.mjs", "./phase2-api-tests.mjs", "./phase2-browser-tests.mjs", "./phase2-b28-tests.mjs", "./accounting-regression-tests.mjs", "./accounting-preview-tests.mjs", "./phase2-fixes-tests.mjs", "./phase2-cleanup-css-tests.mjs"]) {
    const url = pathToFileURL(fileURLToPath(new URL(file, import.meta.url))).href;
    const r = run(["--target=live"], {}, `await import(${JSON.stringify(url)});`);
    assert.equal(r.status, 1, `${file}: ${r.stderr}`);
    assert.match(r.stderr, /Refusing to run tests against live/, file);
    const p = run([], {PORTAL_API_URL:live.api}, `await import(${JSON.stringify(url)});`);
    assert.equal(p.status, 1, `${file}: ${p.stderr}`);
    assert.match(p.stderr, /does not match the preview target/, file);
  }
});
console.log(`${passed}/4 target tests passed.`);
