const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ReportFilterError,
  activityMetrics,
  canonicalActivityKey,
  canonicalWorkingActivityKey,
  hourlyActivity,
  reportDateBounds,
  sortAgentRows,
  workingActivitySnapshot,
  validateReportFilters
} = require('../../../../backend/report-domain');

test('report taxonomy maps legacy task labels into the five approved activity groups', () => {
  assert.equal(canonicalActivityKey('Phone call'), 'call');
  assert.equal(canonicalActivityKey('WhatsApp sent'), 'message');
  assert.equal(canonicalActivityKey('Booking Follow-up'), 'arrange_meeting');
  assert.equal(canonicalActivityKey('Company/site visit'), 'meet_client');
  assert.equal(canonicalActivityKey('Payment Plan Follow-up'), 'follow_ups');
  assert.equal(canonicalActivityKey('unrecognized legacy value'), 'unmapped');
});

test('report filters reject unknown values and normalize tomorrow in Pakistan time', () => {
  const tomorrow = reportDateBounds({ dateRange: 'tomorrow' }, new Date('2026-12-08T12:00:00Z'));
  assert.equal(tomorrow.startDate, '2026-12-09');
  assert.equal(tomorrow.endDate, '2026-12-09');
  assert.equal(tomorrow.startUtc, '2026-12-08T19:00:00.000Z');
  assert.throws(() => validateReportFilters({ dateRange: 'sometimes' }), ReportFilterError);
  assert.throws(() => validateReportFilters({ dateRange: 'custom', startDate: '2026-12-09', endDate: '2026-12-08' }), /endDate/);
});

test('contact coverage and ART use qualifying source activities rather than lead status', () => {
  const leads = [
    { id: 'lead-1', received_at: '2026-12-08T05:00:00.000Z', status: 'New' },
    { id: 'lead-2', received_at: '2026-12-08T05:00:00.000Z', status: 'Contacted' },
    { id: 'lead-3', received_at: '2026-12-08T05:00:00.000Z', status: 'Hot' }
  ];
  const activities = [
    { id: 'a1', lead_id: 'lead-1', activity_type: 'Call', created_at: '2026-12-08T06:00:00.000Z' },
    { id: 'a2', lead_id: 'lead-1', activity_type: 'WhatsApp', created_at: '2026-12-08T07:00:00.000Z' },
    { id: 'a3', lead_id: 'lead-2', activity_type: 'Internal import', created_at: '2026-12-08T07:00:00.000Z' }
  ];
  const metrics = activityMetrics(activities, leads);
  assert.equal(metrics.total, 3);
  assert.equal(metrics.contactedLeads, 1);
  assert.equal(metrics.contactCoveragePercent, 33.3);
  assert.equal(metrics.responseSlaRatePercent, 100);
  assert.equal(metrics.averageResponseSeconds, 3600);
  assert.equal(metrics.byType.message, 1);
  assert.equal(metrics.byType.unmapped, 1);
});

test('hourly activity exposes only the approved 11 AM to 9 PM operational buckets', () => {
  const rows = hourlyActivity([
    { activity_type: 'Call', created_at: '2026-12-08T06:15:00.000Z' },
    { activity_type: 'Email', created_at: '2026-12-08T06:30:00.000Z' },
    { activity_type: 'Meeting', metadata: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside' }, created_at: '2026-12-08T15:15:00.000Z' },
    { activity_type: 'Call', created_at: '2026-12-08T16:15:00.000Z' }
  ]);
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.map(row => row.hour), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.deepEqual(rows[0], { hour: 11, call: 1, meeting: 0, message: 1, visit: 0, followUps: 0, total: 2 });
  assert.equal(rows[9].visit, 1);
  assert.equal(rows.reduce((sum, row) => sum + row.total, 0), 3, '9 PM and later activity is outside the working-hour table');
});

test('working activity uses Task Centre metadata and excludes scheduled or terminal records', () => {
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Meeting', metadata: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Company' } }), 'arrange_meeting');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Meeting', metadata: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Video Meeting' } }), 'arrange_meeting');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Meeting', metadata: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside' } }), 'meet_client');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Meeting', metadata: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', terminal_status: 'Not Interested' } }), 'unmapped');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Follow-up scheduled' }), 'unmapped');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Follow-up scheduled', metadata: { task_type: 'Call' } }), 'unmapped');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Site Visit Reminder' }), 'unmapped');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Follow-up updated' }), 'unmapped');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Follow-up rescheduled' }), 'unmapped');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Follow-up missed' }), 'unmapped');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Follow-up completed' }), 'follow_ups');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Tags updated' }), 'unmapped');
  assert.equal(canonicalWorkingActivityKey({ activity_type: 'Lead imported' }), 'unmapped');
});

