const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const frontend = path.resolve(__dirname, '../../../../frontend');
const read = name => fs.readFileSync(path.join(frontend, name), 'utf8');
const shell = read('app-shell.js');
const loadSource = (name, next) => shell.slice(shell.indexOf(`async function ${name}(`), shell.indexOf(`\n${next}`, shell.indexOf(`async function ${name}(`)));
const flush = () => new Promise(resolve => setImmediate(resolve));

function storage() {
  const values = new Map();
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

function control(selector, value = '', dataset = {}, attributes = {}) {
  return {
    value, dataset, matches: query => query.split(',').some(part => part.trim() === selector),
    closest(query) { return this.matches(query) ? this : null; },
    getAttribute(name) { return attributes[name] ?? null; },
    setAttribute(name, value) { attributes[name] = value; }
  };
}

function app(kind, role = 'SALES_MANAGER') {
  const my = kind === 'leads' && role === 'SALES_AGENT';
  const scope = my ? 'my-leads' : kind;
  const fixture = { id: 'server-row', full_name: 'Server selected match', city: 'Lahore', status: 'New', customer_status: 'New', assigned_agent_id: 'agent-known', assigned_agent: 'Known agent', lead_temperature: 'moderate' };
  const page = { items: [fixture], meta: { page: 3, pageSize: 25, total: 75, filters: { cities: ['Lahore', 'Karachi'], societySources: [{ key: 'bahria_town_lahore', label: 'Bahria Town Lahore' }, { key: 'sui_gas_housing_society', label: 'Sui Gas Housing Society' }] } } };
  const state = {
    role, screen: scope, authUser: { id: 'person-1', full_name: 'Signed In Advisor', role, workspace_id: 'workspace-1' },
    leads: { ...page }, customers: { ...page }, leadFilters: { dateRange: 'all' },
    leadModule: { agentsLoaded: true, agents: [{ id: 'agent-known', full_name: 'Known agent' }], selectedLeadIds: ['server-row'], pagination: { page: 3, pageSize: 25 } },
    customerModule: { statusesLoaded: true, pagination: { page: 3, pageSize: 25 } }
  };
  const requests = [], toasts = [], handlers = new Map(), pagers = new Map();
  const panels = new Map();
  const document = {
    addEventListener(name, handler) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(handler); },
    querySelector: () => null, querySelectorAll: () => [], getElementById: id => panels.get(id) || null,
    createElement: () => ({ click() {} })
  };
  let renders = 0, timerId = 0;
  const timers = new Map();
  const window = {
    localStorage: storage(), sessionStorage: storage(), addEventListener() {},
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); },
    AureumFollowUpNoteUI: { activity: () => '', fields: () => '', closureReasonField: () => '', closureReasonHintField: () => '' },
    AureumPagination: { render: () => '', attach: (_, id, getter, callback) => pagers.set(id, callback) }
  };
  const context = vm.createContext({
    state, window, document, URLSearchParams, Blob,
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
    pageHeader: (_, title, copy, actions) => `<h1>${title}</h1>${copy}${actions || ''}`,
    person: name => name, render() { renders++; }, showToast: message => toasts.push(message),
    AureumSearch: { capture: () => null, restore() {} }, portalSessionKey: () => state.authUser.id, sidebarLeadSnapshots: {},
    apiFetch: async (endpoint, options) => {
      requests.push({ endpoint, options });
      return { data: [fixture], meta: { ...page.meta, page: Number(new URLSearchParams(endpoint.split('?')[1]).get('page') || 1) } };
    }
  });
  vm.runInContext(read('shared/crm-status-tags.js'), context);
  vm.runInContext(read('shared/date-filter.js'), context);
  vm.runInContext(read('features/follow-ups/utils/followup-note-ui.js'), context);
  vm.runInContext(kind === 'leads' ? loadSource('loadLeads', 'function liveLeadTable') : loadSource('loadCustomers', 'async function openCustomer'), context);
  vm.runInContext(kind === 'leads' ? read('features/leads/leads-module.js') : read('features/customers/customers-module.js'), context);

  function dispatch(type, target, extra = {}) {
    const event = { target, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {}, ...extra };
    for (const handler of handlers.get(type) || []) handler(event);
    return event;
  }
  function toggle() {
    const lead = kind === 'leads';
    const id = lead ? `${scope}-advanced-filters` : 'customer-advanced-filters';
    const panel = { hidden: true };
    panels.set(id, panel);
    const button = control(lead ? '[data-leads-advanced-toggle]' : '[data-customer-module-advanced-toggle]', '', { leadsAdvancedToggle: scope }, { 'aria-controls': id, 'aria-expanded': 'false' });
    dispatch('click', button);
    if (lead) return { button, panel };
    assert.equal(panel.hidden, false);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    return { button, panel };
  }
  return {
    state, window, requests, toasts, document, scope, pagers, dispatch, toggle,
    respondWith(handler) { context.apiFetch = (endpoint, options) => { requests.push({ endpoint, options }); return handler(endpoint, options); }; },
    get renders() { return renders; },
    render: () => kind === 'leads' ? window.renderLeads(state.screen === 'my-leads') : window.renderCustomers(),
    check: (key, value, checked = true) => dispatch('change', Object.assign(control('[data-leads-filter-check]', value, { filterKey: key }), { checked })),
    change: (selector, value) => dispatch('change', control(selector, value)),
    click: (selector, dataset) => dispatch('click', control(selector, '', dataset)),
    query: () => new URLSearchParams(requests.at(-1).endpoint.split('?')[1]),
    timers, runTimers() { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } }
  };
}

test('All Leads checkbox drawer is UI-only; group order is scoped and persists', () => {
  const a = app('leads');
  assert.match(a.render(), /data-leads-advanced-toggle="leads" aria-expanded="false"/);
  a.state.leadFilters.city = 'Lahore';
  const { button } = a.toggle();
  let html = a.render();
  assert.match(html, /aria-expanded="true" aria-controls="leads-advanced-filters"/);
  assert.match(html, /City: Lahore/);
  assert.equal(a.state.leadModule.pagination.page, 3);
  assert.equal(a.requests.length, 0);
  const groups = () => [...a.render().matchAll(/data-filter-group="([^"]+)"/g)].map(([,id]) => id);
  const original = groups();
  assert.equal(new Set(original).size, original.length);
  a.click('[data-leads-group-move]', { leadsGroupMove: 'up', groupId: 'city' });
  assert.equal(groups().indexOf('city'), original.indexOf('city') - 1);
  delete a.state.leadModule.checkboxOrder;
  assert.equal(groups().indexOf('city'), original.indexOf('city') - 1);
  a.state.screen = 'my-leads';
  assert.match(a.render(), /data-leads-advanced-toggle="my-leads" aria-expanded="false"/);
  assert.doesNotMatch(a.render(), /aria-controls="my-leads-advanced-filters"/);
  a.state.screen = 'leads';
  a.state.authUser.id = 'person-2';
  assert.match(a.render(), /data-leads-advanced-toggle="leads" aria-expanded="false"/);
  assert.doesNotMatch(a.render(), /aria-controls="leads-advanced-filters"/);
  a.state.authUser.id = 'person-1';
  assert.match(a.render(), /aria-expanded="true" aria-controls="leads-advanced-filters"/);
  a.dispatch('keydown', button, { key: 'Escape' });
  assert.match(a.render(), /data-leads-advanced-toggle="leads" aria-expanded="false"/);
  assert.doesNotMatch(a.render(), /aria-controls="leads-advanced-filters"/);
  assert.equal(a.requests.length, 0);
});

