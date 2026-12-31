import { auditStmt, fileResponse, isoNow, json, originAllowed, readJson, toCsv } from "./index.js";
import { eventProfitOne } from "./ops.js";
import { p4sReportStaff } from "./phase4-schedule.js";

// Phase 4 slice 2 part 2: printable post-event report. Preview only.
// Money is added only for the Owner. Staff can open reports for events assigned to them.

const p4rRows = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results || [];
const p4rSummary = (items, done) => ({ total: items.length, completed: items.filter(done).length, items });
const p4rCents = (v) => Math.round(Number(v || 0) * 100);

async function p4rBuild(request, env, user, eventId, operationalOnly = false) {
  const manager = user.role === "owner" || user.role === "admin";
  if (!manager && user.role !== "staff") return { response: json({ error: "You cannot open this report." }, 403, request) };
  if (!manager) {
    const assigned = await env.DB.prepare("SELECT id FROM shifts WHERE staff_id = ? AND event_id = ? LIMIT 1").bind(user.id, eventId).first();
    if (!assigned) return { response: json({ error: "You can only open reports for events you are assigned to." }, 403, request) };
  }
  const event = await env.DB.prepare(`SELECT e.id, e.date, e.title, e.client, e.type, e.package, e.pax, e.venue, e.status, e.is_sample,
      COALESCE(d.headcount, e.pax) AS headcount, u.name AS coordinator
    FROM events e LEFT JOIN event_details d ON d.event_id = e.id
    LEFT JOIN users u ON u.id = COALESCE(d.coordinator_id, e.coordinator_id)
    WHERE e.id = ?`).bind(eventId).first();
  if (!event) return { response: json({ error: "Event not found." }, 404, request) };

  const [steps, checks, incidents, arrivals, photos, contracts, signatures, staff] = await Promise.all([
    p4rRows(env, "SELECT id, time, title, status, done_at FROM run_sheet_steps WHERE event_id = ? ORDER BY sort_order, time, created_at", eventId),
    p4rRows(env, `SELECT c.id, c.title, COALESCE(c.phase, c.kind) AS kind, c.status, c.signed_off_at, u.name AS signed_off_by,
        (SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id) AS items_total,
        (SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id AND i.done = 1) AS items_done
      FROM checklists c LEFT JOIN users u ON u.id = c.signed_off_by WHERE c.event_id = ? ORDER BY c.created_at, c.id`, eventId),
    p4rRows(env, "SELECT id, type, severity, detail, status, created_at, resolved_at, resolution_notes FROM incidents WHERE event_id = ? ORDER BY created_at, id", eventId),
    p4rRows(env, "SELECT a.id, a.kind, a.name, a.expected_at, a.arrived_at, u.name AS arrived_by FROM event_arrivals a LEFT JOIN users u ON u.id = a.arrived_by WHERE a.event_id = ? ORDER BY a.expected_at, a.created_at", eventId),
    env.DB.prepare("SELECT COUNT(*) AS n FROM attachments WHERE event_id = ? AND mime LIKE 'image/%' AND IFNULL(entity, '') != 'payment_proof'").bind(eventId).first(),
    p4rRows(env, "SELECT id, number, status, signed_at FROM contracts WHERE event_id = ? ORDER BY created_at, id", eventId),
    p4rRows(env, "SELECT s.id, s.contract_id, s.signer_name, s.signed_at FROM signatures s JOIN contracts c ON c.id = s.contract_id WHERE c.event_id = ? ORDER BY s.signed_at, s.id", eventId),
    p4sReportStaff(env, eventId)
  ]);

  const finished = (c) => ["done", "inspected", "completed"].includes(c.status) || Boolean(c.signed_off_at);
  const completeRun = (s) => ["done", "completed"].includes(s.status);
  const general = checks.filter((c) => !["walkaround", "turnover"].includes(c.kind));
  const walkarounds = checks.filter((c) => c.kind === "walkaround");
  const turnovers = checks.filter((c) => c.kind === "turnover");
  const open = incidents.filter((i) => !["resolved", "closed"].includes(i.status));
  const resolved = incidents.filter((i) => ["resolved", "closed"].includes(i.status));
  const contractRows = contracts.map((c) => {
    const sigs = signatures.filter((s) => s.contract_id === c.id).map((s) => ({ signer_name: s.signer_name, signed_at: s.signed_at }));
    return {
      id: c.id, number: c.number, status: c.status,
      signature_status: c.status === "cancelled" ? "Cancelled" : c.status === "signed" || sigs.length ? "Signed" : "Awaiting signature",
      signed_at: sigs.length ? sigs[sigs.length - 1].signed_at : c.signed_at || null,
      signatures: sigs
    };
  });
  const reasons = [];
  const unfinished = checks.filter((c) => !finished(c)).length;
  if (unfinished) reasons.push(`${unfinished} checklist${unfinished === 1 ? "" : "s"} unfinished`);
  if (open.length) reasons.push(`${open.length} incident${open.length === 1 ? "" : "s"} open`);
  const signatureCount = signatures.length + checks.filter((c) => c.signed_off_at).length;
  const report = {
    timezone: "Asia/Manila",
    generated_at: isoNow(),
    event,
    status: reasons.length ? "Incomplete" : "Complete",
    incomplete_reasons: reasons,
    run_sheet: p4rSummary(steps, completeRun),
    checklists: p4rSummary(general, finished),
    walkarounds: p4rSummary(walkarounds, finished),
    turnovers: p4rSummary(turnovers, (c) => Boolean(c.signed_off_at)),
    incidents: { open_count: open.length, resolved_count: resolved.length, open, resolved },
    arrivals: p4rSummary(arrivals, (a) => Boolean(a.arrived_at)),
    photos: { count: Number(photos?.n || 0) },
    signatures: { count: signatureCount, contract_count: signatures.length, checklist_count: signatureCount - signatures.length, contracts: contractRows },
    staff: {
      total: staff.length,
      on_time: staff.filter((s) => s.attendance.status === "on_time").length,
      late: staff.filter((s) => s.attendance.status === "late").length,
      not_clocked_in: staff.filter((s) => s.attendance.status === "not_clocked_in").length,
      items: staff
    }
  };
  if (manager) {
    report.feedback = await env.DB.prepare(`SELECT f.note, f.rating, f.updated_at, u.name AS saved_by
      FROM post_event_feedback f
      LEFT JOIN users u ON u.id = COALESCE(f.updated_by,
        (SELECT a.user_id FROM audit_log a WHERE a.entity = 'post_event_feedback' AND a.entity_id = f.event_id ORDER BY a.at DESC, a.rowid DESC LIMIT 1),
        f.created_by)
      WHERE f.event_id = ?`).bind(eventId).first() || null;
  }
  if (user.role === "owner" && !operationalOnly) {
    const payments = await p4rRows(env, `SELECT id, receipt_no, kind, method, received_at,
        COALESCE(amount_cents, CAST(ROUND(amount * 100) AS INTEGER)) AS amount_cents
      FROM payments WHERE event_id = ? AND voided_at IS NULL ORDER BY received_at, created_at, id`, eventId);
    const sales = await p4rRows(env, `SELECT id, receipt_no, business_date, total_cents, cost_cents
      FROM pos_sales WHERE event_id = ? AND channel = 'event' AND voided_at IS NULL ORDER BY created_at, id`, eventId);
    const incoming = payments.filter((p) => p.kind !== "refund");
    const refunds = payments.filter((p) => p.kind === "refund");
    const add = (list, key) => list.reduce((n, r) => n + Number(r[key] || 0), 0);
    const profitResponse = await eventProfitOne(env, request, user, eventId);
    let profit = null;
    if (profitResponse.ok) {
      const { event: p } = await profitResponse.json();
      profit = {
        contract_total_cents: p4rCents(p.contract_total),
        balance_cents: p4rCents(p.balance),
        direct_expenses_cents: p4rCents(p.direct),
        labor_cents: p4rCents(p.labor),
        collected_cents: p4rCents(p.collected),
        profit_cents: p4rCents(p.margin)
      };
    }
    report.finances = {
      payments: incoming, payments_cents: add(incoming, "amount_cents"),
      refunds, refunds_cents: add(refunds, "amount_cents"),
      net_payments_cents: add(incoming, "amount_cents") - add(refunds, "amount_cents"),
      pos_sales: sales, pos_count: sales.length, pos_total_cents: add(sales, "total_cents"),
      profit
    };
  }
  return { report };
}

