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

test('Super Admin keeps intrinsic access even if a stored list is incomplete', async () => {
  const api = testApi();
  const user = { id: 'usr_admin', role: 'super_admin', screen_access: ['dashboard'] };
  const payroll = await request(api, '/api/hr/payroll', user);

  assert.equal(payroll.status, 200);
  assert.ok(Array.isArray(payroll.body.data));
});

