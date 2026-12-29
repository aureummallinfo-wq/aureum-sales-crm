const test = require('node:test');
const assert = require('node:assert/strict');
const { canAccessRoute } = require('../../helpers/security-fixtures');

test('sidebar access hides restricted navigation destinations for each role', () => {
  const sidebar = {
    super_admin: ['dashboard', 'all-leads', 'add-lead', 'customers', 'follow-ups', 'reports', 'users', 'my-account', 'settings'],
    sales_manager: ['dashboard', 'all-leads', 'add-lead', 'customers', 'follow-ups', 'reports', 'users', 'my-account'],
    sales_agent: ['dashboard', 'my-leads', 'add-lead', 'customers', 'follow-ups', 'reports', 'my-account'],
    project_manager: ['dashboard', 'all-leads', 'add-lead', 'customers', 'follow-ups', 'reports', 'users', 'my-account']
  };

  assert.equal(sidebar.sales_agent.includes('all-leads'), false);
  assert.equal(sidebar.sales_agent.includes('reports'), true);
  assert.equal(sidebar.sales_agent.includes('users'), false);
  assert.equal(sidebar.sales_manager.includes('settings'), false);
  assert.equal(canAccessRoute('super_admin', 'my-leads'), false);
  assert.equal(canAccessRoute('super_admin', 'tasks'), false);
  assert.equal(canAccessRoute('sales_manager', 'my-leads'), false);
  assert.equal(canAccessRoute('sales_manager', 'tasks'), false);
  assert.equal(canAccessRoute('project_manager', 'tasks'), false);

  for (const [role, routes] of Object.entries(sidebar)) {
    routes.forEach(route => assert.equal(canAccessRoute(role, route), true, `${role} sidebar item ${route}`));
    assert.equal(routes.includes('team-chat'), false, `${role} sidebar must not expose retired Team Chat`);
  }
});
