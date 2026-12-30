'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {generateLeadResponseAlerts,listOpenResponseNotifications,markOpenResponseNotificationRead,startLeadResponseAlertWorker}=require('../../../backend/lead-response-alerts');

test('real PostgreSQL worker independently creates deduplicated scoped in-app alerts; read is not resolved',async()=>{
  const db=new PGlite();await db.waitReady;
  try{
    const schema=name=>fs.readFileSync(path.resolve(__dirname,'../../../db/migrations',name),'utf8');
    await db.exec(schema('002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    await db.exec(schema('017_staff_positions.sql'));
    await db.exec(schema('043_followup_task_centre_v2.sql').match(/ALTER TABLE crm\.leads\s+ADD COLUMN IF NOT EXISTS lead_temperature text;/i)[0]);
    await db.exec(schema('063_lead_response_alerts.sql'));await db.exec(schema('063_lead_response_alerts.sql'));
    const keys=['ws','foreign','team','teamForeign','admin','a','b','other','manager','noScreen','optOut','status','foreignStatus',
      'old','warning','pending','worked','legacy','bOverdue','otherOverdue','managerOwned','hidden','opted','assOld','assWarning','assPending',
      'assWorked','assLegacy','assB','assOther','assManager','assHidden','assOpted','assNew','validWork','spoof','lateWork'];
    const id=Object.fromEntries(keys.map(key=>[key,randomUUID()]));
    const q=(sql,params=[])=>db.query(sql,params);
    const client={query:q,release(){}};
    const sql={query:async(...args)=>(await q(...args)).rows,pool:{connect:async()=>client}};
    for(const key of ['ws','foreign'])await q('INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$2,$2)',[id[key],key]);
    for(const [key,w] of [['team','ws'],['teamForeign','foreign']])await q('INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$3,$3)',[id[key],id[w],key]);
    for(const [key,w,team,role,access] of [
      ['admin','ws',null,'super_admin',null],['a','ws','team','sales_agent',null],['b','ws','team','sales_agent',null],
      ['other','foreign','teamForeign','sales_agent',null],['manager','ws','team','sales_manager',null],
      ['noScreen','ws','team','sales_agent',['dashboard']],['optOut','ws','team','sales_agent',null]]){
      await q("INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id,screen_access) VALUES($1,$2,$3,$4,$3,'fixture-hash',$5,$6,$7::jsonb)",
        [id[key],id[w],key,key+'@example.invalid',role,team?id[team]:null,access?JSON.stringify(access):null]);
    }
    for(const [status,w] of [['status','ws'],['foreignStatus','foreign']])await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,'New','new')",[id[status],id[w]]);
    async function assignment(lead,ass,owner,at,{previous=null,audited=true,w='ws'}={}){
      await q("INSERT INTO crm.lead_assignment_history(id,lead_id,from_agent_id,to_agent_id,created_at,requires_action,first_action_at) VALUES($1,$2,$3,$4,$5,true,$5)",
        [id[ass],id[lead],previous?id[previous]:null,id[owner],at]);
      if(audited)await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_epoch_started','lead',$3,$4,$5)",
        [id[w],id.admin,id[lead],JSON.stringify({assignment_history_id:id[ass],requires_action:true,source:'manual'}),at]);
    }
    for(const [lead,ass,owner,at,w,audited] of [
      ['old','assOld','a','2026-12-01T00:00:00Z','ws',true],
      ['warning','assWarning','a','2026-12-01T04:00:00Z','ws',true],
      ['pending','assPending','a','2026-12-01T12:00:00Z','ws',true],
      ['worked','assWorked','a','2026-12-01T00:00:00Z','ws',true],
      ['legacy','assLegacy','a','2026-12-01T00:00:00Z','ws',false],
      ['bOverdue','assB','b','2026-12-01T00:00:00Z','ws',true],
      ['otherOverdue','assOther','other','2026-12-01T00:00:00Z','foreign',true],
      ['managerOwned','assManager','manager','2026-12-01T00:00:00Z','ws',true],
      ['hidden','assHidden','noScreen','2026-12-01T00:00:00Z','ws',true],
      ['opted','assOpted','optOut','2026-12-01T00:00:00Z','ws',true]]){
      await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,phone,assigned_team_id,assigned_agent_id,status_id,received_at,created_at,updated_at) VALUES($1,$2,$3,'private-customer','private-phone',$4,$5,$6,$7,$7,$7)",
        [id[lead],id[w],lead,w==='ws'?id.team:id.teamForeign,id[owner],w==='ws'?id.status:id.foreignStatus,at]);
      await assignment(lead,ass,owner,at,{audited,w});
    }
    async function work(lead,ass,owner,activity,at,audited){
      await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Call','private-note',$4,$5)",
        [id[activity],id[lead],id[owner],JSON.stringify({task_type:'Call',task_outcome:'Connected'}),at]);
      if(audited)await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_response_recorded','lead',$3,$4,$5)",
        [id.ws,id[owner],id[lead],JSON.stringify({assignment_history_id:id[ass],activity_id:id[activity]}),at]);
    }
    await work('worked','assWorked','a','validWork','2026-12-01T01:00:00Z',true);
    await work('old','assOld','a','spoof','2026-12-01T01:00:00Z',false);
    await q("INSERT INTO crm.notification_settings(user_id,event_key,in_app_enabled) VALUES($1,'lead_response_overdue',false)",[id.optOut]);
    const t='2026-12-02T01:00:00Z';
    const worker=startLeadResponseAlertWorker({loadContext:async()=>({sql,workspaceId:id.ws}),
      run:(client,opts)=>generateLeadResponseAlerts(client,{...opts,asOf:t,warningHours:4,limit:2})});
    try{
      const first=await worker.ready; assert.deepEqual(first,{created:2,dueSoon:0,overdue:2});
    }finally{worker.stop();}
    const tick=asOf=>generateLeadResponseAlerts(sql,{workspaceId:id.ws,asOf,warningHours:4});
    const list=(owner,asOf=t,workspace='ws')=>listOpenResponseNotifications(sql,{workspaceId:id[workspace],userId:id[owner],asOf,warningHours:4});
    assert.deepEqual(await tick(t),{created:1,dueSoon:1,overdue:0});
    assert.deepEqual(await tick(t),{created:0,dueSoon:0,overdue:0},'durable replay is idempotent');
    let a=await list('a');assert.deepEqual(new Set(a.map(row=>row.event_type)),new Set(['lead_response_due_soon','lead_response_overdue']));
    assert.deepEqual(new Set(a.map(row=>row.lead_id)),new Set(['old','warning']));
    assert.ok(a.every(row=>row.action_required&&!row.is_read));
    assert.ok(!JSON.stringify(a).includes('private-customer')&&!JSON.stringify(a).includes('private-phone'));
    assert.equal((await list('b')).length,1);
    for(const actor of ['manager','admin','other','noScreen','optOut'])assert.deepEqual(await list(actor),[]);
    assert.deepEqual(await list('a',t,'foreign'),[]);
    assert.deepEqual(await list('other',t,'foreign'),[],'other workspace not scanned');
    const warning=a.find(row=>row.lead_id==='warning');
    const read=(owner,identifier,asOf=t,workspace='ws')=>markOpenResponseNotificationRead(sql,{workspaceId:id[workspace],userId:id[owner],identifier,asOf,warningHours:4});
    assert.equal(await read('b',warning.id),false,'other owner cannot mark alert');
    assert.equal(await read('a',warning.id,t,'foreign'),false,'workspace boundary enforced');
    assert.equal(await read('a',randomUUID()),false,'missing ID does not masquerade as success');
    assert.equal(await read('a',warning.id),true,'current exact alert read succeeds');
    assert.equal(await read('a',warning.dedupe_key),true,'current durable dedupe identifier also supported');
    a=await list('a');assert.equal(a.find(row=>row.lead_id==='warning').is_read,true);
    assert.equal(a.find(row=>row.lead_id==='warning').action_required,true);
    const later='2026-12-02T04:00:00Z';
    assert.deepEqual((await list('a',later)).map(row=>row.lead_id),['old'],'obsolete warning hidden before overdue tick');
    assert.equal(await read('a',warning.id,later),false,'superseded warning read is rejected');
    assert.deepEqual(await tick(later),{created:1,dueSoon:0,overdue:1});
    a=await list('a',later);assert.equal(a.find(row=>row.lead_id==='warning').event_type,'lead_response_overdue');
    assert.equal(a.find(row=>row.lead_id==='warning').is_read,false);
    const overdueWarning=a.find(row=>row.lead_id==='warning'),oldAlert=a.find(row=>row.lead_id==='old');
    await work('warning','assWarning','a','lateWork','2026-12-02T04:15:00Z',true);
    assert.deepEqual((await list('a','2026-12-02T05:00:00Z')).map(row=>row.lead_id),['old'],'verified work resolves alarm independently of read state');
    assert.equal(await read('a',overdueWarning.id,'2026-12-02T05:00:00Z'),false,'resolved alert read rejected');
    assert.equal((await q('SELECT is_read FROM crm.notifications WHERE id=$1',[overdueWarning.id])).rows[0].is_read,false);
    await assignment('old','assNew','b','2026-12-02T05:00:00Z',{previous:'a'});
    await q('UPDATE crm.leads SET assigned_agent_id=$1 WHERE id=$2',[id.b,id.old]);
    assert.deepEqual(await list('a','2026-12-02T06:00:00Z'),[],'reassignment hides former owner alert immediately');
    assert.equal(await read('a',oldAlert.id,'2026-12-02T06:00:00Z'),false,'reassigned alert read rejected');
    assert.equal((await q('SELECT is_read FROM crm.notifications WHERE id=$1',[oldAlert.id])).rows[0].is_read,false);
    assert.ok(!(await list('b','2026-12-02T06:00:00Z')).some(row=>row.lead_id==='old'),'fresh assignment not overdue');
    const next='2026-12-03T06:00:00Z';await tick(next);
    assert.ok((await list('b',next)).some(row=>row.lead_id==='old'&&row.assignment_id===id.assNew));
    const newAlert=(await list('b',next)).find(row=>row.lead_id==='old');
    assert.equal(await read('b',newAlert.id,next),true);
    await q("UPDATE crm.users SET screen_access='[]'::jsonb WHERE id=$1",[id.b]);
    assert.deepEqual(await list('b',next),[],'screen permission revocation hides durable rows');
    assert.equal(await read('b',newAlert.id,next),false,'screen revoked read rejected');
    const [allRows]=await sql.query("SELECT count(*)::int AS n FROM crm.notifications WHERE related_entity_type='lead_assignment_response'");
    assert.ok(allRows.n>=4,'durable rows retained even when read or operationally resolved');
    await q("DELETE FROM crm.notification_definitions WHERE event_key='lead_response_due_soon'");
    await assert.rejects(generateLeadResponseAlerts(sql,{workspaceId:id.ws}),
      error=>error.code==='LEAD_RESPONSE_ALERT_DEFINITIONS_MISSING','missing migration/configuration must not masquerade as a successful zero-alert tick');
  }finally{await db.close();}
});
