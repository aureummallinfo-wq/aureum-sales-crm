const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canAccessScreen,
  canAccessOperationalRequest,
  hasCompanyDataAccess,
  normalizeScreenAccess,
  normalizeScreenAccessForRole,
  HR_ACCESS_CONTROLLED_SCREENS,
  operationalScreensForPath
} = require('../../../../backend/security-utils');

test('every sales agent has personal Reports access without company-data elevation', () => {
  for (const screen_access of [undefined, null, [], ['my-leads'], ['reports', 'company-data'], '[]']) {
    const user = { id:'agent-a', role:'sales_agent', screen_access };
    assert.equal(canAccessScreen(user, 'reports'), true);
    assert.equal(canAccessOperationalRequest(user, '/api/reports/sales-activity', 'GET'), true);
    assert.equal(canAccessOperationalRequest(user, '/api/reports/kpi/export', 'POST'), true);
    assert.equal(hasCompanyDataAccess(user), false);
    assert.equal(canAccessScreen(user, 'settings'), false);
  }
  assert.equal(canAccessScreen({role:'sales_manager',screen_access:[]},'reports'),false);
});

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

test('HR screens are individually configurable only for HR; Super Admin retains administration but not HR', () => {
  const hr = { id: 'usr_hr', role: 'hr', screen_access: ['dashboard', 'hr-attendance', 'hr-leave', 'hr-approvals', 'hr-onboarding'] };
  const salesAgent = { id: 'usr_sales', role: 'sales_agent', screen_access: ['dashboard', 'hr-attendance'] };
  const superAdmin = { id: 'usr_admin', role: 'super_admin', screen_access: ['dashboard', 'hr-payroll'] };

  assert.equal(HR_ACCESS_CONTROLLED_SCREENS.length, 18);
  assert.equal(canAccessScreen(hr, 'hr-attendance'), true);
  assert.equal(canAccessScreen(hr, 'hr-approvals'), true);
  assert.equal(canAccessScreen(hr, 'hr-onboarding'), true);
  assert.equal(canAccessScreen(hr, 'hr-offboarding'), false);
  assert.equal(canAccessScreen(hr, 'hr-audit'), false);
  assert.equal(canAccessScreen(hr, 'hr-compliance'), false);
  assert.equal(canAccessScreen(hr, 'hr-assets'), false);
  assert.equal(canAccessScreen(hr, 'hr-payroll'), false);
  assert.deepEqual(normalizeScreenAccessForRole(['dashboard', 'hr-attendance'], 'sales_agent'), ['dashboard']);
  assert.deepEqual(normalizeScreenAccessForRole(['dashboard', 'hr-attendance'], 'super_admin'), ['dashboard']);
  assert.equal(canAccessScreen(salesAgent, 'hr-attendance'), false);
  assert.equal(canAccessScreen(superAdmin, 'hr-payroll'), false);
  assert.equal(canAccessScreen(superAdmin, 'access-control'), true);
  assert.equal(canAccessScreen({ role: 'hr' }, 'hr-payroll'), true);
  assert.deepEqual(normalizeScreenAccessForRole(['dashboard', 'hr-payroll'], 'super_admin'), ['dashboard']);
});

test('HR API resources map to the same screen permission enforced by the portal', () => {
  const attendanceOnly = { id: 'usr_hr', role: 'hr', screen_access: ['hr-attendance'] };

  assert.deepEqual(operationalScreensForPath('/api/hr/attendance', 'GET'), ['hr-attendance']);
  assert.deepEqual(operationalScreensForPath('/api/hr/approvals', 'GET'), ['hr-approvals']);
  assert.deepEqual(operationalScreensForPath('/api/hr/onboarding', 'GET'), ['hr-onboarding']);
  assert.deepEqual(operationalScreensForPath('/api/hr/offboarding', 'GET'), ['hr-offboarding']);
  assert.deepEqual(operationalScreensForPath('/api/hr/audit', 'GET'), ['hr-audit']);
  assert.deepEqual(operationalScreensForPath('/api/hr/compliance', 'GET'), ['hr-compliance']);
  assert.deepEqual(operationalScreensForPath('/api/hr/assets', 'GET'), ['hr-assets']);
  assert.deepEqual(operationalScreensForPath('/api/hr/asset-assignments/assignment-1', 'PATCH'), ['hr-assets']);
  assert.deepEqual(operationalScreensForPath('/api/hr/employees/employee-1/profile', 'GET'), ['hr-employees']);
  assert.deepEqual(operationalScreensForPath('/api/hr/employees/employee-1/compensation', 'POST'), ['hr-payroll']);
  assert.deepEqual(operationalScreensForPath('/api/hr/payroll/period-1/compute', 'POST'), ['hr-payroll']);
  assert.deepEqual(operationalScreensForPath('/api/hr/holidays', 'POST'), ['hr-leave']);
  assert.equal(canAccessOperationalRequest(attendanceOnly, '/api/hr/attendance', 'GET'), true);
  assert.equal(canAccessOperationalRequest(attendanceOnly, '/api/hr/payroll', 'GET'), false);
  assert.equal(canAccessOperationalRequest(attendanceOnly, '/api/hr/pay%72oll', 'GET'), false);
  assert.equal(canAccessOperationalRequest(attendanceOnly, '/api/hr/%61ttendance', 'GET'), true);
  assert.equal(canAccessOperationalRequest({ role: 'super_admin' }, '/api/hr/attendance', 'GET'), false);
  assert.equal(canAccessOperationalRequest({ role: 'hr' }, '/api/hr/%zz', 'GET'), false);
});

test('legacy CRM accounts retain non-HR operations while Super Admin stays outside HR by default', () => {
  const legacyAgent = { id: 'usr_legacy_agent', role: 'sales_agent' };
  const superAdmin = { id: 'usr_admin', role: 'super_admin' };

  assert.equal(canAccessOperationalRequest(legacyAgent, '/api/reports/coaching-actions', 'GET'), true);
  assert.equal(canAccessOperationalRequest(superAdmin, '/api/hr/attendance', 'GET'), false);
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

