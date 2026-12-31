import { requirePreview } from "../test-target.mjs";
requirePreview("phase4-report-d1-export.mjs");
// Read-only preview export for the independent post-event report check.
import fs from "node:fs";
const file = process.env.P4R_FIXTURE || "/workspace/migranja-v2/phase4-slice2/report-records.json";
const { event_id: eventId } = JSON.parse(fs.readFileSync(file, "utf8"));
const queries = {
  events: "SELECT id, date, title, status, fee, contract_total FROM events WHERE id = ?",
  run_sheet_steps: "SELECT id, status FROM run_sheet_steps WHERE event_id = ?",
  checklists: "SELECT id, kind, phase, status, signed_off_at FROM checklists WHERE event_id = ?",
  checklist_items: "SELECT id, checklist_id, done FROM checklist_items WHERE checklist_id IN (SELECT id FROM checklists WHERE event_id = ?)",
  incidents: "SELECT id, status FROM incidents WHERE event_id = ?",
  event_arrivals: "SELECT id, arrived_at FROM event_arrivals WHERE event_id = ?",
  attachments: "SELECT id, mime FROM attachments WHERE event_id = ?",
  contracts: "SELECT id, status, signed_at FROM contracts WHERE event_id = ?",
  signatures: "SELECT id, contract_id FROM signatures WHERE contract_id IN (SELECT id FROM contracts WHERE event_id = ?)",
  shifts: "SELECT id, staff_id, date, start FROM shifts WHERE event_id = ?",
  attendance: "SELECT id, staff_id, date, time_in FROM attendance WHERE date IN (SELECT date FROM shifts WHERE event_id = ?)",
  payments: "SELECT id, kind, amount, amount_cents, voided_at FROM payments WHERE event_id = ?",
  pos_sales: "SELECT id, channel, total_cents, cost_cents, voided_at FROM pos_sales WHERE event_id = ?",
  expenses: "SELECT id, amount, voided_at FROM expenses WHERE event_id = ?",
  labor: "SELECT s.id, IFNULL(p.daily_rate, IFNULL(p.rate, 0)) AS labor FROM shifts s LEFT JOIN staff_profiles p ON p.user_id = s.staff_id WHERE s.event_id = ?",
  feedback: "SELECT event_id FROM post_event_feedback WHERE event_id = ?",
  contract_versions: "SELECT id FROM contract_versions WHERE contract_id IN (SELECT id FROM contracts WHERE event_id = ?)"
};
console.log(`async () => {
 const names=${JSON.stringify(Object.keys(queries))};
 const batch=${JSON.stringify(Object.values(queries).map((sql) => ({ sql, params: [eventId] })))};
 const r=await cloudflare.request({method:"POST",path:"/accounts/af45fd02cca93e389ba413f60638ebb9/d1/database/0511bc3e-ed3b-433d-a48f-afb18f34e681/query",body:{batch}});
 if(!r.success)throw new Error(JSON.stringify(r.errors));
 return {database:"preview",event_id:${JSON.stringify(eventId)},tables:Object.fromEntries(names.map((n,i)=>[n,r.result[i].results]))};
}`);
