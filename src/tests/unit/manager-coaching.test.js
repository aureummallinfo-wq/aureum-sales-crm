const test = require('node:test');
const assert = require('node:assert/strict');
const { CoachingInputError, effectiveCoachingStatus, normalizeCoachingAction, transitionCoachingAction } = require('../../../backend/manager-coaching');

const valid = { agentId: 'usr_003', metricKey: 'art_percent', metricValue: 42, reportSnapshotId: 'snap-1', actionText: 'Improve response time by contacting new leads within one hour.', priority: 'high', dueDate: '2026-12-20' };

test('manager coaching input is normalized and preserves report context', () => {
  assert.deepEqual(normalizeCoachingAction(valid), { ...valid });
  assert.equal(normalizeCoachingAction({ ...valid, priority: undefined }).priority, 'normal');
  assert.equal(normalizeCoachingAction({ ...valid, priority: 'URGENT' }).priority, 'urgent');
});

test('manager coaching input rejects missing and malformed business fields', () => {
  for (const [input, field] of [
    [{ ...valid, agentId: '' }, 'agentId'],
    [{ ...valid, metricKey: 'made_up' }, 'metricKey'],
    [{ ...valid, actionText: '  ' }, 'actionText'],
    [{ ...valid, actionText: 'x'.repeat(2001) }, 'actionText'],
    [{ ...valid, priority: 'critical' }, 'priority'],
    [{ ...valid, dueDate: '2026-02-30' }, 'dueDate'],
    [{ ...valid, dueDate: '12/20/2026' }, 'dueDate']
  ]) assert.throws(() => normalizeCoachingAction(input), error => error instanceof CoachingInputError && error.field === field);
});

test('coaching status transitions enforce the manager workflow', () => {
  assert.equal(transitionCoachingAction({ status: 'pending' }, 'in_progress', 'sales_manager'), 'in_progress');
  assert.equal(transitionCoachingAction({ status: 'in_progress' }, 'completed', 'sales_manager'), 'completed');
  assert.equal(transitionCoachingAction({ status: 'completed' }, 'pending', 'sales_manager'), 'pending');
  assert.equal(transitionCoachingAction({ status: 'completed' }, 'pending', 'project_manager'), 'pending');
  assert.throws(() => transitionCoachingAction({ status: 'pending' }, 'overdue', 'sales_manager'), /not allowed/i);
  assert.throws(() => transitionCoachingAction({ status: 'completed' }, 'pending', 'sales_agent'), /Only a manager/i);
  assert.throws(() => transitionCoachingAction({ status: 'pending' }, 'unknown', 'sales_manager'), /Unsupported/i);
});

test('overdue status uses Pakistan calendar date and completed actions stay completed', () => {
  const now = new Date('2026-12-08T20:30:00.000Z'); // 9 Dec in Pakistan
  assert.equal(effectiveCoachingStatus({ status: 'pending', due_date: '2026-12-08' }, now), 'overdue');
  assert.equal(effectiveCoachingStatus({ status: 'pending', due_date: '2026-12-09' }, now), 'pending');
  assert.equal(effectiveCoachingStatus({ status: 'completed', due_date: '2026-12-01' }, now), 'completed');
});
