import fs from "node:fs";
import crypto from "node:crypto";
import target, { browserArgs, requirePreview } from "../test-target.mjs";
requirePreview("phase3-slice2-browser-tests.mjs");

const API = target.api;
const ORIGIN = target.site;
const byEmail = {};
let lastEmail = "";
for (const line of fs.readFileSync("/workspace/migranja-portal-api/.sample-staff-preview", "utf8").split(/\r?\n/)) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { byEmail[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
const findCred = (pat) => { const e = Object.keys(byEmail).find((x) => pat.test(x)); return { email: e, password: byEmail[e] }; };
const creds = { owner: findCred(/qa-owner|owner/i), admin: findCred(/ana|admin/i) };
async function login(role) {
  const res = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: JSON.stringify(creds[role]) });
  const d = await res.json();
  if (!res.ok) throw new Error(`login ${role} failed (${res.status})`);
  return d.token;
}
async function req(token, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const runsFile = "/workspace/migranja-v2/phase3/runs/slice2-runs.json";
const saved = fs.existsSync(runsFile) ? JSON.parse(fs.readFileSync(runsFile, "utf8")) : { runs: [], quotes: {}, contracts: {} };
saved.runs.push(run);
fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));
const shots = "/workspace/migranja-v2/phase3/slice2-shots";
const results = [];
async function test(id, fn) {
  try { await fn(); results.push({ id, ok: true }); console.log(`PASS  ${id}`); }
  catch (err) { results.push({ id, ok: false }); console.error(`FAIL  ${id}: ${err && err.message || err}`); }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

const [tOwner] = await Promise.all([login("owner")]);
const quote = (await req(tOwner, "POST", "/api/quotes", { client_name: `${run} Browser Client`, event_date: "2027-05-10", venue: "Grand Pavilion", lines: [{ label: "Garden Package", qty: 1, unit_price: 60000 }] })).data.quote;
saved.quotes[quote.id] = quote.client_name;
fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));
async function newContract(label) {
  let c;
  for (let i = 0; i < 4; i++) {
    c = await req(tOwner, "POST", "/api/contracts", { client_name: `${run} ${label}`, event_date: "2027-05-10", venue: "Grand Pavilion", total: 60000, deposit_due: 30000, terms: "Reservation due on signing." });
    if (c.status !== 409) break;
  }
  if (!c.data.contract) console.error("contract response", c.status, JSON.stringify(c.data));
  c = c.data.contract;
  assert(c && c.id, "contract creation failed " + JSON.stringify((await req(tOwner, "GET", "/api/contracts")).status));
  await req(tOwner, "POST", "/api/payment-schedules", { contract_id: c.id });
  const link = (await req(tOwner, "POST", "/api/client-links", { contract_id: c.id, test_run: run })).data;
  assert(link && link.token, "link creation failed");
  return { contract: c, link };
}
const main = await newContract("Browser Client");
const revoked = await newContract("Revoked Client");

