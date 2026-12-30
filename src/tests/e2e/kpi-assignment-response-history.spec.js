'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {createKpiReportRepository}=require('../../../backend/db/kpi-report-repository');
const {createKpiReportApi}=require('../../../backend/kpi-report-api');
const {responseAccountabilityMarkup,evidenceMarkup}=require('../../../frontend/features/reports/kpi-report-module');

test('PostgreSQL historical assignment evidence, role scoping, snapshot paging, date boundaries, and CSV',async()=>{
  const db=new PGlite();
  await db.waitReady;
  try {
    const schema=name=>fs.readFileSync(path.resolve(__dirname,'../../../db/migrations',name),'utf8');
    await db.exec(schema('002_production_crm_schema.sql').replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/i,''));
    await db.exec(schema('017_staff_positions.sql'));
    await db.exec(schema('012_opportunity_closure.sql').match(/ALTER TABLE crm\.follow_ups ADD COLUMN IF NOT EXISTS cancelled_by_closure boolean NOT NULL DEFAULT false;/i)[0]);
    await db.exec(schema('044_followup_command_receipts.sql'));
    const keys=['w','foreign','teamA','teamB','admin','manager','hr','a','b','status','timely','late','legacy','transferred','early',
      'assTimely','assLate','assLegacy','assFirst','assSecond','assEarly','assAfterEarly','workTimely','workLate','workFirst','workAfterEarly'];
    const id=Object.fromEntries(keys.map(key=>[key,randomUUID()]));
    const q=(statement,params)=>db.query(statement,params);
    for (const w of ['w','foreign']) await q('INSERT INTO crm.workspaces(id,legacy_id,name) VALUES($1,$2,$2)',[id[w],w]);
    for (const t of ['teamA','teamB']) await q('INSERT INTO crm.teams(id,workspace_id,legacy_id,name) VALUES($1,$2,$3,$3)',[id[t],id.w,t]);
    for(const [actor,role,team,name] of [['a','sales_agent','teamA','=SUM(1,2) اردو'],['b','sales_agent','teamB','Agent B'],
      ['admin','super_admin',null,'Admin'],['manager','sales_manager','teamA','Manager'],['hr','hr',null,'HR']]){
      await q("INSERT INTO crm.users(id,workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$4,$5,'hash',$6,$7)",
        [id[actor],id.w,actor,actor+'@example.invalid',name,role,team?id[team]:null]);
    }
    await q("INSERT INTO crm.lead_statuses(id,workspace_id,name,slug) VALUES($1,$2,'New','new')",[id.status,id.w]);
    for(const [lead,agent,team] of [['timely','a','teamA'],['late','b','teamB'],['legacy','a','teamA'],['transferred','b','teamB'],['early','b','teamB']]){
      await q("INSERT INTO crm.leads(id,workspace_id,legacy_id,full_name,assigned_team_id,assigned_agent_id,status_id,created_at,received_at,updated_at) VALUES($1,$2,$3,'private-customer-name',$4,$5,$6,'2026-12-01','2026-12-01','2026-12-01')",
        [id[lead],id.w,lead,id[team],id[agent],id.status]);
    }
    const assignments=[
      ['timely','assTimely',null,'a','teamA','2026-12-01T00:00:00Z',true],
      ['late','assLate',null,'b','teamB','2026-12-01T00:00:00Z',true],
      ['legacy','assLegacy',null,'a','teamA','2026-12-01T00:00:00Z',false],
      ['transferred','assFirst',null,'a','teamA','2026-12-01T00:00:00Z',true],
      ['transferred','assSecond','a','b','teamB','2026-12-02T12:00:00Z',true],
      ['early','assEarly',null,'a','teamA','2026-12-01T00:00:00Z',true],
      ['early','assAfterEarly','a','b','teamB','2026-12-01T12:00:00Z',true]
    ];
    for(const [lead,ass,from,agent,team,when,verified] of assignments){
      await q("INSERT INTO crm.lead_assignment_history(id,lead_id,from_agent_id,to_agent_id,to_team_id,changed_by,created_at,requires_action) VALUES($1,$2,$3,$4,$5,$6,$7,true)",
        [id[ass],id[lead],from?id[from]:null,id[agent],id[team],id.admin,when]);
      if(verified) await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_epoch_started','lead',$3,$4,$5)",
        [id.w,id.admin,id[lead],JSON.stringify({assignment_history_id:id[ass],event_type:from?'reassigned':'assigned',source:'manual',requires_action:true}),when]);
    }
    for(const [work,lead,agent,ass,when] of [
      ['workTimely','timely','a','assTimely','2026-12-01T05:00:00Z'],
      ['workLate','late','b','assLate','2026-12-03T08:00:00Z'],
      ['workFirst','transferred','a','assFirst','2026-12-01T05:00:00Z'],
      ['workAfterEarly','early','b','assAfterEarly','2026-12-01T14:00:00Z']
    ]){
      await q("INSERT INTO crm.lead_activities(id,lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'Call','private-description',$4,$5)",
        [id[work],id[lead],id[agent],JSON.stringify({task_type:'Call',task_outcome:'Connected',notes:'private-notes'}),when]);
      await q("INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data,created_at) VALUES($1,$2,'lead_assignment_response_recorded','lead',$3,$4,$5)",
        [id.w,id[agent],id[lead],JSON.stringify({assignment_history_id:id[ass],activity_id:id[work],trigger:'task_centre_saved'}),when]);
    }
    const client={query:(statement,params=[])=>db.query(statement,params),release(){}};
    const repository=createKpiReportRepository({query:async(...args)=>(await client.query(...args)).rows,pool:{connect:async()=>client}});
    const api=createKpiReportApi({
      repository:{loadKpiFacts:args=>repository.loadFacts(args)},workspaceId:id.w,
      json:(res,status,payload)=>{res.status=status;res.payload=payload;return true;},
      readBodyLimited:async req=>req.body,now:()=>new Date('2026-12-06T08:00:00Z')
    });
    const user=(actor,role,team)=>({id:actor,db_id:id[actor],role,workspace_id:id.w,team_id:team?id[team]:null});
    const viewers={admin:user('admin','super_admin'),manager:user('manager','sales_manager','teamA'),a:user('a','sales_agent','teamA'),b:user('b','sales_agent','teamB'),hr:user('hr','hr')};
    async function call(actor,route,body=null){
      const res={headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);},end(value){this.body=String(value);}};
      await api.handle({method:body===null?'GET':'POST',body},res,new URL(route,'https://crm.test'),actor);
      return res;
    }
    async function summary(actor,dates='startDate=2026-12-01&endDate=2026-12-06'){
      const res=await call(actor,'/api/reports/kpi?'+dates);
      assert.equal(res.status,200,JSON.stringify(res.payload));
      assert.equal(Object.hasOwn(res.payload.data,'responseEvidence'),false,'public KPI summary remains count-only');
      return res.payload.data;
    }
    const detailPath='/api/reports/kpi/assignment-responses';
    const exportPath=detailPath+'/export';
    async function detail(actor,report,agentId='all',state='all',extra=''){
      return call(actor,detailPath+'?'+new URLSearchParams({snapshotId:report.snapshotId,agentId,state}).toString()+extra);
    }
    const company=await summary(viewers.admin);
    const c=company.responseAccountability;
    assert.deepEqual([c.assignmentCount,c.timely,c.workedLate,c.overdueUntouched,c.transferredBeforeDeadline,c.unknown],[7,3,1,1,1,1]);
    assert.equal(c.status,'partial');assert.equal(c.compliancePct,null);
    const pages=[];
    let cursor='0';
    do {
      const res=await detail(viewers.admin,company,'all','all','&pageSize=2&cursor='+cursor);
      assert.equal(res.status,200,JSON.stringify(res.payload));
      assert.equal(res.payload.data.total,7);
      pages.push(...res.payload.data.records);
      cursor=res.payload.data.nextCursor;
    } while(cursor!==null);
    assert.equal(pages.length,7);
    assert.equal(new Set(pages.map(row=>row.assignmentId)).size,7);
    const old=pages.find(row=>row.assignmentId===id.assFirst);
    const next=pages.find(row=>row.assignmentId===id.assSecond);
    assert.equal(old.agentId,'a');assert.equal(old.state,'timely');assert.equal(old.activeAtCutoff,false);assert.equal(old.elapsedMs,18000000);
    assert.equal(next.agentId,'b');assert.equal(next.state,'overdue_untouched');assert.equal(next.activeAtCutoff,true);assert.equal(next.observedResponseAt,null);
    assert.equal(old.leadId,next.leadId);
    const early=await detail(viewers.admin,company,'all','transferred_before_deadline');
    assert.equal(early.status,200);assert.equal(early.payload.data.total,1);assert.equal(early.payload.data.records[0].assignmentId,id.assEarly);
    const unknown=await detail(viewers.admin,company,'all','unknown');
    assert.equal(unknown.status,200);
    const unknownRecord=unknown.payload.data.records[0];
    for(const field of ['assignedAt','endedAt','deadlineAt','observedResponseAt','elapsedMs','activeAtCutoff'])assert.equal(unknownRecord[field],null);
    assert.equal(unknownRecord.assignmentId,id.assLegacy);
    const serialized=JSON.stringify(pages);
    for(const text of ['private-customer-name','private-description','private-notes','firstResponseEventId'])assert.ok(!serialized.includes(text));
    const csv=await call(viewers.admin,exportPath,{snapshotId:company.snapshotId,agentId:'all',state:'all'});
    assert.equal(csv.status,200);
    assert.equal(csv.headers['X-Report-Snapshot-Id'],company.snapshotId);
    assert.match(csv.headers['Content-Type'],/text\/csv; charset=utf-8/i);
    assert.equal(csv.body.split('\r\n').length,8);
    assert.match(csv.body,/"'=SUM\(1,2\) اردو"/u);
    assert.doesNotMatch(csv.body,/private-customer-name|private-description|private-notes/);
    const subsetCsv=await call(viewers.admin,exportPath,{snapshotId:company.snapshotId,agentId:'a',state:'timely'});
    assert.equal(subsetCsv.status,200);
    assert.equal(subsetCsv.body.split('\r\n').length,3);
    assert.match(subsetCsv.body,new RegExp(id.assFirst));assert.doesNotMatch(subsetCsv.body,new RegExp(id.assSecond));
    const personal=await summary(viewers.a),manager=await summary(viewers.manager),other=await summary(viewers.b);
    for(const [actor,report,expected,deniedLead] of [[viewers.a,personal,2,id.transferred],[viewers.manager,manager,2,id.transferred],[viewers.b,other,3,id.timely]]){
      const res=await detail(actor,report);
      assert.equal(res.status,200);assert.equal(res.payload.data.total,expected);assert.ok(!JSON.stringify(res.payload).includes(deniedLead));
      const csv=await call(actor,exportPath,{snapshotId:report.snapshotId,agentId:'all',state:'all'});
      assert.equal(csv.status,200);assert.equal(csv.body.split('\r\n').length,expected+1);assert.ok(!csv.body.includes(deniedLead));
    }
    const b=await detail(viewers.b,other);
    assert.ok(b.payload.data.records.every(row=>row.agentId==='b'));
    assert.ok(!JSON.stringify(b.payload).includes(id.assFirst),'former owner is not reattributed to current owner');
    assert.equal((await detail(viewers.b,other,'a')).status,403);
    assert.equal((await detail(viewers.a,company)).status,403);
    assert.equal((await detail({...viewers.admin,workspace_id:id.foreign},company)).status,403);
    const hr=await summary(viewers.hr);
    assert.equal((await detail(viewers.hr,hr)).status,403);
    assert.equal((await call(viewers.hr,exportPath,{snapshotId:hr.snapshotId,agentId:'all'})).status,403);
    const history=await summary(viewers.admin,'startDate=2026-12-02&endDate=2026-12-02');
    const historyRecords=await detail(viewers.admin,history);
    assert.equal(historyRecords.status,200);
    assert.equal(historyRecords.payload.data.status,'partial');
    assert.equal(historyRecords.payload.data.total,1,'only assignment starts within the historical PKT day');
    assert.equal(historyRecords.payload.data.records[0].assignmentId,id.assSecond);
    assert.equal(historyRecords.payload.data.records[0].state,'pending','future work and deadline do not repaint historical cutoff');
    assert.equal((await detail(viewers.admin,company,'all','forged')).status,400);
    assert.equal((await detail(viewers.admin,company,'all','all','&pageSize=51')).status,400);
    assert.equal((await detail(viewers.admin,company,'all','all','&startDate=2026-12-02')).status,409);
    assert.equal((await call(viewers.admin,exportPath,{snapshotId:company.snapshotId,agentId:'all',state:'all',extra:true})).status,400);
    assert.equal((await detail(viewers.admin,{snapshotId:randomUUID()})).status,409);

    // Browser markup consumes only authorized rows, and unknown dates remain
    // unknown even if an unexpected date appears in a malformed response.
    const html=responseAccountabilityMarkup(company,'SUPER_ADMIN');
    assert.match(html,/data-kpi-assignment-state="unknown"/);
    assert.match(html,/data-kpi-assignment-agent="a"/);
    assert.match(html,/original receipt-based ART/);
    assert.equal(responseAccountabilityMarkup(company,'HR'),'');
    const drawer=evidenceMarkup({kind:'assignment',agentId:'all',state:'unknown',
      records:[{...unknownRecord,assignedAt:'2026-12-01T00:00:00.000Z',leadId:'<script>not markup</script>'}],total:1},company,'SUPER_ADMIN');
    assert.match(drawer,/Unknown at cutoff/);assert.match(drawer,/Download assignment CSV/);
    assert.match(drawer,/&lt;script&gt;not markup&lt;\/script&gt;/);assert.doesNotMatch(drawer,/<script>|Dec 1, 2026, 5:00/);
    assert.equal(evidenceMarkup({kind:'assignment',agentId:'all',state:'unknown',records:pages},company,'HR'),'');

    // Mutate only this synthetic database to model ownership drifting after
    // a report is opened; no cached rows/CSV may survive reauthorization.
    await q("UPDATE crm.leads SET assigned_agent_id=$2,assigned_team_id=$3 WHERE id=$1",[id.timely,id.b,id.teamB]);
    const stale=await detail(viewers.a,personal);
    assert.equal(stale.status,409);assert.equal(stale.payload.error.code,'KPI_SNAPSHOT_CHANGED');
    assert.ok(!JSON.stringify(stale.payload).includes(id.timely));
    assert.equal((await call(viewers.admin,exportPath,{snapshotId:company.snapshotId,agentId:'all'})).status,409);
  }finally{await db.close();}
});
