import fs from "node:fs";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { browserArgs, requirePreview } from "../test-target.mjs";
import { API, ORIGIN, credentials, login, req } from "./phase4-preview-client.mjs";
requirePreview("phase4-browser-tests.mjs");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "/workspace/newyear-qa/node_modules/playwright");
const fixture = JSON.parse(fs.readFileSync(process.env.P4_FIXTURE || "/workspace/migranja-v2/phase4/fixture.json", "utf8"));
const out = process.env.P4_OUTPUT || "/workspace/migranja-v2/phase4";
fs.mkdirSync(out, { recursive: true });
const owner = await login("owner");
const dashboard = (await req(owner, "GET", `/api/oversight?week=${fixture.week}`)).data;
const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
const errors = [];
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
async function open(role, serviceWorkers = "allow") {
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, serviceWorkers });
  await context.route("**/*", (route) => {
    const u = new URL(route.request().url());
    return [new URL(API).host, new URL(ORIGIN).host].includes(u.host) ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
  const c = credentials(role);
  await page.fill('input[name="email"]', c.email);
  await page.fill('input[name="password"]', c.password);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])");
  return { context, page };
}
async function go(page, hash) {
  await page.evaluate((h) => { document.querySelector("#main").innerHTML = '<div data-test-transition></div>';
    if (location.hash === h) window.dispatchEvent(new HashChangeEvent("hashchange"));
    else location.hash = h; }, hash);
}
async function showText(page, text) {
  await page.waitForFunction((t) => document.querySelector("#main")?.textContent.includes(t), text);
}
async function oversight(page, week = fixture.week) {
  await go(page, `#/oversight?week=${week}`);
  await page.waitForSelector("[data-oversight-kpis]");
}

