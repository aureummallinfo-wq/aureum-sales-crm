const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/team-chat-reports-agents.js'), 'utf8');
const v1Start = source.indexOf('/* Goal-based Sales Activity Report V1');
const v1 = source.slice(v1Start, source.indexOf('/* MODULE_8_USERS_ACCESS_RUNTIME */', v1Start));

test('production report UI consumes the source-backed snapshot and exposes the final agent columns', () => {
  assert.match(v1, /\/api\/reports\/sales-activity/);
  assert.match(v1, /'Agent', 'agent'/);
  assert.match(v1, /'Assigned', 'assigned'/);
  assert.match(v1, /'Contacted', 'contacted'/);
  assert.match(v1, /'ART%', 'artPercent'/);
  assert.match(v1, /'Overdue', 'overdue'/);
  assert.match(v1, /'Closed', 'closedWon'/);
  assert.match(v1, /'Not Interested', 'notInterested'/);
  assert.match(v1, /'Last Activity', 'lastActivityAt'/);
  assert.doesNotMatch(v1, /<th>Team<\/th>|<th>Hot<\/th>|Follow-ups done|<th>Lost<\/th>/);
});

test('report UI includes the complete filter/reset contract and working-hours activity breakdown', () => {
  for (const marker of ['data-report-date-range', 'data-report-team', 'data-report-agent-filter', 'data-report-lead-status', 'data-report-lead-source', 'data-report-followup-status', 'data-report-client-type', 'data-report-city', 'data-report-clear-filters']) assert.match(v1, new RegExp(marker));
  assert.match(v1, /11 AM-9 PM \/ PKT/);
  assert.match(v1, /<th>Calls<\/th><th>Meetings<\/th><th>Messages<\/th><th>Visits<\/th><th>Follow-ups<\/th>/);
  assert.match(v1, /data-report-overdue-agent/);
  assert.match(v1, /No agents match the selected filters/);
});

test('primary report keeps date filtering and removes the extended summary panels', () => {
  const renderStart = v1.indexOf('function renderReports()');
  const renderEnd = v1.indexOf('\nfunction reportInsightList', renderStart);
  const primaryReport = v1.slice(renderStart, renderEnd);
  assert.match(primaryReport, /<label>Date range<select data-report-date-range>/);
  assert.match(primaryReport, /data-report-clear-filters/);
  assert.match(primaryReport, /Agent-wise performance/);
  for (const heading of ['Recorded sales activity', 'Activity mix', 'Follow-up health', 'Next contact queue', 'Pipeline movement', 'Lead status snapshot', 'Top activity agents', 'Manager remarks', 'Hourly activity report']) {
    assert.doesNotMatch(primaryReport, new RegExp(heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('CSV remains a server-generated feature using the current report filters', () => {
  assert.match(v1, /fetch\(apiUrl\('\/api\/reports\/export'\)/);
  assert.match(v1, /async function downloadReport\(agentId = ''\)/);
  assert.match(v1, /if \(agentId\) exportFilters\.agentId = agentId/);
  assert.match(v1, /JSON\.stringify\(exportFilters\)/);
  assert.match(v1, /data-report-export-agent/);
  assert.match(v1, /downloadReport\(target\.dataset\.reportExportAgent \|\| ''\)/);
  assert.match(v1, /aureum-sales-activity-report\.csv/);
});

test('manager coaching is rendered from state and agent metadata is escaped before insertion', () => {
  assert.match(v1, /function renderManagerCoachingPanel\(data = state\.reports\?\.data\)/);
  assert.match(v1, /renderManagerCoachingPanel\(data\)/);
  assert.doesNotMatch(v1, /renderManagerCoachingPanelInDom|card\.innerHTML/);
  assert.match(v1, /AureumUI\.escape\(\[row\.agentRole, row\.teamName \|\| 'Unassigned'\]/);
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
});
