const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../../../..');
const moduleSource = fs.readFileSync(path.join(root, 'frontend/features/dashboard/dashboard-module.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'frontend/aureum-design-system.css'), 'utf8');

const expected = {
  SUPER_ADMIN: ['add-lead', 'leads', 'reports', 'agents', 'follow-ups'],
  SALES_MANAGER: ['add-lead', 'leads', 'follow-ups', 'reports', 'agents'],
  SALES_AGENT: ['add-lead', 'my-leads', 'follow-ups', 'customers'],
  PROJECT_MANAGER: ['add-lead', 'leads', 'follow-ups', 'reports', 'agents'],
  HR: ['tasks', 'my-account']
};

function dashboard(role) {
  const context = {
    state: { role, dashboardDateRange: 'this_month' },
    window: { aureumDashboardEventsBound: false },
    document: { addEventListener() {} },
    icons: { arrow: '<svg></svg>' }
  };
  vm.runInNewContext(moduleSource, context, { filename: 'dashboard-module.js' });
  return context;
}

test('Quick Actions preserve role routes, order, labels and one primary button', () => {
  for (const [role, routes] of Object.entries(expected)) {
    const page = dashboard(role);
    const config = page.window.dashboardContracts.dashboardRoleConfig[role];
    const html = page.dashboardQuickActions(config.quickActions);
    assert.match(html, new RegExp(`data-dashboard-action-count="${routes.length}" role="group" aria-label="Quick actions"`));
    assert.deepEqual([...html.matchAll(/data-screen="([^"]+)"/g)].map(match => match[1]), routes);
    assert.equal((html.match(/type="button"/g) || []).length, routes.length);
    assert.equal((html.match(/class="btn btn-gold"/g) || []).length, 1);
    assert.equal((html.match(/class="btn btn-secondary"/g) || []).length, routes.length - 1);
    assert.deepEqual([...html.matchAll(/class="dashboard-action-label">([^<]+)</g)].map(match => match[1]), Array.from(config.quickActions, item => item[1]));
    assert.equal((html.match(/class="dashboard-action-arrow" aria-hidden="true"/g) || []).length, routes.length);
  }
});

test('dashboard grid keeps complete rows across role sizes and uses a scoped accessible View all accent', () => {
  assert.match(css, /dashboard-quick-actions\[data-dashboard-action-count="5"\]\s*>\s*\.btn:first-child\s*\{\s*grid-column:\s*1\s*\/\s*-1/);
  assert.match(css, /@container dashboard-actions \(min-width: 820px\)[\s\S]*?grid-template-columns:\s*repeat\(5, minmax\(0, 1fr\)\)/);
  assert.match(css, /@container dashboard-actions \(max-width: 300px\)/);
  assert.match(css, /dashboard-table-card \.dashboard-card-heading-actions > \.section-link\s*\{\s*color:\s*var\(--ui-accent-text\)/);
  assert.match(css, /dashboard-table-card \.dashboard-card-heading-actions > \.section-link:focus-visible,[\s\S]*?outline:\s*2px solid var\(--ui-focus-ring\)/);
  assert.match(moduleSource, /class="section-link" data-screen="\$\{isAgent \? 'my-leads' : 'leads'\}">View all/);
});

test('KPI values and drill-down targets remain available for manager and agent', () => {
  for (const role of ['SALES_MANAGER', 'SALES_AGENT', 'SUPER_ADMIN']) {
    const page = dashboard(role);
    const summary = { totalLeads: 12, newLeads: 3, hotLeads: 4, followUpsDue: 2, overdueFollowUps: 1, totalCustomers: 8, myCustomers: 6, closedDeals: 2, conversionRate: 16.7 };
    const html = page.dashboardSummaryKpis(summary, role);
    const agent = role === 'SALES_AGENT';
    assert.equal((html.match(/data-dashboard-kpi="/g) || []).length, agent ? 6 : 8);
    assert.match(html, new RegExp(`data-dashboard-kpi="${agent ? 'my-leads' : 'total-leads'}" data-dashboard-kpi-screen="${agent ? 'my-leads' : 'leads'}"`));
    assert.match(html, /dashboard-stat-value">12</);
    assert.match(html, /data-dashboard-kpi-screen="follow-ups" data-dashboard-kpi-filter="overdue"/);
    assert.match(html, new RegExp(`data-dashboard-kpi="${agent ? 'my-customers' : 'active-customers'}" data-dashboard-kpi-screen="customers"`));
    assert.match(html, new RegExp(`dashboard-stat-value">${agent ? 6 : 8}<`));
    assert.equal((html.match(/role="button" tabindex="0"/g) || []).length, agent ? 6 : 8);
  }
});
