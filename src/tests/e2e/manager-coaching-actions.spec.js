const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer, createFixturePassword } = require('../helpers/api-test-server');

// Keep this lifecycle fixture in the future relative to the API's Pakistan business date.
const futureDueDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const payload = { agentId: 'usr_003', metricKey: 'art_percent', metricValue: 42, reportSnapshotId: 'sales-report-test-snapshot', actionText: 'Contact new leads within one hour and record the outcome.', priority: 'high', dueDate: futureDueDate };
const jsonHeaders = cookie => ({ cookie, 'content-type': 'application/json' });

test('manager coaching action lifecycle, team scope, acknowledgement, notification and audit history', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');
  const agent = await api.login('adan@aureum.com');
  const created = await api.request('/api/reports/coaching-actions', { method: 'POST', headers: jsonHeaders(manager), body: JSON.stringify(payload) });
  assert.equal(created.response.status, 201, created.text);
  const actionId = created.body.data.id;
  assert.equal(created.body.data.reportSnapshotId, payload.reportSnapshotId);
  assert.equal(created.body.data.metricValue, payload.metricValue);
  assert.equal(created.body.data.status, 'pending');

  const managerList = await api.request('/api/reports/coaching-actions', { headers: { cookie: manager } });
  assert.equal(managerList.response.status, 200);
  assert.ok(managerList.body.data.some(item => item.id === actionId));
  const agentList = await api.request('/api/reports/coaching-actions', { headers: { cookie: agent } });
  assert.equal(agentList.response.status, 200);
  assert.deepEqual(agentList.body.data.map(item => item.id), [actionId]);
  const notifications = await api.request('/api/notifications', { headers: { cookie: agent } });
  assert.ok(notifications.body.data.some(item => item.related_entity_id === actionId && item.event_type === 'manager_coaching_action_assigned'));

  const ack = await api.request(`/api/reports/coaching-actions/${actionId}`, { method: 'PATCH', headers: jsonHeaders(agent), body: JSON.stringify({ acknowledge: true, acknowledgement: 'I will review new leads at the start of each shift.' }) });
  assert.equal(ack.response.status, 200, ack.text);
  assert.equal(ack.body.data.agent_acknowledgement, 'I will review new leads at the start of each shift.');
  assert.ok(ack.body.data.agent_acknowledged_at);
  for (const status of ['in_progress', 'completed']) {
    const updated = await api.request(`/api/reports/coaching-actions/${actionId}`, { method: 'PATCH', headers: jsonHeaders(manager), body: JSON.stringify({ status }) });
    assert.equal(updated.response.status, 200, updated.text);
    assert.equal(updated.body.data.status, status);
    if (status === 'completed') assert.ok(updated.body.data.completed_at);
  }
  const finalList = await api.request('/api/reports/coaching-actions', { headers: { cookie: manager } });
  const finalAction = finalList.body.data.find(item => item.id === actionId);
  assert.deepEqual(finalAction.history.map(event => event.eventType), ['completed', 'started', 'acknowledged', 'created']);
});

test('manager coaching API rejects unauthorized roles, invalid input, invalid transitions and out-of-scope targets', async t => {
  const api = await startApiServer(t);
  const admin = await api.login('waqas@aureum.com');
  const manager = await api.login('dua@aureum.com');
  const agent = await api.login('adan@aureum.com');
  const deniedCreate = await api.request('/api/reports/coaching-actions', { method: 'POST', headers: jsonHeaders(agent), body: JSON.stringify(payload) });
  assert.equal(deniedCreate.response.status, 403);
  const invalid = await api.request('/api/reports/coaching-actions', { method: 'POST', headers: jsonHeaders(manager), body: JSON.stringify({ ...payload, dueDate: '2026-02-30' }) });
  assert.equal(invalid.response.status, 422);
  assert.equal(invalid.body.error.field, 'dueDate');
  const wrongTeam = await api.request('/api/reports/coaching-actions', { method: 'POST', headers: jsonHeaders(manager), body: JSON.stringify({ ...payload, agentId: 'usr_001' }) });
  assert.equal(wrongTeam.response.status, 422);

  const created = await api.request('/api/reports/coaching-actions', { method: 'POST', headers: jsonHeaders(admin), body: JSON.stringify(payload) });
  assert.equal(created.response.status, 201);
  const actionId = created.body.data.id;
  const agentChange = await api.request(`/api/reports/coaching-actions/${actionId}`, { method: 'PATCH', headers: jsonHeaders(agent), body: JSON.stringify({ status: 'completed' }) });
  assert.equal(agentChange.response.status, 403);
  const badTransition = await api.request(`/api/reports/coaching-actions/${actionId}`, { method: 'PATCH', headers: jsonHeaders(admin), body: JSON.stringify({ status: 'overdue' }) });
  assert.equal(badTransition.response.status, 422);
  const wrongAgentAck = await api.request(`/api/reports/coaching-actions/${actionId}`, { method: 'PATCH', headers: jsonHeaders(await api.login('saqib@aureum.com')), body: JSON.stringify({ acknowledge: true }) });
  assert.equal(wrongAgentAck.response.status, 404);
  const anonymous = await api.request('/api/reports/coaching-actions');
  assert.equal(anonymous.response.status, 401);
});

