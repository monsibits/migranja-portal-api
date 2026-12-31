import target, { browserArgs, requirePreview } from "../test-target.mjs";
requirePreview("phase2-browser-tests.mjs");
import fs from "node:fs";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("/workspace/newyear-qa/node_modules/playwright");

const API = target.api;
const SITE = target.site;
const PORTAL = target.portal;
const PREVIEW_CREDENTIALS = process.env.PREVIEW_CREDENTIALS_FILE || "/workspace/migranja-portal-api/.sample-staff-preview";

const byEmail = {};
let lastEmail = "";
for (const line of fs.readFileSync(PREVIEW_CREDENTIALS, "utf8").split(/\r?\n/)) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { byEmail[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
const findCred = (pat) => {
  const e = Object.keys(byEmail).find((x) => pat.test(x));
  return { email: e, password: byEmail[e] };
};
const ownerCred = findCred(/qa-owner|owner/i);
const adminCred = findCred(/ana|admin/i);
const staffCred = findCred(/carlo/i);

const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const uuid = () => crypto.randomUUID();
const results = [];
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
async function test(id, fn) {
  try {
    await fn();
    results.push({ id, ok: true });
    console.log(`PASS  ${id}`);
  } catch (err) {
    results.push({ id, ok: false, error: String(err && err.message || err) });
    console.error(`FAIL  ${id}: ${err && err.message || err}`);
  }
}

async function apiReq(token, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Origin: SITE, Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function apiLogin(cred) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: SITE },
    body: JSON.stringify(cred)
  });
  return (await res.json()).token;
}

const tOwner = await apiLogin(ownerCred);
// Create an XSS-named POS item for B26
const xssName = `${run} <img src=x onerror=window.__xss=1>`;
const xssItem = (await apiReq(tOwner, "POST", "/api/pos/catalog", {
  uuid: uuid(), name: xssName, category: "expo", price: "25.00", cost: "5.00", test_run: run
})).data.item;

const browser = await chromium.launch({ executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, headless: true, args: browserArgs });
const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, serviceWorkers: "allow" });
const page = await context.newPage();

const cspViolations = [];
page.on("console", (msg) => {
  if (/Content Security Policy|CSP/i.test(msg.text())) cspViolations.push(msg.text());
});

async function uiLogin(cred) {
  await page.goto(PORTAL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[name="email"]', { timeout: 20000 });
  await page.fill('input[name="email"]', cred.email);
  await page.fill('input[name="password"]', cred.password);
  await page.click('[data-login-form] button[type="submit"]');
  await page.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
}

await test("B27 & B31 iPad 768x1024 & 1024x768 usability, touch targets >=44px, no overflow, shift rule shown", async () => {
  await uiLogin(staffCred);
  await page.evaluate((id) => { localStorage.setItem("mg_portal_device_id", id); }, `qa-p2-browser-${Date.now()}`);
  await page.click('a[href="#/pos"]');
  await page.waitForSelector("[data-pos-items]", { timeout: 15000 });

  const shiftText = await page.textContent("[data-shift-banner]");
  assert(/One open shift per iPad/i.test(shiftText) && /closing/i.test(shiftText), "shift rule text missing");

  for (const vp of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(200);
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
      const smallBtns = [...document.querySelectorAll(".pos-shell button.pos-touch")].filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (r.height < 43.5 || r.width < 43.5);
      }).length;
      const extLinks = [...document.querySelectorAll(".pos-shell a[href^='http']")].length;
      return { overflow, smallBtns, extLinks };
    });
    assert(!metrics.overflow, `horizontal overflow at ${vp.width}x${vp.height}`);
    assert(metrics.smallBtns === 0, `${metrics.smallBtns} touch targets <44px at ${vp.width}x${vp.height}`);
    assert(metrics.extLinks === 0, `found ${metrics.extLinks} external links`);
  }
});

await test("B26 XSS rendered as text, zero CSP violations, SW mg-portal-shell-v2-p25 caches no API responses", async () => {
  const xssTriggered = await page.evaluate(() => Boolean(window.__xss));
  assert(!xssTriggered, "XSS executed!");
  const itemText = await page.textContent("[data-pos-items]");
  assert(itemText.includes("<img src=x"), "XSS string should render as escaped text");
  assert(cspViolations.length === 0, `CSP violations: ${cspViolations.join("; ")}`);

  // Verify service worker cache name & no API responses cached
  await page.waitForTimeout(1000);
  const swCheck = await page.evaluate(async () => {
    const keys = await caches.keys();
    let apiCached = false;
    for (const k of keys) {
      const c = await caches.open(k);
      const reqs = await c.keys();
      if (reqs.some((r) => r.url.includes("/api/") || r.url.includes("workers.dev"))) apiCached = true;
    }
    return { keys, apiCached };
  });
  assert(swCheck.keys.includes("mg-portal-shell-v2-p25"), `expected mg-portal-shell-v2-p25, got ${JSON.stringify(swCheck.keys)}`);
  assert(!swCheck.apiCached, "API response found in SW cache!");
});

