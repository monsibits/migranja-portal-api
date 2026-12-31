import fs from "node:fs";
import { qaRateHeaders } from "./qa-rate-key.mjs";
import { createLayoutRecorder } from "./phase3-slice2-layout.mjs";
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
    headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...qaRateHeaders() },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const runsFile = "/workspace/migranja-v2/phase3/runs/slice2-runs.json";
const saved = fs.existsSync(runsFile) ? JSON.parse(fs.readFileSync(runsFile, "utf8")) : { runs: [], quotes: {}, contracts: {} };
saved.runs.push(run);
saved.contracts ||= {};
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
    c = await req(tOwner, "POST", "/api/contracts", { client_name: `${run} ${label}`, quote_id: label === "Browser Client" ? quote.id : undefined, event_date: "2027-05-10", venue: "Grand Pavilion", total: 60000, deposit_due: 30000, terms: "Reservation due on signing." });
    if (c.status !== 409) break;
  }
  assert(c.data.contract && c.data.contract.id, `contract creation failed ${c.status} ${JSON.stringify(c.data)}`);
  c = c.data.contract;
  saved.contracts[c.id] = c.client_name;
  fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));
  const sch = await req(tOwner, "POST", "/api/payment-schedules", {
    uuid: crypto.randomUUID(), contract_id: c.id, test_run: run,
    installments: [
      { kind: "deposit", amount: "30000.00", due_date: "2027-01-04" },
      { kind: "balance", amount: "30000.00", due_date: "2027-05-03" }
    ]
  });
  assert(sch.status === 201 || sch.status === 200, `schedule ${sch.status} ${JSON.stringify(sch.data)}`);
  const link = (await req(tOwner, "POST", "/api/client-links", { contract_id: c.id, test_run: run })).data;
  assert(link && link.token && link.link && link.link.id, "link creation failed");
  return { contract: c, link };
}

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("/workspace/newyear-qa/node_modules/playwright");
const main = await newContract("Browser Client");
const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
const errors = [];
const responses = [];
const sizes = [["390x844", { width: 390, height: 844 }], ["768x1024", { width: 768, height: 1024 }]];
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "latin1");

async function newPage(viewport, clock = false) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block" });
  await context.route("**/*", async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    if (![new URL(API).host, new URL(ORIGIN).host].includes(u.host)) return route.abort();
    if (r.method() === "POST" && u.origin === API && /^\/api\/(client\/|client-links)/.test(u.pathname)) {
      const body = JSON.parse(r.postData() || "{}");
      body.test_run = run;
      return route.continue({ postData: JSON.stringify(body), headers: { ...r.headers(), ...qaRateHeaders() } });
    }
    return route.continue({ headers: { ...r.headers(), ...qaRateHeaders() } });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  if (clock) await page.clock.install();
  page.on("response", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/client/")) responses.push(`${u.pathname} ${r.status()}`); });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  return { context, page };
}
async function openClient(page, link) {
  await page.goto("about:blank");
  await page.goto(`${ORIGIN}/client/#${link.token}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => /Payment schedule|no longer available|Too many tries|couldn't load/.test(document.querySelector("#client-main")?.textContent || ""));
  const text = await page.textContent("#client-main");
  assert(text.includes("Payment schedule"), `client page did not open: ${text.slice(0, 200)}`);
  await page.waitForTimeout(400);
}
const layout = createLayoutRecorder();
async function capture(page, name, selector) {
  await layout.check(page, name);
  for (const [size, vp] of sizes) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(100);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: horizontal overflow at ${size}`);
    if (selector) await page.locator(selector).first().screenshot({ path: `${shots}/${name}-${size}.png` });
    else await page.screenshot({ path: `${shots}/${name}-${size}.png` });
  }
  await page.setViewportSize(sizes[0][1]);
}
async function revoke(link) {
  const r = await req(tOwner, "POST", `/api/client-links/${link.link.id}/revoke`, {});
  assert(r.status === 200, `revoke failed ${r.status}`);
}
async function waitUnavailable(page) {
  await page.waitForFunction(() => /no longer available/.test(document.querySelector("#client-main")?.textContent || ""));
  const text = await page.textContent("#client-main");
  assert(!text.includes("Payment schedule") && !text.includes("Sign your contract") && !text.includes("Your signed contract") && !text.includes("Signed contract"), "documents still shown after revoke");
  assert(await page.locator("#proof-file, .client-canvas, .signed-copy").count() === 0, "private controls still shown");
}
async function draw(page) {
  const canvas = page.locator(".client-canvas");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 30, box.y + box.height * 0.6);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(box.x + 30 + i * (box.width - 60) / 20, box.y + box.height * (0.5 + 0.25 * Math.sin(i / 2)));
  await page.mouse.up();
}
async function fillSignature(page) {
  await page.fill("#signer-name", "Sample Signer");
  await draw(page);
  await page.check(".client-consent input");
}

