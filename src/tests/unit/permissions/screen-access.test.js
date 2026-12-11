const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canAccessScreen,
  canAccessOperationalRequest,
  hasCompanyDataAccess,
  normalizeScreenAccess,
  operationalScreensForPath
} = require('../../../../backend/security-utils');

test('a Super Admin can grant an HR user operational screens without granting administration or company-wide data', () => {
  const hr = {
    id: 'usr_hr',
    role: 'hr',
    screen_access: ['dashboard', 'leads', 'meta-inbox', 'follow-ups', 'tasks', 'reports', 'goals', 'my-account', 'company-data', 'users', 'settings']
  };

  assert.deepEqual(normalizeScreenAccess(hr.screen_access).includes('users'), false);
  assert.equal(canAccessScreen(hr, 'meta-inbox'), true);
  assert.equal(canAccessScreen(hr, 'goals'), true);
  assert.equal(canAccessScreen(hr, 'users'), false);
  assert.equal(canAccessScreen(hr, 'settings'), false);
  assert.equal(hasCompanyDataAccess(hr), false);
});

test('saved company-data access never elevates team-scoped manager roles', () => {
  const salesManager = { id: 'usr_manager', role: 'sales_manager', team_id: 'team-a', screen_access: ['dashboard', 'reports', 'company-data'] };
  const projectManager = { id: 'usr_project', role: 'project_manager', team_id: 'team-a', screen_access: ['dashboard', 'reports', 'company-data'] };

  assert.equal(hasCompanyDataAccess(salesManager), false);
  assert.equal(hasCompanyDataAccess(projectManager), false);
});

test('a saved screen selection replaces the role default and blocks direct operational requests', () => {
  const hr = { id: 'usr_hr', role: 'hr', screen_access: ['dashboard'] };

  assert.equal(canAccessScreen(hr, 'follow-ups'), false);
  assert.equal(canAccessOperationalRequest(hr, '/api/dashboard/summary', 'GET'), true);
  assert.equal(canAccessOperationalRequest(hr, '/api/follow-ups', 'GET'), false);
  assert.equal(canAccessOperationalRequest(hr, '/api/reports/summary', 'GET'), false);
  assert.equal(canAccessOperationalRequest(hr, '/api/goals', 'GET'), false);
});

test('lead detail APIs remain available to a user with only My Leads', () => {
  const executive = { id: 'usr_exec', role: 'sales_agent', screen_access: ['my-leads'] };

  assert.deepEqual(operationalScreensForPath('/api/leads/lead_123', 'GET'), ['leads', 'my-leads']);
  assert.equal(canAccessOperationalRequest(executive, '/api/leads/my', 'GET'), true);
  assert.equal(canAccessOperationalRequest(executive, '/api/leads/lead_123', 'GET'), true);
  assert.equal(canAccessOperationalRequest(executive, '/api/leads', 'POST'), false);
});
