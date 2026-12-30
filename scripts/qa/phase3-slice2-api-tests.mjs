import fs from "node:fs";
import crypto from "node:crypto";
import zlib from "node:zlib";
import target, { requirePreview } from "../test-target.mjs";
import { qaRateHeaders } from "./qa-rate-key.mjs";
requirePreview("phase3-slice2-api-tests.mjs");

const API = target.api;
const ORIGIN = target.site;
const credFile = "/workspace/migranja-portal-api/.sample-staff-preview";
const byEmail = {};
let lastEmail = "";
for (const line of fs.readFileSync(credFile, "utf8").split(/\r?\n/)) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { byEmail[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
const findCred = (pat) => { const e = Object.keys(byEmail).find((x) => pat.test(x)); return { email: e, password: byEmail[e] }; };
async function login(pat) {
  const res = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: JSON.stringify(findCred(pat)) });
  const d = await res.json();
  if (!res.ok) throw new Error(`login failed ${res.status}`);
  return d.token;
}
async function req(token, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...qaRateHeaders() },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("json") ? await res.json().catch(() => ({})) : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}
const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const runsFile = "/workspace/migranja-v2/phase3/runs/slice2-runs.json";
const saved = fs.existsSync(runsFile) ? JSON.parse(fs.readFileSync(runsFile, "utf8")) : { runs: [], quotes: {}, contracts: {} };
saved.runs.push(run);
const saveRuns = () => fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));
saveRuns();
const results = [];
async function test(id, fn) {
  try { await fn(); results.push({ id, ok: true }); console.log(`PASS  ${id}`); }
  catch (err) { results.push({ id, ok: false }); console.error(`FAIL  ${id}: ${err && err.message || err}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

// Minimal PNG writer for signature samples.
function crc32(buf) { return zlib.crc32 ? zlib.crc32(buf) : 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function png(width, height, draw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * (width * 4 + 1) + 1 + x * 4;
      const ink = draw(x, y);
      raw[o] = ink ? 20 : 255; raw[o + 1] = ink ? 20 : 255; raw[o + 2] = ink ? 20 : 255; raw[o + 3] = 255;
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const dataUrl = (buf) => `data:image/png;base64,${buf.toString("base64")}`;
const signaturePng = png(400, 160, (x, y) => Math.abs(y - (80 + 40 * Math.sin(x / 18))) < 3 && x > 20 && x < 380);
const blankPng = png(400, 160, () => false);
const dotPng = png(400, 160, (x, y) => Math.abs(x - 200) < 3 && Math.abs(y - 80) < 3);

// JPEG with an APP1 EXIF segment, and a PDF.
function jpegWithExif() {
  const exif = Buffer.from("Exif\0\0GPS-SECRET-LOCATION", "latin1");
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, exif.length + 2]), exif]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.from([0xff, 0xd9])]);
}
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "latin1");

const [tOwner, tAdmin, tStaff] = await Promise.all([login(/qa-owner|owner/i), login(/ana|admin/i), login(/carlo/i)]);
const S = {};

await test("Setup: sample quote, contract and client link", async () => {
  const q = await req(tOwner, "POST", "/api/quotes", { client_name: `${run} Slice2 Client`, event_date: "2027-07-10", venue: "Grand Pavilion", lines: [{ label: "Garden Package", qty: 1, unit_price: 70000 }] });
  assert(q.status === 201, `quote ${q.status}`);
  S.quote = q.data.quote;
  saved.quotes[S.quote.id] = S.quote.client_name;
  const c = await req(tOwner, "POST", "/api/contracts", { client_name: `${run} Slice2 Client`, quote_id: S.quote.id, event_date: "2027-07-10", venue: "Grand Pavilion", total: 70000, deposit_due: 35000, terms: "Fifty percent reservation." });
  assert(c.status === 201, `contract ${c.status} ${JSON.stringify(c.data)}`);
  S.contract = c.data.contract;
  const l = await req(tOwner, "POST", "/api/client-links", { contract_id: S.contract.id, test_run: run });
  assert(l.status === 201, `link ${l.status}`);
  S.link = l.data;
  const l2 = await req(tOwner, "POST", "/api/client-links", { contract_id: S.contract.id, test_run: run });
  S.link2 = l2.data;
  saveRuns();
});

await test("C4: proof upload accepts JPG, PNG and PDF, strips image metadata, never marks paid", async () => {
  const before = await req(null, "POST", "/api/client/view", { token: S.link.token });
  assert(before.status === 200 && before.data.signing && before.data.signing.consent_text, `view ${before.status}`);
  S.balanceBefore = before.data.document.balance;
  const jpg = await req(null, "POST", "/api/client/proof", { token: S.link.token, file_base64: jpegWithExif().toString("base64"), filename: "proof.jpg", note: `${run} proof`, test_run: run });
  assert(jpg.status === 201 && jpg.data.proof.status === "pending", `jpg ${jpg.status} ${JSON.stringify(jpg.data)}`);
  S.jpgProof = jpg.data.proof.id;
  const pdfRes = await req(null, "POST", "/api/client/proof", { token: S.link.token, file_base64: pdf.toString("base64"), filename: "proof.pdf", test_run: run });
  assert(pdfRes.status === 201, `pdf ${pdfRes.status}`);
  const bad = await req(null, "POST", "/api/client/proof", { token: S.link.token, file_base64: Buffer.from("hello world, not a file").toString("base64"), test_run: run });
  assert(bad.status === 415, `text file ${bad.status}`);
  const mismatch = await req(null, "POST", "/api/client/proof", { token: S.link.token, file_base64: pdf.toString("base64"), mime: "image/png", test_run: run });
  assert(mismatch.status === 415, `mime mismatch ${mismatch.status}`);
  const big = Buffer.concat([pdf, Buffer.alloc(5 * 1024 * 1024, 0x20)]);
  const bigRes = await req(null, "POST", "/api/client/proof", { token: S.link.token, file_base64: big.toString("base64"), test_run: run });
  assert(bigRes.status === 413, `big ${bigRes.status}`);
  const detail = await req(tOwner, "GET", `/api/payment-proofs/${S.jpgProof}`);
  assert(detail.status === 200 && detail.data.proof.file_data_url, `detail ${detail.status}`);
  const stored = Buffer.from(detail.data.proof.file_data_url.split(",")[1], "base64");
  assert(!stored.includes(Buffer.from("GPS-SECRET-LOCATION")), "EXIF metadata kept");
  assert(Array.isArray(detail.data.schedule) && /record the payment manually/i.test(detail.data.next_step), "review lacks schedule or manual step");
  for (const t of [tAdmin, tStaff]) {
    assert((await req(t, "GET", "/api/payment-proofs")).status === 403, "non-owner list");
    assert((await req(t, "GET", `/api/payment-proofs/${S.jpgProof}`)).status === 403, "non-owner detail");
  }
  const reviewed = await req(tOwner, "POST", `/api/payment-proofs/${S.jpgProof}/reviewed`, {});
  assert(reviewed.status === 200 && reviewed.data.proof.status === "reviewed", `reviewed ${reviewed.status}`);
  const after = await req(null, "POST", "/api/client/view", { token: S.link.token });
  assert(JSON.stringify(after.data.document.balance) === JSON.stringify(S.balanceBefore), "balance changed after proof");
  assert(after.data.proofs.length >= 2, "client proof list");
});

await test("C2 and addition 3: signature checks, one saved signature, signed copies", async () => {
  const view = await req(null, "POST", "/api/client/view", { token: S.link.token });
  const signing = view.data.signing;
  assert(signing.available && signing.document_hash, "signing not available");
  const base = { token: S.link.token, signer_name: "Sample Signer", consent: true, consent_text: signing.consent_text, version_id: signing.version_id, document_hash: signing.document_hash, test_run: run };
  for (const [label, img] of [["blank", blankPng], ["dot", dotPng]]) {
    const r = await req(null, "POST", "/api/client/sign", { ...base, signature_png: dataUrl(img) });
    assert(r.status === 400, `${label} signature ${r.status}`);
  }
  const jpegSig = await req(null, "POST", "/api/client/sign", { ...base, signature_png: `data:image/jpeg;base64,${jpegWithExif().toString("base64")}` });
  assert(jpegSig.status === 400, `jpeg signature ${jpegSig.status}`);
  const huge = await req(null, "POST", "/api/client/sign", { ...base, signature_png: dataUrl(png(1700, 900, (x, y) => y === 400)) });
  assert(huge.status === 400, `oversize signature ${huge.status}`);
  const noConsent = await req(null, "POST", "/api/client/sign", { ...base, consent: false, signature_png: dataUrl(signaturePng) });
  assert(noConsent.status === 400, `no consent ${noConsent.status}`);
  const noName = await req(null, "POST", "/api/client/sign", { ...base, signer_name: "", signature_png: dataUrl(signaturePng) });
  assert(noName.status === 400, `no name ${noName.status}`);

  const stale = await req(null, "POST", "/api/client/sign", { ...base, document_hash: "0".repeat(64), signature_png: dataUrl(signaturePng) });
  assert(stale.status === 409 && stale.data.code === "contract_changed", `stale hash ${stale.status}`);

  const attempts = await Promise.all([1, 2, 3].map(() => req(null, "POST", "/api/client/sign", { ...base, signature_png: dataUrl(signaturePng) })));
  const created = attempts.filter((r) => r.status === 201).length;
  assert(created === 1 && attempts.every((r) => r.status === 201 || r.status === 409), `concurrent signing created ${created}`);
  const repeat = await req(null, "POST", "/api/client/sign", { ...base, signature_png: dataUrl(signaturePng) });
  assert(repeat.status === 409, `repeat ${repeat.status}`);

  const clientCopy = await req(null, "POST", "/api/client/signed-copy", { token: S.link2.token });
  assert(clientCopy.status === 200, `client copy ${clientCopy.status}`);
  const copy = clientCopy.data.signed_copy;
  assert(copy.signer_name === "Sample Signer" && copy.consent_text === signing.consent_text && /Asia\/Manila$/.test(copy.signed_at_manila), "copy fields");
  assert(copy.document_hash === signing.document_hash && copy.contract.number === S.contract.number && copy.signature_png.startsWith("data:image/png;base64,"), "copy snapshot");
  assert(!("ip" in copy) && !("user_agent" in copy), "client copy exposes ip");
  const ownerCopy = await req(tOwner, "GET", `/api/contracts/${S.contract.id}/signed-copy`);
  assert(ownerCopy.status === 200 && ownerCopy.data.signed_copy.document_hash === copy.document_hash && "user_agent" in ownerCopy.data.signed_copy, `owner copy ${ownerCopy.status}`);
  assert((await req(tAdmin, "GET", `/api/contracts/${S.contract.id}/signed-copy`)).status === 403, "admin signed copy");
  const contracts = await req(tOwner, "GET", "/api/contracts");
  const row = (contracts.data.contracts || []).find((c) => c.id === S.contract.id);
  assert(row && row.status === "signed", `contract status ${row && row.status}`);
  const version = await req(tOwner, "POST", `/api/contracts/${S.contract.id}/new-version`, {});
  assert(version.status === 409, `new version after signing ${version.status}`);
});

await test("Editing a contract automatically creates a new version; signing requires its exact id and hash", async () => {
  const q = await req(tOwner, "POST", "/api/quotes", { client_name: `${run} Changed Client`, lines: [{ label: "Original item", qty: 1, unit_price: 30000 }] });
  assert(q.status === 201, `quote ${q.status}`);
  saved.quotes[q.data.quote.id] = q.data.quote.client_name;
  const c = await req(tOwner, "POST", "/api/contracts", { client_name: `${run} Changed Client`, quote_id: q.data.quote.id, event_date: "2027-08-01", total: 30000, deposit_due: 15000, terms: "Original terms." });
  assert(c.status === 201, `contract ${c.status}`);
  const id = c.data.contract.id;
  saved.contracts[id] = c.data.contract.client_name;
  saveRuns();
  const l = await req(tAdmin, "POST", "/api/client-links", { contract_id: id, test_run: run });
  const get = async () => (await req(null, "POST", "/api/client/view", { token: l.data.token })).data.signing;
  const v1 = await get();
  assert(v1.version === 1 && v1.version_id, "initial version missing");

  const edit = await req(tOwner, "PATCH", `/api/contracts/${id}`, { terms: "Updated terms." });
  assert(edit.status === 200 && edit.data.version === 2, `edit ${edit.status} ${JSON.stringify(edit.data)}`);
  const v2 = await get();
  assert(v2.version === 2 && v2.version_id === edit.data.version_id && v2.version_id !== v1.version_id && v2.document_hash !== v1.document_hash, "edit did not create version 2");

  const same = await req(tOwner, "PATCH", `/api/contracts/${id}`, { terms: "Updated terms." });
  assert(same.status === 200 && same.data.version_id === v2.version_id, "unchanged save created a version");

  const amount = await req(tOwner, "PATCH", `/api/contracts/${id}`, { total: 32000 });
  assert(amount.status === 200 && amount.data.version === 3, `amount edit ${amount.status}`);
  const lineEdit = await req(tOwner, "PATCH", `/api/quotes/${q.data.quote.id}`, { lines: [{ label: "Updated item", qty: 1, unit_price: 32000 }] });
  assert(lineEdit.status === 200, `quote lines edit ${lineEdit.status} ${JSON.stringify(lineEdit.data)}`);
  const v3 = await get();
  assert(v3.version > 3 && v3.version_id !== v2.version_id, "quote line change did not create a version");

  const body = { token: l.data.token, signer_name: "Sample Signer", consent: true, consent_text: v1.consent_text, signature_png: dataUrl(signaturePng), test_run: run };
  for (const [label, extra] of [
    ["old version", { version_id: v1.version_id, document_hash: v1.document_hash }],
    ["old id, current hash", { version_id: v1.version_id, document_hash: v3.document_hash }],
    ["current id, old hash", { version_id: v3.version_id, document_hash: v1.document_hash }],
    ["missing id", { document_hash: v3.document_hash }]
  ]) {
    const r = await req(null, "POST", "/api/client/sign", { ...body, ...extra });
    assert(r.status === 409 && r.data.code === "contract_changed", `${label}: ${r.status} ${JSON.stringify(r.data)}`);
  }
  const nv = await req(tAdmin, "POST", `/api/contracts/${id}/new-version`, {});
  assert(nv.status === 200 && nv.data.version === v3.version + 1 && nv.data.version_id !== v3.version_id, `new version ${nv.status}`);
  const signed = await req(null, "POST", "/api/client/sign", { ...body, version_id: nv.data.version_id, document_hash: nv.data.document_hash });
  assert(signed.status === 201, `sign new version ${signed.status} ${JSON.stringify(signed.data)}`);
  const copy = await req(tOwner, "GET", `/api/contracts/${id}/signed-copy`);
  const doc = copy.data.signed_copy;
  assert(doc && doc.contract.version_id === nv.data.version_id && doc.contract.version === nv.data.version, "signed copy version mismatch");
  assert(doc.contract.terms === "Updated terms." && doc.contract.total === 32000 && doc.contract.lines[0].label === "Updated item", "signed copy content mismatch");
  assert(crypto.createHash("sha256").update(JSON.stringify(doc.contract)).digest("hex") === doc.document_hash, "signed copy hash mismatch");
  const locked = await req(tOwner, "PATCH", `/api/contracts/${id}`, { terms: "After signing." });
  assert(locked.status === 409, `editing signed contract ${locked.status}`);
});

await test("S2-2: PDF proofs drop trailing data and metadata and are served as attachments", async () => {
  const xmp = "<x:xmpmeta>XMP-PRIVATE-AUTHOR</x:xmpmeta>";
  const content = "BT (Visible payment) Tj ET";
  const cleanBase = [
    "%PDF-1.4",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>\nendobj",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 6 0 R >>\nendobj",
    "4 0 obj\n<< /Title (PRIVATE-TITLE (nested)) /Author (PRIVATE-AUTHOR) >>\nendobj",
    `5 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${xmp.length} >>\nstream\n${xmp}\nendstream\nendobj`,
    `6 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj`,
    "xref\n0 1\n0000000000 65535 f ",
    "trailer\n<< /Root 1 0 R /Info 4 0 R >>\nstartxref\n0\n%%EOF\n"
  ].join("\n");
  for (const [label, base, expected] of [
    ["simple", cleanBase, "stripped"],
    ["complex", cleanBase.replace("/Info 4 0 R", "/Info 4 0 R /Prev 0"), "truncated-only"]
  ]) {
    const upload = await req(null, "POST", "/api/client/proof", {
      token: S.link.token, file_base64: Buffer.from(base + "<script>trailing</script>").toString("base64"),
      filename: "proof.pdf", test_run: run
    });
    assert(upload.status === 201, `${label} upload ${upload.status} ${JSON.stringify(upload.data)}`);
    assert(upload.data.proof.pdf_metadata === expected, `${label} metadata result ${JSON.stringify(upload.data)}`);
    const detail = await req(tOwner, "GET", `/api/payment-proofs/${upload.data.proof.id}`);
    assert(detail.status === 200, `detail ${detail.status}`);
    assert(/^attachment;/.test(detail.headers.get("content-disposition") || ""), "missing attachment disposition");
    assert(detail.headers.get("x-content-type-options") === "nosniff", "missing nosniff");
    const stored = Buffer.from(detail.data.proof.file_data_url.split(",")[1], "base64").toString("latin1");
    assert(stored.length === base.length && stored.endsWith("%%EOF\n") && !stored.includes("trailing"), `${label} trailing data`);
    assert(stored.includes(content), "document content changed");
    if (label === "simple") {
      for (const secret of ["PRIVATE-TITLE", "PRIVATE-AUTHOR", "XMP-PRIVATE-AUTHOR", "/Info", "/Metadata"]) assert(!stored.includes(secret), `kept ${secret}`);
    } else {
      assert(stored === base, "fallback should only truncate");
      const audit = await req(tOwner, "GET", "/api/audit?limit=100");
      assert(audit.data.entries.some((e) => e.entity_id === upload.data.proof.id && e.action === "payment_proof.pdf_truncated_only"), "fallback not recorded");
    }
  }
});

await test("C8: a revoked link blocks viewing, uploads, signing and signed copies", async () => {
  const c = await req(tOwner, "POST", "/api/contracts", { client_name: `${run} Revoked Client`, total: 20000, deposit_due: 10000 });
  const l = await req(tOwner, "POST", "/api/client-links", { contract_id: c.data.contract.id, test_run: run });
  const token = l.data.token;
  assert((await req(null, "POST", "/api/client/view", { token })).status === 200, "before revoke");
  assert((await req(tOwner, "POST", `/api/client-links/${l.data.link.id}/revoke`, {})).status === 200, "revoke");
  const view = await req(null, "POST", "/api/client/view", { token });
  for (const [path, body] of [
    ["/api/client/proof", { token, file_base64: pdf.toString("base64"), test_run: run }],
    ["/api/client/sign", { token, signer_name: "Sample Signer", consent: true, signature_png: dataUrl(signaturePng), test_run: run }],
    ["/api/client/signed-copy", { token }]
  ]) {
    const r = await req(null, "POST", path, body);
    assert(r.status === 404 && r.data.message === view.data.message, `${path} after revoke ${r.status}`);
  }
});

await test("C5: follow-ups and quote expiry use Manila dates, Owner and Admin only", async () => {
  const lead = await req(tAdmin, "POST", "/api/leads", { name: `${run} Follow-up Lead`, contact: "0917-000-0003", test_run: run });
  assert(lead.status === 201 || lead.status === 200, `lead ${lead.status} ${JSON.stringify(lead.data)}`);
  const leadId = (lead.data.lead || lead.data).id;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const set = await req(tAdmin, "POST", `/api/leads/${leadId}/follow-up`, { follow_up_on: today, test_run: run });
  assert(set.status === 200, `set follow-up ${set.status}`);
  const list = await req(tOwner, "GET", "/api/follow-ups");
  assert(list.status === 200 && list.data.today === today, `list ${list.status} ${list.data.today} vs ${today}`);
  assert(list.data.leads.some((x) => x.id === leadId && x.follow_up_on === today), "lead missing from follow-ups");
  assert((await req(tAdmin, "GET", "/api/follow-ups")).status === 200, "admin follow-ups");
  assert((await req(tStaff, "GET", "/api/follow-ups")).status === 403, "staff follow-ups");
  assert((await req(null, "GET", "/api/follow-ups")).status === 401, "anonymous follow-ups");
  assert(list.data.leads.find((x) => x.id === leadId).due === true, "today's follow-up not due");
  const makeLead = async (label) => {
    const r = await req(tAdmin, "POST", "/api/leads", { name: `${run} ${label}`, contact: "0917-000-0003", test_run: run });
    assert(r.status === 201 || r.status === 200, `lead ${label} ${r.status}`);
    return (r.data.lead || r.data).id;
  };
  const past = await makeLead("Past follow-up");
  const future = await makeLead("Future follow-up");
  const none = await makeLead("No follow-up");
  const offset = (n) => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  for (const [id, day] of [[past, offset(-1)], [future, offset(1)]]) {
    const r = await req(tAdmin, "POST", `/api/leads/${id}/follow-up`, { follow_up_on: day, test_run: run });
    assert(r.status === 200, `set follow-up ${r.status}`);
  }
  for (const token of [tOwner, tAdmin]) {
    const r = await req(token, "GET", "/api/follow-ups");
    assert(r.status === 200 && r.data.timezone === "Asia/Manila", "follow-up timezone");
    assert(r.data.leads.find((x) => x.id === past)?.due === true, "past follow-up not due");
    assert(r.data.leads.find((x) => x.id === future)?.due === false, "future follow-up marked due");
    assert(!r.data.leads.some((x) => x.id === none), "undated lead in scheduled list");
    const u = (r.data.no_follow_up_date || []).find((x) => x.id === none);
    assert(u && u.due === false && u.follow_up_on === null, "undated lead missing from separate group");
  }
  const bad = await req(tOwner, "POST", `/api/leads/${leadId}/follow-up`, { follow_up_on: "tomorrow" });
  assert(bad.status === 400, `bad date ${bad.status}`);
});

await test("S2-1: signed contracts reject status changes and lock linked quote lines and prices", async () => {
  assert(S.contract && S.quote, "setup missing");
  for (const status of ["draft", "sent"]) {
    const r = await req(tOwner, "PATCH", `/api/contracts/${S.contract.id}`, { status });
    assert([409, 422].includes(r.status), `signed -> ${status}: ${r.status} ${JSON.stringify(r.data)}`);
  }
  const lines = await req(tOwner, "PATCH", `/api/quotes/${S.quote.id}`, { lines: [{ label: "Changed item", qty: 1, unit_price: 1 }] });
  assert([409, 422].includes(lines.status), `signed quote lines ${lines.status} ${JSON.stringify(lines.data)}`);
  const discount = await req(tOwner, "PATCH", `/api/quotes/${S.quote.id}`, { discount: 100 });
  assert([409, 422].includes(discount.status), `signed quote discount ${discount.status}`);
  const contracts = await req(tOwner, "GET", "/api/contracts");
  assert(contracts.data.contracts.find((c) => c.id === S.contract.id)?.status === "signed", "signed status changed");
  const quotes = await req(tOwner, "GET", "/api/quotes");
  const q = quotes.data.quotes.find((x) => x.id === S.quote.id);
  assert(q && Number(q.total) === 70000 && !String(q.items).includes("Changed item"), "signed quote changed");
});

await test("S2-1: cancelling a signed contract requires a reason and is audited", async () => {
  const c = await req(tOwner, "POST", "/api/contracts", { client_name: `${run} Cancel Client`, event_date: "2027-07-10", venue: "Grand Pavilion", total: 1000, deposit_due: 500, terms: "Sample terms." });
  assert(c.status === 201, `contract ${c.status}`);
  const id = c.data.contract.id;
  saved.contracts[id] = c.data.contract.client_name;
  saveRuns();
  const l = await req(tOwner, "POST", "/api/client-links", { contract_id: id, test_run: run });
  assert(l.status === 201, `link ${l.status}`);
  const v = await req(null, "POST", "/api/client/view", { token: l.data.token });
  const signing = v.data.signing;
  const signed = await req(null, "POST", "/api/client/sign", { token: l.data.token, signer_name: "Sample Signer", consent: true, consent_text: signing.consent_text, version_id: signing.version_id, document_hash: signing.document_hash, signature_png: dataUrl(signaturePng), test_run: run });
  assert(signed.status === 201, `sign ${signed.status} ${JSON.stringify(signed.data)}`);
  for (const extra of [{}, { reason: "   " }]) {
    const r = await req(tOwner, "PATCH", `/api/contracts/${id}`, { status: "cancelled", ...extra });
    assert([409, 422].includes(r.status), `cancel without reason ${r.status}`);
  }
  const reason = `${run} Client cancelled the event`;
  const cancelled = await req(tOwner, "PATCH", `/api/contracts/${id}`, { status: "cancelled", reason });
  assert(cancelled.status === 200 && cancelled.data.contract.status === "cancelled", `cancel ${cancelled.status} ${JSON.stringify(cancelled.data)}`);
  const audit = await req(tOwner, "GET", "/api/audit?limit=100");
  assert(audit.status === 200, `audit ${audit.status}`);
  const entries = audit.data.entries.filter((e) => e.entity_id === id && e.action === "contract.cancel");
  assert(entries.length === 1 && JSON.parse(entries[0].detail).reason === reason && entries[0].role === "owner", "cancellation audit missing");
  const stored = (await req(tOwner, "GET", "/api/contracts")).data.contracts.find((x) => x.id === id);
  assert(stored && stored.status === "cancelled", "cancelled status was not saved");
  const reopen = await req(tOwner, "PATCH", `/api/contracts/${id}`, { status: "signed" });
  assert([409, 422].includes(reopen.status), `reopen cancelled contract ${reopen.status}`);
  const copy = await req(tOwner, "GET", `/api/contracts/${id}/signed-copy`);
  assert(copy.status === 200, `signed copy after cancellation ${copy.status}`);
});

await test("S2-1: blank or invalid cancellation reasons always return 422 and leave the contract signed", async () => {
  const invalid = [
    { reason: "" }, { reason: " " }, { reason: "   " }, { reason: "\t\n\r" },
    { reason: "\u00a0\u3000" }, { reason: null }, { reason: 0 }, { reason: [] },
    { cancellation_reason: "  " }, { reason: "x".repeat(501) }
  ];
  for (const extra of invalid) {
    const r = await req(tOwner, "PATCH", `/api/contracts/${S.contract.id}`, { status: "cancelled", ...extra });
    assert(r.status === 422 && r.data.code === "cancel_reason_required", `invalid reason ${JSON.stringify(extra).slice(0, 80)}: ${r.status}`);
  }
  const stored = (await req(tOwner, "GET", "/api/contracts")).data.contracts.find((x) => x.id === S.contract.id);
  assert(stored && stored.status === "signed", "invalid cancellation changed the contract");
  const audit = await req(tOwner, "GET", "/api/audit?limit=100");
  assert(!audit.data.entries.some((e) => e.entity_id === S.contract.id && e.action === "contract.cancel"), "invalid cancellation was audited as cancelled");
});

// Record this run's documents for cleanup.
{
  const contracts = await req(tOwner, "GET", "/api/contracts");
  for (const c of contracts.data.contracts || []) {
    if (String(c.client_name || "").startsWith(run + " ")) saved.contracts[c.id] = c.client_name;
  }
  saveRuns();
}

const passed = results.filter((r) => r.ok).length;
console.log(`\nPHASE 3 SLICE 2 API SUITE: ${passed}/${results.length} passed (test_run=${run})`);
if (passed !== results.length) process.exit(1);
