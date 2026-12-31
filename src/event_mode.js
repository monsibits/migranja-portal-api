import {
  allow,
  audit,
  auditStmt,
  deny,
  isoNow,
  json,
  originAllowed,
  randomId,
  readJson,
  todayISO,
  vOneOf,
  vStr
} from "./index.js";
import { staffOnly, staffAssignedEventIds, canAccessEvent, NOT_ASSIGNED, isPaymentProof } from "./event-access.js";

const INCIDENT_TYPES = ["guest", "damage", "safety", "supplier", "other"];
const INCIDENT_SEVERITIES = ["low", "medium", "high"];
const INCIDENT_STATUSES = ["open", "resolved"];
const RUN_SHEET_STATUSES = ["pending", "done", "delayed"];
const ARRIVAL_KINDS = ["supplier", "coordinator", "guest"];
const CHECKLIST_PHASES = ["pre", "during", "post", "turnover", "walkaround", "opening", "closing"];
const ALLOWED_PHOTO_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ATTACH_ENTITIES = ["checklist_item", "checklist", "incident", "event", "run_sheet_step", "arrival"];

function emSample(user) {
  return user && user.is_sample ? 1 : 0;
}

function isSupervisor(user) {
  return Boolean(user && (user.role === "owner" || user.role === "admin"));
}

function photoStorageBackend(env) {
  return env && env.GDRIVE_SERVICE_ACCOUNT_JSON && env.GDRIVE_FOLDER_ID ? "gdrive" : "d1_preview";
}