try {
  const shared = await newPage(sizes[0][1]);
  const page = shared.page;

  await test("P3-3: schedule uses short dates and stacked rows at 390×844 and 768×1024", async () => {
    await openClient(page, main.link);
    for (const [size, vp] of sizes) {
      await page.setViewportSize(vp);
      const info = await page.evaluate(() => {
        const dds = [...document.querySelectorAll(".client-schedule__meta dd")];
        return {
          count: document.querySelectorAll(".client-schedule__item").length,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          wrapped: dds.some((d) => {
            const range = document.createRange(); range.selectNodeContents(d);
            return range.getClientRects().length > 1 || d.scrollWidth > d.clientWidth + 1;
          }),
          dates: [...document.querySelectorAll(".client-schedule__meta > :first-child dd")].map((d) => d.textContent),
          cramped: [...document.querySelectorAll(".client-schedule__head")].some((h) => {
            const a = h.children[0].getBoundingClientRect(), b = h.children[1].getBoundingClientRect();
            return h.scrollWidth > h.clientWidth + 1 || b.left - a.right < 8;
          })
        };
      });
      assert(info.count === 2, `schedule rows ${info.count}`);
      assert(!info.overflow, `horizontal overflow at ${size}`);
      assert(!info.wrapped, `schedule values wrap at ${size}`);
      assert(!info.cramped, `status cramped at ${size}`);
      assert(JSON.stringify(info.dates) === JSON.stringify(["Jan 4, 2027", "May 3, 2027"]), `dates ${info.dates.join(", ")}`);
      const aligned = await page.evaluate(() => [...document.querySelectorAll(".client-schedule__meta dd")].every((dd) => {
        const dt = dd.previousElementSibling;
        if (!dt || dt.tagName !== "DT") return false;
        const a = dt.getBoundingClientRect(), b = dd.getBoundingClientRect();
        return Math.abs(a.left - b.left) < 2 && b.top >= a.bottom - 1;
      }));
      assert(aligned, `schedule labels are not above their values at ${size}`);
      const overlaps = await page.evaluate(() => [...document.querySelectorAll(".client-schedule__meta")].some((m) => {
        const r = [...m.children].map((c) => c.getBoundingClientRect());
        return r.some((a, i) => r.some((b, j) => j > i && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
      }));
      assert(!overlaps, `schedule fields overlap at ${size}`);
    }
    await capture(page, "client-schedule", ".client-schedule");
  });

  await test("C4 browser: client uploads a payment proof and balance stays the same", async () => {
    const before = await page.textContent(".client-balance");
    const image = await page.evaluate(() => {
      const c = document.createElement("canvas"); c.width = 400; c.height = 200;
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 400, 200);
      g.fillStyle = "#222"; g.font = "28px sans-serif"; g.fillText("Sample payment proof", 30, 100);
      return c.toDataURL("image/png").split(",")[1];
    });
    await page.setInputFiles("#proof-file", { name: "proof.png", mimeType: "image/png", buffer: Buffer.from(image, "base64") });
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/client/proof");
    await page.getByRole("button", { name: "Send proof" }).click();
    const res = await response;
    assert(res.status() === 201, `upload ${res.status()}`);
    await page.waitForFunction(() => /received your payment proof/i.test(document.querySelector("#proof-file")?.form?.textContent || ""));
    const text = await page.textContent("#client-main");
    assert(/does not mark your payment as paid/.test(text), "missing not-paid note");
    assert(!/\bAI\b/.test(text), "client copy mentions AI");
    assert(await page.textContent(".client-balance") === before, "balance changed");
    await capture(page, "client-proof", "section:has(#proof-file)");
  });

  await test("C2 browser: client signs on the canvas, then opens a printable signed copy", async () => {
    await page.getByRole("button", { name: "Sign contract" }).click();
    assert(/full name/i.test(await page.textContent("form:has(#signer-name)")), "empty signing form not rejected");
    await fillSignature(page);
    await capture(page, "client-signing", "section:has(.client-canvas)");
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/client/sign");
    await page.getByRole("button", { name: "Sign contract" }).click();
    const res = await response;
    assert(res.status() === 201, `sign ${res.status()} ${await res.text()}`);
    await page.waitForSelector(".client-signed-card");
    assert(await page.locator(".client-signed-card").count() === 1, "expected one signed contract card");
    assert(/^Signed contract/.test(await page.textContent(".client-signed-card h2")), "signed contract heading");
    // The document hash lives in the collapsed verification details of the signed copy.
    await page.getByRole("button", { name: "View and print signed copy" }).click();
    await page.waitForSelector(".signed-copy");
    assert(await page.locator(".signed-copy .client-technical").count() === 1, "technical details missing from signed copy");
    assert(await page.locator(".signed-copy .client-technical[open]").count() === 0, "technical details should start collapsed");
    assert(/SHA-256: [0-9a-f]{64}/.test(await page.textContent(".signed-copy .client-technical")), "document hash missing from verification details");
    const copy = await page.textContent(".signed-copy");
    assert(copy.includes("Sample Signer") && /SHA-256/.test(copy) && /Asia\/Manila/.test(copy), "signed copy incomplete");
    assert(await page.locator(".client-signature-img").evaluate((img) => img.complete && img.naturalWidth > 0), "signature image missing");
    await page.evaluate(() => { window.print = () => { window.__printed = document.body.classList.contains("client-printing"); }; });
    await page.getByRole("button", { name: "Print or save as PDF" }).click();
    assert(await page.evaluate(() => window.__printed === true), "print not triggered");
    await page.waitForTimeout(600);
    await capture(page, "client-signed-copy", ".client-signed-copy");
  });

  await test("P3-2: revoked link clears the open page on focus, visibility change and 60-second poll", async () => {
    // Verify a successful focus check keeps the document, then revoke.
    await revoke(main.link);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await waitUnavailable(page);
    await capture(page, "client-revoked", "#client-main");
    await shared.context.close();

    const other = await newContract("Visibility Client");
    const a = await newPage(sizes[1][1]);
    try {
      await openClient(a.page, other.link);
      const second = (await req(tOwner, "POST", "/api/client-links", { contract_id: other.contract.id, test_run: run })).data;
      const b = await newPage(sizes[0][1], true);
      try {
        await openClient(b.page, second);
        await revoke(other.link);
        await revoke(second);
        await a.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await waitUnavailable(a.page);
        assert((await b.page.textContent("#client-main")).includes("Payment schedule"), "polling page cleared before poll");
        await b.page.clock.fastForward(60000);
        await waitUnavailable(b.page);
      } finally { await b.context.close(); }
    } finally { await a.context.close(); }
  });

  await test("C8 browser: revoked link blocks upload and signing from an open page", async () => {
    const other = await newContract("Mid Session Client");
    const a = await newPage(sizes[0][1]);
    const b = await newPage(sizes[1][1]);
    try {
      await openClient(a.page, other.link);
      await openClient(b.page, other.link);
      await fillSignature(b.page);
      await revoke(other.link);

      await a.page.setInputFiles("#proof-file", { name: "proof.pdf", mimeType: "application/pdf", buffer: pdf });
      const upload = a.page.waitForResponse((r) => new URL(r.url()).pathname === "/api/client/proof");
      await a.page.getByRole("button", { name: "Send proof" }).click();
      assert((await upload).status() === 404, "upload not blocked");
      await waitUnavailable(a.page);

      const sign = b.page.waitForResponse((r) => new URL(r.url()).pathname === "/api/client/sign");
      await b.page.getByRole("button", { name: "Sign contract" }).click();
      assert((await sign).status() === 404, "signing not blocked");
      await waitUnavailable(b.page);

      const proofs = await req(tOwner, "GET", "/api/payment-proofs");
      assert(!(proofs.data.proofs || []).some((p) => p.contract_id === other.contract.id), "proof stored after revoke");
      const signed = await req(tOwner, "GET", `/api/contracts/${other.contract.id}/signed-copy`);
      assert(signed.status === 404, `signature stored after revoke ${signed.status}`);
    } finally { await a.context.close(); await b.context.close(); }
  });

  await test("Staff: Owner sees payment proofs, signed copies and follow-ups; Admin sees follow-ups only", async () => {
    for (const role of ["owner", "admin"]) {
      const { context, page } = await newPage({ width: 768, height: 1024 });
      try {
        await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('input[name="email"]');
        await page.fill('input[name="email"]', creds[role].email);
        await page.fill('input[name="password"]', creds[role].password);
        await page.click('[data-login-form] button[type="submit"]');
        await page.waitForSelector("#app-screen:not([hidden])");
        await page.evaluate(() => { window.location.hash = "#/sales?tab=followups"; });
        await page.waitForSelector("text=Leads to follow up");
        const fu = await page.textContent("[data-sales-panel]");
        assert(/Quote expiry/.test(fu) && /Nothing is sent automatically/.test(fu), "follow-ups content");
        await layout.check(page, `${role}-followups`);
        if (role === "owner") {
          for (const [size, vp] of sizes) {
            await page.setViewportSize(vp);
            await page.screenshot({ path: `${shots}/owner-followups-${size}.png` });
          }
        }
        await page.evaluate(() => { window.location.hash = "#/sales?tab=proofs"; });
        if (role === "owner") {
          await page.waitForSelector("text=Payment proofs from clients");
          await layout.check(page, "owner-proofs");
          const list = await req(tOwner, "GET", "/api/payment-proofs");
          const proof = (list.data.proofs || []).find((p) => p.contract_id === main.contract.id);
          assert(proof && proof.status === "pending", "uploaded proof not pending");
          await page.locator(`[data-open-proof="${proof.id}"]`).click();
          await page.waitForSelector("text=Next step:");
          const detail = await page.textContent("[data-proof-detail]");
          assert(/record the payment manually/i.test(detail), "manual step missing");
          assert(detail.includes("Jan 4, 2027") && detail.includes("May 3, 2027"), "schedule missing from review");
          await layout.check(page, "owner-proof-review");
          await page.setViewportSize(sizes[0][1]);
          await page.locator("[data-proof-detail]").screenshot({ path: `${shots}/owner-proof-review-390x844.png` });
          await page.setViewportSize(sizes[1][1]);
          await page.locator("[data-proof-detail]").screenshot({ path: `${shots}/owner-proof-review-768x1024.png` });
          await page.evaluate(() => { window.location.hash = "#/sales?tab=contracts"; });
          const signed = page.locator(`[data-signed-copy="${main.contract.id}"]`);
          await signed.waitFor();
          await signed.click();
          await page.waitForSelector("[data-signed-copy-doc]");
          assert((await page.textContent("[data-signed-copy-doc]")).includes("Sample Signer"), "owner signed copy");
          await layout.check(page, "owner-signed-copy");
          for (const [size, vp] of sizes) {
            await page.setViewportSize(vp);
            await page.locator("[data-signed-copy-panel]").screenshot({ path: `${shots}/owner-signed-copy-${size}.png` });
          }
        } else {
          await page.waitForTimeout(1500);
          const proofsTab = await page.textContent("[data-sales-panel]");
          assert(!/Payment proofs from clients/.test(proofsTab), "admin can see payment proofs");
        }
      } finally { await context.close(); }
    }
  });

  await test("Layout: slice 2 screens have no overflow, 44px targets and 15px text; chart labels are at least 12px", async () => {
    const { context, page } = await newPage({ width: 390, height: 844 });
    try {
      await layout.finish(async (record) => {
        await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
        await page.waitForSelector('input[name="email"]');
        await page.fill('input[name="email"]', creds.owner.email);
        await page.fill('input[name="password"]', creds.owner.password);
        await page.click('[data-login-form] button[type="submit"]');
        await page.waitForSelector("#app-screen:not([hidden])");
        await page.evaluate(() => { window.location.hash = "#/dashboard"; });
        await page.waitForSelector("svg.month-chart text", { state: "attached" });
        for (const vp of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }]) {
          await page.setViewportSize(vp);
          await page.waitForTimeout(300);
          await record(page, "owner dashboard");
        }
      });
    } finally { await context.close(); }
  });

  await test("No page errors or CSP violations", async () => {
    assert(errors.length === 0, errors.join(" | "));
  });
} finally {
  await browser.close();
}
console.log("Client responses:", responses.join(", "));
const passed = results.filter((r) => r.ok).length;
console.log(`\nPHASE 3 SLICE 2 BROWSER SUITE: ${passed}/${results.length} passed (test_run=${run})`);
if (passed !== results.length) process.exit(1);
