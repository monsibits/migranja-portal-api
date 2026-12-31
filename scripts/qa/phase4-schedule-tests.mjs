// Phase 4 slice 2 scheduling tests (D4, D5, D6 API parts and permissions).
// Creates SAMPLE records named with the run marker and writes their ids to P4S_RECORDS for cleanup.
import fs from "node:fs";
import assert from "node:assert/strict";
import { requirePreview } from "../test-target.mjs";
import { login, req } from "./phase4-preview-client.mjs";
requirePreview("phase4-schedule-tests.mjs");

const run = `p2qa-${Date.now()}-${Math.random().toString(16).slice(2, 6).padEnd(4, "0")}`;
const recordsFile = process.env.P4S_RECORDS || "/workspace/migranja-v2/phase4-slice2/schedule-records.json";
const created = fs.existsSync(recordsFile) ? JSON.parse(fs.readFileSync(recordsFile, "utf8")) : { runs: [], events: {}, shifts: {}, leave_requests: {}, attendance: {} };
created.runs.push(run);
const save = () => fs.writeFileSync(recordsFile, JSON.stringify(created, null, 2));
save();
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.error(`FAIL  ${name}: ${e.stack || e.message}`); }
}
const owner = await login("owner");
const admin = await login("admin");
const staff = await login("staff");
const CARLO = "3f19e8c2-6a54-4b80-9d27-c1e5a0b84731";
const LIZA = "5b02d7a9-8e16-4f45-a3c8-9f6d12b4e078";

async function makeEvent(label, date) {
  const title = `SAMPLE schedule ${run} ${label}`;
  const r = await req(owner, "POST", "/api/events", { date, client: title, title, type: "Other", venue: "Any", pax: 10, status: "Completed", test_run: run });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  created.events[r.data.event.id] = title; save();
  return r.data.event;
}
async function assign(token, body) {
  const r = await req(token, "POST", "/api/event-staff", body);
  if (r.data.assignment?.id) { created.shifts[r.data.assignment.id] = run; save(); }
  return r;
}
// Each run uses its own dates so earlier runs' assignments cannot clash with this one.
const offset = Math.floor(Date.now() / 1000) % 100000;
const dayAt = (n) => new Date(Date.UTC(2027, 3, 10) + (offset * 3 + n) * 86400000).toISOString().slice(0, 10);
const track = (r) => { if (r.data.shift?.id) { created.shifts[r.data.shift.id] = run; save(); } return r; };

const evA = await makeEvent("A", dayAt(0));
const evB = await makeEvent("B", dayAt(0));
const evC = await makeEvent("C", dayAt(1));
// Fixed past date with one seeded Carlo clock-in at 23:59. Assignments there are reused between runs.
const evPast = await makeEvent("past", "2026-12-20");
let carloA;