function addDaysISO(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00+08:00`);
  d.setUTCDate(d.getUTCDate() + days);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(d);
}

function stripEventForEventMode(row) {
  if (!row) return null;
  return {
    id: row.id,
    date: row.date,
    client: row.client || "",
    title: row.title || "",
    type: row.type || "",
    package: row.package || "",
    pax: row.pax ?? null,
    venue: row.venue || "",
    status: row.status || "",
    coordinator_id: row.coordinator_id || null,
    coordinator_name: row.coordinator_name || "",
    client_contact: row.client_contact || "",
    is_sample: row.is_sample ? 1 : 0
  };
}

function decodeBase64ToBytes(b64) {
  const clean = String(b64 || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return { clean, bytes };
}

function isSafeImageBytes(mime, bytes) {
  if (!bytes || bytes.length < 12) return false;
  // Reject any text/HTML/SVG payloads masquerading as image
  const headText = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, 256)).trim().toLowerCase();
  if (headText.startsWith("<svg") || headText.startsWith("<?xml") || headText.startsWith("<!doctype") || headText.startsWith("<html") || headText.includes("<script")) {
    return false;
  }
  if (mime === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === "image/png") return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (mime === "image/webp") {
    return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  }
  return false;
}

async function getDriveAccessToken(env) {
  const sa = JSON.parse(env.GDRIVE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const enc = (obj) => btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const header = enc({ alg: "RS256", typ: "JWT" });
  const claim = enc({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/drive.file",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  });
  const pem = String(sa.private_key || "").replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, "");
  const der = decodeBase64ToBytes(pem).bytes;
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claim}`));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claim}.${sigB64}`
    })
  });
  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) throw new Error("Could not get Google Drive access token.");
  return tokenData.access_token;
}

async function savePhotoBlob(env, attachment, bytes, cleanBase64) {
  const backend = photoStorageBackend(env);
  if (backend === "gdrive") {
    const token = await getDriveAccessToken(env);
    const boundary = `mg_${randomId().replace(/-/g, "")}`;
    const meta = JSON.stringify({
      name: attachment.filename || `${attachment.id}.jpg`,
      parents: [env.GDRIVE_FOLDER_ID],
      mimeType: attachment.mime
    });
    const part1 = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${attachment.mime}\r\nContent-Transfer-Encoding: base64\r\n\r\n`;
    const part2 = `\r\n--${boundary}--`;
    const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`
      },
      body: part1 + cleanBase64 + part2
    });
    const data = await res.json();
    if (!res.ok || !data.id) throw new Error("Google Drive upload failed.");
    return { storage_backend: "gdrive", drive_file_id: data.id, r2_key: `gdrive:${data.id}` };
  }
  await env.DB.prepare(
    "INSERT OR REPLACE INTO attachment_blobs (attachment_id, data_base64, is_sample, created_at) VALUES (?, ?, ?, ?)"
  ).bind(attachment.id, cleanBase64, attachment.is_sample ? 1 : 0, isoNow()).run();
  return { storage_backend: "d1_preview", drive_file_id: null, r2_key: `d1_preview:${attachment.id}` };
}

async function readPhotoBlob(env, attachment) {
  if (attachment.storage_backend === "gdrive" && attachment.drive_file_id && env.GDRIVE_SERVICE_ACCOUNT_JSON) {
    const token = await getDriveAccessToken(env);
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(attachment.drive_file_id)}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  }
  const row = await env.DB.prepare("SELECT data_base64 FROM attachment_blobs WHERE attachment_id = ?").bind(attachment.id).first();
  if (!row || !row.data_base64) return null;
  return decodeBase64ToBytes(row.data_base64).bytes;
}

function parseTimelineLines(timelineText) {
  const lines = String(timelineText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.map((line, idx) => {
    const parts = line.split("|").map((p) => p.trim());
    if (parts.length >= 2) {
      return { time: parts[0], title: parts[1], owner: parts[2] || "", sort_order: idx + 1 };
    }
    const match = /^(\d{1,2}:\d{2}(?:\s*[AP]M)?)\s*[-–:]?\s*(.+)$/i.exec(line);
    if (match) {
      return { time: match[1].trim(), title: match[2].trim(), owner: "", sort_order: idx + 1 };
    }
    return { time: "", title: line, owner: "", sort_order: idx + 1 };
  });
}


// Time of the last change already stored. Rows created on the server have no client
// change time yet; their creation time is not a competing edit, so only a later
// server-side edit (updated_at after created_at) counts against an offline change.
function storedChangeTime(row) {
  if (row.client_changed_at) return row.client_changed_at;
  if (!row.updated_at) return null;
  if (row.created_at && Date.parse(row.updated_at) <= Date.parse(row.created_at)) return null;
  return row.updated_at;
}

const MAX_SYNC_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// Client change time, never later than the server receipt time.
// Stale timestamps keep their original value so the change can be skipped and audited.
function clientChangedAt(payload, op) {
  const now = Date.now();
  const raw = (payload && (payload.changed_at || payload.client_changed_at)) || (op && op.created_at) || (payload && (payload.done_at || payload.arrived_at)) || null;
  let t = raw ? Date.parse(raw) : NaN;
  if (!Number.isFinite(t)) t = now;
  if (t > now) t = now;
  return new Date(t).toISOString();
}

function isOlderThanStored(incoming, stored) {
  const a = Date.parse(incoming);
  // Changes older than 30 days never overwrite anything, even an untouched row.
  if (Number.isFinite(a) && a < Date.now() - MAX_SYNC_AGE_MS) return true;
  if (!stored) return false;
  let b = Date.parse(stored);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  // Older server versions could store a time slightly ahead of the server clock.
  if (b > Date.now()) b = Date.now();
  return a < b;
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function concatPhotoParts(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function invalidPhoto() {
  throw new Error("Invalid or incomplete image.");
}

function stripJpegMetadata(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) invalidPhoto();
  const parts = [bytes.subarray(0, 2)];
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) invalidPhoto();
    const start = i;
    while (i + 1 < bytes.length && bytes[i + 1] === 0xff) i += 1;
    if (i + 1 >= bytes.length) invalidPhoto();
    const marker = bytes[i + 1];
    if (marker === 0xd9) {
      parts.push(bytes.subarray(i, i + 2));
      // Drop anything after the end of the image, such as an embedded secondary photo.
      return concatPhotoParts(parts);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(bytes.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (marker === 0x00 || marker === 0xd8 || i + 3 >= bytes.length) invalidPhoto();
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > bytes.length) invalidPhoto();
    // APP1-APP15 (EXIF, GPS, XMP, IPTC, ICC) and comments. Keep only a standard JFIF APP0.
    let metadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (marker === 0xe0) {
      const head = String.fromCharCode(...bytes.subarray(i + 4, Math.min(end, i + 9)));
      if (head !== "JFIF\0") metadata = true;
    }
    if (!metadata) parts.push(bytes.subarray(start, end));
    i = end;
    if (marker === 0xda) {
      // Copy entropy-coded scan data, then continue parsing following scans and segments.
      const scanStart = i;
      while (i < bytes.length) {
        if (bytes[i] === 0xff) {
          if (i + 1 >= bytes.length) invalidPhoto();
          const next = bytes[i + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            i += 2;
            continue;
          }
          break;
        }
        i += 1;
      }
      parts.push(bytes.subarray(scanStart, i));
    }
  }
  return invalidPhoto();
}

function stripPngMetadata(bytes) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 8 || sig.some((b, i) => bytes[i] !== b)) invalidPhoto();
  const drop = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);
  const parts = [bytes.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= bytes.length) {
    const len = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
    const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
    const end = i + 12 + len;
    if (end > bytes.length) invalidPhoto();
    if (!drop.has(type)) parts.push(bytes.subarray(i, end));
    i = end;
    if (type === "IEND") return concatPhotoParts(parts);
  }
  return invalidPhoto();
}

function stripWebpMetadata(bytes) {
  if (bytes.length < 12) invalidPhoto();
  const fourcc = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (fourcc(0) !== "RIFF" || fourcc(8) !== "WEBP") invalidPhoto();
  const read32 = (o) => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
  const limit = read32(4) + 8;
  if (limit < 12 || limit > bytes.length) invalidPhoto();
  const parts = [bytes.slice(0, 12)];
  let i = 12;
  while (i < limit) {
    if (i + 8 > limit) invalidPhoto();
    const type = fourcc(i);
    const len = read32(i + 4);
    const dataEnd = i + 8 + len;
    if (dataEnd > limit) invalidPhoto();
    const end = Math.min(limit, dataEnd + (len & 1));
    if (type === "EXIF" || type === "XMP ") {
      // Omit metadata chunks.
    } else if (type === "VP8X") {
      if (len < 1) invalidPhoto();
      const chunk = bytes.slice(i, end);
      chunk[8] = chunk[8] & ~0x08 & ~0x04; // clear EXIF and XMP flags
      parts.push(chunk);
    } else {
      parts.push(bytes.subarray(i, end));
    }
    i = end;
  }
  const out = concatPhotoParts(parts);
  const riff = out.length - 8;
  out[4] = riff & 0xff; out[5] = (riff >> 8) & 0xff; out[6] = (riff >> 16) & 0xff; out[7] = (riff >>> 24) & 0xff;
  return out;
}

function stripPhotoMetadata(mime, bytes) {
  if (mime === "image/jpeg") return stripJpegMetadata(bytes);
  if (mime === "image/png") return stripPngMetadata(bytes);
  if (mime === "image/webp") return stripWebpMetadata(bytes);
  throw new Error("Unsupported image type.");
}

async function upsertDevice(env, user, payload, request) {
  const id = String(payload.device_id || payload.id || "").trim();
  if (!id || id.length > 80) return { error: "Please send a valid device id." };
  const name = String(payload.device_name || payload.name || "iPad").trim().slice(0, 120) || "iPad";
  const appVersion = String(payload.app_version || "v2.0-preview").trim().slice(0, 40);
  const pendingCount = Math.max(0, Math.min(10000, Math.floor(Number(payload.pending_count) || 0)));
  const now = isoNow();
  const sample = emSample(user);
  const existing = await env.DB.prepare("SELECT id, user_id FROM devices WHERE id = ?").bind(id).first();
  if (existing) {
    // F15: a device stays bound to the user who registered it. The Owner can reset it.
    if (existing.user_id && existing.user_id !== user.id && user.role !== "owner") {
      return { error: "This iPad is registered to another staff account. Ask the Owner to reset it.", status: 403 };
    }
    const ownerUser = existing.user_id && user.role === "owner" && existing.user_id !== user.id ? existing.user_id : user.id;
    await env.DB.prepare(
      "UPDATE devices SET name = ?, user_id = ?, last_sync_at = ?, app_version = ?, pending_count = ? WHERE id = ?"
    ).bind(name, ownerUser, now, appVersion, pendingCount, id).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO devices (id, name, user_id, last_sync_at, app_version, pending_count, created_at, created_by, is_sample) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, name, user.id, now, appVersion, pendingCount, now, user.id, sample).run();
    await audit(env, user, "register", "devices", id, name, request, sample);
  }
  const device = await env.DB.prepare(
    "SELECT d.*, u.name AS user_name, u.role AS user_role FROM devices d LEFT JOIN users u ON u.id = d.user_id WHERE d.id = ?"
  ).bind(id).first();
  return { device };
}

async function listDevices(env, request, user) {
  if (user.role !== "owner") return json({ error: "Owner access required." }, 403, request);
  const sql = user.role === "owner"
    ? "SELECT d.*, u.name AS user_name, u.role AS user_role FROM devices d LEFT JOIN users u ON u.id = d.user_id ORDER BY d.last_sync_at DESC"
    : "SELECT d.*, u.name AS user_name, u.role AS user_role FROM devices d LEFT JOIN users u ON u.id = d.user_id WHERE d.user_id = ? ORDER BY d.last_sync_at DESC";
  const rows = user.role === "owner"
    ? (await env.DB.prepare(sql).all()).results || []
    : (await env.DB.prepare(sql).bind(user.id).all()).results || [];
  return json({ devices: rows, storage_backend: photoStorageBackend(env) }, 200, request);
}

async function listEventModeTemplates(env) {
  const templates = (await env.DB.prepare(
    "SELECT id, name, kind, event_type, area_id, is_sample, created_at FROM hk_templates ORDER BY kind ASC, name ASC"
  ).all()).results || [];
  const items = (await env.DB.prepare(
    "SELECT id, template_id, label, sort_order, requires_photo, is_sample FROM hk_template_items ORDER BY sort_order ASC"
  ).all()).results || [];
  const byTpl = {};
  for (const it of items) {
    if (!byTpl[it.template_id]) byTpl[it.template_id] = [];
    byTpl[it.template_id].push(it);
  }
  return templates.map((t) => ({ ...t, items: byTpl[t.id] || [] }));
}

async function loadEventModeBundle(env, eventId) {
  const rawEvent = await env.DB.prepare(
    `SELECT e.*, u.name AS coordinator_name, c.contact AS client_contact
     FROM events e
     LEFT JOIN users u ON u.id = e.coordinator_id
     LEFT JOIN clients c ON c.id = e.client_id
     WHERE e.id = ?`
  ).bind(eventId).first();
  if (!rawEvent) return null;
  const event = stripEventForEventMode(rawEvent);
  const details = await env.DB.prepare(
    "SELECT event_id, headcount, menu, setup, timeline, notes, coordinator_id, updated_at, is_sample FROM event_details WHERE event_id = ?"
  ).bind(eventId).first();
  const runSheet = (await env.DB.prepare(
    `SELECT r.*, u.name AS done_by_name
     FROM run_sheet_steps r
     LEFT JOIN users u ON u.id = r.done_by
     WHERE r.event_id = ?
     ORDER BY r.sort_order ASC, r.time ASC`
  ).bind(eventId).all()).results || [];
  const checklists = (await env.DB.prepare(
    `SELECT c.*, u.name AS signed_off_by_name, a.name AS area_name
     FROM checklists c
     LEFT JOIN users u ON u.id = c.signed_off_by
     LEFT JOIN areas a ON a.id = c.area_id
     WHERE c.event_id = ?
     ORDER BY c.created_at DESC`
  ).bind(eventId).all()).results || [];
  const clIds = checklists.map((c) => c.id);
  let clItems = [];
  if (clIds.length) {
    const ph = clIds.map(() => "?").join(",");
    clItems = (await env.DB.prepare(
      `SELECT ci.*, u.name AS done_by_name
       FROM checklist_items ci
       LEFT JOIN users u ON u.id = ci.done_by
       WHERE ci.checklist_id IN (${ph})
       ORDER BY ci.sort_order ASC`
    ).bind(...clIds).all()).results || [];
  }
  const attachments = (await env.DB.prepare(
    `SELECT a.id, a.entity, a.entity_id, a.event_id, a.storage_backend, a.filename, a.mime, a.bytes, a.taken_at, a.uploaded_by, a.device_id, a.client_uuid, a.created_at, a.is_sample, u.name AS uploaded_by_name
     FROM attachments a
     LEFT JOIN users u ON u.id = a.uploaded_by
     WHERE a.event_id = ? AND IFNULL(a.entity, '') != 'payment_proof'
     ORDER BY a.created_at DESC`
  ).bind(eventId).all()).results || [];
  const attByEntity = {};
  for (const att of attachments) {
    const key = `${att.entity}:${att.entity_id}`;
    if (!attByEntity[key]) attByEntity[key] = [];
    attByEntity[key].push(att);
  }
  const itemsByCl = {};
  for (const it of clItems) {
    if (!itemsByCl[it.checklist_id]) itemsByCl[it.checklist_id] = [];
    itemsByCl[it.checklist_id].push({ ...it, attachments: attByEntity[`checklist_item:${it.id}`] || [] });
  }
  const shapedChecklists = checklists.map((c) => ({
    ...c,
    items: itemsByCl[c.id] || [],
    attachments: attByEntity[`checklist:${c.id}`] || []
  }));
  const incidents = ((await env.DB.prepare(
    `SELECT i.*, u1.name AS reported_by_name, u2.name AS resolved_by_name
     FROM incidents i
     LEFT JOIN users u1 ON u1.id = i.reported_by
     LEFT JOIN users u2 ON u2.id = i.resolved_by
     WHERE i.event_id = ?
     ORDER BY i.created_at DESC`
  ).bind(eventId).all()).results || []).map((inc) => ({
    ...inc,
    attachments: attByEntity[`incident:${inc.id}`] || []
  }));
  const arrivals = (await env.DB.prepare(
    `SELECT a.*, u.name AS arrived_by_name
     FROM event_arrivals a
     LEFT JOIN users u ON u.id = a.arrived_by
     WHERE a.event_id = ?
     ORDER BY a.expected_at ASC, a.created_at ASC`
  ).bind(eventId).all()).results || [];
  return {
    event,
    details: details || null,
    run_sheet: runSheet,
    checklists: shapedChecklists,
    incidents,
    arrivals,
    attachments
  };
}

async function eventModeHome(env, request, user) {
  const url = new URL(request.url);
  const today = url.searchParams.get("date") || todayISO();
  const tomorrow = addDaysISO(today, 1);
  const showAll = url.searchParams.get("all") === "1";
  // Filter Staff assignments before applying the limit, so other events cannot hide assigned ones.
  const staffFilter = staffOnly(user) ? " AND EXISTS (SELECT 1 FROM shifts st WHERE st.staff_id = ? AND st.event_id = e.id)" : "";
  const staffParams = staffOnly(user) ? [user.id] : [];
  const sql = showAll
    ? `SELECT e.*, u.name AS coordinator_name, c.contact AS client_contact
       FROM events e LEFT JOIN users u ON u.id = e.coordinator_id LEFT JOIN clients c ON c.id = e.client_id
       WHERE e.status != 'Cancelled' AND e.date >= ?${staffFilter} ORDER BY e.date ASC LIMIT 30`
    : `SELECT e.*, u.name AS coordinator_name, c.contact AS client_contact
       FROM events e LEFT JOIN users u ON u.id = e.coordinator_id LEFT JOIN clients c ON c.id = e.client_id
       WHERE e.status != 'Cancelled' AND e.date >= ? AND e.date <= ?${staffFilter} ORDER BY e.date ASC`;
  const rawEvents = showAll
    ? (await env.DB.prepare(sql).bind(today, ...staffParams).all()).results || []
    : (await env.DB.prepare(sql).bind(today, tomorrow, ...staffParams).all()).results || [];
  const assigned = await staffAssignedEventIds(env, user);
  const events = [];
  for (const raw of rawEvents) {
    if (assigned && !assigned.has(raw.id)) continue;
    const clean = stripEventForEventMode(raw);
    const counts = await env.DB.prepare(
      `SELECT
        (SELECT COUNT(*) FROM run_sheet_steps WHERE event_id = ?) AS run_steps,
        (SELECT COUNT(*) FROM run_sheet_steps WHERE event_id = ? AND status = 'done') AS run_done,
        (SELECT COUNT(*) FROM checklists WHERE event_id = ? AND phase = 'walkaround') AS walkarounds,
        (SELECT COUNT(*) FROM checklists WHERE event_id = ? AND phase = 'turnover' AND signed_off_at IS NOT NULL) AS turnover_signed,
        (SELECT COUNT(*) FROM incidents WHERE event_id = ? AND status = 'open') AS open_incidents,
        (SELECT COUNT(*) FROM event_arrivals WHERE event_id = ?) AS arrivals_total,
        (SELECT COUNT(*) FROM event_arrivals WHERE event_id = ? AND arrived_at IS NOT NULL) AS arrivals_done,
        (SELECT COUNT(*) FROM attachments WHERE event_id = ? AND IFNULL(entity, '') != 'payment_proof') AS photos`
    ).bind(raw.id, raw.id, raw.id, raw.id, raw.id, raw.id, raw.id, raw.id).first();
    events.push({ ...clean, counts: counts || {} });
  }
  return json({ today, tomorrow, events, storage_backend: photoStorageBackend(env), ...(assigned ? { assigned_only: true, assigned_event_ids: [...assigned] } : {}) }, 200, request);
}

async function eventModeOfflineBundle(env, request, user) {
  const today = todayISO();
  const tomorrow = addDaysISO(today, 1);
  const rawEvents = (await env.DB.prepare(
    "SELECT id FROM events WHERE status != 'Cancelled' AND date >= ? AND date <= ? ORDER BY date ASC"
  ).bind(today, tomorrow).all()).results || [];
  const assigned = await staffAssignedEventIds(env, user);
  const bundles = [];
  for (const row of rawEvents) {
    if (assigned && !assigned.has(row.id)) continue;
    const b = await loadEventModeBundle(env, row.id);
    if (b) bundles.push(b);
  }
  const templates = await listEventModeTemplates(env);
  return json({
    downloaded_at: isoNow(),
    today,
    tomorrow,
    events: bundles,
    templates,
    storage_backend: photoStorageBackend(env),
    ...(assigned ? { assigned_only: true, assigned_event_ids: [...assigned] } : {}),
    // Staff assignments for the signed-in person, so "My schedule" opens offline.
    ...(env.PREVIEW_MODE === "1" && user ? { staff_schedule: { ...(await p4sScheduleFor(env, user.id)), downloaded_at: isoNow() } } : {})
  }, 200, request);
}

function findEventModeEvent(env, eventId) {
  return env.DB.prepare("SELECT id, is_sample FROM events WHERE id = ?").bind(eventId).first();
}

function parseRunSheetTime(value) {
  if (value === undefined || value === null || value === "") return { value: "" };
  if (typeof value !== "string") return { error: "Enter a valid time as HH:MM (00:00 to 23:59)." };
  const time = value.trim();
  if (time === "") return { value: "" };
  if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) {
    return { error: "Enter a valid time as HH:MM (00:00 to 23:59)." };
  }
  return { value: time };
}

async function generateRunSheetFromTimeline(eventId, request, env, user) {
  if (!(await canAccessEvent(env, user, eventId))) return json({ error: NOT_ASSIGNED }, 403, request);
  const event = await env.DB.prepare("SELECT id, is_sample FROM events WHERE id = ?").bind(eventId).first();
  if (!event) return json({ error: "Event not found." }, 404, request);
  const body = (await readJson(request)) || {};
  const existing = (await env.DB.prepare("SELECT id FROM run_sheet_steps WHERE event_id = ?").bind(eventId).all()).results || [];
  if (existing.length && !body.force) {
    const steps = (await env.DB.prepare("SELECT * FROM run_sheet_steps WHERE event_id = ? ORDER BY sort_order ASC").bind(eventId).all()).results || [];
    return json({ steps, created: 0 }, 200, request);
  }
  const details = await env.DB.prepare("SELECT timeline FROM event_details WHERE event_id = ?").bind(eventId).first();
  const parsed = parseTimelineLines(details && details.timeline);
  if (!parsed.length) return json({ error: "No timeline lines found on this event sheet." }, 400, request);
  for (const step of parsed) {
    const time = parseRunSheetTime(step.time);
    if (time.error) return json({ error: `Timeline step "${step.title}" needs a valid time as HH:MM (00:00 to 23:59).` }, 400, request);
    step.time = time.value;
  }
  const now = isoNow();
  const sample = emSample(user) || (event.is_sample ? 1 : 0);
  const stmts = parsed.map((step) => {
    const id = randomId();
    return env.DB.prepare(
      `INSERT INTO run_sheet_steps (id, event_id, time, title, owner, status, sort_order, updated_at, created_at, created_by, is_sample)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
    ).bind(id, eventId, step.time, step.title, step.owner, step.sort_order, now, now, user.id, sample);
  });
  stmts.push(auditStmt(env, user, "generate_run_sheet", "run_sheet_steps", eventId, `${parsed.length} steps from timeline`, request, sample));
  await env.DB.batch(stmts);
  const steps = (await env.DB.prepare("SELECT * FROM run_sheet_steps WHERE event_id = ? ORDER BY sort_order ASC").bind(eventId).all()).results || [];
  return json({ steps, created: parsed.length }, 201, request);
}

