const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canAccessRoute,
  canAccessScreen,
  defaultScreenAccess,
  operationalScreensForPath
} = require('../../../../backend/security-utils');

test('Lead Bank is available to sales roles but never HR', () => {
  for (const role of ['super_admin', 'sales_manager', 'sales_agent', 'project_manager']) {
    assert.equal(canAccessRoute(role, 'lead-bank'), true);
    assert.ok(defaultScreenAccess(role).includes('lead-bank'));
  }
  assert.equal(canAccessRoute('hr', 'lead-bank'), false);
  assert.equal(defaultScreenAccess('hr').includes('lead-bank'), false);
});

test('custom screen access must explicitly include Lead Bank', () => {
  assert.equal(canAccessScreen({ role: 'sales_agent', screen_access: ['dashboard', 'my-leads'] }, 'lead-bank'), false);
  assert.equal(canAccessScreen({ role: 'sales_agent', screen_access: ['dashboard', 'my-leads', 'lead-bank'] }, 'lead-bank'), true);
  assert.deepEqual(operationalScreensForPath('/api/lead-bank/search', 'GET'), ['lead-bank']);
});
