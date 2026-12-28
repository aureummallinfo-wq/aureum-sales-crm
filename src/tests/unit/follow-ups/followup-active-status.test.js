const test = require('node:test');
const assert = require('node:assert/strict');
const { activeFollowUpStatus } = require('../../../../backend/followup-workflow');

test('active Follow-up labels use the due time and preserve finished lifecycle states', () => {
  const now = new Date('2026-12-28T10:00:00Z');
  for (const status of ['Pending', 'Rescheduled', 'Contacted', 'Overdue']) {
    assert.equal(activeFollowUpStatus({ status, due_at: '2026-12-28T11:00:00Z' }, now), 'Contacted');
    assert.equal(activeFollowUpStatus({ status, due_at: '2026-12-28T10:00:00Z' }, now), 'Overdue');
  }
  assert.equal(activeFollowUpStatus({ status: 'Rescheduled', due_date: '2026-12-28', due_time: '14:00' }, now), 'Overdue');
  assert.equal(activeFollowUpStatus({ status: 'Completed', due_at: '2026-12-28T09:00:00Z' }, now), 'Completed');
  assert.equal(activeFollowUpStatus({ status: 'Cancelled', due_at: '2026-12-28T09:00:00Z' }, now), 'Cancelled');
});

