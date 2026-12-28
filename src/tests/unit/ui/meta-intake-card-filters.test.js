'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/meta-intake-runtime.js'), 'utf8');
function fixture() {
  const handlers = new Map();
  const requests = [];
  const controls = ['pending', 'sent', 'ready', 'duplicate'].map(key => ({
    dataset: { metaCard: key }, addEventListener(type, fn) { handlers.set(`card:${key}:${type}`, fn); }
  }));
  const control = key => ({ addEventListener(type, fn) { handlers.set(`${key}:${type}`, fn); } });
  const status = control('status'); const quality = control('quality');
  const document = {
    activeElement: null, visibilityState: 'visible',
    querySelectorAll(selector) { return selector === '[data-meta-card]' ? controls : []; },
    querySelector(selector) { return selector === '[data-meta-intake-status]' ? status : selector === '[data-meta-intake-quality]' ? quality : null; },
    addEventListener() {}
  };
  const state = { authUser: null, ready: false, screen: 'meta-inbox', role: 'SALES_AGENT', drawer: null,
    metaInbox: { filters: { status: '', quality: '', source: 'meta_lead_ads', city: 'Lahore' }, pagination: { page: 3, pageSize: 25 }, selectedIds: ['chosen'], items: [], summary: { pendingReview: 8, sentToCrm: 297, readyForMeta: 1, duplicateCount: 10, invalidPhoneCount: 0 } } };
  const context = vm.createContext({
    state, document, URLSearchParams, Date, setTimeout, clearTimeout, icons: { search: '' },
    window: { addEventListener(type, fn) { handlers.set(`window:${type}`, fn); }, setTimeout() {}, clearTimeout() {}, setInterval() {} },
    pageHeader: () => '', render: () => {}, renderDrawer: () => '', bind: () => {},
    apiFetch: async url => { requests.push(url); return { data: [], summary: { pendingReview: 8, sentToCrm: 297, readyForMeta: 1, duplicateCount: 10 }, meta: { page: 1, pageSize: 25, total: 0, totalPages: 0, version: 'v1' } }; }
  });
  vm.runInContext(source, context);
  state.authUser = { id: 'agent' }; state.ready = true;
  context.bind();
  return { state, context, handlers, requests };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('all four cards toggle their category, keep unrelated filters and clear selected rows', async () => {
  for (const key of ['pending', 'sent', 'ready', 'duplicate']) {
    const app = fixture();
    app.handlers.get(`card:${key}:click`)();
    await flush();
    assert.equal(app.state.metaInbox.filters.cardFilter, key);
    assert.equal(app.state.metaInbox.pagination.page, 1);
    assert.equal(app.state.metaInbox.filters.source, 'meta_lead_ads');
    assert.equal(app.state.metaInbox.filters.city, 'Lahore');
    assert.equal(app.state.metaInbox.selectedIds.length, 0);
    assert.equal(new URL(app.requests.at(-1), 'http://localhost').searchParams.get('cardFilter'), key);
    app.handlers.get(`card:${key}:click`)();
    await flush();
    assert.equal(app.state.metaInbox.filters.cardFilter, '');
    assert.equal(new URL(app.requests.at(-1), 'http://localhost').searchParams.has('cardFilter'), false);
  }
});

test('cards replace conflicting controls and changing the relevant dropdown clears the card', async () => {
  const app = fixture();
  app.state.metaInbox.filters.status = 'Rejected';
  app.handlers.get('card:pending:click')(); await flush();
  assert.equal(app.state.metaInbox.filters.status, '');
  app.handlers.get('status:change')({ target: { value: 'Reviewed' } }); await flush();
  assert.equal(app.state.metaInbox.filters.cardFilter, '');
  assert.equal(app.state.metaInbox.filters.status, 'Reviewed');
  app.state.metaInbox.filters.quality = 'unique';
  app.handlers.get('card:duplicate:click')(); await flush();
  assert.equal(app.state.metaInbox.filters.quality, '');
  app.handlers.get('quality:change')({ target: { value: 'possible_duplicate' } }); await flush();
  assert.equal(app.state.metaInbox.filters.cardFilter, '');
  assert.equal(app.state.metaInbox.filters.quality, 'possible_duplicate');
});

test('cards render as accessible buttons and do not show an invented comparison or page-only totals', () => {
  const app = fixture();
  app.state.metaInbox.filters.cardFilter = 'ready';
  const markup = app.context.window.renderMetaIntake();
  assert.equal((markup.match(/data-meta-card=/g) || []).length, 4);
  assert.match(markup, /<button type="button"[^>]+data-meta-card="ready" aria-pressed="true"/);
  assert.doesNotMatch(markup, /vs last month/);
  assert.match(markup, /Ready or queued for feedback/);
  app.state.metaInbox.summary = {};
  assert.match(app.context.window.renderMetaIntake(), /kpi-value">—<\/span>/);
});

test('a late response for an older card cannot overwrite the latest selection', async () => {
  const app = fixture();
  const pendingRequests = [];
  app.context.apiFetch = url => new Promise(resolve => pendingRequests.push({ url, resolve }));
  app.handlers.get('card:pending:click')();
  app.handlers.get('card:ready:click')();
  assert.equal(pendingRequests.length, 2);
  pendingRequests[1].resolve({ data: [{ id: 'new' }], summary: { readyForMeta: 1 }, meta: { total: 1, version: 'new' } });
  await flush();
  pendingRequests[0].resolve({ data: [{ id: 'old' }], summary: { pendingReview: 4 }, meta: { total: 4, version: 'old' } });
  await flush();
  assert.equal(app.state.metaInbox.filters.cardFilter, 'ready');
  assert.equal(app.state.metaInbox.items[0].id, 'new');
  assert.equal(app.state.metaInbox.version, 'new');
});


test('background version checks include the active card and existing filters', async () => {
  const app = fixture();
  app.state.metaInbox.filters.cardFilter = 'ready';
  app.state.metaInbox.version = 'v1';
  app.state.metaInbox.lastCheckedAt = 0;
  const calls = [];
  app.context.apiFetch = async url => { calls.push(url); return { data: { version: 'v1' } }; };
  app.handlers.get('window:focus')();
  await flush();
  assert.equal(calls.length, 1);
  const query = new URL(calls[0], 'http://localhost');
  assert.equal(query.pathname, '/api/meta/staging/version');
  assert.equal(query.searchParams.get('cardFilter'), 'ready');
  assert.equal(query.searchParams.get('city'), 'Lahore');
});
