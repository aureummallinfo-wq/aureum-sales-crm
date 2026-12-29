'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createKpiReportApi, csvCell } = require('../../../../backend/kpi-report-api');
const { KPI_GROUPS } = require('../../../../backend/kpi-report-domain');
const approved=require('../../helpers/kpi-approved-visible');

const now = new Date('2026-12-21T14:00:00.000Z');
const workspace = 'workspace-a';
const admin = { id:'admin-a', role:'super_admin', workspace_id:workspace };
const manager = { id:'manager-a', role:'sales_manager', team_id:'team-a', workspace_id:workspace };
const hr = { id:'hr-a',role:'hr',workspace_id:workspace };
const agent = { id:'agent-a',role:'sales_agent',workspace_id:workspace };
const facts = {
  agents:[{id:'agent-a',name:'=Agent A',teamId:'team-a'},{id:'agent-b',name:'Agent B',teamId:'team-b'}],
  allowedAgentIds:['agent-a','agent-b','unassigned'],
  aggregateOnly:false,
  leads:[{id:'lead-a',createdAt:'2026-12-01T06:00:00Z',receivedAt:'2026-12-01T06:00:00Z',ownerId:'agent-a',status:'Contacted',assignments:[],statuses:[],historyComplete:true}],
  events:[{id:'event-a',workEventId:'event-a',leadId:'lead-a',actorId:'agent-a',at:'2026-12-02T07:00:00Z',type:'call',metadata:{task_type:'Call',task_outcome:'Connected',task_purpose:'Initial Attempt'},description:'PRIVATE REMARKS'}],
  plans:[],transitions:[],
  sales:[],targets:[],
  availability:{historicalLeadState:false,historicalPending:false,events:true,plans:true,transitions:true,sales:false,targets:false}
};
function fixture({enableVerifiedFinancialCandidates=false}={}) {
  let nextFacts = structuredClone(facts);
  let reads=0, deny=false; const loads=[];
  const repository={loadKpiFacts:async ({workspaceId,user,includeVerifiedFinancialCandidates})=>{
    reads++; loads.push(includeVerifiedFinancialCandidates); if(deny) throw Object.assign(new Error("revoked"),{status:403});
    assert.equal(workspaceId,workspace);
    if (user.role==='sales_manager') return {...structuredClone(nextFacts),agents:nextFacts.agents.filter(x=>x.teamId===user.team_id),allowedAgentIds:nextFacts.agents.filter(x=>x.teamId===user.team_id).map(x=>x.id)};
    if (user.role==='sales_agent') return {...structuredClone(nextFacts),agents:nextFacts.agents.filter(x=>x.id===user.id),allowedAgentIds:[user.id],leads:nextFacts.leads.filter(x=>x.ownerId===user.id),events:nextFacts.events.filter(x=>x.actorId===user.id)};
    if (user.role==='hr') return {...structuredClone(nextFacts),aggregateOnly:true,allowedAgentIds:[]};
    return structuredClone(nextFacts);
  }};
  const api=createKpiReportApi({repository,workspaceId:workspace,now:()=>now,enableVerifiedFinancialCandidates,
    json:(res,status,payload)=>{res.status=status;res.body=payload;return true;},
    readBodyLimited:async req=>req.body});
  async function request(path,{user=admin,method='GET',body}={}) {
    const res={setHeader(){},writeHead(status,headers){this.status=status;this.headers=headers;},end(csv){this.csv=csv;}};
    await api.handle({method,body},res,new URL(path,'http://localhost'),user);return res;
  }
  return {request,change:fn=>fn(nextFacts),reads:()=>reads,loads,setDenied:value=>{deny=value;}};
}
const path='/api/reports/kpi?startDate=2026-12-01&endDate=2026-12-21';