test('Lead Source starts collapsed, keeps selected count, expands and Clear advanced preserves search', async () => {
  const a = app('leads');
  a.toggle();
  a.state.leadFilters.q = 'Ahmed';
  a.state.leadFilters.origin = ['manual'];
  let html = a.render();
  assert.match(html, /Personalize your view/);
  assert.match(html, /<h2>Advanced filters<\/h2>/);
  assert.match(html, /data-leads-group-toggle="origin" aria-expanded="false">Lead Source <span class="lead-check-count">1<\/span>/);
  assert.match(html, /data-filter-group="origin"[\s\S]*?class="lead-check-group-body" hidden/);
  const body = { hidden: true };
  const toggle = control('[data-leads-group-toggle]', '', { leadsGroupToggle: 'origin' }, { 'aria-expanded': 'false' });
  const originalClosest = toggle.closest.bind(toggle);
  toggle.closest = selector => selector === '[data-filter-group]' ? { querySelector: () => body } : originalClosest(selector);
  a.dispatch('click', toggle);
  assert.equal(body.hidden, false);
  assert.match(a.render(), /data-leads-group-toggle="origin" aria-expanded="true"/);
  a.click('[data-leads-clear-advanced]');
  await flush();
  assert.equal(a.query().get('q'), 'Ahmed');
  assert.equal(a.query().has('origin'), false);
  assert.equal(a.query().has('societySource'), false);
  assert.equal(a.state.leadFilters.q, 'Ahmed');
  assert.match(a.render(), /data-leads-filter-close>View results/);
});

test('Leads drawer removes lifecycle status and status tag groups and combines sources; quick tags remain unchanged in both scopes', async () => {
  const expectedTags = ['', 'New', 'Contacted', 'Qualified', 'Cold', 'Follow-up', 'Visit Scheduled', 'Negotiation', 'Closed Won', 'No Response', 'Not Interested', 'Invalid'];
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    a.toggle();
    const html = a.render();
    const groups = [...html.matchAll(/data-filter-group="([^"]+)"/g)].map(([, id]) => id);
    assert.deepEqual(groups, ['temperature', 'tasks', 'assignment', 'agentId', 'origin', 'clientType', 'city', 'interest', 'dateRange']);
    assert.doesNotMatch(html, /data-filter-key="status(?:Tag)?"/);
    assert.deepEqual([...html.matchAll(/data-leads-status-facet="([^"]*)"/g)].map(([, tag]) => tag), expectedTags);
    const priorRequests = a.requests.length;
    a.check('status', 'New');
    a.check('statusTag', 'Qualified');
    a.change('[data-leads-status]', 'Hot');
    assert.equal(a.requests.length, priorRequests, 'removed advanced controls cannot silently filter leads');
    a.state.leadFilters.status = ['Closed Lost', 'Hot'];
    a.click('[data-leads-status-facet]', { leadsStatusFacet: 'Qualified' });
    await flush();
    assert.equal(a.query().has('status'), false);
    assert.equal(Boolean(a.state.leadFilters.status), false);
    assert.equal(a.query().get('statusTag'), 'Qualified');
    assert.match(a.render(), /data-leads-status-facet="Qualified" aria-pressed="true"/);
    assert.match(a.render(), /Status tag: Qualified/);
    a.click('[data-leads-clear-filter]', { leadsClearFilter: 'statusTag', filterValue: 'Qualified' });
    await flush();
    assert.equal(a.query().has('statusTag'), false);
    assert.match(a.render(), /data-leads-status-facet="" aria-pressed="true"/);
  }
});

test('Lead Source consolidates all origins, reveals scoped society options only for Lead Bank and preserves other selections', async () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    a.toggle();
    const values = key => [...a.render().matchAll(new RegExp('data-filter-key="' + key + '" value="([^"]+)"', 'g'))].map(match => match[1]);
    assert.deepEqual(values('origin'), ['meta', 'lead_bank', 'manual']);
    assert.deepEqual(values('source'), []);
    assert.deepEqual(values('societySource'), []);
    assert.doesNotMatch(a.render(), /data-filter-group="source"/);
    assert.match(a.render(), /data-leads-group-toggle="origin"[^>]*>Lead Source/);
    a.state.leads.meta.filters.sources = ['Website', 'Facebook', 'WhatsApp'];
    a.state.leadFilters.source = ['Website'];
    a.state.leadFilters.origin = ['other'];
    a.check('origin', 'other');
    a.check('source', 'Facebook');
    a.check('societySource', 'bahria_town_lahore');
    assert.equal(a.requests.length, 0, 'hidden filter choices cannot trigger requests');
    a.check('origin', 'meta');
    await flush();
    assert.deepEqual(a.query().getAll('origin'), ['meta']);
    assert.equal(a.query().has('source'), false);
    assert.deepEqual(values('societySource'), []);
    a.check('origin', 'lead_bank');
    await flush();
    assert.deepEqual(values('societySource'), ['bahria_town_lahore', 'sui_gas_housing_society']);
    assert.match(a.render(), /Bahria Town Lahore/);
    assert.match(a.render(), /Sui Gas Housing Society/);
    a.check('societySource', 'bahria_town_lahore');
    a.check('societySource', 'sui_gas_housing_society');
    await flush();
    assert.deepEqual(a.query().getAll('origin'), ['meta', 'lead_bank']);
    assert.deepEqual(a.query().getAll('societySource'), ['bahria_town_lahore', 'sui_gas_housing_society']);
    assert.match(a.render(), /data-leads-clear-filter="societySource" data-filter-value="bahria_town_lahore"/);
    const count = a.requests.length;
    a.check('societySource', 'not_a_scoped_society');
    assert.equal(a.requests.length, count);
    a.click('[data-leads-clear-filter]', { leadsClearFilter: 'societySource', filterValue: 'bahria_town_lahore' });
    await flush();
    assert.deepEqual(a.query().getAll('societySource'), ['sui_gas_housing_society']);
    a.click('[data-leads-clear-filter]', { leadsClearFilter: 'origin', filterValue: 'lead_bank' });
    await flush();
    assert.deepEqual(a.query().getAll('origin'), ['meta']);
    assert.equal(a.query().has('societySource'), false);
    assert.deepEqual(values('societySource'), []);
    a.check('origin', 'lead_bank');
    await flush();
    assert.equal(a.query().has('societySource'), false, 'old society selections do not reappear');
    a.check('societySource', 'bahria_town_lahore');
    a.check('origin', 'lead_bank', false);
    await flush();
    assert.equal(a.query().has('societySource'), false, 'unchecking Lead Bank clears society selections');
    a.state.leads.meta.filters.societySources = [];
    a.check('origin', 'lead_bank');
    await flush();
    assert.deepEqual(values('societySource'), []);
  }
});

