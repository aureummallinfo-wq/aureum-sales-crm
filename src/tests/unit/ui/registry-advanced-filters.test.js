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
  const page = { items: [fixture], meta: { page: 3, pageSize: 25, total: 75, filters: { cities: ['Lahore', 'Karachi'] } } };
  const state = {
    role, screen: scope, authUser: { id: 'person-1', role, workspace_id: 'workspace-1' },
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
    assert.equal(panel.hidden, false);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    return { button, panel };
  }
  return {
    state, window, requests, toasts, document, scope, pagers, dispatch, toggle,
    respondWith(handler) { context.apiFetch = (endpoint, options) => { requests.push({ endpoint, options }); return handler(endpoint, options); }; },
    get renders() { return renders; },
    render: () => kind === 'leads' ? window.renderLeads(state.screen === 'my-leads') : window.renderCustomers(),
    change: (selector, value) => dispatch('change', control(selector, value)),
    click: (selector, dataset) => dispatch('click', control(selector, '', dataset)),
    query: () => new URLSearchParams(requests.at(-1).endpoint.split('?')[1]),
    timers, runTimers() { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } }
  };
}

test('All Leads disclosure is UI-only, scoped across users and screens and survives auth state reset', () => {
  const a = app('leads');
  assert.match(a.render(), /data-leads-advanced-toggle="leads" aria-expanded="false" aria-controls="leads-advanced-filters"/);
  a.state.leadFilters.city = 'Lahore';
  const { button, panel } = a.toggle();
  assert.match(a.render(), /aria-expanded="true" aria-controls="leads-advanced-filters"/);
  assert.match(a.render(), /City: Lahore/);
  assert.equal(a.state.leadModule.pagination.page, 3);
  assert.equal(a.state.leadFilters.city, 'Lahore');
  assert.equal(a.requests.length, 0);
  assert.equal(a.renders, 0);
  a.state.screen = 'my-leads';
  assert.match(a.render(), /aria-expanded="false" aria-controls="my-leads-advanced-filters"/);
  a.state.screen = 'leads';
  a.state.authUser.id = 'person-2';
  delete a.state.leadModule.advancedFilterPreferences; // clearPortalData replaces this module on sign-in.
  assert.match(a.render(), /aria-expanded="false" aria-controls="leads-advanced-filters"/);
  a.state.authUser.id = 'person-1';
  assert.match(a.render(), /aria-expanded="true" aria-controls="leads-advanced-filters"/);
  a.dispatch('click', button);
  assert.equal(panel.hidden, true);
  assert.equal(a.requests.length, 0);
  assert.deepEqual([...a.window.localStorage.values.values()], ['false']);
});

test('Lead server query handles all filters, canonical temperature, committed dates, chips and pager', async () => {
  const a = app('leads');
  const changes = { status: 'Hot', source: 'Website', origin: 'meta', 'client-type': 'international', city: 'Karachi', interest: 'Office', assignment: 'assigned', agent: 'agent-known' };
  // A restored, deprecated priority value must not silently restrict the registry.
  a.state.leadFilters.priority = 'High';
  for (const [key, value] of Object.entries(changes)) a.change(`[data-leads-${key}]`, value);
  a.change('[data-leads-temperature]', 'very_hot');
  await flush();
  assert.equal(a.requests.length, Object.keys(changes).length + 1);
  assert.equal(a.state.leadModule.pagination.page, 1);
  assert.equal(a.state.leadModule.selectedLeadIds.length, 0);
  assert.equal(a.query().get('temperature'), 'very_hot');
  assert.equal(a.query().get('agentId'), 'agent-known');
  assert.equal(a.query().get('interest'), 'Office');
  assert.equal(a.query().get('clientType'), 'international');
  assert.equal(a.query().get('origin'), 'meta');
  assert.match(a.render(), /data-lead-module-row="server-row"/); // Server selected a match; never narrow it again locally.
  assert.match(a.render(), /data-leads-clear-filter="city"/);
  a.change('[data-leads-temperature]', 'Warm');
  assert.equal(a.requests.length, Object.keys(changes).length + 1);
  a.change('[data-date-filter="leads"]', 'custom');
  a.change('[data-date-start="leads"]', '2026-12-21');
  a.click('[data-date-apply="leads"]');
  assert.equal(a.toasts.length, 1);
  assert.equal(a.requests.length, Object.keys(changes).length + 1);
  a.change('[data-date-end="leads"]', '2026-12-01');
  assert.equal(a.query().has('dateFrom'), false);
  a.click('[data-date-apply="leads"]');
  await flush();
  assert.equal(a.query().get('dateFrom'), '2026-12-01');
  assert.equal(a.query().get('dateTo'), '2026-12-21');
  a.pagers.get('leads')({ page: 2, pageSize: 50 });
  await flush();
  assert.deepEqual([a.query().get('page'), a.query().get('pageSize'), a.query().get('temperature')], ['2', '50', 'very_hot']);
  a.click('[data-leads-clear-filter]', { leadsClearFilter: 'city' });
  await flush();
  assert.equal(a.query().has('city'), false);
  assert.equal(a.query().has('priority'), false);
  assert.doesNotMatch(a.render(), /data-leads-priority|Clear Priority filter/);
  a.click('[data-leads-reset]');
  await flush();
  assert.deepEqual(Object.fromEntries(a.query()), { page: '1', pageSize: '50' });
});