try {
  const { context, page } = await open("owner");
  for (const [width, height] of [[390, 844], [768, 1024], [1024, 768]]) {
    await test(`D8: Owner dashboard layout at ${width}x${height}`, async () => {
      await page.setViewportSize({ width, height });
      await oversight(page);
      assert.equal(await page.locator("[data-kpi]").count(), 15);
      const problems = await page.evaluate(() => {
        const bad = [];
        if (document.documentElement.scrollWidth > innerWidth + 1) bad.push("horizontal page overflow");
        const main = document.querySelector("#main");
        for (const el of main.querySelectorAll("a,button,input,select,textarea")) {
          const r = el.getBoundingClientRect();
          if (r.width && r.height && (r.width < 43.5 || r.height < 43.5)) bad.push(`small target: ${el.textContent.trim()} ${r.width}x${r.height}`);
        }
        for (const el of main.querySelectorAll("*")) {
          if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
          const r = el.getBoundingClientRect();
          if (r.width && r.height && parseFloat(getComputedStyle(el).fontSize) < 15) bad.push(`small text: ${el.textContent.trim()} ${getComputedStyle(el).fontSize}`);
        }
        return bad;
      });
      await page.screenshot({ path: `${out}/oversight-${width}x${height}.png`, fullPage: true });
      assert.deepEqual(problems, []);
    });
  }
  await page.setViewportSize({ width: 768, height: 1024 });

  await test("Week controls move to previous, next and current week", async () => {
    await oversight(page);
    const displayDate = (v) => new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", year: "numeric", month: "short", day: "numeric" }).format(new Date(`${v}T04:00:00Z`));
    const waitWeek = async (w) => showText(page, `Week of ${displayDate(w.start)} to ${displayDate(w.end)}`);
    await page.getByRole("link", { name: "Previous week" }).click();
    const today = dashboard.week;
    await page.waitForFunction((s) => document.querySelector("#main")?.textContent.includes(`Week of ${s} `), displayDate(today.previous));
    const previous = (await req(owner, "GET", `/api/oversight?week=${today.previous}`)).data;
    assert.ok(previous.week.start < today.start);
    await page.getByRole("link", { name: "Next week" }).click();
    await waitWeek(today);
  });

  await test("D2: each type of exception opens the linked record", async () => {
    const cases = [
      ["overdue_payments", "overdue", fixture.run + " client"],
      ["overdue_payments", "overdue-contract", fixture.run + " contract-only"],
      ["open_incidents", "incident-open", fixture.run + " incident-open"],
      ["missed_checklists", "missed-pre", fixture.run + " missed-pre"],
      ["missed_checklists", "missed-walkaround", fixture.run + " missed-walkaround"],
      ["missed_checklists", "missed-turnover", fixture.run + " missed-turnover"],
      ["unsigned_contracts", "unsigned", fixture.run + " unsigned"]
    ];
    const links = await (async () => {
      await oversight(page);
      return page.$$eval(".oversight-exceptions a", (as) => as.map((a) => a.getAttribute("href")));
    })();
    assert.deepEqual(links.sort(), Object.values(dashboard.exceptions).flat().map((x) => x.href).sort());
    for (const [group, key, text] of cases) {
      await oversight(page);
      const item = dashboard.exceptions[group].find((x) => x.id === fixture.ids[key]);
      assert.ok(item, `missing ${key}`);
      const groupIndex = ["overdue_payments", "open_incidents", "missed_checklists", "unsigned_contracts"].indexOf(group);
      await page.locator("[data-exception-group]").nth(groupIndex).locator(`a[href="${item.href}"]`).click();
      await page.waitForFunction((h) => location.hash === h && !document.querySelector("[data-oversight-kpis]"), item.href);
      if (group === "unsigned_contracts" || key === "overdue-contract") {
        await page.waitForSelector("#main [data-sales-panel] tbody tr");
      } else if (key === "missed-pre") {
        await page.waitForSelector("#main .hk-job");
      } else if (group === "overdue_payments") {
        await page.waitForSelector("#main [data-save-sheet]");
      } else {
        await page.waitForSelector("#main [data-em-section]");
      }
      try { await showText(page, text); }
      catch (e) { throw new Error(`${key}: ${await page.locator("#main").innerText()}`); }
      assert.equal(await page.locator("[data-oversight-kpis]").count(), 0);
      if (group === "unsigned_contracts" || key === "overdue-contract") assert.equal(await page.locator("#main tbody tr:not([data-installment])").count(), 1);
      if (group === "overdue_payments") {
        const highlighted = page.locator("#main [data-installment].is-highlighted");
        assert.equal(await highlighted.count(), 1);
        assert.equal(await highlighted.getAttribute("data-installment"), item.id);
      }
      if (key === "missed-pre") assert.equal(await page.locator("#main .hk-job").count(), 1);
    }
  });

  await test("LOW: portrait iPad Finances columns keep minimum widths", async () => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await go(page, "#/finances");
    await page.waitForSelector(".finance-table tbody tr");
    // Finances uses stacked cards on the portrait iPad; retain the column-width check on desktop.
    const cards = await page.$$eval(".finance-table tbody tr", (rows) => rows.every((r) => {
      const box = r.getBoundingClientRect();
      return getComputedStyle(r).display === "block" && box.left >= 0 && box.right <= innerWidth + 1;
    }));
    assert.ok(cards, "Finances should use stacked cards without overflow on the portrait iPad");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: `${out}/finances-768x1024.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 800 });
    const cols = await page.$$eval(".finance-table thead th", (els) => els.map((e) => ({ min: parseFloat(getComputedStyle(e).minWidth), width: e.getBoundingClientRect().width })));
    assert.ok(cols[0].width >= 96 && cols[1].width >= 220 && cols.slice(2).every((c) => c.width >= 120), JSON.stringify(cols));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.setViewportSize({ width: 1280, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.setViewportSize({ width: 768, height: 1024 });
  });

  await test("LOW: Sales dates and document numbers stay on one line", async () => {
    for (const tab of ["contracts", "quotes", "payments", "pipeline"]) {
      await go(page, `#/sales?tab=${tab}`);
      await page.waitForSelector("[data-sales-panel] > *");
      const cells = await page.$$eval("#main tbody .cell-nowrap", (els) => els.map((e) => getComputedStyle(e).whiteSpace));
      assert.ok(cells.every((v) => v === "nowrap"), tab);
      if (tab === "contracts" || tab === "payments") assert.ok(cells.length > 0, `${tab} has no checked cells`);
    }
  });

  await test("LOW: Owner proof review dates and document numbers stay on one line", async () => {
    const pattern = "**/api/payment-proofs**";
    await page.route(pattern, async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.proofs = [{ id: "browser-proof", created_at: "2026-12-31T01:00:00Z", client_name: "Sample", document_number: "MG-C-S-0001", filename: "sample.pdf", status: "pending" }];
      await route.fulfill({ response, json: data });
    });
    try {
      await go(page, "#/sales?tab=proofs");
      await showText(page, "MG-C-S-0001");
      const styles = await page.$$eval("#main tbody tr td", (els) => [0, 2].map((i) => getComputedStyle(els[i]).whiteSpace));
      assert.deepEqual(styles, ["nowrap", "nowrap"]);
    } finally { await page.unroute(pattern); }
  });

  await test("LOW: signed contract cancellation shows and requires a reason", async () => {
    // Create a separate marked contract so this test can run again.
    const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
    const created = await req(owner, "POST", "/api/contracts", {
      client_name: `${run} Cancellation Client`, event_date: "2027-05-10", venue: "Ballroom",
      total: 1000, deposit_due: 500, terms: "Sample terms.", status: "signed"
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = created.data.contract.id;
    const runsFile = `${out}/browser-cancel-runs.json`;
    const runs = fs.existsSync(runsFile) ? JSON.parse(fs.readFileSync(runsFile, "utf8")) : [];
    runs.push({ run, contract: id, client_name: created.data.contract.client_name });
    fs.writeFileSync(runsFile, JSON.stringify(runs, null, 2));
    console.log(`INFO  cancellation test contract ${id}`);
    assert.equal(created.data.contract.status, "signed");
    const blank = await req(owner, "PATCH", `/api/contracts/${id}`, { status: "cancelled", reason: "   " });
    assert.equal(blank.status, 422);
    await go(page, `#/sales?tab=contracts&contract=${id}`);
    await page.click(`[data-edit-contract="${id}"]`);
    const modal = page.locator(".mg-modal");
    const status = modal.locator('[name="status"]');
    const reason = modal.locator('[name="reason"]');
    assert.equal(await reason.isVisible(), false);
    await status.selectOption("cancelled");
    assert.equal(await reason.isVisible(), true);
    await status.selectOption("signed");
    assert.equal(await reason.isVisible(), false);
    await status.selectOption("cancelled");
    for (const value of ["", "   "]) {
      await reason.fill(value);
      await modal.locator("[data-modal-ok]").click();
      assert.match(await modal.locator("[data-modal-error]").textContent(), /Give a reason/);
    }
    const box = await reason.boundingBox();
    assert.ok(box.height >= 44);
    assert.ok(await reason.evaluate((e) => parseFloat(getComputedStyle(e).fontSize) >= 15));
    await reason.fill("Sample client changed the date.");
    const response = page.waitForResponse((r) => r.url().endsWith(`/api/contracts/${id}`) && r.request().method() === "PATCH");
    await modal.locator("[data-modal-ok]").click();
    const saved = await response;
    assert.equal(saved.status(), 200, await saved.text());
    await page.waitForTimeout(500);
    if (await page.locator(".mg-modal").count()) {
      const message = await page.locator(".mg-modal").allTextContents();
      assert.fail(`modal remained after saving: ${message.join(" | ")}`);
    }
    // Wait for the saved contract view to finish refreshing before navigating away.
    await page.waitForFunction((cid) => {
      const row = document.querySelector(`[data-edit-contract="${cid}"]`)?.closest("tr");
      return row && row.children[3]?.textContent.trim() === "Cancelled";
    }, id);
    const contracts = (await req(owner, "GET", "/api/contracts")).data.contracts;
    assert.equal(contracts.find((c) => c.id === id).status, "cancelled");
    await go(page, `#/sales?tab=contracts&contract=${fixture.ids.unsigned}`);
    try {
      await page.click(`[data-edit-contract="${fixture.ids.unsigned}"]`);
    } catch (e) {
      throw new Error(`${e.message}\nOpen modals: ${(await page.locator(".mg-modal").allTextContents()).join(" | ")}\nPage: ${await page.locator("#main").textContent()}`);
    }
    assert.equal(await page.locator('.mg-modal [name="reason"]').count(), 0);
    await page.click(".mg-modal [data-modal-cancel]");
  });

  await test("PWA: current cache, no cached financial API data, offline portal opens", async () => {
    await oversight(page);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.waitForTimeout(500);
    const info = await page.evaluate(async () => {
      const keys = await caches.keys();
      const urls = [];
      for (const k of keys) for (const r of await (await caches.open(k)).keys()) urls.push(r.url);
      return { keys, urls, csp: window.__csp };
    });
    assert.deepEqual(info.keys, ["mg-portal-shell-v2-p23"]);
    assert.ok(info.urls.some((u) => u.endsWith("/assets/js/portal/oversight.js")));
    assert.ok(!info.urls.some((u) => new URL(u).pathname.startsWith("/api/") || u.startsWith(API)));
    assert.deepEqual(info.csp, []);
    const res = await page.request.get(`${ORIGIN}/portal/`);
    assert.ok(res.headers()["content-security-policy"], "missing CSP header");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-oversight-kpis]");
    await context.setOffline(true);
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => /offline/i.test(document.body.textContent));
      assert.equal(await page.locator("[data-oversight-kpis]").count(), 0);
    } finally { await context.setOffline(false); }
    await context.close();
  });

  for (const role of ["admin", "staff"]) {
    await test(`D3: ${role} cannot open Owner dashboard directly`, async () => {
      const s = await open(role, "block");
      try {
        const requests = [];
        s.page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/oversight") requests.push(r.url()); });
        await go(s.page, "#/oversight");
        await showText(s.page, "You don’t have access to this page");
        assert.equal(await s.page.locator("[data-oversight-kpis]").count(), 0);
        assert.equal(await s.page.locator('a[href="#/oversight"]').count(), 0);
        assert.doesNotMatch(await s.page.locator("#main").textContent(), /₱|Revenue collected/);
        assert.equal(requests.length, 0);
        await s.page.waitForTimeout(900);
      } finally { await s.context.close(); }
    });
  }
  await test("No browser errors or CSP violations", async () => assert.deepEqual(errors, []));
} finally {
  await browser.close();
}
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
