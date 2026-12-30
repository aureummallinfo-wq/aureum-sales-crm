'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { removeManualNew, previewNewTagReconciliation } = require('../../../scripts/new-tag-reconcile');

const token = 'synthetic-new-tag-reconciliation-super-admin-session';

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  for (const migration of ['002_production_crm_schema.sql','005_tasks.sql','012_opportunity_closure.sql','036_lead_reassignment_acknowledgement.sql','037_meta_assignment_needs_action.sql','043_followup_task_centre_v2.sql','044_followup_command_receipts.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname,'../../../db/migrations',migration),'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const one = async (q,p=[]) => (await db.query(q,p)).rows[0];
  const w = (await one("INSERT INTO crm.workspaces(name,legacy_id) VALUES('New tag QA','new-tag-qa') RETURNING id")).id;
  const outside = (await one("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Outside','outside') RETURNING id")).id;
  const admin = (await one("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key) VALUES($1,'admin','admin@example.test','Admin','test','super_admin') RETURNING id",[w])).id;
  await db.query("INSERT INTO crm.sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')",[admin,createHash('sha256').update(token).digest('hex')]);
  const status = async (workspace,name) => (await one('INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES($1,$2,lower($2)) RETURNING id',[workspace,name])).id;
  const newStatus = await status(w,'New');
  const terminalStatus = await status(w,'Not Interested');
  const outsideStatus = await status(outside,'New');
  const label = async (workspace,name) => (await one('INSERT INTO crm.lead_tags(workspace_id,name,slug) VALUES($1,$2,lower($2)) RETURNING id',[workspace,name])).id;
  const oldLabel = await label(w,'New');
  const keepLabel = await label(w,'Qualified');
  const externalLabel = await label(outside,'New');
  const makeLead = async (workspace,sid,name,tags) => (await one(`INSERT INTO crm.leads(workspace_id,status_id,full_name,metadata,assigned_agent_id)
      VALUES($1,$2,$3,jsonb_build_object('tags',$4::jsonb,'sentinel','KEEP'),CASE WHEN $1=$5::uuid THEN $6::uuid ELSE NULL END)
      RETURNING id`,[workspace,sid,name,JSON.stringify(tags),w,admin])).id;
  const untouched = await makeLead(w,newStatus,'untouched',['New','VIP','Qualified','ACTIVE']);
  const worked = await makeLead(w,newStatus,'worked','New|Contacted;VIP, active');
  const terminal = await makeLead(w,terminalStatus,'terminal',['New','Not Interested']);
  const noLabel = await makeLead(w,newStatus,'no raw label',[]);
  const deleted = await makeLead(w,newStatus,'archived',['New']);
  await db.query('UPDATE crm.leads SET deleted_at=now() WHERE id=$1',[deleted]);
  const other = await makeLead(outside,outsideStatus,'outside workspace',['New','Keep']);
  await db.query(`INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,metadata)
    VALUES($1,$2,'Call','{"task_type":"Call","task_outcome":"Busy","task_subtype":"Not Answered"}')`,[worked,admin]);
  const customer = (await one(`INSERT INTO crm.customers(workspace_id,lead_id,full_name,customer_status,metadata)
    VALUES($1,$2,'Customer','New','{"tags":[" New ","Qualified"],"sentinel":"KEEP"}') RETURNING id`,[w,worked])).id;
  await db.query('INSERT INTO crm.lead_tag_assignments(lead_id,tag_id,assigned_by) VALUES($1,$2,$3),($1,$4,$3),($5,$6,NULL),($7,$2,$3)',[worked,oldLabel,admin,keepLabel,other,externalLabel,deleted]);
  return { db,one,w,outside,admin,untouched,worked,terminal,noLabel,deleted,other,customer,keepLabel,externalLabel };
}

test('cleanup strips only manual NEW and legacy Active label entries, does not rewrite unknown values', () => {
  const unusual = ['New York', ' new ', 'Active', 'VIP', 'VIP', 7, null, { unrelated: true }, 'Contacted'];
  assert.deepEqual(removeManualNew(unusual),{changed:true,value:['New York','VIP','VIP',7,null,{unrelated:true},'Contacted']});
  assert.deepEqual(removeManualNew('NEW|Contacted;VIP, active'),{changed:true,value:['Contacted','VIP']});
  assert.deepEqual(removeManualNew('No Response;Other'),{changed:false,value:'No Response;Other'});
  assert.deepEqual(removeManualNew({custom:'New'}),{changed:false,value:{custom:'New'}});
});

test('preview is read-only and distinguishes true New from stale tags while preserving history and workspace scope',async t=>{
  const {db,one,w,admin,untouched,worked,terminal,noLabel,deleted,other,customer}=await fixture(t);
  const calls=[];
  const traced={query:(sql,params)=>{calls.push(sql);return db.query(sql,params);}};
  const before=(await db.query('SELECT * FROM crm.leads ORDER BY id')).rows;
  const notesBefore=(await db.query('SELECT * FROM crm.lead_activities ORDER BY id')).rows;
  const customersBefore=(await db.query('SELECT * FROM crm.customers ORDER BY id')).rows;
  const tagsBefore=(await db.query('SELECT * FROM crm.lead_tag_assignments ORDER BY lead_id,tag_id')).rows;
  const plan=await previewNewTagReconciliation(traced,w,token);
  assert.equal(plan.summary.totalLeads,4);
  assert.equal(plan.summary.projectedNew,2);
  assert.equal(plan.summary.rawStoredNew,3);
  assert.equal(plan.summary.staleRawNew,2);
  assert.equal(plan.summary.leadLabelsToClean,3);
  assert.equal(plan.summary.customerLabelsToClean,1);
  assert.equal(plan.summary.oldLeadTagAssignmentsToRemove,1);
  assert.deepEqual(plan.leadChanges.find(row=>row.id===untouched).after,['VIP','Qualified']);
  assert.deepEqual(plan.leadChanges.find(row=>row.id===worked).after,['Contacted','VIP']);
  assert.deepEqual(plan.leadChanges.find(row=>row.id===terminal).after,['Not Interested']);
  assert.deepEqual(plan.customerChanges.find(row=>row.id===customer).after,['Qualified']);
  assert.ok(plan.leadRows.find(row=>row.id===noLabel).is_new);
  assert.ok(!plan.leadRows.some(row=>[other,deleted].includes(row.id)));
  assert.equal(plan.actorId,admin);
  assert.match(plan.reviewedDigest,/^[a-f0-9]{64}$/);
  assert.ok(calls[0].includes('READ ONLY'));
  assert.equal(calls.at(-1),'ROLLBACK');
  assert.ok(calls.every(q=>/^(BEGIN|SET LOCAL|SELECT|ROLLBACK)\b/.test(q)));
  assert.deepEqual((await db.query('SELECT * FROM crm.leads ORDER BY id')).rows,before);
  assert.deepEqual((await db.query('SELECT * FROM crm.lead_activities ORDER BY id')).rows,notesBefore);
  assert.deepEqual((await db.query('SELECT * FROM crm.customers ORDER BY id')).rows,customersBefore);
  assert.deepEqual((await db.query('SELECT * FROM crm.lead_tag_assignments ORDER BY lead_id,tag_id')).rows,tagsBefore);
  assert.equal((await one('SELECT count(*)::int AS n FROM crm.audit_events')).n,0);
  assert.equal((await previewNewTagReconciliation(db,w,token)).reviewedDigest,plan.reviewedDigest);
});

test('wrong workspace or inactive role is denied and new genuine activity invalidates reviewed candidate digest',async t=>{
  const {db,one,w,outside,admin,untouched}=await fixture(t);
  await assert.rejects(previewNewTagReconciliation(db,w,'wrong'),/NEW_TAG_FORBIDDEN/);
  await assert.rejects(previewNewTagReconciliation(db,outside,token),/NEW_TAG_FORBIDDEN/);
  await db.query("UPDATE crm.users SET role_key='sales_manager' WHERE id=$1",[admin]);
  await assert.rejects(previewNewTagReconciliation(db,w,token),/NEW_TAG_FORBIDDEN/);
  await db.query("UPDATE crm.users SET role_key='super_admin' WHERE id=$1",[admin]);
  const first=await previewNewTagReconciliation(db,w,token);
  await db.query("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description) VALUES($1,$2,'Follow-up scheduled','Synthetic reminder')",[untouched,admin]);
  assert.equal((await previewNewTagReconciliation(db,w,token)).reviewedDigest,first.reviewedDigest);
  await db.query("INSERT INTO crm.lead_notes(lead_id,author_user_id,note) VALUES($1,$2,'Old genuine sales remark')",[untouched,admin]);
  const second=await previewNewTagReconciliation(db,w,token);
  assert.notEqual(second.reviewedDigest,first.reviewedDigest);
  assert.equal(second.summary.projectedNew,first.summary.projectedNew-1);
  assert.equal((await one('SELECT count(*)::int AS n FROM crm.audit_events')).n,0);
});
