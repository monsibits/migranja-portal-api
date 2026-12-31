import { auditStmt, isoNow, json, originAllowed, randomId, readJson, todayISO, vDate, vStr } from "./index.js";

// Phase 4 slice 2 part 1: staff scheduling by event. Preview only.
// Assignments are rows in the existing shifts table, so they also show on the staff Schedule.
// The call time is the shift start. Times are Asia/Manila wall-clock times (HH:MM).

const p4sRows = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results || [];
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const p4sManagers = (user) => user && (user.role === "owner" || user.role === "admin");
const sampleOf = (user, event) => (user && user.is_sample) || (event && event.is_sample) ? 1 : 0;

function p4sAddDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// Minutes since 2000-01-01, so shifts that end after midnight compare correctly with the next day.
function stamp(day, time, nextDay = false) {
  const base = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse("2000-01-01T00:00:00Z")) / 60000);
  const [h, m] = String(time || "00:00").split(":").map(Number);
  return base + h * 60 + m + (nextDay ? 1440 : 0);
}
function span(s) {
  const start = stamp(s.date, s.start);
  let end = stamp(s.date, s.end);
  if (end <= start) end += 1440;
  return [start, end];
}

async function p4sOverlaps(env, staffId, date, start, end, exceptId = null) {
  const [a, b] = span({ date, start, end });
  const near = await p4sRows(env, "SELECT id, date, start, end, role, event_id FROM shifts WHERE staff_id = ? AND date BETWEEN ? AND ?", staffId, p4sAddDays(date, -1), p4sAddDays(date, 1));
  return near.filter((o) => o.id !== exceptId).filter((o) => {
    const [c, d] = span(o);
    return a < d && c < b;
  });
}

async function leaveOn(env, staffId, date) {
  return p4sRows(env, "SELECT id, kind, start_date, end_date FROM leave_requests WHERE user_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?", staffId, date, date);
}

// Clock-in status compares the first clock-in of that Manila day with the call time.
async function attendanceFor(env, staffId, date) {
  const list = await p4sRows(env, "SELECT time_in, time_out FROM attendance WHERE staff_id = ? AND date = ? AND time_in IS NOT NULL ORDER BY time_in", staffId, date);
  return list[0] || null;
}
function clockStatus(shift, punch, today, now) {
  if (punch) {
    const late = punch.time_in > shift.start;
    return { status: late ? "late" : "on_time", label: late ? "Late" : "On time", clock_in: punch.time_in, clock_out: punch.time_out || null };
  }
  const upcoming = shift.date > today || (shift.date === today && now < shift.start);
  return { status: upcoming ? "upcoming" : "not_clocked_in", label: upcoming ? "Upcoming" : "Not clocked in", clock_in: null, clock_out: null };
}
function manilaNow() {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Manila", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
}

async function p4sPresent(env, list) {
  const today = todayISO();
  const now = manilaNow();
  const out = [];
  for (const s of list) {
    const punch = await attendanceFor(env, s.staff_id, s.date);
    const leave = await leaveOn(env, s.staff_id, s.date);
    out.push({
      id: s.id, event_id: s.event_id, staff_id: s.staff_id, staff_name: s.staff_name || "",
      date: s.date, role: s.role || "", call_time: s.start, end_time: s.end,
      ends_next_day: s.end <= s.start,
      event_title: s.event_title || "", event_venue: s.event_venue || "", event_date: s.event_date || s.date,
      attendance: clockStatus(s, punch, today, now),
      leave_warning: leave.length ? `Approved leave covers ${s.date}.` : null,
      is_sample: s.is_sample
    });
  }
  return out;
}

const SHIFT_SELECT = `SELECT s.*, u.name AS staff_name, e.title AS event_title, e.venue AS event_venue, e.date AS event_date
  FROM shifts s LEFT JOIN users u ON u.id = s.staff_id LEFT JOIN events e ON e.id = s.event_id`;

async function staffWorksEvent(env, userId, eventId) {
  return Boolean(await env.DB.prepare("SELECT id FROM shifts WHERE staff_id = ? AND event_id = ? LIMIT 1").bind(userId, eventId).first());
}

