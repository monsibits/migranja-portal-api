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
import { cleanProofPdf } from "./proof-pdf.js";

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
  if (!/^\/api\/(client-links|follow-ups|payment-proofs|signed-contracts|leads\/[^/]+\/follow-up|contracts\/[^/]+\/(new-version|signed-copy))/.test(path)) return null;
  if (!previewOnly(env)) return json({ error: "Not found." }, 404, request);
  const method = request.method;
  const slice2 = await handleSlice2Staff(request, env, user, url);
  if (slice2) return slice2;
  if (path === "/api/client-links" && method === "GET") return listLinks(request, env, user, url);
  if (path === "/api/client-links" && method === "POST") return createLink(request, env, user);
  const revoke = path.match(/^\/api\/client-links\/([^/]+)\/revoke$/);
  if (revoke && method === "POST") return revokeLink(request, env, user, revoke[1]);
  return json({ error: "Not found." }, 404, request);
}

async function sameSecret(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !given || !expected) return false;
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(given)),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(expected))
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

async function bumpViewLimit(env, request, body) {
  const ipHash = await sha256Hex(`client-view:${clientIp(request) || "unknown"}`);
  const windowStart = String(Math.floor(Date.now() / VIEW_WINDOW_MS));
  // The public per-IP limit always applies. Caller-supplied markers never select another bucket.
  // A separate test bucket is used only on preview when the request carries the server-side QA key.
  let key = `cv:${ipHash.slice(0, 32)}`;
  const offered = request.headers.get("X-QA-Rate-Key") || "";
  if (previewOnly(env) && offered && await sameSecret(offered, env.QA_RATE_KEY || "")) {
    const marker = body && typeof body.test_run === "string" && TEST_RUN_RE.test(body.test_run) ? body.test_run : "shared";
    key = `qa:${marker}`;
  }
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`
  ).bind(key, windowStart).first();
  // The returned count includes the current request, so attempts 1-30 are allowed.
  const count = Number(row && row.count) || 1;
  return count >= VIEW_LIMIT + 1;
}

// Reads the link fresh on every request, so a revocation takes effect on the next view.
async function loadActiveLink(env, tokenHash) {
  const row = await env.DB.prepare(
    "SELECT id, quote_id, contract_id, expires_at, revoked_at, is_sample FROM client_links WHERE token_hash = ?"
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
  return Math.max(0, Number(row && row.paid) || 0);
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
  if (await bumpViewLimit(env, request, body)) {
    return json({ message: "Too many tries for now. Please wait a few minutes and try again. Salamat po!" }, 429, request);
  }
  const token = body && typeof body.token === "string" ? body.token : "";
  if (!TOKEN_RE.test(token)) return json({ message: UNAVAILABLE }, 404, request);
  const link = await loadActiveLink(env, await sha256Hex(token));
  if (!link) return json({ message: UNAVAILABLE }, 404, request);
  const doc = await clientDocument(env, link);
  if (!doc) return json({ message: UNAVAILABLE }, 404, request);
  return json({ document: doc, ...(await slice2ClientState(env, link)) }, 200, request);
}

// ---------- Phase 3 slice 2: payment proof, e-signature, follow-ups ----------

const CONSENT_TEXT = "I have read this contract and agree to its terms. By signing, I confirm that this is my electronic signature and that I agree to sign this contract electronically.";
const PROOF_MAX_BYTES = 5 * 1024 * 1024;
const SIGNATURE_MAX_BYTES = 300 * 1024;
const SIGNATURE_MAX_W = 1600;
const SIGNATURE_MAX_H = 800;
const PROOF_NOTE_MAX = 300;

function manilaStamp(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} Asia/Manila`;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function concatParts(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function stripJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("bad jpeg");
  const parts = [bytes.subarray(0, 2)];
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) throw new Error("bad jpeg");
    const start = i;
    while (i + 1 < bytes.length && bytes[i + 1] === 0xff) i += 1;
    if (i + 1 >= bytes.length) throw new Error("bad jpeg");
    const marker = bytes[i + 1];
    if (marker === 0xd9) { parts.push(bytes.subarray(i, i + 2)); return concatParts(parts); }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { parts.push(bytes.subarray(i, i + 2)); i += 2; continue; }
    if (marker === 0x00 || marker === 0xd8 || i + 3 >= bytes.length) throw new Error("bad jpeg");
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > bytes.length) throw new Error("bad jpeg");
    let metadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (marker === 0xe0) {
      const head = String.fromCharCode(...bytes.subarray(i + 4, Math.min(end, i + 9)));
      if (head !== "JFIF\0") metadata = true;
    }
    if (!metadata) parts.push(bytes.subarray(start, end));
    i = end;
    if (marker === 0xda) {
      const scanStart = i;
      while (i < bytes.length) {
        if (bytes[i] === 0xff) {
          if (i + 1 >= bytes.length) throw new Error("bad jpeg");
          const next = bytes[i + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { i += 2; continue; }
          break;
        }
        i += 1;
      }
      parts.push(bytes.subarray(scanStart, i));
    }
  }
  throw new Error("bad jpeg");
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngChunks(bytes) {
  if (bytes.length < 8 || PNG_SIG.some((b, i) => bytes[i] !== b)) throw new Error("bad png");
  const chunks = [];
  let i = 8;
  while (i + 12 <= bytes.length) {
    const len = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
    const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
    const end = i + 12 + len;
    if (end > bytes.length) throw new Error("bad png");
    chunks.push({ type, start: i, data: bytes.subarray(i + 8, i + 8 + len), end });
    i = end;
    if (type === "IEND") return chunks;
  }
  throw new Error("bad png");
}

