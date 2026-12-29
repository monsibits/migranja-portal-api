// Conservative cleanup: retain a POS shift and every related financial record together.
// data[table] contains rows with __rid; selected[table] is a Set of row ids marked for deletion.
export function preserveWholePosData(data, selected, references = () => [], never = new Set()) {
  const retained = [];
  const rows = (t) => data[t] || [];
  const key = (t) => t === "attachment_blobs" ? "attachment_id" : t === "event_details" ? "event_id" : "id";
  const isDeleted = (t, r) => Boolean(selected[t]?.has(r.__rid));
  const index = {};
  for (const t of Object.keys(data)) index[t] = new Map(rows(t).map((r) => [r[key(t)], r]));

  // Union-find groups connect sales, their children, shifts and later-shift reversals.
  const parent = new Map();
  const nodeKey = (t, r) => `${t}:${r.__rid}`;
  const nodes = new Map();
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x);
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(x) !== root) { const next = parent.get(x); parent.set(x, root); x = next; }
    return root;
  };
  const union = (a, b) => { if (a && b) parent.set(find(a), find(b)); };
  const get = (t, id) => {
    if (id == null) return null;
    const r = index[t]?.get(id);
    return r ? nodeKey(t, r) : null;
  };
  const posTables = ["pos_shifts", "pos_sales", "pos_sale_lines", "pos_payments", "pos_void_requests", "pos_ledger", "pos_reviews"];
  for (const t of posTables) for (const r of rows(t)) nodes.set(nodeKey(t, r), { t, r });
  for (const t of posTables) for (const r of rows(t)) {
    const me = nodeKey(t, r);
    if (t !== "pos_shifts") union(me, get("pos_shifts", r.shift_id));
    if (["pos_sale_lines", "pos_payments", "pos_void_requests"].includes(t)) union(me, get("pos_sales", r.sale_id));
    if (t === "pos_ledger" && r.source_type === "pos_sale") union(me, get("pos_sales", r.source_id));
    if (t === "pos_sales") union(me, get("pos_sales", r.replaces_sale_id));
    if (t === "pos_reviews" && !r.shift_id) {
      union(me, get("pos_sales", r.entity_id));
      union(me, get("pos_sale_lines", r.entity_id));
    }
  }
  for (const r of rows("inventory_moves")) {
    for (const [prefix, t] of [["p2v-", "pos_sale_lines"], ["p2-", "pos_sale_lines"], ["sc-", "stock_count_lines"]]) {
      if (typeof r.id === "string" && r.id.startsWith(prefix)) {
        const target = get(t, r.id.slice(prefix.length));
        if (target) {
          const me = nodeKey("inventory_moves", r);
          nodes.set(me, { t: "inventory_moves", r });
          union(me, target);
        }
        break;
      }
    }
  }
  const groups = new Map();
  for (const [k, v] of nodes) {
    const root = find(k);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(v);
  }
  const keep = (t, r, reason) => {
    if (!isDeleted(t, r)) return false;
    selected[t].delete(r.__rid);
    retained.push({ table: t, id: r[key(t)], reason });
    return true;
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const group of groups.values()) {
      if (group.some(({ t, r }) => !isDeleted(t, r))) {
        for (const { t, r } of group) {
          if (keep(t, r, "retained together with its POS shift or sale")) changed = true;
        }
      }
    }
    for (const t of Object.keys(data)) {
      if (never.has(t)) continue;
      for (const r of rows(t)) {
        if (isDeleted(t, r)) continue;
        for (const [p, value] of references(t, r)) {
          const parentRow = index[p]?.get(value);
          if (parentRow && keep(p, parentRow, `retained ${t} ${r[key(t)]} refers to it`)) changed = true;
        }
      }
    }
    for (const t of ["phase2_allocations", "pos_ledger"]) for (const r of rows(t)) {
      const payment = t === "phase2_allocations" ? r.payment_id : r.source_type === "event_payment" ? r.source_id : null;
      const p = payment != null ? index.payments?.get(payment) : null;
      if (p && !isDeleted("payments", p) && keep(t, r, "event payment retained")) changed = true;
    }
    for (const r of rows("phase2_allocations")) {
      const schedule = index.payment_schedule?.get(r.schedule_id);
      if (schedule && !isDeleted("payment_schedule", schedule) && keep("phase2_allocations", r, "payment schedule retained")) changed = true;
    }
    for (const t of ["phase2_schedule", "phase2_payment_meta"]) for (const r of rows(t)) {
      const schedule = index.payment_schedule?.get(t === "phase2_schedule" ? r.id : r.schedule_id);
      if (schedule && !isDeleted("payment_schedule", schedule) && keep(t, r, "payment schedule retained")) changed = true;
    }
    for (const r of rows("phase2_idempotency")) {
      for (const t of ["pos_items", "pos_sales", "pos_shifts", "payments", "stock_counts"]) {
        const result = index[t]?.get(r.result_id);
        if (result && !isDeleted(t, result) && keep("phase2_idempotency", r, "result retained")) changed = true;
      }
    }
  }
  return retained;
}

export function assertWholePosData(data, selected) {
  const check = Object.fromEntries(Object.entries(selected).map(([t, s]) => [t, new Set(s)]));
  const changed = preserveWholePosData(data, check, () => [], new Set());
  if (changed.length) throw new Error(`Cleanup would split POS records: ${changed[0].table} ${changed[0].id}`);
}