async function applyRunSheetOp(env, user, request, payload, deviceId) {
  const now = isoNow();
  const sample = emSample(user);
  if (payload.id) {
    const existing = await env.DB.prepare("SELECT * FROM run_sheet_steps WHERE id = ?").bind(payload.id).first();
    if (!existing) return { error: "Run sheet step not found.", status: 404 };
    if (!(await canAccessEvent(env, user, existing.event_id))) return { error: NOT_ASSIGNED, status: 403 };
    const status = payload.status ? vOneOf(payload.status, RUN_SHEET_STATUSES, "status") : { value: existing.status };
    if (status.error) return { error: status.error, status: 400 };
    const title = payload.title !== undefined ? String(payload.title).trim().slice(0, 200) : existing.title;
    const parsedTime = payload.time !== undefined ? parseRunSheetTime(payload.time) : { value: existing.time };
    if (parsedTime.error) return { error: parsedTime.error, status: 400 };
    const time = parsedTime.value;
    const owner = payload.owner !== undefined ? String(payload.owner).trim().slice(0, 120) : existing.owner;
    const notes = payload.notes !== undefined ? String(payload.notes).trim().slice(0, 1000) : existing.notes;
    const doneAt = status.value === "done" || status.value === "delayed" ? (payload.done_at || now) : null;
    const doneBy = status.value === "done" || status.value === "delayed" ? user.id : null;
    const changedAt = clientChangedAt(payload, payload.__op);
    if (isOlderThanStored(changedAt, storedChangeTime(existing))) {
      await audit(env, user, "conflict_skipped", "run_sheet_steps", existing.id, `older change ${status.value} at ${changedAt} kept current ${existing.status}`, request, existing.is_sample || sample);
      return { step: existing, entity_id: existing.id, superseded: true };
    }
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE run_sheet_steps SET title = ?, time = ?, owner = ?, status = ?, done_at = ?, done_by = ?, notes = ?, device_id = ?, updated_at = ?, client_changed_at = ? WHERE id = ?"
      ).bind(title, time, owner, status.value, doneAt, doneBy, notes, deviceId || existing.device_id || null, now, changedAt, existing.id),
      auditStmt(env, user, "update", "run_sheet_steps", existing.id, `${status.value}${notes ? `: ${notes.slice(0, 80)}` : ""}`, request, existing.is_sample || sample)
    ]);
    const step = await env.DB.prepare("SELECT * FROM run_sheet_steps WHERE id = ?").bind(existing.id).first();
    return { step, entity_id: existing.id };
  }
  const eventId = String(payload.event_id || "").trim();
  const title = vStr(payload.title, { label: "step title", max: 200 });
  if (!eventId || title.error) return { error: title.error || "event_id is required.", status: 400 };
  if (!(await canAccessEvent(env, user, eventId))) return { error: NOT_ASSIGNED, status: 403 };
  const event = await findEventModeEvent(env, eventId);
  if (!event) return { error: "Event not found.", status: 404 };
  const parsedTime = parseRunSheetTime(payload.time);
  if (parsedTime.error) return { error: parsedTime.error, status: 400 };
  const stepSample = sample || (event.is_sample ? 1 : 0);
  const id = randomId();
  const status = payload.status && RUN_SHEET_STATUSES.includes(payload.status) ? payload.status : "pending";
  const maxOrder = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM run_sheet_steps WHERE event_id = ?").bind(eventId).first();
  const order = Number(payload.sort_order) || ((maxOrder && maxOrder.m) || 0) + 1;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO run_sheet_steps (id, event_id, time, title, owner, status, done_at, done_by, notes, sort_order, client_uuid, device_id, updated_at, created_at, created_by, is_sample)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id, eventId, parsedTime.value, title.value, String(payload.owner || "").trim().slice(0, 120),
      status, status !== "pending" ? now : null, status !== "pending" ? user.id : null,
      String(payload.notes || "").trim().slice(0, 1000), order, payload.client_uuid || null, deviceId || null, now, now, user.id, stepSample
    ),
    auditStmt(env, user, "create", "run_sheet_steps", id, `${eventId} ${title.value}`, request, stepSample)
  ]);
  const step = await env.DB.prepare("SELECT * FROM run_sheet_steps WHERE id = ?").bind(id).first();
  return { step, entity_id: id };
}

