import fs from "node:fs";
import crypto from "node:crypto";
import target, { browserArgs, requirePreview } from "../test-target.mjs";
import { qaRateHeaders } from "./qa-rate-key.mjs";
requirePreview("phase3-slice1-browser-tests.mjs");

const API = target.api;
const ORIGIN = target.site;
const credFile = fs.existsSync(new URL("../../.sample-staff-preview", import.meta.url))
  ? new URL("../../.sample-staff-preview", import.meta.url)
  : "/workspace/migranja-portal-api/.sample-staff-preview";
const byEmail = {};
let lastEmail = "";
for (const line of fs.readFileSync(credFile, "utf8").split(/\r?\n/)) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { byEmail[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
const findCred = (pat) => {
  const email = Object.keys(byEmail).find((e) => pat.test(e));
  if (!email) throw new Error(`Missing preview credential matching ${pat}`);
  return { email, password: byEmail[email] };
};
const creds = { owner: findCred(/qa-owner|owner/i), admin: findCred(/ana|admin/i), staff1: findCred(/carlo/i) };

async function login(role) {
  const res = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: JSON.stringify(creds[role]) });
  const d = await res.json();
  if (!res.ok) throw new Error(`login ${role} failed (${res.status})`);
  return d.token;
}
async function req(token, method, path, body, extra = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...qaRateHeaders(), ...extra },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
const view = (token, extraPath = "") => req(null, "POST", `/api/client/view${extraPath}`, { token, test_run: run });

const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const runsFile = "/workspace/migranja-v2/phase3/runs/api-runs.json";
const saved = fs.existsSync(runsFile) ? JSON.parse(fs.readFileSync(runsFile, "utf8")) : { runs: [], quotes: {}, contracts: {} };
saved.runs.push(run);
fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));