async function eventRoster(request, env, user, eventId) {
  const event = await env.DB.prepare("SELECT id, date, title, client, venue, status, is_sample FROM events WHERE id = ?").bind(eventId).first();
  if (!event) return json({ error: "Event not found." }, 404, request);
  if (!p4sManagers(user) && !(await staffWorksEvent(env, user.id, eventId))) {
    return json({ error: "You can only see the roster for events you work on." }, 403, request);
  }
  const list = await p4sRows(env, `${SHIFT_SELECT} WHERE s.event_id = ? ORDER BY s.date, s.start, u.name`, eventId);
  const roster = await p4sPresent(env, list);
  const body = { event: { id: event.id, date: event.date, title: event.title, client: event.client, venue: event.venue, status: event.status }, roster, can_edit: p4sManagers(user), timezone: "Asia/Manila" };
  if (p4sManagers(user)) {
    body.staff = await p4sRows(env, "SELECT id, name, role FROM users WHERE is_active = 1 AND role IN ('staff', 'admin') ORDER BY name");
  }
  return json(body, 200, request);
}

function readTimes(body, fallback = {}) {
  const call = body.call_time ?? body.start ?? fallback.start;
  const end = body.end_time ?? body.end ?? fallback.end;
  if (!TIME.test(String(call || ""))) return { error: "Please enter a valid call time." };
  if (!TIME.test(String(end || ""))) return { error: "Please enter a valid end time." };
  if (call === end) return { error: "The end time must be different from the call time." };
  return { call, end };
}

async function assign(request, env, user) {
  if (!p4sManagers(user)) return json({ error: "Only the Owner or Admin can assign event staff." }, 403, request);
  if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
  const body = await readJson(request);
  if (!body) return json({ error: "Please send the assignment details." }, 400, request);
  const eventId = vStr(body.event_id, { label: "the event", max: 80 });
  const staffId = vStr(body.staff_id, { label: "the staff member", max: 80 });
  const role = vStr(body.role, { label: "the role", required: false, max: 80 });
  for (const f of [eventId, staffId, role]) if (f.error) return json({ error: f.error }, 400, request);
  const event = await env.DB.prepare("SELECT id, date, status, is_sample FROM events WHERE id = ?").bind(eventId.value).first();
  if (!event) return json({ error: "Event not found." }, 404, request);
  let date = event.date;
  if (body.date !== undefined && body.date !== "") {
    const d = vDate(body.date, { label: "the date" });
    if (d.error) return json({ error: d.error }, 400, request);
    date = d.value;
  }
  const times = readTimes(body);
  if (times.error) return json({ error: times.error }, 400, request);
  const staff = await env.DB.prepare("SELECT id, name, is_active, role FROM users WHERE id = ?").bind(staffId.value).first();
  if (!staff || !staff.is_active) return json({ error: "Staff member not found or no longer active." }, 400, request);
  const clash = await p4sOverlaps(env, staff.id, date, times.call, times.end);
  if (clash.length) return json({ error: `${staff.name} is already assigned from ${clash[0].start} to ${clash[0].end} on ${clash[0].date}.`, conflict: clash[0] }, 409, request);
  const id = randomId();
  const sample = sampleOf(user, event);
  // The overlap check runs again inside the insert, so two requests at the same moment cannot both succeed.
  const result = await env.DB.prepare(
    `INSERT INTO shifts (id, date, staff_id, start, end, role, event_id, created_at, is_sample)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM shifts o WHERE o.staff_id = ? AND o.date BETWEEN ? AND ?
       AND (julianday(? || ' ' || ?) * 1440) < (julianday(o.date || ' ' || o.end) * 1440 + CASE WHEN o.end <= o.start THEN 1440 ELSE 0 END)
       AND (julianday(o.date || ' ' || o.start) * 1440) < (julianday(? || ' ' || ?) * 1440 + CASE WHEN ? <= ? THEN 1440 ELSE 0 END)
     )`
  ).bind(id, date, staff.id, times.call, times.end, role.value || "", event.id, isoNow(), sample,
    staff.id, p4sAddDays(date, -1), p4sAddDays(date, 1),
    date, times.call, date, times.end, times.end, times.call).run();
  if (!result.meta || result.meta.changes !== 1) {
    return json({ error: `${staff.name} is already assigned during that time.` }, 409, request);
  }
  await env.DB.batch([auditStmt(env, user, "assign", "shifts", id, `${date} ${staff.name} ${times.call}-${times.end} ${role.value || ""}`.trim(), request, sample)]);
  const saved = await env.DB.prepare(`${SHIFT_SELECT} WHERE s.id = ?`).bind(id).first();
  const leave = await leaveOn(env, staff.id, date);
  return json({ assignment: (await p4sPresent(env, [saved]))[0], warning: leave.length ? `${staff.name} has approved leave covering ${date}.` : null }, 201, request);
}