async function createChecklistRun(env, user, request, payload, deviceId) {
  const eventId = String(payload.event_id || "").trim();
  if (eventId && !(await canAccessEvent(env, user, eventId))) return { error: NOT_ASSIGNED, status: 403 };
  const event = await env.DB.prepare("SELECT id, is_sample FROM events WHERE id = ?").bind(eventId).first();
  if (!event) return { error: "Event not found.", status: 404 };
  const phase = vOneOf(String(payload.phase || "walkaround"), CHECKLIST_PHASES, "phase");
  if (phase.error) return { error: phase.error, status: 400 };
  const templateId = typeof payload.template_id === "string" ? payload.template_id.trim() : "";
  if (!templateId) return { error: "Choose a checklist template before starting a checklist.", status: 400 };
  const tpl = await env.DB.prepare("SELECT * FROM hk_templates WHERE id = ?").bind(templateId).first();
  if (!tpl) return { error: "Template not found.", status: 404 };
  const tplItems = (await env.DB.prepare("SELECT * FROM hk_template_items WHERE template_id = ? ORDER BY sort_order ASC").bind(templateId).all()).results || [];
  if (!tplItems.some((it) => String(it.label || "").trim())) {
    return { error: "This checklist template has no items. Choose another template or add items to it.", status: 400 };
  }
  const existingRounds = await env.DB.prepare(
    "SELECT COALESCE(MAX(round_no), 0) AS m FROM checklists WHERE event_id = ? AND phase = ?"
  ).bind(eventId, phase.value).first();
  const roundNo = ((existingRounds && existingRounds.m) || 0) + 1;
  const id = payload.id && String(payload.id).trim() ? String(payload.id).trim() : randomId();
  const now = isoNow();
  const sample = emSample(user) || (event.is_sample ? 1 : 0);
  const title = String(payload.title || (tpl ? `${tpl.name} · Round ${roundNo}` : `${phase.value} · Round ${roundNo}`)).trim().slice(0, 180);
  const stmts = [
    env.DB.prepare(
      `INSERT INTO checklists (id, event_id, area_id, title, kind, status, phase, device_id, started_at, round_no, client_uuid, assigned_to, created_at, created_by, is_sample)
       VALUES (?, ?, ?, ?, ?, 'in_progress', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, eventId, (tpl && tpl.area_id) || payload.area_id || null, title, phase.value, phase.value, deviceId || null, now, roundNo, payload.client_uuid || null, user.id, now, user.id, sample)
  ];
  const createdItems = [];
  const sourceItems = tplItems.length ? tplItems : (Array.isArray(payload.items) ? payload.items : []);
  sourceItems.forEach((it, idx) => {
    const itemId = (it.id && !tplItems.length) ? String(it.id) : randomId();
    const label = typeof it === "string" ? it : String(it.label || "").trim();
    if (!label) return;
    const reqPhoto = it.requires_photo ? 1 : 0;
    createdItems.push({ id: itemId, label, requires_photo: reqPhoto, sort_order: it.sort_order || idx + 1 });
    stmts.push(env.DB.prepare(
      `INSERT INTO checklist_items (id, checklist_id, label, done, sort_order, requires_photo, is_sample)
       VALUES (?, ?, ?, 0, ?, ?, ?)`
    ).bind(itemId, id, label, it.sort_order || idx + 1, reqPhoto, sample));
  });
  stmts.push(auditStmt(env, user, "create", "checklists", id, `${phase.value} round ${roundNo}`, request, sample));
  await env.DB.batch(stmts);
  const checklist = await env.DB.prepare("SELECT * FROM checklists WHERE id = ?").bind(id).first();
  const items = (await env.DB.prepare("SELECT * FROM checklist_items WHERE checklist_id = ? ORDER BY sort_order ASC").bind(id).all()).results || [];
  return { checklist: { ...checklist, items }, items, entity_id: id };
}

async function patchChecklistItemOp(env, user, request, itemId, payload, deviceId) {
  const item = await env.DB.prepare(
    `SELECT ci.*, c.signed_off_at, c.event_id, c.phase
     FROM checklist_items ci JOIN checklists c ON c.id = ci.checklist_id
     WHERE ci.id = ?`
  ).bind(itemId).first();
  if (item && !(await canAccessEvent(env, user, item.event_id))) return { error: NOT_ASSIGNED, status: 403 };
  if (!item) return { error: "Checklist item not found.", status: 404 };
  if (item.signed_off_at && user.role === "staff") {
    return { error: "This checklist has been signed off and cannot be edited by staff.", status: 403 };
  }
  const done = payload.done !== undefined ? (payload.done ? 1 : 0) : item.done;
  const rawNote = payload.notes !== undefined ? payload.notes : payload.note;
  const note = rawNote !== undefined ? String(rawNote || "").trim().slice(0, 1000) : (item.notes || "");
  if (done === 1 && Number(item.requires_photo) === 1) {
    const att = await env.DB.prepare(
      "SELECT id FROM attachments WHERE entity = 'checklist_item' AND entity_id = ? LIMIT 1"
    ).bind(itemId).first();
    if (!att) {
      return { error: "A photo is required before ticking this item.", status: 400 };
    }
  }
  const now = isoNow();
  const changedAt = clientChangedAt(payload, payload.__op);
  const sample = item.is_sample || emSample(user);
  if (isOlderThanStored(changedAt, storedChangeTime(item))) {
    await audit(env, user, "conflict_skipped", "checklist_items", itemId, `older change done=${done} at ${changedAt} kept current value done=${item.done}${deviceId ? ` dev=${deviceId}` : ""}`, request, sample);
    const current = await env.DB.prepare("SELECT * FROM checklist_items WHERE id = ?").bind(itemId).first();
    return { item: current, entity_id: itemId, superseded: true };
  }
  const doneAt = done === 1 ? (payload.done_at || now) : null;
  const doneBy = done === 1 ? user.id : null;
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE checklist_items SET done = ?, notes = ?, done_by = ?, done_at = ?, device_id = ?, client_uuid = COALESCE(?, client_uuid), updated_at = ?, client_changed_at = ? WHERE id = ?"
    ).bind(done, note, doneBy, doneAt, deviceId || item.device_id || null, payload.client_uuid || null, now, changedAt, itemId),
    auditStmt(env, user, "update", "checklist_items", itemId, `done=${done}${note ? ` note=${note.slice(0, 80)}` : ""}${deviceId ? ` dev=${deviceId}` : ""}`, request, sample)
  ]);
  const updated = await env.DB.prepare("SELECT * FROM checklist_items WHERE id = ?").bind(itemId).first();
  return { item: updated, entity_id: itemId };
}

async function signOffChecklist(checklistId, request, env, user) {
  if (!isSupervisor(user)) {
    return json({ error: "Only an Admin or Owner can sign off a turnover checklist." }, 403, request);
  }
  const cl = await env.DB.prepare("SELECT * FROM checklists WHERE id = ?").bind(checklistId).first();
  if (!cl) return json({ error: "Checklist not found." }, 404, request);
  if (!(await canAccessEvent(env, user, cl.event_id))) return json({ error: NOT_ASSIGNED }, 403, request);
  const now = isoNow();
  const sample = cl.is_sample || emSample(user);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE checklists SET status = 'inspected', completed_at = COALESCE(completed_at, ?), signed_off_by = ?, signed_off_at = ? WHERE id = ?"
    ).bind(now, user.id, now, checklistId),
    auditStmt(env, user, "sign_off", "checklists", checklistId, `${cl.phase || cl.kind || "checklist"} signed off`, request, sample)
  ]);
  const updated = await env.DB.prepare(
    "SELECT c.*, u.name AS signed_off_by_name FROM checklists c LEFT JOIN users u ON u.id = c.signed_off_by WHERE c.id = ?"
  ).bind(checklistId).first();
  return json({ checklist: updated }, 200, request);
}

async function createAttachmentOp(env, user, request, payload, deviceId) {
  const entity = vOneOf(String(payload.entity || ""), ATTACH_ENTITIES, "entity");
  if (entity.error) return { error: entity.error, status: 400 };
  let entityId = String(payload.entity_id || "").trim();
  if (!entityId) return { error: "entity_id is required.", status: 400 };
  const mime = String(payload.mime || "").trim().toLowerCase();
  if (!ALLOWED_PHOTO_MIMES.has(mime)) {
    return { error: "Only JPEG, PNG, or WebP photos are allowed.", status: 400 };
  }
  if (!payload.data_base64) return { error: "Photo data is required.", status: 400 };
  if (payload.client_uuid) {
    const dup = await env.DB.prepare("SELECT * FROM attachments WHERE client_uuid = ?").bind(String(payload.client_uuid)).first();
    if (dup) {
      if (isPaymentProof(dup) || !(await canAccessEvent(env, user, dup.event_id))) return { error: NOT_ASSIGNED, status: 403 };
      return { attachment: dup, entity_id: dup.id, deduped: true };
    }
  }
  let decoded;
  try {
    decoded = decodeBase64ToBytes(payload.data_base64);
  } catch {
    return { error: "Invalid base64 image data.", status: 400 };
  }
  if (decoded.bytes.length > MAX_PHOTO_BYTES) {
    return { error: "Photo exceeds the 5 MB limit after resizing.", status: 400 };
  }
  if (!isSafeImageBytes(mime, decoded.bytes)) {
    return { error: "Unsupported or unsafe image file.", status: 400 };
  }
  const id = randomId();
  const now = isoNow();
  const sample = emSample(user);
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const filename = String(payload.filename || `${entity.value}-${id.slice(0, 8)}.${ext}`).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  // A photo queued offline for a record created offline refers to it by "client:<client_uuid>".
  let resolvedFromClient = false;
  if (entityId.startsWith("client:")) {
    const ref = entityId.slice(7);
    const byClient = {
      incident: "SELECT id FROM incidents WHERE client_uuid = ?",
      arrival: "SELECT id FROM event_arrivals WHERE client_uuid = ?",
      run_sheet_step: "SELECT id FROM run_sheet_steps WHERE client_uuid = ?",
      checklist: "SELECT id FROM checklists WHERE client_uuid = ?",
      checklist_item: "SELECT id FROM checklist_items WHERE client_uuid = ?"
    };
    const found = byClient[entity.value] ? await env.DB.prepare(byClient[entity.value]).bind(ref).first() : null;
    if (!found) return { error: "The item for this photo has not synced yet.", status: 409 };
    entityId = found.id;
    resolvedFromClient = true;
  }
  const targetQueries = {
    event: "SELECT id AS event_id, is_sample FROM events WHERE id = ?",
    checklist: "SELECT event_id, is_sample FROM checklists WHERE id = ?",
    checklist_item: "SELECT c.event_id, c.signed_off_at, c.is_sample FROM checklist_items ci JOIN checklists c ON c.id = ci.checklist_id WHERE ci.id = ?",
    incident: "SELECT event_id, is_sample FROM incidents WHERE id = ?",
    run_sheet_step: "SELECT event_id, is_sample FROM run_sheet_steps WHERE id = ?",
    arrival: "SELECT event_id, is_sample FROM event_arrivals WHERE id = ?"
  };
  const requestedEventId = payload.event_id ? String(payload.event_id).trim() : null;
  if (requestedEventId && !(await findEventModeEvent(env, requestedEventId))) {
    return { error: "Event not found.", status: 404 };
  }
  const target = await env.DB.prepare(targetQueries[entity.value]).bind(entityId).first();
  if (!target) return { error: "The item for this photo was not found.", status: 404 };
  if (entity.value === "checklist_item" && target.signed_off_at && user.role === "staff") {
    return { error: "This checklist has been signed off and staff cannot add photos to it.", status: 403 };
  }
  if (entity.value === "checklist" ) {
    const cl = await env.DB.prepare("SELECT signed_off_at FROM checklists WHERE id = ?").bind(entityId).first();
    if (cl && cl.signed_off_at && user.role === "staff") {
      return { error: "This checklist has been signed off and staff cannot add photos to it.", status: 403 };
    }
  }
  const eventId = requestedEventId || target.event_id || null;
  if (!(await canAccessEvent(env, user, eventId))) return { error: NOT_ASSIGNED, status: 403 };
  if (requestedEventId && target.event_id && requestedEventId !== target.event_id) {
    return { error: "The item for this photo belongs to a different event.", status: 400 };
  }
  const attachmentEvent = eventId ? await findEventModeEvent(env, eventId) : null;
  if (eventId && !attachmentEvent) return { error: "Event not found.", status: 404 };
  let cleanBytes;
  try {
    cleanBytes = stripPhotoMetadata(mime, decoded.bytes);
  } catch {
    return { error: "This photo could not be processed to remove metadata. Choose another photo or save it again, then upload it.", status: 400 };
  }
  const cleanB64 = bytesToBase64(cleanBytes);
  decoded = { bytes: cleanBytes, clean: cleanB64 };
  const baseAtt = { id, filename, mime, is_sample: sample };
  const stored = await savePhotoBlob(env, baseAtt, decoded.bytes, decoded.clean);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO attachments (id, entity, entity_id, event_id, storage_backend, r2_key, drive_file_id, filename, mime, bytes, taken_at, uploaded_by, device_id, client_uuid, created_at, created_by, is_sample)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id, entity.value, entityId, eventId, stored.storage_backend, stored.r2_key, stored.drive_file_id,
      filename, mime, decoded.bytes.length, payload.taken_at || now, user.id, deviceId || null,
      payload.client_uuid || null, now, user.id, sample
    ),
    auditStmt(env, user, "upload", "attachments", id, `${entity.value}:${entityId} (${decoded.bytes.length}B, ${stored.storage_backend})`, request, sample)
  ]);
  const attachment = await env.DB.prepare("SELECT * FROM attachments WHERE id = ?").bind(id).first();
  return { attachment, entity_id: id };
}

async function createIncidentOp(env, user, request, payload, deviceId) {
  const eventId = String(payload.event_id || "").trim();
  if (!eventId) return { error: "event_id is required.", status: 400 };
  if (!(await canAccessEvent(env, user, eventId))) return { error: NOT_ASSIGNED, status: 403 };
  const type = vOneOf(String(payload.type || "other"), INCIDENT_TYPES, "type");
  const severity = vOneOf(String(payload.severity || "medium"), INCIDENT_SEVERITIES, "severity");
  const detail = vStr(payload.detail, { label: "incident detail", max: 2000 });
  for (const f of [type, severity, detail]) if (f.error) return { error: f.error, status: 400 };
  const event = await findEventModeEvent(env, eventId);
  if (!event) return { error: "Event not found.", status: 404 };
  const id = randomId();
  const now = isoNow();
  const sample = emSample(user) || (event.is_sample ? 1 : 0);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO incidents (id, event_id, type, severity, detail, status, reported_by, client_uuid, device_id, created_at, created_by, is_sample)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`
    ).bind(id, eventId, type.value, severity.value, detail.value, user.id, payload.client_uuid || null, deviceId || null, now, user.id, sample),
    auditStmt(env, user, "create", "incidents", id, `${type.value} (${severity.value}): ${detail.value.slice(0, 80)}`, request, sample)
  ]);
  const incident = await env.DB.prepare(
    "SELECT i.*, u.name AS reported_by_name FROM incidents i LEFT JOIN users u ON u.id = i.reported_by WHERE i.id = ?"
  ).bind(id).first();
  return { incident, entity_id: id };
}

