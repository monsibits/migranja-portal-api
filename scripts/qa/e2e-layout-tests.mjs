// E2E-4 / D8: stacked cards, no horizontal overflow, and dates on one line.
// Reads existing preview sample data and creates no database records.
import fs from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { browserArgs, requirePreview } from "../test-target.mjs";
import { ORIGIN, credentials, login, req } from "./phase4-preview-client.mjs";
requirePreview("e2e-layout-tests.mjs");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "/workspace/newyear-qa/node_modules/playwright");
const out = process.env.E2E_LAYOUT_OUTPUT || "/workspace/migranja-v2/e2e-fix/verify";
fs.mkdirSync(out, { recursive: true });
const owner = await login("owner");
const schedules = (await req(owner, "GET", "/api/payment-schedules")).data.installments || [];
let event;
const candidates = [...new Set(schedules.filter((s) => s.event_id && s.is_sample && !String(s.client_name || "").includes("p2qa") && !/^p2qa-17986894515(?:12-06cc|37-f86c)/.test(String(s.event_id || ""))).map((s) => s.event_id))];
for (const id of candidates) {
  const sheet = await req(owner, "GET", `/api/events/${encodeURIComponent(id)}/sheet`);
  if (sheet.status === 200 && sheet.data.payment_schedule?.length) { event = id; break; }
}
assert(event, "No sample event with a payment schedule");
const screens = [
  { name: "contracts", role: "owner", hash: "#/sales?tab=contracts", root: "#main .table-wrap:has(.data)" },
  { name: "quotes", role: "owner", hash: "#/sales?tab=quotes", root: "#main .table-wrap:has(.data)" },
  { name: "admin-quotes", role: "admin", hash: "#/sales?tab=quotes", root: "#main .table-wrap:has(.data)" },
  { name: "event-payment-schedule", role: "owner", hash: `#/events?sheet=${encodeURIComponent(event)}`, root: "[data-payment-schedule] .table-wrap" },
  { name: "staff-my-schedule", role: "staff", hash: "#/schedule", root: "[data-my-schedule] .table-wrap:has([data-my-assignments])" },
  { name: "finances", role: "owner", hash: "#/finances", root: ".finance-table" }
];
const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
let passed = 0, failed = 0;
const results = [];
async function open(role, width, height) {
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: "Asia/Manila", serviceWorkers: "block" });
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
  const c = credentials(role);
  await page.fill('input[name="email"]', c.email);
  await page.fill('input[name="password"]', c.password);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])");
  return { context, page };
}
try {
  const sessions = {};
  for (const role of ["owner", "admin", "staff"]) sessions[role] = await open(role, 390, 844);
  for (const screen of screens) {
    const { page } = sessions[screen.role];
    for (const [width, height] of [[390, 844], [768, 1024], [1024, 768]]) {
      const name = `${screen.name} ${width}x${height}`;
      try {
        await page.setViewportSize({ width, height });
        await page.evaluate((h) => {
          document.querySelector("#main").innerHTML = '<div data-test-transition></div>';
          if (location.hash === h) window.dispatchEvent(new HashChangeEvent("hashchange"));
          else location.hash = h;
        }, screen.hash);
        await page.waitForFunction(() => !document.querySelector("[data-test-transition]"));
        await page.waitForSelector(`${screen.root} tbody tr`);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        await page.waitForTimeout(150);
        const r = await page.evaluate(({ root, screenName, width }) => {
          const bad = [];
          const wrap = document.querySelector(root);
          const table = wrap.querySelector("table");
          if (document.documentElement.scrollWidth > innerWidth + 1) bad.push(`page overflow ${document.documentElement.scrollWidth}>${innerWidth}`);
          if (wrap.scrollWidth > wrap.clientWidth + 1) bad.push(`table area overflow ${wrap.scrollWidth}>${wrap.clientWidth}`);
          const main = document.querySelector("#main");
          if (main.scrollWidth > main.clientWidth + 1) bad.push(`main overflow ${main.scrollWidth}>${main.clientWidth}`);
          const rows = [...table.querySelectorAll("tbody tr")];
          const requireCards = screenName !== "finances" || [390, 1024].includes(width);
          const thead = table.querySelector("thead");
          const cards = getComputedStyle(thead).display === "none";
          if (requireCards && !cards) bad.push("rows are not stacked cards");
          const outer = wrap.getBoundingClientRect();
          let dates = 0;
          const dateRe = /\b\d{4}-\d{2}-\d{2}\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?\b|\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*(?:\s+\d{4})?\b/g;
          for (const row of rows) {
            for (const td of row.querySelectorAll("td")) {
              const rect = td.getBoundingClientRect();
              if (rect.width && (rect.right > outer.right + 1 || rect.left < outer.left - 1 || rect.right > innerWidth + 1 || rect.left < -1)) bad.push(`cell outside area: ${td.textContent.trim().slice(0, 60)}`);
              if (td.scrollWidth > td.clientWidth + 1 && getComputedStyle(td).overflowX !== "visible") bad.push(`clipped cell: ${td.textContent.trim().slice(0, 60)}`);
              for (const control of td.querySelectorAll("button,a,select")) {
                const c = control.getBoundingClientRect();
                if (c.width && (c.right > outer.right + 1 || c.left < outer.left - 1)) bad.push(`control outside area: ${control.textContent.trim().slice(0, 40)}`);
              }
              const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) {
                const node = walker.currentNode;
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const part of range.getClientRects()) {
                  if (part.width && (part.right > rect.right + 1 || part.left < rect.left - 1)) bad.push(`text outside cell: ${node.textContent.trim().slice(0, 60)}`);
                }
                for (const m of node.textContent.matchAll(dateRe)) {
                  dates++;
                  const dr = document.createRange();
                  dr.setStart(node, m.index);
                  dr.setEnd(node, m.index + m[0].length);
                  const tops = [];
                  for (const p of dr.getClientRects()) {
                    if (!p.width) continue;
                    if (!tops.some((t) => Math.abs(t - p.top) < 3)) tops.push(p.top);
                  }
                  if (tops.length > 1) bad.push(`date wraps across ${tops.length} lines: ${m[0]}`);
                  const drRect = dr.getBoundingClientRect();
                  if (drRect.width && (drRect.right > rect.right + 1 || drRect.left < rect.left - 1)) bad.push(`date outside cell: ${m[0]}`);
                }
              }
            }
          }
          for (const c of window.__csp || []) bad.push(`CSP ${c}`);
          return { rows: rows.length, dates, cards, bad: [...new Set(bad)] };
        }, { root: screen.root, screenName: screen.name, width });
        await page.locator(screen.root).evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.screenshot({ path: `${out}/d8-${screen.name}-${width}.png` });
        results.push({ name, ...r });
        assert(r.rows > 0);
        assert(r.dates > 0, "no dates found");
        assert.deepEqual(r.bad, [], JSON.stringify(r.bad.slice(0, 12)));
        passed++;
        console.log(`PASS  ${name}: ${r.rows} rows, ${r.dates} dates, cards=${r.cards}`);
      } catch (e) {
        failed++;
        console.error(`FAIL  ${name}: ${e.message}`);
      }
    }
  }
} finally {
  fs.writeFileSync(`${out}/d8-results.json`, JSON.stringify(results, null, 2));
  await browser.close();
}
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
