'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createKpiReportApi}=require('../../../../backend/kpi-report-api');
const {performance}=require('node:perf_hooks');

test('KPI bounded report handles 912 unique leads, 2500 canonical calls and 16 agents; evidence pages and export match',async t=>{
  const workspaceId='test-workspace',now=new Date('2026-12-21T14:00:00.000Z');
  const admin={id:'admin',role:'super_admin',workspace_id:workspaceId};
  const agents=Array.from({length:16},(_,i)=>({id:'agent-'+i,name:'Fixture Agent '+i,teamId:'team-a'}));
  const leads=Array.from({length:912},(_,i)=>({id:'lead-'+i,ownerId:agents[i%agents.length].id,status:'Contacted',
    createdAt:'2026-12-01T07:00:00.000Z',receivedAt:'2026-12-01T07:00:00.000Z',assignments:[],statuses:[],historyComplete:true}));
  const events=Array.from({length:2500},(_,i)=>{
    const lead=leads[i%leads.length];
    return {id:'activity-'+i,workEventId:'activity-'+i,leadId:lead.id,actorId:lead.ownerId,type:'call',
      at:'2026-12-02T07:00:00.000Z',metadata:{task_type:'Call',task_outcome:'Connected',task_purpose:'Follow-up'}};
  });
  const facts={agents,allowedAgentIds:agents.map(a=>a.id),aggregateOnly:false,leads,events,plans:[],transitions:[],sales:[],targets:[],
    availability:{historicalLeadState:false,historicalPending:false,events:true,plans:true,transitions:true,sales:false,targets:false}};
  let reads=0;
  const repository={loadKpiFacts:async()=>{reads++;return facts;}};
  const api=createKpiReportApi({repository,workspaceId,now:()=>now,
    json:(res,status,payload)=>{res.status=status;res.body=payload;return true;},readBodyLimited:async req=>req.body});
  const request=async (path,method='GET',body)=>{
    const response={setHeader(){},writeHead(status,headers){this.status=status;this.headers=headers;},end(csv){this.csv=csv;}};
    await api.handle({method,body},response,new URL(path,'http://localhost'),admin);return response;
  };
  const start=performance.now(),summary=await request('/api/reports/kpi?startDate=2026-12-01&endDate=2026-12-21');
  assert.equal(summary.status,200,JSON.stringify(summary.body));const result=summary.body.data;
  assert.equal(result.rows.length,16);assert.equal(result.totals.total.value,912);assert.equal(result.totals.calling.value,2500);
  assert.equal(result.totals.salesValue.status,'unavailable');
  const snapshot=result.snapshotId;
  const first=await request('/api/reports/kpi/drill-down?snapshotId='+snapshot+'&metric=calling&agentId=all&pageSize=25');
  assert.equal(first.status,200,JSON.stringify(first.body));assert.equal(first.body.data.total,2500);assert.equal(first.body.data.records.length,25);assert.equal(first.body.data.nextCursor,'25');
  const second=await request('/api/reports/kpi/drill-down?snapshotId='+snapshot+'&metric=calling&agentId=all&pageSize=25&cursor=25');
  assert.equal(second.status,200);assert.equal(second.body.data.records.length,25);
  const seen=new Set(first.body.data.records.map(x=>x.id));assert.ok(second.body.data.records.every(x=>!seen.has(x.id)));
  const invalid=await request('/api/reports/kpi/drill-down?snapshotId='+snapshot+'&metric=calling&agentId=all&pageSize=51');
  assert.equal(invalid.status,400);
  const csv=await request('/api/reports/kpi/export','POST',{snapshotId:snapshot});
  assert.equal(csv.status,200);assert.equal(csv.headers['X-Report-Snapshot-Id'],snapshot);
  assert.match(csv.csv,/"Total"/);assert.match(csv.csv,/"2500"/);assert.equal(csv.csv.split('\r\n').length,18);
  assert.equal(reads,4,'summary, two evidence pages and export revalidate independently');
  t.diagnostic('Synthetic fixture report, two pages and CSV: '+Math.round(performance.now()-start)+' ms; public summary '+Buffer.byteLength(JSON.stringify(result))+' bytes. Not a production load benchmark.');
});