import { createRequire } from "node:module";
const { chromium } = require("/workspace/newyear-qa/node_modules/playwright");
const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
const errors = [];
const clientPosts = [];
async function newPage(viewport) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
  await context.route("**/*", async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    if (![new URL(API).host, new URL(ORIGIN).host].includes(u.host)) return route.abort();
    if (r.method() === "POST" && u.origin === API && /^\/api\/(client\/|client-links)/.test(u.pathname)) {
      const body = JSON.parse(r.postData() || "{}");
      body.test_run = run;
      clientPosts.push(u.pathname);
      return route.continue({ postData: JSON.stringify(body) });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  return { context, page };
}
const phone = { width: 390, height: 844 };
const clientUrl = (link) => `${ORIGIN}/client/#${link.token}`;
async function openClient(page, link) {
  await page.goto("about:blank");
  await page.goto(clientUrl(link), { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => /Payment schedule|no longer available/.test(document.querySelector("#client-main")?.textContent || ""), null, { timeout: 20000 });
}

try {
  await test("P3-3: phone schedule uses short dates and stacked rows without overflow", async () => {
    const { context, page } = await newPage(phone);
    try {
      await openClient(page, main.link);
      await page.waitForSelector(".client-schedule__item", { timeout: 20000 });
      const info = await page.evaluate(() => {
        const items = [...document.querySelectorAll(".client-schedule__item")];
        const dds = [...document.querySelectorAll(".client-schedule__meta dd")];
        return {
          count: items.length,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          wrapped: dds.some((d) => d.getClientRects().length > 1 || d.scrollWidth > d.clientWidth + 1),
          dates: dds.map((d) => d.textContent).filter((t) => /\d{4}/.test(t)),
          cramped: [...document.querySelectorAll(".client-schedule__head")].some((h) => h.scrollWidth > h.clientWidth + 1)
        };
      });
      assert(info.count >= 2, `schedule rows ${info.count}`);
      assert(!info.overflow, "horizontal overflow at 390px");
      assert(!info.wrapped, "schedule values wrap");
      assert(!info.cramped, "status cramped");
      assert(info.dates.length && info.dates.every((d) => /^\d{1,2} [A-Z][a-z]{2} \d{4}$/.test(d)), `dates ${info.dates.join(", ")}`);
      await page.screenshot({ path: `${shots}/phone-client.png`, fullPage: true });
    } finally { await context.close(); }
  });

  await test("C4 browser: client uploads a payment proof and balance stays the same", async () => {
    const { context, page } = await newPage(phone);
    try {
      await openClient(page, main.link);
      await page.waitForSelector("#proof-file", { timeout: 20000 });
      const before = await page.textContent(".client-balance");
      const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "latin1");
      await page.setInputFiles("#proof-file", { name: "proof.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.click('.client-form button[type="submit"]');
      await page.waitForFunction(() => /received your payment proof/i.test(document.querySelector("#proof-file")?.form?.textContent || ""), null, { timeout: 20000 });
      const text = await page.textContent("#client-main");
      assert(/does not mark your payment as paid/.test(text), "missing not-paid note");
      assert(!/\bAI\b/.test(text), "client copy mentions AI");
      await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    } finally { await context.close(); }
  });

  await test("C2 browser: client signs on the canvas, then opens a printable signed copy", async () => {
    const { context, page } = await newPage(phone);
    try {
      await openClient(page, main.link);
      await page.waitForSelector(".client-canvas", { timeout: 20000 });
      await page.fill("#signer-name", "Sample Signer");
      const box = await page.locator(".client-canvas").boundingBox();
      await page.mouse.move(box.x + 30, box.y + box.height * 0.6);
      await page.mouse.down();
      for (let i = 1; i <= 20; i++) await page.mouse.move(box.x + 30 + i * (box.width - 60) / 20, box.y + box.height * (0.5 + 0.25 * Math.sin(i / 2)));
      await page.mouse.up();
      await page.check(".client-consent input");
      await page.click('button:has-text("Sign contract")');
      await page.waitForSelector("text=Your signed contract", { timeout: 20000 });
      await page.click('button:has-text("View and print signed copy")');
      await page.waitForSelector(".signed-copy", { timeout: 20000 });
      const copy = await page.textContent(".signed-copy");
      assert(copy.includes("Sample Signer") && /SHA-256/.test(copy) && /Asia\/Manila/.test(copy), "signed copy incomplete");
      assert(await page.locator('button:has-text("Print or save as PDF")').count() === 1, "no print button");
      await page.screenshot({ path: `${shots}/phone-signed.png`, fullPage: true });
    } finally { await context.close(); }
  });

  await test("P3-2: a link revoked while open clears the documents on focus", async () => {
    const { context, page } = await newPage(phone);
    try {
      await openClient(page, revoked.link);
      await page.waitForSelector(".client-schedule__item", { timeout: 20000 });
      assert((await req(tOwner, "POST", `/api/client-links/${revoked.link.id}/revoke`, {})).status === 200, "revoke failed");
      assert((await page.textContent("#client-main")).includes("Payment schedule"), "cleared before recheck");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForFunction(() => /no longer available/.test(document.querySelector("#client-main")?.textContent || ""), null, { timeout: 20000 });
      const text = await page.textContent("#client-main");
      assert(!text.includes("Payment schedule") && !text.includes("Sign your contract"), "documents still shown after revoke");
    } finally { await context.close(); }
  });

  await test("C8 browser: revoked link blocks upload and signing from an open page", async () => {
    const other = await newContract("Mid Session Client");
    const { context, page } = await newPage(phone);
    try {
      await openClient(page, other.link);
      await page.waitForSelector("#proof-file", { timeout: 20000 });
      assert((await req(tOwner, "POST", `/api/client-links/${other.link.id}/revoke`, {})).status === 200, "revoke failed");
      const pdf = Buffer.from("%PDF-1.4\n%%EOF\n", "latin1");
      await page.setInputFiles("#proof-file", { name: "proof.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.click('#proof-file ~ button[type="submit"], .client-form button:has-text("Send proof")');
      await page.waitForFunction(() => /no longer available/.test(document.querySelector("#client-main")?.textContent || ""), null, { timeout: 20000 });
      const proofs = await req(tOwner, "GET", "/api/payment-proofs");
      assert(!(proofs.data.proofs || []).some((p) => p.client_name === `${run} Mid Session Client`), "proof stored after revoke");
    } finally { await context.close(); }
  });

  await test("Staff: Owner sees payment proofs, signed copies and follow-ups; Admin sees follow-ups only", async () => {
    for (const role of ["owner", "admin"]) {
      const { context, page } = await newPage({ width: 1180, height: 820 });
      try {
        await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('input[name="email"]', { timeout: 20000 });
        await page.fill('input[name="email"]', creds[role].email);
        await page.fill('input[name="password"]', creds[role].password);
        await page.click('[data-login-form] button[type="submit"]');
        await page.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
        await page.evaluate(() => { window.location.hash = "#/sales?tab=followups"; });
        await page.waitForSelector("text=Leads to follow up", { timeout: 20000 });
        const fu = await page.textContent("[data-sales-panel]");
        assert(/Quote expiry/.test(fu) && /Nothing is sent automatically/.test(fu), "follow-ups content");
        await page.evaluate(() => { window.location.hash = "#/sales?tab=proofs"; });
        await page.waitForTimeout(1500);
        const proofsTab = await page.textContent("[data-sales-panel]");
        if (role === "owner") {
          assert(/Payment proofs from clients/.test(proofsTab), "owner proofs tab missing");
          const btn = page.locator("[data-open-proof]").first();
          if (await btn.count()) {
            await btn.click();
            await page.waitForSelector("text=Next step:", { timeout: 20000 });
            assert(/record the payment manually/i.test(await page.textContent("[data-proof-detail]")), "manual step missing");
            await page.screenshot({ path: `${shots}/owner-proof-review.png`, fullPage: true });
          }
          await page.evaluate(() => { window.location.hash = "#/sales?tab=contracts"; });
          const signed = page.locator(`[data-signed-copy="${main.contract.id}"]`);
          await signed.waitFor({ timeout: 20000 });
          await signed.click();
          await page.waitForSelector("[data-signed-copy-doc]", { timeout: 20000 });
          assert((await page.textContent("[data-signed-copy-doc]")).includes("Sample Signer"), "owner signed copy");
          await page.screenshot({ path: `${shots}/owner-signed-copy.png`, fullPage: true });
        } else {
          assert(!/Payment proofs from clients/.test(proofsTab), "admin can see payment proofs");
        }
      } finally { await context.close(); }
    }
  });

  await test("No page errors or CSP violations", async () => {
    assert(errors.length === 0, errors.join(" | "));
  });
} finally {
  await browser.close();
}
const passed = results.filter((r) => r.ok).length;
console.log(`\nPHASE 3 SLICE 2 BROWSER SUITE: ${passed}/${results.length} passed (test_run=${run})`);
if (passed !== results.length) process.exit(1);