test('both registered society choices stay selectable when the selected society has no CRM leads', async () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    const catalog = a.state.leads.meta.filters.societySources;
    a.respondWith(async endpoint => {
      const params = new URLSearchParams(endpoint.split('?')[1]);
      assert.ok(params.has('origin'));
      return { data: [], meta: { page: 1, pageSize: 25, total: 0, filters: { societySources: catalog } } };
    });
    a.toggle();
    a.check('origin', 'lead_bank');
    await flush();
    const societyChoices = () => [...a.render().matchAll(/data-filter-key="societySource" value="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(societyChoices(), ['bahria_town_lahore', 'sui_gas_housing_society']);
    a.check('societySource', 'bahria_town_lahore');
    await flush();
    assert.deepEqual(a.query().getAll('societySource'), ['bahria_town_lahore']);
    assert.deepEqual(societyChoices(), ['bahria_town_lahore', 'sui_gas_housing_society']);
    assert.match(a.render(), /0 matching leads/);
    assert.doesNotMatch(a.render(), /Server selected match/);
  }
});

test('Jaecoo remains a selectable Lead Bank source at zero matches without being presented as an acquisition origin', async () => {
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    const catalog = [...a.state.leads.meta.filters.societySources, { key: 'jaecoo', label: 'Jaecoo' }];
    a.respondWith(async endpoint => {
      const params = new URLSearchParams(endpoint.split('?')[1]);
      return { data: [], meta: { page: 1, pageSize: 25, total: 0, filters: { societySources: catalog } } };
    });
    a.toggle();
    assert.doesNotMatch(a.render(), /data-filter-key="origin" value="jaecoo"/);
    assert.doesNotMatch(a.render(), /data-filter-key="societySource" value="jaecoo"/);
    a.check('origin', 'lead_bank');
    await flush();
    assert.match(a.render(), /lead-check-heading">Lead Bank source</);
    assert.match(a.render(), /data-filter-key="societySource" value="jaecoo"/);
    a.check('societySource', 'jaecoo');
    await flush();
    assert.deepEqual(a.query().getAll('origin'), ['lead_bank']);
    assert.deepEqual(a.query().getAll('societySource'), ['jaecoo']);
    assert.match(a.render(), /data-filter-key="societySource" value="jaecoo" checked/);
    assert.match(a.render(), /0 matching leads/);
    a.check('origin', 'lead_bank', false);
    await flush();
    assert.equal(a.query().has('societySource'), false);
    assert.doesNotMatch(a.render(), /data-filter-key="societySource" value="jaecoo"/);
  }
});

test('Leads summary, quick controls and tag strip share server-backed filter state', async () => {
  const a = app('leads');
  Object.assign(a.state.leads.meta, { total: 75, newCount: 12, assignedCount: 41, statusTagCounts: { New: 8, Contacted: 4 } });
  let html = a.render();
  assert.equal((html.match(/class="kpi-label"/g) || []).length, 3);
  assert.match(html, /Total Leads[\s\S]*?75/);
  assert.match(html, /New leads[\s\S]*?12/);
  assert.match(html, /Assigned leads[\s\S]*?41/);
  assert.match(html, /data-leads-status-facet="New" aria-pressed="false">New <span>8<\/span>/);
  for (const heading of ['Lead', 'Phone', 'Interested in', 'City', 'Source / origin', 'Owner', 'Status / tags', 'Temperature', 'Actions']) assert.ok(html.includes(`<th>${heading}</th>`), heading);
  a.click('[data-leads-status-facet]', { leadsStatusFacet: 'New' });
  await flush();
  assert.deepEqual(a.query().getAll('statusTag'), ['New']);
  assert.match(a.render(), /data-leads-status-facet="New" aria-pressed="true"/);
  a.toggle();
  assert.doesNotMatch(a.render(), /data-filter-key="statusTag"/);
  assert.match(a.render(), /Status tag: New/);
  a.change('[data-leads-quick-assignment]', 'unassigned');
  a.change('[data-leads-quick-temperature]', 'hot');
  await flush();
  assert.equal(a.query().get('assignment'), 'unassigned');
  assert.equal(a.query().get('temperature'), 'hot');
  assert.equal(a.query().get('statusTag'), 'New');
  assert.match(a.render(), /data-filter-key="temperature" value="hot" checked/);
  a.check('temperature', 'cold');
  await flush();
  assert.deepEqual(a.query().getAll('temperature'), ['hot', 'cold']);
  assert.match(a.render(), /<option value="__multiple__" selected disabled>Multiple selected<\/option>/);
  a.click('[data-leads-status-facet]', { leadsStatusFacet: '' });
  await flush();
  assert.equal(a.query().has('statusTag'), false);
  delete a.state.leads.meta.newCount;
  delete a.state.leads.meta.assignedCount;
  delete a.state.leads.meta.statusTagCounts;
  html = a.render();
  assert.match(html, /New leads<\/div><div class="kpi-value">—<\/div>/);
  assert.match(html, /Assigned leads<\/div><div class="kpi-value">—<\/div>/);
  assert.match(html, /data-leads-status-facet="New" aria-pressed="false">New <span>—<\/span>/);
  const agent = app('leads', 'SALES_AGENT');
  assert.match(agent.render(), /data-leads-quick-assignment/);
  assert.match(agent.render(), /data-leads-quick-temperature/);
});

