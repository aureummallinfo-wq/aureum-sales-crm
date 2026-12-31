'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {generateLeadResponseAlerts,listOpenResponseNotifications,markOpenResponseNotificationRead,startLeadResponseAlertWorker}=require('../../../backend/lead-response-alerts');
const {currentActionProjectionSql}=require('../../../backend/db/lead-action-queue-repository');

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
    const preview=await generateLeadResponseAlerts(sql,{workspaceId:id.ws,asOf:t,warningHours:4,limit:2,dryRun:true});
    assert.equal(preview.created,0);assert.equal(preview.wouldCreate,2);
    assert.equal(preview.dueSoon,0);assert.equal(preview.overdue,2);assert.equal(preview.scanned,7);
    assert.ok(preview.dryRun&&preview.capped&&preview.durationMs>=0);
    assert.equal((await q("SELECT count(*)::int AS n FROM crm.notifications WHERE related_entity_type='lead_assignment_response'")).rows[0].n,0,'read-only mode does not insert anything');
    const fullPreview=await generateLeadResponseAlerts(sql,{workspaceId:id.ws,asOf:t,warningHours:4,dryRun:true});
    assert.equal(fullPreview.wouldCreate,3);assert.equal(fullPreview.dueSoon,1);assert.equal(fullPreview.overdue,2);
    assert.equal(fullPreview.capped,false);
    const worker=startLeadResponseAlertWorker({loadContext:async()=>({sql,workspaceId:id.ws}),
      run:(client,opts)=>generateLeadResponseAlerts(client,{...opts,asOf:t,warningHours:4,limit:2})});
    try{
      const first=await worker.ready; assert.deepEqual(first,{created:2,dueSoon:0,overdue:2,scanned:7,nextCursor:null});
    }finally{worker.stop();}
    const tick=asOf=>generateLeadResponseAlerts(sql,{workspaceId:id.ws,asOf,warningHours:4});
    const list=(owner,asOf=t,workspace='ws')=>listOpenResponseNotifications(sql,{workspaceId:id[workspace],userId:id[owner],asOf,warningHours:4});
    assert.deepEqual(await tick(t),{created:1,dueSoon:1,overdue:0,scanned:7,nextCursor:null});
    assert.deepEqual(await tick(t),{created:0,dueSoon:0,overdue:0,scanned:7,nextCursor:null},'durable replay is idempotent');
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
    await q("INSERT INTO crm.notification_settings(user_id,event_key,in_app_enabled) VALUES($1,'lead_response_due_soon',false)",[id.a]);
    assert.deepEqual((await list('a')).map(row=>row.lead_id),['old'],'preference change hides an already generated alert');
    assert.equal(await read('a',warning.id),false,'disabled alert preference also denies read');
    await q("UPDATE crm.notification_settings SET in_app_enabled=true WHERE user_id=$1 AND event_key='lead_response_due_soon'",[id.a]);
    assert.ok((await list('a')).some(row=>row.id===warning.id),'restoring preferences restores the current durable alert');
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
    assert.deepEqual(await tick(later),{created:1,dueSoon:0,overdue:1,scanned:7,nextCursor:null});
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

    // A large proportion of unverifiable legacy leads must not consume the
    // alert candidate budget permanently. Put a valid epoch at the end of the
    // keyset, then walk small pages; actual scanned rows are bounded independently
    // of successful inserts and all intervening pages advance.
    await q(`INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,phone,assigned_team_id,assigned_agent_id,status_id,received_at,created_at,updated_at)
      SELECT gen_random_uuid(),$1,'scan-legacy-'||n,'legacy-fixture','fixture-phone',$2,$3,$4,
        '2026-11-01'::timestamptz,'2026-11-01'::timestamptz,'2026-11-01'::timestamptz
      FROM generate_series(1,30) n`,[id.ws,id.team,id.a,id.status]);
    id.lastCandidate='ffffffff-ffff-4fff-afff-ffffffffffff';
    id.lastAssignment=randomUUID();
    await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,phone,assigned_team_id,assigned_agent_id,status_id,received_at,created_at,updated_at) VALUES($1,$2,'last-candidate','fixture','fixture-phone',$3,$4,$5,$6,$6,$6)",
      [id.lastCandidate,id.ws,id.team,id.a,id.status,'2026-12-01T00:00:00Z']);
    await assignment('lastCandidate','lastAssignment','a','2026-12-01T00:00:00Z');
    let previewCursor=null,previewCount=0,previewPages=0;
    do{
      const page=await generateLeadResponseAlerts(sql,{workspaceId:id.ws,asOf:next,warningHours:4,limit:1,scanLimit:5,cursor:previewCursor,dryRun:true});
      assert.ok(page.scanned<=5);assert.equal(page.created,0);
      assert.ok(page.nextCursor===null||page.nextCursor!==previewCursor,'preview advances without inserting dedupe keys');
      previewCursor=page.nextCursor;previewCount+=page.wouldCreate;previewPages++;
      assert.ok(previewPages<20);
    }while(previewCursor!==null);
    assert.equal(previewCount,1);
    assert.equal((await q("SELECT count(*)::int AS n FROM crm.notifications WHERE related_entity_id=$1",[id.lastAssignment])).rows[0].n,0);
    let cursor=null,pages=0,created=0;
    do{
      const page=await generateLeadResponseAlerts(sql,{workspaceId:id.ws,asOf:next,warningHours:4,limit:1,scanLimit:5,cursor});
      assert.ok(page.scanned<=5,'each tick bounds examined leads, not just inserted rows');
      assert.ok(page.created<=1);
      cursor=page.nextCursor;created+=page.created;
      pages++;
      assert.ok(pages<20,'cursor must make progress through many zero-result pages');
    }while(cursor!==null);
    assert.ok(pages>=7,'enough distinct pages traversed to reach the valid epoch');
    assert.equal(created,1,'the valid late-page assignment is not starved');
    assert.ok((await list('a',next)).some(row=>row.assignment_id===id.lastAssignment));
    assert.equal((await q("SELECT count(*)::int AS n FROM crm.notifications WHERE related_entity_id=$1",[id.lastAssignment])).rows[0].n,1);

    // Terminal opportunity states affect only the alert, not the verified ART
    // result. Closing without qualifying work must not manufacture a response.
    const wonStatus=randomUUID(),lostStatus=randomUUID(),invalidStatus=randomUUID();
    for(const [statusId,name,slug] of [[wonStatus,'Closed Won','closed-won'],[lostStatus,'Closed Lost','closed-lost'],[invalidStatus,'Invalid','invalid']]){
      await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,$3,$4)",[statusId,id.ws,name,slug]);
    }
    const lastAlert=(await list('a',next)).find(row=>row.assignment_id===id.lastAssignment);
    await q('UPDATE crm.leads SET status_id=$1 WHERE id=$2',[wonStatus,id.lastCandidate]);
    assert.ok(!(await list('a',next)).some(row=>row.id===lastAlert.id),'terminal lead hides existing durable alert');
    assert.equal(await read('a',lastAlert.id,next),false,'terminal lead has no actionable alert to mark read');
    assert.equal((await q('SELECT is_read FROM crm.notifications WHERE id=$1',[lastAlert.id])).rows[0].is_read,false);
    const unchanged=await q(`WITH ${currentActionProjectionSql({scopeSql:'l.id=$4::uuid'})}
      SELECT state,first_response_at FROM action_projection`,[id.ws,next,4,id.lastCandidate]);
    assert.deepEqual(unchanged.rows,[{state:'overdue_untouched',first_response_at:null}],'strict ART evidence remains unresolved and unmodified by closure');

    const fixtures=[
      ['lostLead',lostStatus,{},null,false],
      ['invalidLead',invalidStatus,{},null,false],
      ['taggedLead',id.status,{tags:['Not Interested']},null,false],
      ['legacyTagged',id.status,{tags:'Warm|closed_lost'},null,false],
      ['linkedClosed',id.status,{},['Closed Lost',{},null],false],
      ['linkedTagged',id.status,{},['Qualified',{tags:['Closed Won']},null],false],
      ['linkedOpen',id.status,{},['Qualified',{},null],true],
      ['linkedDeleted',id.status,{},['Closed Won',{},next],true]
    ];
    for(const [key,status,metadata,client] of fixtures){
      id[key]=randomUUID();id[key+'Assignment']=randomUUID();
      await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,phone,assigned_team_id,assigned_agent_id,status_id,metadata,received_at,created_at,updated_at) VALUES($1,$2,$3,'fixture','fixture-phone',$4,$5,$6,$7::jsonb,$8,$8,$8)",
        [id[key],id.ws,key,id.team,id.a,status,JSON.stringify(metadata),'2026-12-01T00:00:00Z']);
      await assignment(key,key+'Assignment','a','2026-12-01T00:00:00Z');
      if(client)await q("INSERT INTO crm.customers(workspace_id,lead_id,full_name,customer_status,metadata,deleted_at) VALUES($1,$2,'fixture',$3,$4::jsonb,$5)",
        [id.ws,id[key],client[0],JSON.stringify(client[1]),client[2]]);
    }
    const closurePass=await generateLeadResponseAlerts(sql,{workspaceId:id.ws,asOf:next,warningHours:4});
    assert.equal(closurePass.created,2,'only active opportunities receive newly generated alerts');
    const currentAlerts=await list('a',next);
    for(const [key,,,,expected] of fixtures){
      assert.equal(currentAlerts.some(row=>row.assignment_id===id[key+'Assignment']),expected,key);
      assert.equal((await q("SELECT count(*)::int AS n FROM crm.notifications WHERE related_entity_id=$1",[id[key+'Assignment']])).rows[0].n,expected?1:0,key);
    }
    const linkedAlert=currentAlerts.find(row=>row.assignment_id===id.linkedOpenAssignment);
    await q("UPDATE crm.customers SET customer_status='Closed Won' WHERE lead_id=$1",[id.linkedOpen]);
    assert.ok(!(await list('a',next)).some(row=>row.id===linkedAlert.id),'active linked client closure suppresses previously generated lead alert');
    assert.equal(await read('a',linkedAlert.id,next),false,'linked client closure rejects stale alert read');

    await q("DELETE FROM crm.notification_definitions WHERE event_key='lead_response_due_soon'");
    await assert.rejects(generateLeadResponseAlerts(sql,{workspaceId:id.ws}),
      error=>error.code==='LEAD_RESPONSE_ALERT_DEFINITIONS_MISSING','missing migration/configuration must not masquerade as a successful zero-alert tick');
  }finally{await db.close();}
});
