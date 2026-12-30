import { requirePreview } from "../test-target.mjs";
requirePreview("phase3-rate-limit-tests.mjs");
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { localClientPortal } from "./fixtures/phase3-offline.mjs";

const p = localClientPortal();
const run = "p2qa-1798631470170-abcd";
const realNow = Date.now;
const windowMs = 15 * 60 * 1000;
const start = Math.floor(realNow() / windowMs) * windowMs;
let now = start + 1000;
Date.now = () => now;
let passed = 0, failed = 0;
async function test(name, fn) {
  try { p.db.exec("DELETE FROM rate_limits"); now = start + 1000; await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.message}`); }
}
const rows = () => p.db.prepare("SELECT key, count, window_start FROM rate_limits ORDER BY key").all();
const digest = (ip) => crypto.createHash("sha256").update(`client-view:${ip}`).digest("hex").slice(0, 32);
const bad = { token: "x" };

await test("Rate limit allows 30 attempts, counts each one, and blocks the 31st", async () => {
  for (let i = 1; i <= 30; i++) {
    assert.equal((await p.view(bad)).status, 404);
    assert.equal(rows()[0].count, i);
  }
  const blocked = await p.view();
  assert.equal(blocked.status, 429);
  assert.ok(!blocked.data.document);
  assert.equal(rows()[0].window_start, String(Math.floor(start / windowMs)));
});

await test("Rate limit stores only a hashed IP key and separates IP addresses", async () => {
  await p.view(bad, "192.0.2.10");
  await p.view(bad, "192.0.2.11");
  assert.deepEqual(rows().map((r) => r.key).sort(), [`cv:${digest("192.0.2.10")}`, `cv:${digest("192.0.2.11")}`].sort());
  assert.ok(rows().every((r) => !r.key.includes("192.0.2.")));
  for (let i = 0; i < 30; i++) await p.view(bad, "192.0.2.10");
  assert.equal((await p.view(bad, "192.0.2.10")).status, 429);
  assert.equal((await p.view(bad, "192.0.2.11")).status, 404);
});

await test("Rate limit holds until the 15-minute window ends, then resets", async () => {
  for (let i = 0; i < 31; i++) await p.view(bad);
  now = start + windowMs - 1;
  assert.equal((await p.view(bad)).status, 429);
  now = start + windowMs;
  assert.equal((await p.view()).status, 200);
  assert.equal(rows()[0].count, 1);
  assert.equal(rows()[0].window_start, String(Math.floor((start + windowMs) / windowMs)));
});

await test("P3-1: caller-supplied test markers never open a separate bucket", async () => {
  p.env.PREVIEW_MODE = "1";
  await p.view({ ...bad, test_run: run });
  await p.view({ ...bad, test_run: "p2qa-1798631470170-ffff" });
  await p.view({ ...bad, test_run: "invalid" });
  const got = Object.fromEntries(rows().map((r) => [r.key, r.count]));
  assert.deepEqual(got, { [`cv:${digest("192.0.2.10")}`]: 3 });
});

await test("P3-1: an unauthenticated new marker still gets 429 after the per-IP limit", async () => {
  for (let i = 0; i < 30; i++) assert.equal((await p.view({ ...bad, test_run: run })).status, 404);
  const fresh = `p2qa-${Date.now()}-0abc`;
  const blocked = await p.view({ token: p.token, test_run: fresh });
  assert.equal(blocked.status, 429);
  assert.ok(!blocked.data.document);
  assert.equal((await p.view({ token: p.token })).status, 429);
  assert.equal(rows().length, 1);
});

await test("Preview gate: client and staff link routes are unavailable outside preview", async () => {
  for (const mode of [undefined, "0", "true"]) {
    const env = { ...p.env, PREVIEW_MODE: mode };
    assert.equal((await p.view({ token: p.token, test_run: run }, "192.0.2.10", env)).status, 404);
    const request = new Request("https://preview.example/api/client-links");
    const res = await p.handlePhase3(request, env, { id: "u", role: "owner" }, new URL(request.url));
    assert.equal(res.status, 404);
  }
  assert.equal(rows().length, 0);
});


await test("QA key: matching preview header uses a separate bucket per test run", async () => {
  p.env.QA_RATE_KEY = "local-test-key";
  for (let i = 0; i < 31; i++) await p.view({ ...bad, test_run: run });
  assert.equal((await p.view({ ...bad, test_run: run })).status, 429);
  const keyed = await p.view({ token: p.token, test_run: run }, "192.0.2.10", p.env, { "X-QA-Rate-Key": "local-test-key" });
  assert.equal(keyed.status, 200);
  const other = await p.view({ token: p.token, test_run: "p2qa-1798631470170-ffff" }, "192.0.2.10", p.env, { "X-QA-Rate-Key": "local-test-key" });
  assert.equal(other.status, 200);
  const keys = rows().map((r) => r.key).sort();
  assert.deepEqual(keys, [`cv:${digest("192.0.2.10")}`, `qa:${run}`, "qa:p2qa-1798631470170-ffff"].sort());
  assert.equal((await p.view({ ...bad, test_run: run })).status, 429);
});

await test("QA key: wrong header, missing secret, or non-preview mode stays on the public IP bucket", async () => {
  p.env.QA_RATE_KEY = "local-test-key";
  for (let i = 0; i < 31; i++) await p.view(bad);
  assert.equal((await p.view({ token: p.token, test_run: run }, "192.0.2.10", p.env, { "X-QA-Rate-Key": "wrong-key" })).status, 429);
  assert.ok(rows().every((r) => r.key.startsWith("cv:")), "wrong key opened a test bucket");
  const noSecret = { ...p.env, QA_RATE_KEY: undefined };
  assert.equal((await p.view({ token: p.token, test_run: run }, "192.0.2.10", noSecret, { "X-QA-Rate-Key": "local-test-key" })).status, 429);
  assert.ok(rows().every((r) => r.key.startsWith("cv:")), "missing secret opened a test bucket");
  const outside = { ...p.env, PREVIEW_MODE: "0", QA_RATE_KEY: "local-test-key" };
  // Outside preview the client route is closed, so the header cannot open a bucket there.
  assert.equal((await p.view({ token: p.token, test_run: run }, "192.0.2.10", outside, { "X-QA-Rate-Key": "local-test-key" })).status, 404);
  assert.ok(rows().every((r) => r.key.startsWith("cv:")));
});

await test("S2-3: each public client route allows the 30th attempt and blocks the 31st", async () => {
  const { handleClientSlice2 } = await import("../../src/phase3.js");
  const paths = ["/api/client/view", "/api/client/proof", "/api/client/sign", "/api/client/signed-copy"];
  for (const path of paths) {
    p.db.exec("DELETE FROM rate_limits");
    const send = async () => {
      const request = new Request(`https://preview.example${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://migranja-preview.pages.dev", "CF-Connecting-IP": "192.0.2.30" },
        body: JSON.stringify({ token: "x" })
      });
      const handle = path === "/api/client/view" ? (await import("../../src/phase3.js")).handleClientPortal : handleClientSlice2;
      return (await handle(request, p.env, new URL(request.url))).status;
    };
    for (let i = 1; i <= 30; i++) assert.equal(await send(), 404, `${path} attempt ${i}`);
    assert.equal(await send(), 429, `${path} attempt 31`);
    assert.equal(await send(), 429, `${path} attempt 32`);
  }
});

Date.now = realNow;
p.db.close();
console.log(`\nPHASE 3 RATE LIMIT SUITE: ${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