function stripPng(bytes) {
  const drop = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);
  const parts = [bytes.subarray(0, 8)];
  for (const c of pngChunks(bytes)) if (!drop.has(c.type)) parts.push(bytes.subarray(c.start, c.end));
  return concatParts(parts);
}

function detectProofType(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 8 && PNG_SIG.every((b, i) => bytes[i] === b)) return "image/png";
  if (bytes.length > 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-") return "application/pdf";
  return null;
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Checks a canvas PNG signature: valid PNG, within size limits, and enough visible strokes.
async function checkSignaturePng(bytes) {
  if (bytes.length > SIGNATURE_MAX_BYTES) return "The signature image is too large. Please clear it and sign again.";
  let chunks;
  try { chunks = pngChunks(bytes); } catch { return "Please sign in the signature box."; }
  const ihdr = chunks.find((c) => c.type === "IHDR");
  if (!ihdr || ihdr.data.length < 13) return "Please sign in the signature box.";
  const d = ihdr.data;
  const width = ((d[0] << 24) | (d[1] << 16) | (d[2] << 8) | d[3]) >>> 0;
  const height = ((d[4] << 24) | (d[5] << 16) | (d[6] << 8) | d[7]) >>> 0;
  const depth = d[8], color = d[9], interlace = d[12];
  if (!width || !height || width > SIGNATURE_MAX_W || height > SIGNATURE_MAX_H) return "The signature image size is not allowed. Please clear it and sign again.";
  if (depth !== 8 || interlace !== 0 || ![2, 6].includes(color)) return "Please sign in the signature box.";
  let raw;
  try {
    raw = await inflate(concatParts(chunks.filter((c) => c.type === "IDAT").map((c) => c.data)));
  } catch { return "Please sign in the signature box."; }
  const bpp = color === 6 ? 4 : 3;
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) return "Please sign in the signature box.";
  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);
  let ink = 0, minX = width, maxX = -1, minY = height, maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let x = 0; x < stride; x += 1) {
      const v = raw[rowStart + 1 + x];
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let out;
      if (filter === 0) out = v;
      else if (filter === 1) out = v + a;
      else if (filter === 2) out = v + b;
      else if (filter === 3) out = v + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        out = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else return "Please sign in the signature box.";
      cur[x] = out & 0xff;
    }
    for (let x = 0; x < width; x += 1) {
      const o = x * bpp;
      const alpha = bpp === 4 ? cur[o + 3] : 255;
      const dark = alpha > 40 && (cur[o] + cur[o + 1] + cur[o + 2]) / 3 < 170;
      if (dark) {
        ink += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    prev.set(cur);
  }
  const spanX = maxX - minX + 1, spanY = maxY - minY + 1;
  if (ink < 60 || (spanX < 24 && spanY < 24)) return "Your signature looks empty or too small. Please sign your full name in the box.";
  return null;
}

async function contractForLink(env, link) {
  if (link.contract_id) return env.DB.prepare("SELECT * FROM contracts WHERE id = ?").bind(link.contract_id).first();
  return env.DB.prepare("SELECT * FROM contracts WHERE quote_id = ? ORDER BY created_at DESC LIMIT 1").bind(link.quote_id).first();
}

