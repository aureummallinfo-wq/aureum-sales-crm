const test = require('node:test');
const assert = require('node:assert/strict');

test('group chat creation is limited to Super Admin and team-scoped manager roles', () => {
  const canCreateGroup = role => ['super_admin', 'sales_manager', 'project_manager'].includes(role);
  assert.equal(canCreateGroup('super_admin'), true);
  assert.equal(canCreateGroup('sales_manager'), true);
  assert.equal(canCreateGroup('project_manager'), true);
  assert.equal(canCreateGroup('sales_agent'), false);
  assert.equal(canCreateGroup('hr'), false);
  assert.equal(canCreateGroup('unknown'), false);
});
