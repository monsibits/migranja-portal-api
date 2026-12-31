// Print the existing preview sample report to A4; long dates are substituted only in the browser.
import fs from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { browserArgs, requirePreview } from "../test-target.mjs";
import { API, ORIGIN, credentials } from "./phase4-preview-client.mjs";
requirePreview("phase4-print-tests.mjs");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "/workspace/newyear-qa/node_modules/playwright");
const out = process.env.P4_PRINT_OUTPUT || "/workspace/migranja-v2/phase4-print";
const prefix = process.env.P4_PRINT_PREFIX || "after";
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
let passed = 0, failed = 0;
try {
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(`${ORIGIN}/portal/`, { waitUntil: "domcontentloaded" });
  const c = credentials("owner");
  await page.fill('input[name="email"]', c.email);
  await page.fill('input[name="password"]', c.password);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])");
  const cases = [
    ["original", null, null],
    ["september", "2026-09-30", null],
    ["november", "2026-11-30", null],
    ["full-long-date", null, "Wednesday, September 30, 2026"]
  ];
  let override = null;
  await page.route(`${API}/api/post-event-report/evt-em-today*`, async (route) => {
    if (!override) return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    data.report.event.date = override;
    await route.fulfill({ response, json: data });
  });
  for (const [name, date, full] of cases) {
    try {
      override = date;
      await page.evaluate(() => { location.hash = "#/post-event-report"; });
      await page.waitForFunction(() => !document.querySelector("[data-post-event-report]"));
      await page.evaluate(() => { location.hash = "#/post-event-report?event=evt-em-today"; });
      await page.waitForSelector('[data-post-event-report="evt-em-today"]');
      await page.emulateMedia({ media: "print" });
      const info = await page.evaluate((full) => {
        const fields = [...document.querySelectorAll('[data-report-section="event"] .per-details > div')];
        if (full) fields[0].querySelector("dd span").textContent = full;
        const textRect = (el) => {
          const r = document.createRange(); r.selectNodeContents(el);
          return r.getBoundingClientRect();
        };
        const overlaps = [];
        for (let i = 0; i < fields.length; i++) {
          const dd = fields[i].querySelector("dd");
          const a = textRect(dd), field = fields[i].getBoundingClientRect();
          if (a.right > field.right + 1 || a.left < field.left - 1) overlaps.push(`${fields[i].querySelector("dt").textContent}: text ${Math.round(a.width)}px, field ${Math.round(field.width)}px`);
          for (let j = 0; j < fields.length; j++) if (i !== j) {
            const b = textRect(fields[j].querySelector("dd"));
            if (a.width && b.width && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1)
              overlaps.push(`overlap between ${i} and ${j}`);
          }
        }
        const sections = [...document.querySelectorAll(".per-stack > .per-section")];
        const last = getComputedStyle(sections.at(-1));
        return { date: fields[0].querySelector("dd").textContent, height: Math.round(textRect(fields[0].querySelector("dd")).height), overlaps, lastMargin: last.marginBottom, breakAfter: last.breakAfter };
      }, full);
      const file = `${out}/${prefix}-${name}.pdf`;
      await page.evaluate(async () => { await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
      await page.pdf({ path: file, format: "A4", printBackground: true });
      const pages = Number(execFileSync("pdfinfo", [file], { encoding: "utf8" }).match(/^Pages:\s+(\d+)/m)[1]);
      const blank = [];
      let text = "";
      for (let i = 1; i <= pages; i++) {
        const t = execFileSync("pdftotext", ["-f", String(i), "-l", String(i), "-layout", file, "-"], { encoding: "utf8" });
        text += t + "\n";
        if (!t.trim()) blank.push(i);
      }
      // Also detect a full-date overlap directly from PDF word positions.
      const bbox = execFileSync("pdftotext", ["-f", "1", "-l", "1", "-bbox", file, "-"], { encoding: "utf8" });
      const words = [...bbox.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)<\/word>/g)]
        .map((m) => ({ x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4], text: m[5] }));
      for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) {
        const a = words[i], b = words[j];
        if (Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 1 && Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 1)
          info.overlaps.push(`PDF words overlap: ${a.text} / ${b.text}`);
      }
      execFileSync("pdftoppm", ["-png", "-r", "90", "-f", "1", "-l", "1", "-singlefile", file, `${out}/${prefix}-${name}`]);
      console.log(`${name}: ${JSON.stringify({ ...info, pages, blank })}`);
      assert.deepEqual(info.overlaps, []);
      assert.deepEqual(blank, []);
      assert.ok(info.height < 35, "date wrapped onto more than one line");
      assert.equal(info.lastMargin, "0px");
      if (name === "original") assert.match(info.date, /Dec/);
      if (date === "2026-09-30") assert.equal(info.date, "Wed, Sep 30, 2026");
      passed++;
      console.log(`PASS  ${name}`);
    } catch (e) {
      failed++;
      console.error(`FAIL  ${name}: ${e.message}`);
    }
  }
} finally {
  await browser.close();
}
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
