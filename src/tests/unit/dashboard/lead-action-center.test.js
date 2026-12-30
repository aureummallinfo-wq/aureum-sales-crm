const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/dashboard/dashboard-module.js'), 'utf8');
const followupSource = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/follow-ups/followups-module.js'), 'utf8');

function harness(role, dashboard = null) {
  const state = {
    role,
    authUser: { id: 'agent-1', workspace_id: 'workspace-1', team_id: 'team-1', full_name: 'Test User' },
    dashboardDateRange: 'this_month',
    dashboard: dashboard || { loading: false, error: '', data: {
      summary: { totalLeads: 12, myLeads: 3, totalCustomers: 4, myCustomers: 2 },
      agentPerformance: [{ agentId: 'agent-2', agentName: 'Another Advisor', teamName: 'Test Team' }],
      recentLeads: [{ id: 'lead-1', leadName: 'Visible Lead', assignedAgentId: 'agent-1', status: 'New' }],
      todayFollowUps: [{ id: 'followup-1', customerName: 'Visible Client', status: 'Pending' }],
      leadActionCenter: { needsAction: 12345 },
      followUpWorkload: { overdue: 56789 }
    } }
  };
  const context = {
    state, window: {},
    document: { addEventListener() {} },
    badge: value => String(value ?? ''),
    person: value => value,
    icons: { arrow: '' },
    URLSearchParams, Intl
  };
  vm.runInNewContext(source, context, { filename: 'dashboard-module.js' });
  return context;
}

const unavailableDashboardFeatures = /Lead action centre|Scheduled follow-up workload|24-hour response target|Response due|First response|action-queue|workload-exceptions|12345|56789/i;

for (const [role, firstKpi, secondKpi, kpiCount] of [
  ['SUPER_ADMIN', 'Total Leads', 'Total Clients', 8],
  ['SALES_MANAGER', 'Team Leads', 'Team Clients', 8],
  ['SALES_AGENT', 'My Leads', 'My Clients', 6]
]) {
  test(`${role}: original dashboard section order, KPI cards and role-specific data`, () => {
    const app = harness(role);
    const html = app.renderDashboard();
    assert.match(html, /Welcome back, Test User/);
    assert.match(html, /<\/section><section class="dashboard-kpi-grid">/);
    assert.equal((html.match(/data-dashboard-kpi="/g) || []).length, kpiCount);
    assert.match(html, new RegExp(`dashboard-stat-title">${firstKpi}<`));
    assert.match(html, new RegExp(`dashboard-stat-title">${secondKpi}<`));
    const headings = [
      'Lead Inflow Trend', 'Lead Sources', 'Follow-up Performance',
      ...(role === 'SALES_AGENT' ? [] : ['Agent Performance']),
      'Conversion Overview', 'Quick Actions', 'Recent Leads', 'This Month Follow-ups'
    ];
    let previousIndex = html.indexOf('class="dashboard-kpi-grid"');
    for (const heading of headings) {
      const index = html.indexOf(`<h3>${heading}</h3>`);
      assert.ok(index > previousIndex, `${heading} must remain in the original position`);
      previousIndex = index;
    }
    if (role === 'SALES_AGENT') assert.doesNotMatch(html, /Agent Performance|Another Advisor|data-dashboard-recent-agent-filter/);
    else assert.match(html, /Another Advisor/);
    assert.match(html, /data-lead-open="lead-1"/);
    assert.match(html, /data-dashboard-followup-open="followup-1"/);
    assert.match(html, /aria-label="Dashboard date range"/);
    assert.match(html, /aria-label="Follow-up period"/);
    assert.doesNotMatch(html, unavailableDashboardFeatures);
    assert.equal(app.window.AureumLeadActionCenter, undefined);
  });
}

test('original loading and error screens do not expose report-only sections', () => {
  const app = harness('SALES_AGENT', { loading: true, error: '', data: null });
  const loading = app.renderDashboard();
  assert.match(loading, /dashboard-loading-grid/);
  assert.match(loading, /dashboard-skeleton-kpis/);
  assert.doesNotMatch(loading, unavailableDashboardFeatures);
  app.state.dashboard = { loading: false, error: '<script>error</script>', data: null };
  const error = app.renderDashboard();
  assert.match(error, /Unable to load dashboard data/);
  assert.match(error, /&lt;script&gt;error&lt;\/script&gt;/);
  assert.match(error, /data-reload-dashboard/);
  assert.doesNotMatch(error, unavailableDashboardFeatures);
});

test('existing task navigation verifies session across asynchronous authorized lookup', () => {
  const start = followupSource.indexOf('async function openTaskForRecord');
  const end = followupSource.indexOf('function openFollowupComposer', start);
  const functionSource = followupSource.slice(start, end);
  assert.match(functionSource, /const sessionKey = window\.aureumPortalSessionKey\?\.\(\)/);
  assert.equal((functionSource.match(/sessionKey !== window\.aureumPortalSessionKey\?\.\(\)/g) || []).length, 2);
});
