const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(path.join(root, 'frontend', file), 'utf8');
const fields = (html, name) => [...html.matchAll(/<select\b([^>]+)>([\s\S]*?)<\/select>/g)]
  .filter(match => match[1].includes('name="' + name + '"')).map(match => match[2]);
const choices = html => [...html.matchAll(/<option[^>]*value="([^"]*)"[^>]*>/g)].map(match => match[1]);

function forms(role = 'SALES_MANAGER') {
  const state = {
    role, screen: 'leads', authUser: { id: 'agent-1', full_name: 'Agent' },
    leads: { items: [], meta: { page: 1, pageSize: 25, total: 0, newCount: 0, assignedCount: 0, statusTagCounts: { New: 0 } } }, leadFilters: {},
    customerModule: { statusesLoaded: true, editing: true },
    leadModule: { agentsLoaded: true, agents: [{ id: 'agent-1', full_name: 'Agent', role: 'sales_agent', status: 'Active' }] }
  };
  const listeners = {}, requests = [];
  const window = { AureumFollowUpDateUtils: { todayInTimezone: () => '2026-12-30' } };
  class FormData {
    constructor(form) { this.values = form.values; }
    entries() { return this.values[Symbol.iterator](); }
    getAll(key) { return this.values.filter(([name]) => name === key).map(([,value]) => value); }
    get(key) { return this.getAll(key)[0] ?? null; }
  }
  const context = vm.createContext({ state, window, FormData,
    document: { addEventListener(type, listener) { (listeners[type] ||= []).push(listener); }, querySelector() {} },
    isManager: () => role !== 'SALES_AGENT', render() {}, showToast() {}, navigate() {},
    apiFetch(endpoint, options) { requests.push({ endpoint, payload: JSON.parse(options.body) }); return new Promise(() => {}); },
    person: name => name, formField: (_label, _name, markup) => markup, pageHeader: (_, title) => '<h1>' + title + '</h1>',
    badge: text => text, icons: {}
  });
  vm.runInContext(read('shared/crm-status-tags.js'), context);
  vm.runInContext(read('features/follow-ups/utils/followup-note-ui.js'), context);
  vm.runInContext(read('features/leads/leads-module.js'), context);
  vm.runInContext(read('features/customers/customers-module.js'), context);
  const lead = data => ({ id: 'lead-1', full_name: 'Fixture', assigned_agent_id: 'agent-1', interested_in: 'Studio', ...data });
  const customer = data => ({ id: 'client-1', full_name: 'Fixture', interested_in: 'Studio', ...data });
  function submit(form, entries) { for (const handler of listeners.submit) handler({ preventDefault() {}, target: { matches: selector => selector === form, values: entries } }); }
  return { state, window, requests, submit, lead, customer };
}

function assertNoNewOptions(html) {
  for (const options of fields(html, 'tags')) {
    assert.ok(choices(options).includes('Contacted'));
    assert.ok(!choices(options).some(value => /^(new|active)$/i.test(value)), options);
  }
}

test('manual intake defaults to New status but New is not an editable tag', () => {
  const app = forms();
  const html = app.window.renderAddLead();
  assert.match(fields(html, 'status')[0], /value="New" selected/);
  assert.equal(fields(html, 'tags').length, 1);
  assertNoNewOptions(html);
  assert.match(html, /New is managed automatically/);
});

test('lead and client forms and lead-to-client conversion cannot restore a stale New tag', () => {
  const app = forms();
  app.state.leadDetail = { data: app.lead({ status: 'Contacted', is_new: false, tags: ['New', 'Contacted', 'Active'] }) };
  app.state.leadModule.editing = true;
  const editLead = app.window.renderLeadDrawer();
  assertNoNewOptions(editLead);
  assert.ok(!choices(fields(editLead, 'status')[0]).includes('New'));
  app.state.leadModule.editing = false;
  const detailLead = app.window.renderLeadDrawer();
  assert.doesNotMatch(detailLead, /class="lead-tag">New<\/span>/);
  assert.ok(!choices(fields(detailLead, 'status')[0]).includes('New'));
  app.state.leadModule.creatingCustomer = { id: 'lead-1', schedule: true };
  const convert = app.window.renderLeadDrawer();
  assertNoNewOptions(convert);
  assert.ok(!choices(fields(convert, 'followup_tag')[0]).includes('New'));
  app.state.customerDetail = { data: app.customer({ customer_status: 'Contacted', is_new: false, tags: ['New', 'Contacted'] }) };
  const editClient = app.window.renderCustomerDrawer();
  assertNoNewOptions(editClient);
  app.state.customerModule.editing = false;
  const detailClient = app.window.renderCustomerDrawer();
  assert.doesNotMatch(detailClient, /class="customer-tag">New<\/span>/);
  assert.ok(!choices(fields(detailClient, 'status')[0]).includes('New'));
});

test('genuinely unworked leads retain New as a displayed status and counted filter, not an editable tag', () => {
  const app = forms('SALES_AGENT');
  const fresh = app.lead({ status: 'New', is_new: true, tags: [] });
  app.state.leadDetail = { data: fresh };
  const overview = app.window.renderLeadDrawer();
  assert.match(overview, /class="lead-tag">New<\/span>/);
  assert.match(fields(overview, 'status')[0], /value="New" selected/);
  app.state.leadModule.editing = true;
  assertNoNewOptions(app.window.renderLeadDrawer());
  app.state.leads.items = [fresh];
  app.state.leads.meta = { page: 1, pageSize: 25, total: 1, newCount: 1, assignedCount: 1, statusTagCounts: { New: 1 } };
  const registry = app.window.renderLeads(true);
  assert.match(registry, /data-leads-status-facet="New" aria-pressed="false">New <span>1<\/span>/);
  assert.match(registry, /New leads<\/div><div class="kpi-value">1<\/div>/);
});

