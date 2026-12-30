const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/leads/leads-module.js'), 'utf8');

function leadPage(role, items, meta) {
  const state = { role, leads: { items, meta: { page: 1, pageSize: items.length, ...meta } }, leadFilters: {} };
  const window = { AureumFollowUpNoteUI: { closureReasonField: () => '', closureReasonHintField: () => '' } };
  const context = vm.createContext({
    state, window,
    document: { addEventListener() {}, querySelector() { return null; } },
    person: name => `<span class="person-name">${name}</span>`,
    pageHeader: (_, title) => `<h1>${title}</h1>`,
    apiFetch() { throw new Error('Rendering lead summaries must not call APIs'); }
  });
  vm.runInContext(SOURCE, context);
  return { state, render: my => window.renderLeads(my), drawer: lead => { state.leadDetail = { data: lead }; return window.renderLeadDrawer(); } };
}

function fixture(id, data = {}) {
  return { id, full_name: id, status: 'New', city: 'Lahore', assigned_agent_id: 'agent-1', assigned_agent: 'Agent 1', created_at: '2026-12-20T12:00:00Z', ...data };
}

function summaries(html) {
  return Array.from(html.matchAll(/<div class="card lead-summary-card"><div class="kpi-label">([^<]*)<\/div><div class="kpi-value">([^<]*)<\/div>/g)).map(([, label, value]) => [label, value]);
}

function expectSummaries(html, matching, fresh, assigned) {
  assert.deepEqual(summaries(html), [['Total Leads', matching], ['New leads', fresh], ['Assigned leads', assigned]]);
}

function row(html, id) {
  const match = html.match(new RegExp(`<tr data-lead-module-row="${id}"[^>]*>[\\s\\S]*?<\\/tr>`));
  assert.ok(match, `Expected ${id} row`);
  return match[0];
}

test('All Leads renders scoped server aggregates and retains first-action row indicators', () => {
  const app = leadPage('SALES_MANAGER', [
    fixture('new-unworked', { needs_action: true }),
    fixture('reassigned-unworked', { status: 'Contacted', needs_action: true, reassignment_pending: true, previous_assigned_agent: 'Previous advisor' }),
    fixture('new-worked', { needs_action: false }),
    fixture('unassigned', { assigned_agent_id: null, assigned_agent: null, needs_action: false })
  ], { total: 37, newCount: 9, assignedCount: 17 });
  const html = app.render(false);
  expectSummaries(html, '37', '9', '17');
  assert.match(row(html, 'new-unworked'), /class="needs-action"/);
  assert.match(row(html, 'new-unworked'), /New [—-] No Activity/);
  assert.doesNotMatch(html, /needs-action-panel|New lead [\u2014-] Needs Action|This stays highlighted until the assigned salesperson/);
  assert.match(row(html, 'reassigned-unworked'), /class="needs-action"/);
  assert.match(row(html, 'reassigned-unworked'), /Reassigned [—-] Needs Action/);
  assert.match(row(html, 'reassigned-unworked'), /Previously: Previous advisor/);
  assert.doesNotMatch(row(html, 'new-worked'), /class="needs-action"|lead-needs-action-badge/);
  assert.doesNotMatch(row(html, 'unassigned'), /class="needs-action"|lead-needs-action-badge/);
});

