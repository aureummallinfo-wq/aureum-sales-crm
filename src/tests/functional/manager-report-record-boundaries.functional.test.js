const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

test('memory manager endpoints expose and mutate only same-team sales agents', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');

  const managerRead = await api.request('/api/agents/usr_002', { headers: { cookie: manager } });
  assert.equal(managerRead.response.status, 403);

  const managerStatus = await api.request('/api/agents/usr_002/status', {
    method: 'PATCH',
    headers: { cookie: manager, 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'inactive' })
  });
  assert.equal(managerStatus.response.status, 403);

  const agentRead = await api.request('/api/agents/usr_003', { headers: { cookie: manager } });
  assert.equal(agentRead.response.status, 200);
  assert.equal(agentRead.body.data.role, 'sales_agent');
});

test('HR keeps aggregate Reports access but cannot read report record tabs', async t => {
  const api = await startApiServer(t);
  const admin = await api.login('waqas@aureum.com');
  const password = 'HrAggregateOnly123!';
  const created = await api.request('/api/users', {
    method: 'POST',
    headers: { cookie: admin, 'content-type': 'application/json' },
    body: JSON.stringify({
      fullName: 'HR Aggregate QA',
      email: 'hr.aggregate.qa@example.test',
      phone: '03001234569',
      role: 'hr',
      status: 'Active',
      temporaryPassword: password,
      sendAccessEmail: false,
      requirePasswordChangeOnFirstLogin: false
    })
  });
  assert.equal(created.response.status, 201, created.text);
  const hr = await api.login('hr.aggregate.qa@example.test', password);

  assert.equal((await api.request('/api/reports/summary', { headers: { cookie: hr } })).response.status, 200);
  assert.equal((await api.request('/api/reports/agents', { headers: { cookie: hr } })).response.status, 200);
  const detail = await api.request('/api/reports/agents/usr_003', { headers: { cookie: hr } });
  assert.equal(detail.response.status, 200, detail.text);
  assert.deepEqual(detail.body.data.leads, []);
  assert.deepEqual(detail.body.data.customers, []);
  assert.deepEqual(detail.body.data.followUps, []);
  assert.deepEqual(detail.body.data.activity, []);
  for (const tab of ['leads', 'customers', 'follow-ups', 'activity']) {
    const result = await api.request(`/api/reports/agents/usr_003/${tab}`, { headers: { cookie: hr } });
    assert.equal(result.response.status, 403, `HR report ${tab} tab must be aggregate-only`);
  }
});