async function patchIncidentOp(env, user, request, id, payload) {
  const existing = await env.DB.prepare("SELECT * FROM incidents WHERE id = ?").bind(id).first();
  if (!existing) return { error: "Incident not found.", status: 404 };
  if (!(await canAccessEvent(env, user, existing.event_id))) return { error: NOT_ASSIGNED, status: 403 };
  const status = payload.status ? vOneOf(String(payload.status), INCIDENT_STATUSES, "status") : { value: existing.status };
  if (status.error) return { error: status.error, status: 400 };
  const notes = payload.resolution_notes !== undefined ? String(payload.resolution_notes || "").trim().slice(0, 1000) : (existing.resolution_notes || "");
  const now = isoNow();
  const resolvedAt = status.value === "resolved" ? (existing.resolved_at || now) : null;
  const resolvedBy = status.value === "resolved" ? (existing.resolved_by || user.id) : null;
  const sample = existing.is_sample || emSample(user);
  const changedAt = clientChangedAt(payload, payload.__op);
  if (isOlderThanStored(changedAt, existing.client_changed_at)) {
    await audit(env, user, "conflict_skipped", "incidents", id, `older change status=${status.value} at ${changedAt} kept current ${existing.status}`, request, sample);
    return { incident: existing, entity_id: id, superseded: true };
  }
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE incidents SET status = ?, resolution_notes = ?, resolved_at = ?, resolved_by = ?, client_changed_at = ? WHERE id = ?"
    ).bind(status.value, notes, resolvedAt, resolvedBy, changedAt, id),
    auditStmt(env, user, "update", "incidents", id, `status=${status.value}`, request, sample)
  ]);
  const updated = await env.DB.prepare(
    "SELECT i.*, u1.name AS reported_by_name, u2.name AS resolved_by_name FROM incidents i LEFT JOIN users u1 ON u1.id = i.reported_by LEFT JOIN users u2 ON u2.id = i.resolved_by WHERE i.id = ?"
  ).bind(id).first();
  return { incident: updated, entity_id: id };
}

