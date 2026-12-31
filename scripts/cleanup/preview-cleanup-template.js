async () => {
// Conservative cleanup: retain a POS shift and every related financial record together.
// data[table] contains rows with __rid; selected[table] is a Set of row ids marked for deletion.
function preserveWholePosData(data, selected, references = () => [], never = new Set()) {
  const retained = [];
  const rows = (t) => data[t] || [];
  const key = (t) => t === "attachment_blobs" ? "attachment_id" : t === "event_details" || t === "post_event_feedback" ? "event_id" : "id";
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

function assertWholePosData(data, selected) {
  const check = Object.fromEntries(Object.entries(selected).map(([t, s]) => [t, new Set(s)]));
  const changed = preserveWholePosData(data, check, () => [], new Set());
  if (changed.length) throw new Error(`Cleanup would split POS records: ${changed[0].table} ${changed[0].id}`);
}

const dryRun = true;
const approved = null;
const known = __KNOWN__;
const db='/accounts/af45fd02cca93e389ba413f60638ebb9/d1/database/0511bc3e-ed3b-433d-a48f-afb18f34e681/query';
const exec=async(sql,params=[])=>{
 const r=await cloudflare.request({method:'POST',path:db,body:{sql,params}});
 if(!r.success)throw new Error(JSON.stringify(r.errors));
 return r.result[0];
};
const q=async(sql,params=[])=>(await exec(sql,params)).results;
const meta=await q("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name");
const tables=meta.map(r=>r.name);
const never=new Set(['audit_log','devices','sessions','users','pos_devices','pos_device_sessions','pos_counters','d1_migrations','app_settings','setup_tokens','export_tokens','rate_limits','staff_profiles']);
const skip=new Set(['sessions','setup_tokens','export_tokens','rate_limits','d1_migrations']);
const data={},cols={},fks={};
const loadTables=tables.filter(t=>!skip.has(t));
async function batchRead(statements){
 const r=await cloudflare.request({method:'POST',path:db,body:{batch:statements.map(sql=>({sql}))}});
 if(!r.success)throw new Error(JSON.stringify(r.errors));
 return r.result.map(x=>x.results);
}
const schemas=await batchRead(loadTables.flatMap(t=>[`PRAGMA table_info("${t}")`,`PRAGMA foreign_key_list("${t}")`]));
loadTables.forEach((t,i)=>{cols[t]=schemas[2*i].map(c=>c.name);fks[t]=schemas[2*i+1];});
const contents=await batchRead(loadTables.map(t=>{
 const readable=cols[t].filter(c=>!/password|token|secret|salt/i.test(c)&&!(t==='signature_documents'&&c==='signature_png')&&!(t==='attachment_blobs'&&c==='data_base64'));
 return `SELECT rowid AS __rid,${readable.map(c=>`"${c}"`).join(',')} FROM "${t}"`;
}));
loadTables.forEach((t,i)=>data[t]=contents[i]);
const key=t=>t==='attachment_blobs'?'attachment_id':t==='signature_documents'?'signature_id':t==='payment_proof_files'?'proof_id':t==='lead_followups'?'lead_id':t==='contract_cancellations'?'contract_id':t==='event_details'||t==='post_event_feedback'?'event_id':t==='staff_profiles'?'user_id':'id';
const ident=(t,r)=>r[key(t)];
const selected=Object.fromEntries(Object.keys(data).map(t=>[t,new Set()]));
const add=(t,r)=>{if(!never.has(t)&&selected[t])selected[t].add(r.__rid);};
const rows=t=>data[t]||[];
const sel=t=>rows(t).filter(r=>selected[t].has(r.__rid));
const ids=t=>new Set(sel(t).map(r=>ident(t,r)));
// Only runs recorded by this round belong to this cleanup. QA may use the same marker format.
const allowedRuns=new Set(known.runs);
const allowedBrowsers=new Set(known.browsers);
const marker={test(v){return /^p2qa-\d{13}-[a-f0-9]{4}$/.test(v)&&allowedRuns.has(v);}};
const legacy={test(v){const m=String(v).match(/^(p2qa-\d{13}-[a-f0-9]{4})(?: |$)/);return Boolean(m&&allowedRuns.has(m[1]));}};
const browser={test(v){return /^qa-p2-browser-\d{13}$/.test(v)&&allowedBrowsers.has(v);}};
const protectedRe=/QA-RACE|QA-ROLE|QA bad time|QA2|Kiya|<script|onerror\s*=|<img|javascript:/i;
const uncertain=[];

for(const t of Object.keys(data)){
 if(never.has(t)||!cols[t].includes('test_run'))continue;
 for(const r of rows(t))if(marker.test(r.test_run||'')&&r.is_sample===1)add(t,r);
}

// Browser tests used dedicated device identifiers.
for(const t of ['pos_shifts','pos_sales'])for(const r of rows(t)){
 if(!r.test_run&&r.is_sample===1&&browser.test(r.device_id||''))add(t,r);
}

for(const r of rows('quotes'))if(known.quotes[r.id]&&known.quotes[r.id]===r.client_name)add('quotes',r);
for(const r of rows('hk_templates'))if(known.templates[r.id]&&known.templates[r.id]===r.name)add('hk_templates',r);

const adminUser=rows('users').find(u=>u.id===known.adminId&&u.role==='admin');
const owner=rows('users').find(u=>u.email==='qa-owner@sample.invalid');
for(const e of rows('events')){
 if(!known.events[e.id]||known.events[e.id]!==e.title)continue;
 const regular=/^SAMPLE · Automated regression (today|tomorrow) \d{13}-[a-f0-9]{4}$/.test(e.title)&&e.client==='SAMPLE · Automated regression client';
 const admin=/^SAMPLE · p2qa-\d{13}-[a-f0-9]{4} admin event$/.test(e.title)&&legacy.test(e.client||'')&&adminUser&&e.created_by===adminUser.id;
 if(admin){add('events',e);continue;}
 const accounting=/^SAMPLE · p2qa-\d{13}-[a-f0-9]{4} accounting$/.test(e.title)&&legacy.test(e.client||'');
 if((regular||accounting)&&owner&&e.created_by===owner.id)add('events',e);
 else uncertain.push({table:'events',id:e.id,reason:'fixture markers did not all match'});
}
for(const qt of sel('quotes'))for(const e of rows('events')){
 if(e.quote_id===qt.id&&e.title===qt.client_name+' event')add('events',e);
}

for(const r of rows('contracts')){
 if(r.is_sample===1&&legacy.test(r.client_name||''))add('contracts',r);
 else if(ids('quotes').has(r.quote_id)&&(!r.event_id||ids('events').has(r.event_id)))add('contracts',r);
}
for(const r of rows('inventory_items'))if(r.is_sample===1&&legacy.test(r.name||''))add('inventory_items',r);

// Kiya Phase 4 slice 1 run p2qa-1798651045358-b5a4. Only the ids recorded in her state.json,
// and only when the row still carries that run or the "SAMPLE Kiya P4 b5a4" name.
// The regression walkaround is included only by its recorded id, on the shared seed event.
const kiyaP4Run='p2qa-1798651045358-b5a4';
const kiyaP4Ids={
 leads:['de163772-0a5d-42b2-b2ac-dcbe9bbee375','a548d5ca-8f00-4540-8f1c-1955861c7ee2'],
 events:['a6630c55-8263-468e-8870-99d7c83a0255'],
 contracts:['fb37b720-7595-498f-8f62-fc69368a2163','f40a814b-fd1d-4229-aedb-2585d8a41c68'],
 payments:['0852264c-f867-42f5-9dbf-27a6c4bbc4da','39f3a5be-a8c8-4e73-b9a5-5772527ab0d0','a8e756d4-3426-4077-901d-527c8513f95e','2ef0a056-6126-4bde-85d9-c6be187178f1','483da27f-2974-42b1-a253-eb891e2ec834'],
 incidents:['58a1edaf-2ee4-4bc5-ae7e-69796ba953bf'],
 checklists:['7f8752e8-b0e1-4a4b-8ed4-20c3f700497a','24cede1e-4f99-4ce4-9710-dd97c21049a9','9b16fc6b-300e-4392-81d6-b23aa0f80ac1','c2ea0f5d-ebdf-402f-ad3b-60722182e064'],
 inventory_items:['93916147-7c29-484c-9682-4738899e04b6'],
 pos_sales:['43eb42e7-40fa-451c-b8f3-4715cd99a012'],
 pos_shifts:['c72a95ac-8369-43fc-94f1-4f3f9218bab4'],
 client_links:['43b96381-4787-482d-8862-4814702ff0fa'],
 payment_schedule:['efc31391-4acb-4adf-bc51-9f81df1fcaed','08610b2c-cad4-4281-a96d-0906fab43baa']
};
const kiyaP4On=known.removeKiyaP4Run===kiyaP4Run;
const kiyaP4Rows=new Set();
const kiyaP4Mark=(t,r)=>{add(t,r);kiyaP4Rows.add(t+':'+r.__rid);};
if(kiyaP4On){
 const named=r=>/SAMPLE Kiya P4 b5a4/.test(JSON.stringify(r))||r.test_run===kiyaP4Run||r.notes===kiyaP4Run;
 for(const [t,list] of Object.entries(kiyaP4Ids)){
  for(const r of rows(t)){
   if(!list.includes(r.id))continue;
   const regression=t==='checklists'&&r.id==='c2ea0f5d-ebdf-402f-ad3b-60722182e064'&&r.event_id==='evt-em-today';
   const eventOk=t!=='events'||(r.is_sample===0&&r.title==='SAMPLE Kiya P4 b5a4'&&r.client==='SAMPLE Kiya P4 b5a4');
   const sampleOk=t==='events'||r.is_sample===1;
   const scheduleOk=t==='payment_schedule'&&r.is_sample===1&&kiyaP4Ids.contracts.includes(r.contract_id);
   if(regression||scheduleOk||(eventOk&&sampleOk&&(named(r)||t==='client_links'&&r.test_run===kiyaP4Run)))kiyaP4Mark(t,r);
   else uncertain.push({table:t,id:r.id,reason:'Kiya Phase 4 markers did not all match'});
  }
 }
 const kid=(t)=>new Set(rows(t).filter(r=>kiyaP4Rows.has(t+':'+r.__rid)).map(r=>ident(t,r)));
 const KE=kid('events'),KC=kid('contracts'),KL=kid('checklists'),KI=kid('inventory_items'),KS=kid('pos_sales'),KH=kid('pos_shifts'),KP=kid('payments'),KSC=kid('payment_schedule');
 for(const r of rows('checklist_items'))if(KL.has(r.checklist_id)&&r.is_sample===1)kiyaP4Mark('checklist_items',r);
 for(const r of rows('contract_versions'))if(KC.has(r.contract_id)&&r.is_sample===1)kiyaP4Mark('contract_versions',r);
 for(const r of rows('contract_cancellations'))if(KC.has(r.contract_id)&&r.is_sample===1)kiyaP4Mark('contract_cancellations',r);
 for(const r of rows('phase2_schedule'))if(KSC.has(r.id)&&r.is_sample===1&&r.test_run===kiyaP4Run)kiyaP4Mark('phase2_schedule',r);
 for(const r of rows('inventory_moves'))if(KI.has(r.item_id)&&r.is_sample===1)kiyaP4Mark('inventory_moves',r);
 for(const t of ['pos_sale_lines','pos_payments'])for(const r of rows(t))if(KS.has(r.sale_id)&&r.is_sample===1&&r.test_run===kiyaP4Run)kiyaP4Mark(t,r);
 for(const r of rows('pos_ledger'))if(r.is_sample===1&&r.test_run===kiyaP4Run&&((r.source_type==='pos_sale'&&KS.has(r.source_id))||KH.has(r.shift_id)))kiyaP4Mark('pos_ledger',r);
 for(const r of rows('phase2_idempotency'))if(r.is_sample===1&&r.test_run===kiyaP4Run)kiyaP4Mark('phase2_idempotency',r);
 for(const r of rows('sync_ops'))if(r.is_sample===1&&(KL.has(r.entity_id)||KE.has(r.entity_id)))kiyaP4Mark('sync_ops',r);
 for(const r of rows('event_details'))if(KE.has(r.event_id))kiyaP4Mark('event_details',r);
 for(const r of rows('phase2_allocations'))if((KSC.has(r.schedule_id)||KP.has(r.payment_id))&&r.is_sample===1)kiyaP4Mark('phase2_allocations',r);
}

// Directly seeded Phase 4 sample rows: recorded ids, sample flag and run marker must agree.
for(const [t,list] of Object.entries(known.phase4||{})){
 if(!['events','leads','contracts','payments','payment_schedule','phase2_schedule','pos_shifts','pos_sales','incidents','checklists','inventory_items','attendance'].includes(t))throw new Error('Unexpected Phase 4 cleanup table '+t);
 const wanted=new Set(list);
 for(const r of rows(t)){
  if(!wanted.has(r.id))continue;
  const m=String(r.id||'').match(/^(p2qa-\d{13}-[a-f0-9]{4})-/);
  if(r.is_sample===1&&m&&allowedRuns.has(m[1])&&(!r.test_run||r.test_run===m[1]))add(t,r);
  else uncertain.push({table:t,id:r.id,reason:'Phase 4 fixture markers did not all match'});
 }
}

// Recorded Phase 4 follow-up and slice 2 fixtures. Only exact recorded ids on sample rows are removed.
const slice2Tables=new Set(['events','shifts','leave_requests','attendance','inventory_items','run_sheet_steps','checklists','checklist_items','incidents','event_arrivals','attachments','contracts','signatures','payments','pos_sales','post_event_feedback','contract_versions']);
for(const [t,list] of Object.entries(known.slice2||{})){
 if(!slice2Tables.has(t)||never.has(t))throw new Error('Unexpected slice 2 cleanup table '+t);
 const wanted=new Set(list);
 for(const r of rows(t)){
  if(!wanted.has(ident(t,r)))continue;
  const runText=[r.id,r.title,r.client,r.name,r.reason,r.notes,r.client_name,r.test_run,r.event_id,r.checklist_id,r.contract_id].filter(v=>typeof v==='string').join(' ');
  const runs=(runText.match(/p2qa-\d{13}-[a-f0-9]{4}/g)||[]);
  const specialAttendance=t==='attendance'&&/^p4s-attendance-carlo-\d{4}-\d{2}-\d{2}$/.test(r.id)&&r.id===known.slice2Attendance;
  const contractVersion=t==='contract_versions'&&(known.slice2.contracts||[]).includes(r.contract_id);
  if(r.is_sample===1&&(runs.some(run=>allowedRuns.has(run))||specialAttendance||contractVersion))add(t,r);
  else uncertain.push({table:t,id:ident(t,r),reason:'slice 2 fixture markers did not all match'});
 }
}
{
 const recordedEvents=new Set(known.slice2?.events||[]);
 for(const r of rows('post_event_feedback'))if(recordedEvents.has(r.event_id)&&ids('events').has(r.event_id)&&r.is_sample===1)add('post_event_feedback',r);
 for(const r of rows('inventory_moves'))if((known.slice2?.inventory_items||[]).includes(r.item_id)&&ids('inventory_items').has(r.item_id)&&r.is_sample===1)add('inventory_moves',r);
 for(const r of rows('shifts'))if(recordedEvents.has(r.event_id)&&ids('events').has(r.event_id)&&r.is_sample===1)add('shifts',r);
}

const p2payments=new Set(sel('phase2_payment_meta').map(r=>r.id));
for(const l of sel('pos_ledger'))if(l.source_type==='event_payment')p2payments.add(l.source_id);
for(const r of rows('payments')){
 const contracts=ids('contracts'),events=ids('events'),quotes=ids('quotes');
 const consistent=(!r.event_id||events.has(r.event_id)||sel('contracts').some(c=>c.id===r.contract_id&&c.event_id===r.event_id))&&(!r.contract_id||contracts.has(r.contract_id));
 const direct=r.is_sample===1&&(legacy.test(r.client_name||'')||marker.test(r.notes||'')||p2payments.has(r.id));
 const quoted=quotes.has(r.quote_id)&&(!r.event_id||events.has(r.event_id));
 if((direct&&consistent)||quoted)add('payments',r);
 else if(direct||events.has(r.event_id)||contracts.has(r.contract_id))uncertain.push({table:'payments',id:r.id,reason:'payment links were not all test records'});
}
for(const r of rows('expenses'))if(r.is_sample===1&&marker.test(r.notes||'')&&r.payee===r.notes&&ids('events').has(r.event_id))add('expenses',r);

const E=ids('events'),Q=ids('quotes'),C=ids('contracts');
for(const t of ['checklists','run_sheet_steps','incidents','event_arrivals','event_details'])for(const r of rows(t))if(E.has(r.event_id))add(t,r);
for(const r of rows('checklist_items'))if(ids('checklists').has(r.checklist_id))add('checklist_items',r);
for(const r of rows('quote_lines'))if(Q.has(r.quote_id))add('quote_lines',r);
for(const r of rows('payment_schedule'))if(E.has(r.event_id)||C.has(r.contract_id)||ids('phase2_schedule').has(r.id))add('payment_schedule',r);
for(const r of rows('hk_template_items'))if(ids('hk_templates').has(r.template_id))add('hk_template_items',r);

for(const r of rows('pos_sale_lines'))if(!r.test_run&&r.is_sample===1&&ids('pos_sales').has(r.sale_id))add('pos_sale_lines',r);
for(const t of ['pos_payments','pos_void_requests'])for(const r of rows(t))if(!r.test_run&&r.is_sample===1&&ids('pos_sales').has(r.sale_id))add(t,r);
for(const r of rows('pos_ledger'))if(!r.test_run&&r.is_sample===1&&((r.source_type==='pos_sale'&&ids('pos_sales').has(r.source_id))||(r.source_type==='event_payment'&&ids('payments').has(r.source_id))))add('pos_ledger',r);
for(const r of rows('pos_reviews'))if(!r.test_run&&r.is_sample===1&&browser.test(r.device_id||'')&&(!r.shift_id||ids('pos_shifts').has(r.shift_id)))add('pos_reviews',r);
const browserIds=new Set();
for(const t of ['pos_shifts','pos_sales','pos_sale_lines','pos_payments','pos_void_requests'])for(const r of sel(t))if(!r.test_run)browserIds.add(r.id);
for(const r of rows('pos_devices'))if(browser.test(r.id))browserIds.add(r.id);
for(const r of rows('phase2_idempotency'))if(!r.test_run&&r.is_sample===1&&browserIds.has(r.result_id))add('phase2_idempotency',r);

const moves=new Set();
for(const r of sel('pos_sale_lines')){moves.add('p2-'+r.id);moves.add('p2v-'+r.id);}
for(const r of sel('stock_count_lines'))moves.add('sc-'+r.id);
for(const r of rows('inventory_moves'))if(r.is_sample===1&&moves.has(r.id)&&ids('inventory_items').has(r.item_id))add('inventory_moves',r);

const targets={
 event:E,checklist:ids('checklists'),checklist_item:ids('checklist_items'),
 run_sheet_step:ids('run_sheet_steps'),incident:ids('incidents'),arrival:ids('event_arrivals')
};
for(const a of rows('attachments')){
 const linked=Boolean(targets[a.entity]&&targets[a.entity].has(a.entity_id));
 if(E.has(a.event_id)&&linked)add('attachments',a);
 else if(E.has(a.event_id)||linked)uncertain.push({table:'attachments',id:a.id,reason:'event and target do not both match test fixtures'});
}
for(const r of rows('attachment_blobs'))if(ids('attachments').has(r.attachment_id))add('attachment_blobs',r);

const entityIds=new Set(['checklists','checklist_items','run_sheet_steps','incidents','event_arrivals','attachments'].flatMap(t=>[...ids(t)]));
const childUuids=new Set(['checklists','checklist_items','run_sheet_steps','incidents','event_arrivals','attachments'].flatMap(t=>sel(t).map(r=>r.client_uuid).filter(Boolean)));
const tracedSync=new Map(known.sync.map(s=>[s.uuid,s.device]));
for(const r of rows('sync_ops')){
 if(entityIds.has(r.entity_id)||childUuids.has(r.client_uuid))add('sync_ops',r);
 else if(tracedSync.has(r.client_uuid)&&(!r.device_id||r.device_id===tracedSync.get(r.client_uuid))){
  // Keep failed or rejected test operations only when they still point at another retained record.
  if(!r.entity_id||E.has(r.entity_id))add('sync_ops',r);
  else uncertain.push({table:'sync_ops',id:r.id,reason:'traced sync operation refers to a retained or missing record'});
 }
}

// Client links are selected above only when they are sample rows with a recorded run marker.
// Report unselected links attached to documents that would be deleted; the dependency check keeps those documents.
for(const r of rows('client_links')){
 if(!selected.client_links.has(r.__rid)&&(Q.has(r.quote_id)||C.has(r.contract_id))){
  uncertain.push({table:'client_links',id:r.id,reason:'link on a test document has no recorded run marker'});
 }
}

// Phase 3 client documents and follow-ups created by recorded test runs.
const kiyaSlice2=/^SAMPLE Kiya S2[ab]?\b/;
const approvedKiyaSlice2=['p2qa-1798635147780-acde','p2qa-1798635193174-33b5','p2qa-1798635233397-5b59'];
const kiyaS2Runs=new Set(approvedKiyaSlice2.filter(r=>allowedRuns.has(r)&&(known.removeKiyaSlice2Runs||[]).includes(r)));
const kiyaRuns=new Set([
 ...['p2qa-1798632055894-260e','p2qa-1798632113780-1773'].filter(r=>allowedRuns.has(r)&&known.removeKiyaRuns===true),
 ...kiyaS2Runs
]);
const kiyaRows=new Map();
const take=(t,r)=>{
 if(!data[t]||never.has(t))return false;
 add(t,r);
 if(!kiyaRows.has(t))kiyaRows.set(t,new Set());
 kiyaRows.get(t).add(r.__rid);
 return true;
};
const isKiya=(t,r)=>Boolean(kiyaRows.get(t)?.has(r.__rid));
if(kiyaRuns.size){
 const KQ=new Set(),KC=new Set(),KE=new Set();
 const hasKiya=v=>[...kiyaRuns].some(run=>typeof v==='string'&&v.includes(run));
 for(const r of rows('quotes'))if(r.is_sample===1&&(hasKiya(r.notes)||hasKiya(r.client_name)))KQ.add(r.id);
 for(const r of rows('contracts'))if(r.is_sample===1&&(KQ.has(r.quote_id)||hasKiya(r.client_name)))KC.add(r.id);
 // Follow marked links and idempotency records to the documents they identify.
 for(const r of rows('client_links'))if(r.is_sample===1&&kiyaRuns.has(r.test_run)){
  if(r.quote_id)KQ.add(r.quote_id);
  if(r.contract_id)KC.add(r.contract_id);
 }
 for(const r of rows('contracts'))if(r.is_sample===1&&KQ.has(r.quote_id))KC.add(r.id);
 for(const r of rows('contracts'))if(KC.has(r.id)&&r.quote_id){
  const qt=rows('quotes').find(x=>x.id===r.quote_id);
  if(qt&&qt.is_sample===1&&/^SAMPLE Kiya P3\b/.test(qt.client_name||'')&&qt.client_name===r.client_name)KQ.add(qt.id);
  if(qt&&qt.is_sample===1&&kiyaSlice2.test(qt.client_name||'')&&kiyaSlice2.test(r.client_name||'')&&
     rows('client_links').some(l=>l.is_sample===1&&l.contract_id===r.id&&kiyaS2Runs.has(l.test_run)))KQ.add(qt.id);
 }
 for(const r of rows('contracts'))if(r.is_sample===1&&KQ.has(r.quote_id)&&kiyaSlice2.test(r.client_name||''))KC.add(r.id);
 for(const t of ['quotes','contracts','events'])for(const r of rows(t)){
  const id=r.id;
  if((t==='quotes'&&KQ.has(id))||(t==='contracts'&&KC.has(id))){
   if(r.is_sample!==1)throw new Error('Linked QA document is not sample data: '+t+' '+id);
   take(t,r);
  }
 }
 for(const t of ['quotes','contracts'])for(const r of rows(t))if(isKiya(t,r)&&r.event_id){
  const e=rows('events').find(x=>x.id===r.event_id);
  if(e&&(e.quote_id===r.id||e.title===r.client_name||e.client===r.client_name)&&/^SAMPLE Kiya P3\b/.test(e.title||'')){
   KE.add(e.id);take('events',e);
  }
  if(e&&kiyaS2Runs.size&&kiyaSlice2.test(e.title||'')&&e.title===e.client&&e.title===r.client_name&&
     (rows('client_links').some(l=>l.is_sample===1&&kiyaS2Runs.has(l.test_run)&&(l.contract_id===r.id||l.quote_id===r.id||l.quote_id===r.quote_id))||
      rows('quotes').some(qt=>qt.is_sample===1&&qt.id===(t==='quotes'?r.id:r.quote_id)&&[...kiyaS2Runs].some(run=>String(qt.notes||'').includes(run))))){
   KE.add(e.id);take('events',e);
  }
 }
 const KP=new Set();
 for(const r of rows('payments'))if(KQ.has(r.quote_id)||KC.has(r.contract_id)||KE.has(r.event_id)){
  if(r.is_sample!==1)throw new Error('Linked QA payment is not sample data: '+r.id);
  KP.add(r.id);take('payments',r);
 }
 const KS=new Set();
 for(const r of rows('payment_schedule'))if(KC.has(r.contract_id)||KE.has(r.event_id)){KS.add(r.id);take('payment_schedule',r);}
 for(const t of ['phase2_schedule','phase2_payment_meta','phase2_allocations','payment_refund_allocations'])for(const r of rows(t))
  if(KS.has(t==='phase2_schedule'?r.id:r.schedule_id)||(t==='phase2_allocations'&&KP.has(r.payment_id)))take(t,r);
 for(const r of rows('pos_ledger'))if(r.source_type==='event_payment'&&KP.has(r.source_id))take('pos_ledger',r);

 for(const t of Object.keys(data)){
  if(never.has(t)||['quotes','contracts','events','payments'].includes(t))continue;
  for(const r of rows(t))if(r.is_sample===1&&kiyaS2Runs.has(r.test_run))take(t,r);
 }
 for(const f of rows('lead_followups'))if(f.is_sample===1&&kiyaS2Runs.has(f.test_run)){
  const l=rows('leads').find(x=>x.id===f.lead_id);
  if(l&&l.is_sample===1&&/^SAMPLE Kiya FU \w+ (acde|33b5|5b59)$/.test(l.name||''))take('leads',l);
 }
 // The same QA script creates follow-up leads without dates, so those have no follow-up row.
 if(kiyaS2Runs.has('p2qa-1798635147780-acde'))for(const l of rows('leads')){
  const at=Date.parse(l.created_at||'');
  if(l.is_sample===1&&['SAMPLE Kiya FU nodate acde','SAMPLE Kiya FU nofu acde'].includes(l.name)&&
     l.notes==='INTERNAL-NOTE-FU'&&at>=1798635147780&&at<1798635193174)take('leads',l);
 }

 // Include dependent records tied to these quotes, contracts and events.
 let changed=true;
 while(changed){
  changed=false;
  const k=t=>new Set(rows(t).filter(r=>isKiya(t,r)).map(r=>ident(t,r)));
  const L=k('client_links'),P=k('payment_proofs'),S=k('signatures');
  const grow=(t,r)=>{if(!isKiya(t,r)&&take(t,r))changed=true;};
  for(const t of Object.keys(data)){
   if(never.has(t)||['events','quotes','contracts','payments'].includes(t))continue;
   for(const r of rows(t)){
    const linked=KQ.has(r.quote_id)||KC.has(r.contract_id)||KE.has(r.event_id)||
      (['signatures','payment_proofs'].includes(t)&&L.has(r.link_id))||
      (t==='signature_documents'&&S.has(r.signature_id))||
      (t==='payment_proof_files'&&P.has(r.proof_id))||
      (t==='attachments'&&((r.entity==='payment_proof'&&P.has(r.entity_id))||(['contract','contracts'].includes(r.entity)&&KC.has(r.entity_id))||(['quote','quotes'].includes(r.entity)&&KQ.has(r.entity_id))))||
      (t==='attachment_blobs'&&rows('attachments').some(a=>a.id===r.attachment_id&&isKiya('attachments',a)))||
      (t==='phase2_idempotency'&&typeof r.result_id==='string'&&r.result_id.split('|').some(id=>KQ.has(id)||KC.has(id)||KE.has(id)||KP.has(id)))||
      (t==='checklist_items'&&k('checklists').has(r.checklist_id))||
      (t==='lead_followups'&&k('leads').has(r.lead_id))||
      (t==='client_links'&&(KQ.has(r.quote_id)||KC.has(r.contract_id)));
    if(!linked)continue;
    if(r.test_run&&!kiyaRuns.has(r.test_run)&&!allowedRuns.has(r.test_run)&&!known.linkedKiyaRuns?.includes(r.test_run))
      throw new Error('Another test run refers to the requested QA documents: '+t+' '+ident(t,r));
    grow(t,r);
   }
  }
 }
}

for(const r of rows('leads'))if(r.is_sample===1&&legacy.test(r.name||''))add('leads',r);
for(const r of rows('contracts'))if(known.contracts?.[r.id]&&known.contracts[r.id]===r.client_name&&r.is_sample===1&&legacy.test(r.client_name||''))add('contracts',r);

for(const t of ['contract_versions','signatures','signature_documents','payment_proofs'])for(const r of rows(t)){
 const tied=ids('contracts').has(r.contract_id)||(t==='payment_proofs'&&ids('quotes').has(r.quote_id));
 if(!tied||selected[t].has(r.__rid))continue;
 // These child rows are generated from the selected, positively identified test documents.
 if(r.is_sample===1&&(!r.test_run||allowedRuns.has(r.test_run)))add(t,r);
 else uncertain.push({table:t,id:ident(t,r),reason:'child of a test document belongs to another run or is not sample data'});
}
for(const r of rows('signature_documents'))if(ids('signatures').has(r.signature_id)&&ids('contracts').has(r.contract_id))add('signature_documents',r);
for(const p of sel('payment_proofs')){
 for(const a of rows('attachments'))if(a.id===p.attachment_id&&a.entity==='payment_proof'&&a.entity_id===p.id&&a.is_sample===1)add('attachments',a);
}
for(const r of rows('payment_proof_files'))if(ids('payment_proofs').has(r.proof_id))add('payment_proof_files',r);
for(const r of rows('attachment_blobs'))if(ids('attachments').has(r.attachment_id))add('attachment_blobs',r);
for(const r of rows('lead_followups'))if(ids('leads').has(r.lead_id))add('lead_followups',r);
for(const r of rows('contract_cancellations'))if(ids('contracts').has(r.contract_id)){
 if(r.is_sample===1&&(!r.test_run||allowedRuns.has(r.test_run))){
  if(rows('contracts').some(c=>c.id===r.contract_id&&isKiya('contracts',c)))take('contract_cancellations',r);
  else add('contract_cancellations',r);
 }else uncertain.push({table:'contract_cancellations',id:r.contract_id,reason:'cancellation belongs to another run or is not sample data'});
}
for(const r of rows('payment_schedule'))if(ids('contracts').has(r.contract_id))add('payment_schedule',r);
for(const t of ['phase2_schedule','phase2_payment_meta','phase2_allocations','payment_refund_allocations'])for(const r of rows(t))
 if(ids('payment_schedule').has(t==='phase2_schedule'?r.id:r.schedule_id)&&r.is_sample===1&&(!r.test_run||allowedRuns.has(r.test_run)))add(t,r);
// Relationships used to avoid leaving retained records pointing at deleted parents.
const logical={
 event_id:'events',quote_id:'quotes',contract_id:'contracts',checklist_id:'checklists',
 sale_id:'pos_sales',shift_id:null,inventory_item_id:'inventory_items',payment_id:'payments'
};
const entityTables={event:'events',events:'events',checklist:'checklists',checklists:'checklists',checklist_item:'checklist_items',run_sheet_step:'run_sheet_steps',incident:'incidents',incidents:'incidents',arrival:'event_arrivals',attachment:'attachments',pos_sale:'pos_sales'};
function references(t,r){
 const out=[];
 const put=(parent,value)=>{if(parent&&value!=null&&value!==''&&data[parent])out.push([parent,value]);};
 for(const f of (fks[t]||[]))put(f.table,r[f.from]);
 for(const [c,p] of Object.entries(logical))if(p&&r[c]!=null)put(p,r[c]);
 if(['pos_sales','pos_ledger','pos_reviews'].includes(t))put('pos_shifts',r.shift_id);
 if(t==='pos_sales')put('pos_sales',r.replaces_sale_id);
 if(t==='pos_sale_lines'){put('pos_items',r.item_id);put('pos_catalog_versions',r.version_id);}
 if(t==='pos_catalog_versions')put('pos_items',r.item_id);
 if(t==='pos_ledger')put(r.source_type==='pos_sale'?'pos_sales':r.source_type==='event_payment'?'payments':null,r.source_id);
 if(t==='phase2_schedule')put('payment_schedule',r.id);
 if(['phase2_allocations','payment_refund_allocations','phase2_payment_meta'].includes(t))put('payment_schedule',r.schedule_id);
 if(t==='stock_count_lines')put('stock_counts',r.count_id);
 if(t==='attachments')put(entityTables[r.entity],r.entity_id);
 if(['signatures','payment_proofs'].includes(t))put('client_links',r.link_id);
 if(t==='payment_proofs')put('attachments',r.attachment_id);
 if(t==='attachments'&&r.entity==='payment_proof')put('payment_proofs',r.entity_id);
 if(t==='signature_documents'){put('signatures',r.signature_id);put('contract_versions',r.contract_version_id);}
 if(t==='payment_proof_files')put('payment_proofs',r.proof_id);
 if(t==='lead_followups')put('leads',r.lead_id);
 if(t==='leads')put('events',r.event_id);
 if(['inventory_moves','pos_items'].includes(t))put('inventory_items',r.item_id);
 if(t==='pos_reviews'){
  for(const p of ['pos_sales','pos_sale_lines','inventory_items','pos_items','pos_shifts','stock_counts','payments'])put(p,r.entity_id);
 }
 return out;
}
const isProtected=(t,r)=>{
 // The owner explicitly requested full removal of only the approved QA runs.
 if(kiyaP4Rows.has(t+':'+r.__rid)&&!/QA-RACE|QA-ROLE|QA bad time|QA2/i.test(JSON.stringify(r))&&
   !(t==='checklists'&&['hk-reyes-pre','hk-reyes-post','hk-bau-pre','hk-men-pre'].includes(r.id)))return false;
 if(isKiya(t,r)&&!/QA-RACE|QA-ROLE|QA bad time|QA2/i.test(JSON.stringify(r))&&
   !(t==='checklists'&&['hk-reyes-pre','hk-reyes-post','hk-bau-pre','hk-men-pre'].includes(r.id))&&
   !['hk-reyes-pre','hk-reyes-post','hk-bau-pre','hk-men-pre'].includes(r.checklist_id)&&
   !['evt-em-today','evt-em-tomorrow'].includes(r.event_id))return false;
 if(protectedRe.test(JSON.stringify(r)))return true;
 const seeds=['hk-reyes-pre','hk-reyes-post','hk-bau-pre','hk-men-pre'];
 // A marked POS test sale may refer to a seed event; deleting that sale does not change the seed event.
 if(t==='pos_sales'&&r.is_sample===1&&(marker.test(r.test_run||'')||browser.test(r.device_id||'')))return false;
 return (t==='checklists'&&seeds.includes(r.id))||seeds.includes(r.checklist_id)||['evt-em-today','evt-em-tomorrow'].includes(r.event_id);
};
// Owner-approved removal of Kiya's Phase 4 slice 2 run, limited to its recorded ids.
if(known.kiyaP4s2){
 const state=known.kiyaP4s2;
 const tag='SAMPLE Kiya P4s2 b49b',run='p2qa-1798687791606-b49b';
 if(state.run!==run)throw new Error('Unexpected Kiya slice 2 run');
 const K=state.records||{};
 const allowed=new Set(['events','shifts','leave_requests','inventory_items','payments']);
 const picked=new Set();
 const mark=(t,r)=>{add(t,r);kiyaP4Rows.add(t+':'+r.__rid);};
 for(const [t,list] of Object.entries(K)){
  if(!allowed.has(t))throw new Error('Unexpected Kiya slice 2 table '+t);
  for(const r of rows(t)){
   if(!list.includes(r.id))continue;
   let ok=false;
   if(t==='events')ok=r.is_sample===1&&String(r.title||'').startsWith(tag)&&String(r.client||'').startsWith(tag);
   if(t==='shifts'){
    const linked=(K.events||[]).includes(r.event_id)&&rows('events').some(e=>e.id===r.event_id&&picked.has('events:'+e.id));
    const seed=['evt-em-today','evt-em-tomorrow'].includes(r.event_id)&&r.role==='QA'&&Date.parse(r.created_at||'')>=1798687791606;
    const legacyShift=r.id==='9d34d378-9488-4d2d-9483-4906e8e739ac'&&!r.event_id&&r.role==='old adjacent'&&
      r.staff_id==='3f19e8c2-6a54-4b80-9d27-c1e5a0b84731'&&r.date==='2027-03-21'&&r.start==='16:30'&&r.end==='17:00'&&r.created_at==='2026-12-31T03:31:26.410Z';
    ok=(r.is_sample===1&&(linked||seed))||legacyShift;
   }
   if(t==='leave_requests')ok=r.is_sample===1&&String(r.reason||'').includes(run);
   if(t==='inventory_items')ok=r.is_sample===1&&String(r.name||'').startsWith(tag)&&r.notes===run;
   if(t==='payments')ok=r.is_sample===1&&r.client_name===tag&&picked.has('events:'+r.event_id);
   if(ok){mark(t,r);picked.add(t+':'+r.id);}
   else uncertain.push({table:t,id:r.id,reason:'Kiya slice 2 markers did not all match'});
  }
 }
 const has=(t,id)=>picked.has(t+':'+id);
 for(const r of rows('inventory_moves'))if(has('inventory_items',r.item_id)&&r.is_sample===1)mark('inventory_moves',r);
 for(const r of rows('post_event_feedback'))if(has('events',r.event_id)&&r.is_sample===1)mark('post_event_feedback',r);
 for(const r of rows('event_details'))if(has('events',r.event_id))mark('event_details',r);
 for(const r of rows('pos_ledger'))if(r.source_type==='event_payment'&&has('payments',r.source_id)&&r.is_sample===1)mark('pos_ledger',r);
 for(const r of rows('phase2_idempotency'))if(r.is_sample===1&&typeof r.result_id==='string'&&r.result_id.split('|').some(id=>[...picked].some(p=>p.endsWith(':'+id))))mark('phase2_idempotency',r);
}

const retained=[];
for(const t of Object.keys(selected))for(const r of sel(t))if(isProtected(t,r)){
 selected[t].delete(r.__rid);
 retained.push({table:t,id:ident(t,r),reason:'protected QA or XSS data'});
}
// Keep browser sales whose lines contain the preserved XSS text, so the sale remains intact.
retained.push(...preserveWholePosData(data,selected,references,never));
assertWholePosData(data,selected);

// Order children before parents.
const order=['payment_refund_allocations','post_event_feedback','leave_requests','shifts','attendance','contract_cancellations','payment_proof_files','signature_documents','payment_proofs','signatures','contract_versions','lead_followups','leads','client_links','phase2_idempotency','phase2_allocations','phase2_payment_meta','phase2_schedule','pos_ledger','pos_void_requests','pos_reviews','pos_payments','pos_sale_lines','pos_sales','pos_shifts','stock_count_lines','stock_counts','inventory_moves','pos_catalog_versions','pos_items','inventory_items','phase2_assertions','attachment_blobs','attachments','sync_ops','checklist_items','checklists','run_sheet_steps','incidents','event_arrivals','event_details','expenses','payment_schedule','payments','contracts','quote_lines','events','quotes','hk_template_items','hk_templates'];
for(const t of Object.keys(selected))if(selected[t].size&&!order.includes(t))throw new Error('No deletion order for '+t);

const manifest=Object.fromEntries(order.filter(t=>selected[t]?.size).map(t=>[t,sel(t).map(r=>ident(t,r)).sort()]));
const counts=Object.fromEntries(Object.entries(manifest).map(([t,a])=>[t,a.length]));
const total=Object.values(counts).reduce((a,b)=>a+b,0);
const preserved={
 xssItems:rows('pos_items').filter(r=>/<img|onerror\s*=|<script/i.test(r.name||'')).map(r=>({id:r.id,selected:selected.pos_items.has(r.__rid)})),
 seedChecklists:rows('checklists').filter(r=>['hk-reyes-pre','hk-reyes-post','hk-bau-pre','hk-men-pre'].includes(r.id)).map(r=>({id:r.id,selected:selected.checklists.has(r.__rid)})),
 auditRows:rows('audit_log').length
};
for(const t of Object.keys(selected)){
 if(never.has(t)&&selected[t].size)throw new Error('Forbidden table '+t);
 for(const r of sel(t))if(isProtected(t,r))throw new Error('Protected row selected '+t);
}
const leftovers={
 testPosDevices:rows('pos_devices').filter(r=>marker.test(r.test_run||'')||browser.test(r.id)).length,
 testPosDeviceSessions:rows('pos_device_sessions').filter(r=>marker.test(r.test_run||'')||browser.test(r.device_id||'')).length,
 unselectedPhase2:Object.fromEntries(Object.keys(data).filter(t=>cols[t].includes('test_run')).map(t=>[t,rows(t).filter(r=>!selected[t].has(r.__rid)).length]).filter(([,n])=>n))
};
// Later steps may select or fully resolve rows that were initially uncertain.
for(let i=uncertain.length-1;i>=0;i--){
 const u=uncertain[i];
 if(sel(u.table).some(r=>ident(u.table,r)===u.id))uncertain.splice(i,1);
}
if(dryRun)return {counts,total,kiyaCounts:Object.fromEntries([...kiyaRows].filter(([t,v])=>v.size).map(([t,v])=>[t,rows(t).filter(r=>v.has(r.__rid)&&selected[t].has(r.__rid)).length])),retained,uncertain,preserved,leftovers,events:sel('events').map(e=>e.title),digest:await digest(manifest)};
if(!approved||approved!==await digest(manifest))throw new Error('Cleanup selection differs from the reviewed dry run');

const deleted={},errors=[];
const batch=[],batchTables=[];
for(const [t,list] of Object.entries(manifest)){
 if(never.has(t))throw new Error('Forbidden table '+t);
 const k=key(t);
 for(let i=0;i<list.length;i+=80){
  const chunk=list.slice(i,i+80);
  batch.push({sql:`DELETE FROM "${t}" WHERE "${k}" IN (${chunk.map(()=>'?').join(',')})`,params:chunk});
  batchTables.push(t);
 }
}
// Revoke every selected client link before removing any rows, in the same transaction.
const revokeLinks=manifest.client_links||[];
let revoked=0;
const revokeStmts=[];
for(let i=0;i<revokeLinks.length;i+=80){
 const chunk=revokeLinks.slice(i,i+80);
 revokeStmts.push({sql:`UPDATE client_links SET revoked_at = ? WHERE revoked_at IS NULL AND id IN (${chunk.map(()=>'?').join(',')})`,params:[new Date().toISOString(),...chunk]});
}
if(batch.length){
 const r=await cloudflare.request({method:'POST',path:db,body:{batch:[...revokeStmts,...batch]}});
 if(!r.success)return {deleted,errors:r.errors||['batch failed']};
 r.result.slice(0,revokeStmts.length).forEach(x=>{revoked+=x.meta.changes||0;});
 r.result.slice(revokeStmts.length).forEach((x,i)=>{const t=batchTables[i];deleted[t]=(deleted[t]||0)+(x.meta.changes||0);});
}
const after={
 auditRows:(await q('SELECT count(*) n FROM audit_log'))[0].n,
 xssItems:(await q("SELECT count(*) n FROM pos_items WHERE name LIKE '%<img%'")).map(r=>r.n)[0],
 seedChecklists:(await q("SELECT count(*) n FROM checklists WHERE id IN ('hk-reyes-pre','hk-reyes-post','hk-bau-pre','hk-men-pre')"))[0].n,
 foreignKeyIssues:(await q('PRAGMA foreign_key_check')).length
};
return {deleted,total:Object.values(deleted).reduce((a,b)=>a+b,0),revoked,errors,after};

async function digest(value){
 const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
 return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
}