function p4rCsv(report) {
  const out = [];
  const add = (section, item, value = "", details = "") => out.push({ section, item, value, details });
  const e = report.event;
  add("Event", "Title", e.title || "");
  add("Event", "Client", e.client || "");
  add("Event", "Date (Manila)", e.date);
  add("Event", "Venue", e.venue || "");
  add("Event", "Guests", e.headcount ?? "");
  add("Event", "Event status", e.status);
  add("Event", "Report status", report.status, report.incomplete_reasons.join("; "));
  for (const [label, data] of [["Run sheet", report.run_sheet], ["Checklists", report.checklists], ["Walkarounds", report.walkarounds], ["Turnovers", report.turnovers]]) {
    add(label, "Completed", data.completed, `of ${data.total}`);
    for (const x of data.items) add(label, x.title, label === "Turnovers" ? (x.signed_off_at ? "signed off" : "not signed off") : x.status,
      [x.time, x.items_total !== undefined ? `${x.items_done}/${x.items_total} items` : "", x.signed_off_at ? `signed off ${x.signed_off_at} ${x.signed_off_by || ""}`.trim() : ""].filter(Boolean).join("; "));
  }
  add("Incidents", "Open", report.incidents.open_count);
  add("Incidents", "Resolved", report.incidents.resolved_count);
  for (const i of [...report.incidents.open, ...report.incidents.resolved]) add("Incidents", i.type, i.status, `${i.severity}; ${i.detail}`);
  add("Arrivals", "Arrived", report.arrivals.completed, `of ${report.arrivals.total}`);
  for (const a of report.arrivals.items) add("Arrivals", a.name, a.arrived_at ? "arrived" : "not arrived", [a.kind, a.expected_at || "", a.arrived_at || ""].join("; "));
  add("Photos", "Count", report.photos.count);
  add("Signatures", "Count", report.signatures.count);
  for (const c of report.signatures.contracts) add("Signatures", c.number, c.signature_status, c.signatures.map((s) => `${s.signer_name} ${s.signed_at}`).join("; "));
  add("Staff", "Assigned", report.staff.total, `${report.staff.on_time} on time; ${report.staff.late} late; ${report.staff.not_clocked_in} not clocked in`);
  for (const s of report.staff.items) add("Staff", s.staff_name, s.attendance.label, `${s.date}; ${s.role}; ${s.call_time}-${s.end_time}; clock-in ${s.attendance.clock_in || "none"}`);
  if (report.feedback) add("Internal feedback", "Rating", report.feedback.rating ?? "", report.feedback.note || "");
  if (report.finances) {
    const f = report.finances;
    const pesos = (c) => (Number(c || 0) / 100).toFixed(2);
    add("Finances (PHP)", "Payments", pesos(f.payments_cents), `${f.payments.length} payments`);
    add("Finances (PHP)", "Refunds", pesos(f.refunds_cents), `${f.refunds.length} refunds`);
    add("Finances (PHP)", "Net payments", pesos(f.net_payments_cents));
    for (const p of [...f.payments, ...f.refunds]) add("Finances (PHP)", p.receipt_no, pesos(p.amount_cents), `${p.kind}; ${p.received_at}`);
    add("Finances (PHP)", "POS sales", pesos(f.pos_total_cents), `${f.pos_count} sales`);
    for (const p of f.pos_sales) add("POS sales (PHP)", p.receipt_no, pesos(p.total_cents), p.business_date);
    if (f.profit) {
      add("Finances (PHP)", "Contract total", pesos(f.profit.contract_total_cents));
      add("Finances (PHP)", "Balance", pesos(f.profit.balance_cents));
      add("Finances (PHP)", "Event profit", pesos(f.profit.profit_cents));
    }
  }
  return toCsv(out, [{ key: "section", label: "Section" }, { key: "item", label: "Item" }, { key: "value", label: "Value" }, { key: "details", label: "Details" }]);
}

