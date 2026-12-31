// Preview-only fixtures. Dedicated events keep automated tests away from manual QA data.
import target, { browserArgs, requirePreview } from "../test-target.mjs";
requirePreview("preview-fixtures.mjs");
import fs from "node:fs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
const PREVIEW_CREDENTIALS = process.env.PREVIEW_CREDENTIALS_FILE || ((await import("node:fs")).existsSync(new URL("../../.sample-staff-preview", import.meta.url))
  ? new URL("../../.sample-staff-preview", import.meta.url)
  : "/workspace/migranja-portal-api/.sample-staff-preview");

const API = target.api;
export const FIXTURE_PREFIX = "SAMPLE · Automated regression";

function credentials() {
  const creds = {};
  let email = "";
  for (const line of fs.readFileSync(PREVIEW_CREDENTIALS, "utf8").split("\n")) {
    const em = line.match(/^\s*Email:\s*(\S+)/i);
    if (em) { email = em[1].trim(); continue; }
    const pw = line.match(/^\s*Password:\s*(\S+)/i);
    if (pw && email) { creds[email] = pw[1].trim(); email = ""; }
  }
  return creds;
}

export function manilaDate(offsetDays = 0) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(Date.now() + offsetDays * 86400000));
}

// A far-future date, unique enough that separate runs do not book the same venue and day.
export function uniqueFutureDate() {
  const base = Date.UTC(2040, 0, 1) + crypto.randomInt(0, 3650 * 5) * 86400000;
  return new Date(base).toISOString().slice(0, 10);
}

let cache = null;
const runOf = (e) => Number((String(e.title || "").match(/(\d{13})-[0-9a-f]{4}$/) || [])[1] || 0);
export async function getPreviewFixtures({ fresh = false, withRunSheet = false } = {}) {
  if (cache && !fresh) return cache;
  const email = "qa-owner@sample.invalid";
  const call = async (path, { method = "GET", token, body } = {}) => {
    const headers = { Origin: target.site };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  };
  const auth = await call("/api/auth/login", { method: "POST", body: { email, password: credentials()[email] } });
  assert.equal(auth.status, 200, `Fixture login got ${auth.status}`);
  const token = auth.json.token;
  try {
    const home = await call("/api/event-mode/home", { token });
    assert.equal(home.status, 200, home.text);
    const { today, tomorrow } = home.json;
    const existing = (home.json.events || [])
      .filter((e) => String(e.title || "").startsWith(FIXTURE_PREFIX))
      .sort((a, b) => runOf(b) - runOf(a));
    // Pick a free time on the event date for each staff member so fixture assignments never overlap.
    const minutes = (t) => { const [h, m] = String(t || "00:00").split(":").map(Number); return h * 60 + m; };
    const hhmm = (n) => String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
    const assignStaff = async (eventId) => {
      const roster = await call("/api/event-staff?event_id=" + encodeURIComponent(eventId), { token });
      assert.equal(roster.status, 200, "Read fixture roster got " + roster.status + ": " + roster.text);
      const date = roster.json?.event?.date;
      assert.ok(date, "Fixture roster did not include the event date");
      const assigned = new Set((roster.json?.roster || []).map((a) => a.staff_id));
      for (const staffId of ["3f19e8c2-6a54-4b80-9d27-c1e5a0b84731", "5b02d7a9-8e16-4f45-a3c8-9f6d12b4e078"]) {
        if (assigned.has(staffId)) continue;
        const list = await call("/api/shifts?from=" + date + "&to=" + date, { token });
        assert.equal(list.status, 200, "Read shifts got " + list.status + ": " + list.text);
        const busy = (list.json?.shifts || []).filter((x) => x.staff_id === staffId && x.date === date)
          .map((x) => [minutes(x.start), minutes(x.end) <= minutes(x.start) ? 24 * 60 : minutes(x.end)]);
        let slot = null;
        for (let t = 4 * 60; t + 30 <= 13 * 60 && slot === null; t += 15) {
          if (!busy.some(([a, b]) => t < b && a < t + 30)) slot = t;
        }
        assert.ok(slot !== null, "No free fixture time for staff on " + date);
        const made = await call("/api/event-staff", { method: "POST", token, body: { event_id: eventId, staff_id: staffId, role: "SAMPLE regression", call_time: hhmm(slot), end_time: hhmm(slot + 30) } });
        assert.ok([200, 201].includes(made.status), "Assign fixture staff got " + made.status + ": " + made.text);
      }
    };
    const finish = async (c) => {
      await assignStaff(c.todayEventId);
      await assignStaff(c.otherEventId);
      for (const id of ["evt-em-today", "evt-em-tomorrow"]) await assignStaff(id);
      if (withRunSheet) {
        const gen = await call(`/api/event-mode/events/${c.todayEventId}/run-sheet/from-timeline`, { method: "POST", token, body: {} });
        assert.ok([200, 201].includes(gen.status), `Generate fixture run sheet got ${gen.status}: ${gen.text}`);
      }
      cache = c;
      return cache;
    };
    if (!fresh && existing.length >= 2) {
      // Prefer today's event; fall back to tomorrow's.
      const primary = existing.find((e) => e.date === today) || existing.find((e) => e.date === tomorrow);
      const other = existing.find((e) => e.id !== primary.id && e.date === tomorrow) || existing.find((e) => e.id !== primary.id);
      if (primary && other) {
        return await finish({ todayEventId: primary.id, otherEventId: other.id, today, tomorrow });
      }
    }
    const run = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
    const create = async (date, label) => {
      const r = await call("/api/events", {
        method: "POST", token,
        body: {
          date, client: "SAMPLE · Automated regression client",
          title: `${FIXTURE_PREFIX} ${label} ${run}`,
          type: "Other", pax: 20, venue: "Any", status: "Completed", fee: 0, deposit: 0
        }
      });
      assert.equal(r.status, 201, `Create fixture event got ${r.status}: ${r.text}`);
      const id = r.json.event.id;
      const sheet = await call(`/api/events/${id}/sheet`, {
        method: "PUT", token,
        body: {
          headcount: 20, setup: "SAMPLE · Regression setup",
          timeline: [
            "13:00 | Supplier ingress & florist setup | Operations",
            "15:00 | Sound check & garden lights test | Audio Lead",
            "16:30 | Buffet station & cocktail setup | Kitchen",
            "17:30 | Guest arrival & welcome drinks | Front Desk",
            "18:30 | Grand entrance & dinner service | Coordinator",
            "20:30 | Cake cutting & program | Coordinator"
          ].join("\n")
        }
      });
      assert.equal(sheet.status, 200, `Save fixture timeline got ${sheet.status}: ${sheet.text}`);
      return id;
    };
    const otherEventId = await create(tomorrow, "tomorrow");
    const todayEventId = await create(today, "today");
    return await finish({ todayEventId, otherEventId, today, tomorrow });
  } finally {
    await call("/api/auth/logout", { method: "POST", token, body: {} });
  }
}
