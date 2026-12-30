const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/reports-users-runtime.js'), 'utf8');
const start = source.indexOf('/* Goal-based Sales Activity Report V1');
const runtime = source.slice(start, source.indexOf('/* MODULE_8_USERS_ACCESS_RUNTIME */', start));
const detailTable = source.slice(source.indexOf('function reportDetailTable('), source.indexOf('function renderReportDrawer()'));
function portal(section = 'activity', role = 'SALES_AGENT') {
  const state = { role, authUser: { id: 'agent-self' }, screen: 'reports', reports: { activeSection: section, filters: {} } };
  const requests = [];
  const listeners = {};
  class FilterElement {
    constructor(attr, value) { this.attr = attr; this.value = value; }
    matches(selector) { return selector.split(',').some(part => part.trim() === `[${this.attr}]`); }
    closest(selector) { return this.matches(selector) ? this : null; }
  }
  const window = { location: new URL(`https://example.test/reports/${section}?report_agentId=agent-other&report_teamId=other-team`), history: { replaceState(_a, _b, url) { window.location = new URL(url); } } };
  const context = vm.createContext({ state, window, URL, URLSearchParams, Intl, portalSessionKey: () => `${state.authUser?.id}:${state.role}`, portalUserScope: user => user.id, apiUrl: path => path, Element: FilterElement, document: { addEventListener(type, handler) { listeners[type] = handler; } },
    AureumUI: { escape: value => String(value ?? '').replace(/</g, '&lt;') }, canAccess: () => true, render() {}, showToast() {},
    reportMetricCard: (label, value) => `<article>${label}: ${value}</article>`,
    reportFilterOptions: items => items.map(([value, text]) => `<option value="${value}">${text}</option>`).join(''),
    apiFetch: async url => { requests.push(url); return { data: { summary: {}, filters: {} } }; }
  });
  vm.runInContext(detailTable + '\n' + runtime, context);
  return { context, state, window, requests, change: (attr, value) => listeners.change?.({ target: new FilterElement(attr, value) }) };
}

test('Sales Agent Activity and Working loads reset external agent/team deep links to self', async () => {
  for (const section of ['activity', 'working']) {
    const app = portal(section);
    await app.context.loadReports();
    assert.equal(app.requests.length, 1);
    const query = new URL(app.requests[0], 'https://example.test').searchParams;
    assert.equal(query.get('agentId'), 'agent-self');
    assert.equal(query.has('teamId'), false);
    assert.doesNotMatch(app.window.location.href, /agent-other|other-team/);
    assert.equal(app.state.reports.loading, false);
  }
});

test('Activity and Working render the same filters for all sales roles, with agent identity controls locked', () => {
  for (const section of ['activity', 'working']) {
    const filters = { dateRange: 'custom', teamId: 'other-team', agentId: 'agent-other', startDate: '2026-12-01', endDate: '2026-12-02' };
    const teams = ['other-team'], agents = [{ id: 'agent-other', name: 'Other agent' }];
    const app = portal(section, 'SUPER_ADMIN');
    const renderFilters = () => app.context.renderActivityReportFilters({}, filters, [['today', 'Today'], ['custom', 'Custom range']], teams, agents, section);
    for (const role of ['SUPER_ADMIN', 'SALES_MANAGER']) {
      app.state.role = role;
      const html = renderFilters();
      assert.match(html, /data-report-date-range[\s\S]*data-report-team[\s\S]*data-report-agent-filter[\s\S]*data-report-start[\s\S]*data-report-end/);
      assert.match(html, /data-report-team>/);
      assert.match(html, /data-report-agent-filter>/);
      assert.match(html, /Other agent/);
    }
    // Render with the prior admin's filter options to ensure even a stale
    // options list does not disclose another agent/team in the agent controls.
    app.state.role = 'SALES_AGENT';
    const html = renderFilters();
    assert.match(html, /data-report-date-range[\s\S]*data-report-team[\s\S]*data-report-agent-filter[\s\S]*data-report-start[\s\S]*data-report-end/);
    assert.match(html, /<select data-report-team disabled><option value="" selected>My team<\/option><\/select>/);
    assert.match(html, /<select data-report-agent-filter disabled><option value="" selected>Only me<\/option><\/select>/);
    assert.match(html, /Own data only/);
    assert.doesNotMatch(html, /Other agent|other-team|agent-other|All agents|All teams/);
  }
});

test('synthetic identity-filter changes cannot unlock an agent report or change export scope', async () => {
  for (const section of ['activity', 'working']) {
    const app = portal(section);
    await app.context.loadReports();
    app.context.ensureEnhancedReportEvents();
    await app.change('data-report-team', 'other-team');
    await app.change('data-report-agent-filter', 'agent-other');
    assert.equal(app.requests.length, 1);
    assert.equal(app.state.reports.filters.teamId, 'all');
    assert.equal(app.state.reports.filters.agentId, 'agent-self');
    let body;
    app.context.fetch = async (_url, options) => { body = JSON.parse(options.body); return { ok: false, json: async () => ({ error: 'test stop' }) }; };
    await assert.rejects(app.context.downloadReport('agent-other', section), /test stop/);
    assert.equal(body.agentId, 'agent-self');
    assert.equal(body.teamId, 'all');
  }
});