async function p4rFeedback(request, env, user, eventId) {
  if (!["owner", "admin"].includes(user.role)) return json({ error: "Only the Owner or Admin can save internal feedback." }, 403, request);
  if (!originAllowed(request)) return json({ error: "This request is not allowed from that page." }, 403, request);
  const event = await env.DB.prepare("SELECT id, is_sample FROM events WHERE id = ?").bind(eventId).first();
  if (!event) return json({ error: "Event not found." }, 404, request);
  const body = await readJson(request);
  if (!body || typeof body !== "object") return json({ error: "Please send the feedback." }, 400, request);
  const note = body.note ?? "";
  const rating = body.rating === "" || body.rating === undefined || body.rating === null ? null : Number(body.rating);
  if (typeof note !== "string" || note.length > 2000) return json({ error: "Please keep the feedback note to 2,000 characters." }, 400, request);
  if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) return json({ error: "Please choose a rating from 1 to 5." }, 400, request);
  const testRun = body.test_run || null;
  if (testRun !== null && (typeof testRun !== "string" || !/^p2qa-\d{13}-[a-f0-9]{4}$/.test(testRun))) return json({ error: "Invalid test marker." }, 400, request);
  const sample = user.is_sample || event.is_sample || testRun ? 1 : 0;
  const now = isoNow();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO post_event_feedback (event_id, note, rating, is_sample, created_at, created_by, updated_at, test_run, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET note = excluded.note, rating = excluded.rating, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .bind(eventId, note.trim(), rating, sample, now, user.id, now, testRun, user.id),
    auditStmt(env, user, "update", "post_event_feedback", eventId, "Internal post-event feedback saved", request, sample)
  ]);
  return json({ ok: true }, 200, request);
}

