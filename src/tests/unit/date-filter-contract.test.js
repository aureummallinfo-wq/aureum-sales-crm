const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('every operational registry renders and stores a date filter', () => {
  const leads = read('frontend/features/leads/leads-module.js');
  const customers = read('frontend/features/customers/customers-module.js');
  const tasks = read('frontend/features/tasks/tasks-module.js');
  const agents = read('frontend/reports-users-runtime.js');
  const followups = read('frontend/features/follow-ups/followups-module.js');
  assert.match(leads, /AureumDateFilter\?\.render\('leads'/);
  assert.match(customers, /AureumDateFilter\?\.render\('customers'/);
  assert.match(tasks, /AureumDateFilter\?\.render\('tasks'/);
  assert.match(agents, /AureumDateFilter\?\.render\('agents'/);
  assert.match(followups, /data-followup-module-date/);
  assert.match(followups, /data-followup-module-custom-start/);
  assert.match(followups, /data-followup-module-custom-end/);
  assert.match(agents, /data-report-date-range/);
  assert.match(agents, /data-report-start/);
  assert.match(agents, /data-report-end/);
  assert.match(agents, /data-report-apply-date/);
});

test('date filters propagate to both relational and fallback data paths', () => {
  const appShell = read('frontend/app-shell.js');
  const tasks = read('frontend/features/tasks/tasks-module.js');
  const relational = read('backend/db/relational-api.js');
  const repository = read('backend/db/neon-repository.js');
  const fallback = read('backend/crm-api-server.js');
  const agents = read('frontend/reports-users-runtime.js');
  assert.match(appShell, /query\.set\('dateFrom'/);
  assert.match(appShell, /query\.set\('dateTo'/);
  // Assignment selections now use repeated query keys; their behavior is
  // covered by the Leads filter UI and multi-select functional tests.
  assert.match(tasks, /query\.set\('dateFrom'/);
  assert.match(agents, /query\.set\('dateFrom'/);
  assert.match(agents, /query\.set\('dateTo'/);
  assert.match(relational, /dateFrom: url\.searchParams\.get\('dateFrom'/);
  assert.match(relational, /dateTo: url\.searchParams\.get\('dateTo'/);
  assert.match(repository, /l\.created_at AT TIME ZONE 'Asia\/Karachi'/);
  assert.match(repository, /c\.created_at AT TIME ZONE 'Asia\/Karachi'/);
  assert.match(repository, /t\.due_at AT TIME ZONE 'Asia\/Karachi'/);
  assert.match(fallback, /lead\.received_at \|\| lead\.created_at/);
  // The same Pakistan-calendar helper must govern both the registry date
  // filter and its Dashboard New drilldown. Functional lifecycle tests cover
  // real before/after local-midnight dates and authorized count parity.
  assert.match(fallback, /function memoryLeadCalendarDate\(lead\) \{/);
  assert.match(fallback, /reportCalendarDate\(parsed\)/);
  assert.match(fallback, /filterDateInRange\(memoryLeadCalendarDate\(lead\), dateFrom, dateTo\)/);
  assert.match(fallback, /filterDateInRange\(memoryLeadCalendarDate\(item\),bounds\.startDate,bounds\.endDate\)/);
  assert.match(fallback, /lead\?\.received_at \|\| lead\?\.created_at \|\| customer\.created_at/);
  assert.match(fallback, /filterDateInRange\(dateValue\(customer\), dateFrom, dateTo\)/);
  assert.match(fallback, /filterDateInRange\(target\.created_at/);
  assert.match(relational, /dateInRange\(item\.created_at,dateFrom,dateTo\)/);
});
