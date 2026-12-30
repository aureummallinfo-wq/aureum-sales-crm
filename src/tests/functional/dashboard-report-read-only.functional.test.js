'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { createNeonRepository } = require('../../../backend/db/neon-repository');

// An aggregate request is not a notification writer. This assertion covers
// all three portal roles without creating or contacting actual recipients.
test('dashboard and aggregate report reads never generate follow-up notifications', async () => {
  const workspaceId = 'workspace-a';
  const now = new Date().toISOString();
  const staff = [
    { id: 'admin', role: 'super_admin', team_id: 'team-a' },
    { id: 'manager', role: 'sales_manager', team_id: 'team-a' },
    { id: 'agent-a', role: 'sales_agent', team_id: 'team-a' },
    { id: 'agent-b', role: 'sales_agent', team_id: 'team-b' }
  ].map(person => ({ ...person, workspace_id: workspaceId, full_name: person.id, status: 'active' }));
  const leads = staff.filter(person => person.role==='sales_agent').map(person => ({ id:`lead-${person.id}`, assigned_agent_id:person.id, assigned_team_id:person.team_id, status:'New', received_at:now, is_new:true }));
  const scoped = (actor, rows) => actor.role==='super_admin' ? rows : rows.filter(row => actor.role==='sales_manager' ? (row.assigned_team_id||row.team_id)===actor.team_id : (row.assigned_agent_id||row.id)===actor.id);
  const leadRequests=[];
  const followUpRequests=[];
  const repository = {
    listUsers: async (_ws,user)=>scoped(user,staff),
    listLeads: async req=>{leadRequests.push(req);const rows=scoped(req.user,leads);return req.pagination?{rows:rows.slice(0,req.pagination.pageSize),meta:req.includeMeta===false?undefined:{total:rows.length}}:rows;},
    listCustomers: async()=>[],
    listFollowUps: async req=>{followUpRequests.push(req);assert.equal(req.notify,false,'aggregate read must not write notifications');return [];},
    reportActivityByHour: async()=>[], reportActivities: async()=>[]
  };
  const api=createRelationalApi({repository,workspaceId,json:(res,status,body)=>{res.status=status;res.body=body;return true;},readBody:async req=>req.body,readBodyLimited:async req=>req.body,leadView:x=>x,customerView:x=>x,followUpView:x=>x,publicUser:x=>x,userManagementView:(_actor,x)=>x,notificationView:x=>x,rolePermissions:{},crmTimezone:'Asia/Karachi'});
  async function request(user,path) {
    const res={};assert.equal(await api.handle({method:'GET'},res,new URL(path,'http://crm.test'),user),true);assert.equal(res.status,200,JSON.stringify(res.body));return res.body;
  }
  for(const actor of staff.slice(0,3)){
    const before=leadRequests.length;
    const dashboard=await request(actor,'/api/dashboard/initial?dateRange=all');
    const requestRows=leadRequests.slice(before);
    assert.equal(requestRows.length,2);
    assert.equal(requestRows[0].pagination,undefined);
    assert.equal(requestRows[1].includeMeta,false);
    assert.equal(requestRows[1].pagination.pageSize,8);
    assert.equal(requestRows[1].user.role,actor.role);
    assert.equal(dashboard.data.summary.totalLeads,actor.role==='super_admin'?2:1);
    assert.equal(dashboard.data.recentLeads.length,actor.role==='super_admin'?2:1);
    await request(actor,'/api/reports?dateRange=all');
    await request(actor,'/api/reports/sales-activity?dateRange=all');
  }
  assert.equal(followUpRequests.length,9);
  // The public registry still gets its pagination metadata; only a trusted
  // caller supplies includeMeta:false to the underlying repository.
  const result=await request(staff[0],'/api/leads?page=1&pageSize=10&includeMeta=false');
  assert.equal(result.meta.total,2);
  assert.equal(leadRequests.at(-1).includeMeta,undefined);
});

test('bounded recent rows bypass registry totals/facets but preserve row query authorization and pagination', async () => {
  const statements=[];
  const repository=createNeonRepository({query:async (statement,params=[])=>{
    statements.push({statement,params});
    if(statement.includes("to_regclass('crm.tasks')"))return [{evidence_tasks:true}];
    return [];
  }});
  const workspaceId='workspace-a';
  const user={id:'admin',role:'super_admin',workspace_id:workspaceId};
  const pagination={page:1,pageSize:8,offset:0};
  const recent=await repository.listLeads({workspaceId,user,pagination,includeMeta:false});
  assert.deepEqual(recent,{rows:[]});
  assert.equal(statements.length,2,'only task-schema discovery and bounded page SQL');
  const bounded=statements.at(-1);
  assert.match(bounded.statement,/l\.workspace_id = \$1/);
  assert.match(bounded.statement,/l\.deleted_at IS NULL/);
  assert.match(bounded.statement,/ORDER BY COALESCE\(l\.received_at, l\.created_at\) DESC, l\.id DESC LIMIT \$2 OFFSET \$3/);
  assert.deepEqual(bounded.params,[workspaceId,8,0]);
  statements.length=0;
  const registry=await repository.listLeads({workspaceId,user,pagination});
  assert.deepEqual(registry.rows,[]);
  assert.equal(registry.meta.total,0);
  assert.ok(statements.some(({statement})=>statement.includes('COUNT(*)::bigint AS total')));
  assert.ok(statements.some(({statement})=>statement.includes('array_agg(DISTINCT')));
  const tags=statements.find(({statement})=>statement.startsWith('WITH scoped_leads AS'));
  assert.match(tags.statement,/WITH scoped_leads AS \(\s*SELECT l\.id,l\.metadata,/);
  assert.doesNotMatch(tags.statement,/SELECT l\.\*|AS linked_customer_id|AS assigned_agent_id_legacy|AS status,/);
  // The row, count, and tag reads use the same joined scope.
  const from='FROM crm.leads l LEFT JOIN crm.lead_statuses ls ON ls.id = l.status_id';
  const tagFrom=tags.statement.slice(tags.statement.indexOf(from),tags.statement.indexOf(' WHERE l.workspace_id =',tags.statement.indexOf(from)));
  const pageFrom=bounded.statement.slice(bounded.statement.indexOf(from),bounded.statement.indexOf(' WHERE l.workspace_id =',bounded.statement.indexOf(from)));
  assert.equal(tagFrom,pageFrom);
  assert.deepEqual(statements.at(-1),bounded,'normal and lightweight reads use identical bounded row SQL');
});
