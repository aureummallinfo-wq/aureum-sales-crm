const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/reports-users-runtime.js'), 'utf8');
const kpiSource = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/reports/kpi-report-module.js'), 'utf8');
const kpi = require('../../../../frontend/features/reports/kpi-report-module.js');
const approvedKpi = require('../../helpers/kpi-approved-visible.js');
const v1Start = source.indexOf('/* Goal-based Sales Activity Report V1');
const v1 = source.slice(v1Start, source.indexOf('/* MODULE_8_USERS_ACCESS_RUNTIME */', v1Start));

test('Activity and KPI consume their own source-backed snapshots and KPI exposes the approved agent metrics', () => {
  assert.match(v1, /\/api\/reports\/sales-activity/);
  assert.match(v1, /return window\.AureumKpiReport\.load\(kpiReportHost\(\)\)/);
  assert.match(v1, /return window\.AureumKpiReport\.render\(kpiReportHost\(\)\)/);
  assert.match(kpiSource, /\/api\/reports\/kpi\?/);
  assert.deepEqual(kpi.KEYS, approvedKpi.keys);
  assert.ok(kpi.METRICS.won, 'retain internal lifecycle metric distinct from verified sales');
  assert.ok(!kpi.KEYS.includes('won'), 'do not display lifecycle transitions as verified sales');
  assert.equal(kpi.METRICS.calling.label, 'Total Call');
  assert.match(kpiSource, /akpi-total/);
  assert.doesNotMatch(v1, /<th>Team<\/th>|<th>Hot<\/th>|Follow-ups done|<th>Lost<\/th>/);
});

test('Activity Report exposes only its date, team, and agent filter contract', () => {
  const filterStart = v1.indexOf('function renderActivityReportFilters(');
  const filterEnd = v1.indexOf('\nfunction renderReports()', filterStart);
  const activityFilters = v1.slice(filterStart, filterEnd);
  for (const marker of ['data-report-date-range', 'data-report-team', 'data-report-agent-filter', 'data-report-clear-filters']) assert.match(activityFilters, new RegExp(marker));
  for (const marker of ['data-report-lead-status', 'data-report-lead-source', 'data-report-followup-status', 'data-report-client-type', 'data-report-city']) assert.doesNotMatch(activityFilters, new RegExp(marker));
  assert.match(v1, /11 AM-9 PM \/ PKT/);
  assert.match(v1, /<th>Calls<\/th><th>Meetings<\/th><th>Messages<\/th><th>Visits<\/th><th>Follow-ups<\/th>/);
  assert.match(v1, /This is CRM activity evidence, not login time or attendance/);
  assert.match(v1, /Only unique qualifying actions recorded from 11:00 through 20:59 Asia\/Karachi/);
});

test('reports retain three section definitions while page-level report cards are removed', () => {
  const sectionBlock = v1.match(/const SALES_REPORT_SECTIONS = Object\.freeze\(\[(.*?)\]\);/s)?.[1] || '';
  assert.match(sectionBlock, /key: 'activity', label: 'Activity Report'/);
  assert.match(sectionBlock, /key: 'kpi', label: 'KPI Report'/);
  assert.match(sectionBlock, /key: 'working', label: 'Working Report'/);
  assert.match(v1, /activeSection[^\n]+: 'activity'/);
  assert.doesNotMatch(v1, /renderReportSectionNavigation|report-section-navigation|data-report-section/);
});

