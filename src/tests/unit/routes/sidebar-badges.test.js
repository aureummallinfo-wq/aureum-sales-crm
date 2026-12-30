const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function portal(role = 'SALES_AGENT') {
  const timers = new Map();
  const intervals = new Map();
  const requests = [];
  const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
  const yesterdayDate = new Date(`${today}T00:00:00Z`);
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  const yesterday = yesterdayDate.toISOString().slice(0, 10);
  const data = {
    '/api/leads/my': [{ status: 'New', created_at: `${today}T08:00:00+05:00` }, { status: 'Contacted', created_at: `${today}T09:00:00+05:00` }],
    '/api/leads': [{ status: 'New', created_at: `${today}T08:00:00+05:00` }, { status: 'New', created_at: `${yesterday}T08:00:00+05:00` }],
    '/api/follow-ups/my': [
      { status: 'Pending' }, { status: 'Overdue' }, { status: 'Rescheduled' },
      { status: 'Contacted', lifecycle_status: 'Completed' },
      { status: 'Cancelled' }, { status: 'Completed' },
      { status: 'Pending', completed_at: '2026-10-19T10:00:00Z' }
    ],
    '/api/tasks': [{ status: 'Pending' }, { status: 'In Progress' }, { status: 'Overdue' }, { status: 'Completed' }, { status: 'Cancelled' }],
    '/api/meta/staging?status=Pending%20review&page=1&pageSize=10': { summary: { pendingReview: 5 }, meta: { total: 5 }, data: [] }
  };
  data['/api/follow-ups'] = data['/api/follow-ups/my'];
  let timerId = 0;
  const document = {
    hidden: false, documentElement: { dataset: {}, style: {} },
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {}
  };
  const context = vm.createContext({
    window: {
      setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, delay }); return id; },
      clearTimeout(id) { timers.delete(id); },
      setInterval(fn, delay) { const id = ++timerId; intervals.set(id, { fn, delay }); return id; },
      clearInterval(id) { intervals.delete(id); },
      addEventListener() {}, history: { replaceState() {} }
    },
    document, localStorage: { getItem: () => null }, AbortController, URLSearchParams,
    fetch: async (url, options) => {
      requests.push({ url, method: options.method || 'GET' });
      return { ok: true, status: 200, json: async () => data[url]?.summary ? data[url] : ({ data: data[url] || [] }) };
    }
  });
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../../../../frontend/app-shell.js'), 'utf8') + '\nglobalThis.portalState = state;', context);
  context.portalState.authUser = { id: 'agent-a', role: role.toLowerCase(), workspace_id: 'workspace-a' };
  context.portalState.role = role;
  context.portalState.ready = true;
  return {
    context, state: context.portalState, data, requests, document, timers, intervals,
    async refresh() { context.ensureSidebarBadges(); await context.refreshSidebarCounts(); },
    async runQueuedRefresh() {
      const entry = [...timers.entries()].find(([, timer]) => timer.delay === 150);
      assert.ok(entry, 'a refresh should be scheduled');
      timers.delete(entry[0]);
      await entry[1].fn();
    }
  };
}

test('sidebar counts overdue follow-ups and today\'s new leads on every screen', async () => {
  const app = portal();
  await app.refresh();
  assert.equal(app.state.sidebarCounts['follow-ups'], 1);
  assert.equal(app.state.sidebarCounts.tasks, 3);
  assert.equal(app.state.sidebarCounts['my-leads'], 1);
  app.state.screen = 'customers';
  const navigation = app.context.renderSidebarNavigation();
  assert.match(navigation, /aria-label="Follow-up, 1 overdue follow-up"/);
  assert.match(navigation, /aria-label="Tasks, 3 unfinished tasks"/);
  assert.equal(app.requests.some(request => request.url === '/api/leads'), false);
});