test('Lead checkbox selections repeat query keys, preserve chips, reset page and use committed dates', async () => {
  const a = app('leads');
  a.toggle();
  a.state.leadFilters.priority = 'High';
  const choices = [['origin','meta'],['origin','lead_bank'],['societySource','bahria_town_lahore'],['clientType','international'],['city','Karachi'],['city','Lahore'],['interest','Office'],['assignment','assigned'],['agentId','agent-known'],['temperature','very_hot']];
  for (const [key,value] of choices) a.check(key,value);
  await flush();
  assert.equal(a.requests.length, choices.length);
  assert.deepEqual(a.query().getAll('origin'), ['meta','lead_bank']);
  assert.deepEqual(a.query().getAll('societySource'), ['bahria_town_lahore']);
  assert.deepEqual(a.query().getAll('city'), ['Karachi','Lahore']);
  assert.equal(a.query().get('temperature'), 'very_hot');
  assert.equal(a.query().get('agentId'), 'agent-known');
  assert.equal(a.query().get('interest'), 'Office');
  assert.equal(a.query().get('clientType'), 'international');
  assert.equal(a.query().get('origin'), 'meta');
  assert.equal(a.state.leadModule.pagination.page, 1);
  assert.equal(a.state.leadModule.selectedLeadIds.length, 0);
  assert.match(a.render(), /data-lead-module-row="server-row"/);
  assert.match(a.render(), /data-leads-clear-filter="city" data-filter-value="Karachi"/);
  a.check('temperature','Warm');
  assert.equal(a.requests.length, choices.length);
  a.change('[data-date-filter="leads"]', 'custom');
  a.change('[data-date-start="leads"]', '2026-12-21');
  a.click('[data-date-apply="leads"]');
  assert.equal(a.toasts.length, 1);
  assert.equal(a.requests.length, choices.length);
  a.change('[data-date-end="leads"]', '2026-12-01');
  a.click('[data-date-apply="leads"]');
  await flush();
  assert.equal(a.query().get('dateFrom'), '2026-12-01');
  assert.equal(a.query().get('dateTo'), '2026-12-21');
  a.pagers.get('leads')({ page: 2, pageSize: 50 });
  await flush();
  assert.deepEqual([a.query().get('page'), a.query().get('pageSize'), a.query().get('temperature')], ['2','50','very_hot']);
  a.click('[data-leads-clear-filter]', { leadsClearFilter: 'city', filterValue: 'Karachi' });
  await flush();
  assert.deepEqual(a.query().getAll('city'), ['Lahore']);
  assert.equal(a.query().has('priority'), false);
  a.check('origin','lead_bank',false);
  await flush();
  assert.deepEqual(a.query().getAll('origin'), ['meta']);
  assert.equal(a.query().has('societySource'), false);
  a.state.leadFilters.q = 'old search';
  a.click('[data-leads-reset]');
  await flush();
  assert.deepEqual(Object.fromEntries(a.query()), { page: '1', pageSize: '50' });
});

test('Lead recent task checkboxes preserve only subtypes valid for selected main tasks in both scopes', async () => {
  for (const role of ['SALES_MANAGER','SALES_AGENT']) {
    const a = app('leads',role);
    a.toggle();
    assert.match(a.render(), /data-filter-key="temperature" value="very_cold"/);
    assert.doesNotMatch(a.render(), /data-filter-key="status(?:Tag)?"/);
    assert.doesNotMatch(a.render(), /data-filter-key="recentTaskSubtype"/);
    a.click('[data-leads-status-facet]', { leadsStatusFacet: 'New' });
    a.check('temperature','very_cold');
    a.check('recentTaskType','Call');
    a.check('recentTaskType','Meeting');
    a.check('recentTaskSubtype','Answered');
    a.check('recentTaskSubtype','Outside');
    await flush();
    assert.deepEqual(a.query().getAll('recentTaskType'), ['Call','Meeting']);
    assert.deepEqual(a.query().getAll('recentTaskSubtype'), ['Answered','Outside']);
    assert.equal(a.query().get('temperature'), 'very_cold');
    assert.equal(a.query().get('statusTag'), 'New');
    assert.match(a.render(), /data-filter-key="recentTaskSubtype" value="Answered" checked/);
    assert.match(a.requests.at(-1).endpoint, role === 'SALES_AGENT' ? /^\/api\/leads\/my\?/ : /^\/api\/leads\?/);
    a.check('recentTaskType','Call',false);
    await flush();
    assert.deepEqual(a.query().getAll('recentTaskType'), ['Meeting']);
    assert.deepEqual(a.query().getAll('recentTaskSubtype'), ['Outside']);
    a.check('recentTaskType','Closed Won');
    a.check('recentTaskType','Meeting',false);
    await flush();
    assert.deepEqual(a.query().getAll('recentTaskType'), ['Closed Won']);
    assert.equal(a.query().has('recentTaskSubtype'),false);
    assert.doesNotMatch(a.render(), /data-filter-key="recentTaskSubtype"/);
    const count=a.requests.length;
    a.check('recentTaskSubtype','Wrong subtype');
    a.check('recentTaskType','Unknown');
    assert.equal(a.requests.length,count);
    a.state.leadFilters = { recentTaskType:'Call', recentTaskSubtype:'WhatsApp', priority:'VIP' };
    a.pagers.get('leads')({ page: 2, pageSize: 50 });
    await flush();
    assert.equal(a.query().get('recentTaskType'),'Call');
    assert.equal(a.query().has('recentTaskSubtype'),false);
    assert.equal(a.query().has('priority'),false);
  }
});

test('All Leads and My Leads have the same filter order with personal ownership locked and meaningful assignments', async () => {
  const groupIds = ['temperature', 'tasks', 'assignment', 'agentId', 'origin', 'clientType', 'city', 'interest', 'dateRange'];
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    a.toggle();
    const personal = role === 'SALES_AGENT';
    const html = a.render();
    assert.deepEqual([...html.matchAll(/data-filter-group="([^"]+)"/g)].map(([, id]) => id), groupIds);
    assert.deepEqual([...html.matchAll(/data-leads-quick-(assignment|temperature)/g)].map(([, id]) => id), ['assignment', 'temperature']);
    const ownerGroup = html.match(/data-filter-group="agentId"[\s\S]*?<\/section>/)[0];
    if (personal) {
      assert.match(ownerGroup, /checked disabled aria-label="Assigned to your account"/);
      assert.match(ownerGroup, /Signed In Advisor \(you\)/);
      assert.doesNotMatch(ownerGroup, /agent-known|Known agent|person-1|data-filter-key="agentId"/);
    } else {
      assert.match(ownerGroup, /data-filter-key="agentId" value="agent-known"/);
    }
    for (const value of ['assigned', 'unassigned']) {
      assert.match(html, new RegExp('data-filter-key="assignment" value="' + value + '" ' + (personal ? 'disabled' : '>')));
      const quickAssignment = html.match(/data-leads-quick-assignment[\s\S]*?<\/select>/)[0];
      assert.match(quickAssignment, new RegExp('value="' + value + '" ' + (personal ? ' disabled' : '>')));
    }
    a.change('[data-leads-quick-assignment]', 'needs-action');
    await flush();
    assert.equal(a.query().get('assignment'), 'needs-action');
    assert.match(a.render(), /<option value="needs-action" selected>Needs action<\/option>/);
    assert.match(a.render(), /data-filter-key="assignment" value="needs-action" checked/);
    a.check('assignment', 'reassigned');
    await flush();
    assert.deepEqual(a.query().getAll('assignment'), ['needs-action', 'reassigned']);
    assert.match(a.render(), /Multiple selected/);
    assert.match(a.requests.at(-1).endpoint, personal ? /^\/api\/leads\/my\?/ : /^\/api\/leads\?/);
    a.change('[data-leads-quick-assignment]', 'reassigned');
    await flush();
    assert.equal(a.query().get('assignment'), 'reassigned');
    assert.match(a.render(), /<option value="reassigned" selected>Reassigned<\/option>/);
    a.change('[data-leads-quick-assignment]', '');
    await flush();
    assert.equal(a.query().has('assignment'), false);
  }
});