async function contractSnapshot(env, contract) {
  const latest = () => env.DB.prepare("SELECT * FROM contract_versions WHERE contract_id = ? ORDER BY version DESC LIMIT 1").bind(contract.id).first();
  let version = await latest();
  if (!version) {
    await env.DB.prepare(
      `INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
       SELECT ?, k.contract_id, 1, k.content_json, COALESCE(k.is_sample, 0), ?, k.created_by
       FROM contract_current_content k WHERE k.contract_id = ?
       ON CONFLICT(contract_id, version) DO NOTHING`
    ).bind(randomId(), isoNow(), contract.id).run();
    version = await latest();
  }
  if (!version) throw new Error("Contract version not found");
  if (version.snapshot_json && version.document_hash) {
    return { snapshot: JSON.parse(version.snapshot_json), hash: version.document_hash, versionId: version.id };
  }
  const c = JSON.parse(version.content_json);
  const lines = (c.lines || []).map((l) => ({ label: l.label, qty: Number(l.qty || 0), unit_price: Number(l.unit_price || 0), amount: pesos(l.amount_cents, l.amount) }));
  const snapshot = {
    contract_id: contract.id,
    number: c.number,
    version: Number(version.version),
    version_id: version.id,
    client_name: c.client_name || "",
    event_date: c.event_date || null,
    venue: c.venue || null,
    total: pesos(c.total_cents, c.total),
    deposit_due: pesos(c.deposit_due_cents, c.deposit_due),
    terms: c.terms || "",
    lines
  };
  const serialized = JSON.stringify(snapshot);
  const hash = await sha256Hex(serialized);
  await env.DB.prepare(
    `UPDATE contract_versions SET snapshot_json = ?, document_hash = ?
     WHERE id = ? AND snapshot_json IS NULL AND document_hash IS NULL`
  ).bind(serialized, hash, version.id).run();
  return { snapshot, hash, versionId: version.id };
}

async function signatureFor(env, contractId) {
  return env.DB.prepare(
    `SELECT s.id, s.signer_name, s.signed_at, s.consent_text, d.document_hash, d.signed_at_manila, d.snapshot_json
     FROM signatures s LEFT JOIN signature_documents d ON d.signature_id = s.id WHERE s.contract_id = ?`
  ).bind(contractId).first();
}

async function proofsFor(env, link, contract) {
  const clauses = [];
  const args = [];
  if (contract) { clauses.push("p.contract_id = ?"); args.push(contract.id); }
  if (link.quote_id) { clauses.push("p.quote_id = ?"); args.push(link.quote_id); }
  if (!clauses.length) return [];
  const rows = await env.DB.prepare(
    `SELECT p.id, p.status, p.created_at, f.mime, f.bytes FROM payment_proofs p LEFT JOIN payment_proof_files f ON f.proof_id = p.id
     WHERE ${clauses.join(" OR ")} ORDER BY p.created_at DESC LIMIT 20`
  ).bind(...args).all();
  return (rows.results || []).map((r) => ({ id: r.id, status: r.status, created_at: r.created_at, mime: r.mime || null }));
}

async function slice2ClientState(env, link) {
  const contract = await contractForLink(env, link);
  let signing = { available: false, reason: contract ? null : "Your contract is not ready for signing yet. Please contact Mi Granja Events." };
  if (contract) {
    const sig = await signatureFor(env, contract.id);
    const { hash, snapshot, versionId } = await contractSnapshot(env, contract);
    signing = {
      available: !sig,
      contract_number: contract.number,
      version: snapshot.version,
      version_id: versionId,
      document_hash: hash,
      consent_text: CONSENT_TEXT,
      signed: sig ? { signer_name: sig.signer_name, signed_at_manila: sig.signed_at_manila || sig.signed_at } : null
    };
  }
  return { signing, proofs: await proofsFor(env, link, contract), proof_limits: { max_bytes: PROOF_MAX_BYTES, types: ["image/jpeg", "image/png", "application/pdf"] } };
}

// Client submissions inherit the trusted environment and the document behind the client link.
// A public client cannot choose this flag in the request body.
async function clientRecordSample(env, link, contract) {
  if (previewOnly(env)) return 1;
  const quoteId = link.quote_id || (contract && contract.quote_id) || null;
  const quote = quoteId ? await env.DB.prepare("SELECT is_sample FROM quotes WHERE id = ?").bind(quoteId).first() : null;
  const event = contract && contract.event_id
    ? await env.DB.prepare("SELECT is_sample FROM events WHERE id = ?").bind(contract.event_id).first()
    : null;
  return [link, contract, quote, event].some((row) => row && Number(row.is_sample) === 1) ? 1 : 0;
}