async function createArrivalOp(env, user, request, payload, deviceId) {
  const eventId = String(payload.event_id || "").trim();
  const name = vStr(payload.name, { label: "name", max: 160 });
  const kind = vOneOf(String(payload.kind || "supplier"), ARRIVAL_KINDS, "kind");
  if (!eventId || name.error || kind.error) return { error: name.error || kind.error || "event_id is required.", status: 400 };
  if (!(await canAccessEvent(env, user, eventId))) return { error: NOT_ASSIGNED, status: 403 };
  const event = await findEventModeEvent(env, eventId);
  if (!event) return { error: "Event not found.", status: 404 };
  const id = randomId();
  const now = isoNow();
  const sample = emSample(user) || (event.is_sample ? 1 : 0);
  const arrivedAt = payload.arrived ? (payload.arrived_at || now) : (payload.arrived_at || null);
  const arrivedBy = arrivedAt ? user.id : null;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO event_arrivals (id, event_id, kind, name, expected_at, arrived_at, arrived_by, notes, client_uuid, device_id, created_at, created_by, is_sample)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id, eventId, kind.value, name.value, String(payload.expected_at || "").trim().slice(0, 40),
      arrivedAt, arrivedBy, String(payload.notes || "").trim().slice(0, 500),
      payload.client_uuid || null, deviceId || null, now, user.id, sample
    ),
    auditStmt(env, user, "create", "event_arrivals", id, `${kind.value}: ${name.value}`, request, sample)
  ]);
  const arrival = await env.DB.prepare("SELECT * FROM event_arrivals WHERE id = ?").bind(id).first();
  return { arrival, entity_id: id };
}