test('browser submissions strip stale system tags without changing legitimate writable tags', () => {
  const app = forms();
  app.state.leadDetail = { data: app.lead({ status: 'Contacted', is_new: false }) };
  app.state.customerDetail = { data: app.customer({ status: 'Contacted', is_new: false }) };
  const entries = [['full_name', 'Fixture'], ['tags', 'New'], ['tags', 'new'], ['tags', 'Active'], ['tags', 'Contacted']];
  app.submit('#lead-create-form', entries);
  app.submit('#lead-module-edit-form', entries);
  app.submit('#customer-module-edit-form', entries);
  assert.equal(app.requests.length, 3);
  for (const result of app.requests) assert.deepEqual(result.payload.tags, ['Contacted']);
});

function dashboardDrilldown(overrides = {}, target = 'leads') {
  const state = { role: 'SUPER_ADMIN', dashboardDateRange: 'today', leadFilters: { status: 'Contacted', statusTag: ['Qualified'], q: 'old search', city: 'Lahore', agentId: 'old-owner', assignment: 'assigned', dateRange: 'last_month', origin: ['meta'] }, leadModule: { pagination: { page: 4, pageSize: 50 }, dateFilterDraft: { startDate: '2026-01-01' } }, leads: { items: [{ id: 'old-row' }], meta: { total: 99 } }, ...overrides };
  let screen, url;
  const context = { state, URLSearchParams, window: { AureumDateFilter: { today: () => '2026-12-30' }, history: { replaceState(_, __, value) { url = value; } } }, document: { addEventListener() {} }, navigate(value) { screen = value; }, routePaths: { leads: '/leads', 'my-leads': '/my-leads' } };
  vm.runInNewContext(read('features/dashboard/dashboard-module.js'), context);
  context.dashboardNavigateFromKpi({ dataset: { dashboardKpiScreen: target, dashboardKpiFilter: 'New' } });
  return { state, screen, url };
}

test('dashboard New drill down matches the card date and New tag, not saved registry filters or pagination', () => {
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER', 'SALES_AGENT']) {
    const target = role === 'SALES_AGENT' ? 'my-leads' : 'leads';
    const { state, screen, url } = dashboardDrilldown({ role }, target);
    assert.equal(screen, target);
    assert.equal(url, `/${target}?statusTag=New&dateRange=today`);
    assert.equal(state.leadFilters.status, '');
    assert.deepEqual(Array.from(state.leadFilters.statusTag), ['New']);
    assert.equal(state.leadFilters.dateRange, 'today');
    for (const key of ['q', 'city', 'origin', 'agentId', 'assignment']) assert.equal(state.leadFilters[key], '');
    assert.equal(state.leadModule.pagination.page, 1);
    assert.equal(state.leadModule.pagination.pageSize, 50);
    assert.equal(state.leadModule.dateFilterDraft, null);
    assert.equal(state.leads.loading, true);
    assert.equal(state.leads.items.length, 0);
    assert.equal(state.leads.meta, null);
  }
});

test('dashboard New uses the committed range rather than an unapplied custom editor, and retains valid custom bounds', () => {
  const prior = dashboardDrilldown({ dashboardDateRange: 'custom', dashboardCustomStart: '', dashboardCustomEnd: '', dashboard: { data: {}, cacheKey: JSON.stringify([[], 'super_admin', 'company', 'this_week', '', '', '']) } });
  assert.equal(prior.state.leadFilters.dateRange, 'this_week');
  const custom = dashboardDrilldown({ dashboardDateRange: 'custom', dashboardCustomStart: '2026-12-23', dashboardCustomEnd: '2026-12-01' });
  assert.equal(custom.url, '/leads?statusTag=New&dateRange=custom&startDate=2026-12-01&endDate=2026-12-23');
  const blank = dashboardDrilldown({ dashboardDateRange: 'custom', dashboardCustomStart: '', dashboardCustomEnd: '' });
  assert.equal(blank.state.leadFilters.startDate, '2026-12-30');
  assert.equal(blank.state.leadFilters.endDate, '2026-12-30');
  const server = dashboardDrilldown({ dashboardDateRange: 'custom', dashboardCustomStart: '2026-12-29', dashboardCustomEnd: '', dashboard: { data: { meta: { startDate: '2026-12-01', endDate: '2026-12-31' } }, cacheKey: JSON.stringify([[], 'super_admin', 'company', 'custom', '2026-12-01', '2026-12-31', '']) } });
  assert.equal(server.state.leadFilters.startDate, '2026-12-01');
  assert.equal(server.state.leadFilters.endDate, '2026-12-31');
});

test('sidebar new lead check prioritizes authoritative New state over lifecycle text', () => {
  const shell = read('app-shell.js');
  const fn = shell.slice(shell.indexOf('function isLeadCreatedToday('), shell.indexOf('function isOverdueSidebarItem('));
  const context = { sidebarCalendarDate: () => '2026-12-30' };
  vm.runInNewContext(fn, context);
  assert.equal(context.isLeadCreatedToday({ created_at: 'now', status: 'New', is_new: false }), false);
  assert.equal(context.isLeadCreatedToday({ created_at: 'now', status: 'Contacted', is_new: true }), true);
  assert.equal(context.isLeadCreatedToday({ created_at: 'now', status: 'New' }), true);
});
