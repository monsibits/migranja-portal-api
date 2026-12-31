// Phase 4 slice 2 browser checks against the recorded report fixture.
// Reuses that event and creates no database records.
import fs from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { browserArgs, requirePreview } from "../test-target.mjs";
import { API, ORIGIN, credentials, login, req } from "./phase4-preview-client.mjs";
requirePreview("phase4-slice2-browser-tests.mjs");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "/workspace/newyear-qa/node_modules/playwright");
const out = process.env.P4S2_OUTPUT || "/workspace/migranja-v2/phase4-slice2";
const fixture = JSON.parse(fs.readFileSync(process.env.P4R_FIXTURE || `${out}/report-records.json`, "utf8"));
const id = fixture.event_id;
const CARLO = "3f19e8c2-6a54-4b80-9d27-c1e5a0b84731";
const owner = await login("owner");
const report = (await req(owner, "GET", `/api/post-event-report/${encodeURIComponent(id)}`)).data.report;
const sizes = [[390, 844], [768, 1024], [1024, 768]];
const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
const errors = [];
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
async function open(role) {
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, timezoneId: "America/Los_Angeles", serviceWorkers: "allow" });
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(`${role}: ${e.message}`));
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(`${role}: ${m.text()}`); });
  await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
  const c = credentials(role);
  await page.fill('input[name="email"]', c.email);
  await page.fill('input[name="password"]', c.password);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])");
  return { context, page };
}
async function go(page, hash, selector) {
  await page.evaluate((h) => {
    document.querySelector("#main").innerHTML = '<div data-test-transition></div>';
    if (location.hash === h) window.dispatchEvent(new HashChangeEvent("hashchange"));
    else location.hash = h;
  }, hash);
  await page.waitForFunction(() => !document.querySelector("[data-test-transition]"));
  await page.waitForSelector(selector);
}
async function layout(page, root, name) {
  const all = [];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const bad = await page.evaluate((sel) => {
      const bad = [];
      if (document.documentElement.scrollWidth > innerWidth + 1) bad.push(`horizontal page overflow ${document.documentElement.scrollWidth}>${innerWidth}`);
      const scope = document.querySelector(sel);
      if (!scope) return [...bad, `missing ${sel}`];
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
      };
      for (const el of scope.querySelectorAll("a,button,input,select,textarea,summary")) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 43.5 || r.height < 43.5) bad.push(`small target: ${(el.textContent || el.name || el.id).trim()} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      for (const el of [scope, ...scope.querySelectorAll("*")]) {
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !visible(el)) continue;
        const size = parseFloat(getComputedStyle(el).fontSize);
        if (size < 15) bad.push(`small text: ${el.textContent.trim().slice(0, 60)} ${size}px`);
      }
      for (const c of window.__csp || []) bad.push(`CSP ${c}`);
      return bad;
    }, root);
    await page.evaluate(() => document.querySelector("#main"));
    if (["roster", "my-schedule-offline", "report-owner"].includes(name)) await page.locator(root).screenshot({ path: `${out}/${name}-${width}x${height}.png` }).catch(() => {});
    all.push(...[...new Set(bad)].map((b) => `${width}x${height}: ${b}`));
  }
  assert.deepEqual(all, []);
}
async function stored(page) {
  return page.evaluate(async () => {
    const dbs = await indexedDB.databases();
    const result = {};
    for (const { name } of dbs) {
      if (!name?.startsWith("mg_event_mode_v2_")) continue;
      result[name] = await new Promise((resolve, reject) => {
        const r = indexedDB.open(name);
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains("bundles")) { db.close(); resolve([]); return; }
          const q = db.transaction("bundles").objectStore("bundles").getAll();
          q.onerror = () => reject(q.error);
          q.onsuccess = () => { db.close(); resolve(q.result.map((x) => ({ key: x.key, finances: Boolean(x.report?.finances) }))); };
        };
      });
    }
    return result;
  });
}
const money = /₱/;

try {
  await test("D4/D5/D8: Owner and Admin see the event roster, attendance and assignment form at three sizes", async () => {
    for (const role of ["owner", "admin"]) {
      const { context, page } = await open(role);
      try {
        await go(page, `#/events?sheet=${encodeURIComponent(id)}`, "[data-event-staff]");
        const roster = page.locator("[data-event-staff]");
        assert.equal(await roster.locator("[data-assignment]").count(), report.staff.total);
        const text = await roster.innerText();
        assert.match(text, /Carlo Mendoza/);
        assert.match(text, /Late/i);
        await roster.locator("[data-assignment-details] > summary").click();
        await layout(page, "[data-event-staff]", role === "owner" ? "roster" : "roster-admin");
        assert.equal(await page.locator("#main h2").filter({ hasText: /^Staff assignment$/ }).count(), 0);
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const result = await roster.evaluate((section) => {
            const box = section.getBoundingClientRect();
            const wrap = section.querySelector(".table-wrap");
            const problems = [];
            if (wrap.scrollWidth > wrap.clientWidth + 1) problems.push(`roster scrolls sideways: ${wrap.scrollWidth}>${wrap.clientWidth}`);
            for (const row of section.querySelectorAll("[data-event-roster] tbody tr")) {
              if (getComputedStyle(row).display !== "block") problems.push("roster row is not a card");
              for (const el of row.querySelectorAll('td, button')) {
                const r = el.getBoundingClientRect();
                if (!r.width || r.left < box.left - 1 || r.right > box.right + 1 || r.left < -1 || r.right > innerWidth + 1)
                  problems.push(`roster content outside section: ${el.textContent.trim()}`);
                if (el.tagName === "BUTTON" && (r.width < 43.5 || r.height < 43.5)) problems.push("small roster button");
              }
            }
            return problems;
          });
          assert.deepEqual(result, [], `${role} ${width}x${height}`);
          for (const button of await roster.locator("[data-edit-assignment], [data-remove-assignment]").all()) {
            await button.click({ trial: true });
          }
        }

        // Overlap is reported in the form and creates nothing.
        if (role === "owner") {
          const form = roster.locator("[data-assignment-form]");
          await form.locator('[name="staff_id"]').selectOption(CARLO);
          await form.locator('[name="role"]').fill("Server");
          await form.locator('[name="call_time"]').fill("14:00");
          await form.locator('[name="end_time"]').fill("15:00");
          await form.locator('button[type="submit"]').click();
          await page.waitForFunction(() => /already assigned/.test(document.querySelector("[data-event-staff] [data-form-error]")?.textContent || ""));
          await context.setOffline(true);
          await page.evaluate(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false }));
          await form.locator('button[type="submit"]').click();
          await page.waitForFunction(() => /Assignment changes need a connection./.test(document.querySelector("[data-event-staff] [data-form-error]")?.textContent || ""));
          await context.setOffline(false);
        }
      } finally { await context.close(); }
    }
  });

  await test("D6/D8: Staff schedule opens offline after reload in Manila time and clears on logout", async () => {
    const { context, page } = await open("staff");
    try {
      await go(page, "#/schedule", "[data-my-schedule]");
      await page.waitForSelector("[data-schedule-download]");
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await page.click("[data-schedule-download]");
      try {
        await page.waitForFunction(() => /downloaded .* Manila time/.test(document.querySelector("[data-schedule-source]")?.textContent || ""));
      } catch (e) {
        throw new Error(`${e.message}\nSchedule: ${await page.locator("#main").innerText()}`.slice(0, 1800));
      }
      await layout(page, "[data-my-schedule]", "my-schedule-online");
      const online = await page.locator("[data-my-schedule]").innerText();
      assert.match(online, /All times are Manila time/);
      assert.match(online, /SAMPLE · Castillo Anniversary Lunch/);
      assert.doesNotMatch(online, money);

      await go(page, `#/post-event-report?event=${encodeURIComponent(id)}`, "[data-post-event-report]");
      await page.click("[data-report-download]");
      await page.waitForFunction(() => /Operational copy downloaded/.test(document.querySelector("[data-report-message]")?.textContent || ""));

      await page.evaluate(() => { location.hash = "#/schedule"; });
      await page.waitForSelector("[data-my-schedule]");
      await context.setOffline(true);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector("[data-my-schedule]");
      const offline = await page.locator("[data-my-schedule]").innerText();
      assert.match(offline, /Showing the schedule downloaded to this device/);
      const db = await stored(page);
      assert.ok(db[`mg_event_mode_v2_${CARLO}`]?.some((x) => x.key === "latest"));
      const expectedTime = await page.evaluate(async (uid) => {
        const m = await import("/assets/js/portal/offline-db.js");
        const a = await import("/assets/js/portal/api.js");
        const b = await m.getOfflineBundle(uid);
        return a.formatDateTime(b.staff_schedule.downloaded_at);
      }, CARLO);
      assert.ok(offline.includes(expectedTime), `download time ${expectedTime} not shown`);
      assert.ok(await page.locator('[data-my-assignments] [data-assignment]').count() > 0);
      assert.equal(await page.locator(`[data-team-event="${id}"]`).count(), 1);
      await layout(page, "[data-my-schedule]", "my-schedule-offline");

      await go(page, `#/post-event-report?event=${encodeURIComponent(id)}`, "[data-post-event-report]");
      const offlineReport = await page.locator("[data-post-event-report]").innerText();
      assert.match(offlineReport, /Offline operational copy downloaded/);
      assert.doesNotMatch(offlineReport, money);
      await layout(page, "[data-post-event-report]", "report-offline");

      const keys = await page.evaluate(() => caches.keys());
      assert.deepEqual(keys, ["mg-portal-shell-v2-p27"]);
      const cachedApi = await page.evaluate(async () => {
        const urls = [];
        for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) if (new URL(r.url).pathname.startsWith("/api/")) urls.push(r.url);
        return urls;
      });
      assert.deepEqual(cachedApi, []);

      await context.setOffline(false);
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector("#app-screen:not([hidden])");
      await page.waitForLoadState("networkidle");
      const logout = page.locator("[data-logout]");
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!(await logout.isVisible())) await page.locator("[data-account-toggle]").click();
        try { await logout.click({ timeout: 5000 }); break; }
        catch (e) { if (attempt === 2) throw e; }
      }
      await page.waitForSelector('input[name="email"]');
      await page.waitForFunction(async (uid) => !(await indexedDB.databases()).some((d) => d.name === `mg_event_mode_v2_${uid}`), CARLO);
      assert.deepEqual(await stored(page), {});
      assert.equal(await page.evaluate(() => localStorage.getItem("mg_portal_cached_user")), null);
    } finally { await context.close(); }
  });

  for (const role of ["owner", "admin", "staff"]) {
    await test(`D7/D8: ${role} report, CSV and print view respect role at three sizes`, async () => {
      const { context, page } = await open(role);
      try {
        await go(page, `#/post-event-report?event=${encodeURIComponent(id)}`, "[data-post-event-report]");
        const root = page.locator("[data-post-event-report]");
        const text = await root.innerText();
        assert.match(text, /Incomplete/i);
        for (const s of ["event", "staff", "run-sheet", "checklists", "walkarounds", "turnovers", "incidents", "arrivals", "signatures"]) {
          assert.equal(await root.locator(`[data-report-section="${s}"]`).count(), 1, s);
        }
        assert.equal(await root.locator('[data-report-section="payments"], [data-report-section="pos"], [data-report-section="profit"]').count(), role === "owner" ? 3 : 0);
        if (role === "owner") assert.match(text, money); else assert.doesNotMatch(text, money);
        assert.equal(await root.locator("[data-report-feedback]").count(), role === "staff" ? 0 : 1);
        await layout(page, "[data-post-event-report]", `report-${role}`);

        const [download] = await Promise.all([page.waitForEvent("download"), page.click("[data-report-csv]")]);
        const csv = fs.readFileSync(await download.path(), "utf8");
        assert.match(csv, /Run sheet,Completed,/);
        if (role === "owner") assert.match(csv, /Finances \(PHP\),Event profit,/);
        else assert.doesNotMatch(csv, /Finances \(PHP\)|Event profit|POS sales|₱/);

        await page.emulateMedia({ media: "print" });
        assert.equal(await page.locator(".portal-top").last().isVisible(), false);
        assert.equal(await page.locator("#app-nav").isVisible(), false);
        assert.equal(await page.locator(".per-actions").isVisible(), false);
        assert.equal(await root.locator("[data-report-feedback]").isVisible().catch(() => false), false);
        const printed = await root.innerText();
        assert.match(printed, /Run sheet/);
        if (role === "owner") assert.match(printed, /Event profit/); else assert.doesNotMatch(printed, /₱|Event profit|POS sales/);
        if (role === "staff") assert.doesNotMatch(printed, /Internal feedback/);
        const printProblems = await root.evaluate((el) => {
          const problems = [];
          for (const cell of el.querySelectorAll("td, th")) {
            const st = getComputedStyle(cell);
            if (st.overflowWrap !== "normal" || st.wordBreak !== "normal") problems.push(`print cell can break words: ${cell.textContent}`);
          }
          for (const date of el.querySelectorAll(".per-nowrap")) {
            const range = document.createRange();
            range.selectNodeContents(date);
            const rects = [...range.getClientRects()].filter((r) => r.width > 0);
            if (new Set(rects.map((r) => Math.round(r.top))).size > 1) problems.push(`split date: ${date.textContent}`);
            if (getComputedStyle(date).whiteSpace !== "nowrap") problems.push(`date can wrap: ${date.textContent}`);
          }
          for (const t of el.querySelectorAll("table")) {
            if (getComputedStyle(t).breakInside !== "avoid") problems.push("print table can split");
            const box = el.getBoundingClientRect(), r = t.getBoundingClientRect();
            if (r.right > box.right + 1) problems.push("print table overflows report");
          }
          for (const row of el.querySelectorAll("tbody tr")) if (getComputedStyle(row).breakInside !== "avoid") problems.push("print row can split");
          if (!el.querySelector('[data-report-section="staff"] .per-nowrap')) problems.push("staff dates not protected");
          return problems;
        });
        assert.deepEqual(printProblems, []);
        if (role === "owner") await page.pdf({ path: `${out}/report-print-${await page.evaluate(() => innerWidth)}.pdf`, format: "A4", printBackground: true });
        if (role !== "staff") {
          const saved = (await req(owner, "GET", `/api/post-event-report/${encodeURIComponent(id)}`)).data.report.feedback?.saved_by;
          if (saved) assert.ok((await root.locator("[data-feedback-saved-by]").innerText()).includes(saved));
        }
      } finally { await context.close(); }
    });
  }

  await test("D7: unsynced device changes mark the report Incomplete", async () => {
    const { context, page } = await open("staff");
    try {
      await page.evaluate(async ({ uid, id }) => {
        const m = await import("/assets/js/portal/offline-db.js");
        await m.enqueueOp(uid, "run_sheet", { event_id: id, title: "SAMPLE unsynced" });
      }, { uid: CARLO, id });
      await page.route(`${API}/api/post-event-report/**`, async (route) => {
        const req = route.request();
        if (req.method() !== "GET") return route.continue();
        const response = await route.fetch();
        const data = await response.json();
        if (data.report) { data.report.status = "Complete"; data.report.incomplete_reasons = []; }
        await route.fulfill({ response, json: data });
      });
      await go(page, `#/post-event-report?event=${encodeURIComponent(id)}`, "[data-post-event-report]");
      const s = await page.locator("[data-report-status-wrap]").innerText();
      assert.match(s, /Incomplete/i);
      assert.match(s, /1 unsynced change/);
      await page.evaluate(async (uid) => (await import("/assets/js/portal/offline-db.js")).clearUserOfflineData(uid), CARLO);
    } finally { await context.close(); }
  });

  for (const role of ["owner", "admin", "staff"]) {
    await test(`D8: ${role} post-event report list at three sizes`, async () => {
      const { context, page } = await open(role);
      try {
        await go(page, "#/post-event-report", ".per-list");
        await layout(page, "#main .per", "report-list");
      } finally { await context.close(); }
    });
  }

  await test("D8: no browser errors or CSP violations", async () => assert.deepEqual(errors, []));
} finally {
  await browser.close();
}
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