test('Project Manager has Sales Manager coaching access and team-only report scope', async t => {
  const api = await startApiServer(t);
  const admin = await api.login('waqas@aureum.com');
  const manager = await api.login('dua@aureum.com');
  const projectManagerEmail = 'project.manager.report@aureum.com';
  const projectManagerPassword = createFixturePassword();
  const otherTeamAgentPassword = createFixturePassword();
  const createdProjectManager = await api.request('/api/agents', {
    method: 'POST',
    headers: jsonHeaders(admin),
    body: JSON.stringify({ full_name: 'Report Project Manager', email: projectManagerEmail, password: projectManagerPassword, role: 'project_manager', team_id: 'team_a' })
  });
  assert.equal(createdProjectManager.response.status, 201, createdProjectManager.text);
  const otherTeamAgent = await api.request('/api/agents', {
    method: 'POST',
    headers: jsonHeaders(admin),
    body: JSON.stringify({ full_name: 'Other Team Agent', email: 'other.team.report@aureum.com', password: otherTeamAgentPassword, role: 'sales_agent', team_id: 'team_b' })
  });
  assert.equal(otherTeamAgent.response.status, 201, otherTeamAgent.text);

  const projectManager = await api.login(projectManagerEmail, projectManagerPassword);
  const [managerReport, projectManagerReport] = await Promise.all([
    api.request('/api/reports/sales-activity?dateRange=all', { headers: { cookie: manager } }),
    api.request('/api/reports/sales-activity?dateRange=all', { headers: { cookie: projectManager } })
  ]);
  assert.equal(projectManagerReport.response.status, 200, projectManagerReport.text);
  assert.equal(projectManagerReport.body.data.scope.scopeType, 'team');
  assert.deepEqual(
    projectManagerReport.body.data.agents.map(item => item.agentId).sort(),
    managerReport.body.data.agents.map(item => item.agentId).sort()
  );

  const created = await api.request('/api/reports/coaching-actions', { method: 'POST', headers: jsonHeaders(projectManager), body: JSON.stringify(payload) });
  assert.equal(created.response.status, 201, created.text);
  const actionId = created.body.data.id;
  const list = await api.request('/api/reports/coaching-actions', { headers: { cookie: projectManager } });
  assert.equal(list.response.status, 200, list.text);
  assert.ok(list.body.data.some(item => item.id === actionId));
  for (const status of ['in_progress', 'completed', 'pending']) {
    const updated = await api.request(`/api/reports/coaching-actions/${actionId}`, { method: 'PATCH', headers: jsonHeaders(projectManager), body: JSON.stringify({ status }) });
    assert.equal(updated.response.status, 200, updated.text);
    assert.equal(updated.body.data.status, status);
  }

  const outOfScope = await api.request('/api/reports/coaching-actions', {
    method: 'POST',
    headers: jsonHeaders(projectManager),
    body: JSON.stringify({ ...payload, agentId: otherTeamAgent.body.data.id })
  });
  assert.equal(outOfScope.response.status, 422, outOfScope.text);
});