await test("B10 & B30 Offline POS checkout, reload offline, auto-sync on reconnect without manual reload, void-request hint", async () => {
  // Open shift first
  await page.click('[data-pos-tab="shift"]');
  await page.waitForSelector("[data-open-shift-form]", { timeout: 10000 });
  await page.click('[data-open-shift-form] button[type="submit"]');
  await page.waitForSelector("[data-close-shift-form]", { timeout: 15000 });

  // Download catalog for offline
  await page.click('[data-pos-tab="sell"]');
  await page.waitForSelector("[data-pos-download]", { timeout: 10000 });
  await page.click("[data-pos-download]");
  await page.waitForTimeout(600);

  // Go offline and reload portal
  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-pos-items]", { timeout: 15000 });

  // Make an offline sale
  await page.click(`[data-add-item="${xssItem.id}"]`);
  await page.waitForSelector("[data-pos-checkout]:not([disabled])", { timeout: 10000 });
  await page.click("[data-pos-checkout]");
  await page.waitForSelector("[data-sales-slip]", { timeout: 10000 });
  const slipText = await page.textContent("[data-sales-slip]");
  const modalStyle = await page.locator(".pos-modal-backdrop .mg-modal").evaluate((el) => {
    const s = getComputedStyle(el);
    return { background: s.backgroundColor, opacity: s.opacity, color: s.color };
  });
  assert(modalStyle.background === "rgb(255, 255, 255)" && modalStyle.opacity === "1", `POS modal is not solid: ${JSON.stringify(modalStyle)}`);
  assert(/Sales slip — not an official receipt/i.test(slipText) && /LOCAL-/i.test(slipText), `offline slip missing labels: ${slipText}`);
  await page.evaluate(() => document.querySelector(".pos-modal-backdrop")?.remove());

  const offlineStatus = await page.textContent("[data-pos-sync-status]");
  assert(/Saved on this iPad · 1 waiting to sync/i.test(offlineStatus), `unexpected offline status: ${offlineStatus}`);

  // Restore connection -> auto-sync without manual reload!
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForFunction(() => {
    const el = document.querySelector("[data-pos-sync-status]");
    return el && /All sales synced/i.test(el.textContent || "");
  }, null, { timeout: 20000 });

  // Verify B30 void-request UI hint
  await page.waitForSelector("[data-void-req]", { timeout: 15000 });
  await page.click("[data-void-req]");
  await page.waitForSelector("[data-void-hint]", { timeout: 10000 });
  const hint = await page.textContent("[data-void-hint]");
  const voidModalStyle = await page.locator(".pos-modal-backdrop .mg-modal").evaluate((el) => {
    const s = getComputedStyle(el);
    return { background: s.backgroundColor, opacity: s.opacity, color: s.color };
  });
  assert(voidModalStyle.background === "rgb(255, 255, 255)" && voidModalStyle.opacity === "1", `POS modal is not solid: ${JSON.stringify(voidModalStyle)}`);
  assert(/no line-item voids/i.test(hint) && /whole sale/i && /ring it again/i.test(hint), `void hint missing: ${hint}`);
  await page.evaluate(() => document.querySelector(".pos-modal-backdrop")?.remove());

  // Close shift cleanly
  await page.click('[data-pos-tab="shift"]');
  await page.waitForSelector("[data-close-shift-form]", { timeout: 10000 });
  const expectedPlaceholder = await page.getAttribute('[data-close-shift-form] input[name="counted"]', "placeholder");
  await page.fill('[data-close-shift-form] input[name="counted"]', expectedPlaceholder);
  await page.click('[data-close-shift-form] button[type="submit"]');
  await page.waitForSelector("[data-open-shift-form]", { timeout: 15000 });
});

await test("B26 Logout clears previous user's offline POS data", async () => {
  await page.click("[data-account-toggle]");
  await page.click("[data-logout]");
  await page.waitForSelector('input[name="email"]', { timeout: 15000 });
  const dbs = await page.evaluate(async () => (indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : []));
  assert(!dbs.some((n) => /mg_event_mode_v2_3f19e8c2/.test(n || "")), `Staff offline DB still present after logout: ${JSON.stringify(dbs)}`);
});