async function change(request, env, user, id, remove) {
  if (!p4sManagers(user)) return json({ error: "Only the Owner or Admin can change event staff." }, 403, request);
  if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
  const existing = await env.DB.prepare(`${SHIFT_SELECT} WHERE s.id = ?`).bind(id).first();
  if (!existing || !existing.event_id) return json({ error: "Assignment not found." }, 404, request);
  if (remove) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM shifts WHERE id = ?").bind(id),
      auditStmt(env, user, "unassign", "shifts", id, `${existing.date} ${existing.staff_name || existing.staff_id}`, request, existing.is_sample)
    ]);
    return json({ ok: true }, 200, request);
  }
  const body = await readJson(request);
  if (!body) return json({ error: "Please send the assignment details." }, 400, request);
  let staffId = existing.staff_id;
  if (body.staff_id !== undefined) {
    const s = vStr(body.staff_id, { label: "the staff member", max: 80 });
    if (s.error) return json({ error: s.error }, 400, request);
    staffId = s.value;
  }
  const staff = await env.DB.prepare("SELECT id, name, is_active FROM users WHERE id = ?").bind(staffId).first();
  if (!staff || !staff.is_active) return json({ error: "Staff member not found or no longer active." }, 400, request);
  let date = existing.date;
  if (body.date !== undefined && body.date !== "") {
    const d = vDate(body.date, { label: "the date" });
    if (d.error) return json({ error: d.error }, 400, request);
    date = d.value;
  }
  const times = readTimes(body, existing);
  if (times.error) return json({ error: times.error }, 400, request);
  let role = existing.role || "";
  if (body.role !== undefined) {
    const r = vStr(body.role, { label: "the role", required: false, max: 80 });
    if (r.error) return json({ error: r.error }, 400, request);
    role = r.value || "";
  }
  const clash = await p4sOverlaps(env, staff.id, date, times.call, times.end, id);
  if (clash.length) return json({ error: `${staff.name} is already assigned from ${clash[0].start} to ${clash[0].end} on ${clash[0].date}.`, conflict: clash[0] }, 409, request);
  const result = await env.DB.prepare(
    `UPDATE shifts SET staff_id = ?, date = ?, start = ?, end = ?, role = ?
     WHERE id = ? AND NOT EXISTS (
       SELECT 1 FROM shifts o WHERE o.staff_id = ? AND o.id != ? AND o.date BETWEEN ? AND ?
       AND (julianday(? || ' ' || ?) * 1440) < (julianday(o.date || ' ' || o.end) * 1440 + CASE WHEN o.end <= o.start THEN 1440 ELSE 0 END)
       AND (julianday(o.date || ' ' || o.start) * 1440) < (julianday(? || ' ' || ?) * 1440 + CASE WHEN ? <= ? THEN 1440 ELSE 0 END)
     )`
  ).bind(staff.id, date, times.call, times.end, role, id,
    staff.id, id, p4sAddDays(date, -1), p4sAddDays(date, 1),
    date, times.call, date, times.end, times.end, times.call).run();
  if (!result.meta || result.meta.changes !== 1) return json({ error: `${staff.name} is already assigned during that time.` }, 409, request);
  await env.DB.batch([auditStmt(env, user, "update", "shifts", id, JSON.stringify({ staff_id: staff.id, date, call_time: times.call, end_time: times.end, role }), request, existing.is_sample)]);
  const saved = await env.DB.prepare(`${SHIFT_SELECT} WHERE s.id = ?`).bind(id).first();
  const leave = await leaveOn(env, staff.id, date);
  return json({ assignment: (await p4sPresent(env, [saved]))[0], warning: leave.length ? `${staff.name} has approved leave covering ${date}.` : null }, 200, request);
}

