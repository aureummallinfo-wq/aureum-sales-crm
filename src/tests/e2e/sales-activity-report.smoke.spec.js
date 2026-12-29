const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

test('Sales Activity Report smoke: manager snapshot, filter, drill-down, CSV export and access control', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');
  const admin = await api.login('waqas@aureum.com');
  const agent = await api.login('adan@aureum.com');

  const allReport = await api.request('/api/reports/sales-activity?dateRange=all&sortBy=overdue&sortDirection=desc', { headers: { cookie: manager } });
  assert.equal(allReport.response.status, 200, allReport.text);
  const report = allReport.body.data;
  assert.equal(report.reportType, 'sales_activity');
  assert.equal(report.timezone, 'Asia/Karachi');
  assert.equal(report.scope.scopeType, 'team');
  assert.ok(report.snapshotId);
  assert.ok(Array.isArray(report.agents) && report.agents.length > 0);
  for (const key of ['assignedLeads', 'contactedLeads', 'responseSlaRatePercent', 'overdueFollowUps', 'closedWonCount', 'notInterestedCount']) assert.ok(Object.hasOwn(report.summary, key), `summary missing ${key}`);
  assert.deepEqual(report.activity.byHour.map(item => item.hour), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.ok(report.normalizedBounds.endUtcExclusive.endsWith('T19:00:00.000Z'));

  const selectedAgent = report.agents[0].agentId;
  const filtered = await api.request(`/api/reports/sales-activity?dateRange=all&agentId=${encodeURIComponent(selectedAgent)}&sortBy=agent&sortDirection=asc`, { headers: { cookie: manager } });
  assert.equal(filtered.response.status, 200, filtered.text);
  assert.equal(filtered.body.data.filters.agentId, selectedAgent);
  assert.ok(filtered.body.data.agents.every(row => row.agentId === selectedAgent));

  const drilldown = await api.request(`/api/reports/agents/${encodeURIComponent(selectedAgent)}?dateRange=all`, { headers: { cookie: manager } });
  assert.equal(drilldown.response.status, 200, drilldown.text);
  assert.equal(drilldown.body.data.agent.agentId, selectedAgent);
  for (const key of ['overview', 'leads', 'customers', 'followUps', 'activity']) assert.ok(Object.hasOwn(drilldown.body.data, key), `drill-down missing ${key}`);
  for (const key of ['activity', 'leadOverview', 'nextContactPerformance', 'conversionSnapshot']) assert.ok(Object.hasOwn(drilldown.body.data.snapshot, key), `drill-down snapshot missing ${key}`);

  const csv = await api.request('/api/reports/export', {
    method: 'POST', headers: { cookie: manager, 'content-type': 'application/json' },
    body: JSON.stringify({ dateRange: 'all', agentId: selectedAgent, sortBy: 'agent', sortDirection: 'asc' })
  });
  assert.equal(csv.response.status, 200, csv.text);
  assert.match(csv.text, /^Agent,Assigned,Contacted,ART %,Overdue,Closed Won,Not Interested,Last Activity/);
  assert.ok(csv.response.headers.get('x-report-snapshot-id'));

  const companyReport = await api.request('/api/reports/sales-activity?dateRange=all', { headers: { cookie: admin } });
  assert.equal(companyReport.response.status, 200, companyReport.text);
  assert.equal(companyReport.body.data.scope.scopeType, 'company');
  const personalAgentReport = await api.request('/api/reports/sales-activity?dateRange=all', { headers: { cookie: agent } });
  assert.equal(personalAgentReport.response.status, 200);
  assert.deepEqual(personalAgentReport.body.data.agents.map(row => row.agentId), ['usr_003']);
  const personalAgentExport = await api.request('/api/reports/export', { method: 'POST', headers: { cookie: agent, 'content-type': 'application/json' }, body: JSON.stringify({ dateRange: 'all' }) });
  assert.equal(personalAgentExport.response.status, 200);
  assert.equal(personalAgentExport.text.trim().split('\n').length, 2);
});

test('Sales Activity Report smoke: invalid range fails closed with a field-specific error', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');
  const invalid = await api.request('/api/reports/sales-activity?dateRange=not-a-range', { headers: { cookie: manager } });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.body.error.code, 'REPORT_FILTER_INVALID');
  assert.equal(invalid.body.error.field, 'dateRange');
});
