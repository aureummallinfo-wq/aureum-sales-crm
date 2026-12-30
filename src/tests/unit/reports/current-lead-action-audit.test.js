'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {auditCurrentLeadActionQueue}=require('../../../../scripts/audit-current-lead-action-queue');
const schema=fs.readFileSync(path.resolve(__dirname,'../../../../db/migrations/002_production_crm_schema.sql'),'utf8').replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m,'');
const migration=fs.readFileSync(path.resolve(__dirname,'../../../../db/migrations/063_lead_response_alerts.sql'),'utf8');
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');

test('read-only current-queue audit reconciles verified, unknown, drifted, invalid and unassigned counts without identities',async()=>{
  const db=new PGlite(),w=id(1),other=id(2),t=id(3),u=id(4),a=id(5),b=id(6),inactive=id(7);
  try{
    await db.exec(schema);await db.exec('ALTER TABLE crm.leads ADD COLUMN IF NOT EXISTS lead_temperature text');
    await db.query('INSERT INTO crm.workspaces(id,name) VALUES($1,$2),($3,$4)',[w,'test',other,'other']);
    await db.query('INSERT INTO crm.teams(id,workspace_id,name) VALUES($1,$3,$4),($2,$3,$5)',[t,u,w,'A','B']);
    for(const [owner,team,status] of [[a,t,'active'],[b,u,'active'],[inactive,t,'inactive']])await db.query("INSERT INTO crm.users(id,workspace_id,team_id,email,full_name,password_hash,role_key,status) VALUES ($1,$2,$3,$4,$5,'test','sales_agent',$6)",[owner,w,team,owner+'@example.invalid','private agent',status]);
    for(const [n,workspace,owner,team,temp] of [[10,w,a,t,'hot'],[11,w,a,t,null],[12,w,b,t,'very_hot'],[13,w,null,null,null],[14,w,inactive,t,null],[15,other,null,null,null]])await db.query("INSERT INTO crm.leads(id,workspace_id,full_name,assigned_agent_id,assigned_team_id,lead_temperature) VALUES($1,$2,'private lead',$3,$4,$5)",[id(n),workspace,owner,team,temp]);
    await db.query("UPDATE crm.leads SET external_source='Lead Bank',external_lead_id='bank-member-id' WHERE id=$1",[id(11)]);
    await db.query("UPDATE crm.leads SET external_source='website' WHERE id=$1",[id(12)]);
    await db.query("UPDATE crm.leads SET metadata=$2::jsonb WHERE id=$1",[id(13),JSON.stringify({meta_attribution:{form_id:'private-form'}})]);
    await db.query("UPDATE crm.leads SET external_source='referral' WHERE id=$1",[id(14)]);
    const epoch=id(20);await db.query("INSERT INTO crm.lead_assignment_history(id,lead_id,to_agent_id,to_team_id,requires_action,assignment_source,created_at) VALUES($1,$2,$3,$4,true,'manual','2026-12-28T00:00:00Z')",[epoch,id(10),a,t]);
    await db.query("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_epoch_started','lead',$3,$4::jsonb,'2026-12-28T00:01:00Z')",[w,a,id(10),JSON.stringify({assignment_history_id:epoch,requires_action:true})]);
    const snapshot=async()=>JSON.stringify((await db.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM crm.leads l) AS leads,
      (SELECT jsonb_agg(to_jsonb(h) ORDER BY id) FROM crm.lead_assignment_history h) AS history,
      (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM crm.audit_events m) AS audit,
      (SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM crm.notifications n) AS notifications`)).rows);
    const before=await snapshot();
    // Test the real additive migration inside a rolled-back maintenance transaction,
    // then rerun it twice. No synthetic lead or historical fact may change.
    await db.exec('BEGIN');await db.exec(migration);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM crm.notification_definitions WHERE event_key LIKE 'lead_response_%'")).rows[0].n,2);
    await db.exec('ROLLBACK');
    assert.equal((await db.query("SELECT count(*)::int AS n FROM crm.notification_definitions WHERE event_key LIKE 'lead_response_%'")).rows[0].n,0);
    await db.exec(migration);await db.exec(migration);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM crm.notification_definitions WHERE event_key LIKE 'lead_response_%'")).rows[0].n,2);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname='crm' AND indexname IN ('idx_crm_lead_response_assignment_audit','idx_crm_lead_response_work_audit','idx_crm_lead_response_notifications','idx_crm_assignment_lead_epoch_lookup')")).rows[0].n,4);
    assert.equal(await snapshot(),before);
    const result=await auditCurrentLeadActionQueue(db,{workspaceId:w,asOf:'2026-12-30T12:00:00Z',warningHours:4});
    assert.equal(result.counts.nonDeletedLeadRecords,5);assert.equal(result.counts.assignedCount,2);assert.equal(result.counts.overdueUntouched,1);assert.equal(result.counts.hotAtRisk,1);assert.equal(result.counts.unknown,1);assert.equal(result.counts.unverifiedAssignment,1);assert.equal(result.counts.ownerScopeDrift,1);assert.equal(result.counts.unassigned,1);assert.equal(result.counts.inactiveOrInvalidOwner,1);
    assert.ok(Object.values(result.reconciliation).every(Boolean));assert.doesNotMatch(JSON.stringify(result),/private|example\.invalid|00000000|bank-member-id/);
    const origins=Object.fromEntries(result.byOrigin.map(entry=>[entry.origin,entry.counts]));
    assert.equal(origins.manual.overdueUntouched,1);assert.equal(origins.lead_bank.unknown,1);assert.equal(origins.meta.unassigned,1);assert.equal(origins.other.ownerScopeDrift,1);assert.equal(origins.other.inactiveOrInvalidOwner,1);
    assert.equal(await snapshot(),before);
    assert.equal(Number((await db.query('SELECT count(*) FROM crm.leads')).rows[0].count),6);
  }finally{await db.close();}
});
test('audit refuses malformed or missing workspace before database access',async()=>{
  await assert.rejects(()=>auditCurrentLeadActionQueue({query(){throw Error('unexpected query');}},{workspaceId:'any'}),/Verified workspace UUID required/);
});
