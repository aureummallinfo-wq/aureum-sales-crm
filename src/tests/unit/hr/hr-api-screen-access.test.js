'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHrStore, createHrApi } = require('../../../../backend/hr-attendance');

function testApi() {
  const store = createMemoryHrStore({ seedDemo: false });
  return createHrApi({
    store,
    json(res, status, body) { res.status = status; res.body = body; },
    readBody: async () => ({}),
    sendText(res, status, body) { res.status = status; res.body = body; },
    now: () => Date.parse('2026-12-19T10:00:00.000Z')
  });
}

async function request(api, path, user) {
  const res = {};
  const handled = await api.handle({ method: 'GET' }, res, new URL(`http://localhost${path}`), user, 'ws-test');
  return { handled, ...res };
}

test('HR API denies a known resource when its screen permission is absent', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-attendance'] };

  const overview = await request(api, '/api/hr/overview', user);
  const payroll = await request(api, '/api/hr/payroll', user);

  assert.equal(overview.handled, true);
  assert.equal(overview.status, 403);
  assert.equal(payroll.status, 403);
});

test('HR API allows the resource selected in screen access', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-attendance'] };
  const attendance = await request(api, '/api/hr/attendance?from=2026-12-19&to=2026-12-19', user);

  assert.equal(attendance.handled, true);
  assert.equal(attendance.status, 200);
  assert.ok(Array.isArray(attendance.body.data));
});

test('Super Admin cannot access HR data even with stale HR grants', async () => {
  const api = testApi();
  const user = { id: 'usr_admin', role: 'super_admin', screen_access: ['dashboard', 'hr-payroll'] };
  assert.equal((await request(api, '/api/hr/payroll', user)).status, 403);
  assert.equal((await request(api, '/api/hr/payroll', { role: 'super_admin' })).status, 403);
  assert.equal((await request(api, '/api/hr/payroll', { role: 'sales_agent', screen_access: ['hr-payroll'] })).status, 403);
});

test('encoded HR resources enforce the same screen permission and malformed paths fail closed', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-attendance'] };
  assert.equal((await request(api, '/api/hr/pay%72oll', user)).status, 403);
  assert.equal((await request(api, '/api/hr/%61ttendance', user)).status, 200);
  assert.equal((await request(api, '/api/hr/%zz', { role: 'hr' })).status, 403);
  assert.equal((await request(api, '/api/hr/constructor', { role: 'hr' })).status, 403);
  assert.equal((await request(api, '/api/hr/attendance', { ...user, status: 'inactive' })).status, 403);
});