test('Meta Intake filtered card responses cannot overwrite the full pending-review sidebar badge', async () => {
  const app = portal('SUPER_ADMIN');
  await app.refresh();
  assert.equal(app.state.sidebarCounts['meta-inbox'],5);
  const observe=app.context.window.AureumSidebarBadges.observeResponse;
  const filtered={summary:{pendingReview:0},meta:{total:0},data:[]};
  for(const query of ['cardFilter=pending','cardFilter=sent&source=meta_lead_ads','cardFilter=ready&q=missing','cardFilter=duplicate&quality=invalid_phone','status=Pending%20review&city=Lahore','status=Reviewed','formId=form-a','dateFrom=2026-12-01']) {
    observe(`/api/meta/staging?${query}&page=1&pageSize=10`,'GET',filtered);
    assert.equal(app.state.sidebarCounts['meta-inbox'],5,`ignores scoped result ${query}`);
  }
  observe('/api/meta/staging?page=1&pageSize=10','GET',{summary:{pendingReview:9},meta:{total:30},data:[]});
  assert.equal(app.state.sidebarCounts['meta-inbox'],9,'unfiltered list updates the authoritative count');
  observe('/api/meta/staging?status=Pending%20review&page=1&pageSize=10','GET',{summary:{pendingReview:7},meta:{total:7},data:[]});
  assert.equal(app.state.sidebarCounts['meta-inbox'],7,'dedicated pending-only request also updates the badge');
});

test('sidebar groups the primary sales screens as Clients, Leads, then Follow-up', () => {
  const app = portal('SALES_MANAGER');
  const navigation = app.context.renderSidebarNavigation();
  const sales = navigation.indexOf('aria-label="Sales"');
  const clients = navigation.indexOf('data-screen="customers"');
  const leads = navigation.indexOf('data-screen="leads"');
  const followUp = navigation.indexOf('data-screen="follow-ups"');

  assert.ok(sales >= 0);
  assert.ok(sales < clients && clients < leads && leads < followUp);
  assert.match(navigation, /data-screen="customers"[^>]*aria-label="Clients"/);
  assert.match(navigation, /data-screen="leads"[^>]*aria-label="Leads"/);
  assert.match(navigation, /data-screen="follow-ups"[^>]*aria-label="Follow-up"/);
});

test('report roles including Sales Agents see one three-item report accordion', () => {
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'PROJECT_MANAGER', 'HR']) {
    const app = portal(role);
    app.state.screen = 'reports';
    app.state.reportMenuOpen = true;
    app.state.reports = { activeSection: 'activity' };
    const navigation = app.context.renderSidebarNavigation();
    assert.equal((navigation.match(/data-report-nav-toggle/g) || []).length, 1, `${role} Reports parent`);
    assert.equal((navigation.match(/data-report-nav-section=/g) || []).length, 3, `${role} report children`);
    assert.match(navigation, /data-report-nav-section="activity" aria-current="page"/);
    assert.match(navigation, /data-report-nav-section="activity"[\s\S]*data-report-nav-section="kpi"[\s\S]*data-report-nav-section="working"/);
  }

  const agent = portal('SALES_AGENT');
  agent.state.authUser.screenAccess = ['dashboard', 'my-leads'];
  assert.match(agent.context.renderSidebarNavigation(), /data-report-nav-toggle/);
  assert.equal((agent.context.renderSidebarNavigation().match(/data-report-nav-section=/g) || []).length, 3);
  assert.equal(agent.context.canAccess('reports'), true);
  assert.equal(agent.context.canAccess('leads'), false);
  assert.equal(agent.context.canAccess('settings'), false);

  const restrictedManager = portal('SALES_MANAGER');
  restrictedManager.state.authUser.screenAccess = ['dashboard', 'follow-ups'];
  assert.doesNotMatch(restrictedManager.context.renderSidebarNavigation(), /data-report-nav-toggle|data-report-nav-section/);
});

