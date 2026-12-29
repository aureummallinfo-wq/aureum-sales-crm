const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/reports-users-runtime.js'), 'utf8');

test('Users route renders the user-management workspace and loads all user roles', () => {
  assert.match(source, /function renderUsers\(\)/);
  assert.match(source, /\['hr', 'HR'\]/);
  assert.match(source, /data-user-action="view"/);
  assert.match(source, /if \(screen === 'agents' \|\| screen === 'access-control'\) loadUsers\(\)/);
  assert.match(source, /\['agents', 'access-control'\]\.includes\(state\.screen\)\) loadUsers\(\)/);
});

test('screen access lists Users while keeping it role-protected', () => {
  assert.match(source, /\['users', 'Users', 'Role-protected user management and team access'\]/);
  assert.match(source, /const USER_MANAGEMENT_ROLES = Object\.freeze\(\['super_admin', 'sales_manager', 'project_manager'\]\)/);
  assert.match(source, /id === 'users'/);
  assert.match(source, /disabled/);
  assert.match(source, /Users, Settings, and Access Control remain role-protected/);
});

test('screen access exposes grouped HR permissions only for HR users', () => {
  assert.match(source, /const HR_SCREEN_OPTIONS = \[/);
  assert.match(source, /\['hr-payroll', 'Payroll'/);
  assert.match(source, /String\(item\.role \|\| ''\)\.toLowerCase\(\) === 'hr'/);
  assert.match(source, /data-screen-access-toggle="hr"/);
  assert.match(source, /data-screen-access-group/);
  assert.match(source, /HR Portal permissions are available only for users with the HR role/);
});

test('Project Manager uses the Sales Manager team scope without changing its session role', () => {
  assert.match(source, /const isSalesManagerScopeRole = role => \['SALES_MANAGER', 'PROJECT_MANAGER'\]/);
  assert.match(source, /isSalesManagerScopeRole\(state\.role\) \? 'Team scope' : 'Company scope'/);
  assert.match(source, /<select name="role" \$\{isSalesManagerScopeRole\(state\.role\) \? 'disabled' : ''\}>/);
  assert.doesNotMatch(source, /state\.role = 'SALES_MANAGER'/);
});

test('HR can load the Reports workspace promised by its navigation', () => {
  const { canAccessScreen } = require('../../../../backend/security-utils');
  assert.equal(canAccessScreen({ role: 'hr' }, 'reports'), true);
  assert.match(source, /async function loadReports\(force = false\) \{\s*if \(!state\.authUser \|\| !canAccess\('reports'\)\) return;/);
});

test('new user accounts default to active access while preserving a pending option', () => {
  assert.match(source, /<option \$\{item\.status === 'Pending' \? 'selected' : ''\}>Pending<\/option>/);
  assert.match(source, /<option \$\{item\.status === 'Active' \|\| !item\.status \? 'selected' : ''\}>Active<\/option>/);
});

