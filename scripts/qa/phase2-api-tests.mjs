import fs from "node:fs";
import crypto from "node:crypto";
import target, { requirePreview } from "../test-target.mjs";
requirePreview("phase2-api-tests.mjs");

const API = target.api;
const ORIGIN = target.site;
const PREVIEW_CREDENTIALS = process.env.PREVIEW_CREDENTIALS_FILE || (
  fs.existsSync(new URL("../../.sample-staff-preview", import.meta.url))
    ? new URL("../../.sample-staff-preview", import.meta.url)
    : "/workspace/migranja-portal-api/.sample-staff-preview"
);

const byEmail = {};
let lastEmail = "";
for (const line of fs.readFileSync(PREVIEW_CREDENTIALS, "utf8").split(/\r?\n/)) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { byEmail[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
const findCred = (pat) => {
  const email = Object.keys(byEmail).find((e) => pat.test(e));
  if (!email) throw new Error(`Missing preview credential matching ${pat}`);
  return { email, password: byEmail[email] };
};
const creds = {
  owner: findCred(/qa-owner|owner/i),
  admin: findCred(/ana|admin/i),
  staff1: findCred(/carlo/i),
  staff2: findCred(/liza/i)
};

async function login(role) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify(creds[role])
  });
  const d = await res.json();
  if (!res.ok) throw new Error(`login ${role} failed (${res.status}): ${JSON.stringify(d)}`);
  return d;
}

async function req(token, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Origin: ORIGIN,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("json") ? await res.json().catch(() => ({})) : await res.text();
  return { status: res.status, data, ct };
}

const uuid = () => crypto.randomUUID();
const run = `p2qa-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const results = [];
async function test(id, fn) {
  try {
    await fn();
    results.push({ id, ok: true });
    console.log(`PASS  ${id}`);
  } catch (err) {
    results.push({ id, ok: false, error: String(err && err.message || err) });
    console.error(`FAIL  ${id}: ${err && err.message || err}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const [uOwner, uAdmin, uStaff1, uStaff2] = await Promise.all([
  login("owner"), login("admin"), login("staff1"), login("staff2")
]);
const tOwner = uOwner.token, tAdmin = uAdmin.token, tStaff1 = uStaff1.token, tStaff2 = uStaff2.token;

const devA = `${run}-ipadA`;
const devB = `${run}-ipadB`;
const devC = `${run}-ipadC`;
let itemA, itemB, itemExpo, invExpo, shiftA, shiftB, eventId, createdSaleIds = [];

// Find an existing sample event for event-channel sales
const evRes = await req(tOwner, "GET", "/api/events");
eventId = (evRes.data.events || []).find((e) => e.status !== "Cancelled" && !String(e.id).startsWith("p2qa-1798689451"))?.id;

await test("B1 Sample data & catalog present", async () => {
  const cat = await req(tOwner, "GET", "/api/pos/catalog");
  assert(cat.status === 200 && (cat.data.items || []).some((i) => i.is_sample === 1), "sample POS catalog missing");
  const sch = await req(tOwner, "GET", "/api/payment-schedules");
  assert(sch.status === 200 && (sch.data.installments || []).some((i) => i.is_sample === 1), "sample payment schedule missing");
});

