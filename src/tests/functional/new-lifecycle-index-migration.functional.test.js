'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {sqlLeadIsNew}=require('../../../backend/lead-new-lifecycle-sql');
const root=path.resolve(__dirname,'../../..');
const migration=fs.readFileSync(path.join(root,'db/migrations/061_new_lead_evidence_indexes.sql'),'utf8');
const source=fs.readFileSync(path.join(root,'scripts/apply-schema-migrations.js'),'utf8');
const gate=source.match(/source: '061_new_lead_evidence_indexes\.sql',\s*label:[\s\S]*?query: `([\s\S]*?)`/)[1];
const names=['idx_crm_lead_activities_lead_history','idx_crm_lead_notes_lead_history','idx_crm_customer_activities_customer_history','idx_crm_customer_notes_customer_history','idx_crm_followups_workspace_lead_history','idx_crm_followups_workspace_customer_history'];
async function setup(t){const db=new PGlite();t.after(()=>db.close());await db.exec(fs.readFileSync(path.join(root,'db/migrations/002_production_crm_schema.sql'),'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;',''));await db.exec(fs.readFileSync(path.join(root,'db/migrations/005_tasks.sql'),'utf8'));return db;}
async function indexNames(db){return (await db.query("SELECT indexname FROM pg_indexes WHERE schemaname='crm' AND indexname=ANY($1::text[]) ORDER BY indexname",[names])).rows.map(x=>x.indexname);}
async function snapshot(db){const result={};for(const name of ['leads','customers','lead_activities','lead_notes','customer_activities','customer_notes','follow_ups','follow_up_activities','tasks'])result[name]=(await db.query(`SELECT * FROM crm.${name} ORDER BY id`)).rows;return result;}
test('061 evidence indexes: idempotent, exact schema gate, all historical/customer/task records and New membership unchanged',async t=>{
 const db=await setup(t);const [w]=(await db.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Index QA','index-qa') RETURNING id")).rows;
 const [u]=(await db.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key) VALUES($1,'agent','fixture@example.invalid','Fixture agent','fixture-only','sales_agent') RETURNING id",[w.id])).rows;
 const fresh=(await db.query("INSERT INTO crm.leads(workspace_id,full_name,legacy_id,metadata) VALUES($1,'Fresh','fresh','{\"tags\":[\"New\"]}') RETURNING id",[w.id])).rows[0];
 const worked=(await db.query("INSERT INTO crm.leads(workspace_id,full_name,legacy_id,metadata) VALUES($1,'Worked','worked','{\"tags\":[\"New\"]}') RETURNING id",[w.id])).rows[0];
 const client=(await db.query("INSERT INTO crm.customers(workspace_id,lead_id,full_name,legacy_id,customer_status) VALUES($1,$2,'Worked','client','New') RETURNING id",[w.id,worked.id])).rows[0];
 const follow=(await db.query("INSERT INTO crm.follow_ups(workspace_id,lead_id,customer_id,assigned_agent_id,follow_up_type,due_at,status) VALUES($1,$2,$3,$4,'Call','2099-12-31T10:00:00Z','Pending') RETURNING id",[w.id,worked.id,client.id,u.id])).rows[0];
 await db.query("INSERT INTO crm.lead_activities(lead_id,activity_type,description) VALUES($1,'Lead assigned','Administrative fixture'),($2,'Call','Busy')",[fresh.id,worked.id]);
 await db.query("INSERT INTO crm.lead_notes(lead_id,note,deleted_at) VALUES($1,'Historical sales note',now())",[worked.id]);
 await db.query("INSERT INTO crm.customer_notes(customer_id,note,deleted_at) VALUES($1,'Historical customer note',now())",[client.id]);
 await db.query("INSERT INTO crm.customer_activities(customer_id,activity_type,description) VALUES($1,'Note added','Genuine note')",[client.id]);
 await db.query("INSERT INTO crm.follow_up_activities(follow_up_id,activity_type,description) VALUES($1,'Call','Not answered')",[follow.id]);
 const membership=async()=> (await db.query(`SELECT l.legacy_id FROM crm.leads l LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id WHERE l.workspace_id=$1 AND ${sqlLeadIsNew('l','ls.name')} ORDER BY l.legacy_id`,[w.id])).rows;
 const before=await snapshot(db),beforeNew=await membership();assert.deepEqual(beforeNew,[{legacy_id:'fresh'}]);assert.equal((await db.query(gate)).rows[0].present,false);
 await db.exec(migration);await db.exec(migration);
 assert.deepEqual(await indexNames(db),names.slice().sort());assert.equal((await db.query(gate)).rows[0].present,true);assert.deepEqual(await snapshot(db),before);assert.deepEqual(await membership(),beforeNew);
});
test('061 rejects same-name wrong-column preexisting index and transaction rolls back all new indexes',async t=>{
 const db=await setup(t);await db.exec('CREATE INDEX idx_crm_lead_activities_lead_history ON crm.lead_activities(legacy_id)');
 assert.equal((await db.query(gate)).rows[0].present,false);
 await db.exec('BEGIN');await assert.rejects(db.exec(migration),/index definitions are missing, invalid or mismatched/);await db.exec('ROLLBACK');
 assert.deepEqual(await indexNames(db),['idx_crm_lead_activities_lead_history']);assert.equal((await db.query(gate)).rows[0].present,false);
});
