import { requirePreview } from "../test-target.mjs";
requirePreview("phase4-d1-export.mjs");
// Prints a Cloudflare connector script that reads the records used by the oversight test.
// The script is read-only and is fixed to the preview database.
const tables = {
  leads: "id,status,created_at,is_sample",
  events: "id,date,title,client,status,created_at,is_sample",
  payments: "id,kind,amount,amount_cents,received_at,voided_at,is_sample",
  pos_sales: "id,total_cents,business_date,voided_at,is_sample",
  payment_schedule: "id,event_id,contract_id,due_date,amount,amount_cents,is_sample",
  phase2_schedule: "id,paid_cents",
  contracts: "id,number,client_name,event_id,event_date,status,is_sample",
  signatures: "id,contract_id",
  incidents: "id,event_id,status,detail,created_at,is_sample",
  checklists: "id,event_id,title,kind,phase,status,signed_off_at,is_sample",
  inventory_items: "id,qty_on_hand,reorder_level,is_sample",
  inventory_moves: "id,item_id,kind,qty,signed_qty",
  attendance: "id,staff_id,date,is_sample"
};
const statements = Object.entries(tables).map(([t, c]) => ({ sql: `SELECT ${c} FROM ${t}` }));
statements.push({ sql: "SELECT value FROM app_settings WHERE key = 'demo_mode'" });
console.log(`async () => {
 const names=${JSON.stringify([...Object.keys(tables), "settings"])};
 const r=await cloudflare.request({method:"POST",path:"/accounts/af45fd02cca93e389ba413f60638ebb9/d1/database/0511bc3e-ed3b-433d-a48f-afb18f34e681/query",body:{batch:${JSON.stringify(statements)}}});
 if(!r.success)throw new Error(JSON.stringify(r.errors));
 return {database:"preview",captured_at:new Date().toISOString(),tables:Object.fromEntries(names.map((n,i)=>[n,r.result[i].results]))};
}`);
