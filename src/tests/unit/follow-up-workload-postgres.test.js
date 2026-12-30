'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {createFollowUpWorkloadRepository,readWorkloadFilters,workloadSql}=require('../../../backend/db/follow-up-workload-repository');
const root=path.resolve(__dirname,'../../..');
const uid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');

test('workload filters bound state and pagination',()=>{
  assert.deepEqual(readWorkloadFilters(new URLSearchParams('state=recorded_missed&page=2&agentId=A')),{state:'recorded_missed',page:2,pageSize:15,agentId:'A',teamId:null});
  for(const args of [{state:'timely'},{pageSize:101},{page:0}])assert.throws(()=>readWorkloadFilters(args),{status:400});
});

test('real PostgreSQL scheduled workload: canonical reminder, exact due, explicit missed, coverage, roster, quality and strict scopes',async()=>{
  const db=new PGlite();
  const schema=fs.readFileSync(path.join(root,'db/migrations/002_production_crm_schema.sql'),'utf8').replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m,'');
  const [w,foreign,ta,tb,tc,a,b,c,zero,ma,admin,inactive]=[1,2,3,4,5,6,7,8,9,10,11,12].map(uid);
  const now=new Date(Date.now()-5000),ts=h=>new Date(+now-h*3600000).toISOString();
  const q=(text,params=[])=>db.query(text,params);
  let seq=200;
  async function lead(n,owner,team,{worked=false,terminal=false,pointer=false,customer=true,workspace=w,tags=[]}={}){
    const l=uid(n),cl=customer?uid(n+100):null;
    await q('INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id,status_id,phone,metadata,next_follow_up_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)',[l,workspace,'L'+n,'Synthetic '+n,owner,team,terminal?uid(13):null,'9991234567',JSON.stringify({tags}),pointer?ts(2):null]);
    if(customer)await q('INSERT INTO crm.customers(id,workspace_id,lead_id,legacy_id,full_name,customer_status,assigned_agent_id,assigned_team_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[cl,workspace,l,'C'+n,'Client '+n,terminal?'Closed Won':'Active',owner,team]);
    if(worked){
      const h=uid(seq++),act=uid(seq++);
      await q('INSERT INTO crm.lead_assignment_history(id,lead_id,to_agent_id,requires_action,created_at) VALUES($1,$2,$3,true,$4)',[h,l,owner,ts(30)]);
      await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_epoch_started','lead',$3,$4::jsonb,$5)",[workspace,owner,l,JSON.stringify({assignment_history_id:h}),ts(30)]);
      await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,metadata,created_at) VALUES($1,$2,$3,'Call',$4::jsonb,$5)",[act,l,owner,JSON.stringify({task_type:'Call',task_outcome:'Not Answered'}),ts(29)]);
      await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_response_recorded','lead',$3,$4::jsonb,$5)",[workspace,owner,l,JSON.stringify({assignment_history_id:h,activity_id:act}),ts(29)]);
    }
    return {l,cl,owner,team,workspace};
  }
  async function task(record,hours,{status='Pending',owner=record.owner,team=record.team,closure=false,completed=false,deleted=false,consolidated=false}={}){
    const id=uid(seq++),publicId='F'+id.slice(-3);
    await q('INSERT INTO crm.follow_ups(id,workspace_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,legacy_id,follow_up_type,status,due_at,completed_at,cancelled_by_closure,deleted_at,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)',[id,record.workspace,record.l,record.cl,owner,team,publicId,'Call',status,ts(hours),completed?ts(1):null,closure,deleted?ts(1):null,JSON.stringify(consolidated?{consolidated_into:'other'}:{})]);
    return publicId;
  }
  try{
    await db.exec(schema);
    // Exact additive column from migration 012, not a new schedule rule.
    await db.exec('ALTER TABLE crm.follow_ups ADD COLUMN cancelled_by_closure boolean NOT NULL DEFAULT false');
    for(const [id,name] of [[w,'test'],[foreign,'foreign']])await q('INSERT INTO crm.workspaces(id,name) VALUES($1,$2)',[id,name]);
    for(const [id,ws,name] of [[ta,w,'A Team'],[tb,w,'B Team'],[tc,foreign,'Other']])await q('INSERT INTO crm.teams(id,workspace_id,name,legacy_id) VALUES($1,$2,$3,$4)',[id,ws,name,'T'+id.slice(-2)]);
    for(const [id,role,team,status] of [[a,'sales_agent',ta,'active'],[b,'sales_agent',ta,'active'],[c,'sales_agent',tb,'active'],[zero,'sales_agent',ta,'active'],[ma,'sales_manager',ta,'active'],[admin,'super_admin',null,'active'],[inactive,'sales_agent',ta,'inactive']])await q('INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id,status,legacy_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,w,id+'@invalid.test','Staff '+id.slice(-2),'x',role,team,status,'U'+id.slice(-2)]);
    await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,'Closed Won','closed-won')",[uid(13),w]);
    const l1=await lead(20,a,ta);const dueId=await task(l1,3);await task(l1,1);await task(l1,10,{status:'Completed',completed:true});
    const l2=await lead(21,a,ta,{worked:true});await task(l2,-5);
    await lead(22,a,ta,{worked:true,pointer:true,customer:false});
    const l4=await lead(23,a,ta,{worked:true,terminal:true});await task(l4,4);
    const l5=await lead(24,a,ta);await task(l5,1,{status:'Missed'});
    const l6=await lead(25,a,ta);await task(l6,-2,{status:'Overdue'}); // stale status must not invent overdue
    const l7=await lead(26,a,ta);await task(l7,20,{closure:true});
    const l8=await lead(27,a,ta,{worked:true,customer:false});await task(l8,10); // no verified customer relationship
    const l9=await lead(28,c,tb);await task(l9,3);
    const l10=await lead(29,c,ta);await task(l10,3); // team owner drift
    const l11=await lead(30,b,ta);await task(l11,5,{owner:a}); // stale f owner, not actual current owner
    const l12=await lead(31,a,ta);await task(l12,-5,{status:'Missed'}); // inconsistent future missed -> unknown
    const l13=await lead(32,a,ta,{tags:['Invalid']});await task(l13,10);
    const l14=await lead(33,a,ta);await task(l14,10,{consolidated:true});
    const l15=await lead(34,a,ta);await task(l15,10,{deleted:true});
    const l16=await lead(35,a,ta);await task(l16,0); // exact due equality
    await lead(36,inactive,ta); // inactive not roster
    const ownerForeign=uid(14);await q("INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id,status) VALUES($1,$2,$3,'Foreign','x','sales_agent',$4,'active')",[ownerForeign,foreign,ownerForeign+'@invalid.test',tc]);
    const l17=await lead(37,ownerForeign,tc,{workspace:foreign});await task(l17,10);
    // The real projected instant is inclusive exact due_at, with explicit
    // missed status separate. No first-response metric is used for due work.
    const exact=(await q(workloadSql('sales_agent'),[w,now.toISOString(),a,null,null,'all',100,0])).rows[0];
    assert.equal(exact.summary.overdueOpen,2);assert.equal(exact.summary.recordedMissed,1);assert.equal(exact.summary.exceptions,3);
    assert.ok(exact.items.some(item=>item.leadId==='L35'));assert.ok(exact.items.some(item=>item.followUpId===dueId));assert.equal(exact.items.filter(item=>item.leadId==='L20').length,1);
    const sql={pool:{connect:async()=>({query:(text,params)=>q(text,params),release(){}})}};
    const repo=createFollowUpWorkloadRepository(sql);
    const user=(id,role,workspace_id=w)=>({id,role,workspace_id});
    const load=(u,filters={})=>repo.load({workspaceId:w,user:u,filters});
    const own=await load(user(a,'sales_agent'),{pageSize:1});
    assert.equal(own.summary.activeStaff,1);assert.equal(own.summary.exceptions,3);assert.equal(own.items.length,1);assert.equal(own.pagination.total,3);assert.equal(own.pagination.pages,3);
    assert.equal(own.summary.scheduledUpcoming,2);assert.equal(own.summary.unknownScheduleRecords,3);
    assert.equal(own.summary.workedActiveLeads,3);assert.equal(own.summary.workedWithNextAction,1);assert.equal(own.summary.workedNextActionUnknown,2);
    assert.equal(own.summary.unverifiedNextAction,1);assert.equal(own.summary.zeroAssignedStaff,0);
    assert.ok(!JSON.stringify(own).includes('9991234567'));
    const coverage=await load(user(a,'sales_agent'),{state:'worked_next_action_unknown'});
    assert.equal(coverage.pagination.total,2);assert.deepEqual(new Set(coverage.items.map(i=>i.leadId)),new Set(['L22','L27']));assert.ok(coverage.items.every(i=>i.followUpId===null&&i.dueAt===null));
    const hasNext=await load(user(a,'sales_agent'),{state:'worked_with_next_action'});
    assert.equal(hasNext.pagination.total,1);assert.equal(hasNext.items[0].leadId,'L21');assert.equal(hasNext.items[0].nextScheduleState,'scheduled_upcoming');
    const missed=await load(user(a,'sales_agent'),{state:'recorded_missed'});assert.equal(missed.pagination.total,1);assert.equal(missed.items[0].persistedStatus,'Missed');
    const manager=await load(user(ma,'sales_manager'));
    assert.equal(manager.summary.activeStaff,4);assert.equal(manager.summary.zeroAssignedStaff,2);
    assert.ok(manager.roster.some(row=>row.agentId==='U09'&&row.assignedLeads===0&&row.exceptions===0));
    assert.ok(!manager.roster.some(row=>row.agentId==='U08'));assert.equal(manager.summary.leadScopeDrift,1);assert.equal(manager.summary.scheduleScopeDrift,1);
    assert.equal(manager.summary.exceptions,3);assert.equal(manager.roster.reduce((n,row)=>n+row.exceptions,0),manager.summary.exceptions);
    const company=await load(user(admin,'super_admin'));assert.equal(company.summary.activeStaff,5);assert.equal(company.summary.exceptions,4);assert.equal(company.summary.leadScopeDrift,1);
    const actualOwner=await load(user(c,'sales_agent'));assert.equal(actualOwner.summary.exceptions,2);assert.equal(actualOwner.summary.scheduleScopeDrift,0);
    const zeroFilter=await load(user(ma,'sales_manager'),{agentId:'U09'});assert.equal(zeroFilter.summary.activeStaff,1);assert.equal(zeroFilter.summary.zeroAssignedStaff,1);assert.equal(zeroFilter.pagination.total,0);
    for(const [u,filters] of [[user(a,'sales_agent'),{agentId:'U08'}],[user(ma,'sales_manager'),{agentId:'U08'}],[user(ma,'sales_manager'),{teamId:'T04'}],[user(a,'super_admin'),{}],[user(a,'hr'),{}],[user(inactive,'sales_agent'),{}],[user(a,'sales_agent',foreign),{}]])await assert.rejects(()=>load(u,filters),{status:403});
    await q("UPDATE crm.users SET screen_access='[\"my-leads\"]'::jsonb WHERE id=$1",[a]);
    await assert.rejects(()=>load(user(a,'sales_agent')),{status:403});
  }finally{await db.close();}
});