await test("B2 Centavo precision & invalid input rejection", async () => {
  const r1 = await req(tOwner, "POST", "/api/pos/catalog", { uuid: uuid(), name: `${run} Item 10.10`, category: "food", price: "10.10", cost: "3.00", test_run: run });
  const r2 = await req(tOwner, "POST", "/api/pos/catalog", { uuid: uuid(), name: `${run} Item 0.05`, category: "expo", price: "0.05", cost: "0.01", test_run: run });
  assert(r1.status === 201 && r1.data.item.price_cents === 1010, "item 10.10");
  assert(r2.status === 201 && r2.data.item.price_cents === 5, "item 0.05");
  itemA = r1.data.item; itemB = r2.data.item;

  const bad1 = await req(tOwner, "POST", "/api/pos/catalog", { uuid: uuid(), name: "Bad", category: "food", price: "1.001", test_run: run });
  const bad2 = await req(tOwner, "POST", "/api/pos/catalog", { uuid: uuid(), name: "Bad2", category: "food", price: "-5.00", test_run: run });
  assert(bad1.status === 400 && bad2.status === 400, "reject 3 decimals & negative");

  const sh = await req(tOwner, "POST", "/api/pos/shifts/open", { uuid: uuid(), device_id: devA, opening: "1000.00", test_run: run });
  assert(sh.status === 201, "open shiftA");
  shiftA = sh.data.shift;

  const s = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "walk-in",
    lines: [{ item_id: itemA.id, qty: 3 }, { item_id: itemB.id, qty: 1 }],
    payment: { method: "cash", tendered: "40.00" }, test_run: run
  });
  assert(s.status === 201 && s.data.sale.total_cents === 3035 && s.data.sale.payment.change_cents === 965, `expected 3035 got ${JSON.stringify(s.data)}`);
  createdSaleIds.push(s.data.sale.id);

  // 10% discount on ₱0.05 rounds half-up to 1 centavo
  const sd = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "walk-in",
    lines: [{ item_id: itemB.id, qty: 1 }],
    discount: { type: "percent", percent: "10", reason: "Half-up rounding test" },
    payment: { method: "cash", tendered: "0.05" }, test_run: run
  });
  assert(sd.status === 201 && sd.data.sale.discount_cents === 1 && sd.data.sale.total_cents === 4, `rounding failed: ${JSON.stringify(sd.data)}`);
  createdSaleIds.push(sd.data.sale.id);

  // Discount above subtotal rejected
  const sOver = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "walk-in",
    lines: [{ item_id: itemB.id, qty: 1 }],
    discount: { type: "fixed", amount: "1.00", reason: "Too big" },
    payment: { method: "cash", tendered: "1.00" }, test_run: run
  });
  assert(sOver.status === 400, "discount > subtotal must fail");
});

await test("B3 Server-side pricing & receipt immutability", async () => {
  const manip = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "expo",
    lines: [{ item_id: itemA.id, qty: 1, price_cents: 100 }],
    payment: { method: "cash", tendered: "100.00" }, test_run: run
  });
  assert(manip.status === 409, `manipulated price must be rejected, got ${manip.status}`);

  const beforeId = createdSaleIds[0];
  const upd = await req(tOwner, "PATCH", `/api/pos/catalog/${itemA.id}`, { uuid: uuid(), price: "15.00", test_run: run });
  assert(upd.status === 200 && upd.data.item.price_cents === 1500, "catalog price update");
  itemA = upd.data.item;

  const earlier = await req(tOwner, "GET", `/api/pos/sales/${beforeId}`);
  assert(earlier.status === 200 && earlier.data.sale.total_cents === 3035 && earlier.data.sale.lines[0].price_cents === 1010, "earlier receipt must not change");
});

await test("B4 Twenty sales across methods & channels + insufficient cash rejected", async () => {
  const methods = ["cash", "gcash", "card", "bank"];
  const channels = ["event", "expo", "walk-in"];
  for (let i = 0; i < 20; i++) {
    const m = methods[i % 4];
    const ch = channels[i % 3];
    const res = await req(tOwner, "POST", "/api/pos/sales", {
      uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: ch,
      ...(ch === "event" ? { event_id: eventId } : {}),
      lines: [{ item_id: itemA.id, qty: 1 }],
      payment: m === "cash" ? { method: "cash", tendered: "20.00" } : { method: m, reference: `REF-${i}` },
      test_run: run
    });
    assert(res.status === 201 && res.data.sale.total_cents === 1500 && res.data.sale.payment.method === m && res.data.sale.channel === ch, `sale ${i} failed: ${JSON.stringify(res.data)}`);
    if (m === "cash") assert(res.data.sale.payment.change_cents === 500, "cash change 500");
    createdSaleIds.push(res.data.sale.id);
  }
  const shortCash = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "walk-in",
    lines: [{ item_id: itemA.id, qty: 1 }],
    payment: { method: "cash", tendered: "5.00" }, test_run: run
  });
  assert(shortCash.status === 400, "insufficient cash rejected");
});

