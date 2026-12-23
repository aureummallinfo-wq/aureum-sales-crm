const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/leads/leads-module.js'), 'utf8');

function leadPage(role, items, total) {
  const state = { role, leads: { items, meta: { page: 1, pageSize: items.length, total } }, leadFilters: {} };
  const window = {};
  const context = vm.createContext({
    state, window,
    document: { addEventListener() {}, querySelector() { return null; } },
    person: name => `<span class="person-name">${name}</span>`,
    pageHeader: (_, title) => `<h1>${title}</h1>`,
    apiFetch() { throw new Error('Rendering lead summaries must not call APIs'); }
  });
  vm.runInContext(SOURCE, context);
  return { state, render: my => window.renderLeads(my) };
}

function fixture(id, data = {}) {
  return { id, full_name: id, status: 'New', city: 'Lahore', assigned_agent_id: 'agent-1', assigned_agent: 'Agent 1', created_at: '2026-12-20T12:00:00Z', ...data };
}

function summary(html, label) {
  const cards = Array.from(html.matchAll(/<div class="card lead-summary-card"><div class="kpi-label">([^<]*)<\/div><div class="kpi-value">([^<]*)<\/div><div class="lead-summary-detail [^"]*">([^<]*)<\/div><\/div>/g));
  const matches = cards.filter(card => card[1] === label);
  assert.equal(matches.length, 1, `Expected exactly one ${label} card`);
  return { value: Number(matches[0][2]), detail: matches[0][3] };
}

function firstActionSummary(html, value) {
  assert.match(html, /lead-summary-grid/);
  assert.doesNotMatch(html, /<div class="kpi-label">New \/ No Activity<\/div>/);
  assert.deepEqual(summary(html, 'Needs first action'), {
    value,
    detail: 'Current page · After assignment / reassignment'
  });
}

function row(html, id) {
  const match = html.match(new RegExp(`<tr data-lead-module-row="${id}"[^>]*>[\\s\\S]*?<\\/tr>`));
  assert.ok(match, `Expected ${id} row`);
  return match[0];
}

test('All Leads shows one assignment first-action KPI, not a total of New leads or all matching pages', () => {
  const app = leadPage('SALES_MANAGER', [
    fixture('new-unworked', { needs_action: true }),
    fixture('reassigned-unworked', { status: 'Contacted', needs_action: true, reassignment_pending: true, previous_assigned_agent: 'Previous advisor' }),
    fixture('new-worked', { needs_action: false }),
    fixture('unassigned', { assigned_agent_id: null, assigned_agent: null, needs_action: false })
  ], 37);
  const html = app.render(false);
  firstActionSummary(html, 2);
  assert.equal(summary(html, 'Matching leads').value, 37);
  assert.equal(summary(html, 'Unassigned leads').value, 1);
  assert.match(row(html, 'new-unworked'), /class="needs-action"/);
  assert.match(row(html, 'new-unworked'), /New — No Activity/);
  assert.match(row(html, 'reassigned-unworked'), /class="needs-action"/);
  assert.match(row(html, 'reassigned-unworked'), /Reassigned — Needs Action/);
  assert.match(row(html, 'reassigned-unworked'), /Previously: Previous advisor/);
  assert.doesNotMatch(row(html, 'new-worked'), /class="needs-action"|lead-needs-action-badge/);
  assert.doesNotMatch(row(html, 'unassigned'), /class="needs-action"|lead-needs-action-badge/);
});

test('My Leads current-page KPI follows the rendered filter and next page without changing unread/reassigned ordering', () => {
  const firstPage = [
    fixture('fresh-priority', { needs_action: true }),
    fixture('handoff-priority', { city: 'Karachi', needs_action: true, status: 'Follow-up', reassignment_pending: true, previous_assigned_agent: 'Previous advisor' }),
    fixture('worked-recent', { needs_action: false, created_at: '2026-12-21T12:00:00Z' })
  ];
  const app = leadPage('SALES_AGENT', firstPage, 24);
  let html = app.render(true);
  firstActionSummary(html, 2);
  assert.equal(summary(html, 'Matching leads').value, 24);
  assert.ok(html.indexOf('data-lead-module-row="fresh-priority"') < html.indexOf('data-lead-module-row="worked-recent"'));
  assert.ok(html.indexOf('data-lead-module-row="handoff-priority"') < html.indexOf('data-lead-module-row="worked-recent"'));

  app.state.leadFilters.city = 'Lahore';
  // The server owns the filtered page, ordering, and matching count.
  app.state.leads.items = firstPage.filter(lead => lead.city === 'Lahore');
  app.state.leads.meta.total = 12;
  html = app.render(true);
  firstActionSummary(html, 1);
  assert.doesNotMatch(html, /data-lead-module-row="handoff-priority"/);
  assert.equal(summary(html, 'Matching leads').value, 12);
  app.state.leadFilters = { assignment: 'reassigned' };
  app.state.leads.items = firstPage.filter(lead => lead.reassignment_pending);
  app.state.leads.meta.total = 1;
  html = app.render(true);
  firstActionSummary(html, 1);
  assert.match(row(html, 'handoff-priority'), /Reassigned — Needs Action/);
  assert.doesNotMatch(html, /data-lead-module-row="fresh-priority"/);

  app.state.leadFilters = {};
  app.state.leads.meta = { ...app.state.leads.meta, page: 2, total: 24 };
  app.state.leads.items = [fixture('needs-page-2', { needs_action: true }), fixture('worked-page-2', { needs_action: false })];
  html = app.render(true);
  firstActionSummary(html, 1);
  assert.equal(summary(html, 'Matching leads').value, 24);
  assert.doesNotMatch(html, /data-lead-module-row="fresh-priority"/);

  app.state.leads.items[0].needs_action = false;
  html = app.render(true);
  firstActionSummary(html, 0);
  assert.doesNotMatch(row(html, 'needs-page-2'), /class="needs-action"|lead-needs-action-badge/);
});

test('empty page shows zero first-action rows while initial loading/error does not show a misleading KPI', () => {
  const app = leadPage('SUPER_ADMIN', [], 0);
  firstActionSummary(app.render(false), 0);
  assert.match(app.render(false), /No leads match these filters/);
  app.state.leads.loading = true;
  assert.doesNotMatch(app.render(false), /lead-summary-grid|<div class="kpi-label">Needs first action<\/div>/);
  app.state.leads.loading = false;
  app.state.leads.error = 'Unavailable';
  assert.doesNotMatch(app.render(false), /lead-summary-grid|<div class="kpi-label">Needs first action<\/div>/);
});