async function clientProofUpload(env, request, link, body) {
  const b64 = typeof body.file_base64 === "string" ? body.file_base64.replace(/^data:[^,]*,/, "") : "";
  if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) return json({ error: "Please choose a JPG, PNG or PDF file." }, 400, request);
  if (b64.length > Math.ceil(PROOF_MAX_BYTES * 4 / 3) + 4) return json({ error: "That file is larger than 5 MB. Please send a smaller file." }, 413, request);
  let bytes;
  try { bytes = b64ToBytes(b64.replace(/\s/g, "")); } catch { return json({ error: "Please choose a JPG, PNG or PDF file." }, 400, request); }
  if (bytes.length > PROOF_MAX_BYTES) return json({ error: "That file is larger than 5 MB. Please send a smaller file." }, 413, request);
  const mime = detectProofType(bytes);
  if (!mime) return json({ error: "Only JPG, PNG or PDF files are accepted." }, 415, request);
  if (body.mime && body.mime !== mime) return json({ error: "The file type does not match its contents. Please send a JPG, PNG or PDF." }, 415, request);
  let pdfMetadata = null;
  try {
    if (mime === "image/jpeg") bytes = stripJpeg(bytes);
    if (mime === "image/png") bytes = stripPng(bytes);
    if (mime === "application/pdf") {
      const cleaned = cleanProofPdf(bytes);
      bytes = cleaned.bytes;
      pdfMetadata = cleaned.metadata;
    }
  } catch { return json({ error: "That file could not be read. Please send another JPG, PNG or PDF." }, 400, request); }
  const contract = await contractForLink(env, link);
  const note = typeof body.note === "string" ? body.note.trim().slice(0, PROOF_NOTE_MAX) : null;
  const filename = typeof body.filename === "string" ? body.filename.replace(/[^\w.\- ]/g, "").slice(0, 120) : null;
  const marker = readTestRun(env, body.test_run);
  if (marker.error) return json({ error: "Invalid test marker." }, 400, request);
  const isSample = await clientRecordSample(env, link, contract);
  const proofId = randomId();
  const attachmentId = randomId();
  const now = isoNow();
  const statements = [
    env.DB.prepare(
      `INSERT INTO attachments (id, entity, entity_id, event_id, storage_backend, filename, mime, bytes, uploaded_by, created_at, is_sample)
       VALUES (?, 'payment_proof', ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).bind(attachmentId, proofId, contract ? contract.event_id || null : null, previewOnly(env) ? "d1_preview" : "d1", filename, mime, bytes.length, now, isSample),
    env.DB.prepare("INSERT INTO attachment_blobs (attachment_id, data_base64, is_sample, created_at) VALUES (?, ?, ?, ?)").bind(attachmentId, bytesToB64(bytes), isSample, now),
    env.DB.prepare(
      `INSERT INTO payment_proofs (id, link_id, contract_id, quote_id, attachment_id, status, is_sample, created_at, created_by, test_run)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, ?)`
    ).bind(proofId, link.id, contract ? contract.id : null, link.quote_id || (contract && contract.quote_id) || null, attachmentId, isSample, now, marker.run),
    env.DB.prepare("INSERT INTO payment_proof_files (proof_id, mime, bytes, filename, note, is_sample, created_at, test_run) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(proofId, mime, bytes.length, filename, note, isSample, now, marker.run)
  ];
  if (pdfMetadata === "truncated-only") {
    statements.push(auditStmt(env, null, "payment_proof.pdf_truncated_only", "payment_proof", proofId, "PDF was truncated after its last %%EOF. Metadata was retained because this PDF could not be safely rewritten.", request, isSample));
  }
  await env.DB.batch(statements);
  return json({ proof: { id: proofId, status: "pending", mime, ...(pdfMetadata ? { pdf_metadata: pdfMetadata } : {}) }, message: "Salamat! We received your payment proof. Our team will check it and record your payment. Your balance will update after that." }, 201, request);
}

async function clientSign(env, request, link, body) {
  const contract = await contractForLink(env, link);
  if (!contract) return json({ error: "Your contract is not ready for signing yet. Please contact Mi Granja Events." }, 409, request);
  const existing = await signatureFor(env, contract.id);
  if (existing) return json({ error: "This contract has already been signed.", signed: { signer_name: existing.signer_name, signed_at_manila: existing.signed_at_manila } }, 409, request);
  const name = typeof body.signer_name === "string" ? body.signer_name.trim().replace(/\s+/g, " ") : "";
  if (name.length < 2 || name.length > 120) return json({ error: "Please type your full name." }, 400, request);
  if (body.consent !== true) return json({ error: "Please tick the box to agree to sign." }, 400, request);
  if (body.consent_text !== CONSENT_TEXT) return json({ error: "The agreement text has changed. Please reload the page and try again.", consent_text: CONSENT_TEXT }, 409, request);
  const { snapshot, hash, versionId } = await contractSnapshot(env, contract);
  if (typeof body.document_hash !== "string" || body.document_hash !== hash || typeof body.version_id !== "string" || body.version_id !== versionId) {
    return json({ error: "This contract was updated. Please review the new version before signing.", code: "contract_changed", document_hash: hash, version_id: versionId, version: snapshot.version }, 409, request);
  }
  const dataUrl = typeof body.signature_png === "string" ? body.signature_png : "";
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) return json({ error: "Please sign in the signature box." }, 400, request);
  let png;
  try { png = b64ToBytes(dataUrl.slice("data:image/png;base64,".length)); } catch { return json({ error: "Please sign in the signature box." }, 400, request); }
  const problem = await checkSignaturePng(png);
  if (problem) return json({ error: problem }, 400, request);
  const marker = readTestRun(env, body.test_run);
  if (marker.error) return json({ error: "Invalid test marker." }, 400, request);
  const isSample = await clientRecordSample(env, link, contract);
  const id = randomId();
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const manila = manilaStamp(nowDate);
  const ip = clientIp(request) || null;
  const ua = (request.headers.get("User-Agent") || "").slice(0, 300) || null;
  try {
    await env.DB.batch([
      env.DB.prepare("UPDATE contracts SET status = 'signed', signed_at = ?, updated_at = ? WHERE id = ?").bind(now, now, contract.id),
      env.DB.prepare(
        `INSERT INTO signatures (id, link_id, contract_id, signer_name, signed_at, image_key, document_hash, consent_text, ip, user_agent, is_sample, created_at, created_by, test_run)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      ).bind(id, link.id, contract.id, name, now, `signature_documents:${id}`, hash, CONSENT_TEXT, ip, ua, isSample, now, marker.run),
      env.DB.prepare(
        `INSERT INTO signature_documents (signature_id, contract_id, snapshot_json, document_hash, signature_png, signed_at_manila, is_sample, created_at, test_run, contract_version_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(id, contract.id, JSON.stringify(snapshot), hash, bytesToB64(png), manila, isSample, now, marker.run, versionId),
      env.DB.prepare(
        `INSERT INTO audit_log (id, at, user_id, role, action, entity, entity_id, detail, ip, is_sample)
         VALUES (?, ?, NULL, 'client', 'contract.sign', 'contract', ?, ?, ?, ?)`
      ).bind(randomId(), now, contract.id, JSON.stringify({ signature_id: id, signer_name: name, signed_at_manila: manila, document_hash: hash, version: snapshot.version, version_id: versionId }), ip, isSample)
    ]);
  } catch (err) {
    const again = await signatureFor(env, contract.id);
    if (!again && String(err && err.message || err).includes("contract:version_changed")) {
      return json({ error: "This contract was updated. Please review the new version before signing.", code: "contract_changed" }, 409, request);
    }
    if (again) return json({ error: "This contract has already been signed.", signed: { signer_name: again.signer_name, signed_at_manila: again.signed_at_manila } }, 409, request);
    throw err;
  }
  return json({ signed: { signer_name: name, signed_at_manila: manila, document_hash: hash, version_id: versionId, version: snapshot.version }, message: "Salamat! Your contract is signed. You can print or save your signed copy below." }, 201, request);
}

async function signedCopyData(env, contractId) {
  const sig = await env.DB.prepare(
    `SELECT s.id, s.signer_name, s.signed_at, s.consent_text, s.ip, s.user_agent, d.snapshot_json, d.document_hash, d.signature_png, d.signed_at_manila
     FROM signatures s JOIN signature_documents d ON d.signature_id = s.id WHERE s.contract_id = ?`
  ).bind(contractId).first();
  if (!sig) return null;
  return {
    signer_name: sig.signer_name,
    signed_at: sig.signed_at,
    signed_at_manila: sig.signed_at_manila,
    consent_text: sig.consent_text,
    document_hash: sig.document_hash,
    signature_png: `data:image/png;base64,${sig.signature_png}`,
    contract: JSON.parse(sig.snapshot_json)
  };
}

async function clientSignedCopy(env, request, link) {
  const contract = await contractForLink(env, link);
  const copy = contract ? await signedCopyData(env, contract.id) : null;
  if (!copy) return json({ message: "No signed copy is available yet." }, 404, request);
  return json({ signed_copy: copy }, 200, request);
}

async function readClientRequest(env, request, url) {
  if (!originAllowed(request)) return { response: json({ error: "This request is not allowed from that page." }, 403, request) };
  if (url.search) return { response: json({ message: UNAVAILABLE }, 404, request) };
  const body = await readJson(request);
  if (await bumpViewLimit(env, request, body)) {
    return { response: json({ message: "Too many tries for now. Please wait a few minutes and try again. Salamat po!" }, 429, request) };
  }
  const token = body && typeof body.token === "string" ? body.token : "";
  if (!TOKEN_RE.test(token)) return { response: json({ message: UNAVAILABLE }, 404, request) };
  // Revocation and expiry are checked on every request, including uploads and signing.
  const link = await loadActiveLink(env, await sha256Hex(token));
  if (!link) return { response: json({ message: UNAVAILABLE }, 404, request) };
  return { body: body || {}, link };
}

export async function handleClientSlice2(request, env, url) {
  if (!previewOnly(env)) return json({ error: "Not found." }, 404, request);
  if (request.method !== "POST") return json({ error: "Not found." }, 405, request);
  const r = await readClientRequest(env, request, url);
  if (r.response) return r.response;
  if (url.pathname === "/api/client/proof") return clientProofUpload(env, request, r.link, r.body);
  if (url.pathname === "/api/client/sign") return clientSign(env, request, r.link, r.body);
  if (url.pathname === "/api/client/signed-copy") return clientSignedCopy(env, request, r.link);
  return json({ error: "Not found." }, 404, request);
}

function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function followUps(request, env, user) {
  if (!canManageLinks(user)) return json({ error: "Only Owner and Admin can see follow-ups." }, 403, request);
  const today = todayISO();
  const soon = addDays(today, 7);
  const leads = await env.DB.prepare(
    `SELECT l.id, l.name, l.status, l.event_date, l.venue, l.is_sample, f.follow_up_on
     FROM leads l JOIN lead_followups f ON f.lead_id = l.id
     WHERE l.status NOT IN ('won', 'lost')
       AND f.follow_up_on IS NOT NULL AND f.follow_up_on != '' AND f.follow_up_on <= ?
     ORDER BY f.follow_up_on ASC LIMIT 200`
  ).bind(soon).all();
  const undated = await env.DB.prepare(
    `SELECT l.id, l.name, l.status, l.event_date, l.venue, l.is_sample, NULL AS follow_up_on
     FROM leads l LEFT JOIN lead_followups f ON f.lead_id = l.id
     WHERE l.status NOT IN ('won', 'lost')
       AND (f.follow_up_on IS NULL OR f.follow_up_on = '')
     ORDER BY l.created_at DESC LIMIT 200`
  ).all();
  const quotes = await env.DB.prepare(
    `SELECT id, number, client_name, status, valid_until, is_sample FROM quotes
     WHERE valid_until IS NOT NULL AND valid_until <= ? AND status NOT IN ('accepted', 'rejected', 'expired')
     ORDER BY valid_until ASC LIMIT 200`
  ).bind(soon).all();
  return json({
    today,
    timezone: "Asia/Manila",
    leads: (leads.results || []).map((l) => ({ ...l, due: Boolean(l.follow_up_on && l.follow_up_on <= today) })),
    no_follow_up_date: (undated.results || []).map((l) => ({ ...l, follow_up_on: null, due: false })),
    quotes: (quotes.results || []).map((q) => ({ ...q, state: q.valid_until < today ? "expired" : q.valid_until === today ? "expires_today" : "expiring_soon" }))
  }, 200, request);
}

async function setFollowUp(request, env, user, leadId) {
  if (!canManageLinks(user)) return json({ error: "Only Owner and Admin can set follow-ups." }, 403, request);
  if (!originAllowed(request) || !request.headers.get("Origin")) return json({ error: "This request is not allowed from that page." }, 403, request);
  const body = await readJson(request);
  const day = body && typeof body.follow_up_on === "string" ? body.follow_up_on : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json({ error: "Please choose a follow-up date." }, 400, request);
  const marker = readTestRun(env, body.test_run);
  if (marker.error) return json({ error: "Invalid test marker." }, 400, request);
  const lead = await env.DB.prepare("SELECT id, is_sample FROM leads WHERE id = ?").bind(leadId).first();
  const isSample = previewOnly(env) || lead?.is_sample || user.is_sample ? 1 : 0;
  if (!lead) return json({ error: "That lead was not found." }, 404, request);
  await env.DB.prepare(
    `INSERT INTO lead_followups (lead_id, follow_up_on, is_sample, created_at, created_by, test_run) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(lead_id) DO UPDATE SET follow_up_on = excluded.follow_up_on`
  ).bind(leadId, day, isSample, isoNow(), user.id, marker.run).run();
  return json({ lead_id: leadId, follow_up_on: day }, 200, request);
}

async function newContractVersion(request, env, user, contractId) {
  if (!isOwnerRole(user) && user.role !== "admin") return json({ error: "Only Owner and Admin can create a new contract version." }, 403, request);
  if (!originAllowed(request) || !request.headers.get("Origin")) return json({ error: "This request is not allowed from that page." }, 403, request);
  const contract = await env.DB.prepare("SELECT id, status, is_sample FROM contracts WHERE id = ?").bind(contractId).first();
  if (!contract) return json({ error: "Contract not found." }, 404, request);
  if (await signatureFor(env, contractId)) return json({ error: "This contract is already signed. A signed copy cannot be changed." }, 409, request);
  const now = isoNow();
  try {
    await contractSnapshot(env, await env.DB.prepare("SELECT * FROM contracts WHERE id = ?").bind(contractId).first());
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO contract_versions (id, contract_id, version, content_json, is_sample, created_at, created_by)
         SELECT ?, k.contract_id, (SELECT MAX(version) + 1 FROM contract_versions WHERE contract_id = k.contract_id),
                k.content_json, COALESCE(k.is_sample, 0), ?, ?
         FROM contract_current_content k
         WHERE k.contract_id = ? AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = k.contract_id)`
      ).bind(randomId(), now, user.id, contractId),
      auditStmt(env, user, "contract.new_version", "contract", contractId, null, request, previewOnly(env) || contract.is_sample || user.is_sample ? 1 : 0)
    ]);
  } catch (err) {
    throw err;
  }
  const full = await env.DB.prepare("SELECT * FROM contracts WHERE id = ?").bind(contractId).first();
  const result = await contractSnapshot(env, full);
  return json({ contract_id: contractId, version: result.snapshot.version, version_id: result.versionId, document_hash: result.hash }, 200, request);
}