test('Lead temperature dropdown and recent task filters follow Task Centre choices, independently of status, in both scopes', async () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    const html = a.render();
    const temperatureSelect = html.match(/<select[^>]*data-leads-temperature[^>]*>(.*?)<\/select>/s)?.[1];
    assert.ok(temperatureSelect);
    assert.deepEqual([...temperatureSelect.matchAll(/<option value="([^"]*)"/g)].map(([, value]) => value), ['', 'very_hot', 'hot', 'moderate', 'cold', 'very_cold']);
    assert.match(html, /<option value="New"/);
    assert.match(html, /<option value="Closed Won"/);
    assert.match(html, /data-leads-recent-task-subtype[^>]*disabled/);
    assert.doesNotMatch(html, /data-leads-priority/);
    a.change('[data-leads-status]', 'Hot');
    a.change('[data-leads-temperature]', 'very_cold');
    await flush();
    assert.equal(a.query().get('status'), 'Hot');
    assert.equal(a.query().get('temperature'), 'very_cold');
    assert.match(a.render(), /value="very_cold" selected/);
    assert.equal(a.state.leadModule.pagination.page, 1);
    assert.equal(a.state.leadModule.selectedLeadIds.length, 0);
    assert.match(a.requests.at(-1).endpoint, role === 'SALES_AGENT' ? /^\/api\/leads\/my\?/ : /^\/api\/leads\?/);
    const tasks = [
      ['Call', ['Answered', 'Not answered']],
      ['Meeting', ['Company', 'Outside', 'Video Meeting']],
      ['Message', ['WhatsApp', 'SMS', 'Email', 'Catalogue']],
      ['Closed Won', []]
    ];
    for (const [type, subtypes] of tasks) {
      a.change('[data-leads-recent-task-type]', type);
      await flush();
      assert.equal(a.query().get('recentTaskType'), type);
      assert.equal(a.query().has('recentTaskSubtype'), false);
      assert.equal(a.state.leadFilters.recentTaskSubtype, '');
      const select = a.render().match(/<select[^>]*data-leads-recent-task-subtype[^>]*>(.*?)<\/select>/s)?.[0];
      assert.ok(select);
      assert.deepEqual([...select.matchAll(/<option value="([^"]+)"/g)].map(([, subtype]) => subtype), subtypes);
      assert.equal(/\bdisabled\b/.test(select), subtypes.length === 0);
      for (const subtype of subtypes) {
        a.change('[data-leads-recent-task-subtype]', subtype);
        await flush();
        assert.equal(a.query().get('recentTaskSubtype'), subtype);
        assert.equal(a.query().get('temperature'), 'very_cold');
        assert.equal(a.query().get('status'), 'Hot');
      }
      // An impossible subtype should never be allowed to reach the API.
      const requests = a.requests.length;
      a.change('[data-leads-recent-task-subtype]', 'Wrong subtype');
      assert.equal(a.requests.length, requests);
    }
    assert.match(a.render(), /data-lead-module-row="server-row"/); // Keep server-selected rows on a paginated result.
    a.change('[data-leads-recent-task-type]', '');
    await flush();
    assert.equal(a.query().has('recentTaskType'), false);
    assert.equal(a.query().has('recentTaskSubtype'), false);
    const requestCount = a.requests.length;
    a.change('[data-leads-temperature]', 'Warm');
    a.change('[data-leads-recent-task-type]', 'Unknown');
    assert.equal(a.requests.length, requestCount);
    a.change('[data-leads-temperature]', '');
    await flush();
    assert.equal(a.query().has('temperature'), false);
    assert.equal(a.query().get('status'), 'Hot');
    assert.match(a.render(), /data-leads-temperature/);
    a.state.leadFilters = { recentTaskType: 'Call', recentTaskSubtype: 'WhatsApp', priority: 'VIP' };
    a.pagers.get('leads')({ page: 2, pageSize: 50 });
    await flush();
    assert.equal(a.query().get('recentTaskType'), 'Call');
    assert.equal(a.query().has('recentTaskSubtype'), false);
    assert.equal(a.query().has('priority'), false);
    a.change('[data-leads-recent-task-subtype]', 'Answered');
    await flush();
    assert.equal(a.query().get('recentTaskSubtype'), 'Answered');
    a.click('[data-leads-reset]');
    await flush();
    assert.deepEqual(Object.fromEntries(a.query()), { page: '1', pageSize: '50' });
  }
});

