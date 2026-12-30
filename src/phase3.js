import {
  auditStmt,
  clientIp,
  isoNow,
  json,
  originAllowed,
  randomId,
  readJson,
  sha256Hex,
  todayISO
} from "./index.js";

// Phase 3 slice 1: private client links and the client document view.
// The raw token is returned once, when a link is created. Only its SHA-256 hash is stored.
// The token travels in the URL fragment to the client page, which strips it and sends it in a POST body.

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const LINK_ID_RE = /^[0-9a-f-]{36}$/;
const TEST_RUN_RE = /^p2qa-\d{13}-[a-f0-9]{4}$/;
const VIEW_LIMIT = 30;
const VIEW_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_DAYS = 30;
const UNAVAILABLE = "This link is no longer available. Please contact Mi Granja Events and we will gladly send you a new one. Salamat po!";

function previewOnly(env) {
  return env.PREVIEW_MODE === "1";
}

function canManageLinks(user) {
  return user && (user.role === "owner" || user.role === "admin");
}

function pesos(cents, fallback) {
  if (cents !== null && cents !== undefined) return Number(cents) / 100;
  return Number(fallback || 0);
}

function newToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function readTestRun(env, value) {
  if (value === undefined || value === null || value === "") return { run: null };
  if (!previewOnly(env) || typeof value !== "string" || !TEST_RUN_RE.test(value)) return { error: true };
  return { run: value };
}

function linkState(row, now) {
  if (row.revoked_at) return "revoked";
  if (row.expires_at && row.expires_at <= now) return "expired";
  return "active";
}

async function listLinks(request, env, user, url) {
  if (!canManageLinks(user)) return json({ error: "Only Owner and Admin can manage client links." }, 403, request);
  const quoteId = url.searchParams.get("quote_id");
  const contractId = url.searchParams.get("contract_id");
  const clauses = [];
  const args = [];
  if (quoteId) { clauses.push("l.quote_id = ?"); args.push(quoteId); }
  if (contractId) { clauses.push("l.contract_id = ?"); args.push(contractId); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = await env.DB.prepare(
    `SELECT l.id, l.quote_id, l.contract_id, l.expires_at, l.revoked_at, l.created_at, l.is_sample,
            COALESCE(q.number, c.number) AS document_number,
            COALESCE(q.client_name, c.client_name) AS client_name
     FROM client_links l
     LEFT JOIN quotes q ON q.id = l.quote_id
     LEFT JOIN contracts c ON c.id = l.contract_id
     ${where}
     ORDER BY l.created_at DESC LIMIT 300`
  ).bind(...args).all();
  const now = isoNow();
  const links = (rows.results || []).map((r) => ({
    id: r.id,
    document_type: r.quote_id ? "quote" : "contract",
    document_id: r.quote_id || r.contract_id,
    document_number: r.document_number || "",
    client_name: r.client_name || "",
    expires_at: r.expires_at,
    revoked_at: r.revoked_at || null,
    created_at: r.created_at,
    is_sample: r.is_sample,
    state: linkState(r, now)
  }));
  return json({ links }, 200, request);
}

async function createLink(request, env, user) {
  if (!canManageLinks(user)) return json({ error: "Only Owner and Admin can manage client links." }, 403, request);
  if (!originAllowed(request) || !request.headers.get("Origin")) return json({ error: "This request is not allowed from that page." }, 403, request);
  const body = await readJson(request);
  if (!body || typeof body !== "object") return json({ error: "Please send the link details." }, 400, request);
  const quoteId = typeof body.quote_id === "string" && body.quote_id ? body.quote_id : null;
  const contractId = typeof body.contract_id === "string" && body.contract_id ? body.contract_id : null;
  if ((quoteId && contractId) || (!quoteId && !contractId)) return json({ error: "Choose one quote or one contract." }, 400, request);
  let days = DEFAULT_DAYS;
  if (body.expires_days !== undefined && body.expires_days !== null && body.expires_days !== "") {
    days = Number(body.expires_days);
    if (!Number.isInteger(days) || days < 1 || days > 90) return json({ error: "Expiry must be between 1 and 90 days." }, 400, request);
  }
  const marker = readTestRun(env, body.test_run);
  if (marker.error) return json({ error: "Invalid test marker." }, 400, request);

  let doc = null;
  if (quoteId) doc = await env.DB.prepare("SELECT id, number, client_name, is_sample FROM quotes WHERE id = ?").bind(quoteId).first();
  else doc = await env.DB.prepare("SELECT id, number, client_name, is_sample FROM contracts WHERE id = ?").bind(contractId).first();
  if (!doc) return json({ error: "That document was not found." }, 404, request);

  const token = newToken();
  const tokenHash = await sha256Hex(token);
  const id = randomId();
  const now = isoNow();
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  const isSample = previewOnly(env) || doc.is_sample ? 1 : 0;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO client_links (id, token_hash, quote_id, contract_id, expires_at, is_sample, created_at, created_by, test_run)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, tokenHash, quoteId, contractId, expiresAt, isSample, now, user.id, marker.run),
    auditStmt(env, user, "client_link.create", "client_link", id, JSON.stringify({
      document_type: quoteId ? "quote" : "contract",
      document_id: quoteId || contractId,
      expires_at: expiresAt
    }), request, isSample)
  ]);
  return json({
    link: { id, document_type: quoteId ? "quote" : "contract", document_id: quoteId || contractId, document_number: doc.number, client_name: doc.client_name, expires_at: expiresAt, state: "active" },
    token,
    path: `/client/#${token}`
  }, 201, request);
}

