const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('responsive registry stylesheet is last and removes intrinsic desktop table overflow', () => {
  const index = read('frontend/index.html');
  const css = read('frontend/shared/data-grid.css');

  assert.ok(index.indexOf('/shared/data-grid.css') > index.indexOf('/meta-intake.css'));
  assert.match(css, /\.page:has\(\.customer-registry-card\)/);
  assert.match(css, /max-width:\s*none/);
  assert.match(css, /container-type:\s*inline-size/);
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /table-layout:\s*fixed/);
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /@container \(max-width:\s*1080px\)/);
  assert.match(css, /@container \(max-width:\s*1240px\)/);
  assert.match(css, /@container \(max-width:\s*960px\)/);
  assert.match(css, /@container \(max-width:\s*820px\)/);
  assert.match(css, /@container \(max-width:\s*760px\)/);
  [
    '.report-goal-table', '.users-table-wrap', '.report-detail-table',
    '.report-hourly-table--matrix', '.report-hourly-table--summary',
    '.dashboard-data-table', '.dashboard-followup-row'
  ].forEach(selector => assert.ok(css.includes(selector), `missing responsive selector: ${selector}`));
  assert.match(css, /\.page:has\(\.report-table-card\)/);
  assert.match(css, /\.page:has\(\.users-table-card\)/);
  assert.match(css, /\.page:has\(\.dashboard-table-card\)/);
  assert.match(css, /content:\s*attr\(data-label\)/);
  assert.doesNotMatch(css, /tbody\s+td\s*\{[^}]*display:\s*none/);
  assert.doesNotMatch(css, /overflow-x:\s*auto/);
});

