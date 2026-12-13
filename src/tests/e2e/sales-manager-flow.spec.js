const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

test('E2E Sales Manager flow can operate team pipeline but cannot cross into settings', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('dua@aureum.com');

  const leads = await api.request('/api/leads', { headers: { cookie } });
  assert.equal(leads.response.status, 200);
  assert.ok(leads.body.data.every(lead => !lead.assigned_team_id || lead.assigned_team_id === 'team_a'), 'Sales Manager should see the single Sales Team A scope');

  const createdLead = await api.request('/api/leads', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Manager QA Lead',
      phone: '0300-5551234',
      email: 'manager.qa@example.com',
      interested_in: 'Commercial Shop',
      lead_source: 'Manual Entry',
      status: 'New',
      assigned_agent_id: 'usr_003'
    })
  });
  assert.equal(createdLead.response.status, 201);
  assert.equal(createdLead.body.data.assigned_team_id, 'team_a');

  const unassignedLead = await api.request('/api/leads', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Manager Unassigned QA Lead',
      phone: '0300-5551235',
      interested_in: 'Apartment',
      lead_source: 'Manual Entry',
      status: 'New'
    })
  });
  assert.equal(unassignedLead.response.status, 201);
  assert.equal(unassignedLead.body.data.assigned_agent_id, null);
  assert.equal(unassignedLead.body.data.assigned_team_id, 'team_a');

  const searchedLead = await api.request('/api/leads?q=unassigned%20qa', { headers: { cookie } });
  assert.equal(searchedLead.response.status, 200);
  assert.ok(searchedLead.body.data.some(lead => lead.id === unassignedLead.body.data.id));

  const users = await api.request('/api/users', { headers: { cookie } });
  assert.equal(users.response.status, 200);
  assert.ok(users.body.data.every(user => user.role === 'sales_agent' && user.teamId === 'team_a'));

  const outsideAgentReport = await api.request('/api/reports/agents/usr_006', { headers: { cookie } });
  assert.equal(outsideAgentReport.response.status, 200);
  assert.equal(outsideAgentReport.body.data.agent.teamId, 'team_a');

  const settings = await api.request('/api/settings/webhooks', { headers: { cookie } });
  assert.equal(settings.response.status, 403);
});