await test("P2-1 & P2-6 Solid POS modals and readable Recent sales in both iPad orientations", async () => {
  const ctx = await browser.newContext({ viewport: { width: 768, height: 1024 }, serviceWorkers: "allow" });
  try {
    const p = await ctx.newPage();
    await p.goto(PORTAL, { waitUntil: "domcontentloaded" });
    await p.fill('input[name="email"]', ownerCred.email);
    await p.fill('input[name="password"]', ownerCred.password);
    await p.click('[data-login-form] button[type="submit"]');
    await p.waitForSelector("#app-screen:not([hidden])", { timeout: 20000 });
    await p.evaluate((id) => {
      localStorage.setItem("mg_portal_device_id", id);
      location.hash = "#/pos";
    }, `qa-p2-browser-${Date.now()}`);
    await p.waitForSelector(".pos-recent-sales tbody tr", { timeout: 15000 });

    // Check every custom property used by the loaded stylesheets, including cached offline styles.
    await p.evaluate(async () => { await navigator.serviceWorker.ready; });
    for (let attempt = 0; attempt < 20; attempt++) {
      const ready = await p.evaluate(async () => Boolean(await caches.match("/assets/css/tokens.css")));
      if (ready) break;
      await p.waitForTimeout(250);
    }
    await p.reload({ waitUntil: "networkidle" });
    await p.waitForSelector(".pos-recent-sales tbody tr", { timeout: 15000 });

    const inspectVariables = () => p.evaluate(() => {
      const used = new Set();
      const missing = [];
      const root = getComputedStyle(document.documentElement);
      const walk = (rules) => {
        for (const rule of rules) {
          if (rule.style) {
            for (const m of rule.style.cssText.matchAll(/var\(\s*(--[\w-]+)/g)) used.add(m[1]);
          }
          if (rule.cssRules) walk(rule.cssRules);
        }
      };
      const sheets = (list) => {
        for (const sheet of list) {
          let rules = [];
          try { rules = sheet.cssRules; } catch { continue; }
          for (const rule of rules) if (rule.styleSheet) sheets([rule.styleSheet]);
          walk(rules);
        }
      };
      sheets([...document.styleSheets]);
      for (const name of used) if (!root.getPropertyValue(name).trim()) missing.push(name);
      return missing.sort();
    });

    const onlineMissing = await inspectVariables();
    // Some values can be scoped to an element rather than :root.
    const checkScoped = async (missing) => p.evaluate((names) => names.filter((name) =>
      ![...document.querySelectorAll("*")].some((el) => getComputedStyle(el).getPropertyValue(name).trim())
    ), missing);
    assert((await checkScoped(onlineMissing)).length === 0, `undefined CSS variables online: ${await checkScoped(onlineMissing)}`);

    for (const viewport of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }]) {
      await p.setViewportSize(viewport);
      await p.waitForTimeout(200);
      const layout = await p.locator(".pos-recent-sales").evaluate((wrap) => {
        const w = wrap.getBoundingClientRect();
        const card = wrap.closest(".portal-card").getBoundingClientRect();
        const cells = [...wrap.querySelectorAll("tbody tr")].slice(0, 5).flatMap((r) => [...r.children]);
        const clipped = cells.filter((c) => {
          const b = c.getBoundingClientRect();
          return b.left < w.left - 1 || b.right > w.right + 1 || c.scrollWidth > c.clientWidth + 1;
        }).map((c) => c.textContent.trim());
        return {
          pageOverflow: document.documentElement.scrollWidth > innerWidth,
          outside: w.left < card.left - 1 || w.right > card.right + 1,
          overflow: wrap.scrollWidth - wrap.clientWidth,
          clipped,
          scrollLeft: wrap.scrollLeft
        };
      });
      assert(!layout.pageOverflow && !layout.outside && layout.overflow <= 1 && layout.clipped.length === 0,
        `Recent sales layout at ${viewport.width}: ${JSON.stringify(layout)}`);
    }

    await p.setViewportSize({ width: 768, height: 1024 });
    const solid = async (label) => {
      await p.waitForSelector(".pos-modal-backdrop .mg-modal", { timeout: 10000 });
      const bg = await p.locator(".pos-modal-backdrop .mg-modal").evaluate((el) => getComputedStyle(el).backgroundColor);
      assert(bg === "rgb(255, 255, 255)", `${label} background: ${bg}`);
      await p.click("[data-pos-modal-close]");
    };
    await p.locator(".pos-recent-sales [data-void-sale]").first().click();
    await solid("Owner void sale");

    await ctx.setOffline(true);
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector("[data-pos-items]", { timeout: 15000 });
    const offlineMissing = await checkScoped(await inspectVariables());
    assert(offlineMissing.length === 0, `undefined CSS variables offline: ${offlineMissing}`);
    const token = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-bg").trim());
    assert(Boolean(token), "brand CSS variables missing offline");
    await ctx.setOffline(false);
  } finally {
    await ctx.close();
  }
});

await browser.close();

// Tag browser-created device/shift/sale for cleanup? We used device_id `qa-p2-browser-${Date.now()}`, so cleanup can match `device_id LIKE 'p2qa-%'` too!
const passed = results.filter((r) => r.ok).length;
console.log(`\nPHASE 2 BROWSER SUITE: ${passed}/${results.length} passed (test_run=${run})`);
if (passed !== results.length) process.exit(1);
