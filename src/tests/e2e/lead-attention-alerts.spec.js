'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {ATTENTION_EVENT,ATTENTION_TYPE,generateLeadAttentionAlerts,listOpenAttentionNotifications,
  markOpenAttentionNotificationRead}=require('../../../backend/lead-attention-alerts');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');

test('bounded generic legacy lead reminders are current, scoped, idempotent and independent of ART',async()=>{
  const db=new PGlite();await db.waitReady;
  try{
    const schema=name=>fs.readFileSync(path.resolve(__dirname,'../../../db/migrations',name),'utf8');
    await db.exec(schema('002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    await db.exec(schema('005_tasks.sql'));
    await db.exec(schema('017_staff_positions.sql'));
    await db.exec(schema('061_new_lead_evidence_indexes.sql'));
    await db.exec(schema('063_lead_response_alerts.sql'));
    await db.exec(schema('064_lead_attention_alerts.sql'));
    await db.exec(schema('064_lead_attention_alerts.sql')); // idempotent
    const q=(sql,params=[])=>db.query(sql,params);
    const client={query:q,release(){}};
    const sql={query:async(...args)=>(await q(...args)).rows,pool:{connect:async()=>client}};
    const ws=id(1000),foreign=id(2000),team=id(3000),otherTeam=id(3001);
    const admin=id(4000),a=id(4001),b=id(4002),off=id(4003),hidden=id(4004),inactive=id(4005),manager=id(4006),other=id(4007);
    const newStatus=id(5000),closedStatus=id(5001),foreignStatus=id(5002);
    for(const workspace of [ws,foreign])await q('INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$1::uuid::text,$1::uuid::text)',[workspace]);
    for(const [id,w] of [[team,ws],[otherTeam,foreign]])await q('INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$1::uuid::text,$1::uuid::text)',[id,w]);
    for(const [actor,w,assignedTeam,role,screen,status] of [
      [admin,ws,team,'super_admin',null,'active'],[a,ws,team,'sales_agent',null,'active'],[b,ws,team,'sales_agent',null,'active'],
      [off,ws,team,'sales_agent',null,'active'],[hidden,ws,team,'sales_agent',['dashboard'],'active'],
      [inactive,ws,team,'sales_agent',null,'inactive'],[manager,ws,team,'sales_manager',null,'active'],
      [other,foreign,otherTeam,'sales_agent',null,'active']]){
      await q(`INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id,screen_access,status)
        VALUES($1,$2,$1::uuid::text,$1::uuid::text||'@example.invalid','Fixture Agent','fixture-hash',$3,$4,$5::jsonb,$6)`,
        [actor,w,role,assignedTeam,screen?JSON.stringify(screen):null,status]);
    }
    for(const [status,w,name] of [[newStatus,ws,'New'],[closedStatus,ws,'Closed Won'],[foreignStatus,foreign,'New']]){
      await q('INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,$3,$3)',[status,w,name]);
    }
    async function lead(n,owner,options={}){
      const workspace=options.workspace||ws,assignedTeam=workspace===ws?team:otherTeam,status=options.status||(workspace===ws?newStatus:foreignStatus);
      await q(`INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,phone,assigned_team_id,assigned_agent_id,status_id,metadata,received_at,created_at,updated_at)
        VALUES($1,$2,$3,'private-name','private-contact',$4,$5,$6,$7::jsonb,'2020-01-01','2020-01-01','2020-01-01')`,
        [id(n),workspace,'lead-'+n,assignedTeam,owner,status,JSON.stringify(options.metadata||{})]);
    }
    await lead(1,a);await lead(2,a);await lead(3,b);await lead(4,a);
    await lead(5,a); // prior owner's recorded call: not lifetime-NEW
    await lead(6,a,{metadata:{tags:['Closed Won']}});
    await lead(7,a,{status:closedStatus});
    await lead(8,hidden);
    await lead(9,inactive);
    await lead(10,off);
    await lead(11,manager);
    await lead(12,other,{workspace:foreign});
    await lead(13,null);
    await lead(14,a); // known assignment marker: no generic reminder
    await lead(15,a); // linked client now progressed
    await lead(16,a,{metadata:{last_contacted_at:'2020-01-01T01:00:00Z'}});
    await lead(17,a); // task record
    await lead(18,a); // soft-deleted note is still lifetime work
    await lead(19,a); // old assignment history without attestation is allowed
    await lead(20,a); // soft-deleted lead
    await lead(21,b); // later cursor page still reached
    await q("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description) VALUES($1,$2,'Call','Previous owner worked here')",[id(5),b]);
    await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,$2,'lead_assignment_epoch_started','lead',$3,$4::jsonb)",[ws,admin,id(14),JSON.stringify({assignment_history_id:id(9000)})]);
    await q("INSERT INTO crm.customers(workspace_id,lead_id,full_name,customer_status) VALUES($1,$2,'Fixture','Qualified')",[ws,id(15)]);
    await q("INSERT INTO crm.tasks(workspace_id,legacy_id,title,created_by,lead_id) VALUES($1,'fixture','Fixture task',$2,$3)",[ws,a,id(17)]);
    await q("INSERT INTO crm.lead_notes(lead_id,author_user_id,note,deleted_at) VALUES($1,$2,'Historical note',now())",[id(18),a]);
    await q("INSERT INTO crm.lead_assignment_history(lead_id,to_agent_id,created_at,requires_action) VALUES($1,$2,'2020-01-01',true)",[id(19),a]);
    await q('UPDATE crm.leads SET deleted_at=now() WHERE id=$1',[id(20)]);
    await q('INSERT INTO crm.notification_settings(user_id,event_key,in_app_enabled) VALUES($1,$2,false)',[off,ATTENTION_EVENT]);

    const tick=(cursor=null,limit=4,writeLimit=2)=>generateLeadAttentionAlerts(sql,{workspaceId:ws,cursor,limit,writeLimit});
    assert.deepEqual(await generateLeadAttentionAlerts(sql,{workspaceId:ws,limit:4,writeLimit:2,dryRun:true}),
      {created:0,scanned:4,wouldCreate:4,nextCursor:id(4)},'read-only preview counts all eligible on page, advances regardless of write cap');
    assert.equal((await q('SELECT count(*)::int AS n FROM crm.notifications')).rows[0].n,0,'preview writes nothing');
    assert.deepEqual(await tick(),{created:2,scanned:4,nextCursor:null},'write cap holds cursor on first page');
    assert.deepEqual(await tick(),{created:2,scanned:4,nextCursor:null},'dedupe drains remaining first-page rows');
    const drained=await tick();assert.deepEqual(drained,{created:0,scanned:4,nextCursor:id(4)},'underfilled page advances');
    let cursor=drained.nextCursor;
    for(let i=0;i<20&&cursor;i++){
      const result=await tick(cursor);assert.ok(result.scanned<=4&&result.created<=2);cursor=result.nextCursor;
    }
    assert.equal(cursor,null,'bounded keyset reaches end instead of starvation');
    const list=actor=>listOpenAttentionNotifications(sql,{workspaceId:ws,userId:actor});
    const read=(actor,key)=>markOpenAttentionNotificationRead(sql,{workspaceId:ws,userId:actor,identifier:key});
    const alertLeads=rows=>rows.map(row=>row.lead_id).sort();
    let aRows=await list(a);
    assert.deepEqual(alertLeads(aRows),['lead-1','lead-19','lead-2','lead-4']);
    assert.deepEqual(alertLeads(await list(b)),['lead-21','lead-3']);
    for(const actor of [admin,off,hidden,inactive,manager,other])assert.deepEqual(await list(actor),[]);
    assert.deepEqual(await listOpenAttentionNotifications(sql,{workspaceId:foreign,userId:a}),[]);
    assert.ok(aRows.every(n=>n.event_type===ATTENTION_EVENT&&n.related_entity_type===ATTENTION_TYPE&&n.action_required===true&&!n.is_read));
    const payload=JSON.stringify(aRows);
    assert.ok(!payload.includes('private-name')&&!payload.includes('private-contact'));
    assert.ok(aRows.every(n=>!('assignment_id' in n)&&!('assigned_at' in n)&&!('deadline_at' in n)&&!('response_state' in n)));
    // Marking read is not work; actual evidence/transfer/ineligibility hides it.
    const original=aRows.find(n=>n.lead_id==='lead-1');
    const moving=aRows.find(n=>n.lead_id==='lead-2');
    const closing=aRows.find(n=>n.lead_id==='lead-4');
    const legacy=aRows.find(n=>n.lead_id==='lead-19');
    assert.equal(await read(b,original.id),false);
    assert.equal(await read(a,id(99999)),false);
    assert.equal(await markOpenAttentionNotificationRead(sql,{workspaceId:foreign,userId:a,identifier:original.id}),false);
    assert.equal(await read(a,original.dedupe_key),true);
    assert.equal((await list(a)).find(n=>n.id===original.id).is_read,true);
    assert.equal((await list(a)).find(n=>n.id===original.id).action_required,true);
    await q("INSERT INTO crm.lead_notes(lead_id,author_user_id,note) VALUES($1,$2,'Actual note')",[id(1),a]);
    assert.equal(await read(a,original.id),false);
    await q('UPDATE crm.leads SET assigned_agent_id=$1 WHERE id=$2',[b,id(2)]);
    assert.equal(await read(a,moving.id),false);
    await q('UPDATE crm.leads SET status_id=$1 WHERE id=$2',[closedStatus,id(4)]);
    assert.equal(await read(a,closing.id),false);
    assert.deepEqual(alertLeads(await list(a)),['lead-19']);
    // If a genuine modern assignment marker is created later, generic notice
    // must disappear without modifying any strict ART report evidence.
    await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,$2,'lead_assignment_epoch_started','lead',$3,$4::jsonb)",[ws,admin,id(19),JSON.stringify({assignment_history_id:id(9100)})]);
    assert.deepEqual(await list(a),[]);
    assert.equal(await read(a,legacy.id),false);
    assert.equal((await q('SELECT count(*)::int AS n FROM crm.lead_assignment_history')).rows[0].n,1,'no assignment backfill');
    assert.equal((await q("SELECT count(*)::int AS n FROM crm.audit_events WHERE action='lead_assignment_response_recorded'")).rows[0].n,0,'no fake ART work');
    // Newly current owner is separately scoped, never reusing former owner's alert.
    await tick();
    const newOwner=(await list(b)).find(n=>n.lead_id==='lead-2');
    assert.ok(newOwner&&!newOwner.is_read&&newOwner.id!==moving.id);
    await q('INSERT INTO crm.notification_settings(user_id,event_key,in_app_enabled) VALUES($1,$2,false)',[b,ATTENTION_EVENT]);
    assert.deepEqual(await list(b),[]);
    assert.equal(await read(b,newOwner.id),false);
    await q('UPDATE crm.notification_settings SET in_app_enabled=true WHERE user_id=$1 AND event_key=$2',[b,ATTENTION_EVENT]);
    assert.ok((await list(b)).some(n=>n.id===newOwner.id));
    await q('UPDATE crm.notification_definitions SET is_active=false WHERE event_key=$1',[ATTENTION_EVENT]);
    assert.deepEqual(await list(b),[]);
    assert.equal(await read(b,newOwner.id),false);
    assert.deepEqual(await tick(),{created:0,scanned:0,nextCursor:null});
    await q('UPDATE crm.notification_definitions SET is_active=true WHERE event_key=$1',[ATTENTION_EVENT]);
    await q("UPDATE crm.users SET screen_access='[]'::jsonb WHERE id=$1",[b]);
    assert.deepEqual(await list(b),[]);
    assert.equal(await read(b,newOwner.id),false);
    await q('DELETE FROM crm.notification_definitions WHERE event_key=$1',[ATTENTION_EVENT]);
    await assert.rejects(tick(),error=>error.code==='LEAD_ATTENTION_DEFINITION_MISSING');
  }finally{await db.close();}
});
test('attention alerts fail closed without transactional PostgreSQL client',async()=>{
  await assert.rejects(generateLeadAttentionAlerts({}, {workspaceId:id(1)}),/transactional PostgreSQL/);
  assert.deepEqual(await listOpenAttentionNotifications({}, {workspaceId:id(1),userId:id(2)}),[]);
  assert.equal(await markOpenAttentionNotificationRead({}, {workspaceId:id(1),userId:id(2),identifier:'abc'}),false);
});