function isOwnerRole(user) { return user && user.role === "owner"; }

async function listProofs(request, env, user) {
  if (!isOwnerRole(user)) return json({ error: "Only the Owner can review payment proofs." }, 403, request);
  const rows = await env.DB.prepare(
    `SELECT p.id, p.status, p.created_at, p.contract_id, p.quote_id, p.reviewed_at, f.mime, f.bytes, f.filename, f.note,
            COALESCE(c.number, q.number) AS document_number, COALESCE(c.client_name, q.client_name) AS client_name
     FROM payment_proofs p
     LEFT JOIN payment_proof_files f ON f.proof_id = p.id
     LEFT JOIN contracts c ON c.id = p.contract_id
     LEFT JOIN quotes q ON q.id = p.quote_id
     ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END, p.created_at DESC LIMIT 200`
  ).all();
  return json({ proofs: rows.results || [] }, 200, request);
}

async function proofDetail(request, env, user, id) {
  if (!isOwnerRole(user)) return json({ error: "Only the Owner can review payment proofs." }, 403, request);
  const p = await env.DB.prepare(
    `SELECT p.*, f.mime, f.bytes, f.filename, f.note FROM payment_proofs p LEFT JOIN payment_proof_files f ON f.proof_id = p.id WHERE p.id = ?`
  ).bind(id).first();
  if (!p) return json({ error: "That payment proof was not found." }, 404, request);
  const blob = p.attachment_id ? await env.DB.prepare("SELECT data_base64 FROM attachment_blobs WHERE attachment_id = ?").bind(p.attachment_id).first() : null;
  let contract = null;
  if (p.contract_id) contract = await env.DB.prepare("SELECT * FROM contracts WHERE id = ?").bind(p.contract_id).first();
  else if (p.quote_id) contract = await env.DB.prepare("SELECT * FROM contracts WHERE quote_id = ? ORDER BY created_at DESC LIMIT 1").bind(p.quote_id).first();
  const schedule = await scheduleFor(env, contract, p.quote_id ? { id: p.quote_id } : null);
  const response = json({
    proof: {
      id: p.id, attachment_id: p.attachment_id, status: p.status, created_at: p.created_at, mime: p.mime, bytes: p.bytes, filename: p.filename, note: p.note,
      contract_id: contract ? contract.id : null, contract_number: contract ? contract.number : null, client_name: contract ? contract.client_name : null,
      file_data_url: blob ? `data:${p.mime};base64,${blob.data_base64}` : null
    },
    schedule,
    next_step: "Check the proof against the schedule, then record the payment manually in Sales → Payments. Marking the proof as reviewed does not record a payment."
  }, 200, request);
  const ext = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" }[p.mime] || "bin";
  const safe = String(p.filename || `payment-proof.${ext}`).replace(/[^\w.\- ]/g, "_");
  response.headers.set("Content-Disposition", `attachment; filename="${safe}"`);
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}