test('Personal Leads never applies a stale or tampered agent/assignment predicate, including after a role switch', async () => {
  const a = app('leads', 'SALES_MANAGER');
  a.toggle();
  a.check('agentId', 'agent-known');
  a.check('assignment', 'assigned');
  a.check('assignment', 'reassigned');
  await flush();
  assert.equal(a.query().get('agentId'), 'agent-known');
  assert.deepEqual(a.query().getAll('assignment'), ['assigned', 'reassigned']);
  a.state.role = 'SALES_AGENT';
  a.state.authUser = { id: 'person-2', full_name: 'New Personal Advisor', role: 'SALES_AGENT', workspace_id: 'workspace-1' };
  a.state.screen = 'my-leads';
  assert.match(a.render(), /data-leads-advanced-toggle="my-leads" aria-expanded="false"/);
  a.click('[data-leads-advanced-toggle]', { leadsAdvancedToggle: 'my-leads' });
  const html = a.render();
  const ownerGroup = html.match(/data-filter-group="agentId"[\s\S]*?<\/section>/)[0];
  assert.match(ownerGroup, /New Personal Advisor \(you\)/);
  assert.doesNotMatch(ownerGroup, /agent-known|Known agent|person-1|person-2|Signed In Advisor/);
  assert.doesNotMatch(html, /Assigned agent:|Assignment: Assigned|data-filter-value="agent-known"/);
  assert.equal(a.state.leadFilters.agentId, undefined);
  assert.deepEqual(Array.from(a.state.leadFilters.assignment), ['reassigned']);

  const before = a.requests.length;
  a.check('agentId', 'someone-else');
  a.change('[data-leads-agent]', 'someone-else');
  a.check('assignment', 'assigned');
  a.check('assignment', 'unassigned');
  a.change('[data-leads-quick-assignment]', 'assigned');
  a.change('[data-leads-quick-assignment]', 'unassigned');
  assert.equal(a.requests.length, before);
  a.state.leadFilters.agentId = ['tampered-agent'];
  a.state.leadFilters.assignment = ['unassigned', 'needs-action', 'invalid'];
  a.change('[data-leads-quick-temperature]', 'hot');
  await flush();
  assert.match(a.requests.at(-1).endpoint, /^\/api\/leads\/my\?/);
  assert.equal(a.query().has('agentId'), false);
  assert.deepEqual(a.query().getAll('assignment'), ['needs-action']);
  assert.equal(a.state.leadFilters.agentId, undefined);
  assert.doesNotMatch(a.render(), /tampered-agent|Assignment: Unassigned|Assignment: invalid/);
});

test('Dormant unassigned bulk deletion is guarded and reports protected API failures', async () => {
  const blocked = [
    a => { a.state.role = 'SALES_MANAGER'; },
    a => { a.state.screen = 'my-leads'; },
    a => { a.state.leads.loading = true; },
    a => { a.state.leads.error = 'Load failed'; },
    a => { a.state.leads.meta = null; },
    a => { a.state.leadFilters.assignment = ['unassigned', 'assigned']; },
    a => { a.state.leadFilters.assignment = []; },
    a => { a.state.leadFilters.city = ['Lahore']; },
    a => { a.state.leadFilters.q = 'search'; },
    a => { a.state.leadFilters.dateRange = 'today'; },
    a => { a.state.leadModule.deletingUnassigned = true; }
  ];
  for (const setup of blocked) {
    const a = app('leads', 'SUPER_ADMIN');
    a.state.leadFilters.assignment = ['unassigned'];
    let confirmations = 0;
    a.window.confirm = () => { confirmations++; return true; };
    setup(a);
    a.click('[data-delete-unassigned]');
    await flush();
    assert.equal(confirmations, 0);
    assert.equal(a.requests.length, 0);
  }
  for (const assignment of ['unassigned', ['unassigned']]) {
    const a = app('leads', 'SUPER_ADMIN');
    a.state.leadFilters.assignment = assignment;
    assert.doesNotMatch(a.render(), /data-delete-unassigned/);
    let prompt = '';
    a.window.confirm = message => { prompt = message; return false; };
    a.click('[data-delete-unassigned]');
    await flush();
    assert.match(prompt, /all unassigned leads in this workspace/i);
    assert.match(prompt, /entire unassigned collection/i);
    assert.match(prompt, /may reject/i);
    assert.equal(a.requests.length, 0);
    a.window.confirm = () => true;
    a.respondWith(() => Promise.reject(new Error('Protected: request rejected')));
    a.click('[data-delete-unassigned]');
    await flush();
    assert.equal(a.requests.length, 1);
    assert.equal(a.requests[0].endpoint, '/api/leads/bulk-delete-unassigned');
    assert.equal(a.requests[0].options.method, 'DELETE');
    assert.deepEqual(a.toasts, ['Protected: request rejected']);
    assert.equal(a.state.leadModule.deletingUnassigned, false);
  }
});