await test("B5 Discounts (Owner/Admin ok, Staff 403)", async () => {
  const shS = await req(tStaff1, "POST", "/api/pos/shifts/open", { uuid: uuid(), device_id: devB, opening: "500.00", test_run: run });
  assert(shS.status === 201, "staff1 open shift");
  shiftB = shS.data.shift;

  const sDisc = await req(tStaff1, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devB, shift_id: shiftB.id, channel: "expo",
    lines: [{ item_id: itemA.id, qty: 1 }],
    discount: { type: "fixed", amount: "1.00", reason: "Staff attempt" },
    payment: { method: "cash", tendered: "20.00" }, test_run: run
  });
  assert(sDisc.status === 403, `staff discount must be 403, got ${sDisc.status}`);
});

await test("B6 Idempotent checkout (6 parallel identical -> 1 sale; different payload -> 409)", async () => {
  const u = uuid();
  const body = {
    uuid: u, device_id: devB, shift_id: shiftB.id, channel: "expo",
    lines: [{ item_id: itemA.id, qty: 2 }],
    payment: { method: "gcash", reference: "IDEM-1" }, test_run: run
  };
  const outs = await Promise.all(Array.from({ length: 6 }, () => req(tStaff1, "POST", "/api/pos/sales", body)));
  const ids = new Set(outs.filter((o) => o.status === 200 || o.status === 201).map((o) => o.data.sale.id));
  assert(ids.size === 1 && outs.every((o) => o.status === 200 || o.status === 201), `parallel idempotency failed: ${JSON.stringify(outs.map((o) => o.status))}`);

  const diff = await req(tStaff1, "POST", "/api/pos/sales", { ...body, lines: [{ item_id: itemA.id, qty: 3 }] });
  assert(diff.status === 409, `different payload same UUID must be 409, got ${diff.status}`);
});

await test("B8 Atomic failure leaves no partial records", async () => {
  const before = (await req(tOwner, "GET", "/api/pos/sales")).data.sales.length;
  const fail = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "expo",
    lines: [{ item_id: itemA.id, qty: 1 }],
    payment: { method: "cash", tendered: "20.00" },
    simulate_failure: true, test_run: run
  });
  assert(fail.status === 500, `expected 500 simulated failure, got ${fail.status}`);
  const after = (await req(tOwner, "GET", "/api/pos/sales")).data.sales.length;
  assert(before === after, "no partial sale committed on failure");
});

await test("B9 Concurrent receipt numbering across 2 iPads, reprint & separate OR series", async () => {
  const [rA, rB] = await Promise.all([
    req(tOwner, "POST", "/api/pos/sales", { uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "expo", lines: [{ item_id: itemB.id, qty: 1 }], payment: { method: "cash", tendered: "1.00" }, test_run: run }),
    req(tStaff1, "POST", "/api/pos/sales", { uuid: uuid(), device_id: devB, shift_id: shiftB.id, channel: "expo", lines: [{ item_id: itemB.id, qty: 1 }], payment: { method: "cash", tendered: "1.00" }, test_run: run })
  ]);
  assert(rA.status === 201 && rB.status === 201, "both concurrent sales succeeded");
  assert(rA.data.sale.receipt_no !== rB.data.sale.receipt_no, "receipt numbers unique");
  assert(/^MG-POS-S-\d{4,}$/.test(rA.data.sale.receipt_no) && /^MG-POS-S-\d{4,}$/.test(rB.data.sale.receipt_no), "preview series format");
  const rep = await req(tOwner, "GET", `/api/pos/sales/${rA.data.sale.id}/receipt?reprint=1`);
  assert(rep.status === 200 && rep.data.receipt.receipt_no === rA.data.sale.receipt_no && rep.data.receipt.reprint === true, "reprint keeps number");
});

await test("B11 Offline catalog price change preserved & flagged for Owner review", async () => {
  const oldVersion = itemA.version_id;
  const oldPrice = itemA.price_cents;
  const upd = await req(tOwner, "PATCH", `/api/pos/catalog/${itemA.id}`, { uuid: uuid(), price: "18.00", test_run: run });
  assert(upd.status === 200, "update price");
  itemA = upd.data.item;

  const off = await req(tStaff1, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devB, shift_id: shiftB.id, channel: "expo", offline: true, local_ref: "LOCAL-PRICE1",
    client_created_at: new Date(Date.now() - 60000).toISOString(),
    lines: [{ item_id: itemA.id, version_id: oldVersion, qty: 1 }],
    payment: { method: "cash", tendered: "20.00" }, test_run: run
  });
  assert(off.status === 201 && off.data.sale.total_cents === oldPrice, "offline sale kept old catalog price");
  const revs = await req(tOwner, "GET", "/api/pos/reviews?kind=price_changed&status=open");
  assert(revs.data.reviews.some((r) => r.entity_id === off.data.sale.id), "price_changed review created");
});

