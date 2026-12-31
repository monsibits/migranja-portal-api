import target, { browserArgs, requirePreview } from "../test-target.mjs";
requirePreview("phase1-browser-tests.mjs");
import fs from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { getPreviewFixtures } from "./preview-fixtures.mjs";
const PREVIEW_CREDENTIALS = process.env.PREVIEW_CREDENTIALS_FILE || ((await import("node:fs")).existsSync(new URL("../../.sample-staff-preview", import.meta.url))
  ? new URL("../../.sample-staff-preview", import.meta.url)
  : "/workspace/migranja-portal-api/.sample-staff-preview");

const PORTAL_URL = target.portal;

// Parse preview test credentials without ever printing them
const creds = {};
let lastEmail = "";
for (const line of fs.readFileSync(PREVIEW_CREDENTIALS, "utf8").split("\n")) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { creds[lastEmail] = pw[1].trim(); lastEmail = ""; }
}

const port = 9229;
const userDataDir = `/tmp/chrome-mg-test-${Date.now()}`;
const chrome = spawn("/usr/bin/google-chrome", [
  "--headless=new",
  "--no-sandbox",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${userDataDir}`,
  ...browserArgs, "about:blank"
], { stdio: "ignore" });

async function waitForCdp() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Chrome CDP did not start");
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
  }
  async connect() {
    await new Promise((res, rej) => {
      this.ws.addEventListener("open", res);
      this.ws.addEventListener("error", rej);
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (process.env.BROWSER_TRACE_FILE && msg.method === "Network.requestWillBeSent") {
        const r = msg.params.request;
        if (r.method !== "GET" && r.method !== "OPTIONS" && r.url.startsWith(`${target.api}/`)) {
          let body = null;
          try { body = JSON.parse(r.postData || "null"); } catch {}
          const path = new URL(r.url).pathname;
          if (!path.startsWith("/api/auth/")) fs.appendFileSync(process.env.BROWSER_TRACE_FILE, JSON.stringify({method:r.method,path,body}) + "\n", {mode:0o600});
        }
      } else if (process.env.BROWSER_TRACE_FILE && msg.method === "Network.responseReceived") {
        const r = msg.params.response;
        if (r.url === `${target.api}/api/auth/login` && r.status === 200) {
          const id = msg.params.requestId;
          setTimeout(async () => {
            try {
              const b = await this.send("Network.getResponseBody", {requestId:id});
              const j = JSON.parse(b.body);
              fs.appendFileSync(process.env.BROWSER_TRACE_FILE, JSON.stringify({path:"/api/auth/login",tokenHash:createHash("sha256").update(j.token).digest("hex")}) + "\n", {mode:0o600});
            } catch {}
          }, 100);
        }
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.pageErrors.push(msg.params.exceptionDetails?.text || "exception");
      } else if (msg.method === "Log.entryAdded" && msg.params.entry?.level === "error") {
        const txt = msg.params.entry.text || "";
        // Ignore expected network failure logs during intentional offline test
        if (!txt.includes("ERR_INTERNET_DISCONNECTED")) this.consoleErrors.push(txt);
      }
    });
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Network.enable");
    await this.send("Log.enable");
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result?.value;
  }
  async waitFor(jsPredicate, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const v = await this.eval(jsPredicate);
      if (v) return v;
      await new Promise((r) => setTimeout(r, 200));
    }
    const page = await this.eval(`(document.querySelector("#main")?.innerText || "") + " | " + (document.querySelector(".mg-modal")?.innerText || "")`).catch(() => "");
    throw new Error(`Timed out waiting for: ${jsPredicate} | page: ${String(page).slice(0, 1200)}`);
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

const results = [];
async function test(id, name, fn) {
  try {
    const note = await fn();
    results.push({ id, name, pass: true, note: note || "" });
    console.log(`PASS  ${id}  ${name}${note ? ` — ${note}` : ""}`);
  } catch (err) {
    results.push({ id, name, pass: false, note: err.message });
    console.log(`FAIL  ${id}  ${name} — ${err.message}`);
  }
}

let cdp;
try {
  const wsUrl = await waitForCdp();
  cdp = new CDP(wsUrl);
  await cdp.connect();
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__cspViolations=[];document.addEventListener('securitypolicyviolation',e=>window.__cspViolations.push(e.violatedDirective+' '+e.blockedURI));" });

  // Set iPad Portrait 768x1024
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true });
  await cdp.send("Page.navigate", { url: PORTAL_URL });
  await cdp.waitFor(`Boolean(document.querySelector('input[name="email"]'))`);

  // A2-UI: Manifest + SW + Login as Staff
  await test("A2-UI", "Portal loads on preview Pages, SW registers, Staff signs in", async () => {
    const hasManifest = await cdp.eval(`Boolean(document.querySelector('link[rel="manifest"]'))`);
    assert.equal(hasManifest, true);
    const email = "carlo.mendoza@sample.invalid";
    await cdp.eval(`(() => {
      const e = document.querySelector('input[name="email"]');
      const p = document.querySelector('input[name="password"]');
      e.value = ${JSON.stringify(email)};
      p.value = ${JSON.stringify(creds[email])};
      e.closest('form').requestSubmit();
    })()`);
    await cdp.waitFor(`!document.querySelector('#app-screen').hidden && document.querySelector('#main').innerText.length > 20`);
    const swState = await cdp.eval(`(async () => {
      const regs = await navigator.serviceWorker.getRegistrations();
      return regs.length;
    })()`);
    assert.ok(swState >= 1, "Service worker not registered");
    return `signed in, ${swState} SW registered`;
  });

  // Pick a dedicated today/tomorrow event without touching manual QA events.
  const browserFixtures = await getPreviewFixtures({ withRunSheet: true });
  const browserEventId = browserFixtures.todayEventId;

  await cdp.eval(`window.location.hash = "#/event-mode"`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-em-download]')) && document.querySelectorAll('.em-event-card').length >= 2`);

  // A4-UI & A20/A21-Portrait: Open Event Mode, verify cards, touch targets >=44px, zero overflow, Guided Access check
  if (!process.env.ONLY) await test("A20-Portrait", "iPad Portrait (768x1024): Event Mode renders, >=44px targets, 0 overflow, Guided Access safe", async () => {
    await cdp.eval(`window.location.hash = "#/event-mode"`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-em-download]')) && document.querySelectorAll('.em-event-card').length >= 2`);
    const metrics = await cdp.eval(`(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const btns = [...document.querySelectorAll('.em-btn, .em-tab')];
      const minH = Math.min(...btns.map(b => b.getBoundingClientRect().height));
      const externalLinks = [...document.querySelectorAll('#main a[href]')].filter(a => {
        const h = a.getAttribute('href') || '';
        return h.startsWith('http') || (h.startsWith('/') && !h.startsWith('/portal'));
      }).map(a => a.getAttribute('href'));
      return { overflow, btnCount: btns.length, minH: Math.round(minH), externalLinks };
    })()`);
    assert.ok(metrics.overflow <= 1, `Horizontal overflow: ${metrics.overflow}px`);
    assert.ok(metrics.minH >= 44, `Touch target too small: ${metrics.minH}px`);
    assert.equal(metrics.externalLinks.length, 0, `External links in Event Mode: ${metrics.externalLinks}`);
    return `${metrics.btnCount} touch buttons (min ${metrics.minH}px), overflow=${metrics.overflow}px, 0 external links`;
  });

  const restoreOnline = () => cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const selected = process.env.ONLY ? process.env.ONLY.split(",") : null;
  const enabled = (id) => !selected || selected.includes(id);

  // A7 & A8: Download for offline -> go offline -> queue incident -> come back online -> syncs
  if (enabled("A7-A8")) await test("A7-A8", "Offline bundle download, queue incident offline, auto-sync when back online", async () => {
    try {
      await cdp.eval(`document.querySelector('[data-em-download]').click()`);
      await cdp.waitFor(`/Downloaded \\d+ event\\(s\\) for offline use\\./.test(document.querySelector('.mg-toast')?.textContent || '')`);
      await cdp.waitFor(`Boolean(document.querySelector('[data-em-download]')) && !document.querySelector('[data-em-download]').disabled`);
      await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      await cdp.eval(`window.location.hash = ${JSON.stringify("#/event-mode?event=" + encodeURIComponent(browserEventId) + "&section=incidents")}`);
      await cdp.waitFor(`Boolean(document.querySelector('[data-add-incident]'))`);
      const marker = `SAMPLE offline browser test ${Date.now()}`;
      await cdp.eval(`(() => {
        const f = document.querySelector('[data-add-incident]');
        f.querySelector('textarea[name="detail"]').value = ${JSON.stringify(marker)};
        f.requestSubmit();
      })()`);
      await cdp.waitFor(`(document.querySelector('[data-em-sync-status]')?.textContent || '').includes('waiting to sync')`);
      const bannerWhileOffline = await cdp.eval(`document.querySelector('[data-em-sync-status]')?.textContent || ''`);
      assert.equal(bannerWhileOffline, "Saved on this iPad · 1 waiting to sync");
      await restoreOnline();
      await cdp.eval(`window.dispatchEvent(new Event('online'))`);
      await new Promise(r => setTimeout(r, 1500));
      let pending = await cdp.eval(`(async () => {
        const m = await import('/assets/js/portal/offline-db.js');
        const a = await import('/assets/js/portal/api.js');
        const me = await a.api('/api/auth/me');
        return m.getPendingCount(me.user.id);
      })()`);
      for (let attempt = 0; pending !== 0 && attempt < 30; attempt++) {
        await new Promise(r => setTimeout(r, 500));
        pending = await cdp.eval(`(async () => {
          const m = await import('/assets/js/portal/offline-db.js');
          const a = await import('/assets/js/portal/api.js');
          const me = await a.api('/api/auth/me');
          return m.getPendingCount(me.user.id);
        })()`);
      }
      assert.equal(pending, 0, "Offline changes did not sync automatically");
      await cdp.eval(`window.location.hash = ${JSON.stringify("#/event-mode?event=" + encodeURIComponent(browserEventId) + "&section=arrivals")}`);
      await cdp.waitFor(`Boolean(document.querySelector('[data-add-arrival]'))`);
      await cdp.eval(`window.location.hash = ${JSON.stringify("#/event-mode?event=" + encodeURIComponent(browserEventId) + "&section=incidents")}`);
      await cdp.waitFor(`document.querySelector('#main').innerText.includes(${JSON.stringify(marker)})`);
      const after = await cdp.eval(`document.querySelector('[data-em-sync-status]')?.textContent || ''`);
      assert.ok(!after.includes("waiting to sync"), `Still waiting: ${after}`);
      return `"${bannerWhileOffline}" -> synced automatically and persisted`;
    } catch (err) {
      let detail = "";
      try { detail = await cdp.eval(`document.querySelector('#main')?.innerText.slice(0, 1200) + ' | modal: ' + (document.querySelector('.mg-modal')?.innerText || '')`); } catch {}
      throw new Error(err.message + (detail ? " | page: " + detail : ""));
    } finally {
      await restoreOnline();
    }
  });

  // A21-Landscape: Check iPad Landscape 1024x768
  await test("A21-Landscape", "iPad Landscape (1024x768): 0 overflow, 0 console/page errors", async () => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 768, deviceScaleFactor: 2, mobile: true });
    await cdp.eval(`window.location.hash = ${JSON.stringify("#/event-mode?event=" + encodeURIComponent(browserEventId) + "&section=runsheet")}`);
    await cdp.waitFor(`document.querySelectorAll('.em-step-card').length >= 4`);
    const overflow = await cdp.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.ok(overflow <= 1, `Landscape overflow: ${overflow}px`);
    assert.equal(cdp.pageErrors.length, 0, `Page errors: ${cdp.pageErrors.join("; ")}`);
    return `overflow=${overflow}px, 0 page errors`;
  });

  await test("F6-SW", "Browser has no CSP violations and caches the final offline page", async () => {
    await cdp.eval(`navigator.serviceWorker.ready.then(() => true)`);
    const state = await cdp.waitFor(`(async () => {
      const names = await caches.keys();
      if (!names.includes("mg-portal-shell-v2-p25")) return false;
      const cache = await caches.open("mg-portal-shell-v2-p25");
      const offline = await cache.match("/portal/offline");
      const home = await cache.match("/portal/");
      if (!offline || !home) return false;
      return { names, offline: offline.url, redirected: offline.redirected, status: offline.status };
    })()`, 10000);
    assert.equal(state.status, 200);
    assert.equal(state.redirected, false);
    assert.ok(state.offline.endsWith("/portal/offline"));
    const csp = cdp.consoleErrors.filter((e) => /content security policy|Refused to/i.test(e));
    csp.push(...await cdp.eval(`window.__cspViolations || []`));
    assert.deepEqual(csp, []);
    return `cache ${state.names.join(", ")}; offline page cached; 0 CSP errors`;
  });

  // A18: Logout clears IndexedDB
  if (!process.env.ONLY) await test("A18", "Logout clears per-user IndexedDB Event Mode store", async () => {
    const before = await cdp.eval(`(async () => (await indexedDB.databases()).map(d => d.name).filter(n => n && n.startsWith('mg_event_mode_v2_')))()`);
    assert.ok(before.length >= 1, "Expected IndexedDB store before logout");
    await cdp.eval(`document.querySelector('[data-logout]').click()`);
    await cdp.waitFor(`!document.querySelector('#login-screen').hidden && Boolean(document.querySelector('input[name="email"]'))`);
    const after = await cdp.eval(`(async () => (await indexedDB.databases()).map(d => d.name).filter(n => n && n.startsWith('mg_event_mode_v2_')))()`);
    assert.equal(after.length, 0, `IndexedDB not cleared on logout: ${after.join(", ")}`);
    return `deleted ${before[0]}`;
  });
} finally {
  if (cdp) { try { await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); } catch {} }
  if (cdp) cdp.close();
  chrome.kill("SIGKILL");
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

const failed = results.filter((r) => !r.pass);
console.log(`\nBrowser Suite Summary: ${results.length - failed.length}/${results.length} passed.`);
if (failed.length) process.exit(1);
