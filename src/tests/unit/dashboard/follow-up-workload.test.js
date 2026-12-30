const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/dashboard/dashboard-module.js'), 'utf8');

function harness(role) {
  const calls = [], intervals = [];
  let renders = 0;
  const state = {
    role,
    screen: 'dashboard',
    authUser: { id: 'agent-1', workspace_id: 'workspace-1', team_id: 'team-1' },
    dashboardDateRange: 'custom',
    dashboardCustomStart: '2026-12-01',
    dashboardCustomEnd: '2026-12-30',
    dashboardRecentLeadAgentId: 'agent-2',
    dashboardAgentFilter: ['agent-2'],
    dashboard: {}
  };
  const context = {
    state,
    window: {
      aureumPortalSessionKey: () => 'active-session',
      setInterval: (callback, delay) => { intervals.push({ callback, delay }); return intervals.length; },
      clearInterval() {}
    },
    document: { addEventListener() {} },
    URLSearchParams, Intl,
    render: () => { renders += 1; },
    apiFetch: async (url, options) => {
      calls.push({ url, options });
      return { summary: { totalLeads: 12 }, agentPerformance: [{ agentId: 'agent-2', agentName: 'Another Advisor' }] };
    }
  };
  vm.runInNewContext(source, context, { filename: 'dashboard-module.js' });
  return { context, state, calls, intervals, renders: () => renders };
}

for (const [role, apiRole, scope] of [
  ['SUPER_ADMIN', 'super_admin', 'company'],
  ['SALES_MANAGER', 'sales_manager', 'team'],
  ['SALES_AGENT', 'sales_agent', 'own']
]) {
  test(`${role}: dashboard loads only its original scoped metrics and presence`, async () => {
    const app = harness(role);
    await app.context.loadDashboard();
    const [presence, initial] = app.calls;
    assert.equal(app.calls.length, 2);
    assert.equal(presence.url, '/api/presence/heartbeat');
    assert.equal(presence.options.method, 'POST');
    assert.equal(presence.options.invalidateCache, false);
    const url = new URL(initial.url, 'https://crm.test');
    assert.equal(url.pathname, '/api/dashboard/initial');
    assert.equal(url.searchParams.get('role'), apiRole);
    assert.equal(url.searchParams.get('scope'), scope);
    assert.equal(url.searchParams.get('dateRange'), 'custom');
    assert.equal(url.searchParams.get('startDate'), '2026-12-01');
    assert.equal(url.searchParams.get('endDate'), '2026-12-30');
    assert.equal(url.searchParams.get('assignedAgentId'), role === 'SALES_AGENT' ? null : 'agent-2');
    const data = app.state.dashboard.data;
    assert.equal(data.agentPerformance.length, role === 'SALES_AGENT' ? 0 : 1);
    if (role === 'SALES_AGENT') {
      assert.equal(app.state.dashboardRecentLeadAgentId, '');
      assert.equal(app.state.dashboardAgentFilter.length, 0);
    }
    assert.equal(app.state.dashboard.loading, false);
    assert.equal(app.renders(), 2);
    assert.equal(app.intervals.length, 1);
    assert.equal(app.intervals[0].delay, 30000);

    await app.context.loadDashboard({ force: true });
    assert.equal(app.calls.length, 3);
    assert.equal(app.calls[2].url, initial.url, 'refresh only requests the original dashboard endpoint');
    assert.equal(app.intervals.length, 1, 'refresh never installs additional polling');
    await app.intervals[0].callback();
    assert.equal(app.calls.length, 4);
    assert.equal(app.calls[3].url, '/api/presence/heartbeat', 'original heartbeat must not fetch report-only response or workload data');
  });
}

test('a signed-out dashboard does not make background requests or install polling', async () => {
  const app = harness('SALES_AGENT');
  app.state.authUser = null;
  await app.context.loadDashboard();
  assert.equal(app.calls.length, 0);
  assert.equal(app.intervals.length, 0);
  assert.equal(app.renders(), 0);
});
