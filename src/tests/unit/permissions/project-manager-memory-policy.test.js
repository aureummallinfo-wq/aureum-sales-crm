const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../backend/crm-api-server.js'), 'utf8');

test('memory policy imports and reuses the shared team-manager role helper', () => {
  assert.match(source, /hasCompanyDataAccess, isSalesManagerScopeRole, canAccessScreen/);
  assert.match(source, /isSalesManagerScopeRole\(actor\.role\).*target\.role === 'sales_agent'/);
  assert.match(source, /function canCreateGroup\(user\).*isSalesManagerScopeRole\(user\.role\)/);
  assert.match(source, /function canAddGroupMember\(user, target\).*isSalesManagerScopeRole\(user\.role\).*target\.team_id === user\.team_id/);
});

test('Project Manager dashboard remains team scoped while HR record cards are redacted', () => {
  assert.match(source, /const dashboardScopeUser = user\.role === 'hr' \? \{ \.\.\.user, role: 'super_admin' \} : user/);
  assert.match(source, /isSalesManagerScopeRole\(user\.role\) \? `\$\{userTeamName\(user\.team_id\) \|\| 'Sales team'\} · Team data`/);
  assert.doesNotMatch(source, /\['project_manager', 'hr'\]\.includes\(user\.role\).*role: 'super_admin'/);
  assert.doesNotMatch(source, /project_manager' \? 'Company-wide operations'/);
});

test('memory dashboard gives HR aggregates without record-level lead or follow-up visibility', () => {
  assert.match(source, /const recentLeads = user\.role === 'hr' \? \[\]/);
  assert.match(source, /const todayFollowUps = user\.role === 'hr' \? \[\]/);
  assert.match(source, /agentPerformance: \['sales_agent', 'hr'\]\.includes\(user\.role\) \? null/);
});

test('Project Manager permission metadata matches Sales Manager without granting HR manager rights', () => {
  assert.match(source, /sales_manager: managerPermissions\.includes\(key\)/);
  assert.match(source, /project_manager: managerPermissions\.includes\(key\)/);
  assert.match(source, /hr: \['dashboard\.view', 'followups\.manage', 'reports\.view'\]\.includes\(key\)/);
  assert.match(source, /requireRole\(req, res, \['super_admin'\]\)/);
});

test('manager user and agent edits cannot escalate role or move a user across teams', () => {
  assert.match(source, /canCreateManagedUser\(actor, nextRole\) \|\| !canManageTeam\(actor, nextTeam\)/);
  assert.match(source, /const nextRole = body\.role \?\? target\.role/);
  assert.match(source, /const nextTeamId = body\.team_id \?\? target\.team_id/);
  assert.match(source, /nextRole !== 'sales_agent' \|\| nextTeamId !== actor\.team_id/);
  assert.match(source, /Only Super Admin can change teams/);
});
