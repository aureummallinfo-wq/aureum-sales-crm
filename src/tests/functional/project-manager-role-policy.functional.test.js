const test = require('node:test');
const assert = require('node:assert/strict');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const security = require('../../../backend/security-utils');

test('relational role policy keeps Project Managers team-scoped and denies HR manager authority', async () => {
  const users = [
    { id: 'pm-a', full_name: 'Project Manager A', email: 'pm-a@example.test', role: 'project_manager', status: 'active', team_id: 'team-a', created_at: '2026-01-01' },
    { id: 'agent-a', full_name: 'Agent A', email: 'agent-a@example.test', role: 'sales_agent', status: 'active', team_id: 'team-a', created_at: '2026-01-02' },
    { id: 'agent-b', full_name: 'Agent B', email: 'agent-b@example.test', role: 'sales_agent', status: 'active', team_id: 'team-b', created_at: '2026-01-03' },
    { id: 'hr', full_name: 'HR User', email: 'hr@example.test', role: 'hr', status: 'active', team_id: null, created_at: '2026-01-04' }
  ];
  const leads = [
    { id: 'lead-a', full_name: 'Team A Lead', assigned_agent_id: 'agent-a', assigned_team_id: 'team-a', status: 'New', received_at: '2026-12-11T08:00:00Z' },
    { id: 'lead-b', full_name: 'Team B Lead', assigned_agent_id: 'agent-b', assigned_team_id: 'team-b', status: 'New', received_at: '2026-12-11T09:00:00Z' }
  ];
  const calls = [];
  const scopedUsers = actor => {
    if (actor?.role === 'super_admin') return users;
    if (actor?.role === 'sales_manager' || actor?.role === 'project_manager') return users.filter(item => item.team_id === actor.team_id);
    return users.filter(item => item.id === actor?.id);
  };
  const scopedLeads = actor => {
    if (actor?.role === 'super_admin') return leads;
    if (actor?.role === 'sales_manager' || actor?.role === 'project_manager') return leads.filter(item => item.assigned_team_id === actor.team_id);
    return leads.filter(item => item.assigned_agent_id === actor?.id);
  };
  const repository = {
    listUsers: async (_workspace, actor) => {
      calls.push({ method: 'listUsers', role: actor?.role, teamId: actor?.team_id });
      return scopedUsers(actor);
    },
    listTeams: async () => [
      { id: 'team-a-db', legacy_id: 'team-a', name: 'Team A' },
      { id: 'team-b-db', legacy_id: 'team-b', name: 'Team B' }
    ],
    findUser: async (_workspace, identifier) => users.find(item => item.id === identifier) || null,
    userActivity: async () => [],
    reportRows: async (_workspace, actor) => scopedUsers(actor).filter(item => item.role === 'sales_agent').map(item => ({ agentId: item.id })),
    listLeads: async ({ user, agentId, pagination }) => {
      calls.push({ method: 'listLeads', role: user?.role, teamId: user?.team_id, pagination: Boolean(pagination) });
      const rows = scopedLeads(user).filter(item => !agentId || item.assigned_agent_id === agentId);
      return pagination ? { rows, meta: { total: rows.length } } : rows;
    },
    listCustomers: async ({ user }) => {
      calls.push({ method: 'listCustomers', role: user?.role, teamId: user?.team_id });
      return [];
    },
    listFollowUps: async ({ user }) => {
      calls.push({ method: 'listFollowUps', role: user?.role, teamId: user?.team_id });
      return [];
    },
    reportActivityByHour: async () => [],
    createUser: async (_workspace, actor, input) => {
      calls.push({ method: 'createUser', role: actor?.role, teamId: actor?.team_id, input });
      return { id: 'created-agent', ...input };
    },
    updateUser: async (_workspace, identifier, patch, actor) => {
      calls.push({ method: 'updateUser', identifier, role: actor?.role, teamId: actor?.team_id, patch });
      return { ...users.find(item => item.id === identifier), ...patch };
    },
    bulkAssignLeads: async () => {
      calls.push({ method: 'bulkAssignLeads' });
      return [];
    }
  };
  const api = createRelationalApi({
    repository,
    workspaceId: 'workspace-a',
    json: (res, status, body) => { res.status = status; res.body = body; return true; },
    readBody: async req => req.body,
    readBodyLimited: async req => req.body,
    passwordHash: value => `hash:${value}`,
    passwordPolicySatisfied: () => true,
    leadView: value => value,
    customerView: value => value,
    followUpView: value => value,
    publicUser: value => value,
    userManagementView: (_actor, value) => value,
    notificationView: value => value,
    rolePermissions: {},
    crmTimezone: 'Asia/Karachi',
    ...security
  });
  const projectManager = { id: 'pm-a', role: 'project_manager', team_id: 'team-a', workspace_id: 'workspace-a', full_name: 'Project Manager A' };
  const salesManager = { id: 'manager-a', role: 'sales_manager', team_id: 'team-a', workspace_id: 'workspace-a', full_name: 'Sales Manager A' };
  const hr = { id: 'hr', role: 'hr', team_id: null, workspace_id: 'workspace-a', full_name: 'HR User' };
  const request = async (route, method = 'GET', body = {}, actor = projectManager) => {
    const response = {};
    await api.handle({ method, body }, response, new URL(route, 'http://crm.test'), actor);
    return response;
  };

  const usersResponse = await request('/api/users');
  assert.equal(usersResponse.status, 200, JSON.stringify(usersResponse.body));
  assert.deepEqual(usersResponse.body.data.map(item => item.id), ['pm-a', 'agent-a']);
  assert.equal(calls.find(call => call.method === 'listUsers').role, 'sales_manager', 'Project Manager must use the existing team-manager policy role');

  const sameTeamResponse = await request('/api/users/agent-a');
  assert.equal(sameTeamResponse.status, 200, JSON.stringify(sameTeamResponse.body));
  const crossTeamResponse = await request('/api/users/agent-b');
  assert.equal(crossTeamResponse.status, 403, JSON.stringify(crossTeamResponse.body));
  for (const route of ['/api/users/pm-a', '/api/users/pm-a/audit-log', '/api/users/pm-a/leads']) {
    const leadershipRead = await request(route);
    assert.equal(leadershipRead.status, 403, `${route} must not expose same-team leadership records to a manager`);
  }

  const createdResponse = await request('/api/users', 'POST', { fullName: 'New Agent', email: 'new-agent@example.test', role: 'sales_agent', temporaryPassword: 'Temporary1!' });
  assert.equal(createdResponse.status, 201, JSON.stringify(createdResponse.body));
  const createCall = calls.find(call => call.method === 'createUser');
  assert.equal(createCall.role, 'sales_manager');
  assert.equal(createCall.input.role, 'sales_agent');
  assert.equal(createCall.input.team_id, 'team-a');
  const crossTeamCreateResponse = await request('/api/users', 'POST', { fullName: 'Cross-team Agent', email: 'cross-team@example.test', role: 'sales_agent', teamId: 'team-b', temporaryPassword: 'Temporary1!' });
  assert.equal(crossTeamCreateResponse.status, 403);
  const crossTeamSnakeCaseCreateResponse = await request('/api/users', 'POST', { full_name: 'Cross-team Agent Two', email: 'cross-team-two@example.test', role: 'sales_agent', team_id: 'team-b', temporaryPassword: 'Temporary1!' });
  assert.equal(crossTeamSnakeCaseCreateResponse.status, 403);
  assert.equal(calls.filter(call => call.method === 'createUser').length, 1, 'Cross-team creation must be rejected before persistence');
  const escalationResponse = await request('/api/users', 'POST', { fullName: 'Another Manager', email: 'manager@example.test', role: 'project_manager', temporaryPassword: 'Temporary1!' });
  assert.equal(escalationResponse.status, 403);

  const roleEscalationResponse = await request('/api/users/agent-a', 'PATCH', { role: 'hr' });
  assert.equal(roleEscalationResponse.status, 403);
  const teamEscalationResponse = await request('/api/users/agent-a', 'PATCH', { team_id: 'team-b' });
  assert.equal(teamEscalationResponse.status, 403);
  const salesManagerCrossTeamCreate = await request('/api/users', 'POST', { fullName: 'Manager Cross-team Agent', email: 'manager-cross-team@example.test', role: 'sales_agent', teamId: 'team-b', temporaryPassword: 'Temporary1!' }, salesManager);
  assert.equal(salesManagerCrossTeamCreate.status, 403);
  const salesManagerRoleEscalation = await request('/api/users/agent-a', 'PATCH', { role: 'sales_manager' }, salesManager);
  assert.equal(salesManagerRoleEscalation.status, 403);
  const salesManagerTeamEscalation = await request('/api/users/agent-a', 'PATCH', { teamId: 'team-b' }, salesManager);
  assert.equal(salesManagerTeamEscalation.status, 403);
  assert.equal(calls.some(call => call.method === 'updateUser'), false, 'Role and team escalation must be rejected before persistence');
  const allowedUpdateResponse = await request('/api/users/agent-a', 'PATCH', { fullName: 'Agent A Updated' });
  assert.equal(allowedUpdateResponse.status, 200, JSON.stringify(allowedUpdateResponse.body));
  const updateCall = calls.find(call => call.method === 'updateUser');
  assert.equal(updateCall.role, 'sales_manager');
  assert.equal(updateCall.patch.role, 'sales_agent');
  assert.equal(updateCall.patch.team_id, 'team-a');

  const hrUsersResponse = await request('/api/users', 'GET', {}, hr);
  assert.equal(hrUsersResponse.status, 403);
  const hrBulkAssignResponse = await request('/api/leads/bulk-assign', 'PATCH', { lead_ids: ['lead-a'], assigned_agent_id: 'agent-a' }, hr);
  assert.equal(hrBulkAssignResponse.status, 403);
  assert.equal(calls.some(call => call.method === 'bulkAssignLeads'), false, 'HR must be rejected before the assignment repository is called');
  for (const tab of ['leads', 'customers', 'follow-ups']) {
    const hrDetailResponse = await request(`/api/reports/agents/agent-a/${tab}`, 'GET', {}, hr);
    assert.equal(hrDetailResponse.status, 403, `HR must not receive report ${tab} records`);
  }

  calls.length = 0;
  const range = 'dateRange=custom&startDate=2026-12-01&endDate=2026-12-31';
  const projectManagerDashboard = await request(`/api/dashboard/initial?${range}`);
  assert.equal(projectManagerDashboard.status, 200, JSON.stringify(projectManagerDashboard.body));
  assert.equal(projectManagerDashboard.body.scope, 'team');
  assert.deepEqual(projectManagerDashboard.body.data.recentLeads.map(item => item.id), ['lead-a']);
  const projectManagerRecent = await request(`/api/dashboard/recent-leads?${range}`);
  assert.equal(projectManagerRecent.status, 200, JSON.stringify(projectManagerRecent.body));
  assert.deepEqual(projectManagerRecent.body.data.map(item => item.id), ['lead-a']);
  assert.equal(calls.some(call => call.role === 'super_admin'), false, 'Project Manager dashboard queries must not receive company scope');

  calls.length = 0;
  const hrDashboard = await request(`/api/dashboard/initial?${range}`, 'GET', {}, hr);
  assert.equal(hrDashboard.status, 200, JSON.stringify(hrDashboard.body));
  assert.deepEqual(hrDashboard.body.data.recentLeads, []);
  assert.deepEqual(hrDashboard.body.data.todayFollowUps, []);
  const hrLeadQueries = calls.filter(call => call.method === 'listLeads');
  assert.equal(hrLeadQueries.some(call => call.role === 'super_admin' && !call.pagination), true, 'HR dashboard aggregates may use company report scope');
  assert.equal(hrLeadQueries.some(call => call.role === 'hr' && call.pagination), true, 'HR recent-lead record query must retain normal HR scope');
});
