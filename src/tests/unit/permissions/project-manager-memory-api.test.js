const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../../helpers/api-test-server');

test('memory API keeps Project Manager edits team-safe and HR dashboard aggregate-only', async t => {
  const api = await startApiServer(t);
  const admin = await api.login('waqas@aureum.com');
  const requestJson = (route, cookie, method, body) => api.request(route, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const createUser = async input => {
    const result = await requestJson('/api/users', admin, 'POST', { status: 'Active', sendAccessEmail: false, requirePasswordChangeOnFirstLogin: false, ...input });
    assert.equal(result.response.status, 201, result.text);
    return result.body.user;
  };

  await createUser({
    fullName: 'Memory Project Manager',
    email: 'memory-pm@example.test',
    phone: '03001234561',
    role: 'project_manager',
    teamId: 'team_a',
    temporaryPassword: 'MemoryProject1!'
  });
  const projectManager = await api.login('memory-pm@example.test', 'MemoryProject1!');

  const roleEscalation = await requestJson('/api/agents/usr_003', projectManager, 'PATCH', { role: 'hr' });
  assert.equal(roleEscalation.response.status, 403, roleEscalation.text);
  const teamEscalation = await requestJson('/api/agents/usr_003', projectManager, 'PATCH', { team_id: 'team_b' });
  assert.equal(teamEscalation.response.status, 403, teamEscalation.text);
  const allowedProfileEdit = await requestJson('/api/agents/usr_003', projectManager, 'PATCH', { phone: '03001234562' });
  assert.equal(allowedProfileEdit.response.status, 200, allowedProfileEdit.text);
  assert.equal(allowedProfileEdit.body.data.role, 'sales_agent');
  assert.equal(allowedProfileEdit.body.data.team_id, 'team_a');

  await createUser({
    fullName: 'Memory HR User',
    email: 'memory-hr@example.test',
    phone: '03001234563',
    role: 'hr',
    temporaryPassword: 'MemoryHuman1!'
  });
  const hr = await api.login('memory-hr@example.test', 'MemoryHuman1!');
  const dashboard = await api.request('/api/dashboard/initial?dateRange=all', { headers: { cookie: hr } });
  assert.equal(dashboard.response.status, 200, dashboard.text);
  assert.equal(dashboard.body.scope, 'People operations overview');
  assert.deepEqual(dashboard.body.data.recentLeads, []);
  assert.deepEqual(dashboard.body.data.todayFollowUps, []);
  assert.ok(dashboard.body.data.summary.totalLeads > 0, 'HR dashboard should retain company aggregate totals');

  const legacyReport = await api.request('/api/reports/summary?dateRange=all', { headers: { cookie: hr } });
  assert.equal(legacyReport.response.status, 200, legacyReport.text);
  assert.equal(legacyReport.body.scope, 'company');
  assert.ok(legacyReport.body.data.assignedLeads > 0, 'HR should receive company aggregate report totals');

  const activityReport = await api.request('/api/reports/sales-activity?dateRange=all', { headers: { cookie: hr } });
  assert.equal(activityReport.response.status, 200, activityReport.text);
  assert.equal(activityReport.body.data.scope.scopeType, 'company');
  assert.ok(activityReport.body.data.summary.assignedLeads > 0, 'HR sales activity must use company aggregate scope');
  assert.ok(activityReport.body.data.agents.length > 0, 'HR should receive the aggregate agent roster');
  assert.equal((await api.request('/api/users', { headers: { cookie: hr } })).response.status, 403);
  assert.equal((await api.request('/api/settings', { headers: { cookie: hr } })).response.status, 403);
});
