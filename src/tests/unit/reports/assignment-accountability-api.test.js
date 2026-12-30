'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createKpiReportApi}=require('../../../../backend/kpi-report-api');

test('assignment SLA API exposes only allowed sales scopes and omits HR aggregate',async()=>{
  const at='2026-12-01T06:00:00Z',now=new Date('2026-12-05T12:00:00Z');
  const agents=[{id:'a',name:'Agent A',teamId:'ta'},{id:'b',name:'Agent B',teamId:'tb'}];
  const leads=agents.map(({id},i)=>({id:'private-lead-'+id,ownerId:id,status:'New',createdAt:at,receivedAt:at,
    assignments:[{id:'private-epoch-'+id,ownerId:id,at,requiresAction:true,responseHistoryVerified:true,fromOwnerId:null}],
    responseEvents:i===0?[{id:'private-response',leadId:'private-lead-a',actorId:'a',at:'2026-12-01T07:00:00Z',type:'Call',metadata:{task_outcome:'Connected'},verifiedAssignmentId:'private-epoch-a'}]:[]}));
  const repository={loadKpiFacts:async({user})=>{
    const allowedAgentIds=user.role==='sales_agent'?[user.id]:user.role==='sales_manager'?['a']:user.role==='hr'?[]:['a','b'];
    return {agents:agents.filter(x=>allowedAgentIds.includes(x.id)),allowedAgentIds,
      aggregateOnly:user.role==='hr',leads,events:[],plans:[],transitions:[],availability:{responseAccountability:true,currentLeadState:true,events:true,workEvents:true}};
  }};
  const api=createKpiReportApi({repository,workspaceId:'workspace',now:()=>now,json:(res,status,payload)=>{res.status=status;res.body=payload;return true;},readBodyLimited:async()=>({})});
  const get=async(role,id,extra='')=>{
    const res={setHeader(){}};
    await api.handle({method:'GET'},res,new URL('http://localhost/api/reports/kpi?startDate=2026-12-01&endDate=2026-12-05'+extra),{id,role,team_id:'ta',workspace_id:'workspace'});
    return res;
  };
  const a=await get('sales_agent','a');assert.equal(a.status,200,JSON.stringify(a.body));
  assert.deepEqual(a.body.data.rows.map(x=>x.agentId),['a']);
  assert.equal(a.body.data.responseAccountability.timely,1);
  assert.equal(a.body.data.responseAccountability.compliancePct,100);
  const b=await get('sales_agent','b');assert.equal(b.status,200);
  assert.equal(b.body.data.responseAccountability.overdueUntouched,1);
  assert.equal(b.body.data.responseAccountability.compliancePct,0);
  const manager=await get('sales_manager','m');assert.equal(manager.status,200);
  assert.equal(manager.body.data.responseAccountability.assignmentCount,1);
  const admin=await get('super_admin','admin');assert.equal(admin.status,200);
  assert.equal(admin.body.data.responseAccountability.assignmentCount,2);
  assert.equal(admin.body.data.responseAccountability.compliancePct,50);
  for(const r of [a,b,manager,admin])assert.doesNotMatch(JSON.stringify(r.body.data.responseAccountability),/private-(lead|epoch|response)/);
  assert.equal((await get('sales_agent','a','&agentIds=b')).status,403);
  const hr=await get('hr','hr');assert.equal(hr.status,200);
  assert.equal(hr.body.data.responseAccountability,undefined);
  assert.deepEqual(hr.body.data.rows,[]);
});