test('My Leads excludes team agent and assignment scope from UI and request', async () => {
  const a = app('leads', 'SALES_AGENT');
  const html = a.render();
  assert.doesNotMatch(html, /data-leads-agent|value="unassigned"|value="assigned"/);
  assert.match(html, /value="needs-action"/);
  a.change('[data-leads-agent]', 'someone-else');
  a.change('[data-leads-assignment]', 'assigned');
  assert.equal(a.requests.length, 0);
  a.state.leadFilters.agentId = 'stale-team-agent';
  a.change('[data-leads-assignment]', 'reassigned');
  await flush();
  assert.match(a.requests[0].endpoint, /^\/api\/leads\/my\?/);
  assert.equal(a.query().has('agentId'), false);
  assert.equal(a.query().get('assignment'), 'reassigned');
});

test('Empty filtered pages preserve controls on refresh but do not announce stale zero results', async () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    a.state.leads.items = [];
    a.state.leads.meta.total = 0;
    assert.match(a.render(), /No leads match these filters/);
    assert.match(a.render(), /lead-summary-grid/);
    const pending = [];
    a.respondWith(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
    a.change('[data-leads-temperature]', 'hot');
    assert.equal(a.query().get('temperature'), 'hot');
    let html = a.render();
    assert.match(html, /value="hot" selected/);
    assert.match(html, /data-leads-recent-task-type/);
    assert.match(html, /data-leads-results-status>Updating results/);
    assert.doesNotMatch(html, /lead-summary-grid|No leads match these filters|0 matching records/);
    a.change('[data-leads-recent-task-type]', 'Call');
    pending[0].resolve({ data: [], meta: { total: 0 } });
    pending[1].reject(new Error('Temporary error'));
    await flush();
    html = a.render();
    assert.match(html, /Could not update results/);
    assert.match(html, /Temporary error/);
    assert.match(html, /data-leads-reset/);
    assert.match(html, /data-leads-reload>Retry/);
    assert.doesNotMatch(html, /lead-summary-grid|No leads match these filters|0 matching records/);
    a.click('[data-leads-reset]');
    pending[2].resolve({ data: [], meta: { total: 0 } });
    await flush();
    assert.match(a.render(), /No leads match these filters/);
    assert.match(a.render(), /lead-summary-grid/);
    assert.match(a.render(), /data-leads-temperature/);
    assert.deepEqual(Object.fromEntries(a.query()), { page: '1', pageSize: '25' });
    a.state.leads = { items: [], loading: true };
    assert.match(a.render(), /lead-loading-grid/);
    assert.doesNotMatch(a.render(), /data-leads-temperature|lead-summary-grid/);
    a.state.leads = { items: [], loading: false, error: 'Initial error' };
    assert.match(a.render(), /Leads unavailable/);
    assert.doesNotMatch(a.render(), /data-leads-temperature|lead-summary-grid/);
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

test('Client lifecycle tab keyboard navigation keeps full labels and activates once; agent is role gated', async () => {
  const a = app('customers', 'SALES_AGENT');
  assert.doesNotMatch(a.render(), /data-customer-module-agent(?:\s|>)/);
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
});

test('Clients share lead temperature and recent Task Centre main/sub-task filters across manager and personal scopes', async () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT']) {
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

test('Lead filter fields can be selected without leaving hidden filters active', async () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT']) {
    const a = app('leads', role);
    a.change('[data-leads-status]', 'Closed Won');
    a.change('[data-leads-status-tag]', 'Qualified');
    a.change('[data-leads-temperature]', 'hot');
    a.change('[data-leads-recent-task-type]', 'Call');
    a.change('[data-leads-recent-task-subtype]', 'Answered');
    await flush();
    assert.deepEqual(['status', 'statusTag', 'temperature', 'recentTaskType', 'recentTaskSubtype'].map(key => a.query().get(key)),
      ['Closed Won', 'Qualified', 'hot', 'Call', 'Answered']);
    a.click('[data-leads-field-chooser]');
    assert.match(a.render(), /data-leads-field="tasks" checked/);
    const field = control('[data-leads-field]', '', { leadsField: 'tasks' });
    field.checked = false;
    a.dispatch('change', field);
    await flush();
    assert.equal(a.query().has('recentTaskType'), false);
    assert.equal(a.query().has('recentTaskSubtype'), false);
    assert.equal(a.query().get('statusTag'), 'Qualified');
    assert.doesNotMatch(a.render(), /data-leads-recent-task-type/);
    delete a.state.leadModule.hiddenFilterFields;
    assert.doesNotMatch(a.render(), /data-leads-recent-task-type/);
    field.checked = true;
    a.dispatch('change', field);
    assert.match(a.render(), /data-leads-recent-task-type/);
    a.change('[data-leads-status-tag]', 'Unapproved');
    assert.equal(a.state.leadFilters.statusTag, 'Qualified');
    assert.equal(/data-leads-field="agentId"/.test(a.render()), role === 'SALES_MANAGER');
  }
});