test('every stacked registry record keeps a visible label for every source field', () => {
  const customers = read('frontend/features/customers/customers-module.js');
  const leads = read('frontend/features/leads/leads-module.js');
  const followups = read('frontend/features/follow-ups/followups-module.js');
  const meta = read('frontend/meta-intake-runtime.js');
  const reportsAndUsers = read('frontend/reports-users-runtime.js');
  const dashboard = read('frontend/features/dashboard/dashboard-module.js');

  [
    'Client name', 'Phone / WhatsApp', 'Email', 'City', 'Interested in', 'Budget',
    'Assigned agent', 'Status / tags', 'Last activity', 'Next follow-up', 'Actions'
  ].forEach(label => assert.ok(customers.includes(`data-label="${label}"`), `missing Client label: ${label}`));

  [
    'Select', 'Lead', 'Phone / WhatsApp', 'Interested in', 'City', 'Source / origin',
    'Owner', 'Status / tags', 'Temperature', 'Actions'
  ].forEach(label => assert.ok(leads.includes(`data-label="${label}"`), `missing Lead label: ${label}`));

  [
    'Name', 'Number', 'Recent Task', 'Last Activity Date', 'Schedule Status', 'Last Activity',
    'Assigned Agent', 'Add New Task'
  ].forEach(label => assert.ok(followups.includes(`data-label="${label}"`), `missing Follow-up label: ${label}`));

  [
    'Select', 'Lead ID', 'Received', 'Lead / Contact', 'Source', 'Interested property',
    'Purpose', 'Budget', 'Payment', 'Attribution', 'CRM owner', 'CRM status / tags',
    'Review status', 'Action'
  ].forEach(label => assert.ok(meta.includes(`data-label="${label}"`), `missing Meta label: ${label}`));

  assert.match(customers, /class="crm-contact-cell"[^>]*data-label="Phone \/ WhatsApp">\$\{customerContactMarkup\(customer\)\}/);
  assert.match(leads, /class="crm-contact-cell"[^>]*data-label="Phone \/ WhatsApp">\$\{leadContactMarkup\(lead\)\}/);
  assert.match(followups, /class="crm-contact-cell"[^>]*data-label="Number"[^>]*>[\s\S]*?\$\{followupContactMarkup\(item\)\}/);
  assert.match(meta, /class="meta-contact-column crm-contact-cell"[^>]*data-label="Lead \/ Contact"[\s\S]*?\$\{metaContactMarkup\(item\)\}/);

  // KPI now uses its own wide semantic matrix, not the stacked legacy
  // Agent/Assigned/Contacted table. Check the replacement layout below.

  [
    'User', 'Role', 'Team', 'Status', 'Invitation', 'Activity', 'Created', 'Action',
    'Visible screens', 'Data scope'
  ].forEach(label => assert.ok(reportsAndUsers.includes(`data-label="${label}"`), `missing User/Access label: ${label}`));

  assert.match(reportsAndUsers, /row\.map\(\(cell, index\) => `<td data-label="\$\{AureumUI\.escape\(headers\[index\]/);
  assert.match(reportsAndUsers, /data-label="User">\$\{person\([\s\S]*?userIdentityMeta\(item\)/);
  assert.match(reportsAndUsers, /privatePhoneMarkup\(item\.phone/);
  assert.match(reportsAndUsers, /class="report-hourly-table report-hourly-table--matrix"/);
  assert.match(reportsAndUsers, /class="report-hourly-table report-hourly-table--summary"/);
  ['Sales agent', 'Actions', 'Peak hour', 'Hour', 'Calls', 'Meetings', 'Messages', 'Visits', 'Follow-ups', 'Total']
    .forEach(label => assert.ok(reportsAndUsers.includes(`data-label="${label}"`), `missing Hourly Report label: ${label}`));

  [
    'Lead Name', 'Source', 'Interested In', 'Assigned Agent', 'Status', 'Created Date'
  ].forEach(label => assert.ok(dashboard.includes(`data-label="${label}"`), `missing Dashboard label: ${label}`));
  assert.match(dashboard, /data-label="Lead Name"[\s\S]*?dashboardPrivatePhone\(item, leadName\)/);
});

test('dedicated KPI responsive matrix retains every metric heading and keeps intrinsic overflow local', () => {
  const kpi = require(path.join(ROOT, 'frontend/features/reports/kpi-report-module.js'));
  const css = read('frontend/features/reports/kpi-report.css');
  const index = read('frontend/index.html');
  assert.ok(index.indexOf('/features/reports/kpi-report.css') > index.indexOf('/shared/data-grid.css'), 'scoped KPI layout follows shared grid');
  const metric = { value: null, status: 'unavailable' };
  const metrics = Object.fromEntries(kpi.KEYS.map(key => [key, metric]));
  const markup = kpi.tableMarkup({ rows: [{agentId:'fixture', name:'Fixture Agent', metrics}], totals: metrics, canDrilldown:false }, { expanded:new Set(kpi.GROUPS.map(group => group.id)) }, 'SUPER_ADMIN');
  assert.equal(kpi.GROUPS.length, 6);
  assert.equal(kpi.KEYS.length, 34);
  const escapeHtml = text => String(text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const headings = [...markup.matchAll(/<th scope="col" class="[^"\n]*" title="[^"\n]*">([^<]*)<\/th>/g)].map(match => match[1]);
  assert.deepEqual(headings,kpi.GROUPS.flatMap(group => group.metrics.map(key => escapeHtml(kpi.METRICS[key].label))), 'every expanded metric has a readable semantic column heading');
  assert.match(markup,/class="akpi-agent-col" rowspan="2" scope="col">Sales agent/);
  assert.match(markup,/<tbody><tr><th class="akpi-agent-col" scope="row">/);
  assert.match(markup,/<tfoot><tr[^>]*><th[^>]*scope="row"/);
  assert.match(markup,/class="akpi-scroll akpi-matrix-scroll" tabindex="0" aria-label="KPI matrix, scroll horizontally if needed"/);
  assert.match(css,/\.akpi-scroll\s*\{[^}]*overflow:\s*auto;[^}]*max-width:\s*100%;[^}]*min-width:\s*0;/);
  assert.match(css,/\.akpi-table thead\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;/);
  assert.match(css,/\.akpi-table tfoot\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0;/);
  assert.match(css,/\.akpi-table \.akpi-agent-col\s*\{[^}]*position:\s*sticky;[^}]*left:\s*0;/);
});

test('KPI script and stylesheet URLs contain the current content fingerprint', () => {
  const { createHash } = require('node:crypto');
  const index = read('frontend/index.html');
  for (const relative of ['features/reports/kpi-report-module.js', 'features/reports/kpi-report.css']) {
    const bytes = read(`frontend/${relative}`).replace(/\r\n/g, '\n');
    const fingerprint = createHash('sha256').update(bytes, 'utf8').digest('hex').slice(0, 16);
    assert.ok(index.includes(`/${relative}?v=kpi-${fingerprint}"`), `Update the cache fingerprint for changed KPI asset: ${relative}`);
  }
});

test('Leads reserves Actions for both nine- and ten-column schemas and pins it within the laptop scroll region', () => {
  const css = read('frontend/shared/data-grid.css');
  const leads = read('frontend/features/leads/leads-module.js');
  // My Leads is nine columns (selection omitted); the old seven-column
  // sizing used all 100% before Temperature and Actions could receive width.
  const widths = selector => [...css.matchAll(/\.app-shell \.lead-data-table([^\n]*) th:nth-child\((\d+)\) \{ width: (\d+)%; \}/g)]
    .filter(match => match[1] === selector)
    .map(match => [Number(match[2]), Number(match[3])]);
  const management = widths(':has(th:nth-child(10))');
  const personal = widths(':not(:has(th:nth-child(10)))');
  for (const [schema, total] of [[management, 10], [personal, 9]]) {
    assert.deepEqual(schema.map(item => item[0]), Array.from({length: total}, (_, i) => i + 1));
    assert.equal(schema.reduce((sum, item) => sum + item[1], 0), 100);
    assert.ok(schema[total - 1][1] >= 9, 'Actions retains enough width for a readable trigger');
  }
  assert.match(leads, /class="table-wrap lead-table-wrap" role="region" aria-label="Leads table, scroll horizontally if needed" tabindex="0"/);
  assert.match(css, /\.app-shell \.lead-table-wrap\s*\{[^}]*overflow:\s*auto;[^}]*overscroll-behavior-inline:\s*contain/);
  assert.match(css, /\.app-shell \.lead-table-wrap \.lead-data-table\s*\{[^}]*min-width:\s*1180px;[^}]*table-layout:\s*fixed/);
  assert.match(css, /\.lead-data-table thead th:last-child,[\s\S]*?\.lead-data-table tbody td\.lead-actions-cell\s*\{[^}]*position:\s*sticky;[^}]*right:\s*0;[^}]*z-index:\s*3;[^}]*background:\s*var\(--paper\)/);
  assert.match(css, /@container \(max-width:\s*760px\)\s*\{[\s\S]*?\.lead-table-wrap \.lead-data-table\s*\{[^}]*min-width:\s*0;[^}]*display:\s*block/);
  assert.match(css, /\.lead-data-table tbody td\.lead-actions-cell\s*\{[^}]*position:\s*static;[^}]*grid-column:\s*1\s*\/\s*-1/);
});

