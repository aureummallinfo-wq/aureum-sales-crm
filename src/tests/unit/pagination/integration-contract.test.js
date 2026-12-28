'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../../../');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('CRM shell loads shared pagination assets before feature modules', () => {
  const html = read('frontend/index.html');
  assert.match(html, /shared\/pagination\.css/);
  assert.match(html, /shared\/pagination\.js/);
  assert.ok(html.indexOf('/shared/pagination.js') < html.indexOf('/features/leads/leads-module.js'));
  assert.ok(html.indexOf('/shared/pagination.js') < html.indexOf('/features/customers/customers-module.js'));
  assert.ok(html.indexOf('/shared/pagination.js') < html.indexOf('/features/follow-ups/followups-module.js'));
  assert.ok(html.indexOf('/shared/pagination.js') < html.indexOf('/features/tasks/tasks-module.js'));
});

test('priority CRM loaders request database-backed page and pageSize', () => {
  const shell = read('frontend/app-shell.js');
  assert.match(shell, /page[^\n]*String\(paging\.page\)/);
  assert.match(shell, /pageSize[^\n]*String\(paging\.pageSize\)/);
  assert.match(shell, /\/api\/leads\/my/);
  assert.match(shell, /\/api\/customers\/my/);
  assert.match(shell, /\/api\/follow-ups\/my/);

  const tasks = read('frontend/features/tasks/tasks-module.js');
  assert.match(tasks, /query\.set\('page', String\(tasks\.pagination\.page\)\)/);
  assert.match(tasks, /query\.set\('pageSize', String\(tasks\.pagination\.pageSize\)\)/);
});

test('All Leads, My Leads, Customers, Follow-ups, and Tasks render shared pagers', () => {
  const leads = read('frontend/features/leads/leads-module.js');
  const customers = read('frontend/features/customers/customers-module.js');
  const followups = read('frontend/features/follow-ups/followups-module.js');
  const tasks = read('frontend/features/tasks/tasks-module.js');

  assert.match(leads, /AureumPagination\?\.render[\s\S]*'leads'/);
  assert.match(leads, /AureumPagination\.attach\(document, 'leads'/);
  assert.match(customers, /AureumPagination\?\.render[\s\S]*'customers'/);
  assert.match(customers, /AureumPagination\.attach\(document, 'customers'/);
  assert.match(followups, /AureumPagination\?\.render[\s\S]*'followups'/);
  assert.match(followups, /AureumPagination\.attach\(document, 'followups'/);
  assert.match(tasks, /AureumPagination\?\.render[\s\S]*'tasks'/);
  assert.match(tasks, /AureumPagination\.attach\(document, 'tasks'/);
});

test('list APIs keep legacy callers compatible and page only explicit pagination requests', () => {
  const api = read('backend/db/relational-api.js');
  const repository = read('backend/db/neon-repository.js');

  assert.match(api, /parsePagination/);
  assert.match(api, /paginationRequest\(url, res\)/);
  assert.match(repository, /pagination = null/);
  assert.match(repository, /ORDER BY l\.created_at DESC, l\.id DESC/);
  assert.match(repository, /ORDER BY c\.created_at DESC, c\.id DESC/);
  assert.match(repository, /t\.created_at DESC, t\.id DESC/);
  assert.match(repository, /ON CONFLICT \(user_id,dedupe_key\) DO NOTHING/);
  assert.doesNotMatch(repository, /(?:ls\.name|src\.name|l\.interested_in|l\.priority|l\.assigned_agent_id|c\.customer_status|c\.assigned_agent_id|t\.status|t\.priority|t\.assigned_to) = \${params\.length}/);
  assert.doesNotMatch(repository, /const p = `\${params\.length}`/);
  assert.ok(repository.includes("const limitParam = '$' + limit; const offsetParam = '$' + offset;"));
  assert.match(repository, /LIMIT \${limitParam} OFFSET \${offsetParam}/);
});

test('direct record routes load their server-paginated datasets on boot and navigation', () => {
  const shell = read('frontend/app-shell.js');

  assert.match(shell, /if \(state\.authUser && state\.screen === 'leads'\) loadLeads\(false\)/);
  assert.match(shell, /if \(state\.authUser && state\.screen === 'my-leads'\) loadLeads\(true\)/);
  assert.match(shell, /if \(state\.authUser && state\.screen === 'tasks' && typeof loadTasks === 'function'\) loadTasks\(\)/);
  assert.match(shell, /if \(screen === 'leads'\) loadLeads\(false\)/);
  assert.match(shell, /if \(screen === 'my-leads'\) loadLeads\(true\)/);
  assert.match(shell, /if \(screen === 'tasks' && typeof loadTasks === 'function'\) loadTasks\(\)/);
  assert.match(shell, /window\.addEventListener\('popstate',[\s\S]*state\.screen === 'leads'[\s\S]*loadLeads\(false\)/);
});

test('production deployment and schema updates require explicit opt-in, including protected main source maintenance', () => {
  const workflow = read('.github/workflows/deploy-production.yml');
  assert.match(workflow, /if: \$\{\{ \(github\.event_name == 'push' && contains\(github\.event\.head_commit\.message, '\[deploy-vps\]'\)\) \|\| \(github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && inputs\.deploy_source_tags\) \}\}/);
  assert.match(workflow, /deploy_source_tags:\s*\n\s+description:[^\n]*\n\s+required: false\s*\n\s+type: boolean\s*\n\s+default: false/);
  const migrationModes = [...workflow.matchAll(/^\s+MIGRATION_MODE: (.+)$/gm)].map(match => match[1].trim());
  const sourceModes = [...workflow.matchAll(/^\s+SOURCE_BACKFILL_MODE: (.+)$/gm)].map(match => match[1].trim());
  assert.deepEqual(migrationModes, Array(2).fill("${{ (contains(github.event.head_commit.message, '[migrate-vps]') || (github.event_name == 'workflow_dispatch' && inputs.deploy_source_tags)) && 'apply' || 'require-current' }}"));
  assert.deepEqual(sourceModes, Array(2).fill("${{ (contains(github.event.head_commit.message, '[source-backfill-vps]') || (github.event_name == 'workflow_dispatch' && inputs.deploy_source_tags)) && 'apply' || 'off' }}"));
  assert.match(workflow, /if \[\[ "\$MIGRATION_MODE" = apply && "\$SOURCE_BACKFILL_MODE" != apply \]\]; then[\s\S]*?expected_ack="writes-paused:\$\{GITHUB_SHA\}"/);
  assert.match(workflow, /if \[\[ "\$SOURCE_BACKFILL_MODE" = apply \]\]; then[\s\S]*?test "\$MIGRATION_MODE" = apply[\s\S]*?test "\$SOURCE_RELEASE_SHA" = "\$GITHUB_SHA"/);
  assert.match(workflow, /AUREUM_MIGRATION_MODE='\$MIGRATION_MODE'/);
  assert.doesNotMatch(workflow, /AUREUM_SCHEMA_BASELINE_THROUGH=013 bash/);
});
