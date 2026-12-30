'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {currentActionProjectionSql,createLeadActionQueueRepository,readQueueFilters,readBatchLeadIds,responseDueSoonHours}=require('../../../backend/db/lead-action-queue-repository');
const uid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const root=path.resolve(__dirname,'../../..');

test('queue filter validation and configured warning boundary',()=>{
  assert.equal(responseDueSoonHours(''),4);
  assert.equal(responseDueSoonHours('6'),6);
  assert.equal(responseDueSoonHours('99'),4);
  assert.deepEqual(readBatchLeadIds(new URLSearchParams('leadIds=L1,L2&leadIds=L2,L3')),['L1','L2','L3']);
  assert.throws(()=>readBatchLeadIds(Array.from({length:101},(_,i)=>'L'+i)),{status:400});
  assert.throws(()=>readBatchLeadIds(new URLSearchParams()),{status:400});
  assert.deepEqual(readQueueFilters({page:'2',pageSize:'25',state:'needs_action',agentId:'A'}),{page:2,pageSize:25,state:'needs_action',agentId:'A',teamId:null});
  for(const invalid of [{page:'0'},{pageSize:'101'},{state:'wat'},{agentId:'a'.repeat(201)}]) assert.throws(()=>readQueueFilters(invalid),{status:400});
});

