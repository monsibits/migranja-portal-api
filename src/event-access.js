// Shared event access rules for Staff.
// Staff can open an event only when they are assigned to it in the shifts table.
// Owner and Admin are not limited by assignment.

export function staffOnly(user) {
  return Boolean(user && user.role === "staff");
}

export async function staffAssignedEventIds(env, user) {
  if (!staffOnly(user)) return null;
  const rows = (await env.DB.prepare(
    "SELECT DISTINCT event_id FROM shifts WHERE staff_id = ? AND event_id IS NOT NULL"
  ).bind(user.id).all()).results || [];
  return new Set(rows.map((r) => r.event_id));
}

export async function canAccessEvent(env, user, eventId) {
  if (!staffOnly(user)) return true;
  if (!eventId) return false;
  return Boolean(await env.DB.prepare(
    "SELECT id FROM shifts WHERE staff_id = ? AND event_id = ? LIMIT 1"
  ).bind(user.id, eventId).first());
}

export const NOT_ASSIGNED = "You can only open events you are assigned to.";

// Payment proofs are Owner-only. They are never part of event photos.
export const NOT_PAYMENT_PROOF = "IFNULL(a.entity, '') != 'payment_proof'";
export function isPaymentProof(att) {
  return Boolean(att && att.entity === "payment_proof");
}