test('Filtered lead refresh ignores stale responses, retains selections and shows retry on failure', async () => {
  for (const role of ['SALES_MANAGER','SALES_AGENT']) {
    const a=app('leads',role);
    a.toggle();
    a.state.leads.items=[];
    a.state.leads.meta.total=0;
    assert.match(a.render(),/No leads match these filters/);
    const pending=[];
    a.respondWith(() => new Promise((resolve,reject) => pending.push({resolve,reject})));
    a.check('temperature','hot');
    assert.equal(a.query().get('temperature'),'hot');
    let html=a.render();
    assert.match(html,/data-filter-key="temperature" value="hot" checked/);
    assert.match(html,/data-leads-results-status>Updating results/);
    assert.doesNotMatch(html,/lead-summary-grid|No leads match these filters|0 matching leads/);
    a.check('recentTaskType','Call');
    pending[0].resolve({data:[],meta:{total:0}});
    pending[1].reject(new Error('Temporary error'));
    await flush();
    html=a.render();
    assert.match(html,/Could not update results/);
    assert.match(html,/Temporary error/);
    assert.match(html,/data-leads-reload>Retry/);
    assert.doesNotMatch(html,/lead-summary-grid|No leads match these filters|0 matching leads/);
    a.click('[data-leads-reset]');
    pending[2].resolve({data:[],meta:{total:0}});
    await flush();
    assert.match(a.render(),/No leads match these filters/);
    assert.match(a.render(),/lead-summary-grid/);
    assert.deepEqual(Object.fromEntries(a.query()),{page:'1',pageSize:'25'});
    a.state.leads={items:[],loading:true};
    assert.match(a.render(),/lead-loading-grid/);
    a.state.leads={items:[],loading:false,error:'Initial error'};
    assert.match(a.render(),/Leads unavailable/);
  }
});
test('Clients disclosure is UI-only; selected values persist with server pages and full export shares filters', async () => {
  const a = app('customers');
  assert.match(a.render(), /data-customer-module-advanced-toggle aria-expanded="false"/);
  const { button, panel } = a.toggle();
  assert.equal(a.state.customerModule.pagination.page, 3);
  assert.equal(a.requests.length, 0);
  assert.equal(a.renders, 0);
  // A stale priority filter must not silently narrow Clients or its CSV export.
  a.state.customerModule.filters.priority = 'High';
  const changes = { source: 'Website', city: 'Karachi', 'client-type': 'international', interest: 'Office', agent: 'agent-known' };
  for (const [key, value] of Object.entries(changes)) a.change(`[data-customer-module-${key}]`, value);
  a.click('[data-customer-module-temperature-chip]', { customerModuleTemperatureChip: 'very_cold' });
  await flush();
  assert.equal(a.requests.length, Object.keys(changes).length + 1);
  assert.equal(a.query().get('temperature'), 'very_cold');
  assert.match(a.render(), /data-customer-module-row="server-row"/);
  assert.match(a.render(), /data-customer-module-remove-filter="temperature"/);
  assert.match(a.render(), /data-customer-module-advanced-toggle aria-expanded="true"/);
  a.click('[data-customer-module-temperature-chip]', { customerModuleTemperatureChip: 'Warm' });
  assert.equal(a.requests.length, Object.keys(changes).length + 1);
  a.state.customers.items = [];
  a.state.customers.meta.filters.cities = [];
  assert.match(a.render(), /value="Karachi" selected/);
  assert.match(a.render(), /value="agent-known" selected/);
  a.change('[data-date-filter="customers"]', 'custom');
  a.change('[data-date-start="customers"]', '2026-12-22');
  a.click('[data-date-apply="customers"]');
  assert.equal(a.toasts.length, 1);
  assert.equal(a.requests.length, Object.keys(changes).length + 1);
  a.change('[data-date-end="customers"]', '2026-12-01');
  assert.equal(a.query().has('dateFrom'), false);
  assert.match(a.render(), /Apply the custom dates to update results/);
  a.click('[data-date-apply="customers"]');
  await flush();
  assert.equal(a.query().get('dateFrom'), '2026-12-01');
  assert.equal(a.query().get('dateTo'), '2026-12-22');
  a.pagers.get('customers')({ page: 2, pageSize: 50 });
  await flush();
  const listQuery = a.query();
  assert.deepEqual([listQuery.get('page'), listQuery.get('pageSize')], ['2', '50']);
  listQuery.delete('page'); listQuery.delete('pageSize');
  a.click('[data-customer-module-export]');
  await flush();
  assert.deepEqual(Object.fromEntries(a.query()), Object.fromEntries(listQuery));
  a.dispatch('click', button);
  assert.equal(panel.hidden, true);
  assert.match(a.render(), /data-customer-module-remove-filter="city"/);
  a.click('[data-customer-module-remove-filter]', { customerModuleRemoveFilter: 'city' });
  await flush();
  assert.equal(a.query().has('city'), false);
  assert.equal(a.query().has('priority'), false);
  assert.doesNotMatch(a.render(), /data-customer-module-priority|Priority: High/);
  a.click('[data-customer-module-reset]');
  await flush();
  assert.deepEqual(Object.fromEntries(a.query()), { page: '1', pageSize: '50' });
});

test('Client lifecycle tab keyboard navigation keeps full labels and activates once; personal agent filter is locked', async () => {
  const a = app('customers', 'SALES_AGENT');
  const agent = a.render().match(/<select[^>]*data-customer-module-agent[^>]*>[\s\S]*?<\/select>/)?.[0];
  assert.ok(agent);
  assert.match(agent, /\bdisabled\b/);
  assert.match(agent, /<option value="">My assigned records<\/option>/);
  assert.doesNotMatch(agent, /agent-known|Known agent|All agents/);
  assert.match(a.render(), /role="tablist"/);
  assert.match(a.render(), /data-customer-module-tab="Meeting Scheduled"[^>]*>Meeting Scheduled/);
  assert.match(a.render(), /data-customer-module-tab=""[^>]*aria-selected="true"/);
  a.change('[data-customer-module-agent]', 'someone-else');
  assert.equal(a.requests.length, 0);
  const all = control('[data-customer-module-tab]', '', { customerModuleTab: '' });
  const hot = control('[data-customer-module-tab]', '', { customerModuleTab: 'Hot' });
  const buttons = [all, hot];
  const tabStrip = { scrollLeft: 0, scrollWidth: 200, clientWidth: 100, querySelectorAll: () => buttons, closest: () => null, getBoundingClientRect: () => ({ left: 0, right: 100 }) };
  let focused;
  for (const button of buttons) {
    const closest = button.closest.bind(button);
    button.closest = query => query === '.customer-status-tabs' ? tabStrip : closest(query);
    button.focus = () => { focused = button; };
    button.getBoundingClientRect = () => ({ left: button === all ? 0 : 100, right: button === all ? 100 : 200 });
  }
  assert.equal(a.dispatch('keydown', all, { key: 'ArrowRight' }).prevented, true);
  assert.equal(focused, hot);
  assert.equal(hot.tabIndex, 0);
  assert.equal(tabStrip.scrollLeft, 100);
  assert.equal(a.requests.length, 0);
  a.state.customerModule.filters.agentId = 'stale-team-agent';
  assert.equal(a.dispatch('keydown', hot, { key: ' ' }).prevented, true);
  assert.equal(a.dispatch('keydown', hot, { key: ' ', repeat: true }).prevented, true);
  assert.equal(a.dispatch('keyup', hot, { key: ' ' }).prevented, true);
  await flush();
  assert.equal(a.requests.length, 1);
  assert.equal(a.query().get('status'), 'Hot');
  assert.equal(a.query().has('agentId'), false);
  assert.match(a.requests[0].endpoint, /^\/api\/customers\/my\?/);
  assert.match(a.render(), /data-customer-module-tab="Hot"[^>]*aria-selected="true"/);
  assert.equal(a.state.customerModule.filters.agentId, '');
});