test('navigation identifies exactly one current destination and never marks an accordion parent as selected', () => {
  const app = portal('SALES_MANAGER');
  app.state.screen = 'follow-ups';
  let navigation = app.context.renderSidebarNavigation();
  assert.equal((navigation.match(/aria-current="page"/g) || []).length, 1);
  assert.match(navigation, /class="nav-item active" data-screen="follow-ups" aria-current="page"/);
  assert.doesNotMatch(navigation, /class="nav-item active" data-screen="lead-bank"/);

  // Establish the report destination from its canonical URL just as boot does.
  app.context.window.location = { pathname: '/reports/kpi', search: '' };
  app.state.screen = app.context.routeScreenForLocation();
  app.state.reports.activeSection = app.context.reportSectionForLocation();
  app.state.reportMenuOpen = true;
  navigation = app.context.renderSidebarNavigation();
  assert.equal((navigation.match(/aria-current="page"/g) || []).length, 1);
  assert.match(navigation, /class="nav-item nav-report-parent is-current-branch" data-report-nav-toggle aria-expanded="true"/);
  assert.match(navigation, /class="nav-report-subitem active" data-report-nav-section="kpi" aria-current="page"/);
  assert.doesNotMatch(navigation, /class="nav-item [^"]*\bactive\b/);

  app.state.sidebarCollapsed = true;
  navigation = app.context.renderSidebarNavigation();
  assert.match(navigation, /data-report-nav-toggle aria-expanded="false"/);
  assert.match(navigation, /id="reports-subnav"[^>]* hidden>/);
  assert.match(navigation, /nav-report-parent is-current-branch/);
});