test('actual PostgreSQL queue: verified epoch, exact 24h boundary, actor binding, complete totals and scope', async()=>{
  const db=new PGlite();
  const schema=fs.readFileSync(path.join(root,'db/migrations/002_production_crm_schema.sql'),'utf8').replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m,'');
  const [w,foreign,ta,tb,tc,a,b,c,ma,admin,otherAdmin,inactive]=[1,2,3,4,5,6,7,8,9,10,11,12].map(uid);
  const now=new Date(Date.now()-5000);
  const ts=hours=>new Date(+now-hours*3600000).toISOString();
  const query=(q,args=[])=>db.query(q,args);
  const marker=async(l,h,actor,activity,stamp)=>{
    await query("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,$3,'lead',$4,$5::jsonb,$6)",[w,actor,activity?'lead_assignment_response_recorded':'lead_assignment_epoch_started',l,JSON.stringify({assignment_history_id:h,...(activity?{activity_id:activity}:{requires_action:true})}),stamp]);
  };
  let seq=100;
  async function lead(n,owner,team,hours,options={}){
    const id=uid(n);
    await query('INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id,email,phone,received_at,status_id,deleted_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,options.workspace||w,'L'+n,'Synthetic '+n,owner,team,'private@example.invalid','123456789',ts(100),options.status||null,options.deleted?ts(2):null]);
    let h=null;
    if(hours!==null){
      h=uid(seq++);
      await query('INSERT INTO crm.lead_assignment_history(id,lead_id,to_agent_id,to_team_id,requires_action,first_action_at,created_at) VALUES($1,$2,$3,$4,true,$5,$6)',[h,id,owner,team,options.legacyStamp?ts(1):null,ts(hours)]);
      if(!options.unaudited&&(!options.workspace||options.workspace===w)) await marker(id,h,owner,null,ts(hours));
    }
    return {id,h};
  }
  async function response(record,actor,hours,{audit=true,activityType='Call',binding=record.h}={}){
    const act=uid(seq++);
    await query('INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)',[act,record.id,actor,activityType,'synthetic',JSON.stringify({task_type:activityType,task_outcome:'Not Answered'}),ts(hours)]);
    if(audit) await marker(record.id,binding,actor,act,ts(hours));
  }
  try{
    await db.exec(schema);
    // Match exact allowed values in migration 043.
    await db.exec("ALTER TABLE crm.leads ADD COLUMN lead_temperature text CHECK (lead_temperature IS NULL OR lead_temperature IN ('very_cold','cold','moderate','hot','very_hot'))");
    for(const [id,name] of [[w,'test'],[foreign,'other']]) await query('INSERT INTO crm.workspaces(id,name) VALUES($1,$2)',[id,name]);
    for(const [id,ws,name] of [[ta,w,'A Team'],[tb,w,'B Team'],[tc,foreign,'Other Team']]) await query('INSERT INTO crm.teams(id,workspace_id,name,legacy_id) VALUES($1,$2,$3,$4)',[id,ws,name,'T'+id.slice(-2)]);
    for(const [id,ws,role,team,status] of [[a,w,'sales_agent',ta,'active'],[b,w,'sales_agent',ta,'active'],[c,w,'sales_agent',tb,'active'],[ma,w,'sales_manager',ta,'active'],[admin,w,'super_admin',null,'active'],[otherAdmin,foreign,'super_admin',null,'active'],[inactive,w,'sales_agent',ta,'inactive']]){
      await query('INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id,status,legacy_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,ws,id+'@example.invalid','Agent '+id.slice(-2),'x',role,team,status,'U'+id.slice(-2)]);
    }
    const terminal=uid(13);
    await query("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,'Closed Won','closed-won')",[terminal,w]);
    await lead(20,a,ta,25); // overdue
    await lead(21,a,ta,24); // exact threshold
    await lead(22,a,ta,20); // warning boundary
    await lead(23,a,ta,10); // pending
    await lead(24,a,ta,null); // unknown no history
    await lead(25,a,ta,40,{unaudited:true,legacyStamp:true}); // poisoned legacy stamp -> unknown
    const timely=await lead(26,a,ta,50); await response(timely,a,26); // exact 24h response within SLA
    const late=await lead(27,a,ta,50); await response(late,a,25);
    const generic=await lead(28,a,ta,30); await response(generic,a,29,{audit:false,activityType:'Note added'}); // generic note doesn't resolve
    const stale=await lead(29,a,ta,30); await response(stale,b,29); // foreign actor marker ignored
    await lead(30,a,ta,30,{status:terminal}); // no blanket terminal exemption
    await lead(31,b,ta,30);
    await lead(32,c,tb,30);
    await lead(33,inactive,ta,30);
    await lead(34,a,ta,30,{deleted:true});
    await lead(35,c,tc,30,{workspace:foreign});
    await lead(36,null,ta,null);
    // Return to same owner: verified old A response is not evidence on new A assignment.
    const returned=await lead(37,a,ta,48); await response(returned,a,47);
    const second=uid(seq++),third=uid(seq++);
    await query('INSERT INTO crm.lead_assignment_history(id,lead_id,from_agent_id,to_agent_id,requires_action,created_at) VALUES($1,$2,$3,$4,true,$5),($6,$2,$4,$3,true,$7)',[second,returned.id,a,b,ts(40),third,ts(1)]);
    await marker(returned.id,second,ma,null,ts(40)); await marker(returned.id,third,ma,null,ts(1));

    const corrupted=await lead(38,a,ta,30);await marker(corrupted.id,corrupted.h,a,uid(999),ts(29));
    await query("UPDATE crm.leads SET lead_temperature='hot' WHERE id=ANY($1::uuid[])",[[20,23,25,26,31].map(uid)]);
    await query("UPDATE crm.leads SET lead_temperature='very_hot' WHERE id=$1",[uid(22)]);
    await lead(39,c,ta,30); // active owner belongs to a different team than the lead
    const exact=(await query(`WITH ${currentActionProjectionSql()} SELECT lead_public_id,state,first_response_at FROM action_projection ORDER BY lead_public_id`,[w,now.toISOString(),4])).rows;
    const map=Object.fromEntries(exact.map(row=>[row.lead_public_id,row.state]));
    assert.deepEqual(map,{L20:'overdue_untouched',L21:'overdue_untouched',L22:'due_soon',L23:'pending',L24:'unknown',L25:'unknown',L26:'timely',L27:'worked_late',L28:'overdue_untouched',L29:'overdue_untouched',L30:'overdue_untouched',L31:'overdue_untouched',L32:'overdue_untouched',L37:'pending',L38:'unknown',L39:'overdue_untouched'});

    const sql={pool:{connect:async()=>({query:(q,p)=>query(q,p),release(){}})}};
    const repo=createLeadActionQueueRepository(sql,{dueSoonHours:4});
    const user=(id,role,workspace_id=w)=>({id,role,workspace_id});
    const load=(u,filters={})=>repo.load({workspaceId:w,user:u,filters});
    const own=await load(user(a,'sales_agent'),{pageSize:2});
    assert.equal(own.summary.assignedCount,13); assert.equal(own.items.length,2);
    assert.equal(own.pagination.total,13); assert.equal(own.pagination.pages,7);
    assert.equal(own.summary.unknown,3); assert.equal(own.summary.timely,1); assert.equal(own.summary.workedLate,1);
    assert.equal(own.agentBreakdown.length,1); assert.equal(own.agentBreakdown[0].agentId,'U06');
    assert.equal(own.items[0].agentId,'U06'); assert.equal(own.items[0].state,'overdue_untouched');
    assert.ok(!JSON.stringify(own).includes('private@example.invalid')&&!JSON.stringify(own).includes('123456789'));
    assert.equal(own.summary.hotAtRisk,2);
    const hot=await load(user(a,'sales_agent'),{state:'hot_at_risk'});
    assert.equal(hot.pagination.total,2);assert.equal(hot.summary.hotAtRisk,2);assert.deepEqual(new Set(hot.items.map(i=>i.leadId)),new Set(['L20','L22']));
    const overdue=await load(user(a,'sales_agent'),{pageSize:1,state:'overdue_untouched'});
    assert.equal(overdue.summary.assignedCount,13); assert.equal(overdue.pagination.total,5); assert.equal(overdue.items.length,1);
    const ownUnknown=await load(user(a,'sales_agent'),{state:'unknown'});
    assert.ok(ownUnknown.items.filter(row=>row.leadId!=='L38').every(row=>row.assignedAt===null&&row.dueAt===null&&row.firstResponseAt===null));
    const broken=ownUnknown.items.find(row=>row.leadId==='L38');assert.equal(broken.reason,'Qualifying response history is incomplete');assert.ok(broken.assignedAt&&broken.dueAt);
    const batch=await repo.loadStates({workspaceId:w,user:user(a,'sales_agent'),filters:new URLSearchParams('leadIds=L20,L24,L31,L34,L35,L36')});
    assert.deepEqual(new Set(batch.items.map(i=>i.leadId)),new Set(['L20','L24']));
    assert.deepEqual(Object.keys(batch).sort(),['asOf','items','policy']);
    assert.ok(batch.items.every(i=>!Object.hasOwn(i,'leadName')&&!Object.hasOwn(i,'agentId')));
    const manager=await load(user(ma,'sales_manager'));
    assert.equal(manager.summary.assignedCount,14);assert.equal(manager.summary.hotAtRisk,3);assert.equal(manager.summary.ownerScopeDrift,1);
    assert.ok(!JSON.stringify(manager).includes('Synthetic 39'));
    assert.ok(!JSON.stringify(manager.agentBreakdown).includes('U08'));
    const ownDrift=await load(user(c,'sales_agent'));assert.equal(ownDrift.summary.assignedCount,2);assert.equal(ownDrift.summary.ownerScopeDrift,0);assert.ok(ownDrift.items.some(i=>i.leadId==='L39')); assert.deepEqual(new Set(manager.items.map(i=>i.agentId)),new Set(['U06','U07']));
    const company=await load(user(admin,'super_admin'));
    assert.equal(company.summary.assignedCount,15);assert.equal(company.summary.ownerScopeDrift,1);
    assert.ok(!company.items.some(i=>i.leadId==='L39'));
    const driftTeam=await load(user(admin,'super_admin'),{teamId:'T03'});assert.equal(driftTeam.summary.ownerScopeDrift,1);
    const driftOwner=await load(user(admin,'super_admin'),{agentId:'U08',teamId:'T03'});assert.equal(driftOwner.summary.ownerScopeDrift,1);assert.equal(driftOwner.summary.assignedCount,0);assert.equal(driftOwner.agentBreakdown.length,0);
    assert.equal(company.teamBreakdown.length,2);
    const specific=await load(user(admin,'super_admin'),{agentId:'U08',teamId:'T04'});
    assert.equal(specific.summary.assignedCount,1);assert.equal(specific.items[0].leadId,'L32');
    for(const [identity,filters] of [
      [user(a,'sales_agent'),{agentId:'U07'}],
      [user(ma,'sales_manager'),{agentId:'U08'}],
      [user(ma,'sales_manager'),{teamId:'T04'}],
      [user(otherAdmin,'super_admin',foreign),{}],
      [user(a,'super_admin'),{}],
      [user(inactive,'sales_agent'),{}],
      [user(a,'hr'),{}],
      [user(a,'project_manager'),{}]
    ]) await assert.rejects(()=>load(identity,filters),{status:403});
    // Empty legacy IDs use nonempty database IDs for lead/agent/team deep links.
    await query("UPDATE crm.leads SET legacy_id='' WHERE id=$1",[uid(32)]);
    await query("UPDATE crm.users SET legacy_id='' WHERE id=$1",[c]);
    await query("UPDATE crm.teams SET legacy_id='' WHERE id=$1",[tb]);
    const fallback=await load(user(admin,'super_admin'),{agentId:c,teamId:tb});
    assert.equal(fallback.items[0].leadId,uid(32)); assert.equal(fallback.items[0].agentId,c); assert.equal(fallback.items[0].teamId,tb);
    const batchFallback=await repo.loadStates({workspaceId:w,user:user(c,'sales_agent'),filters:new URLSearchParams('leadIds='+uid(32))});
    assert.equal(batchFallback.items[0].leadId,uid(32));
    // Role and screen are refreshed from DB, not from a stale client token.
    await query("UPDATE crm.users SET screen_access='[\"dashboard\"]'::jsonb WHERE id=$1",[a]);
    await assert.rejects(()=>load(user(a,'sales_agent')),{status:403});
  }finally{await db.close();}
});

