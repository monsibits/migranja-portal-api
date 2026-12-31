import { getDemoMode, json, todayISO } from "./index.js";

// Phase 4 slice 1: Owner oversight dashboard. Preview only, Owner only.
// Weeks run Monday to Sunday in Asia/Manila. Timestamps are stored in UTC, so
// created_at values are shifted by 8 hours before taking their Manila date.

const P4_BUILD_COMMIT = "development";

function p4ValidDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

function p4AddDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekOf(day) {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  const start = p4AddDays(day, -((dow + 6) % 7));
  return { start, end: p4AddDays(start, 6) };
}

const manilaDate = (col) => `date(${col}, '+8 hours')`;
const p4Pesos = (cents) => Math.round(Number(cents || 0)) / 100;

async function p4Rows(env, sql, ...args) {
  const r = await env.DB.prepare(sql).bind(...args).all();
  return r.results || [];
}

async function oversight(request, env, user, url) {
  if (env.PREVIEW_MODE !== "1") return json({ error: "Not found." }, 404, request);
  if (!user || user.role !== "owner") return json({ error: "Only the Owner can open the oversight dashboard." }, 403, request);
  const today = todayISO();
  const asked = url.searchParams.get("week") || today;
  if (!p4ValidDay(asked)) {
    return json({ error: "Choose a valid week." }, 400, request);
  }
  const { start, end } = weekOf(asked);
  const demo = await getDemoMode(env, request);
  const sample = (alias = "") => demo ? "1=1" : `IFNULL(${alias ? `${alias}.` : ""}is_sample, 0) = 0`;
  const inWeek = (col) => `${col} >= '${start}' AND ${col} <= '${end}'`;

  const [inq] = await p4Rows(env, `SELECT COUNT(*) AS n FROM leads WHERE ${sample()} AND ${inWeek(manilaDate("created_at"))}`);
  const [book] = await p4Rows(env, `SELECT COUNT(*) AS n FROM events WHERE ${sample()} AND status != 'Cancelled' AND ${inWeek(manilaDate("created_at"))}`);
  const [won] = await p4Rows(env, `SELECT COUNT(*) AS n FROM leads WHERE ${sample()} AND status = 'won' AND ${inWeek(manilaDate("created_at"))}`);
  const [pay] = await p4Rows(env, `SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -1 ELSE 1 END * COALESCE(amount_cents, CAST(ROUND(amount * 100) AS INTEGER))), 0) AS c
    FROM payments WHERE ${sample()} AND voided_at IS NULL AND ${inWeek("substr(received_at, 1, 10)")}`);
  const [pos] = await p4Rows(env, `SELECT COALESCE(SUM(total_cents), 0) AS c, COUNT(*) AS n FROM pos_sales WHERE ${sample()} AND voided_at IS NULL AND ${inWeek("business_date")}`);

  const installments = await p4Rows(env, `SELECT s.id, s.event_id, s.contract_id, s.kind, s.due_date,
      COALESCE(s.event_id, ct.event_id) AS event_id,
      MAX(0, COALESCE(s.amount_cents, s.amount * 100) - COALESCE(x.paid_cents, 0)) AS remaining_cents,
      COALESCE(ct.client_name, e.client, e.title, '') AS client_name, ct.number AS contract_number, e.id AS event_exists
    FROM payment_schedule s
    LEFT JOIN phase2_schedule x ON x.id = s.id
    LEFT JOIN contracts ct ON ct.id = s.contract_id
    LEFT JOIN events e ON e.id = COALESCE(s.event_id, ct.event_id)
    WHERE ${sample("s")} AND (ct.id IS NULL OR ct.status != 'cancelled') AND (e.id IS NULL OR e.status != 'Cancelled')
    ORDER BY s.due_date, s.created_at`);
  const unpaid = installments.filter((r) => Number(r.remaining_cents) > 0);
  const overdue = unpaid.filter((r) => r.due_date && r.due_date < today);
  const sum = (list) => list.reduce((a, r) => a + Number(r.remaining_cents || 0), 0);

  const upcoming = await p4Rows(env, `SELECT id, date, title, client, venue, status FROM events
    WHERE ${sample()} AND status != 'Cancelled' AND date >= ? AND date <= ? ORDER BY date, title`, today > start ? today : start, end);
  const [upcomingCount] = await p4Rows(env, `SELECT COUNT(*) AS n FROM events WHERE ${sample()} AND status != 'Cancelled' AND date >= ?`, today);

  const unsigned = await p4Rows(env, `SELECT c.id, c.number, c.client_name, c.status, COALESCE(e.date, c.event_date) AS event_date, c.event_id
    FROM contracts c LEFT JOIN events e ON e.id = c.event_id
    WHERE ${sample("c")} AND c.status NOT IN ('signed', 'cancelled')
      AND NOT EXISTS (SELECT 1 FROM signatures s WHERE s.contract_id = c.id)
      AND (COALESCE(e.date, c.event_date) >= ? OR (${inWeek("COALESCE(e.date, c.event_date)")}))
    ORDER BY event_date, c.number`, today);
  const unsignedWeek = unsigned.filter((c) => c.event_date && c.event_date >= start && c.event_date <= end);

  const incidents = await p4Rows(env, `SELECT i.id, i.event_id, i.type, i.severity, i.detail, i.status, i.created_at, e.title AS event_title, e.date AS event_date
    FROM incidents i LEFT JOIN events e ON e.id = i.event_id
    WHERE ${sample("i")} AND ${inWeek(manilaDate("i.created_at"))} ORDER BY i.created_at DESC`);
  const openIncidents = await p4Rows(env, `SELECT i.id, i.event_id, i.type, i.severity, i.detail, i.created_at, e.title AS event_title, e.date AS event_date
    FROM incidents i LEFT JOIN events e ON e.id = i.event_id
    WHERE ${sample("i")} AND i.status = 'open' ORDER BY i.created_at DESC`);

  const lists = await p4Rows(env, `SELECT c.id, c.event_id, COALESCE(c.phase, c.kind) AS phase, c.title, c.status, c.due, c.signed_off_at, e.date AS event_date, e.title AS event_title
    FROM checklists c JOIN events e ON e.id = c.event_id
    WHERE ${sample("c")} AND ${inWeek("e.date")} AND e.status != 'Cancelled'`);
  const done = (c) => c.status === "done" || c.status === "inspected" || Boolean(c.signed_off_at);
  const general = lists.filter((c) => !["walkaround", "turnover"].includes(c.phase || ""));
  const walk = lists.filter((c) => c.phase === "walkaround");
  const turnover = lists.filter((c) => c.phase === "turnover");
  const missed = await p4Rows(env, `SELECT c.id, c.event_id, COALESCE(c.phase, c.kind) AS phase, c.title, c.status, e.date AS event_date, e.title AS event_title
    FROM checklists c JOIN events e ON e.id = c.event_id
    WHERE ${sample("c")} AND e.date < ? AND e.status != 'Cancelled'
      AND c.status NOT IN ('done', 'inspected') AND c.signed_off_at IS NULL
    ORDER BY e.date DESC, c.title`, today);

  const low = await p4Rows(env, `SELECT v.item_id, v.name, v.unit, v.reorder_level, v.qty_on_hand AS on_hand FROM v_stock_on_hand v
    JOIN inventory_items i ON i.id = v.item_id WHERE ${sample("i")} AND v.reorder_level > 0 AND v.qty_on_hand <= v.reorder_level ORDER BY v.name`);
  const [att] = await p4Rows(env, `SELECT COUNT(*) AS n, COUNT(DISTINCT staff_id) AS staff FROM attendance WHERE ${sample()} AND ${inWeek("date")}`);

  const inquiries = Number(inq.n || 0);
  const kpis = [
    { id: "inquiries", label: "Inquiries", value: inquiries, unit: "count", definition: "Leads created during the week (Manila date)." },
    { id: "bookings", label: "Bookings", value: Number(book.n || 0), unit: "count", definition: "Events created during the week, not counting cancelled events." },
    { id: "conversion", label: "Conversion", value: inquiries ? Math.round((Number(won.n || 0) / inquiries) * 1000) / 10 : null, unit: "percent", numerator: Number(won.n || 0), definition: "Leads created during the week that are now Won, divided by inquiries." },
    { id: "revenue", label: "Revenue collected", value: p4Pesos(Number(pay.c || 0) + Number(pos.c || 0)), unit: "money", event_payments: p4Pesos(pay.c), pos_sales: p4Pesos(pos.c), definition: "Event payments received during the week, minus refunds, plus POS sales dated in the week. Voided records are excluded." },
    { id: "unpaid", label: "Unpaid", value: p4Pesos(sum(unpaid)), unit: "money", count: unpaid.length, definition: "Remaining amount on all unpaid payment schedule items, as of today, excluding cancelled contracts and events." },
    { id: "overdue", label: "Overdue", value: p4Pesos(sum(overdue)), unit: "money", count: overdue.length, definition: "Remaining amount on unpaid payment schedule items with a due date before today (Manila)." },
    { id: "upcoming_events", label: "Upcoming events", value: upcoming.length, unit: "count", definition: "Events in the selected week dated today or later, not counting cancelled events." },
    { id: "awaiting_signature", label: "Contracts awaiting signature", value: unsignedWeek.length, unit: "count", definition: "Contracts for events in the selected week that are not signed or cancelled and have no e-signature." },
    { id: "incidents", label: "Event-day incidents", value: incidents.length, unit: "count", definition: "Incidents reported during the week (Manila date)." },
    { id: "checklists", label: "Checklist completion", value: general.length ? Math.round((general.filter(done).length / general.length) * 1000) / 10 : null, unit: "percent", completed: general.filter(done).length, total: general.length, definition: "Completed or inspected checklists, excluding walkarounds and turnovers, for events in the selected week." },
    { id: "walkarounds", label: "Walkaround completion", value: walk.length ? Math.round((walk.filter(done).length / walk.length) * 1000) / 10 : null, unit: "percent", completed: walk.filter(done).length, total: walk.length, definition: "Completed or inspected walkaround checklists for events in the selected week." },
    { id: "turnovers", label: "Turnover sign-offs", value: turnover.filter((c) => c.signed_off_at).length, unit: "count", total: turnover.length, definition: "Turnover checklists signed off for events in the selected week." },
    { id: "pos_sales", label: "POS sales", value: p4Pesos(pos.c), unit: "money", count: Number(pos.n || 0), definition: "POS sales dated in the week, excluding voided sales." },
    { id: "low_stock", label: "Low stock", value: low.length, unit: "count", definition: "Inventory items at or below their reorder level, as of now. Items with a reorder level of 0 are not tracked." },
    { id: "attendance", label: "Staff attendance", value: Number(att.n || 0), unit: "count", staff: Number(att.staff || 0), definition: "Attendance clock-in records dated in the week." }
  ];

  const contractLink = (id) => `#/sales?tab=contracts&contract=${encodeURIComponent(id)}`;
  const exceptions = {
    overdue_payments: overdue.map((r) => ({
      id: r.id, label: `${r.client_name || "Client"}${r.contract_number ? ` · ${r.contract_number}` : ""} · ${r.kind}`, due_date: r.due_date,
      amount: p4Pesos(r.remaining_cents),
      event_id: r.event_id,
      href: r.event_id && r.event_exists ? `#/events?sheet=${encodeURIComponent(r.event_id)}&payment=${encodeURIComponent(r.id)}`
        : r.contract_id ? `${contractLink(r.contract_id)}&payment=${encodeURIComponent(r.id)}` : `#/sales?tab=payments&payment=${encodeURIComponent(r.id)}`
    })),
    open_incidents: openIncidents.map((r) => ({
      id: r.id, label: `${r.event_title || "Event"} · ${r.type}${r.detail ? ` · ${String(r.detail).slice(0, 80)}` : ""}`, event_date: r.event_date,
      href: `#/event-mode?event=${encodeURIComponent(r.event_id)}&section=incidents&incident=${encodeURIComponent(r.id)}`
    })),
    missed_checklists: missed.map((r) => ({
      id: r.id, label: `${r.event_title || "Event"} · ${r.title || r.phase || "Checklist"}`, event_date: r.event_date,
      href: ["walkaround", "turnover"].includes(r.phase)
        ? `#/event-mode?event=${encodeURIComponent(r.event_id)}&section=${r.phase}&checklist=${encodeURIComponent(r.id)}`
        : `#/housekeeping?tab=jobs&checklist=${encodeURIComponent(r.id)}`
    })),
    unsigned_contracts: unsigned.filter((r) => r.event_date >= today).map((r) => ({
      id: r.id, label: `${r.number} · ${r.client_name || "Client"}`, event_date: r.event_date, href: contractLink(r.id)
    }))
  };

  return json({
    today, timezone: "Asia/Manila", week: { start, end, previous: p4AddDays(start, -7), next: p4AddDays(start, 7) },
    includes_sample: Boolean(demo), kpis, upcoming_events: upcoming, exceptions,
    upcoming_total: Number(upcomingCount.n || 0),
    deployment: {
      source_commit: env.DEPLOY_COMMIT || P4_BUILD_COMMIT,
      version_id: env.CF_VERSION_METADATA ? env.CF_VERSION_METADATA.id : null
    }
  }, 200, request);
}

export async function handlePhase4(request, env, user, url) {
  if (url.pathname === "/api/oversight" && request.method === "GET") {
    const response = await oversight(request, env, user, url);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
  if (url.pathname === "/api/oversight") return json({ error: "Not found." }, 405, request);
  return null;
}