test('Activity section renders only its filters and hourly matrix', () => {
  const renderStart = v1.indexOf('function renderReports()');
  const renderEnd = v1.indexOf('\nfunction reportInsightList', renderStart);
  const primaryReport = v1.slice(renderStart, renderEnd);
  const activityStart = primaryReport.indexOf("if (activeSection === 'activity')");
  const activityEnd = primaryReport.indexOf("if (activeSection === 'working')", activityStart);
  const activityBranch = primaryReport.slice(activityStart, activityEnd);
  assert.match(activityBranch, /renderActivityReportFilters/);
  assert.match(activityBranch, /renderGoalHourlyActivity\(data\.activity\?\.byHour/);
  for (const marker of ['reportMetricCard', 'Agent-wise performance', 'ART%', 'renderManagerCoachingPanel', 'reportNextContactSection']) assert.doesNotMatch(activityBranch, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('Activity matrix fills all ten hours and derives every displayed total from its category cells', () => {
  const hourLabelStart = v1.indexOf('function reportHourLabel(');
  const hourLabelEnd = v1.indexOf('\nfunction reportFiltersFromUrl(', hourLabelStart);
  const hourlyStart = v1.indexOf('function renderGoalHourlyActivity(');
  const hourlyEnd = v1.indexOf('\nfunction renderActivityMix', hourlyStart);
  const renderHourly = vm.runInNewContext(`${v1.slice(hourLabelStart, hourLabelEnd)}\n${v1.slice(hourlyStart, hourlyEnd)}\nrenderGoalHourlyActivity`, {
    AureumUI: { escape: value => String(value ?? '') }, Map, Array, Number, String
  });
  const html = renderHourly([
    { hour: 11, call: 2, total: 999 },
    { hour: 20, message: 1, total: 999 }
  ], { workingTotal: 3 }, { filters: { agentId: 'all' }, data: { filters: { agents: [] } } });
  const body = html.match(/<tbody>(.*?)<\/tbody>/s)?.[1] || '';
  assert.equal((body.match(/<tr>/g) || []).length, 10);
  assert.match(html, /<th>Working-day total<\/th><td>2<\/td><td>0<\/td><td>1<\/td><td>0<\/td><td>0<\/td><td><strong>3<\/strong>/);
  assert.doesNotMatch(html, /does not match the displayed matrix/);
  assert.match(renderHourly([], { workingTotal: 1 }, {}), /does not match the displayed matrix/);
});

test('CSV remains a server-generated feature using the current report filters', () => {
  assert.match(v1, /fetch\(apiUrl\('\/api\/reports\/export'\)/);
  assert.match(v1, /async function downloadReport\(agentId = '', reportSection = state\.reports\?\.activeSection \|\| 'activity'\)/);
  assert.match(v1, /if \(agentId\) exportFilters\.agentId = agentId/);
  assert.match(v1, /exportFilters\.reportSection/);
  assert.match(v1, /normalizedSection !== 'activity' \|\| ACTIVITY_REPORT_FILTER_KEYS\.has\(key\)/);
  assert.match(v1, /JSON\.stringify\(exportFilters\)/);
  assert.match(v1, /data-report-export-agent/);
  assert.match(v1, /target\.dataset\.reportExportSection \|\| state\.reports\.activeSection/);
  assert.match(v1, /aureum-activity-report\.csv/);
});

test('manager coaching stays outside the Activity matrix and agent metadata remains escaped', () => {
  assert.match(v1, /function renderManagerCoachingPanel\(data = state\.reports\?\.data\)/);
  const hourlyStart = v1.indexOf('function renderGoalHourlyActivity(');
  const hourlyEnd = v1.indexOf('\nfunction renderActivityMix', hourlyStart);
  assert.doesNotMatch(v1.slice(hourlyStart, hourlyEnd), /Manager remarks|renderManagerCoachingPanel/);
  const rendered = kpi.tableMarkup({rows:[{agentId:'a',name:'<script>',metrics:{}}],totals:{},canDrilldown:false}, {expanded:new Set(['leads'])}, 'SALES_MANAGER');
  assert.match(rendered, /&lt;script&gt;/);
  assert.doesNotMatch(rendered, /<script>/);
});

test('agent activity detail keeps a manager remarks save surface and status history', () => {
  assert.match(v1, /function reportDrawerCoaching\(agentId\)/);
  assert.match(v1, /data-report-drawer-coaching/);
  assert.match(v1, /Save manager remark/);
  assert.match(v1, /No manager remarks yet/);
  assert.match(v1, /data-coaching-status/);
  assert.match(v1, /Awaiting agent acknowledgement/);
});

test('opened agent activity report has a working date filter and custom range controls', () => {
  for (const marker of ['data-report-drawer-date-range', 'data-report-drawer-start', 'data-report-drawer-end', 'data-report-drawer-apply-date']) {
    assert.match(v1, new RegExp(marker));
  }
  for (const value of ['all', 'today', 'yesterday', 'this_week', 'this_month', 'last_month', 'custom']) {
    assert.match(v1, new RegExp(`\\['${value}',`));
  }
  assert.match(v1, /function reloadOpenAgentReportDateRange\(\)/);
  assert.match(v1, /await loadReports\(true\)/);
  assert.match(v1, /await openReportAgent\(agentId, tab\)/);
  assert.match(v1, /filters\.dateRange = target\.value/);
  assert.match(v1, /await reloadOpenAgentReportDateRange\(\)/);
  assert.match(v1, /<div class="report-drawer-scope">\$\{reportDrawerDateFilter\(\)\}/);
  assert.doesNotMatch(v1, /<small>DATE RANGE<\/small><strong>\$\{AureumUI\.escape\(String\(state\.reports\.filters\.dateRange/);
});

test('report URL state restores canonical filters and legacy agent deep links', () => {
  const defaults = v1.match(/const SALES_REPORT_DEFAULT_FILTERS\s*=\s*Object\.freeze\([^;]+\);/s)?.[0];
  const helperStart = v1.indexOf('function reportFiltersFromUrl(');
  const helperEnd = v1.indexOf('function restoreReportFiltersFromUrl(', helperStart);
  assert.ok(defaults && helperStart >= 0 && helperEnd > helperStart, 'URL filter helper must be present in the active report implementation');
  const fromUrl = vm.runInNewContext(`${defaults}\n${v1.slice(helperStart, helperEnd)}\nreportFiltersFromUrl`, { URLSearchParams });

  const restored = fromUrl('?report_dateRange=custom&report_startDate=2026-12-01&report_endDate=2026-12-11&report_teamId=team_a&report_sortBy=agent&report_sortDirection=asc&agentId=usr_003&report_unknown=ignored');
  assert.equal(restored.dateRange, 'custom');
  assert.equal(restored.startDate, '2026-12-01');
  assert.equal(restored.endDate, '2026-12-11');
  assert.equal(restored.teamId, 'team_a');
  assert.equal(restored.agentId, 'usr_003');
  assert.equal(restored.sortBy, 'agent');
  assert.equal(restored.sortDirection, 'asc');
  assert.equal(Object.hasOwn(restored, 'unknown'), false);

  const canonicalWins = fromUrl('?report_agentId=usr_004&agentId=usr_003');
  assert.equal(canonicalWins.agentId, 'usr_004');
  const invalid = fromUrl('?report_dateRange=custom&report_startDate=bad&report_sortBy=bad&report_sortDirection=sideways');
  assert.equal(invalid.dateRange, 'this_month');
  assert.equal(invalid.startDate, '');
  assert.equal(invalid.sortBy, 'overdue');
  assert.equal(invalid.sortDirection, 'desc');

  const loadStart = v1.indexOf('async function loadReports(');
  const loadEnd = v1.indexOf('function renderManagerCoachingPanel', loadStart);
  const loader = v1.slice(loadStart, loadEnd);
  assert.ok(loader.indexOf('restoreReportFiltersFromUrl();') < loader.indexOf('syncReportUrlState();'));
  assert.match(v1, /url\.searchParams\.delete\('agentId'\)/);
  assert.match(v1, /url\.pathname = `\/reports\/\$\{activeSection\}`/);
  assert.match(v1, /url\.searchParams\.delete\('report_section'\)/);
});

test('report section URL state prefers canonical paths and supports legacy query links', () => {
  const constantsStart = v1.indexOf('const SALES_REPORT_SECTIONS');
  const constantsEnd = v1.indexOf('const ACTIVITY_REPORT_FILTER_KEYS', constantsStart);
  const helperStart = v1.indexOf('function reportSectionFromUrl(');
  const helperEnd = v1.indexOf('function restoreReportFiltersFromUrl(', helperStart);
  const fromUrl = vm.runInNewContext(`${v1.slice(constantsStart, constantsEnd)}\n${v1.slice(helperStart, helperEnd)}\nreportSectionFromUrl`, { URLSearchParams, Set, Object });
  assert.equal(fromUrl('', '/reports/activity'), 'activity');
  assert.equal(fromUrl('', '/reports/kpi'), 'kpi');
  assert.equal(fromUrl('', '/reports/working'), 'working');
  assert.equal(fromUrl('?report_section=kpi', '/reports'), 'kpi');
  assert.equal(fromUrl('?report_section=working', '/reports/activity'), 'activity');
  assert.equal(fromUrl('?report_section=unknown', '/reports'), 'activity');
});

test('Activity filter clearing preserves KPI-only state and report requests ignore stale completions', () => {
  assert.match(v1, /state\.reports\.activeSection === 'activity'[\s\S]*?dateRange: SALES_REPORT_DEFAULT_FILTERS\.dateRange, teamId: 'all', agentId: 'all', startDate: '', endDate: ''/);
  assert.match(v1, /const requestId = Number\(state\.reports\.requestId \|\| 0\) \+ 1/);
  assert.match(v1, /state\.reports\.requestId !== requestId \|\| state\.reports\.activeSection !== requestedSection/);
  assert.match(v1, /state\.reports\.activeSection === 'kpi'\) \{\s*if \(!kpiReportActive\(portalSessionKey\(\)\)\) return;\s*state\.reports\.requestId = Number\(state\.reports\.requestId \|\| 0\) \+ 1;\s*if \(typeof window\.AureumKpiReport\?\.load !== 'function'\) \{ render\(\); return; \}\s*return window\.AureumKpiReport\.load/);
  assert.match(kpiSource, /activeOwner\(owner\)&&owner\.request===request/);
  assert.match(kpiSource, /ui===owner&&host\?\.active\(\)&&host\.sessionKey===owner\.sessionKey&&owner\.locationKey===locationKey\(\)/);
  assert.doesNotMatch(v1, /document\.querySelector\(`\[data-report-section=/);
});