test('HR branch keeps its permitted current child visible across route changes and supports the collapsed desktop rail', () => {
  const app = portal('HR');
  app.state.authUser = { id: 'hr-one', role: 'hr', workspace_id: 'workspace-a', screenAccess: ['dashboard', 'hr-attendance', 'hr-roster'] };
  const { window } = app.context;
  window.location = { pathname: '/dashboard', search: '' };
  window.renderSidebarNavigation = app.context.renderSidebarNavigation;
  window.canAccess = app.context.canAccess;
  window.screenLabel = app.context.screenLabel;
  window.isDesktopSidebarCollapsed = app.context.isDesktopSidebarCollapsed;
  window.render = () => {};
  window.setSidebarCollapsed = value => { app.state.sidebarCollapsed = value; };
  let click;
  let focused = 0;
  app.document.addEventListener = (event, callback) => { if (event === 'click') click = callback; };
  app.document.querySelector = selector => selector === '[data-hr-nav-toggle]' ? { focus: () => { focused += 1; } } : null;
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/hr/hr-module.js'), 'utf8'), app.context);

  const toggle = () => click({ target: { closest: () => ({ dataset: { hrNavToggle: '' } }) } });
  app.state.screen = 'hr-attendance';
  let navigation = window.renderSidebarNavigation();
  assert.equal((navigation.match(/aria-current="page"/g) || []).length, 1);
  assert.match(navigation, /nav-report-parent is-current-branch" data-hr-nav-toggle aria-expanded="true"/);
  assert.match(navigation, /class="nav-report-subitem active" data-screen="hr-attendance" aria-current="page"/);
  assert.doesNotMatch(navigation, /data-screen="hr-payroll"/);
  toggle();
  navigation = window.renderSidebarNavigation();
  assert.match(navigation, /data-hr-nav-toggle aria-expanded="false"/);
  assert.equal(app.state.screen, 'hr-attendance');
  assert.equal(focused, 1);

  app.state.screen = 'hr-roster';
  navigation = window.renderSidebarNavigation();
  assert.match(navigation, /data-hr-nav-toggle aria-expanded="true"/);
  assert.match(navigation, /class="nav-report-subitem active" data-screen="hr-roster" aria-current="page"/);
  assert.equal((navigation.match(/aria-current="page"/g) || []).length, 1);

  app.state.sidebarCollapsed = true;
  assert.match(window.renderSidebarNavigation(), /data-hr-nav-toggle aria-expanded="false"/);
  toggle();
  assert.equal(app.state.sidebarCollapsed, false);
  assert.match(window.renderSidebarNavigation(), /data-hr-nav-toggle aria-expanded="true"/);
  assert.equal(focused, 2);
});

test('badge polling requests Tasks and My Leads only when the current user can access them', async () => {
  const manager = portal('SALES_MANAGER');
  await manager.refresh();
  assert.equal(manager.requests.some(request => request.url === '/api/tasks'), false);
  assert.equal(manager.requests.some(request => request.url === '/api/leads/my'), false);
  assert.equal(manager.requests.some(request => request.url === '/api/leads'), true);
  assert.equal(manager.requests.some(request => request.url === '/api/follow-ups'), true);

  const agent = portal('SALES_AGENT');
  await agent.refresh();
  assert.equal(agent.requests.some(request => request.url === '/api/tasks'), true);
  assert.equal(agent.requests.some(request => request.url === '/api/leads/my'), true);

  const restrictedAgent = portal('SALES_AGENT');
  restrictedAgent.state.authUser.screenAccess = ['dashboard', 'follow-ups'];
  await restrictedAgent.refresh();
  assert.equal(restrictedAgent.requests.some(request => request.url === '/api/tasks'), false);
  assert.equal(restrictedAgent.requests.some(request => request.url === '/api/leads/my'), false);

  const dashboardOnly = portal('SALES_AGENT');
  dashboardOnly.state.authUser.screenAccess = ['dashboard'];
  await dashboardOnly.refresh();
  assert.equal(dashboardOnly.requests.some(request => request.url === '/api/follow-ups/my'), false);
  await dashboardOnly.context.apiFetch('/api/follow-ups/my');
  assert.equal(dashboardOnly.state.sidebarCounts['follow-ups'], undefined);
  assert.doesNotMatch(dashboardOnly.context.renderSidebarNavigation(), /data-screen="follow-ups"/);
});

test('opening the lead list marks today\'s new leads seen until another lead arrives', async () => {
  const app = portal('SALES_AGENT');
  await app.refresh();
  assert.equal(app.state.sidebarCounts['my-leads'], 1);
  app.state.screen = 'my-leads';
  app.context.render = () => {};
  await app.context.loadLeads(true, true);
  assert.equal(app.state.sidebarCounts['my-leads'], 0);

  await app.context.apiFetch('/api/leads/my');
  assert.equal(app.state.sidebarCounts['my-leads'], 0);

  const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const today = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
  app.data['/api/leads/my'] = [...app.data['/api/leads/my'], { id: 'lead-new', status: 'New', created_at: `${today}T10:00:00+05:00` }];
  await app.context.apiFetch('/api/leads/my', { force: true });
  assert.equal(app.state.sidebarCounts['my-leads'], 1);
});

test('filtered task and lead responses cannot change the overall navigation counts', async () => {
  const app = portal('SALES_MANAGER');
  await app.refresh();
  app.data['/api/tasks?status=Completed'] = [{ status: 'Completed' }];
  app.data['/api/leads/my?q=missing'] = [];
  await app.context.apiFetch('/api/tasks?status=Completed');
  await app.context.apiFetch('/api/leads/my?q=missing');
  assert.equal(app.state.sidebarCounts.tasks, undefined);
  assert.equal(app.state.sidebarCounts['my-leads'], undefined);
  assert.equal(app.state.sidebarCounts.leads, 1);
  assert.ok(app.requests.some(request => request.url === '/api/follow-ups'));
  assert.equal(app.requests.some(request => request.url === '/api/follow-ups/my'), false);
});

test('completing work refreshes badges without rerendering the page', async () => {
  const app = portal();
  let renders = 0;
  app.context.render = () => { renders += 1; };
  await app.refresh();
  app.data['/api/tasks'] = [{ status: 'Completed' }];
  await app.context.apiFetch('/api/tasks/task-a', { method: 'PATCH' });
  await app.runQueuedRefresh();
  assert.equal(app.state.sidebarCounts.tasks, 0);
  assert.equal(renders, 0);
});

test('presence heartbeat leaves cached CRM data intact', async () => {
  const app = portal();
  const first = await app.context.apiFetch('/api/tasks', { cacheTtl: 60000 });
  const taskRequestsBeforeHeartbeat = app.requests.filter(request => request.url === '/api/tasks').length;
  app.data['/api/tasks'] = [{ status: 'Completed' }];

  await app.context.apiFetch('/api/presence/heartbeat', { method: 'POST', invalidateCache: false });
  const second = await app.context.apiFetch('/api/tasks', { cacheTtl: 60000 });

  assert.equal(second, first, 'heartbeat must not evict the cached task list');
  assert.equal(app.requests.filter(request => request.url === '/api/tasks').length, taskRequestsBeforeHeartbeat);
});

test('badge updates change the existing sidebar elements and retain exact accessible counts', async () => {
  const app = portal();
  const badge = {};
  const button = { dataset: { screen: 'tasks' }, querySelector: () => badge, setAttribute(key, value) { this[key] = value; } };
  app.document.querySelectorAll = () => [button];
  app.state.sidebarCounts.tasks = 0;
  assert.match(app.context.renderSidebarNavigation(), /data-screen="tasks"[^>]*aria-label="Tasks"[^>]*>[\s\S]*?<span class="nav-badge" aria-hidden="true" hidden><\/span>/);
  app.context.updateSidebarBadges();
  assert.equal(badge.textContent, '');
  assert.equal(badge.hidden, true);
  app.state.sidebarCounts.tasks = 130;
  app.context.updateSidebarBadges();
  assert.equal(badge.textContent, '99+');
  assert.equal(badge.hidden, false);
  assert.equal(button['aria-label'], 'Tasks, 130 unfinished tasks');
  app.state.sidebarCounts.tasks = 0;
  app.context.updateSidebarBadges();
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, '');
  assert.equal(button['aria-label'], 'Tasks');
});