await test("B12 31-day-old offline sale kept for Owner review (never silently dropped)", async () => {
  const oldDate = new Date(Date.now() - 31 * 86400000).toISOString();
  const res = await req(tStaff1, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devB, shift_id: shiftB.id, channel: "expo", offline: true, local_ref: "LOCAL-OLD31",
    client_created_at: oldDate,
    lines: [{ item_id: itemB.id, qty: 1 }],
    payment: { method: "cash", tendered: "1.00" }, test_run: run
  });
  assert(res.status === 201 && res.data.status === "review" && res.data.review_id, `expected review status, got ${JSON.stringify(res.data)}`);
  const revs = await req(tOwner, "GET", "/api/pos/reviews?kind=old_offline_sale&status=open");
  assert(revs.data.reviews.some((r) => r.id === res.data.review_id), "31-day sale visible in Owner reviews");
});

await test("B13 & B30 Voids, concurrent void, no DELETE, no line voids, re-ring new receipt", async () => {
  const targetSale = createdSaleIds[0];
  const del = await req(tOwner, "DELETE", `/api/pos/sales/${targetSale}`);
  assert(del.status === 405, "DELETE sale forbidden");
  const lineVoid = await req(tOwner, "POST", `/api/pos/sales/${targetSale}/void`, { uuid: uuid(), line_id: "x", reason: "partial", test_run: run });
  assert(lineVoid.status === 400 && lineVoid.data.code === "line_void_unsupported", "line void rejected");
  const noReason = await req(tOwner, "POST", `/api/pos/sales/${targetSale}/void`, { uuid: uuid(), reason: "", test_run: run });
  assert(noReason.status === 400, "missing reason 400");
  const staffVoid = await req(tStaff1, "POST", `/api/pos/sales/${targetSale}/void`, { uuid: uuid(), reason: "nope", test_run: run });
  assert(staffVoid.status === 403, "staff void 403");

  const [v1, v2] = await Promise.all([
    req(tOwner, "POST", `/api/pos/sales/${targetSale}/void`, { uuid: uuid(), reason: "Customer return", test_run: run }),
    req(tOwner, "POST", `/api/pos/sales/${targetSale}/void`, { uuid: uuid(), reason: "Customer return", test_run: run })
  ]);
  const okCount = [v1, v2].filter((v) => v.status === 200).length;
  const conflictCount = [v1, v2].filter((v) => v.status === 409).length;
  assert(okCount === 1 && conflictCount === 1, `concurrent void should yield 1 ok + 1 409, got ${v1.status}/${v2.status}`);

  // Re-ring replacement sale gets new receipt number
  const orig = (await req(tOwner, "GET", `/api/pos/sales/${targetSale}`)).data.sale;
  const rering = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "walk-in", replaces_sale_id: targetSale,
    lines: [{ item_id: itemB.id, qty: 1 }],
    payment: { method: "cash", tendered: "1.00" }, test_run: run
  });
  assert(rering.status === 201 && rering.data.sale.receipt_no !== orig.receipt_no && rering.data.sale.replaces_sale_id === targetSale, "re-ring got new receipt");
});

