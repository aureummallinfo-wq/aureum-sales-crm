// Real PostgreSQL catalog verification for migrations 061 through 063.
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const root=path.resolve(__dirname,'../../..');
const src=fs.readFileSync(path.join(root,'scripts/apply-schema-migrations.js'),'utf8');
const migration=(name)=>fs.readFileSync(path.join(root,'db/migrations',name),'utf8');
const queryFor=(name)=>{
 const escaped=name.replaceAll('.','\\.');
 const gate=src.match(new RegExp("source: '"+escaped+"',\\s*label:[\\s\\S]*?query: `([\\s\\S]*?)`",'g'));
 return (gate||[]).map(s=>s.slice(s.indexOf('query: `')+8,-1));
};
const prior=queryFor('061_new_lead_evidence_indexes.sql'),added=queryFor('063_lead_response_alerts.sql');
const names=['idx_crm_lead_response_assignment_audit','idx_crm_lead_response_work_audit','idx_crm_lead_response_notifications','idx_crm_assignment_lead_epoch_lookup'];
const present=async(db,query)=>(await db.query(query)).rows[0].present;
const snapshot=async db=>{
 const data={};for(const table of ['leads','customers','lead_assignment_history','lead_notes','customer_notes','lead_activities','customer_activities','follow_ups','audit_events','notifications']){
   data[table]=(await db.query('SELECT * FROM crm.'+table+' ORDER BY id')).rows;
 }return data;
};
test('063 preserves 061 catalog checks and historical data; active definitions and exact index shape checked',async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.waitReady;
 assert.equal(prior.length,1);assert.equal(added.length,2);
 for(const name of names)assert.ok(src.includes("['063_lead_response_alerts.sql', 'index', 'crm."+name+"']"));
 await db.exec(migration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;',''));
 const [w]=(await db.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Schema QA','schema-qa') RETURNING id")).rows;
 const [a]=(await db.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key) VALUES($1,'agent','agent@example.invalid','Agent','fixture','sales_agent') RETURNING id",[w.id])).rows;
 const [l]=(await db.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,assigned_agent_id) VALUES($1,'lead','Synthetic Lead',$2) RETURNING id",[w.id,a.id])).rows;
 const [c]=(await db.query("INSERT INTO crm.customers(workspace_id,lead_id,legacy_id,full_name,assigned_agent_id) VALUES($1,$2,'client','Synthetic Client',$3) RETURNING id",[w.id,l.id,a.id])).rows;
 await db.query("INSERT INTO crm.lead_assignment_history(lead_id,to_agent_id,requires_action) VALUES($1,$2,true)",[l.id,a.id]);
 await db.query("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description) VALUES($1,$2,'Call','Legacy work history')",[l.id,a.id]);
 await db.query("INSERT INTO crm.lead_notes(lead_id,note,deleted_at) VALUES($1,'Deleted historical lead note',now())",[l.id]);
 await db.query("INSERT INTO crm.customer_notes(customer_id,note,deleted_at) VALUES($1,'Deleted historical client note',now())",[c.id]);
 await db.query("INSERT INTO crm.customer_activities(customer_id,activity_type,description) VALUES($1,'Note added','Historical')",[c.id]);
 await db.query("INSERT INTO crm.follow_ups(workspace_id,lead_id,customer_id,assigned_agent_id,follow_up_type,due_at,status) VALUES($1,$2,$3,$4,'Call','2099-12-31T10:00:00Z','Pending')",[w.id,l.id,c.id,a.id]);
 await db.query("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,$2,'lead_updated','lead',$3,'{}')",[w.id,a.id,l.id]);
 const before=await snapshot(db);
 assert.equal(await present(db,prior[0]),false);
 assert.equal(await present(db,added[0]),false);
 assert.equal(await present(db,added[1]),false);
 await db.exec(migration('061_new_lead_evidence_indexes.sql'));
 assert.equal(await present(db,prior[0]),true);
 assert.equal(await present(db,added[0]),false);
 await db.exec(migration('063_lead_response_alerts.sql'));
 await db.exec(migration('063_lead_response_alerts.sql'));
 for(const query of [...prior,...added]) assert.equal(await present(db,query),true);
 assert.deepEqual(await snapshot(db),before,'no historical records rewritten or fabricated');
 const defs=await db.query("SELECT event_key,is_active FROM crm.notification_definitions WHERE event_key IN ('lead_response_due_soon','lead_response_overdue') ORDER BY event_key");
 assert.deepEqual(defs.rows,[{event_key:'lead_response_due_soon',is_active:true},{event_key:'lead_response_overdue',is_active:true}]);
 await db.exec("UPDATE crm.notification_definitions SET is_active=false WHERE event_key='lead_response_due_soon'");
 assert.equal(await present(db,added[1]),false);
 assert.equal(await present(db,added[0]),true);
 await db.exec("UPDATE crm.notification_definitions SET is_active=true WHERE event_key='lead_response_due_soon'");
 assert.equal(await present(db,added[1]),true);
 // A same-name, wrong-predicate index must not pass existence-only checks.
 await db.exec("DROP INDEX crm.idx_crm_lead_response_work_audit;CREATE INDEX idx_crm_lead_response_work_audit ON crm.audit_events(workspace_id,entity_id,((after_data->>'assignment_history_id'))) WHERE entity_type='lead'");
 assert.equal(await present(db,added[0]),false);
 assert.equal(await present(db,prior[0]),true);
 await db.exec("DROP INDEX crm.idx_crm_lead_response_work_audit");
 await db.exec(migration('063_lead_response_alerts.sql'));
 assert.equal(await present(db,added[0]),true);
 // The full epoch tie-break index must preserve its DESC/DESC ordering.
 await db.exec("DROP INDEX crm.idx_crm_assignment_lead_epoch_lookup;CREATE INDEX idx_crm_assignment_lead_epoch_lookup ON crm.lead_assignment_history(lead_id,created_at,id)");
 assert.equal(await present(db,added[0]),false);
 assert.equal(await present(db,prior[0]),true);
 assert.deepEqual(await snapshot(db),before);
});

