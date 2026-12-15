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
    'Select', 'Lead', 'Phone / WhatsApp', 'Interested in', 'Location', 'Budget',
    'Source / form', 'Owner', 'Status / priority', 'Actions'
  ].forEach(label => assert.ok(leads.includes(`data-label="${label}"`), `missing Lead label: ${label}`));

  [
    'Name', 'Number', 'Recent Task', 'Last Activity Date', 'Status', 'Last Activity',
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

  [
    'Agent', 'Assigned', 'Contacted', 'ART%', 'Overdue', 'Closed',
    'Not Interested', 'Last Activity', 'Action'
  ].forEach(label => assert.ok(reportsAndUsers.includes(`data-label="${label}"`), `missing Report label: ${label}`));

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
