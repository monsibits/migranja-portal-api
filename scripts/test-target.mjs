// Shared target selection for all test scripts. Tests use preview unless live is explicitly confirmed.
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PREVIEW = {
  name: "preview",
  api: "https://migranja-portal-preview.migranja-events.workers.dev",
  site: "https://migranja-preview.pages.dev"
};
const LIVE = {
  name: "live",
  api: "https://migranja-portal.migranja-events.workers.dev",
  site: "https://www.migranjaevents.com"
};

export function resolveTarget(argv = process.argv.slice(2), env = process.env) {
  const flags = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target") flags.push(argv[++i] || "");
    else if (argv[i].startsWith("--target=")) flags.push(argv[i].slice("--target=".length));
    else if (argv[i] === "--live") throw new Error("Use --target=live together with CONFIRM_LIVE_TESTS=yes to test live.");
  }
  if (flags.length > 1) throw new Error("Specify --target only once.");
  const name = flags.length ? flags[0] : "preview";
  if (name !== "preview" && name !== "live") throw new Error(`Unknown test target "${name}". Use --target=preview or --target=live.`);
  if (name === "live" && env.CONFIRM_LIVE_TESTS !== "yes") {
    throw new Error("Refusing to run tests against live. --target=live also requires CONFIRM_LIVE_TESTS=yes.");
  }
  const selected = name === "live" ? LIVE : PREVIEW;
  const result = { ...selected, portal: `${selected.site}/portal/` };
  for (const [key, field] of [["PORTAL_API_URL", "api"], ["PORTAL_URL", "portal"]]) {
    const value = env[key];
    if (!value) continue;
    let actual;
    try {
      const u = new URL(value);
      if (u.username || u.password || u.search || u.hash) throw new Error("invalid");
      actual = u.href.replace(/\/+$/, "");
    } catch {
      throw new Error(`${key} is not a valid URL.`);
    }
    if (actual !== result[field].replace(/\/+$/, "")) {
      throw new Error(`${key} does not match the ${name} target. Live testing requires --target=live and CONFIRM_LIVE_TESTS=yes.`);
    }
  }
  return Object.freeze(result);
}

export function isLiveHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/\.$/, "");
  return h === "migranjaevents.com" || h.endsWith(".migranjaevents.com") || h === "migranja-portal.migranja-events.workers.dev";
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

let target;
try {
  target = resolveTarget();
} catch (err) {
  fail(err.message);
}
export default target;

// DNS blocking also covers browser redirects and service worker requests.
export const browserArgs = target.name === "preview"
  ? ["--host-resolver-rules=MAP migranjaevents.com ~NOTFOUND, MAP *.migranjaevents.com ~NOTFOUND, MAP migranja-portal.migranja-events.workers.dev ~NOTFOUND"]
  : [];

export function smokeCredentials() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  if (target.name === "live") return process.env.LIVE_CREDENTIALS_FILE || join(root, ".sample-staff");
  return process.env.PREVIEW_CREDENTIALS_FILE || join(root, ".sample-staff-preview");
}

export function requirePreview(script) {
  if (target.name !== "preview") fail(`${script} creates or uses preview-only test data and cannot run against live.`);
}

if (target.name === "preview") {
  const originalFetch = globalThis.fetch;
  const check = (value) => {
    const raw = typeof value === "string" || value instanceof URL ? String(value) : value.url;
    let u;
    try { u = new URL(raw); } catch { return; }
    if (isLiveHost(u.hostname)) throw new Error(`Blocked live request to ${u.hostname}. Use --target=live and CONFIRM_LIVE_TESTS=yes to test live.`);
  };
  globalThis.fetch = async (input, init = {}) => {
    check(input);
    const mode = init.redirect || (typeof Request !== "undefined" && input instanceof Request ? input.redirect : "follow");
    if (mode !== "follow") return originalFetch(input, init);

    let current = typeof Request !== "undefined" && input instanceof Request ? input : null;
    let url = current ? current.url : String(input);
    let options = { ...(current ? { method: current.method, headers: current.headers } : {}), ...init, redirect: "manual" };
    if (current && current.method !== "GET" && current.method !== "HEAD" && init.body === undefined) {
      options.body = await current.clone().arrayBuffer();
      options.duplex = "half";
    }
    for (let redirects = 0; ; redirects++) {
      check(url);
      const response = await originalFetch(url, options);
      if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.has("location")) return response;
      if (redirects >= 20) throw new Error("Too many redirects.");
      const next = new URL(response.headers.get("location"), url).href;
      check(next);
      const method = String(options.method || "GET").toUpperCase();
      const headers = new Headers(options.headers || {});
      options = { ...options, headers };
      if ((response.status === 303 && method !== "HEAD") || ([301, 302].includes(response.status) && method === "POST")) {
        options.method = "GET";
        delete options.body;
        delete options.duplex;
        headers.delete("content-type");
        headers.delete("content-length");
      }
      if (new URL(next).origin !== new URL(url).origin) headers.delete("authorization");
      await response.body?.cancel().catch(() => {});
      url = next;
    }
  };
}