const results = [];
async function test(id, fn) {
  try { await fn(); results.push({ id, ok: true }); console.log(`PASS  ${id}`); }
  catch (err) { results.push({ id, ok: false, error: String(err && err.message || err) }); console.error(`FAIL  ${id}: ${err && err.message || err}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const [tOwner, tAdmin, tStaff] = await Promise.all([login("owner"), login("admin"), login("staff1")]);
const state = {};

const { createRequire } = await import("node:module");
const require = createRequire(import.meta.url);
const { chromium } = require("/workspace/newyear-qa/node_modules/playwright");

const quote = (await req(tOwner, "POST", "/api/quotes", { client_name: `${run} Browser Client`, event_date: "2027-05-10", venue: "Grand Pavilion", notes: `${run} INTERNAL NOTE`, lines: [{ label: `${run} Garden Package`, qty: 1, unit_price: 60000 }] })).data.quote;
assert(quote && quote.id, "sample quote creation failed");
saved.quotes[quote.id] = quote.client_name;
fs.writeFileSync(runsFile, JSON.stringify(saved, null, 2));
const contract = (await req(tOwner, "POST", "/api/contracts", { client_name: `${run} Browser Client`, quote_id: quote.id, event_date: "2027-05-10", venue: "Grand Pavilion", total: 60000, deposit_due: 30000, terms: "Reservation due on signing." })).data.contract;
assert(contract && contract.id, "sample contract creation failed");
const initial = (await req(tAdmin, "POST", "/api/client-links", { contract_id: contract.id, test_run: run })).data;
assert(initial && initial.token, "sample link creation failed");

const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
const errors = [];
const requests = [];

async function newPage(viewport) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block", permissions: ["clipboard-read", "clipboard-write"] });
  await context.route("**/*", async (route) => {
    const r = route.request();
    const u = new URL(r.url());
    if ([new URL(API).host, new URL(ORIGIN).host].includes(u.host)) {
      if (r.method() === "POST" && u.origin === API && (u.pathname === "/api/client/view" || u.pathname === "/api/client-links")) {
        const body = JSON.parse(r.postData() || "{}");
        body.test_run = run;
        return route.continue({ postData: JSON.stringify(body), headers: { ...r.headers(), ...qaRateHeaders() } });
      }
      return route.continue({ headers: { ...r.headers(), ...qaRateHeaders() } });
    }
    return route.abort();
  });
  const page = await context.newPage();
  page.on("request", (r) => requests.push({ url: r.url(), post: r.postData() || "", method: r.method() }));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  return { context, page };
}

const phone = { width: 390, height: 844 };
const ipad = { width: 820, height: 1180 };

async function openClient(page, url, expected) {
  await page.goto("about:blank");
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction((text) => document.querySelector("#client-main")?.textContent.includes(text), expected, { timeout: 20000 });
}

try {
  for (const [name, file, vp] of [["Phone", "phone", phone], ["iPad portrait", "ipad-portrait", ipad], ["iPad landscape", "ipad-landscape", { width: 1180, height: 820 }]]) {
    await test(`${name}: client page strips the fragment and renders the documents`, async () => {
      const { context, page } = await newPage(vp);
      try {
        await openClient(page, ORIGIN + initial.path, `Hello, ${run} Browser Client!`);
        assert(page.url() === `${ORIGIN}/client/`, "token remained in the address bar");
        const text = await page.textContent("#client-main");
        for (const part of ["Quote ", "Contract ", "Payment schedule", "Your balance", "Garden Package", "Salamat"]) assert(text.includes(part), `missing ${part}`);
        assert(!text.includes("INTERNAL NOTE"), "internal note rendered");
        const layout = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          styled: getComputedStyle(document.querySelector(".client-card")).borderTopStyle === "solid",
          stored: JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
        }));
        assert(!layout.overflow, "horizontal overflow");
        assert(layout.styled, "client stylesheet not applied");
        assert(!JSON.stringify(await page.evaluate(() => ({ ...localStorage }))).includes(initial.token), "token stored in local storage");
        assert(await page.evaluate((token) => sessionStorage.getItem("mg_client_link") === token, initial.token), "token missing from tab storage");
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForFunction((name) => document.querySelector("#client-main")?.textContent.includes(name), "Hello, " + run + " Browser Client!", { timeout: 20000 });
        assert(page.url() === ORIGIN + "/client/", "token returned to the address bar after refresh");
        const leaked = requests.filter((r) => r.url.includes(initial.token) || (r.post.includes(initial.token) && !(r.method === "POST" && r.url === `${API}/api/client/view`)));
        assert(leaked.length === 0, "token sent outside the view POST body");
        await page.screenshot({ path: `/workspace/migranja-v2/phase3/${file}.png`, fullPage: true });
      } finally { await context.close(); }
    });
  }

  await test("Staff controls: Admin creates, copies and revokes a client link", async () => {
    const { context, page } = await newPage(ipad);
    try {
      await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('input[name="email"]', { timeout: 20000 });
      await page.fill('input[name="email"]', creds.admin.email);
      await page.fill('input[name="password"]', creds.admin.password);
      await page.click('[data-login-form] button[type="submit"]');
      await page.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
      await page.evaluate(() => { window.location.hash = "#/sales?tab=quotes"; });
      const button = page.locator(`[data-client-link-type="quote"][data-client-link="${quote.id}"]`);
      await button.waitFor({ timeout: 20000 });
      await button.click();
      await page.click("[data-create-link]");
      await page.waitForSelector("#client-link-url", { timeout: 20000 });
      const staffUrl = await page.inputValue("#client-link-url");
      const parsed = new URL(staffUrl);
      assert(parsed.origin === ORIGIN && parsed.pathname === "/client/" && /^#[A-Za-z0-9_-]{43}$/.test(parsed.hash), "unexpected link format");
      await page.click("[data-copy-link]");
      await page.waitForFunction(() => document.querySelector("[data-copy-note]")?.textContent.trim().length > 0);
      assert((await page.textContent("[data-copy-note]")).trim() === "Copied.", "copy did not report success");
      assert(await page.evaluate(() => navigator.clipboard.readText()) === staffUrl, "clipboard differs");

      const client = await newPage(phone);
      try {
        await openClient(client.page, staffUrl, `Hello, ${run} Browser Client!`);
        assert(client.page.url() === `${ORIGIN}/client/`, "staff-created link kept its fragment");
        await page.click("[data-revoke-link]");
        await page.waitForFunction(() => document.querySelector("[data-client-links-panel]")?.textContent.includes("revoked"), null, { timeout: 20000 });
        await openClient(client.page, staffUrl, "This link is no longer available.");
      } finally { await client.context.close(); }

      await page.evaluate(() => { window.location.hash = "#/sales?tab=contracts"; });
      await page.locator(`[data-client-link-type="contract"][data-client-link="${contract.id}"]`).waitFor({ timeout: 20000 });
    } finally { await context.close(); }
  });

  await test("C8: revoked and altered links show the same generic page", async () => {
    const rev = await req(tOwner, "POST", `/api/client-links/${initial.link.id}/revoke`, {});
    assert(rev.status === 200, `revoke ${rev.status}`);
    const { context, page } = await newPage(phone);
    try {
      const texts = [];
      for (const token of [initial.token, "A".repeat(43)]) {
        await openClient(page, `${ORIGIN}/client/#${token}`, "This link is no longer available.");
        texts.push(await page.textContent("#client-main"));
        assert(page.url() === `${ORIGIN}/client/`, "fragment remained");
        assert(!texts.at(-1).includes("Browser Client"), "unavailable page shows client data");
      }
      assert(texts[0] === texts[1], "unavailable pages differ");
      assert(errors.length === 0, `browser errors: ${errors.join("; ")}`);
    } finally { await context.close(); }
  });
} finally {
  await browser.close();
}

const passed = results.filter((r) => r.ok).length;
console.log(`\nPHASE 3 SLICE 1 BROWSER SUITE: ${passed}/${results.length} passed (test_run=${run})`);
if (passed !== results.length) process.exit(1);