async function revokeLink(request, env, user, id) {
  if (!canManageLinks(user)) return json({ error: "Only Owner and Admin can manage client links." }, 403, request);
  if (!originAllowed(request) || !request.headers.get("Origin")) return json({ error: "This request is not allowed from that page." }, 403, request);
  if (!LINK_ID_RE.test(id)) return json({ error: "That link was not found." }, 404, request);
  const row = await env.DB.prepare("SELECT id, revoked_at, is_sample FROM client_links WHERE id = ?").bind(id).first();
  if (!row) return json({ error: "That link was not found." }, 404, request);
  if (!row.revoked_at) {
    const now = isoNow();
    await env.DB.batch([
      env.DB.prepare("UPDATE client_links SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL").bind(now, user.id, id),
      auditStmt(env, user, "client_link.revoke", "client_link", id, JSON.stringify({ revoked_at: now }), request, row.is_sample)
    ]);
  }
  const after = await env.DB.prepare("SELECT id, revoked_at, expires_at FROM client_links WHERE id = ?").bind(id).first();
  return json({ link: { id, revoked_at: after.revoked_at, state: linkState(after, isoNow()) } }, 200, request);
}

export async function handlePhase3(request, env, user, url) {
  const path = url.pathname;
  if (!path.startsWith("/api/client-links")) return null;
  if (!previewOnly(env)) return json({ error: "Not found." }, 404, request);
  const method = request.method;
  if (path === "/api/client-links" && method === "GET") return listLinks(request, env, user, url);
  if (path === "/api/client-links" && method === "POST") return createLink(request, env, user);
  const revoke = path.match(/^\/api\/client-links\/([^/]+)\/revoke$/);
  if (revoke && method === "POST") return revokeLink(request, env, user, revoke[1]);
  return json({ error: "Not found." }, 404, request);
}

async function bumpViewLimit(env, request, testRun) {
  const ipHash = await sha256Hex(`client-view:${clientIp(request) || "unknown"}`);
  const windowStart = String(Math.floor(Date.now() / VIEW_WINDOW_MS));
  let key = `cv:${ipHash.slice(0, 32)}`;
  if (env.PREVIEW_MODE === "1" && typeof testRun === "string" && TEST_RUN_RE.test(testRun)) {
    key = `cv:${testRun}:${ipHash.slice(0, 32)}`;
  }
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`
  ).bind(key, windowStart).first();
  return (Number(row && row.count) || 1) > VIEW_LIMIT;
}

// Reads the link fresh on every request, so a revocation takes effect on the next view.
async function loadActiveLink(env, tokenHash) {
  const row = await env.DB.prepare(
    "SELECT id, quote_id, contract_id, expires_at, revoked_at FROM client_links WHERE token_hash = ?"
  ).bind(tokenHash).first();
  if (!row) return null;
  if (linkState(row, isoNow()) !== "active") return null;
  return row;
}

async function paymentsFor(env, contract, quote) {
  const clauses = [];
  const args = [];
  if (contract) { clauses.push("contract_id = ?"); args.push(contract.id); }
  if (quote) { clauses.push("quote_id = ?"); args.push(quote.id); }
  if (contract && contract.event_id) { clauses.push("(event_id = ? AND contract_id IS NULL AND quote_id IS NULL)"); args.push(contract.event_id); }
  if (!clauses.length) return 0;
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -COALESCE(amount_cents, amount * 100) ELSE COALESCE(amount_cents, amount * 100) END), 0) AS paid
     FROM payments WHERE voided_at IS NULL AND (${clauses.join(" OR ")})`
  ).bind(...args).first();
  return Number(row && row.paid) || 0;
}