test('Client ownership filter occupies the same position in all sales portals and drops stale account selections', async () => {
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('customers', role);
    a.state.customers.meta.facets = { agents: [{ id: 'peer-id', name: 'Peer agent' }] };
    const html = a.render();
    const owner = html.match(/<select[^>]*data-customer-module-agent[^>]*>[\s\S]*?<\/select>/)?.[0];
    assert.ok(owner, role);
    assert.ok(html.indexOf('data-customer-module-search') < html.indexOf('data-customer-module-agent'));
    assert.ok(html.indexOf('data-customer-module-agent') < html.indexOf('data-customer-module-advanced-toggle'));
    if (role === 'SALES_AGENT') {
      assert.match(owner, /\bdisabled\b[^>]*><option value="">My assigned records<\/option>/);
      assert.doesNotMatch(owner, /peer-id|Peer agent/);
      a.change('[data-customer-module-agent]', 'peer-id');
      assert.equal(a.requests.length, 0);
      continue;
    }
    assert.doesNotMatch(owner, /\bdisabled\b/);
    assert.match(owner, /value="peer-id"[^>]*>Peer agent<\/option>/);
    a.change('[data-customer-module-agent]', 'peer-id');
    await flush();
    assert.equal(a.query().get('agentId'), 'peer-id');
    // Simulate switching to a personal session before a fresh owner facet arrives.
    a.state.role = 'SALES_AGENT';
    a.state.authUser = { id: 'self', role: 'SALES_AGENT', workspace_id: 'workspace-1' };
    const personal = a.render().match(/<select[^>]*data-customer-module-agent[^>]*>[\s\S]*?<\/select>/)?.[0];
    assert.match(personal, /My assigned records/);
    assert.doesNotMatch(personal, /peer-id|Peer agent/);
    assert.equal(a.state.customerModule.filters.agentId, '');
    a.state.customerModule.filters.agentId = 'peer-id';
    a.change('[data-customer-module-city]', 'Karachi');
    await flush();
    assert.match(a.requests.at(-1).endpoint, /^\/api\/customers\/my\?/);
    assert.equal(a.query().has('agentId'), false);
    assert.equal(a.query().get('city'), 'Karachi');
  }
});

test('Clients share lead temperature and recent Task Centre main/sub-task filters across manager and personal scopes', async () => {
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('customers', role);
    const html = a.render();
    const chipValues = [...html.matchAll(/data-customer-module-temperature-chip="([^"]*)" aria-pressed="([^"]*)"/g)].map(([, value, pressed]) => [value, pressed]);
    assert.deepEqual(chipValues, [['', 'true'], ['very_hot', 'false'], ['hot', 'false'], ['moderate', 'false'], ['cold', 'false'], ['very_cold', 'false']]);
    assert.match(html, /data-customer-module-recent-task-subtype[^>]*disabled/);
    assert.doesNotMatch(html, /data-customer-module-priority/);
    a.change('[data-customer-module-recent-task-subtype]', 'Answered');
    assert.equal(a.requests.length, 0);
    a.click('[data-customer-module-tab]', { customerModuleTab: 'Hot' });
    a.click('[data-customer-module-temperature-chip]', { customerModuleTemperatureChip: 'very_cold' });
    await flush();
    assert.equal(a.query().get('status'), 'Hot');
    assert.equal(a.query().get('temperature'), 'very_cold');
    assert.match(a.render(), /data-customer-module-temperature-chip="very_cold" aria-pressed="true"/);
    assert.equal(a.state.customerModule.pagination.page, 1);
    assert.match(a.requests.at(-1).endpoint, role === 'SALES_AGENT' ? /^\/api\/customers\/my\?/ : /^\/api\/customers\?/);
    const tasks = [
      ['Call', ['Answered', 'Not answered']],
      ['Meeting', ['Company', 'Outside', 'Video Meeting']],
      ['Message', ['WhatsApp', 'SMS', 'Email', 'Catalogue']],
      ['Closed Won', []]
    ];
    for (const [type, subtypes] of tasks) {
      a.change('[data-customer-module-recent-task-type]', type);
      await flush();
      assert.equal(a.query().get('recentTaskType'), type);
      assert.equal(a.query().has('recentTaskSubtype'), false);
      assert.equal(a.state.customerModule.filters.recentTaskSubtype, '');
      const select = a.render().match(/<select[^>]*data-customer-module-recent-task-subtype[^>]*>(.*?)<\/select>/s)?.[0];
      assert.ok(select);
      assert.deepEqual([...select.matchAll(/<option value="([^"]+)"/g)].map(([, subtype]) => subtype), subtypes);
      assert.equal(/\bdisabled\b/.test(select), subtypes.length === 0);
      for (const subtype of subtypes) {
        a.change('[data-customer-module-recent-task-subtype]', subtype);
        await flush();
        assert.equal(a.query().get('recentTaskSubtype'), subtype);
        assert.equal(a.query().get('temperature'), 'very_cold');
        assert.equal(a.query().get('status'), 'Hot');
      }
      const requests = a.requests.length;
      a.change('[data-customer-module-recent-task-subtype]', 'Wrong subtype');
      assert.equal(a.requests.length, requests);
    }
    assert.match(a.render(), /data-customer-module-row="server-row"/);
    a.change('[data-customer-module-recent-task-type]', '');
    await flush();
    assert.equal(a.query().has('recentTaskType'), false);
    assert.equal(a.query().has('recentTaskSubtype'), false);
    const requestCount = a.requests.length;
    a.click('[data-customer-module-temperature-chip]', { customerModuleTemperatureChip: 'Warm' });
    a.change('[data-customer-module-recent-task-type]', 'Unknown');
    assert.equal(a.requests.length, requestCount);
    a.click('[data-customer-module-temperature-chip]', { customerModuleTemperatureChip: '' });
    await flush();
    assert.equal(a.query().has('temperature'), false);
    assert.equal(a.query().get('status'), 'Hot');
    Object.assign(a.state.customerModule.filters, { recentTaskType: 'Call', recentTaskSubtype: 'WhatsApp', priority: 'VIP' });
    a.pagers.get('customers')({ page: 2, pageSize: 50 });
    await flush();
    assert.equal(a.query().get('recentTaskType'), 'Call');
    assert.equal(a.query().has('recentTaskSubtype'), false);
    assert.equal(a.query().has('priority'), false);
    a.change('[data-customer-module-recent-task-subtype]', 'Answered');
    await flush();
    assert.equal(a.query().get('recentTaskSubtype'), 'Answered');
    assert.match(a.render(), /data-customer-module-remove-filter="recentTaskType"/);
    assert.match(a.render(), /data-customer-module-remove-filter="recentTaskSubtype"/);
    const listQuery = a.query();
    listQuery.delete('page'); listQuery.delete('pageSize');
    a.click('[data-customer-module-export]');
    await flush();
    assert.deepEqual(Object.fromEntries(a.query()), Object.fromEntries(listQuery));
    a.click('[data-customer-module-remove-filter]', { customerModuleRemoveFilter: 'recentTaskType' });
    await flush();
    assert.equal(a.query().has('recentTaskType'), false);
    assert.equal(a.query().has('recentTaskSubtype'), false);
    assert.equal(a.state.customerModule.filters.recentTaskSubtype, '');
    a.click('[data-customer-module-reset]');
    await flush();
    assert.deepEqual(Object.fromEntries(a.query()), { page: '1', pageSize: '50' });
  }
});

