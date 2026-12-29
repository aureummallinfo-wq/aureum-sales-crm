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
    querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {}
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

// A small DOM fixture for the real rail/overlay synchronization. It intentionally
// exercises aria-expanded, submenu visibility, inert, and focus; it does not fake route data.
function navigationDom(app, branch, expanded = true) {
  const doc = app.document;
  function element(attributes = {}) {
    const attrs = new Map(Object.entries(attributes));
    const classes = new Set();
    return {
      hidden: false, scrollTop: 0, focusCalls: 0,
      classList: {
        contains: name => classes.has(name),
        remove: name => classes.delete(name),
        toggle(name, force) {
          const on = force === undefined ? !classes.has(name) : Boolean(force);
          if (on) classes.add(name);
          else classes.delete(name);
          return on;
        }
      },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      hasAttribute(name) { return attrs.has(name); },
      removeAttribute(name) { attrs.delete(name); },
      toggleAttribute(name, force) {
        const on = force === undefined ? !attrs.has(name) : Boolean(force);
        if (on) attrs.set(name, '');
        else attrs.delete(name);
        return on;
      },
      focus() { this.focusCalls++; doc.activeElement = this; },
      getClientRects() { return this.hidden ? [] : [{}]; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      contains(node) { return node === this; }
    };
  }
  const branchId = branch === 'hr' ? 'hr-subnav' : 'reports-subnav';
  const branchSelector = branch === 'hr' ? '[data-hr-nav-toggle]' : '[data-report-nav-toggle]';
  const submenu = element();
  submenu.hidden = !expanded;
  const branchToggle = element({ 'aria-controls': branchId, 'aria-expanded': String(expanded) });
  const group = element(), menu = element(), shell = element(), main = element(),
    backdrop = element(), openToggle = element(), close = element(), navList = element();
  branchToggle.closest = selector => selector === '.nav-report-group' ? group : null;
  group.classList.toggle('expanded', expanded);
  menu.querySelectorAll = selector => selector.includes('data-report-nav-toggle') || selector.includes('data-hr-nav-toggle') ? [branchToggle] : [];
  menu.querySelector = selector => selector === '[data-mobile-sidebar-close]' ? close : selector === '.nav-list' ? navList : null;
  menu.contains = node => [menu, branchToggle, close, submenu, navList].includes(node);
  shell.querySelector = selector => ({
    '#aureum-navigation-drawer': menu, '.main': main, '.mobile-sidebar-backdrop': backdrop,
    '[data-mobile-sidebar-toggle]': openToggle
  })[selector] || null;
  doc.querySelector = selector => selector === '.app-shell' ? shell : selector === branchSelector ? branchToggle : null;
  doc.getElementById = id => id === branchId ? submenu : id === 'aureum-navigation-drawer' ? menu : null;
  return { shell, menu, main, backdrop, openToggle, close, branchToggle, submenu, group };
}

test('navigation starts as an icon rail on desktop, hidden on mobile, and modal when opened', () => {
  const app = portal('SALES_MANAGER');
  app.context.window.matchMedia = query => ({ matches: query === '(min-width: 851px)' });
  app.state.mobileSidebarOpen = false;
  app.state.sidebarCollapsed = false;
  let markup = app.context.renderNavigationDrawer(app.context.renderSidebarNavigation());
  assert.match(markup, /class="sidebar navigation-icon-rail" role="complementary"/);
  assert.doesNotMatch(markup, /<aside[^>]*hidden inert/);
  app.context.window.matchMedia = () => ({ matches: false });
  markup = app.context.renderNavigationDrawer(app.context.renderSidebarNavigation());
  assert.match(markup, /<aside[^>]*class="sidebar"[^>]*hidden inert/);
  app.state.mobileSidebarOpen = true;
  markup = app.context.renderNavigationDrawer(app.context.renderSidebarNavigation());
  assert.match(markup, /class="sidebar mobile-sidebar-open" role="dialog"/);
  assert.match(markup, /aria-modal="true"/);
});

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

test('report leadership roles see one three-item report accordion and Sales Agents do not', () => {
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER', 'HR']) {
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
  assert.doesNotMatch(agent.context.renderSidebarNavigation(), /data-report-nav-toggle|data-report-nav-section/);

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

  // The persisted compact preference affects density, not whether children
  // remain available in the full drawer.
  app.state.sidebarCollapsed = true;
  navigation = app.context.renderSidebarNavigation();
  assert.match(navigation, /data-report-nav-toggle aria-expanded="true"/);
  assert.doesNotMatch(navigation, /id="reports-subnav"[^>]* hidden>/);
  assert.match(navigation, /nav-report-parent is-current-branch/);

  // The actual desktop rail hides child controls until the overlay opens.
  app.context.window.matchMedia = query => ({ matches: query === '(min-width: 851px)' });
  app.state.mobileSidebarOpen = false;
  const view = navigationDom(app, 'reports');
  app.context.syncSidebarCollapsedDom();
  assert.equal(view.menu.classList.contains('navigation-icon-rail'), true);
  assert.equal(view.menu.hidden, false);
  assert.equal(view.menu.hasAttribute('inert'), false);
  assert.equal(view.branchToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(view.submenu.hidden, true);
  assert.equal(app.state.reportMenuOpen, true, 'rail visibility must not change the stored accordion state');

  app.context.toggleReportNavigation();
  assert.equal(app.state.mobileSidebarOpen, true);
  assert.equal(app.state.sidebarCollapsed, true, 'opening overlay must preserve compact preference');
  assert.equal(app.state.screen, 'reports');
  assert.equal(app.state.reports.activeSection, 'kpi');
  assert.equal(view.menu.classList.contains('mobile-sidebar-open'), true);
  assert.equal(view.main.hasAttribute('inert'), true);
  assert.equal(view.branchToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(view.submenu.hidden, false);
  assert.equal(app.document.activeElement, view.branchToggle);
  app.context.toggleReportNavigation();
  assert.equal(app.state.mobileSidebarOpen, true, 'accordion collapse does not close the overlay');
  assert.equal(view.branchToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(view.submenu.hidden, true);
});

test('HR branch keeps its permitted current child visible across route changes and opens from the icon rail without changing compact preference', () => {
  const app = portal('HR');
  app.state.authUser = { id: 'hr-one', role: 'hr', workspace_id: 'workspace-a', screenAccess: ['dashboard', 'hr-attendance', 'hr-roster'] };
  const { window } = app.context;
  window.location = { pathname: '/dashboard', search: '' };
  window.renderSidebarNavigation = app.context.renderSidebarNavigation;
  window.canAccess = app.context.canAccess;
  window.screenLabel = app.context.screenLabel;
  window.isDesktopSidebarCollapsed = app.context.isDesktopSidebarCollapsed;
  window.syncSidebarCollapsedDom = app.context.syncSidebarCollapsedDom;
  window.render = () => { throw new Error('HR accordion toggles should preserve the current DOM'); };
  window.matchMedia = () => ({ matches: false });
  app.state.mobileSidebarOpen = true;
  const view = navigationDom(app, 'hr');
  let click;
  app.document.addEventListener = (event, callback) => { if (event === 'click') click = callback; };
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
  assert.equal(view.branchToggle.focusCalls, 1);
  assert.equal(view.branchToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(view.submenu.hidden, true);
  assert.equal(app.state.mobileSidebarOpen, true);

  app.state.screen = 'hr-roster';
  navigation = window.renderSidebarNavigation();
  assert.match(navigation, /data-hr-nav-toggle aria-expanded="true"/);
  assert.match(navigation, /class="nav-report-subitem active" data-screen="hr-roster" aria-current="page"/);
  assert.equal((navigation.match(/aria-current="page"/g) || []).length, 1);

  app.state.sidebarCollapsed = true;
  assert.match(window.renderSidebarNavigation(), /data-hr-nav-toggle aria-expanded="true"/);

  // Mimic the re-rendered HR submenu then close the full drawer onto the rail.
  view.branchToggle.setAttribute('aria-expanded', 'true');
  view.submenu.hidden = false;
  window.matchMedia = query => ({ matches: query === '(min-width: 851px)' });
  app.state.mobileSidebarOpen = false;
  app.context.syncSidebarCollapsedDom();
  assert.equal(view.menu.classList.contains('navigation-icon-rail'), true);
  assert.equal(view.branchToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(view.submenu.hidden, true);
  toggle();
  assert.equal(app.state.sidebarCollapsed, true);
  assert.equal(app.state.mobileSidebarOpen, true);
  assert.equal(app.state.screen, 'hr-roster');
  assert.equal(view.menu.classList.contains('mobile-sidebar-open'), true);
  assert.equal(view.main.hasAttribute('inert'), true);
  assert.equal(view.submenu.hidden, false);
  assert.equal(view.branchToggle.getAttribute('aria-expanded'), 'true');
  assert.match(window.renderSidebarNavigation(), /data-hr-nav-toggle aria-expanded="true"/);
  assert.equal(view.branchToggle.focusCalls, 2);
  assert.equal(app.document.activeElement, view.branchToggle);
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

