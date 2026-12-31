// Local-only: payment proofs inherit sample/real status from the trusted client-link context.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { requirePreview } from "../test-target.mjs";
import { localClientPortal } from "./fixtures/phase3-offline.mjs";
requirePreview("phase3-proof-sample-offline.mjs");

// The public v2 routes remain closed outside preview. Load a private local copy to test
// the underlying write handler in both modes without changing that gate.
const sourceUrl = new URL("../../src/phase3.js", import.meta.url);
let source = fs.readFileSync(sourceUrl, "utf8");
source = source.replace(/from "\.\/([^"]+)"/g, (_, name) => `from "${new URL(name, sourceUrl).href}"`);
source += "\nexport { clientProofUpload, clientSign, loadActiveLink, CONSENT_TEXT };\n";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "proof-sample-"));
let mod;
try {
  const file = path.join(tmp, "phase3.mjs");
  fs.writeFileSync(file, source);
  mod = await import(pathToFileURL(file).href);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]),
  Buffer.from([0xff, 0xd9])
]).toString("base64");

let passed = 0, failed = 0;
async function test(name, fn) {
  const p = localClientPortal();
  try { await fn(p); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
  finally { p.db.close(); }
}

function setup(p, { link = 0, contract = 0, quoteOnly = false, quote = 0 } = {}) {
  const now = new Date().toISOString();
  p.db.prepare("UPDATE quotes SET is_sample=? WHERE id='q1'").run(quote);
  p.db.prepare("UPDATE client_links SET is_sample=?, quote_id=?, contract_id=? WHERE id='00000000-0000-0000-0000-000000000001'")
    .run(link, quoteOnly ? "q1" : null, quoteOnly ? null : "c1");
  if (!quoteOnly) {
    p.db.prepare("INSERT INTO contracts (id,number,client_name,total,deposit_due,terms,status,created_at,is_sample) VALUES ('c1','C-1','Client',1000,500,'Terms','draft',?,?)").run(now, contract);
  }
}
async function upload(p, preview, extra = {}) {
  const env = { ...p.env, PREVIEW_MODE: preview ? "1" : "0" };
  const body = { token: p.token, file_base64: jpeg, filename: "proof.jpg", mime: "image/jpeg", ...extra };
  const request = new Request("https://preview.example/api/client/proof", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://migranja-preview.pages.dev" },
    body: JSON.stringify(body)
  });
  if (preview) return mod.handleClientSlice2(request, env, new URL(request.url));
  const hash = crypto.createHash("sha256").update(p.token).digest("hex");
  const link = await mod.loadActiveLink(env, hash);
  return mod.clientProofUpload(env, request, link, body);
}
function flags(p) {
  return {
    attachments: p.db.prepare("SELECT is_sample FROM attachments").all().map(r => r.is_sample),
    blobs: p.db.prepare("SELECT is_sample FROM attachment_blobs").all().map(r => r.is_sample),
    proofs: p.db.prepare("SELECT is_sample FROM payment_proofs").all().map(r => r.is_sample),
    files: p.db.prepare("SELECT is_sample FROM payment_proof_files").all().map(r => r.is_sample)
  };
}
async function expect(p, preview, expected, extra = {}) {
  const res = await upload(p, preview, extra);
  assert.equal(res.status, 201, await res.clone().text());
  for (const [table, values] of Object.entries(flags(p))) assert.deepEqual(values, [expected], table);
  const a = p.db.prepare("SELECT storage_backend FROM attachments").get();
  assert.equal(a.storage_backend, preview ? "d1_preview" : "d1");
}

await test("Preview upload stores all proof records as sample", async p => {
  setup(p);
  await expect(p, true, 1);
});
await test("Outside preview, a real contract stores all proof records as real", async p => {
  setup(p);
  await expect(p, false, 0, { is_sample: 1 });
});
await test("Outside preview, a sample contract stores sample proof records", async p => {
  setup(p, { contract: 1 });
  await expect(p, false, 1, { is_sample: 0 });
});
await test("Outside preview, sample client links remain sample", async p => {
  setup(p, { link: 1 });
  await expect(p, false, 1);
});
await test("Outside preview, quote-only links inherit the quote flag", async p => {
  setup(p, { quoteOnly: true, quote: 1 });
  await expect(p, false, 1);
});
await test("Outside preview, a real quote stores a real proof and public v2 routes stay gated", async p => {
  setup(p, { quoteOnly: true });
  await expect(p, false, 0);
  const request = new Request("https://preview.example/api/client/proof", { method: "POST" });
  const res = await mod.handleClientSlice2(request, { ...p.env, PREVIEW_MODE: "0" }, new URL(request.url));
  assert.equal(res.status, 404);
});
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
