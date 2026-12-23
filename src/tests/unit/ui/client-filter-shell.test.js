const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const shell = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/app-shell.js'), 'utf8');
const start = shell.indexOf('async function loadCustomers(');
const source = shell.slice(start, shell.indexOf('\nasync function openCustomer', start));

function setup(role = 'SALES_AGENT') {
  const state = {
    role, screen: 'customers', authUser: { id: 'advisor' }, customers: { items: [], meta: { total: 0 } },
    customerModule: { filters: { temperature: 'hot', recentTaskType: 'Call', recentTaskSubtype: 'Answered', priority: 'High', agentId: 'other' }, pagination: { page: 1, pageSize: 25 } }
  };
  const selector = '[data-customer-module-recent-task-type]';
  const requests = [], focus = [], renders = [];
  const control = { matches: value => value === selector, focus(options) { focus.push(options.preventScroll); document.activeElement = control; } };
  const document = { activeElement: control, querySelector: value => value === selector ? control : null };
  const window = { AureumLeadTaskFilters: { selection(filters) {
    return { recentTaskType: filters.recentTaskType === 'Call' ? 'Call' : '', recentTaskSubtype: filters.recentTaskType === 'Call' && filters.recentTaskSubtype === 'Answered' ? 'Answered' : '' };
  } } };
  const context = vm.createContext({ state, window, document, URLSearchParams, portalSessionKey: () => state.authUser?.id,
    renderWithSearchFocus(searchSelector) { renders.push(searchSelector); document.activeElement = null; },
    apiFetch(endpoint) { return new Promise(resolve => requests.push({ endpoint, resolve })); }
  });
  vm.runInContext(source, context);
  return { state, selector, requests, focus, renders, document, control, load: (...args) => context.loadCustomers(...args) };
}

test('client shell fallback sends only canonical workflow filters and omits retired priority and agent override', async () => {
  const app = setup();
  const first = app.load(true, { filterFocus: app.selector });
  const q = new URLSearchParams(app.requests[0].endpoint.split('?')[1]);
  assert.match(app.requests[0].endpoint, /^\/api\/customers\/my\?/);
  assert.equal(q.get('temperature'), 'hot');
  assert.equal(q.get('recentTaskType'), 'Call');
  assert.equal(q.get('recentTaskSubtype'), 'Answered');
  assert.equal(q.has('priority'), false);
  assert.equal(q.has('agentId'), false);
  app.requests[0].resolve({ data: [{ id: 'permitted' }], meta: { total: 1 } });
  await first;
  assert.deepEqual(app.focus, [true, true]);
  assert.equal(app.renders.length, 2);
  app.state.customerModule.filters.recentTaskSubtype = 'WhatsApp';
  app.state.customerModule.filters.temperature = 'unknown';
  const second = app.load(true);
  const invalid = new URLSearchParams(app.requests[1].endpoint.split('?')[1]);
  assert.equal(invalid.get('recentTaskType'), 'Call');
  assert.equal(invalid.has('recentTaskSubtype'), false);
  assert.equal(invalid.has('temperature'), false);
  app.requests[1].resolve({ data: [], meta: { total: 0 } });
  await second;
});

test('stale client filter responses cannot overwrite a newer selection or restore focus after navigation', async () => {
  const app = setup('SALES_MANAGER');
  const first = app.load(true, { filterFocus: app.selector });
  app.state.customerModule.filters.temperature = 'cold';
  const second = app.load(true, { filterFocus: app.selector });
  const countBefore = app.focus.length;
  app.requests[0].resolve({ data: [{ id: 'stale' }], meta: { total: 1 } });
  await first;
  assert.equal(app.state.customers.loading, true);
  assert.equal(app.focus.length, countBefore);
  app.state.screen = 'dashboard';
  app.requests[1].resolve({ data: [{ id: 'current' }], meta: { total: 1 } });
  await second;
  assert.equal(app.state.customers.items[0].id, 'current');
  assert.equal(app.focus.length, countBefore);
});

test('removing a focused filter chip restores focus to its surviving control', async () => {
  const app = setup();
  const chip = '[data-customer-module-remove-filter="recentTaskSubtype"]';
  app.document.activeElement = { matches: selector => selector === chip };
  const request = app.load(true, { filterFocus: app.selector, filterFocusFrom: chip });
  assert.deepEqual(app.focus, [true]);
  assert.equal(app.document.activeElement, app.control);
  app.requests[0].resolve({ data: [], meta: { total: 0 } });
  await request;
  assert.deepEqual(app.focus, [true, true]);
});
