const test = require('node:test');
const assert = require('node:assert/strict');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { startApiServer } = require('../helpers/api-test-server');
const security = require('../../../backend/security-utils');

test('relational personal reports constrain filters, workload, drill-downs and exports before querying activity', async () => {
  const now = new Date().toISOString();
  const agents = ['a','b'].map(key => ({id:`agent-${key}`,full_name:`Agent ${key.toUpperCase()}`,role:'sales_agent',status:'active',team_id:'team-a'}));
  const leads = agents.map((agent,i)=>({id:`lead-${i}`,lead_name:`Lead ${i}`,assigned_agent_id:agent.id,assigned_team_id:'team-a',status:'New',created_at:now,received_at:now}));
  const customers = agents.map((agent,i)=>({id:`customer-${i}`,customer_name:`Customer ${i}`,lead_id:leads[i].id,assigned_agent_id:agent.id,customer_status:'Active',created_at:now}));
  const followUps = agents.map((agent,i)=>({id:`follow-${i}`,lead_id:leads[i].id,assigned_agent_id:agent.id,status:'Pending',due_date:now.slice(0,10),due_time:'12:00'}));
  const activity = agents.map((agent,i)=>({id:`activity-${i}`,agent_id:agent.id,lead_id:leads[i].id,activity_type:'Call',metadata:{task_type:'Call',task_outcome:'Connected'},created_at:now}));
  const activityRequests=[];
  const repository={
    // Deliberately broad user list to test API defense independently of SQL.
    listUsers:async()=>agents,
    findUser:async(_ws,id)=>agents.find(agent=>agent.id===id),
    listLeads:async({user})=>{assert.equal(user.role,'sales_agent');return leads;},
    listCustomers:async()=>customers,listFollowUps:async()=>followUps,
    reportActivityByHour:async(_ws,{agentIds})=>{activityRequests.push(agentIds);return [];},
    reportActivities:async(_ws,{agentIds})=>{activityRequests.push(agentIds);return activity;}
  };
  const api=createRelationalApi({repository,workspaceId:'workspace-a',
    json:(res,status,body)=>{res.status=status;res.body=body;return true;},readBody:async req=>req.body,
    readBodyLimited:async req=>req.body,passwordHash:x=>x,passwordPolicySatisfied:()=>true,
    leadView:x=>x,customerView:x=>x,followUpView:x=>x,publicUser:x=>x,
    userManagementView:(_actor,x)=>x,notificationView:x=>x,rolePermissions:{},crmTimezone:'Asia/Karachi',...security});
  const user={...agents[0],workspace_id:'workspace-a',screen_access:['company-data']};
  async function request(path,method='GET',body) {
    const res={setHeader(){},writeHead(status,headers){this.status=status;this.headers=headers;},end(text){this.text=text;}};
    assert.equal(await api.handle({method,body},res,new URL(path,'http://crm.test'),user),true);
    return res;
  }
  for(const route of ['/api/reports','/api/reports/sales-activity']) {
    const own=await request(route+'?dateRange=all');
    assert.equal(own.status,200,JSON.stringify(own.body));
    assert.ok(!JSON.stringify(own.body).includes('Agent B'));
    assert.ok(!JSON.stringify(own.body).includes('agent-b'));
    assert.ok(!JSON.stringify(own.body).includes('customer-1'));
    assert.ok(!JSON.stringify(own.body).includes('follow-1'));
    const foreign=await request(route+'?dateRange=all&agentId=agent-b');
    assert.equal(foreign.status,200);
    assert.equal(foreign.body.data.summary.assignedLeads,0);
    const foreignTeam=await request(route+'?dateRange=all&teamId=team-b');
    assert.equal(foreignTeam.status,200);
    assert.equal(foreignTeam.body.data.summary.assignedLeads,0);
  }
  for(const suffix of ['','/leads','/customers','/follow-ups','/activity']) {
    assert.equal((await request('/api/reports/agents/agent-b'+suffix+'?dateRange=all')).status,404);
    const self=await request('/api/reports/agents/agent-a'+suffix+'?dateRange=all');
    assert.equal(self.status,200,JSON.stringify(self.body));
    assert.ok(!JSON.stringify(self.body).includes('agent-b'));
  }
  for(const route of ['/api/reports/export/excel','/api/reports/export/pdf']) {
    const csv=await request(route);assert.equal(csv.status,200);assert.ok(!csv.text.includes('Agent B'));
  }
  const csv=await request('/api/reports/export','POST',{reportSection:'activity',dateRange:'all',agentId:'agent-b'});
  assert.equal(csv.status,200);assert.ok(!csv.text.includes('Agent B'));
  assert.ok(activityRequests.length>0);
  assert.ok(activityRequests.every(ids=>ids.every(id=>id==='agent-a')),JSON.stringify(activityRequests));
});

test('memory personal report routes and legacy exports exclude peer agents',async t=>{
  const api=await startApiServer(t);
  const cookie=await api.login('adan@aureum.com');
  for(const path of ['/api/reports','/api/reports/agents','/api/reports/sales-activity']) {
    const r=await api.request(path+'?dateRange=all',{headers:{cookie}});
    assert.equal(r.response.status,200,r.text);
    const agents=Array.isArray(r.body.data)?r.body.data:r.body.data.agents||r.body.data.agentReports;
    assert.deepEqual(agents.map(a=>a.agentId),['usr_003']);
  }
  for(const suffix of ['','/leads','/customers','/follow-ups','/activity']) {
    const r=await api.request('/api/reports/agents/usr_004'+suffix,{headers:{cookie}});
    assert.ok([403,404].includes(r.response.status),r.text);
  }
  const other=await api.request('/api/reports/sales-activity?dateRange=all&agentId=usr_004',{headers:{cookie}});
  assert.equal(other.response.status,200,other.text);assert.deepEqual(other.body.data.agents,[]);
  for(const path of ['/api/reports/export/pdf','/api/reports/export/excel']) {
    const r=await api.request(path,{headers:{cookie}});assert.equal(r.response.status,200,r.text);
    assert.equal(r.text.trim().split('\n').length,2);
    assert.match(r.text,/Adan Abdul Rehman/);
  }
});
