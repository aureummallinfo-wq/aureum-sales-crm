'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {createKpiReportRepository}=require('../../../backend/db/kpi-report-repository');
const {buildKpiReport,parseKpiRange}=require('../../../backend/kpi-report-domain');

test('PostgreSQL scoped response audit binding excludes forged legacy activity and cross-workspace markers',async()=>{
  const db=new PGlite();
  await db.waitReady;
  try{
    const schema=name=>fs.readFileSync(path.resolve(__dirname,'../../../db/migrations',name),'utf8');
    await db.exec(schema('002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    await db.exec(schema('017_staff_positions.sql'));
    await db.exec(schema('012_opportunity_closure.sql').match(/ALTER TABLE crm\.follow_ups ADD COLUMN IF NOT EXISTS cancelled_by_closure boolean NOT NULL DEFAULT false;/i)[0]);
    await db.exec(schema('044_followup_command_receipts.sql'));
    const K=['w','foreign','teamA','teamB','admin','manager','hr','a','b','status','timely','untouched','late','legacy',
      'assTimely','assUntouched','assLate','assLegacy','workTimely','workSpoof','workLate'];
    const id=Object.fromEntries(K.map(k=>[k,randomUUID()]));
    const q=(sql,params)=>db.query(sql,params);
    for(const w of ['w','foreign'])await q('INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$2,$2)',[id[w],w]);
    for(const t of ['teamA','teamB'])await q('INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$3,$3)',[id[t],id.w,t]);
    for(const [actor,role,team] of [['a','sales_agent','teamA'],['b','sales_agent','teamB'],['admin','super_admin',null],
      ['manager','sales_manager','teamA'],['hr','hr',null]]){
      await q("INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,$3,'hash',$5,$6)",
        [id[actor],id.w,actor,actor+'@example.invalid',role,team?id[team]:null]);
    }
    await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,'New','new')",[id.status,id.w]);
    const assignments=[['timely','a','teamA','assTimely'],['untouched','b','teamB','assUntouched'],
      ['late','b','teamB','assLate'],['legacy','a','teamA','assLegacy']];
    for(const [lead,agent,team,ass] of assignments){
      await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,assigned_team_id,assigned_agent_id,status_id,created_at,received_at,updated_at) VALUES($1,$2,$3,'private-name',$4,$5,$6,'2026-12-01','2026-12-01','2026-12-01')",
        [id[lead],id.w,lead,id[team],id[agent],id.status]);
      await q("INSERT INTO crm.lead_assignment_history(id,lead_id,to_agent_id,to_team_id,changed_by,created_at,requires_action,first_action_at) VALUES($1,$2,$3,$4,$5,'2026-12-01',true,'2026-12-01')",
        [id[ass],id[lead],id[agent],id[team],id.admin]);
      if(lead!=='legacy')await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_epoch_started','lead',$3,$4,'2026-12-01')",
        [id.w,id.admin,id[lead],JSON.stringify({assignment_history_id:id[ass],event_type:'assigned',source:'manual',requires_action:true})]);
    }
    for(const [work,lead,agent,when] of [['workTimely','timely','a','2026-12-01T05:00:00Z'],
      ['workSpoof','untouched','b','2026-12-01T06:00:00Z'],['workLate','late','b','2026-12-03T08:00:00Z']]){
      await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Call','private-description',$4,$5)",
        [id[work],id[lead],id[agent],JSON.stringify({task_type:'Call',task_outcome:'Connected',notes:'private-notes'}),when]);
    }
    for(const [work,lead,agent,ass,when,workspace] of [
      ['workTimely','timely','a','assTimely','2026-12-01T05:00:00Z','w'],
      ['workLate','late','b','assLate','2026-12-03T08:00:00Z','w'],
      ['workSpoof','untouched','b','assUntouched','2026-12-01T06:00:00Z','foreign']]){
      await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_response_recorded','lead',$3,$4,$5)",
        [id[workspace],id[agent],id[lead],JSON.stringify({assignment_history_id:id[ass],activity_id:id[work],trigger:'task_centre_saved'}),when]);
    }
    const client={query:(statement,params=[])=>db.query(statement,params),release(){}};
    const repo=createKpiReportRepository({query:async(...args)=>(await client.query(...args)).rows,pool:{connect:async()=>client}});
    const filters={startDate:'2026-12-01',endDate:'2026-12-06',asOf:'2026-12-06T08:00:00Z'};
    const range=parseKpiRange(filters,filters.asOf);
    const load=(actor,role)=>repo.loadFacts({workspaceId:id.w,user:{id:actor,db_id:id[actor],role,workspace_id:id.w},range});
    const adminFacts=await load('admin','super_admin');
    assert.equal(adminFacts.availability.responseAccountability,true);
    const admin=buildKpiReport(adminFacts,filters).responseAccountability;
    assert.deepEqual([admin.timely,admin.workedLate,admin.overdueUntouched,admin.unknown],[1,1,1,1]);
    assert.equal(admin.status,'partial');assert.equal(admin.compliancePct,null);
    const personal=await load('b','sales_agent'),b=buildKpiReport(personal,filters).responseAccountability;
    assert.equal(b.status,'available');assert.equal(b.overdueUntouched,1);assert.equal(b.workedLate,1);assert.equal(b.compliancePct,0);
    assert.equal(personal.leads.find(l=>l.id===id.untouched).responseEvents.length,0);
    assert.equal(personal.leads.find(l=>l.id===id.late).responseEvents.length,1);
    assert.ok(!JSON.stringify(personal).includes(id.timely));assert.ok(!JSON.stringify(personal).includes('private-notes'));
    const manager=buildKpiReport(await load('manager','sales_manager'),filters).responseAccountability;
    assert.deepEqual([manager.timely,manager.unknown,manager.workedLate,manager.overdueUntouched],[1,1,0,0]);
    const hr=await load('hr','hr');assert.equal(hr.availability.responseAccountability,false);
    assert.equal(buildKpiReport(hr,filters).responseAccountability.status,'unavailable');
  }finally{await db.close();}
});