async function markArrivalOp(env, user, request, id, payload, deviceId) {
  const existing = await env.DB.prepare("SELECT * FROM event_arrivals WHERE id = ?").bind(id).first();
  if (!existing) return { error: "Arrival not found.", status: 404 };
  if (!(await canAccessEvent(env, user, existing.event_id))) return { error: NOT_ASSIGNED, status: 403 };
  const now = isoNow();
  const arrivedAt = payload.arrived === false ? null : (payload.arrived_at || existing.arrived_at || now);
  const arrivedBy = arrivedAt ? (existing.arrived_by || user.id) : null;
  const notes = payload.notes !== undefined ? String(payload.notes || "").trim().slice(0, 500) : (existing.notes || "");
  const sample = existing.is_sample || emSample(user);
  const changedAt = clientChangedAt(payload, payload.__op);
  if (isOlderThanStored(changedAt, existing.client_changed_at)) {
    await audit(env, user, "conflict_skipped", "event_arrivals", id, `older arrival change at ${changedAt} kept current state`, request, sample);
    return { arrival: existing, entity_id: id, superseded: true };
  }
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE event_arrivals SET arrived_at = ?, arrived_by = ?, notes = ?, device_id = COALESCE(?, device_id), client_changed_at = ? WHERE id = ?"
    ).bind(arrivedAt, arrivedBy, notes, deviceId || null, changedAt, id),
    auditStmt(env, user, "arrive", "event_arrivals", id, `${existing.name} ${arrivedAt ? "arrived" : "cleared"}`, request, sample)
  ]);
  const arrival = await env.DB.prepare(
    "SELECT a.*, u.name AS arrived_by_name FROM event_arrivals a LEFT JOIN users u ON u.id = a.arrived_by WHERE a.id = ?"
  ).bind(id).first();
  return { arrival, entity_id: id };
}

async function syncOpEventId(env, entity, payload, entityId) {
  if (payload.event_id) return String(payload.event_id);
  const lookups = {
    attachment: "SELECT event_id FROM attachments WHERE id = ?",
    checklist_run: "SELECT event_id FROM checklists WHERE id = ?",
    checklist_item: "SELECT c.event_id FROM checklist_items ci JOIN checklists c ON c.id = ci.checklist_id WHERE ci.id = ?",
    run_sheet_step: "SELECT event_id FROM run_sheet_steps WHERE id = ?",
    incident: "SELECT event_id FROM incidents WHERE id = ?",
    arrival: "SELECT event_id FROM event_arrivals WHERE id = ?"
  };
  const id = payload.id || entityId;
  if (!id || !lookups[entity]) return null;
  const row = await env.DB.prepare(lookups[entity]).bind(String(id)).first();
  return row ? row.event_id : null;
}

async function handleSyncBatch(request, env, user) {
  if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
  const body = await readJson(request);
  if (!body || !Array.isArray(body.ops)) return json({ error: "Please send an ops array." }, 400, request);
  const deviceId = String(body.device_id || "").trim() || `dev-${user.id.slice(0, 8)}`;
  const deviceOut = await upsertDevice(env, user, {
    device_id: deviceId,
    device_name: body.device_name || "iPad",
    app_version: body.app_version || "v2.0-preview",
    pending_count: 0
  }, request);
  if (deviceOut.error && deviceOut.status === 403) {
    return json({ error: deviceOut.error }, 403, request);
  }

  const results = [];
  // Apply creates first, then photos, then updates, so a photo for a new incident
  // finds the incident and a photo-required tick finds its photo. Results keep request order.
  const rank = (op) => {
    const entity = String(op && op.entity || "");
    const payload = (op && op.payload) || {};
    if (entity === "attachment") return 1;
    if (!payload.id && ["incident", "arrival", "run_sheet_step", "checklist_run"].includes(entity)) return 0;
    return 2;
  };
  const ordered = body.ops.slice(0, 100).map((op, index) => ({ op, index })).sort((a, b) => rank(a.op) - rank(b.op) || a.index - b.index);
  const sample = emSample(user);
  const resultSlots = [];
  for (const { op, index } of ordered) {
    const clientUuid = String(op && op.client_uuid || "").trim();
    const entity = String(op && op.entity || "").trim();
    const payload = (op && op.payload && typeof op.payload === "object") ? { ...op.payload, client_uuid: clientUuid, __op: { created_at: op.created_at || null } } : { client_uuid: clientUuid };
    if (!clientUuid || !entity) {
      resultSlots.push({ index, row: { client_uuid: clientUuid, ok: false, status: 400, error: "client_uuid and entity are required." } });
      continue;
    }
    const prior = await env.DB.prepare("SELECT entity_id, result_json FROM sync_ops WHERE client_uuid = ?").bind(clientUuid).first();
    if (prior && staffOnly(user) && !(await canAccessEvent(env, user, await syncOpEventId(env, entity, payload, prior.entity_id)))) {
      resultSlots.push({ index, row: { client_uuid: clientUuid, ok: false, status: 403, error: NOT_ASSIGNED } });
      continue;
    }
    if (prior) {
      let cached = null;
      try { cached = JSON.parse(prior.result_json || "null"); } catch {}
      resultSlots.push({ index, row: { client_uuid: clientUuid, ok: true, deduped: true, entity_id: prior.entity_id, result: cached } });
      continue;
    }
    let out;
    try {
      if (entity === "attachment") out = await createAttachmentOp(env, user, request, payload, deviceId);
      else if (entity === "checklist_run") out = await createChecklistRun(env, user, request, payload, deviceId);
      else if (entity === "checklist_item") out = await patchChecklistItemOp(env, user, request, payload.id, payload, deviceId);
      else if (entity === "run_sheet_step") out = await applyRunSheetOp(env, user, request, payload, deviceId);
      else if (entity === "incident") {
        out = payload.id ? await patchIncidentOp(env, user, request, payload.id, payload) : await createIncidentOp(env, user, request, payload, deviceId);
      } else if (entity === "arrival") {
        out = payload.id ? await markArrivalOp(env, user, request, payload.id, payload, deviceId) : await createArrivalOp(env, user, request, payload, deviceId);
      } else {
        out = { error: `Unknown sync entity: ${entity}`, status: 400 };
      }
    } catch (err) {
      out = { error: err.message || "Sync operation failed.", status: 500 };
    }
    if (out.superseded && ["checklist_item", "run_sheet_step", "incident", "arrival"].includes(entity)) {
      const changedAt = clientChangedAt(payload, payload.__op);
      if (Date.parse(changedAt) < Date.now() - MAX_SYNC_AGE_MS) {
        out = { skip_reason: "expired", changed_at: changedAt, ...out };
      }
    }
    if (out.error) {
      resultSlots.push({ index, row: { client_uuid: clientUuid, ok: false, status: out.status || 400, error: out.error } });
      continue;
    }
    const resultJson = JSON.stringify(out).slice(0, 8000);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO sync_ops (id, client_uuid, device_id, user_id, entity, entity_id, result_json, received_at, is_sample) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(randomId(), clientUuid, deviceId, user.id, entity, out.entity_id || null, resultJson, isoNow(), sample).run();
    resultSlots.push({ index, row: { client_uuid: clientUuid, ok: true, deduped: false, entity_id: out.entity_id || null, result: out, superseded: Boolean(out.superseded) } });
  }
  resultSlots.sort((a, b) => a.index - b.index);
  for (const slot of resultSlots) results.push(slot.row);

  const assigned = await staffAssignedEventIds(env, user);
  return json({
    ok: true,
    device_id: deviceId,
    synced_at: isoNow(),
    storage_backend: photoStorageBackend(env),
    ...(assigned ? { assigned_only: true, assigned_event_ids: [...assigned] } : {}),
    results
  }, 200, request);
}