test('working activity reconciles visible totals, boundaries, dedupe, and data-quality exclusions', () => {
  const snapshot = workingActivitySnapshot([
    { id: 'before', activity_type: 'Call', created_at: '2026-12-08T05:59:59.000Z' },
    { id: 'start', activity_type: 'Call', created_at: '2026-12-08T06:00:00.000Z' },
    { id: 'end', activity_type: 'Message', created_at: '2026-12-08T15:59:59.000Z' },
    { id: 'after', activity_type: 'Message', created_at: '2026-12-08T16:00:00.000Z' },
    { id: 'start', activity_type: 'Call', created_at: '2026-12-08T06:00:00.000Z' },
    { id: 'system', activity_type: 'Follow-up scheduled', created_at: '2026-12-08T08:00:00.000Z' },
    { id: 'unknown', activity_type: 'Legacy mystery action', created_at: '2026-12-08T08:00:00.000Z' },
    { id: 'invalid', activity_type: 'Call', created_at: 'not-a-date' }
  ]);
  assert.equal(snapshot.workingTotal, 2);
  assert.equal(snapshot.rows[0].call, 1);
  assert.equal(snapshot.rows[9].message, 1);
  assert.equal(snapshot.rows.reduce((sum, row) => sum + row.total, 0), snapshot.workingTotal);
  assert.equal(snapshot.outsideWorkingHoursTotal, 2);
  assert.equal(snapshot.excludedSystemEventTotal, 1);
  assert.equal(snapshot.unmappedTotal, 1);
  assert.equal(snapshot.invalidTimestampTotal, 1);
  assert.equal(snapshot.inputSourceEventTotal, 8);
  assert.equal(snapshot.uniqueSourceEventTotal, 7);
  assert.equal(snapshot.rawSourceEventTotal, 8);
  assert.equal(snapshot.uniqueSourceEventTotal, snapshot.workingTotal + snapshot.outsideWorkingHoursTotal + snapshot.excludedSystemEventTotal + snapshot.unmappedTotal + snapshot.invalidTimestampTotal);
  assert.equal(snapshot.inputSourceEventTotal, snapshot.uniqueSourceEventTotal + snapshot.exactDuplicateIdTotal);
  assert.equal(snapshot.exactDuplicateIdTotal, 1);
  assert.equal(snapshot.duplicateSourceEventTotal, 1);
  assert.deepEqual(snapshot.workingWindow, { timezone: 'Asia/Karachi', startHour: 11, endHour: 21, startLocal: '11:00', endLocal: '21:00' });
});

test('missed follow-up lifecycle events are audited but never counted as performed work', () => {
  const snapshot = workingActivitySnapshot([
    { id: 'missed', activity_type: 'Follow-up missed', created_at: '2026-12-08T08:00:00.000Z' }
  ]);
  assert.equal(snapshot.workingTotal, 0);
  assert.equal(snapshot.excludedSystemEventTotal, 1);
  assert.equal(snapshot.rows.reduce((sum, row) => sum + row.total, 0), 0);
});

test('agent table defaults to overdue priority and keeps stable name ordering for ties', () => {
  const rows = sortAgentRows([
    { agentName: 'Zara', overdueFollowUps: 1 },
    { agentName: 'Ali', overdueFollowUps: 3 },
    { agentName: 'Ahmed', overdueFollowUps: 3 }
  ]);
  assert.deepEqual(rows.map(row => row.agentName), ['Ahmed', 'Ali', 'Zara']);
});