async function reviewProof(request, env, user, id) {
  if (!isOwnerRole(user)) return json({ error: "Only the Owner can review payment proofs." }, 403, request);
  if (!originAllowed(request) || !request.headers.get("Origin")) return json({ error: "This request is not allowed from that page." }, 403, request);
  const p = await env.DB.prepare("SELECT id, status, is_sample FROM payment_proofs WHERE id = ?").bind(id).first();
  if (!p) return json({ error: "That payment proof was not found." }, 404, request);
  const now = isoNow();
  await env.DB.batch([
    env.DB.prepare("UPDATE payment_proofs SET status = 'reviewed', reviewed_by = ?, reviewed_at = ? WHERE id = ?").bind(user.id, now, id),
    auditStmt(env, user, "payment_proof.reviewed", "payment_proof", id, JSON.stringify({ note: "reviewed only; payment recorded separately" }), request, p.is_sample ? 1 : 0)
  ]);
  return json({ proof: { id, status: "reviewed", reviewed_at: now }, next_step: "Record the payment manually in Sales → Payments." }, 200, request);
}

async function ownerSignedCopy(request, env, user, contractId) {
  if (!isOwnerRole(user)) return json({ error: "Only the Owner can open signed copies." }, 403, request);
  const copy = await signedCopyData(env, contractId);
  if (!copy) return json({ error: "No signed copy for this contract." }, 404, request);
  const sig = await env.DB.prepare("SELECT ip, user_agent FROM signatures WHERE contract_id = ?").bind(contractId).first();
  return json({ signed_copy: { ...copy, ip: sig && sig.ip, user_agent: sig && sig.user_agent } }, 200, request);
}