// Own assignments plus the team roster of every event the person works on.
export async function p4sScheduleFor(env, userId) {
  const mine = await p4sRows(env, `${SHIFT_SELECT} WHERE s.staff_id = ? ORDER BY s.date, s.start`, userId);
  const assignments = await p4sPresent(env, mine);
  const eventIds = [...new Set(mine.filter((s) => s.event_id).map((s) => s.event_id))];
  const teams = [];
  for (const eventId of eventIds) {
    const list = await p4sRows(env, `${SHIFT_SELECT} WHERE s.event_id = ? ORDER BY s.date, s.start, u.name`, eventId);
    const first = list[0] || {};
    teams.push({ event_id: eventId, event_title: first.event_title || "", event_date: first.event_date || first.date, event_venue: first.event_venue || "", roster: await p4sPresent(env, list) });
  }
  return { timezone: "Asia/Manila", assignments, teams };
}

async function mySchedule(request, env, user, url) {
  const wanted = url.searchParams.get("staff_id");
  let userId = user.id;
  if (wanted && wanted !== user.id) {
    if (!p4sManagers(user)) return json({ error: "You can only see your own schedule." }, 403, request);
    userId = wanted;
  }
  return json(await p4sScheduleFor(env, userId), 200, request);
}

export async function handlePhase4Schedule(request, env, user, url) {
  const path = url.pathname;
  if (!(path === "/api/event-staff" || path.startsWith("/api/event-staff/") || path === "/api/my-schedule")) return null;
  if (env.PREVIEW_MODE !== "1") return json({ error: "Not found." }, 404, request);
  if (!user) return json({ error: "Please sign in." }, 401, request);
  const method = request.method;
  let response;
  if (path === "/api/my-schedule" && method === "GET") response = await mySchedule(request, env, user, url);
  else if (path === "/api/event-staff" && method === "GET") {
    const eventId = url.searchParams.get("event_id") || "";
    response = eventId ? await eventRoster(request, env, user, eventId) : json({ error: "Please choose an event." }, 400, request);
  } else if (path === "/api/event-staff" && method === "POST") response = await assign(request, env, user);
  else if (path.startsWith("/api/event-staff/") && method === "PATCH") response = await change(request, env, user, decodeURIComponent(path.split("/")[3] || ""), false);
  else if (path.startsWith("/api/event-staff/") && method === "DELETE") response = await change(request, env, user, decodeURIComponent(path.split("/")[3] || ""), true);
  else response = json({ error: "Not found." }, 405, request);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

// The older Schedule screen writes the same shifts table, so it follows the same overlap rule on preview.
export async function shiftOverlapError(env, staffId, date, start, end, exceptId = null) {
  if (env.PREVIEW_MODE !== "1") return null;
  const clash = await p4sOverlaps(env, staffId, date, start, end, exceptId);
  if (!clash.length) return null;
  return `That staff member is already assigned from ${clash[0].start} to ${clash[0].end} on ${clash[0].date}.`;
}

export async function p4sReportStaff(env, eventId) {
  const list = await p4sRows(env, `${SHIFT_SELECT} WHERE s.event_id = ? ORDER BY s.date, s.start, u.name`, eventId);
  const today = todayISO(), now = manilaNow();
  return Promise.all(list.map(async (s) => ({
    id: s.id, staff_id: s.staff_id, staff_name: s.staff_name || "", date: s.date, role: s.role || "",
    call_time: s.start, end_time: s.end,
    attendance: clockStatus(s, await attendanceFor(env, s.staff_id, s.date), today, now)
  })));
}
