const test = require('node:test');
const assert = require('node:assert/strict');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const security = require('../../../backend/security-utils');

test('relational HR reports expose company aggregates without record lists', async () => {
  const now = new Date().toISOString();
  const users = [
    { id: 'agent-a', full_name: 'Agent A', role: 'sales_agent', status: 'active', team_id: 'team-a', created_at: now },
    { id: 'agent-b', full_name: 'Agent B', role: 'sales_agent', status: 'active', team_id: 'team-b', created_at: now }
  ];
  const leads = [
    { id: 'lead-a', assigned_agent_id: 'agent-a', assigned_team_id: 'team-a', status: 'New', received_at: now, created_at: now },
    { id: 'lead-b', assigned_agent_id: 'agent-b', assigned_team_id: 'team-b', status: 'Closed Won', received_at: now, created_at: now }
  ];
  const customers = [{ id: 'customer-a', lead_id: 'lead-a', assigned_agent_id: 'agent-a', assigned_team_id: 'team-a', customer_status: 'Active', created_at: now }];
  const followUps = [{ id: 'follow-up-a', lead_id: 'lead-a', assigned_agent_id: 'agent-a', assigned_team_id: 'team-a', status: 'Pending', due_date: now.slice(0, 10), due_time: '12:00' }];
  const queryRoles = [];
  const scoped = (actor, rows) => actor?.role === 'super_admin' ? rows : [];
  const repository = {
    findUser: async (_workspace, identifier) => users.find(item => item.id === identifier) || null,
    listUsers: async (_workspace, actor) => { queryRoles.push(actor?.role); return scoped(actor, users); },
    listLeads: async ({ user }) => { queryRoles.push(user?.role); return scoped(user, leads); },
    listCustomers: async ({ user }) => { queryRoles.push(user?.role); return scoped(user, customers); },
    listFollowUps: async ({ user }) => { queryRoles.push(user?.role); return scoped(user, followUps); },
    reportActivities: async () => [],
    reportActivityByHour: async () => []
  };
  const api = createRelationalApi({
    repository, workspaceId: 'workspace-a',
    json: (res, status, body) => { res.status = status; res.body = body; return true; },
    readBody: async req => req.body, readBodyLimited: async req => req.body,
    passwordHash: value => value, passwordPolicySatisfied: () => true,
    leadView: value => value, customerView: value => value, followUpView: value => value,
    publicUser: value => value, userManagementView: (_actor, value) => value,
    notificationView: value => value, rolePermissions: {}, crmTimezone: 'Asia/Karachi', ...security
  });
  const hr = { id: 'hr', full_name: 'HR User', role: 'hr', workspace_id: 'workspace-a' };
  const request = async route => { const response = {}; await api.handle({ method: 'GET' }, response, new URL(route, 'http://crm.test'), hr); return response; };

  const activity = await request('/api/reports/sales-activity?dateRange=all');
  assert.equal(activity.status, 200, JSON.stringify(activity.body));
  assert.equal(activity.body.data.scope.scopeType, 'company');
  assert.equal(activity.body.data.summary.assignedLeads, 2);
  assert.deepEqual(activity.body.data.agents.map(item => item.agentId).sort(), ['agent-a', 'agent-b']);
  const summary = await request('/api/reports/summary?dateRange=all');
  assert.equal(summary.status, 200, JSON.stringify(summary.body));
  assert.equal(summary.body.scope, 'company');
  assert.equal(summary.body.data.assignedLeads, 2);
  const full = await request('/api/reports?dateRange=all');
  assert.equal(full.status, 200, JSON.stringify(full.body));
  assert.deepEqual(full.body.data.followUps, []);
  assert.equal(full.body.data.leadReport.totalLeads, 2);
  assert.equal(queryRoles.every(role => role === 'super_admin'), true);

  queryRoles.length = 0;
  const detail = await request('/api/reports/agents/agent-a?dateRange=all');
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.deepEqual(detail.body.data.leads, []);
  assert.deepEqual(detail.body.data.customers, []);
  assert.deepEqual(detail.body.data.followUps, []);
  assert.deepEqual(detail.body.data.activity, []);
  assert.equal(queryRoles.includes('hr'), true, 'HR drill-down record queries must retain normal non-company scope');
  for (const tab of ['leads', 'customers', 'follow-ups', 'activity']) {
    const result = await request(`/api/reports/agents/agent-a/${tab}?dateRange=all`);
    assert.equal(result.status, 403, `HR report ${tab} tab must be aggregate-only`);
  }
});