export async function handleEventMode(request, env, user, url) {
  const path = url.pathname;
  const method = request.method;
  const parts = path.split("/").filter(Boolean);

  if (path === "/api/devices" && method === "GET") {
    return listDevices(env, request, user);
  }
  if (path === "/api/devices/register" && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await upsertDevice(env, user, body, request);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ device: out.device }, 200, request);
  }
  if (parts[0] === "api" && parts[1] === "devices" && parts[2] && parts[3] === "reset" && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    if (user.role !== "owner") return json({ error: "Owner access required." }, 403, request);
    const dev = await env.DB.prepare("SELECT id, user_id, is_sample FROM devices WHERE id = ?").bind(parts[2]).first();
    if (!dev) return json({ error: "Device not found." }, 404, request);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM devices WHERE id = ?").bind(dev.id),
      auditStmt(env, user, "reset", "devices", dev.id, `Owner reset device registration (was ${dev.user_id})`, request, dev.is_sample || emSample(user))
    ]);
    return json({ ok: true, reset: dev.id }, 200, request);
  }
  if (path === "/api/event-mode/home" && method === "GET") {
    return eventModeHome(env, request, user);
  }
  if (path === "/api/event-mode/offline-bundle" && method === "GET") {
    return eventModeOfflineBundle(env, request, user);
  }
  if (path === "/api/event-mode/templates" && method === "GET") {
    const templates = await listEventModeTemplates(env);
    return json({ templates }, 200, request);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "event" && parts[3] && method === "GET") {
    if (!(await canAccessEvent(env, user, parts[3]))) return json({ error: NOT_ASSIGNED }, 403, request);
    const bundle = await loadEventModeBundle(env, parts[3]);
    if (!bundle) return json({ error: "Event not found." }, 404, request);
    const templates = await listEventModeTemplates(env);
    return json({ ...bundle, templates, storage_backend: photoStorageBackend(env) }, 200, request);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "events" && parts[3] && parts[4] === "run-sheet" && parts[5] === "from-timeline" && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    return generateRunSheetFromTimeline(parts[3], request, env, user);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "events" && parts[3] && parts[4] === "run-sheet" && parts.length === 5 && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await applyRunSheetOp(env, user, request, { ...body, event_id: parts[3] }, body.device_id);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ step: out.step }, 201, request);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "run-sheet" && parts[3] && method === "PATCH") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await applyRunSheetOp(env, user, request, { ...body, id: parts[3] }, body.device_id);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ step: out.step }, 200, request);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "events" && parts[3] && parts[4] === "checklists" && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await createChecklistRun(env, user, request, { ...body, event_id: parts[3] }, body.device_id);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ checklist: out.checklist }, 201, request);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "checklist-items" && parts[3] && method === "PATCH") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await patchChecklistItemOp(env, user, request, parts[3], body, body.device_id);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ item: out.item }, 200, request);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "checklists" && parts[3] && parts[4] === "sign-off" && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    return signOffChecklist(parts[3], request, env, user);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "events" && parts[3] && parts[4] === "arrivals" && method === "GET") {
    if (!(await canAccessEvent(env, user, parts[3]))) return json({ error: NOT_ASSIGNED }, 403, request);
    const arrivals = (await env.DB.prepare(
      "SELECT a.*, u.name AS arrived_by_name FROM event_arrivals a LEFT JOIN users u ON u.id = a.arrived_by WHERE a.event_id = ? ORDER BY a.expected_at ASC"
    ).bind(parts[3]).all()).results || [];
    return json({ arrivals }, 200, request);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "events" && parts[3] && parts[4] === "arrivals" && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await createArrivalOp(env, user, request, { ...body, event_id: parts[3] }, body.device_id);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ arrival: out.arrival }, 201, request);
  }
  if (parts[0] === "api" && parts[1] === "event-mode" && parts[2] === "arrivals" && parts[3] && (parts[4] === "arrive" && method === "POST" || parts.length === 4 && method === "PATCH")) {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await markArrivalOp(env, user, request, parts[3], body, body.device_id);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ arrival: out.arrival }, 200, request);
  }
  if (path === "/api/incidents" && method === "GET") {
    const eventId = url.searchParams.get("event_id") || "";
    if (eventId && !(await canAccessEvent(env, user, eventId))) return json({ error: NOT_ASSIGNED }, 403, request);
    const status = url.searchParams.get("status") || "";
    const clauses = [];
    const params = [];
    if (eventId) { clauses.push("i.event_id = ?"); params.push(eventId); }
    if (status && INCIDENT_STATUSES.includes(status)) { clauses.push("i.status = ?"); params.push(status); }
    if (staffOnly(user)) {
      clauses.push("i.event_id IN (SELECT event_id FROM shifts WHERE staff_id = ? AND event_id IS NOT NULL)");
      params.push(user.id);
    }
    let sql = `SELECT i.*, e.title AS event_title, e.date AS event_date, u1.name AS reported_by_name, u2.name AS resolved_by_name
               FROM incidents i
               LEFT JOIN events e ON e.id = i.event_id
               LEFT JOIN users u1 ON u1.id = i.reported_by
               LEFT JOIN users u2 ON u2.id = i.resolved_by`;
    if (clauses.length) sql += ` WHERE ${clauses.join(" AND ")}`;
    sql += " ORDER BY i.created_at DESC LIMIT 200";
    const rows = (await env.DB.prepare(sql).bind(...params).all()).results || [];
    return json({ incidents: rows }, 200, request);
  }
  if (path === "/api/incidents" && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await createIncidentOp(env, user, request, body, body.device_id);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ incident: out.incident }, 201, request);
  }
  if (parts[0] === "api" && parts[1] === "incidents" && parts[2] && method === "PATCH") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await patchIncidentOp(env, user, request, parts[2], body);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ incident: out.incident }, 200, request);
  }
  if (path === "/api/attachments" && method === "POST") {
    if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
    const body = (await readJson(request)) || {};
    const out = await createAttachmentOp(env, user, request, body, body.device_id);
    if (out.error) return json({ error: out.error }, out.status || 400, request);
    return json({ attachment: out.attachment, deduped: Boolean(out.deduped) }, out.deduped ? 200 : 201, request);
  }
  if (parts[0] === "api" && parts[1] === "attachments" && parts[2] && parts[3] === "file" && method === "GET") {
    const att = await env.DB.prepare("SELECT * FROM attachments WHERE id = ?").bind(parts[2]).first();
    if (!att) return json({ error: "Attachment not found." }, 404, request);
    if (isPaymentProof(att) && (!user || user.role !== "owner")) return json({ error: "Only the Owner can open payment proofs." }, 403, request);
    if (!(await canAccessEvent(env, user, att.event_id))) return json({ error: NOT_ASSIGNED }, 403, request);
    const bytes = await readPhotoBlob(env, att);
    if (!bytes) return json({ error: "Photo file not found." }, 404, request);
    const origin = request.headers.get("Origin") || "";
    const headers = new Headers({
      "Content-Type": att.mime || "image/jpeg",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store"
    });
    if (origin && originAllowed(request)) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
    }
    return new Response(bytes, { status: 200, headers });
  }
  if (path === "/api/sync" && method === "POST") {
    return handleSyncBatch(request, env, user);
  }

  return null;
}