await test("B14 Cash close math, variance note required, idempotent close", async () => {
  const shC = (await req(tAdmin, "POST", "/api/pos/shifts/open", { uuid: uuid(), device_id: devC, opening: "1000.00", test_run: run })).data.shift;
  const it350 = (await req(tOwner, "POST", "/api/pos/catalog", { uuid: uuid(), name: `${run} Tray 350.25`, category: "food", price: "350.25", cost: "100.00", test_run: run })).data.item;
  const it500 = (await req(tOwner, "POST", "/api/pos/catalog", { uuid: uuid(), name: `${run} Pack 500`, category: "expo", price: "500.00", cost: "150.00", test_run: run })).data.item;

  await req(tAdmin, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devC, shift_id: shC.id, channel: "expo",
    lines: [{ item_id: it350.id, qty: 1 }], payment: { method: "cash", tendered: "500.00" }, test_run: run
  });
  const gSale = await req(tAdmin, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devC, shift_id: shC.id, channel: "expo",
    lines: [{ item_id: it500.id, qty: 1 }], payment: { method: "gcash", reference: "GC-500" }, test_run: run
  });

  // Missing variance note rejected
  const badClose = await req(tAdmin, "POST", `/api/pos/shifts/${shC.id}/close`, { uuid: uuid(), device_id: devC, counted: "1340.25", test_run: run });
  assert(badClose.status === 400, "variance note required");

  // Unsynced warning blocks close (B15 part 2)
  const unsyncedClose = await req(tAdmin, "POST", `/api/pos/shifts/${shC.id}/close`, { uuid: uuid(), device_id: devC, counted: "1340.25", note: "Short 10", pending_count: 2, test_run: run });
  assert(unsyncedClose.status === 409 && unsyncedClose.data.code === "unsynced_sales", "unsynced sales block close");

  const closeUuid = uuid();
  const goodClose = await req(tAdmin, "POST", `/api/pos/shifts/${shC.id}/close`, { uuid: closeUuid, device_id: devC, counted: "1340.25", note: "Short 10 PHP", test_run: run });
  assert(goodClose.status === 200 && goodClose.data.shift.expected_cents === 135025 && goodClose.data.shift.variance_cents === -1000 && goodClose.data.shift.closed_by, `close math failed: ${JSON.stringify(goodClose.data)}`);

  const repeatClose = await req(tAdmin, "POST", `/api/pos/shifts/${shC.id}/close`, { uuid: closeUuid, device_id: devC, counted: "1340.25", note: "Short 10 PHP", test_run: run });
  assert(repeatClose.status === 200 && repeatClose.data.deduped === true, "idempotent close");

  // B15: Void sale from closed shift reverses in current open shift (shiftA), closed shift unchanged
  const vClosed = await req(tOwner, "POST", `/api/pos/sales/${gSale.data.sale.id}/void`, { uuid: uuid(), shift_id: shiftA.id, reason: "Late void", test_run: run });
  assert(vClosed.status === 200, "void from closed shift recorded in open shiftA");
  const shCAfter = (await req(tOwner, "GET", `/api/pos/shifts/${shC.id}`)).data.shift;
  assert(shCAfter.expected_cents === 135025 && shCAfter.variance_cents === -1000, "closed shift figures unchanged");
  const shAAfter = (await req(tOwner, "GET", `/api/pos/shifts/${shiftA.id}`)).data.shift;
  assert(shAAfter.methods.gcash.reversed_cents >= 50000, "reversal appears in current open shift");
});

await test("B31 Shared iPad shift rule (one open shift per iPad)", async () => {
  const blocked = await req(tStaff2, "POST", "/api/pos/shifts/open", { uuid: uuid(), device_id: devB, opening: "500.00", test_run: run });
  assert(blocked.status === 409, "second cashier blocked on shared iPad");
  const shBNow = (await req(tStaff1, "GET", `/api/pos/shifts/${shiftB.id}`)).data.shift;
  const clB = await req(tStaff1, "POST", `/api/pos/shifts/${shiftB.id}/close`, { uuid: uuid(), device_id: devB, counted_cents: shBNow.expected_cents, test_run: run });
  assert(clB.status === 200, "first cashier closed shift");
  const open2 = await req(tStaff2, "POST", "/api/pos/shifts/open", { uuid: uuid(), device_id: devB, opening: "500.00", test_run: run });
  assert(open2.status === 201, "second cashier can now open shift");
  await req(tStaff2, "POST", `/api/pos/shifts/${open2.data.shift.id}/close`, { uuid: uuid(), device_id: devB, counted: "500.00", test_run: run });
});