export async function handlePhase4Report(request, env, user, url) {
  const path = url.pathname;
  if (path !== "/api/post-event-report" && !path.startsWith("/api/post-event-report/")) return null;
  const noStore = (r) => { r.headers.set("Cache-Control", "no-store"); return r; };
  if (env.PREVIEW_MODE !== "1") return noStore(json({ error: "Not found." }, 404, request));
  if (!user) return noStore(json({ error: "Please sign in." }, 401, request));
  if (!["owner", "admin", "staff"].includes(user.role)) return noStore(json({ error: "You cannot open this report." }, 403, request));

  if (path === "/api/post-event-report" && request.method === "GET") {
    const events = user.role === "staff"
      ? await p4rRows(env, "SELECT DISTINCT e.id, e.date, e.title, e.status FROM events e JOIN shifts s ON s.event_id = e.id WHERE s.staff_id = ? ORDER BY e.date DESC, e.title LIMIT 200", user.id)
      : await p4rRows(env, "SELECT id, date, title, status FROM events ORDER BY date DESC, title LIMIT 200");
    return noStore(json({ events }, 200, request));
  }
  const parts = path.split("/").filter(Boolean);
  let eventId;
  try { eventId = decodeURIComponent(parts[2] || ""); } catch { return noStore(json({ error: "Event not found." }, 404, request)); }
  if (!eventId) return noStore(json({ error: "Event not found." }, 404, request));
  if (parts.length === 4 && parts[3] === "feedback" && ["PUT", "POST"].includes(request.method)) return noStore(await p4rFeedback(request, env, user, eventId));
  if (parts.length !== 3 || request.method !== "GET") return noStore(json({ error: "Not found." }, 404, request));
  const operationalOnly = url.searchParams.get("operational") === "1";
  const built = await p4rBuild(request, env, user, eventId, operationalOnly);
  if (built.response) return noStore(built.response);
  if (url.searchParams.get("format") === "csv") {
    const safe = eventId.replace(/[^A-Za-z0-9_-]/g, "_");
    return noStore(fileResponse(p4rCsv(built.report), `post-event-report-${safe}.csv`, "text/csv; charset=utf-8", request));
  }
  return noStore(json({ report: built.report }, 200, request));
}