test('Lead Actions use viewport-clamped popovers or usable native disclosure, and respect keyboard/role scope', () => {
  const css = read('frontend/shared/data-grid.css');
  const leads = read('frontend/features/leads/leads-module.js');
  assert.match(leads, /const management = canManage\(\) \? .*data-leads-action="assign"/);
  for (const action of ['data-leads-open=', 'data-leads-action="add-task"', 'data-leads-action="recent-task"']) {
    assert.ok(leads.includes(action), 'required row action remains available: '+action);
  }
  assert.match(leads, /if \(row && event\.target === row && \(event\.key === 'Enter' \|\| event\.key === ' '\)\)/, 'nested summary and buttons keep native keyboard behavior');
  assert.match(leads, /if \(menu\) \{ event\.preventDefault\(\); closeLeadActionMenu\(menu, true\); return; \}/);
  assert.match(leads, /closeOtherLeadActionMenus\(event\.target\.closest\?\.\('\.lead-action-menu'\)\)/);
  assert.match(leads, /typeof options\?\.showPopover !== 'function'\) return;/, 'browsers without Popover API retain native detail');
  assert.match(leads, /const opensAbove = desiredHeight > below && above > below/);
  assert.match(leads, /Math\.max\(inset, Math\.min\(anchor\.right - width, vw - width - inset\)\)/);
  assert.match(leads, /window\.addEventListener\?\.\('resize', repositionLeadActionPopovers\)/);
  assert.match(css, /\.lead-data-table \.lead-action-options\s*\{[^}]*position:\s*relative;[^}]*width:\s*min\(14rem, 100%\)/);
  assert.match(css, /\.lead-action-options\[popover\]:popover-open\s*\{[^}]*position:\s*fixed;[^}]*max-height:\s*var\(--lead-actions-max-height/);
});