test('Working renders real scoped totals and follow-up drilldown instead of a placeholder', () => {
  const app = portal('working');
  const html = app.context.renderWorkingReport({
    agents: [{ agentId: 'agent-self', agentName: 'Self <Agent>', assignedLeads: 12, contactedLeads: 7, totalActivities: 9, overdueFollowUps: 2 }],
    activity: { total: 9, byType: { call: 4, message: 3, follow_ups: 2 } },
    nextContactPerformance: { total: 6, due: 3, completed: 1, overdue: 2 }
  }, {}, [['today', 'Today']], [], []);
  assert.match(html, /My work and follow-ups/);
  assert.match(html, /Calls: 4/);
  assert.match(html, /9 recorded activities/);
  assert.match(html, /Self &lt;Agent>/);
  assert.match(html, /data-report-overdue-agent="agent-self"/);
  assert.doesNotMatch(html, /placeholder|remains isolated|implementation phase|manager-coaching-form|data-coaching-status/);
});

test('agent drilldown is forced to self and manager controls are absent', async () => {
  const app = portal('working');
  await app.context.openReportAgent('agent-other', 'follow-ups');
  assert.match(app.requests[0], /^\/api\/reports\/agents\/agent-self\?/);
  assert.equal(app.context.reportDrawerCoaching('agent-self'), '');
});

test('Access Control shows agent Reports as included while retaining other role choices', () => {
  const begin = source.indexOf('function renderUserScreenOption(');
  const end = source.indexOf('\nstate.goals =', begin);
  const render = vm.runInNewContext(source.slice(begin, end) + '\nrenderUserScreenOption', { userText: String, canGrantUsersScreen: () => false });
  const agent = render('reports', 'Reports', 'Performance reports', new Set(), { role: 'sales_agent' });
  assert.match(agent, /checked disabled/);
  assert.match(agent, /Included for Sales Agents; own data only/);
  assert.doesNotMatch(render('reports', 'Reports', 'Performance reports', new Set(), { role: 'sales_manager' }), /checked|disabled|Included/);
});

function delayed() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function switchToAgent(app, section) {
  app.state.authUser = { id: 'agent-self' };
  app.state.role = 'SALES_AGENT';
  app.state.reports = { activeSection: section, filters: {}, requestId: 0, detailRequestId: 0 };
}
test('late admin Activity and Working successes or errors cannot overwrite a reset agent session', async () => {
  for (const section of ['activity', 'working']) for (const fail of [false, true]) {
    const app = portal(section, 'SUPER_ADMIN'), old = delayed();
    app.state.authUser = { id: 'admin' };
    let calls = 0;
    app.context.apiFetch = () => ++calls === 1 ? old.promise : Promise.resolve({ data: { owner: 'agent-self' } });
    const prior = app.context.loadReports();
    switchToAgent(app, section);
    await app.context.loadReports();
    assert.equal(app.state.reports.requestId, 1, 'new account intentionally reuses the old numeric request ID');
    if (fail) old.reject(new Error('old admin error')); else old.resolve({ data: { owner: 'admin', confidential: true } });
    await prior;
    assert.equal(app.state.reports.data.owner, 'agent-self');
    assert.equal(app.state.reports.error, '');
  }
});

test('late admin report detail cannot replace the agent detail after a session reset', async () => {
  const app = portal('working', 'SUPER_ADMIN'), old = delayed();
  app.state.authUser = { id: 'admin' };
  let calls = 0;
  app.context.apiFetch = () => ++calls === 1 ? old.promise : Promise.resolve({ data: { agent: { id: 'agent-self' } } });
  const prior = app.context.openReportAgent('agent-other');
  switchToAgent(app, 'working');
  await app.context.openReportAgent('agent-self');
  old.resolve({ data: { agent: { id: 'agent-other' }, confidential: true } });
  await prior;
  assert.equal(app.state.reports.detail.agent.id, 'agent-self');
});

test('Activity and Working CSV binds the portal scope and discards a blob from a previous account', async () => {
  for (const section of ['activity', 'working']) {
    const app = portal(section, 'SUPER_ADMIN'), body = delayed(), started = delayed();
    app.state.authUser = { id: 'admin' };
    let sent, downloads = 0;
    app.context.fetch = async (_url, options) => { sent = options; return { ok: true, blob() { started.resolve(); return body.promise; } }; };
    app.context.URL = class extends URL { static createObjectURL() { downloads++; return 'blob:unsafe'; } };
    const pending = app.context.downloadReport('', section);
    await started.promise;
    assert.equal(sent.headers['X-Aureum-Portal-Scope'], 'admin');
    switchToAgent(app, section);
    body.resolve({ privateCsv: true });
    await assert.rejects(pending, /account or report access changed/);
    assert.equal(downloads, 0);
  }
});
