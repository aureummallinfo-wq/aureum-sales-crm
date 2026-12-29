const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');
const messageFormat = require('../../../frontend/shared/followup-message-format');

test('goal-based Sales Activity Report returns a scoped coherent snapshot and matching CSV', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');
  const snapshot = await api.request('/api/reports/sales-activity?dateRange=all&sortBy=overdue&sortDirection=desc', { headers: { cookie: manager } });

  assert.equal(snapshot.response.status, 200);
  assert.equal(snapshot.body.data.reportType, 'sales_activity');
  assert.equal(snapshot.body.data.timezone, 'Asia/Karachi');
  assert.equal(snapshot.body.data.scope.scopeType, 'team');
  assert.ok(snapshot.body.data.snapshotId.startsWith('sales-report-'));
  assert.equal(snapshot.body.data.normalizedBounds.endUtcExclusive.endsWith('T19:00:00.000Z'), true);
  assert.deepEqual(Object.keys(snapshot.body.data.followUpHealth), ['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled']);
  assert.deepEqual(snapshot.body.data.activity.byHour.map(row => row.hour), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  for (const section of ['leadOverview', 'nextContactPerformance', 'conversionSnapshot']) assert.ok(Object.hasOwn(snapshot.body.data, section), `report is missing ${section}`);
  for (const field of ['total', 'New', 'Contacted', 'Hot', 'Follow-up', 'Closed Won', 'Not Interested']) assert.ok(Object.hasOwn(snapshot.body.data.leadOverview, field), `lead overview is missing ${field}`);
  for (const field of ['total', 'due', 'completed', 'overdue', 'missed', 'rescheduled', 'completionRate']) assert.ok(Object.hasOwn(snapshot.body.data.nextContactPerformance, field), `next-contact performance is missing ${field}`);
  for (const field of ['assigned', 'contacted', 'closedWon', 'notInterested', 'contactRate', 'winRate']) assert.ok(Object.hasOwn(snapshot.body.data.conversionSnapshot, field), `conversion snapshot is missing ${field}`);
  for (const row of snapshot.body.data.agents) {
    for (const field of ['agentId', 'assignedLeads', 'contactedLeads', 'responseSlaRatePercent', 'overdueFollowUps', 'closedWonCount', 'notInterestedCount', 'lastActivityAt']) assert.ok(Object.hasOwn(row, field), `agent row is missing ${field}`);
  }

  const csv = await api.request('/api/reports/export', {
    method: 'POST',
    headers: { cookie: manager, 'content-type': 'application/json' },
    body: JSON.stringify({ dateRange: 'all', sortBy: 'overdue', sortDirection: 'desc' })
  });
  assert.equal(csv.response.status, 200);
  assert.match(csv.text, /^Agent,Assigned,Contacted,ART %,Overdue,Closed Won,Not Interested,Last Activity/);
  assert.ok(csv.response.headers.get('x-report-snapshot-id'));
});

test('Sales Activity Report rejects invalid filters and keeps personal report scope', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');
  const agent = await api.login('adan@aureum.com');
  const invalid = await api.request('/api/reports/sales-activity?dateRange=sometimes', { headers: { cookie: manager } });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.body.error.code, 'REPORT_FILTER_INVALID');
  assert.equal(invalid.body.error.field, 'dateRange');

  const personal = await api.request('/api/reports/sales-activity?dateRange=all', { headers: { cookie: agent } });
  assert.equal(personal.response.status, 200);
  assert.deepEqual(personal.body.data.agents.map(row => row.agentId), ['usr_003']);
});

test('Sales Activity Report counts work performed in range on a lead received before the range', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');
  const agent = await api.login('adan@aureum.com');
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
  const note = `Older lead activity recorded ${today}`;

  const saved = await api.request('/api/follow-ups/followup_001/notes', {
    method: 'POST',
    headers: { cookie: agent, 'content-type': 'application/json' },
    body: JSON.stringify({
      note,
      customer_contacted: 'true',
      next_followup_days: 'custom',
      next_due_date: '2099-12-20',
      next_due_time: '15:45',
      followup_tag: 'Follow-up',
      followup_tags: ['Follow-up'],
      type: 'WhatsApp',
      follow_up_type: 'WhatsApp',
      task_type: 'Message',
      task_subtype: 'WhatsApp',
      task_channel: 'WhatsApp',
      next_task_type: 'Message'
    })
  });
  assert.equal(saved.response.status, 201, saved.text);

  const query = `dateRange=custom&startDate=${today}&endDate=${today}&agentId=usr_003`;
  const result = await api.request(`/api/reports/sales-activity?${query}`, { headers: { cookie: manager } });
  assert.equal(result.response.status, 200, result.text);
  const report = result.body.data;
  const row = report.agents.find(item => item.agentId === 'usr_003');
  assert.equal(report.summary.assignedLeads, 0, 'lead-intake metrics must remain based on the received date');
  assert.equal(report.summary.contactedLeads, 0, 'contact coverage remains tied to the intake cohort');
  assert.equal(report.summary.totalActivities, 1, 'period activity must include work on older leads');
  assert.equal(report.activity.byType.message, 1);
  assert.equal(row.assignedLeads, 0);
  assert.equal(row.totalActivities, 1);

  const detail = await api.request(`/api/reports/agents/usr_003?${query}`, { headers: { cookie: manager } });
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.body.data.leads.length, 0, 'the older lead is outside the intake cohort');
  const formattedNote = messageFormat.formatTaskMessage({ channel: 'WhatsApp', outcome: 'Sent', note });
  assert.ok(detail.body.data.activity.some(item => item.activityType === 'Message' && item.description === formattedNote), 'drill-down must include the formatted in-range message activity on the older lead');
});