await test("D4: Owner assigns staff with a role, call time and end time", async () => {
  const r = await assign(owner, { event_id: evA.id, staff_id: CARLO, role: "Coordinator", call_time: "10:00", end_time: "16:00" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  carloA = r.data.assignment;
  assert.equal(carloA.role, "Coordinator");
  assert.equal(carloA.call_time, "10:00");
  assert.equal(carloA.end_time, "16:00");
  assert.equal(carloA.date, evA.date);
  assert.equal(carloA.is_sample, 1);
  const shifts = await req(owner, "GET", `/api/shifts?from=${evA.date}&to=${evA.date}`);
  assert.ok((shifts.data.shifts || []).some((s) => s.id === carloA.id && s.event_id === evA.id), "assignment missing from the staff Schedule");
});

await test("D4: Admin can assign, change and remove event staff", async () => {
  const r = await assign(admin, { event_id: evA.id, staff_id: LIZA, role: "Server", call_time: "11:00", end_time: "15:00" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.assignment.id;
  const p = await req(admin, "PATCH", `/api/event-staff/${id}`, { role: "Head server", call_time: "11:30" });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(p.data.assignment.role, "Head server");
  assert.equal(p.data.assignment.call_time, "11:30");
  assert.equal(p.data.assignment.end_time, "15:00");
  const d = await req(admin, "DELETE", `/api/event-staff/${id}`);
  assert.equal(d.status, 200);
  const roster = await req(owner, "GET", `/api/event-staff?event_id=${evA.id}`);
  assert.ok(!roster.data.roster.some((a) => a.id === id), "removed assignment still on the roster");
});

await test("D4: overlapping assignment for the same person is rejected, touching times are allowed", async () => {
  const clash = await assign(owner, { event_id: evB.id, staff_id: CARLO, role: "Server", call_time: "15:00", end_time: "18:00" });
  assert.equal(clash.status, 409, JSON.stringify(clash.data));
  const touch = await assign(owner, { event_id: evB.id, staff_id: CARLO, role: "Server", call_time: "16:00", end_time: "18:00" });
  assert.equal(touch.status, 201, JSON.stringify(touch.data));
  const legacy = track(await req(owner, "POST", "/api/shifts", { date: evA.date, staffId: CARLO, start: "12:00", end: "13:00", role: "Legacy" }));
  assert.equal(legacy.status, 409, `Schedule screen bypassed the overlap rule: ${legacy.status}`);
});

await test("D4: a shift ending after midnight blocks the next morning", async () => {
  const night = await assign(owner, { event_id: evB.id, staff_id: LIZA, role: "Closer", call_time: "20:00", end_time: "01:00" });
  assert.equal(night.status, 201, JSON.stringify(night.data));
  assert.equal(night.data.assignment.ends_next_day, true);
  const morning = await assign(owner, { event_id: evC.id, staff_id: LIZA, role: "Opener", date: evC.date, call_time: "00:30", end_time: "03:00" });
  assert.equal(morning.status, 409, JSON.stringify(morning.data));
  const later = await assign(owner, { event_id: evC.id, staff_id: LIZA, role: "Opener", date: evC.date, call_time: "01:00", end_time: "03:00" });
  assert.equal(later.status, 201, JSON.stringify(later.data));
});

await test("D4: concurrent assignments for the same person allow only one", async () => {
  const results = await Promise.all([
    assign(owner, { event_id: evC.id, staff_id: CARLO, role: "Race 1", call_time: "09:00", end_time: "12:00" }),
    assign(admin, { event_id: evB.id, staff_id: CARLO, role: "Race 2", date: evC.date, call_time: "10:00", end_time: "11:00" }),
    assign(owner, { event_id: evC.id, staff_id: CARLO, role: "Race 3", call_time: "08:00", end_time: "09:30" })
  ]);
  const ok = results.filter((r) => r.status === 201).length;
  const conflict = results.filter((r) => r.status === 409).length;
  assert.equal(ok, 1, `expected one success, got ${results.map((r) => r.status)}`);
  assert.equal(conflict, 2, `expected two conflicts, got ${results.map((r) => r.status)}`);
});

await test("D4: approved leave shows a warning but does not block", async () => {
  const leave = await req(owner, "POST", "/api/hr/leave", { user_id: LIZA, kind: "vacation", start_date: dayAt(2), end_date: dayAt(2), reason: `SAMPLE schedule ${run}` });
  assert.equal(leave.status, 201, JSON.stringify(leave.data));
  const leaveId = leave.data.request.id;
  created.leave_requests[leaveId] = run; save();
  const appr = await req(owner, "PATCH", `/api/hr/leave/${leaveId}`, { status: "approved" });
  assert.equal(appr.status, 200, JSON.stringify(appr.data));
  const ev = await makeEvent("leave", dayAt(2));
  const r = await assign(owner, { event_id: ev.id, staff_id: LIZA, role: "Server", call_time: "10:00", end_time: "14:00" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.warning || "", /approved leave/);
  assert.match(r.data.assignment.leave_warning || "", /leave/);
});

await test("D4: staff cannot assign, change or remove assignments", async () => {
  const roster = await req(owner, "GET", `/api/event-staff?event_id=${evA.id}`);
  const target = roster.data.roster[0];
  assert.equal((await req(staff, "POST", "/api/event-staff", { event_id: evA.id, staff_id: LIZA, call_time: "10:00", end_time: "12:00" })).status, 403);
  assert.equal((await req(staff, "PATCH", `/api/event-staff/${target.id}`, { role: "Changed" })).status, 403);
  assert.equal((await req(staff, "DELETE", `/api/event-staff/${target.id}`)).status, 403);
  assert.equal((await req(null, "GET", `/api/event-staff?event_id=${evA.id}`)).status, 401);
});

await test("D4: assignment changes are audited", async () => {
  const audit = await req(owner, "GET", "/api/audit");
  assert.equal(audit.status, 200);
  const list = audit.data.audit || audit.data.entries || audit.data.rows || [];
  const mine = list.filter((a) => a.entity === "shifts" && created.shifts[a.entity_id]);
  assert.ok(mine.some((a) => a.action === "assign"), "no assign audit entry");
  assert.ok(mine.some((a) => a.action === "unassign"), "no unassign audit entry");
});

await test("Staff see their own schedule and the team roster only for events they work on", async () => {
  const mine = await req(staff, "GET", "/api/my-schedule");
  assert.equal(mine.status, 200);
  assert.equal(mine.data.timezone, "Asia/Manila");
  assert.ok(mine.data.assignments.some((a) => a.id === carloA.id), "own assignment missing");
  assert.ok(mine.data.assignments.every((a) => a.staff_id === CARLO), "saw another person's assignment");
  const team = mine.data.teams.find((t) => t.event_id === evA.id);
  assert.ok(team, "team roster missing for an assigned event");
  const other = await req(staff, "GET", `/api/event-staff?event_id=${evA.id}`);
  assert.equal(other.status, 200);
  assert.equal(other.data.can_edit, false);
  const notMine = await req(staff, "GET", `/api/event-staff?event_id=${evPast.id}`);
  assert.equal(notMine.status, 403);
  assert.equal((await req(staff, "GET", `/api/my-schedule?staff_id=${LIZA}`)).status, 403);
  const text = JSON.stringify(mine.data) + JSON.stringify(other.data);
  assert.doesNotMatch(text, /₱|amount|fee|price|profit|revenue|balance|salary|rate/i, "schedule response contains money");
});

await test("D5: clock-in status matches attendance against the call time", async () => {
  const seeded = JSON.parse(fs.readFileSync(process.env.P4S_ATTENDANCE || "/workspace/migranja-v2/phase4-slice2/attendance-seeded.json", "utf8"));
  created.attendance[seeded.id] = seeded.run; save();
  const day = seeded.date;
  const ev = await makeEvent("clock", day);
  // Earlier runs may already have assignments on this date; reuse them and reset their times.
  const existing = async (staffId) => (await req(owner, "GET", `/api/my-schedule?staff_id=${staffId}`)).data.assignments.find((a) => a.date === day && a.event_id);
  for (const [staffId, role] of [[CARLO, "Coordinator"], [LIZA, "Server"]]) {
    const prior = await existing(staffId);
    if (prior) {
      created.shifts[prior.id] = created.shifts[prior.id] || run; save();
      const reset = await req(owner, "PATCH", `/api/event-staff/${prior.id}`, { call_time: "14:00", end_time: "22:00" });
      assert.equal(reset.status, 200, JSON.stringify(reset.data));
    } else {
      const made = await assign(owner, { event_id: ev.id, staff_id: staffId, role, call_time: "14:00", end_time: "22:00" });
      assert.equal(made.status, 201, JSON.stringify(made.data));
    }
  }
  const carlo = await existing(CARLO);
  const liza = await existing(LIZA);
  assert.equal(carlo.attendance.clock_in, seeded.time_in);
  assert.equal(carlo.attendance.status, "late", "clock-in after the call time should be late");
  assert.equal(liza.attendance.status, "not_clocked_in");
  // Moving the call time to the clock-in makes the same attendance on time.
  const moved = await req(owner, "PATCH", `/api/event-staff/${carlo.id}`, { call_time: seeded.time_in });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.assignment.attendance.status, "on_time");
  const mine = await req(staff, "GET", "/api/my-schedule");
  assert.equal(mine.data.assignments.find((a) => a.id === carlo.id).attendance.status, "on_time");
  const future = (await req(owner, "GET", `/api/event-staff?event_id=${evA.id}`)).data.roster.find((a) => a.id === carloA.id);
  assert.equal(future.attendance.status, "upcoming");
});

await test("D6: the offline download includes the staff member's own schedule", async () => {
  const b = await req(staff, "GET", "/api/event-mode/offline-bundle");
  assert.equal(b.status, 200);
  assert.ok(b.data.staff_schedule, "offline bundle has no staff schedule");
  assert.ok(b.data.staff_schedule.downloaded_at, "no download time");
  assert.ok(b.data.staff_schedule.assignments.some((a) => a.id === carloA.id));
  assert.ok(b.data.staff_schedule.assignments.every((a) => a.staff_id === CARLO));
  assert.doesNotMatch(JSON.stringify(b.data.staff_schedule), /₱|amount|fee|price|profit|revenue|balance/i);
});

console.log(`run ${run}`);
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