async function scheduleFor(env, contract, quote) {
  const clauses = [];
  const args = [];
  if (contract) { clauses.push("s.contract_id = ?"); args.push(contract.id); }
  if (quote) { clauses.push("ct.quote_id = ?"); args.push(quote.id); }
  if (!clauses.length) return [];
  const rows = await env.DB.prepare(
    `SELECT s.kind, s.due_date, COALESCE(s.amount_cents, s.amount * 100) AS amount_cents,
            COALESCE(x.paid_cents, 0) AS paid_cents, COALESCE(x.status, 'unpaid') AS status
     FROM payment_schedule s
     LEFT JOIN phase2_schedule x ON x.id = s.id
     LEFT JOIN contracts ct ON ct.id = s.contract_id
     WHERE ${clauses.join(" OR ")}
     ORDER BY s.due_date ASC, s.created_at ASC LIMIT 50`
  ).bind(...args).all();
  const day = todayISO();
  return (rows.results || []).map((r) => {
    const amount = Number(r.amount_cents || 0);
    const paid = Number(r.paid_cents || 0);
    const remaining = Math.max(0, amount - paid);
    return {
      kind: r.kind,
      due_date: r.due_date || null,
      amount: amount / 100,
      paid: paid / 100,
      remaining: remaining / 100,
      status: remaining === 0 && amount > 0 ? "paid" : (r.due_date && r.due_date < day ? "overdue" : (paid > 0 ? "partial" : "unpaid"))
    };
  });
}

async function clientDocument(env, link) {
  let quote = null;
  let contract = null;
  if (link.quote_id) {
    quote = await env.DB.prepare(
      "SELECT id, number, client_name, event_date, venue, subtotal, discount, total, subtotal_cents, discount_cents, total_cents, status, valid_until FROM quotes WHERE id = ?"
    ).bind(link.quote_id).first();
    if (!quote) return null;
    contract = await env.DB.prepare(
      "SELECT id, number, quote_id, event_id, client_name, event_date, venue, total, total_cents, deposit_due, deposit_due_cents, terms, status, signed_at FROM contracts WHERE quote_id = ? ORDER BY created_at DESC LIMIT 1"
    ).bind(quote.id).first();
  } else {
    contract = await env.DB.prepare(
      "SELECT id, number, quote_id, event_id, client_name, event_date, venue, total, total_cents, deposit_due, deposit_due_cents, terms, status, signed_at FROM contracts WHERE id = ?"
    ).bind(link.contract_id).first();
    if (!contract) return null;
    if (contract.quote_id) {
      quote = await env.DB.prepare(
        "SELECT id, number, client_name, event_date, venue, subtotal, discount, total, subtotal_cents, discount_cents, total_cents, status, valid_until FROM quotes WHERE id = ?"
      ).bind(contract.quote_id).first();
    }
  }

  let quoteOut = null;
  if (quote) {
    const lines = await env.DB.prepare(
      "SELECT label, qty, unit_price, amount, amount_cents FROM quote_lines WHERE quote_id = ? ORDER BY sort_order ASC"
    ).bind(quote.id).all();
    quoteOut = {
      number: quote.number,
      status: quote.status,
      valid_until: quote.valid_until || null,
      subtotal: pesos(quote.subtotal_cents, quote.subtotal),
      discount: pesos(quote.discount_cents, quote.discount),
      total: pesos(quote.total_cents, quote.total),
      lines: (lines.results || []).map((l) => ({
        label: l.label,
        qty: Number(l.qty || 0),
        unit_price: Number(l.unit_price || 0),
        amount: pesos(l.amount_cents, l.amount)
      }))
    };
  }
  const contractOut = contract ? {
    number: contract.number,
    status: contract.status,
    signed_at: contract.signed_at || null,
    total: pesos(contract.total_cents, contract.total),
    deposit_due: pesos(contract.deposit_due_cents, contract.deposit_due),
    terms: contract.terms || ""
  } : null;

  const totalCents = contract
    ? Math.round(pesos(contract.total_cents, contract.total) * 100)
    : Math.round(pesos(quote.total_cents, quote.total) * 100);
  const paidCents = await paymentsFor(env, contract, quote);
  const schedule = await scheduleFor(env, contract, quote);
  const base = contract || quote;
  return {
    client_name: base.client_name || "",
    event_date: base.event_date || (quote && quote.event_date) || null,
    venue: base.venue || (quote && quote.venue) || null,
    quote: quoteOut,
    contract: contractOut,
    schedule,
    balance: {
      total: totalCents / 100,
      paid: paidCents / 100,
      balance: Math.max(0, totalCents - paidCents) / 100
    },
    link_expires_at: link.expires_at
  };
}

export async function handleClientPortal(request, env, url) {
  if (!previewOnly(env)) return json({ error: "Not found." }, 404, request);
  if (request.method !== "POST") return json({ error: "Not found." }, 405, request);
  if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
  if (url.search) return json({ message: UNAVAILABLE }, 404, request);
  const body = await readJson(request);
  if (await bumpViewLimit(env, request, body && body.test_run)) {
    return json({ message: "Too many tries for now. Please wait a few minutes and try again. Salamat po!" }, 429, request);
  }
  const token = body && typeof body.token === "string" ? body.token : "";
  if (!TOKEN_RE.test(token)) return json({ message: UNAVAILABLE }, 404, request);
  const link = await loadActiveLink(env, await sha256Hex(token));
  if (!link) return json({ message: UNAVAILABLE }, 404, request);
  const doc = await clientDocument(env, link);
  if (!doc) return json({ message: UNAVAILABLE }, 404, request);
  return json({ document: doc }, 200, request);
}
