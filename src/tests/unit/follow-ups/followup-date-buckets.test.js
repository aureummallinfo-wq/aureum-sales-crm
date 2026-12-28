const test = require('node:test');
const assert = require('node:assert/strict');
const { followUpDateBucket } = require('../../../../backend/followup-date-buckets');

test('command cards separate upcoming today, tomorrow and overdue in Pakistan time', () => {
  const now = new Date('2026-12-28T10:00:00+05:00');
  const bucket = (date, time, extra = {}) => followUpDateBucket({
    due_date: date, due_time: time, status: 'Pending', ...extra
  }, now);
  assert.equal(bucket('2026-12-27', '23:59'), 'overdue');
  assert.equal(bucket('2026-12-28', '09:59'), 'overdue');
  assert.equal(bucket('2026-12-28', '10:00'), 'overdue');
  assert.equal(bucket('2026-12-28', '10:01'), 'today');
  assert.equal(bucket('2026-12-29', '00:00'), 'tomorrow');
  assert.equal(bucket('2026-12-30', '00:00'), '');
  assert.equal(bucket('2026-12-28', '11:00', { status: 'Completed' }), '');
  assert.equal(bucket('2026-12-29', '11:00', { status: 'Cancelled' }), '');
  assert.equal(bucket('2026-12-28', '09:00', { completed_at: now.toISOString() }), '');
  assert.equal(bucket('2026-12-28', '11:00', { due_at: '2026-12-28T04:00:00Z' }), 'overdue');
  assert.equal(bucket('', ''), '');
});

test('tomorrow follows the Pakistan calendar across year rollover', () => {
  const now = new Date('2026-12-31T23:59:00+05:00');
  assert.equal(followUpDateBucket({ due_date: '2027-01-01', due_time: '00:00', status: 'Rescheduled' }, now), 'tomorrow');
});