test('Clients preserve task and temperature controls on empty refresh and failure without announcing zero results', async () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('customers', role);
    a.state.customers.items = [];
    a.state.customers.meta.total = 0;
    assert.match(a.render(), /No clients found/);
    assert.match(a.render(), /customer-summary-grid/);
    const pending = [];
    a.respondWith(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
    a.click('[data-customer-module-temperature-chip]', { customerModuleTemperatureChip: 'hot' });
    assert.equal(a.query().get('temperature'), 'hot');
    let html = a.render();
    assert.match(html, /data-customer-module-temperature-chip="hot" aria-pressed="true"/);
    assert.match(html, /data-customer-module-recent-task-type/);
    assert.match(html, /data-customer-filter-loading role="status"/);
    assert.doesNotMatch(html, /customer-summary-grid|No clients found|0 matching records/);
    a.change('[data-customer-module-recent-task-type]', 'Call');
    pending[0].resolve({ data: [], meta: { total: 0 } });
    pending[1].reject(new Error('Temporary error'));
    await flush();
    html = a.render();
    assert.match(html, /Could not update results/);
    assert.match(html, /Temporary error/);
    assert.match(html, /data-customer-module-reset/);
    assert.match(html, /data-customer-module-reload>Retry/);
    assert.match(html, /role="tablist"/);
    assert.doesNotMatch(html, /customer-summary-grid|No clients found|0 matching records/);
    a.click('[data-customer-module-reset]');
    pending[2].resolve({ data: [], meta: { total: 0 } });
    await flush();
    assert.match(a.render(), /No clients found/);
    assert.match(a.render(), /customer-summary-grid/);
    assert.match(a.render(), /data-customer-module-temperature-chip="" aria-pressed="true"/);
    assert.deepEqual(Object.fromEntries(a.query()), { page: '1', pageSize: '25' });
    a.state.customers = { items: [], loading: true };
    assert.match(a.render(), /customer-loading-grid/);
    assert.doesNotMatch(a.render(), /data-customer-module-temperature-chip|customer-summary-grid/);
    a.state.customers = { items: [], loading: false, error: 'Initial error' };
    assert.match(a.render(), /Unable to load clients/);
    assert.doesNotMatch(a.render(), /data-customer-module-temperature-chip|customer-summary-grid/);
  }
});

test('Clients use the complete scoped owner facet, including owners absent from the page, and retain selection', async () => {
  const a = app('customers');
  assert.match(a.render(), /value="agent-known"[^>]*>Known agent/); // Older API fallback.
  a.state.customers.meta.facets = { agents: [{ id: 'agent-other-page', name: 'Other page advisor' }, { id: '__unassigned__', name: 'Unassigned' }] };
  let html = a.render();
  assert.match(html, /value="agent-other-page"[^>]*>Other page advisor/);
  assert.match(html, /value="__unassigned__"[^>]*>Unassigned/);
  assert.doesNotMatch(html, /<option value="agent-known"/); // Facet, not stale cached pages, is authoritative.
  a.change('[data-customer-module-agent]', 'agent-other-page');
  await flush();
  assert.equal(a.query().get('agentId'), 'agent-other-page');
  a.state.customers.items = [];
  a.state.customers.meta.facets = { agents: [] };
  html = a.render();
  assert.match(html, /value="agent-other-page" selected>Other page advisor/);
  assert.doesNotMatch(html, /<option value="__unassigned__"/);
  a.click('[data-customer-module-remove-filter]', { customerModuleRemoveFilter: 'agentId' });
  await flush();
  a.state.customers.meta.facets = { agents: [] };
  assert.doesNotMatch(a.render(), /<option value="agent-other-page"/);
});

for (const kind of ['leads', 'customers']) {
  test(`${kind} ignores a stale response while the next search is awaiting debounce`, async () => {
    const a = app(kind);
    const pending = [];
    a.respondWith(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
    const selector = kind === 'leads' ? '[data-leads-search]' : '[data-customer-module-search]';
    a.dispatch('input', control(selector, 'old query'));
    a.runTimers();
    assert.equal(a.query().get('q'), 'old query');
    a.dispatch('input', control(selector, 'new query'));
    const renderCount = a.renders;
    pending[0].resolve({ data: [{ id: 'stale' }], meta: { total: 1 } });
    await flush();
    assert.equal(a.state[kind].items[0].id, 'server-row');
    assert.equal(a.renders, renderCount);
    a.runTimers();
    assert.equal(a.query().get('q'), 'new query');
    pending[1].resolve({ data: [{ id: 'latest' }], meta: { total: 1 } });
    await flush();
    assert.equal(a.state[kind].items[0].id, 'latest');
  });
}

test('An old Lead request cannot replace the next signed-in session even if request tokens coincide', async () => {
  const a = app('leads');
  const pending = [];
  a.respondWith(() => new Promise(resolve => pending.push(resolve)));
  a.change('[data-leads-temperature]', 'hot');
  a.state.authUser.id = 'person-2';
  a.state.leads = { items: [], loading: false, error: '' };
  a.change('[data-leads-temperature]', 'cold');
  pending[1]({ data: [{ id: 'person-2-visible' }], meta: { total: 1 } });
  await flush();
  pending[0]({ data: [{ id: 'person-1-private' }], meta: { total: 1 } });
  await flush();
  assert.equal(a.state.leads.items[0].id, 'person-2-visible');
});

test('Lead filter groups and choices render once and closing the drawer preserves selected filters', async () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    a.toggle();
    a.click('[data-leads-status-facet]', { leadsStatusFacet: 'Qualified' });
    a.click('[data-leads-status-facet]', { leadsStatusFacet: 'Closed Won' });
    a.check('temperature', 'hot');
    a.check('recentTaskType', 'Call');
    a.check('recentTaskSubtype', 'Answered');
    await flush();
    assert.deepEqual(a.query().getAll('statusTag'), ['Qualified', 'Closed Won']);
    assert.equal(a.query().has('status'), false);
    assert.deepEqual(['temperature', 'recentTaskType', 'recentTaskSubtype'].map(key => a.query().get(key)),
      ['hot', 'Call', 'Answered']);
    const html = a.render();
    const groups = [...html.matchAll(/data-filter-group="([^"]+)"/g)].map(([, id]) => id);
    assert.equal(new Set(groups).size, groups.length);
    assert.equal(groups.includes('agentId'), true);
    assert.equal((html.match(/data-filter-key="city" value="Lahore"/g) || []).length, 1);
    const count = a.requests.length;
    a.click('[data-leads-filter-close]');
    assert.doesNotMatch(a.render(), /data-leads-filter-check/);
    assert.match(a.render(), /Status tag: Qualified/);
    assert.equal(a.requests.length, count);
    a.toggle();
    assert.match(a.render(), /data-filter-key="recentTaskType" value="Call" checked/);
    a.check('statusTag', 'Invalid');
    a.click('[data-leads-status-facet]', { leadsStatusFacet: 'Unapproved' });
    assert.equal(a.requests.length, count);
    assert.equal(a.query().get('statusTag'), 'Qualified');
  }
});

