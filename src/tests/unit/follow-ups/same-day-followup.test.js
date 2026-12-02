const test = require('node:test');
const assert = require('node:assert/strict');
const { notePlan, validateFollowUpSchedule } = require('../../../../backend/followup-workflow');

const pakistanAfternoon = new Date('2026-12-02T08:00:00.000Z'); // 1:00 PM PKT

test('sales workflow accepts a follow-up later today in Pakistan time', () => {
  const plan = notePlan({
    customer_contacted: 'true',
    next_followup_days: 'today',
    next_due_time: '14:30',
    followup_tag: 'Follow-up'
  }, pakistanAfternoon);
  assert.equal(plan.schedule.due_date, '2026-12-02');
  assert.equal(plan.schedule.due_time, '14:30');
  assert.equal(plan.schedule.due_at, '2026-12-02T09:30:00.000Z');
});

test('same-day follow-up rejects a Pakistan time that has already passed', () => {
  assert.throws(() => notePlan({
    customer_contacted: 'true',
    next_followup_days: 'today',
    next_due_time: '12:30',
    followup_tag: 'Follow-up'
  }, pakistanAfternoon), /later than the current Pakistan time/);
});

test('direct follow-up validation accepts future today and blocks past timestamps', () => {
  assert.equal(validateFollowUpSchedule('2026-12-02', '13:30', pakistanAfternoon).due_at, '2026-12-02T08:30:00.000Z');
  assert.throws(() => validateFollowUpSchedule('2026-12-02', '12:59', pakistanAfternoon), /later than the current Pakistan time/);
});
