// Fast navigation between event sheets must always show the roster of the displayed event.
import fs from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { browserArgs, requirePreview } from "../test-target.mjs";
import { API, ORIGIN, credentials, login, req } from "./phase4-preview-client.mjs";
requirePreview("phase4-roster-race-tests.mjs");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "/workspace/newyear-qa/node_modules/playwright");
const fixture = JSON.parse(fs.readFileSync(process.env.P4R_FIXTURE || "/workspace/migranja-v2/phase4-race/report-records.json", "utf8"));
const race = fixture.race;
assert.ok(race, "fixture needs two race events");
const today = race.today, tomorrow = race.tomorrow;
const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
try {
  const owner = await login("owner");
  const staffFor = async (event) => (await req(owner, "GET", `/api/event-staff?event_id=${encodeURIComponent(event.event)}`)).data.roster.map((a) => a.staff_id);
  const a = await staffFor(today), b = await staffFor(tomorrow);
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  assert.notDeepEqual(a, b, "the two events need different staff");

  for (const role of ["owner", "admin"]) {
    const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
    const writes = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/event-staff") && r.method() !== "GET") writes.push(`${r.method()} ${r.url()}`);
    });
    await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
    const c = credentials(role);
    await page.fill('input[name="email"]', c.email);
    await page.fill('input[name="password"]', c.password);
    await page.click('[data-login-form] button[type="submit"]');
    await page.waitForSelector("#app-screen:not([hidden])");

    const reset = async () => {
      await page.evaluate(() => { location.hash = "#/dashboard"; });
      await page.waitForFunction(() => !document.querySelector("[data-save-sheet]"));
      await page.waitForLoadState("networkidle");
    };
    const transition = async (from, to, delay) => {
      await page.evaluate(async ({ from, to, delay }) => {
        location.hash = `#/events?sheet=${encodeURIComponent(from)}`;
        if (delay) await new Promise((r) => setTimeout(r, delay));
        location.hash = `#/events?sheet=${encodeURIComponent(to)}`;
      }, { from: from.event, to: to.event, delay });
    };
    const verify = async (to, wait = 700) => {
      await page.waitForSelector(`[data-save-sheet="${to.event}"]`);
      await page.waitForLoadState("networkidle");
      await sleep(wait);
      const state = await page.evaluate(() => ({
        hash: location.hash,
        headings: [...document.querySelectorAll("#main h1, #main h2, #main p")].slice(0, 4).map((e) => e.textContent),
        main: document.querySelector("#main").textContent,
        sheets: [...document.querySelectorAll("#main [data-save-sheet]")].map((e) => e.getAttribute("data-save-sheet")),
        rosters: [...document.querySelectorAll("#main [data-event-staff]")].map((e) => e.getAttribute("data-event-staff")),
        rows: [...document.querySelectorAll("#main [data-event-staff] [data-assignment]")].map((e) => e.getAttribute("data-assignment")),
        edits: [...document.querySelectorAll("#main [data-edit-assignment]")].map((e) => e.getAttribute("data-edit-assignment")),
        removes: [...document.querySelectorAll("#main [data-remove-assignment]")].map((e) => e.getAttribute("data-remove-assignment")),
        reports: [...document.querySelectorAll('#main a[href^="#/post-event-report?event="]')].map((e) => e.getAttribute("href"))
      }));
      assert.equal(new URLSearchParams(state.hash.split("?")[1]).get("sheet"), to.event);
      assert.deepEqual(state.sheets, [to.event]);
      assert.ok(state.main.includes(to.client), `sheet does not show ${to.client}`);
      assert.deepEqual(state.rosters, [to.event]);
      assert.deepEqual(state.rows, [to.shift]);
      assert.deepEqual(state.edits, [to.shift]);
      assert.deepEqual(state.removes, [to.shift]);
      assert.deepEqual(state.reports, [`#/post-event-report?event=${encodeURIComponent(to.event)}`]);
    };

    for (const [label, from, to] of [["today to tomorrow", today, tomorrow], ["tomorrow to today", tomorrow, today]]) {
      await test(`${role}: ${label} within 0, 25 and 50 ms`, async () => {
        for (const delay of [0, 25, 50]) {
          await reset();
          await transition(from, to, delay);
          try { await verify(to); }
          catch (e) { throw new Error(`${label}, ${delay} ms: ${e.message}`); }
        }
      });
    }

    await test(`${role}: delayed response from the previous event is discarded`, async () => {
      for (const [from, to] of [[today, tomorrow], [tomorrow, today]]) {
        await reset();
        const pattern = (url) => url.origin === new URL(API).origin && url.pathname === "/api/event-staff" && url.searchParams.get("event_id") === from.event;
        const handler = async (route) => {
          const response = await route.fetch();
          await sleep(1200);
          await route.fulfill({ response }).catch(() => {});
        };
        await page.route(pattern, handler);
        try {
          await transition(from, to, 50);
          await verify(to, 1500);
        } finally { await page.unroute(pattern, handler); }
      }
    });

    await test(`${role}: buttons from a previous event cannot edit or remove its staff`, async () => {
      await reset();
      await page.evaluate((id) => { location.hash = `#/events?sheet=${encodeURIComponent(id)}`; }, today.event);
      await page.waitForSelector(`[data-event-staff="${today.event}"]`);
      let dialogs = 0;
      const onDialog = async (d) => { dialogs++; await d.dismiss(); };
      page.on("dialog", onDialog);
      await page.evaluate(() => {
        const edit = document.querySelector("[data-edit-assignment]");
        const remove = document.querySelector("[data-remove-assignment]");
        history.replaceState(null, "", "#/dashboard");
        edit.click(); remove.click();
      });
      await sleep(300);
      assert.equal(dialogs, 0);
      assert.deepEqual(writes, []);
      assert.equal(await page.locator('[data-assignment-details][open]').count(), 0);
      page.off("dialog", onDialog);

      // Return through the router; the original assignment must still exist.
      await page.evaluate((id) => { location.hash = `#/events?sheet=${encodeURIComponent(id)}`; }, today.event);
      await verify(today);
    });
    await context.close();
  }
  await test("no browser errors or CSP violations", async () => assert.deepEqual(errors, []));
} finally {
  await browser.close();
}
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
