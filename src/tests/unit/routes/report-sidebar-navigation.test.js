const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../../..');
const shell = fs.readFileSync(path.join(ROOT, 'frontend/app-shell.js'), 'utf8');
const reports = fs.readFileSync(path.join(ROOT, 'frontend/reports-users-runtime.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'frontend/aureum-design-system.css'), 'utf8');

test('report sections use canonical child routes while sharing the Reports permission screen', () => {
  const start = shell.indexOf('const REPORT_NAV_SECTIONS');
  const end = shell.indexOf('const API_REQUEST_TIMEOUT_MS', start);
  const routeContract = shell.slice(start, end);
  const context = { window: { location: { pathname: '/reports', search: '' } }, URLSearchParams, Object, String };
  const fromLocation = vm.runInNewContext(`${routeContract}\nreportSectionForLocation`, context);

  assert.equal(fromLocation('/reports/activity', ''), 'activity');
  assert.equal(fromLocation('/reports/kpi/', ''), 'kpi');
  assert.equal(fromLocation('/reports/working', ''), 'working');
  assert.equal(fromLocation('/reports', '?report_section=kpi'), 'kpi');
  assert.equal(fromLocation('/reports', '?report_section=unknown'), 'activity');
  assert.match(routeContract, /reports: REPORT_SECTION_PATHS\.activity/);
  assert.match(routeContract, /screenForPath\['\/reports'\] = 'reports'/);
  assert.match(routeContract, /screenForPath\[section\.path\] = 'reports'/);
  assert.match(routeContract, /function routeScreenForLocation/);
});

test('Reports is one accessible sidebar accordion with three ordered child reports', () => {
  const renderStart = shell.indexOf('function renderSidebarNavigation()');
  const renderEnd = shell.indexOf('\n// Background counts update', renderStart);
  const sidebar = shell.slice(renderStart, renderEnd);

  assert.match(sidebar, /data-report-nav-toggle/);
  assert.match(sidebar, /aria-expanded="\$\{expanded\}"/);
  assert.match(sidebar, /aria-controls="reports-subnav"/);
  assert.match(sidebar, /id="reports-subnav"/);
  assert.match(sidebar, /data-report-nav-section="\$\{section\.key\}"/);
  assert.match(sidebar, /aria-current="page"/);
  assert.doesNotMatch(sidebar, /data-screen="reports"/);
  assert.ok(shell.indexOf("{ key: 'activity', label: 'Activity Report'") < shell.indexOf("{ key: 'kpi', label: 'KPI Report'"));
  assert.ok(shell.indexOf("{ key: 'kpi', label: 'KPI Report'") < shell.indexOf("{ key: 'working', label: 'Working Report'"));
});

test('accordion toggle stays local and child navigation owns route, state, and report loading', () => {
  const toggleStart = shell.indexOf('function toggleReportNavigation()');
  const toggleEnd = shell.indexOf('\nfunction navigateReportSection(', toggleStart);
  const navigateStart = toggleEnd + 1;
  const navigateEnd = shell.indexOf('\nfunction renderSidebarNavigation()', navigateStart);
  const toggle = shell.slice(toggleStart, toggleEnd);
  const navigate = shell.slice(navigateStart, navigateEnd);

  assert.doesNotMatch(toggle, /pushState|loadReports|state\.screen\s*=/);
  assert.match(navigate, /canAccess\('reports'\)/);
  assert.match(navigate, /REPORT_SECTION_PATHS\[selected\]/);
  assert.match(navigate, /window\.history\.pushState/);
  assert.match(navigate, /state\.screen = 'reports'/);
  assert.match(navigate, /state\.reportMenuOpen = true/);
  assert.match(navigate, /state\.mobileSidebarOpen = false/);
  assert.match(navigate, /activeSection: selected/);
  assert.match(navigate, /loadReports\(true\)/);
});

test('sidebar presentation replaces the obsolete page-level report cards', () => {
  assert.match(css, /\.nav-report-submenu/);
  assert.match(css, /\.nav-report-subitem\.active/);
  assert.match(css, /\.sidebar-collapsed \.nav-report-submenu/);
  assert.doesNotMatch(css, /\.report-section-navigation|\.report-section-tab/);
  assert.doesNotMatch(reports, /renderReportSectionNavigation|data-report-section|report-section-navigation/);
});