await test("B18 & B18b Negative stock at expo + Stock count approval preserving intervening sales", async () => {
  const inv = await req(tOwner, "POST", "/api/inventory/items", { name: `${run} Expo Bottle`, category: "Consumables", unit: "pc", qty_on_hand: 0, reorder_level: 5, unit_cost: 20 });
  assert(inv.status === 201, "create zero-stock inventory item");
  invExpo = inv.data.item;
  const pItem = await req(tOwner, "POST", "/api/pos/catalog", { uuid: uuid(), name: `${run} Bottle Sale`, category: "expo", price: "60.00", cost: "20.00", inventory_item_id: invExpo.id, test_run: run });
  itemExpo = pItem.data.item;

  // Sell from 0 -> -2
  const s1 = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "expo",
    lines: [{ item_id: itemExpo.id, qty: 2 }], payment: { method: "cash", tendered: "120.00" }, test_run: run
  });
  assert(s1.status === 201, "expo sale at 0 stock allowed");
  // Repeat while already negative (-2 -> -3)
  const s2 = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "expo",
    lines: [{ item_id: itemExpo.id, qty: 1 }], payment: { method: "cash", tendered: "60.00" }, test_run: run
  });
  assert(s2.status === 201, "expo sale below 0 allowed");
  const revs = await req(tOwner, "GET", "/api/pos/reviews?kind=negative_stock&status=open");
  assert(revs.data.reviews.filter((r) => r.entity_id === invExpo.id).length >= 2, "negative stock flagged for Owner");

  // Stock count submitted with snapshot expected_qty = -3, counted_qty = 10 (variance +13).
  const sc = await req(tStaff1, "POST", "/api/stock-counts", {
    uuid: uuid(), notes: `${run} count`, offline: true,
    lines: [{ inventory_item_id: invExpo.id, expected_qty: -3, counted_qty: 10 }], test_run: run
  });
  assert(sc.status === 201 && sc.data.count.status === "submitted", "stock count submitted");

  // Intervening sale of 2 units BEFORE approval -> ledger becomes -5
  await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "expo",
    lines: [{ item_id: itemExpo.id, qty: 2 }], payment: { method: "cash", tendered: "120.00" }, test_run: run
  });

  // Staff cannot approve
  const stApp = await req(tStaff1, "POST", `/api/stock-counts/${sc.data.count.id}/approve`, { uuid: uuid(), test_run: run });
  assert(stApp.status === 403, "staff approve 403");

  // Admin approves -> adds +13 to -5 = 8 (preserving the intervening sale of 2!)
  const adApp = await req(tAdmin, "POST", `/api/stock-counts/${sc.data.count.id}/approve`, { uuid: uuid(), note: "Approved", test_run: run });
  assert(adApp.status === 200 && adApp.data.count.status === "approved" && !JSON.stringify(adApp.data).includes("cost_impact"), "admin approved without seeing cost");
  const invAfter = (await req(tOwner, "GET", "/api/inventory/items")).data.items.find((i) => i.id === invExpo.id);
  assert(invAfter.qty_on_hand === 8, `expected final qty 8 preserving intervening sale, got ${invAfter.qty_on_hand}`);
});

