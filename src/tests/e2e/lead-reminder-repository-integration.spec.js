'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {createNeonRepository}=require('../../../backend/db/neon-repository');
const {generateLeadAttentionAlerts}=require('../../../backend/lead-attention-alerts');
const {generateLeadResponseAlerts}=require('../../../backend/lead-response-alerts');
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');

test('actual Neon repository mixes ordinary and current lead reminders, isolates failed projections, never falls through reserved rows',async()=>{
  const db=new PGlite();await db.waitReady;
  try{
    const schema=name=>fs.readFileSync(path.resolve(__dirname,'../../../db/migrations',name),'utf8');
    await db.exec(schema('002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    for(const migration of ['005_tasks.sql','012_opportunity_closure.sql','017_staff_positions.sql',
      '061_new_lead_evidence_indexes.sql','063_lead_response_alerts.sql','064_lead_attention_alerts.sql'])await db.exec(schema(migration));
    const q=(statement,params=[])=>db.query(statement,params);
    // PGlite has one PostgreSQL connection; serialize acquired transaction
    // handles while real production pool connections run independently.
    let tail=Promise.resolve(),failConnect=false;
    const failingKinds=new Set();
    const sql={query:async(...args)=>(await q(...args)).rows,pool:{connect:async()=>{
      if(failConnect)throw Object.assign(new Error('fixture cannot open projection client'),{code:'QA_NO_PROJECTION_CLIENT'});
      const previous=tail;let release;
      tail=new Promise(resolve=>{release=resolve;});await previous;
      return {query:async(statement,params=[])=>{
        if(statement.includes('AS action_required')){
          const kind=statement.includes("n.related_entity_type='lead_attention'")?'legacy':
            statement.includes("n.related_entity_type='lead_assignment_response'")?'verified':null;
          if(failingKinds.has(kind))throw Object.assign(new Error('synthetic projection unavailable'),{code:'QA_PROJECTION_UNAVAILABLE'});
        }
        return q(statement,params);
      },release};
    }}};
    const repo=createNeonRepository(sql);
    const ws=id(1),foreign=id(2),team=id(3),admin=id(4),a=id(5),b=id(6),status=id(7),legacy=id(8),other=id(9),modern=id(10),assignment=id(11);
    await q("INSERT INTO crm.workspaces(id,name) VALUES($1,'Fixture'),($2,'Foreign fixture')",[ws,foreign]);
    await q("INSERT INTO crm.teams(id,workspace_id,name) VALUES($1,$2,'Fixture team')",[team,ws]);
    for(const [actor,role] of [[admin,'super_admin'],[a,'sales_agent'],[b,'sales_agent']]){
      await q("INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$1::uuid::text||'@example.invalid','Fixture','fixture',$3,$4)",[actor,ws,role,team]);
    }
    await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,'New','new')",[status,ws]);
    for(const [lead,owner,label] of [[legacy,a,'legacy-a'],[other,b,'legacy-b'],[modern,a,'verified-a']]){
      await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,phone,assigned_agent_id,assigned_team_id,status_id,received_at) VALUES($1,$2,$3,'private-name','private-phone',$4,$5,$6,'2020-01-01')",[lead,ws,label,owner,team,status]);
    }
    await q("INSERT INTO crm.lead_assignment_history(id,lead_id,to_agent_id,requires_action,created_at) VALUES($1,$2,$3,true,'2020-01-01')",[assignment,modern,a]);
    await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_epoch_started','lead',$3,$4,'2020-01-01')",[ws,admin,modern,JSON.stringify({assignment_history_id:assignment,requires_action:true})]);
    assert.equal((await generateLeadAttentionAlerts(sql,{workspaceId:ws})).created,2);
    assert.equal((await generateLeadResponseAlerts(sql,{workspaceId:ws,asOf:'2026-12-31T00:00:00Z'})).created,1);
    await q("INSERT INTO crm.notification_definitions(event_key,event_name) VALUES('fixture_normal','Ordinary fixture')");
    const insertNotification=async(owner,event,type,entity,signature)=>{
      const result=await q("INSERT INTO crm.notifications(user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key) VALUES($1,$2,'Fixture normal notice','Ordinary message',$3,$4,$5) RETURNING id",[owner,event,type,entity,signature]);
      return result.rows[0].id;
    };
    const normal=await insertNotification(a,'fixture_normal','lead',legacy,'normal-a');
    const normalB=await insertNotification(b,'fixture_normal','lead',other,'normal-b');
    const malformed=[];
    for(const [event,type,entity,key] of [
      ['fixture_normal','lead_attention',legacy,'wrong-event-legacy'],
      ['fixture_normal','lead_assignment_response',assignment,'wrong-event-verified'],
      ['lead_needs_attention','lead',legacy,'wrong-type-legacy'],
      ['lead_response_overdue','lead',assignment,'wrong-type-verified'],
      ['lead_needs_attention','lead_attention',legacy,'forged-generic-dedupe'],
      ['lead_needs_attention','lead_attention',other,'forged-other-owner'],
      ['lead_response_overdue','lead_assignment_response',assignment,'forged-verified-dedupe']
    ])malformed.push(await insertNotification(a,event,type,entity,key));
    const show=actor=>repo.listNotifications(ws,actor);
    const mark=(actor,n)=>repo.markNotificationRead(ws,actor,n);
    const rowIds=rows=>rows.map(n=>n.id);
    const kinds=rows=>rows.map(n=>n.related_entity_type).sort();
    const allA=await show(a);
    assert.deepEqual(kinds(allA),['lead','lead_assignment_response','lead_attention']);
    const legacyNotice=allA.find(n=>n.related_entity_type==='lead_attention'),modernNotice=allA.find(n=>n.related_entity_type==='lead_assignment_response');
    assert.equal(legacyNotice.lead_id,'legacy-a');assert.equal(modernNotice.lead_id,'verified-a');
    assert.deepEqual(kinds(await show(b)),['lead','lead_attention']);
    assert.ok(!rowIds(await show(b)).includes(normal)&&!rowIds(await show(b)).includes(legacyNotice.id));
    assert.ok(rowIds(await show(b)).includes(normalB));
    assert.deepEqual(await repo.listNotifications(foreign,a),[]);
    assert.ok(!JSON.stringify([legacyNotice,modernNotice]).includes('private-name')&&!JSON.stringify([legacyNotice,modernNotice]).includes('private-phone'));
    assert.ok(!rowIds(allA).some(n=>malformed.includes(n)));
    for(const invalid of malformed)assert.equal(await mark(a,invalid),false,'reserved malformed event/type/dedupe must never fall through generic mark');
    assert.equal(await mark(b,legacyNotice.id),false);
    assert.equal(await mark(b,modernNotice.id),false);
    assert.equal(await repo.markNotificationRead(foreign,a,normal),false);
    // Failure of one projection must not block the bell or leak stale rows.
    failingKinds.add('legacy');
    assert.deepEqual(kinds(await show(a)),['lead','lead_assignment_response']);
    failingKinds.clear();failingKinds.add('verified');
    assert.deepEqual(kinds(await show(a)),['lead','lead_attention']);
    failingKinds.add('legacy');
    assert.deepEqual(rowIds(await show(a)),[normal]);
    failConnect=true;
    assert.equal(await mark(a,normal),true,'ordinary read does not acquire projection connection');
    assert.deepEqual(rowIds(await show(a)),[normal]);
    failConnect=false;failingKinds.clear();
    assert.equal(await mark(a,legacyNotice.id),true);
    assert.equal(await mark(a,modernNotice.id),true);
    const marked=await show(a);
    assert.ok(marked.filter(n=>n.action_required).every(n=>n.is_read===true&&n.action_required===true));
    await q('UPDATE crm.leads SET assigned_agent_id=$1 WHERE id=$2',[b,legacy]);
    await q("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description,created_at) VALUES($1,$2,'Call','Actual follow-up','2020-01-02')",[modern,a]);
    const activity=(await q("SELECT id FROM crm.lead_activities WHERE lead_id=$1",[modern])).rows[0].id;
    await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_response_recorded','lead',$3,$4,'2020-01-02')",[ws,a,modern,JSON.stringify({assignment_history_id:assignment,activity_id:activity})]);
    assert.deepEqual(rowIds(await show(a)),[normal]);
    assert.equal(await mark(a,legacyNotice.id),false);
    assert.equal(await mark(a,modernNotice.id),false);
    assert.equal((await q('SELECT count(*)::int AS n FROM crm.notifications WHERE id=ANY($1::uuid[]) AND is_read',[malformed])).rows[0].n,0);
  }finally{await db.close();}
});

