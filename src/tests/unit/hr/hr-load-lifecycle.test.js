const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '../../../..');
const source = fs.readFileSync(path.join(ROOT, 'frontend/features/hr/hr-module.js'), 'utf8');
const shell = fs.readFileSync(path.join(ROOT, 'frontend/app-shell.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const requests = [], handlers = {}, state = { role: 'HR', screen: 'hr-overview', ready: false, authUser: { id: 'hr1', screenAccess: ['hr-overview', 'hr-employees'] } };
  let html = '', renders = 0;
  const window = { location: { pathname: '/dashboard' }, renderPortalContent: () => '', renderSidebarNavigation: () => 'CRM', aureumPortalSessionKey: () => `${state.authUser?.id || 'signed-out'}:${state.role}` };
  const context = { window, state, routePaths: {}, screenForPath: {}, document: { addEventListener(type, fn) { handlers[type] = fn; }, querySelector() { return null; } }, apiFetch: (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })) };
  const start = shell.indexOf('function canAccess(screen)');
  const end = shell.indexOf('function openFollowupCount()', start);
  const canAccess = vm.runInNewContext(`const HR_SCREEN_IDS=['hr-overview','hr-employees','hr-payroll'];const retiredScreensByRole={};const routePermissions={};${shell.slice(start,end)};canAccess`, context);
  window.canAccess = canAccess;
  window.render = () => { renders++; html = window.renderPortalContent(); };
  vm.runInNewContext(source, context);
  return { requests, state, window, render: () => window.render(), switchTo(screen) { state.screen = screen; window.render(); }, html: () => html, renders: () => renders, retry: () => handlers.click({ target: { closest: () => ({ dataset: { hrRetry: '' } }) } }) };
}

test('overview parses a body once, ordinary renders never reload, and route re-entry refreshes', async () => {
  const f = fixture(); f.render(); await flush();
  assert.equal(f.requests.length, 1); assert.match(f.requests[0].url, /^\/api\/hr\/overview\?date=/); assert.equal(f.requests[0].options.cacheTtl, 0);
  f.requests[0].resolve({ data: { summary: { present: 13 }, rows: [], devices: {} } }); await flush();
  assert.match(f.html(), />13</); f.render(); f.render(); await flush(); assert.equal(f.requests.length, 1);
  f.switchTo('hr-employees'); await flush(); assert.equal(f.requests[1].url, '/api/hr/employees');
  f.requests[1].resolve({ data: [] }); await flush(); assert.match(f.html(), /No employees yet/);
  f.switchTo('hr-overview'); await flush(); assert.equal(f.requests.length, 3); assert.match(f.requests[2].url, /\/overview/);
});

test('failed load is stable until explicit retry', async () => {
  const f = fixture(); f.render(); await flush(); f.requests[0].reject(new Error('Offline fixture')); await flush();
  assert.match(f.html(), /Offline fixture/); assert.match(f.html(), /data-hr-retry/); f.render(); await flush(); assert.equal(f.requests.length, 1);
  f.retry(); await flush(); assert.equal(f.requests.length, 2); f.requests[1].resolve({ data: { summary: {}, rows: [] } }); await flush(); assert.doesNotMatch(f.html(), /Offline fixture/);
});

test('stale responses cannot render into a new account or revoked access', async () => {
  const f = fixture(); f.render(); await flush(); const old = f.requests[0];
  f.state.authUser = { id: 'hr2', screenAccess: ['hr-overview'] }; f.render(); await flush(); assert.equal(f.requests.length, 2);
  old.resolve({ data: { summary: { present: 99 } } }); await flush(); assert.doesNotMatch(f.html(), />99</);
  f.requests[1].resolve({ data: { summary: { present: 2 }, rows: [] } }); await flush(); assert.match(f.html(), />2</);
  f.state.authUser.screenAccess = []; f.render(); await flush(); assert.match(f.html(), /Access Denied/); assert.doesNotMatch(f.window.renderSidebarNavigation(), /HR Portal/);
});

test('Admin and all non-HR roles cannot expose HR using stale grants; HR needs effective grants', async () => {
  const f = fixture();
  for (const role of ['SUPER_ADMIN','SALES_AGENT','SALES_MANAGER','PROJECT_MANAGER']) {
    f.state.role = role; f.render(); await flush(); assert.match(f.html(), /Access Denied/); assert.doesNotMatch(f.window.renderSidebarNavigation(), /HR Portal/);
  }
  f.state.role = 'HR'; f.state.authUser = { id: 'hr', screenAccess: ['hr-overview'] }; f.switchTo('hr-employees'); await flush(); assert.match(f.html(), /Access Denied/); assert.equal(f.requests.length, 0);
});