await test("B7, B16, B17 Event payment schedules, idempotency, concurrent overpayment block, overdue & void", async () => {
  const ctr = (await req(tOwner, "POST", "/api/contracts", { client_name: `${run} Sched Client`, total: 10000, deposit_due: 5000, status: "signed" })).data.contract;
  const today = (await req(tOwner, "GET", "/api/pos/reports/summary")).data.to;
  const yest = new Date(Date.parse(today + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);

  const sch = await req(tOwner, "POST", "/api/payment-schedules", {
    uuid: uuid(), contract_id: ctr.id, test_run: run,
    installments: [
      { kind: "deposit", amount: "5000.00", due_date: yest },
      { kind: "progress", amount: "2500.00", due_date: today },
      { kind: "balance", amount: "2500.00", due_date: today }
    ]
  });
  assert(sch.status === 201 && sch.data.installments.length === 3, "schedule created");
  const [dep, prog] = sch.data.installments;

  // Due today is NOT overdue; due yesterday IS overdue
  const ov = await req(tOwner, "GET", "/api/payment-schedules/overdue");
  assert(ov.data.overdue.some((i) => i.id === dep.id) && !ov.data.overdue.some((i) => i.id === prog.id), "Manila overdue boundary");

  // Idempotent event payment retry
  const payUuid = uuid();
  const payBody = { uuid: payUuid, contract_id: ctr.id, amount: "3000.00", method: "bank", allocations: [{ schedule_id: dep.id, amount: "3000.00" }], test_run: run };
  const p1 = await req(tOwner, "POST", "/api/payment-schedules/payments", payBody);
  const p1Retry = await req(tOwner, "POST", "/api/payment-schedules/payments", payBody);
  assert(p1.status === 201 && p1Retry.status === 200 && p1Retry.data.deduped === true && p1.data.payment.id === p1Retry.data.payment.id, "idempotent event payment");

  // Two simultaneous payments that together exceed balance cannot both succeed
  const [c1, c2] = await Promise.all([
    req(tOwner, "POST", "/api/payment-schedules/payments", { uuid: uuid(), contract_id: ctr.id, amount: "6000.00", method: "bank", test_run: run }),
    req(tOwner, "POST", "/api/payment-schedules/payments", { uuid: uuid(), contract_id: ctr.id, amount: "6000.00", method: "bank", test_run: run })
  ]);
  assert([c1, c2].filter((x) => x.status === 201).length === 1 && [c1, c2].filter((x) => x.status === 409).length === 1, `concurrent overpayment should allow 1 and block 1, got ${c1.status}/${c2.status}`);

  // Void allocated payment restores installment & overdue list
  const vp = await req(tOwner, "POST", `/api/payment-schedules/payments/${p1.data.payment.id}/void`, { uuid: uuid(), reason: "Check bounced", test_run: run });
  assert(vp.status === 200 && vp.data.payment.voided_at, "void event payment");
  const ovAfter = await req(tOwner, "GET", "/api/payment-schedules/overdue");
  assert(ovAfter.data.overdue.some((i) => i.id === dep.id && i.paid_cents === 0), "installment restored to unpaid & overdue");
});

await test("B19, B20, B21, B22, B23 Financial integration, reconciliation, Owner-only reports, role leaks, Admin quotes", async () => {
  const sum = (await req(tOwner, "GET", "/api/pos/reports/summary")).data;
  const pnl = (await req(tOwner, "GET", "/api/accounting/pnl")).data;
  const cf = (await req(tOwner, "GET", "/api/accounting/cashflow")).data;
  const ep = (await req(tOwner, "GET", "/api/accounting/event-profit")).data;
  assert(pnl.pos_cents === sum.totals.net_cents, `P&L pos_cents (${pnl.pos_cents}) != POS summary (${sum.totals.net_cents})`);
  assert(cf.pos.net_cents === sum.totals.net_cents, `Cashflow pos (${cf.pos.net_cents}) != POS summary (${sum.totals.net_cents})`);
  assert(ep.pos_non_event && typeof ep.pos_non_event.expo_cents === "number", "event profit separates expo/walk-in");

  const rec = (await req(tOwner, "GET", "/api/pos/reports/reconciliation")).data;
  assert(rec.balanced === true, `reconciliation mismatch: ${JSON.stringify(rec.differences)}`);

  // Admin uncapped discount & Owner discounts report
  const shAd = (await req(tAdmin, "POST", "/api/pos/shifts/open", { uuid: uuid(), device_id: devC, opening: "200.00", test_run: run })).data.shift;
  const bigDisc = await req(tAdmin, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devC, shift_id: shAd.id, channel: "expo",
    lines: [{ item_id: itemA.id, qty: 2 }],
    discount: { type: "fixed", amount: "36.00", reason: "100% comp VIP" },
    payment: { method: "cash", tendered: "0.00" }, test_run: run
  });
  assert(bigDisc.status === 201 && bigDisc.data.sale.total_cents === 0 && bigDisc.data.sale.discount_cents === 3600, "Admin uncapped discount up to subtotal");
  const discRep = (await req(tOwner, "GET", "/api/pos/reports/discounts")).data;
  assert(discRep.discounts.some((d) => d.receipt_no === bigDisc.data.sale.receipt_no && d.discount_reason === "100% comp VIP" && d.discount_by_name), "discounts report lists actor, reason, amount");
  await req(tAdmin, "POST", `/api/pos/shifts/${shAd.id}/close`, { uuid: uuid(), device_id: devC, counted: "200.00", test_run: run });

  // Role leaks (B22): Admin & Staff never see cost_cents or margin; cannot read another cashier's sale by ID
  const staffSaleRead = await req(tStaff1, "GET", `/api/pos/sales/${createdSaleIds[0]}`);
  assert(staffSaleRead.status === 404, "staff cannot read Owner's sale by ID");
  const adminBoot = await req(tAdmin, "GET", `/api/pos/bootstrap?device_id=${devC}`);
  assert(!JSON.stringify(adminBoot.data).includes("cost_cents") && !JSON.stringify(adminBoot.data).includes("margin"), "no cost/margin leak in Admin bootstrap");

  // B23: Admin still has full quote access while Finances is 403
  const qRes = await req(tAdmin, "GET", "/api/quotes");
  const finRes = await req(tAdmin, "GET", "/api/finances");
  assert(qRes.status === 200 && (qRes.data.quotes || []).length > 0 && finRes.status === 403, "Admin quotes ok, Finances 403");
});