test('My Leads uses scoped filtered totals across pages and preserves reassignment visibility', () => {
  const firstPage = [
    fixture('fresh-priority', { needs_action: true }),
    fixture('handoff-priority', { city: 'Karachi', needs_action: true, status: 'Follow-up', reassignment_pending: true, previous_assigned_agent: 'Previous advisor' }),
    fixture('worked-recent', { needs_action: false, created_at: '2026-12-21T12:00:00Z' })
  ];
  const app = leadPage('SALES_AGENT', firstPage, { total: 24, newCount: 9, assignedCount: 24 });
  let html = app.render(true);
  expectSummaries(html, '24', '9', '24');
  assert.doesNotMatch(html, /needs-action-panel|New lead [\u2014-] Needs Action|This stays highlighted until the assigned salesperson/);
  assert.ok(html.indexOf('data-lead-module-row="fresh-priority"') < html.indexOf('data-lead-module-row="worked-recent"'));
  assert.ok(html.indexOf('data-lead-module-row="handoff-priority"') < html.indexOf('data-lead-module-row="worked-recent"'));
  app.state.leadFilters.city = 'Lahore';
  app.state.leads.items = firstPage.filter(lead => lead.city === 'Lahore');
  Object.assign(app.state.leads.meta, { total: 12, newCount: 5, assignedCount: 12 });
  html = app.render(true);
  expectSummaries(html, '12', '5', '12');
  assert.doesNotMatch(html, /data-lead-module-row="handoff-priority"/);
  app.state.leadFilters = { assignment: 'reassigned' };
  app.state.leads.items = firstPage.filter(lead => lead.reassignment_pending);
  Object.assign(app.state.leads.meta, { total: 1, newCount: 0, assignedCount: 1 });
  html = app.render(true);
  expectSummaries(html, '1', '0', '1');
  assert.match(row(html, 'handoff-priority'), /Reassigned [—-] Needs Action/);
  assert.doesNotMatch(html, /data-lead-module-row="fresh-priority"/);
  app.state.leadFilters = {};
  Object.assign(app.state.leads.meta, { page: 2, total: 24, newCount: 9, assignedCount: 24 });
  app.state.leads.items = [fixture('needs-page-2', { needs_action: true }), fixture('worked-page-2', { needs_action: false })];
  html = app.render(true);
  expectSummaries(html, '24', '9', '24');
  assert.doesNotMatch(html, /data-lead-module-row="fresh-priority"/);
  app.state.leads.items[0].needs_action = false;
  html = app.render(true);
  expectSummaries(html, '24', '9', '24');
  assert.doesNotMatch(row(html, 'needs-page-2'), /class="needs-action"|lead-needs-action-badge/);
});

test('empty results show server zeroes, and loading or errors do not show stale summary totals', () => {
  const app = leadPage('SUPER_ADMIN', [], { total: 0, newCount: 0, assignedCount: 0 });
  expectSummaries(app.render(false), '0', '0', '0');
  assert.match(app.render(false), /No leads match these filters/);
  app.state.leads.loading = true;
  assert.doesNotMatch(app.render(false), /lead-summary-grid/);
  app.state.leads.loading = false;
  app.state.leads.error = 'Unavailable';
  assert.doesNotMatch(app.render(false), /lead-summary-grid/);
});

test('first-action explanatory panels are absent from the lead table and detail drawer, without losing handoff controls', () => {
  const fresh = fixture('fresh', { needs_action: true });
  const reassigned = fixture('handoff', { needs_action: true, status: 'Contacted', reassignment_pending: true, previous_assigned_agent: 'Previous advisor' });
  const app = leadPage('SALES_AGENT', [fresh, reassigned], { total: 2, newCount: 1, assignedCount: 2 });
  app.state.authUser = { id: 'agent-1' };
  const html = app.render(true);
  const freshRow = row(html, 'fresh');
  assert.match(freshRow, /class="needs-action"/);
  assert.match(freshRow, /lead-needs-action-badge">New [\u2014-] No Activity/);
  assert.match(freshRow, /badge-neutral">New/);
  assert.match(freshRow, /data-leads-action="add-task"/);
  const handoffRow = row(html, 'handoff');
  assert.match(handoffRow, /lead-needs-action-badge">Reassigned [\u2014-] Needs Action/);
  assert.match(handoffRow, /Previously: Previous advisor/);
  assert.match(handoffRow, /data-lead-reassignment-ack/);
  const freshDrawer = app.drawer(fresh);
  assert.match(freshDrawer, /badge-neutral">New/);
  assert.match(freshDrawer, /data-leads-action="add-task"/);
  const handoffDrawer = app.drawer(reassigned);
  assert.match(handoffDrawer, /Reassigned to you/);
  assert.match(handoffDrawer, /Previously: Previous advisor/);
  assert.match(handoffDrawer, /data-lead-reassignment-ack/);
  for (const markup of [html, freshDrawer, handoffDrawer]) {
    assert.doesNotMatch(markup, /needs-action-panel|New lead [\u2014-] Needs Action|This stays highlighted until the assigned salesperson/);
  }
});