async function signedContracts(request, env, user) {
  if (!isOwnerRole(user)) return json({ error: "Only the Owner can open signed copies." }, 403, request);
  const rows = await env.DB.prepare(
    `SELECT s.contract_id, s.signer_name, d.signed_at_manila, c.number, c.client_name FROM signatures s
     JOIN signature_documents d ON d.signature_id = s.id LEFT JOIN contracts c ON c.id = s.contract_id ORDER BY s.signed_at DESC LIMIT 200`
  ).all();
  return json({ signed: rows.results || [] }, 200, request);
}

async function handleSlice2Staff(request, env, user, url) {
  const path = url.pathname;
  const method = request.method;
  if (path === "/api/follow-ups" && method === "GET") return followUps(request, env, user);
  const fu = path.match(/^\/api\/leads\/([^/]+)\/follow-up$/);
  if (fu && method === "POST") return setFollowUp(request, env, user, fu[1]);
  const nv = path.match(/^\/api\/contracts\/([^/]+)\/new-version$/);
  if (nv && method === "POST") return newContractVersion(request, env, user, nv[1]);
  const sc = path.match(/^\/api\/contracts\/([^/]+)\/signed-copy$/);
  if (sc && method === "GET") return ownerSignedCopy(request, env, user, sc[1]);
  if (path === "/api/signed-contracts" && method === "GET") return signedContracts(request, env, user);
  if (path === "/api/payment-proofs" && method === "GET") return listProofs(request, env, user);
  const pd = path.match(/^\/api\/payment-proofs\/([^/]+)$/);
  if (pd && method === "GET") return proofDetail(request, env, user, pd[1]);
  const pr = path.match(/^\/api\/payment-proofs\/([^/]+)\/reviewed$/);
  if (pr && method === "POST") return reviewProof(request, env, user, pr[1]);
  return null;
}