await test("B24 Audit entries recorded & immutable", async () => {
  const aud = await req(tOwner, "GET", "/api/audit?limit=100");
  assert(aud.status === 200, "owner audit read");
  const actions = new Set((aud.data.entries || []).map((e) => e.action));
  for (const a of ["phase2.catalog_create", "phase2.sale", "phase2.discount", "phase2.sale_void", "phase2.shift_open", "phase2.shift_close", "phase2.stock_count_approve", "phase2.event_payment"]) {
    assert(actions.has(a), `missing audit action ${a}`);
  }
  const delAud = await req(tOwner, "DELETE", "/api/audit");
  assert(delAud.status === 404 || delAud.status === 405, "audit cannot be deleted");
});

await test("B25 Lost iPad revocation immediately kills sessions & rejects sync", async () => {
  const lostLogin = await login("staff2");
  const lostDev = `${run}-lost`;
  const boot = await req(lostLogin.token, "POST", "/api/pos/bootstrap", { device_id: lostDev, device_name: "Lost Expo iPad", pending_count: 1, test_run: run });
  assert(boot.status === 200, "lost iPad registered");
  const rev = await req(tOwner, "POST", `/api/pos/devices/${lostDev}/revoke`, { uuid: uuid(), reason: "Stolen at expo", test_run: run });
  assert(rev.status === 200 && rev.data.device.revoked_at, "Owner revoked lost iPad");
  const after = await req(lostLogin.token, "GET", `/api/pos/bootstrap?device_id=${lostDev}`);
  assert(after.status === 401, "revoked session immediately fails");
  const syncAttempt = await req(tStaff2, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: lostDev, shift_id: shiftA.id, channel: "expo", offline: true,
    lines: [{ item_id: itemB.id, qty: 1 }], payment: { method: "cash", tendered: "1.00" }, test_run: run
  });
  assert(syncAttempt.status === 403 && syncAttempt.data.code === "device_revoked", "sync while revoked rejected");
});

await test("B29 Phase 1 private photos unchanged (d1_preview)", async () => {
  const devs = await req(tOwner, "GET", "/api/devices");
  assert(devs.status === 200 && devs.data.storage_backend === "d1_preview", `expected d1_preview, got ${devs.data.storage_backend}`);
});

await test("B32 Server time in Asia/Manila & future offline client_created_at clamped", async () => {
  const future = new Date(Date.now() + 7 * 86400000).toISOString();
  const s = await req(tOwner, "POST", "/api/pos/sales", {
    uuid: uuid(), device_id: devA, shift_id: shiftA.id, channel: "walk-in", offline: true, local_ref: "LOCAL-CLOCK",
    client_created_at: future,
    lines: [{ item_id: itemB.id, qty: 1 }], payment: { method: "cash", tendered: "1.00" }, test_run: run
  });
  assert(s.status === 201, "clock test sale");
  assert(Date.parse(s.data.sale.client_order_at) <= Date.parse(s.data.server_time), "future client_order_at clamped to server_time");
  assert(/\+08:00$/.test(s.data.sale.created_at_manila), "receipt timestamp in Asia/Manila");
});

// Close shiftA cleanly
const shAFinal = (await req(tOwner, "GET", `/api/pos/shifts/${shiftA.id}`)).data.shift;
await req(tOwner, "POST", `/api/pos/shifts/${shiftA.id}/close`, { uuid: uuid(), device_id: devA, counted_cents: shAFinal.expected_cents, test_run: run });

const passed = results.filter((r) => r.ok).length;
console.log(`\nPHASE 2 API SUITE: ${passed}/${results.length} passed (test_run=${run})`);
if (passed !== results.length) process.exit(1);