test('sales-agent KPI summary, all drill-down and export stay personal with legacy access and hostile filters',async()=>{
  const f=fixture(),user={...agent,screen_access:['company-data']};
  const r=await f.request(path,{user});
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.deepEqual(r.body.data.agents.map(a=>a.id),['agent-a']);
  assert.deepEqual(r.body.data.rows.map(a=>a.agentId),['agent-a']);
  for(const agentIds of ['agent-b','unassigned','agent-a,agent-b']) assert.equal((await f.request(path+'&agentIds='+agentIds,{user})).status,403);
  const snapshotId=r.body.data.snapshotId;
  const drill='/api/reports/kpi/drill-down?snapshotId='+snapshotId+'&metric=total&agentId=';
  const all=await f.request(drill+'all',{user});
  assert.equal(all.status,200,JSON.stringify(all.body));
  assert.ok(all.body.data.records.every(record=>record.leadId==='lead-a'));
  assert.equal((await f.request(drill+'agent-b',{user})).status,403);
  assert.equal((await f.request(drill+'all',{user:{...agent,id:'agent-b'}})).status,403);
  const csv=await f.request('/api/reports/kpi/export',{user,method:'POST',body:{snapshotId}});
  assert.equal(csv.status,200);assert.ok(!csv.csv.includes('Agent B'));
  assert.equal((await f.request('/api/reports/kpi/export',{user,method:'POST',body:{snapshotId,agentIds:['agent-b']}})).status,409);
});
test('KPI summary exposes only metric values and authorized options; financial fields unavailable',async()=>{
  const {request}=fixture(),r=await request(path);
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.ok(r.body.data.snapshotId);
  assert.equal(r.body.data.evidence,undefined);
  assert.equal(r.body.data.totals.salesValue.value,null);
  assert.equal(r.body.data.totals.targetQty.status,'unavailable');
  assert.equal(r.body.data.agents.find(a=>a.id==='agent-a').name,'=Agent A');
  assert.ok(!JSON.stringify(r.body).includes('PRIVATE REMARKS'));
  assert.deepEqual(KPI_GROUPS.flatMap(g=>g.metrics),approved.keys);
  assert.deepEqual(Object.keys(r.body.data.totals).sort(),[...approved.keys,...approved.hidden].sort());
});
test('KPI refuses anonymous, foreign workspace and revoked screen access',async()=>{
  const f=fixture();
  for(const u of [null,{...admin,workspace_id:'other'},{...manager,screen_access:[]}]) {
    const r=await f.request(path,{user:u});assert.ok([401,403].includes(r.status),JSON.stringify(r));
  }
  assert.equal(f.reads(),0);
});
test('filter validates impossible dates, unknown parameters, repeated keys and unauthorized agent',async()=>{
  const f=fixture();
  assert.equal((await f.request('/api/reports/kpi?startDate=2026-02-30&endDate=2026-12-21')).status,400);
  assert.equal((await f.request(path+'&workspaceId=evil')).status,400);
  assert.equal((await f.request(path+'&agentIds=')).status,400);
  assert.equal((await f.request('/api/reports/kpi?startDate=2020-01-01&endDate=2026-12-21')).status,400);
  assert.equal((await f.request(path+'&endDate=2026-12-21')).status,400);
  assert.equal((await f.request(path+'&agentIds=agent-b',{user:manager})).status,403);
});
test('snapshot evidence, scope recheck, CSV protection and changed-source refresh',async()=>{
  const f=fixture(),r=await f.request(path+'&agentIds=agent-a');
  assert.equal(r.status,200,JSON.stringify(r.body));const id=r.body.data.snapshotId;
  const endpoint='/api/reports/kpi/drill-down?snapshotId='+id+'&metric=total&agentId=all';
  const ev=await f.request(endpoint);assert.equal(ev.status,200,JSON.stringify(ev.body));
  assert.equal(ev.body.data.records.length,1); assert.equal(ev.body.data.records[0].leadId,'lead-a');assert.ok(!JSON.stringify(ev.body).includes('PRIVATE REMARKS'));
  assert.equal((await f.request(endpoint,{user:manager})).status,403);
  assert.equal((await f.request(endpoint.replace('agentId=all','agentId=agent-b'))).status,403);
  const download=await f.request('/api/reports/kpi/export',{method:'POST',body:{snapshotId:id}});
  assert.equal(download.status,200); assert.match(download.csv,/'=Agent A/);assert.match(download.csv,/Total Call/);assert.match(download.csv,/salesValue availability/);
  assert.equal(download.headers['X-Report-Snapshot-Id'],id);
  f.change(data=>{data.leads[0].ownerId='agent-b';});
  const stale=await f.request(endpoint);assert.equal(stale.status,409);assert.equal(stale.body.error.code,'KPI_SNAPSHOT_CHANGED');
});
test('CSV exposes exactly the approved 34 metrics, while scoped hidden dependencies and overdue task evidence remain available',async()=>{
  const f=fixture();
  f.change(data=>{
    data.availability.currentLeadState=true;data.availability.currentPending=true;
    data.currentPlans=[{id:'pending-a',leadId:'lead-a',actorId:'agent-a',at:'2026-12-02T07:00:00Z',type:'Call',dueAt:'2026-12-20T08:00:00Z'}];
    data.events.push({id:'legacy-meeting',leadId:'lead-a',actorId:'agent-a',at:'2026-12-02T09:00:00Z',type:'Meeting',metadata:{task_outcome:'Done'}});
  });
  const r=await f.request(path+'&agentIds=agent-a');assert.equal(r.status,200);
  const report=r.body.data,id=report.snapshotId;
  const download=await f.request('/api/reports/kpi/export',{method:'POST',body:{snapshotId:id}});
  assert.equal(download.status,200);assert.equal(download.headers['X-Report-Snapshot-Id'],id);
  const [header,...rows]=csvRows(download.csv);assert.equal(header.length,72);assert.deepEqual(header,approved.csvColumns);
  const total=rows.find(row=>row[0]==='Total');
  for(const key of approved.keys){const i=header.findIndex(c=>c.endsWith('['+key+']'));const metric=report.totals[key];assert.equal(total[i],metric.value==null?'':String(metric.value),key);assert.equal(total[i+1],metric.status,key);}
  for(const key of approved.hidden)assert.ok(!header.some(c=>c.endsWith('['+key+']')),key);
  const [overdue,unknown,worked]=await Promise.all(['overdueTasks','meetingUnknownMode','workedInception'].map(key=>f.request(drillPath(id,key))));
  for(const result of [overdue,unknown,worked]){assert.equal(result.status,200);assert.equal(result.body.data.total,1);}
  assert.equal(overdue.body.data.records[0].id,'pending-a');assert.equal(unknown.body.data.records[0].id,'activity:lead:legacy-meeting');
  assert.equal((await f.request(drillPath(id,'meetingUnknownMode'),{user:manager})).status,403);
  f.change(data=>{data.events[1].metadata.task_subtype='Company';});
  assert.equal((await f.request(drillPath(id,'meetingUnknownMode'))).status,409);
});
test('HR aggregate response omits per-agent rows/options and coverage; no filter or evidence',async()=>{
  const f=fixture(),r=await f.request(path,{user:hr});
  assert.equal(r.status,200,JSON.stringify(r.body));assert.deepEqual(r.body.data.rows,[]);assert.deepEqual(r.body.data.agents,[]);assert.deepEqual(r.body.data.charts.coverage,[]);
  assert.equal(r.body.data.canDrilldown,false); assert.equal(r.body.data.totals.total.value,1);
  assert.equal((await f.request(path+'&agentIds=agent-a',{user:hr})).status,403);
  assert.equal((await f.request('/api/reports/kpi/drill-down?snapshotId='+r.body.data.snapshotId+'&metric=total&agentId=all',{user:hr})).status,403);
  const exp=await f.request('/api/reports/kpi/export',{user:hr,method:'POST',body:{snapshotId:r.body.data.snapshotId}});
  assert.equal(exp.status,200);assert.ok(!exp.csv.includes('Agent A'));assert.ok(exp.csv.includes('"Total"'));
});
test('CSV guards user formula strings without turning numeric values into formulas',()=>{
  assert.equal(csvCell(' =1+1'),"\"' =1+1\"");
  assert.equal(csvCell(-10),'"-10"');
  assert.equal(csvCell('x"y'),'"x""y"');
});

test('candidate sales data cannot activate financial KPIs or leak through evidence or CSV',async()=>{
  const f=fixture();
  f.change(data=>{
    data.availability.sales=true;data.availability.targets=true;
    data.sales=[{id:'PRIVATE-VERIFIED-SALES-ID',agentId:'agent-a',leadId:'lead-a',status:'verified',verified:true,
      bookedAt:'2026-12-03T11:00:00Z',verifiedAt:'2026-12-03T12:00:00Z',amountPkr:'98765432.13'}];
    data.targets=[{id:'PRIVATE-TARGET-ID',agentId:'agent-a',quantity:17,amountPkr:'87654321.61',verified:true}];
  });
  const keys=['salesCount','salesValue','averageSale','targetQty','targetValue','targetQtyPct','targetValuePct','targetAchieved'];
  for(const user of [admin,manager,hr]){
    const summary=await f.request(path,{user});
    assert.equal(summary.status,200,JSON.stringify(summary.body));
    for(const key of keys){assert.equal(summary.body.data.totals[key].status,'unavailable');assert.equal(summary.body.data.totals[key].value,null);}
    const id=summary.body.data.snapshotId;
    assert.doesNotMatch(JSON.stringify(summary.body),/PRIVATE-VERIFIED-SALES-ID|PRIVATE-TARGET-ID|98765432|87654321/);
    const exported=await f.request('/api/reports/kpi/export',{user,method:'POST',body:{snapshotId:id}});
    assert.equal(exported.status,200);assert.doesNotMatch(exported.csv,/PRIVATE-VERIFIED-SALES-ID|PRIVATE-TARGET-ID|98765432|87654321/);
    const evidence=await f.request('/api/reports/kpi/drill-down?snapshotId='+id+'&metric=salesValue&agentId=all',{user});
    if(user.role==='hr')assert.equal(evidence.status,403);
    else{assert.equal(evidence.status,200);assert.deepEqual(evidence.body.data.records,[]);}
  }
});

const financialKeys=['salesCount','salesValue','averageSale','targetQty','targetValue','targetQtyPct','targetValuePct','targetAchieved'];
const actualKeys=financialKeys.slice(0,3), targetKeys=financialKeys.slice(3,5), ratioKeys=financialKeys.slice(5);
const projectManager={id:'project-a',role:'project_manager',workspace_id:workspace};
const digestA='a'.repeat(64), digestB='b'.repeat(64);
function approvedFinance(data) {
  const sale=(id,creditedAgentId,amountPkr)=>({
    id,creditedAgentId,amountPkr,status:'booked',verified:true,
    bookedAt:'2026-12-02T11:00:00.000Z',verifiedAt:'2026-12-03T12:00:00.000Z',
    leadId:'PRIVATE-LEAD',customerId:'PRIVATE-CUSTOMER',unitId:'PRIVATE-UNIT',provenanceRef:'PRIVATE-DOC',recordedBy:'PRIVATE-ACTOR'
  });
  const target=(id,agentId,quantity,valuePkr)=>({
    id,agentId,quantity,valuePkr,verified:true,periodStart:'2026-12-01',periodEnd:'2026-12-31',
    workingDates:['2026-12-01','2026-12-15','2026-12-25'],approvedBy:'PRIVATE-VERIFIER',calendarId:'PRIVATE-CALENDAR'
  });
  data.sales=[sale('sale-a','agent-a','100.01'),sale('sale-b','agent-b','200.00')];
  data.targets=[target('target-a','agent-a',3,'300.00'),target('target-b','agent-b',6,'600.00')];
  data.financialAccess={authorized:true,sales:true,targets:true,salesFingerprint:digestA,targetsFingerprint:digestB,private:'PRIVATE-ACCESS'};
  data.availability={...data.availability,sales:true,targets:true,private:'PRIVATE-AVAILABILITY'};
}
function expectUnavailable(report, keys) {
  for (const key of keys) {
    assert.equal(report.totals[key].status,'unavailable',key);
    assert.equal(report.totals[key].value,null,key);
    for (const row of report.rows) {
      assert.equal(row.metrics[key].status,'unavailable',key+' '+row.agentId);
      assert.equal(row.metrics[key].value,null,key+' '+row.agentId);
    }
  }
}
function drillPath(id,metric,agentId='all') {
  return '/api/reports/kpi/drill-down?snapshotId='+id+'&metric='+metric+'&agentId='+agentId;
}
function csvRows(csv) {
  return csv.split('\r\n').map(line=>[...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(m=>m[1].replace(/""/g,'"')));
}

test('financial candidate opt-in is trusted-constructor boolean only; all other roles receive operational facts without finance',async()=>{
  for (const enabled of [false,'true',1,null]) {
    const f=fixture({enableVerifiedFinancialCandidates:enabled});f.change(approvedFinance);
    const r=await f.request(path);assert.equal(r.status,200,JSON.stringify(r.body));expectUnavailable(r.body.data,financialKeys);
    assert.deepEqual(f.loads,[false]);assert.equal(r.body.data.availability.sales,false);
    assert.equal((await f.request(path+'&includeVerifiedFinancialCandidates=true')).status,400);
    assert.equal(f.reads(),1);
  }
  const f=fixture({enableVerifiedFinancialCandidates:true});f.change(approvedFinance);
  for (const user of [manager,projectManager,agent,hr,{...admin,workspace_id:undefined}]) {
    const r=await f.request(path,{user});assert.equal(r.status,200,JSON.stringify(r.body));
    const report=r.body.data;expectUnavailable(report,financialKeys);
    assert.equal(report.totals.calling.value,1);assert.equal(report.availability.sales,false);
    assert.equal(report.availability.targets,false);
    assert.ok(report.charts.trend.every(b=>b.metrics.salesCount===null));
    const exp=await f.request('/api/reports/kpi/export',{method:'POST',user,body:{snapshotId:report.snapshotId}});
    assert.equal(exp.status,200);assert.doesNotMatch(exp.csv,/PRIVATE-|100\.01|200\.00/);
    if(user.role!=='hr'){
      const evidence=await f.request(drillPath(report.snapshotId,'targetValuePct'),{user});
      assert.equal(evidence.status,200);assert.deepEqual(evidence.body.data.records,[]);
    }
  }
  assert.ok(f.loads.every(value=>value===false));
  assert.equal((await f.request(path,{user:{...admin,workspace_id:'other'}})).status,403);
});

test('API requires independently authorized, complete well-typed source with fingerprints; each source can fail alone',async()=>{
  const cases=[
    [data=>{delete data.financialAccess;},financialKeys],
    [data=>{data.financialAccess.authorized=false;},financialKeys],
    [data=>{data.financialAccess.authorized='true';},financialKeys],
    [data=>{data.financialAccess.sales='true';},[...actualKeys,...ratioKeys]],
    [data=>{data.financialAccess.sales=false;},[...actualKeys,...ratioKeys]],
    [data=>{data.financialAccess.salesFingerprint='';},[...actualKeys,...ratioKeys]],
    [data=>{data.financialAccess.targetsFingerprint='invalid';},[...targetKeys,...ratioKeys]],
    [data=>{data.availability.sales='partial';},[...actualKeys,...ratioKeys]],
    [data=>{data.availability.targets='partial';},[...targetKeys,...ratioKeys]],
    [data=>{data.sales=null;},[...actualKeys,...ratioKeys]],
    [data=>{data.targets=null;},[...targetKeys,...ratioKeys]]
  ];
  for (const [breakSource,keys] of cases) {
    const f=fixture({enableVerifiedFinancialCandidates:true});f.change(approvedFinance);f.change(breakSource);
    const r=await f.request(path);assert.equal(r.status,200,JSON.stringify(r.body));
    const report=r.body.data;expectUnavailable(report,keys);
    assert.equal(report.totals.calling.value,1);assert.equal(report.totals.total.value,1);
    if(!keys.includes('salesCount'))assert.equal(report.totals.salesCount.value,2);
    else assert.ok(report.charts.trend.every(b=>b.metrics.salesCount===null));
    if(!keys.includes('targetQty'))assert.equal(report.totals.targetQty.value,6);
    assert.deepEqual(f.loads,[true]);
  }
});

test('malformed candidate rows, duplicate identities and out-of-scope financial facts are not partial or plausible zero',async()=>{
  const badSales=[
    s=>{s[0].amountPkr=100.01;},s=>{s[0].amountPkr='1.001';},
    s=>{s[0].verified='true';},s=>{s[0].status='Closed Won';},s=>{s[0].creditedAgentId='unassigned';},
    s=>{s[0].creditedAgentId='other-tenant';},s=>{s[0].verifiedAt='2026-12-03T12:00:00Z';},
    s=>{s[0].bookedAt='2026-12-04T11:00:00.000Z';},s=>s.push({...s[0]}),s=>s.push(null)
  ];
  const badTargets=[
    t=>{t[0].quantity=-1;},t=>{t[0].valuePkr='-1.00';},
    t=>{t[0].agentId='other-tenant';},t=>{t[0].verified=false;},
    t=>{t[0].periodEnd='2026-12-32';},t=>{t[0].workingDates=['2026-12-01','2026-12-01'];},
    t=>{t[0].workingDates=['2026-11-01'];},t=>{t[0].workingDates.reverse();},t=>t.push({...t[0]}),t=>t.push(null)
  ];
  for (const [source,mutators,keys] of [['sales',badSales,[...actualKeys,...ratioKeys]],['targets',badTargets,[...targetKeys,...ratioKeys]]]) {
    for(const mutate of mutators) {
      const f=fixture({enableVerifiedFinancialCandidates:true});f.change(approvedFinance);f.change(data=>mutate(data[source]));
      const r=await f.request(path);assert.equal(r.status,200,JSON.stringify(r.body));expectUnavailable(r.body.data,keys);
      assert.equal(r.body.data.availability[source],false);
      const ev=await f.request(drillPath(r.body.data.snapshotId,keys[0]));assert.equal(ev.status,200);assert.deepEqual(ev.body.data.records,[]);
    }
  }
});

test('verified financial summary, exact sanitized paginated evidence, count chart and CSV reconcile from one snapshot',async()=>{
  const f=fixture({enableVerifiedFinancialCandidates:true});f.change(approvedFinance);
  const r=await f.request(path);assert.equal(r.status,200,JSON.stringify(r.body));const report=r.body.data,id=report.snapshotId,m=report.totals;
  assert.deepEqual(f.loads,[true]);
  assert.equal(report.availability.sales,true);assert.equal(report.availability.targets,true);
  assert.deepEqual(financialKeys.map(k=>m[k].status),Array(8).fill('available'));
  assert.equal(m.salesCount.value,2);assert.equal(m.salesValue.value,300.01);assert.equal(m.averageSale.value,150.01);
  assert.deepEqual(m.averageSale.exactMinor,{numerator:'30001',denominator:'2'});
  assert.equal(m.targetQty.value,6);assert.equal(m.targetValue.value,600);
  assert.ok(Math.abs(m.targetQtyPct.value-100/3)<1e-10);
  assert.ok(Math.abs(m.targetValuePct.value-300.01/600*100)<1e-10);
  assert.equal(m.targetAchieved.value,'Below target');
  assert.equal(report.charts.trend.reduce((sum,b)=>sum+b.metrics.salesCount,0),2);
  assert.equal(report.charts.trend.find(b=>b.date==='2026-12-03').metrics.salesCount,2);
  assert.ok(report.charts.trend.every(b=>!Object.hasOwn(b.metrics,'salesValue')&&!Object.hasOwn(b.metrics,'targetValue')));
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE-|salesFingerprint|targetsFingerprint|financialAccess/);

  const sales=await f.request(drillPath(id,'salesValue')+'&pageSize=1');
  assert.equal(sales.status,200);assert.equal(sales.body.data.value,m.salesValue.value);
  assert.equal(sales.body.data.total,2);assert.equal(sales.body.data.nextCursor,'1');
  assert.deepEqual(Object.keys(sales.body.data.records[0]).sort(),['id','agentId','at','category','amountPkr','quantity'].sort());
  const rest=await f.request(drillPath(id,'salesValue')+'&pageSize=1&cursor=1');
  assert.equal(rest.status,200);assert.equal(rest.body.data.nextCursor,null);
  const allSales=[...sales.body.data.records,...rest.body.data.records];
  assert.deepEqual(allSales.map(x=>x.amountPkr).sort(),['100.01','200.00']);
  assert.ok(allSales.every(x=>x.category==='verifiedSale'&&x.quantity===1));
  const ratios=await f.request(drillPath(id,'targetValuePct'));assert.equal(ratios.status,200);
  assert.equal(ratios.body.data.total,4);assert.equal(ratios.body.data.value,m.targetValuePct.value);
  const targets=ratios.body.data.records.filter(x=>x.category==='verifiedTarget');
  assert.equal(targets.length,2);assert.deepEqual(targets.find(x=>x.agentId==='agent-a').quantityExact,{numerator:'2',denominator:'1'});
  assert.ok(targets.every(x=>x.workingDays===3&&x.allocatedWorkingDays===2&&x.periodStart==='2026-12-01'&&x.periodEnd==='2026-12-21'));
  assert.doesNotMatch(JSON.stringify([sales,rest,ratios]),/PRIVATE-|leadId|customerId|unitId|recordedBy/);
  const exp=await f.request('/api/reports/kpi/export',{method:'POST',body:{snapshotId:id}});
  assert.equal(exp.status,200);assert.doesNotMatch(exp.csv,/PRIVATE-|sale-a|target-a|Fingerprint/);
  const [header,...rows]=csvRows(exp.csv);const total=rows.find(row=>row[0]==='Total');
  assert.ok(!header.some(c=>c.endsWith('[averageSale]'))); // preserved in protected facts, not displayed/exported
  for(const key of financialKeys.filter(k=>approved.keys.includes(k))) {
    const i=header.findIndex(c=>c.endsWith('['+key+']'));assert.ok(i>=0,key);
    assert.equal(total[i],String(m[key].value),key);assert.equal(total[i+1],m[key].status,key);
  }
});

test('optional filter echoes are canonical and snapshot-bound for financial drill/export; agent scope remains enforced',async()=>{
  const f=fixture({enableVerifiedFinancialCandidates:true});f.change(approvedFinance);
  const r=await f.request(path+'&agentIds=agent-a,agent-b');assert.equal(r.status,200);
  const report=r.body.data,id=report.snapshotId,endpoint=drillPath(id,'salesValue');
  const match='&startDate='+report.range.startDate+'&endDate='+report.range.endDate+'&asOf='+encodeURIComponent(report.range.asOf)+'&agentIds=agent-b,agent-a,agent-b';
  assert.equal((await f.request(endpoint+match)).status,200);
  for(const echo of ['&agentIds=agent-b','&startDate=2026-12-02','&endDate=2026-12-20','&asOf=2026-12-20T14:00:00.000Z']) {
    const bad=await f.request(endpoint+echo);assert.equal(bad.status,409,JSON.stringify(bad.body));
    assert.equal(bad.body.error.code,'KPI_SNAPSHOT_FILTER_MISMATCH');
  }
  assert.equal((await f.request(drillPath(id,'salesValue','unassigned')+'&startDate=2026-12-02')).status,403);
  const exp=body=>f.request('/api/reports/kpi/export',{method:'POST',body:{snapshotId:id,...body}});
  assert.equal((await exp({startDate:report.range.startDate,endDate:report.range.endDate,asOf:report.range.asOf,agentIds:['agent-b','agent-a']})).status,200);
  assert.equal((await exp({agentIds:['agent-b']})).body.error.code,'KPI_SNAPSHOT_FILTER_MISMATCH');
  assert.equal((await exp({asOf:'2026-12-20T14:00:00.000Z'})).status,409);
  assert.equal((await exp({includeVerifiedFinancialCandidates:true})).status,400);
});

test('source identity/availability drift rejects old financial drill and CSV even if financial totals did not change',async()=>{
  for(const [mutate,exportRequest] of [
    [data=>{data.financialAccess.salesFingerprint='c'.repeat(64);},false],
    [data=>{data.financialAccess.targetsFingerprint='d'.repeat(64);},true],
    [data=>{data.financialAccess.authorized=false;},false],
    [data=>{data.availability.targets=false;},true],
    [data=>{data.sales[0].amountPkr='101.01';},true]
  ]) {
    const f=fixture({enableVerifiedFinancialCandidates:true});f.change(approvedFinance);
    const s=await f.request(path);assert.equal(s.status,200);const id=s.body.data.snapshotId;
    f.change(data=>{data.sales[0].provenanceRef='CHANGED PRIVATE METADATA';});
    assert.equal((await f.request(drillPath(id,'salesValue'))).status,200);
    f.change(mutate);
    const stale=exportRequest?await f.request('/api/reports/kpi/export',{method:'POST',body:{snapshotId:id}}):await f.request(drillPath(id,'salesValue'));
    assert.equal(stale.status,409);assert.equal(stale.body.error.code,'KPI_SNAPSHOT_CHANGED');
    assert.equal((await f.request(drillPath(id,'salesValue'))).body.error.code,'KPI_SNAPSHOT_EXPIRED');
  }
});

test('permission snapshot drift revokes evidence before any sensitive re-read and access-denied repository invalidates snapshot',async()=>{
  const f=fixture({enableVerifiedFinancialCandidates:true});f.change(approvedFinance);
  const s=await f.request(path);assert.equal(s.status,200);let id=s.body.data.snapshotId;
  const before=f.reads();
  assert.equal((await f.request(drillPath(id,'salesValue'),{user:{...admin,role:'project_manager'}})).status,403);
  assert.equal(f.reads(),before);
  assert.equal((await f.request(drillPath(id,'salesValue'))).body.error.code,'KPI_SNAPSHOT_EXPIRED');
  const fresh=await f.request(path);id=fresh.body.data.snapshotId;f.setDenied(true);
  assert.equal((await f.request(drillPath(id,'salesValue'))).status,403);
  f.setDenied(false);assert.equal((await f.request(drillPath(id,'salesValue'))).body.error.code,'KPI_SNAPSHOT_EXPIRED');
});

test('cross-workspace denial cannot evict a local snapshot or obscure cross-owner denial',async()=>{
  const f=fixture({enableVerifiedFinancialCandidates:true});f.change(approvedFinance);
  const s=await f.request(path,{user:manager});assert.equal(s.status,200);const id=s.body.data.snapshotId,endpoint=drillPath(id,'total');
  const before=f.reads();
  assert.equal((await f.request(path,{user:{...manager,workspace_id:'other'}})).status,403);
  assert.equal((await f.request(endpoint,{user:admin})).status,403);
  assert.equal(f.reads(),before);
  assert.equal((await f.request(endpoint,{user:manager})).status,200);
});