test('transient API failures retain the last known badge counts', async () => {
  const app = portal();
  await app.refresh();
  app.context.apiInvalidateCache();
  app.context.fetch = async () => { throw new Error('Temporary network failure'); };
  await app.refresh();
  assert.equal(app.state.sidebarCounts['follow-ups'], 1);
  assert.equal(app.state.sidebarCounts.tasks, 3);
});

test('a mutation during polling forces a fresh count after the older response completes', async () => {
  const app = portal();
  const fetch = app.context.fetch;
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  app.context.fetch = async (url, options) => {
    const response = await fetch(url, options);
    const body = await response.json();
    if (options.method !== 'PATCH') await pending;
    return { ...response, json: async () => body };
  };
  app.context.ensureSidebarBadges();
  const loading = app.context.refreshSidebarCounts();
  await new Promise(resolve => setImmediate(resolve));
  app.data['/api/tasks'] = [{ status: 'Completed' }];
  await app.context.apiFetch('/api/tasks/task-a', { method: 'PATCH' });
  release();
  await loading;
  app.context.fetch = fetch;
  await app.runQueuedRefresh();
  assert.equal(app.state.sidebarCounts.tasks, 0);
});

test('account changes stop polling and late responses cannot populate another user’s badges', async () => {
  const app = portal();
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  app.context.fetch = async () => { await pending; return { ok: true, status: 200, json: async () => ({ data: [{ status: 'Pending' }] }) }; };
  app.context.ensureSidebarBadges();
  const loading = app.context.refreshSidebarCounts();
  assert.equal(app.intervals.size, 1);
  app.state.authUser = { id: 'agent-b', role: 'sales_agent', workspace_id: 'workspace-b' };
  assert.equal(app.intervals.size, 0);
  assert.equal([...app.timers.values()].some(timer => timer.delay === 150), false);
  release();
  await loading;
  assert.equal(Object.keys(app.state.sidebarCounts).length, 0);
});

test('polling skips hidden tabs and resumes with the current signed-in user', async () => {
  const app = portal();
  await app.refresh();
  app.context.apiInvalidateCache();
  const poll = [...app.intervals.values()][0];
  assert.equal(poll.delay, 30000);
  app.document.hidden = true;
  const previousRequests = app.requests.length;
  poll.fn();
  assert.equal(app.requests.length, previousRequests);
  app.document.hidden = false;
  app.data['/api/tasks'] = [];
  poll.fn();
  await app.context.refreshSidebarCounts();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.state.sidebarCounts.tasks, 0);
});
