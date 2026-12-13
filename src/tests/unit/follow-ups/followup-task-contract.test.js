const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TASK_TYPES,
  canonicalTaskType,
  taskContext,
  taskCentreContext,
  assertManagerRemarksAccess,
  activityTypeForTask,
  replaceTaskMetadata
} = require('../../../../backend/followup-task-contract');
const { notePlan } = require('../../../../backend/followup-workflow');

test('canonical task contract maps legacy reminder labels without changing the approved taxonomy', () => {
  assert.deepEqual(TASK_TYPES, ['Call', 'Message', 'Arrange meeting', 'Meet client', 'Follow-ups']);
  assert.equal(canonicalTaskType('Phone call'), 'Call');
  assert.equal(canonicalTaskType('WhatsApp'), 'Message');
  assert.equal(canonicalTaskType('Site Visit Reminder'), 'Meet client');
  assert.equal(canonicalTaskType('Booking Follow-up'), 'Arrange meeting');
  assert.equal(canonicalTaskType('Payment Plan Follow-up'), 'Follow-ups');
});

test('task context retains the activity, channel, outcome, next task, and manager remarks', () => {
  assert.deepEqual(taskContext({
    task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'whatsapp',
    next_task_type: 'Arrange meeting', manager_remarks: '  Review the payment plan.  '
  }), {
    task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp',
    task_outcome: 'Sent', next_task_type: 'Arrange meeting', manager_remarks: 'Review the payment plan.'
  });
});

test('invalid type, channel, and outcome combinations are rejected', () => {
  assert.throws(() => taskContext({ task_type: 'Import' }), /valid task type/);
  assert.throws(() => taskContext({ task_type: 'Call', task_channel: 'WhatsApp' }), /only be used with the Message/);
  assert.throws(() => taskContext({ task_type: 'Call', task_outcome: 'Visit completed' }), /valid Call outcome/);
  assert.throws(() => taskContext({ task_type: 'Call', next_task_type: 'Import' }), /valid next task type/);
  assert.throws(() => taskContext({ task_type: 'Message' }), /Choose WhatsApp/);
  assert.throws(() => taskContext({ task_type: 'Message', task_channel: 'SMS', task_outcome: 'Opened' }), /valid SMS message result/);
  assert.throws(() => taskContext({ task_type: 'Message', task_channel: 'Email', task_outcome: 'Delivered' }), /valid Email message result/);
  assert.throws(() => taskContext({ task_type: 'Message', task_channel: 'Catalogue', task_outcome: 'Read' }), /valid Catalogue message result/);
});

test('Next Pending Task rejects terminal Not Interested outcomes from stale clients', () => {
  assert.throws(() => taskCentreContext({
    recent: {
      task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected'
    },
    next: {
      task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not interested'
    }
  }), /cannot be scheduled as a Next Pending Task/i);
});

test('every message channel accepts only its own result matrix', () => {
  for (const [channel, outcomes] of Object.entries({
    WhatsApp: ['Sent', 'Delivered', 'Read', 'Customer replied', 'No reply', 'Failed'],
    SMS: ['Sent', 'Delivered', 'Customer replied', 'No reply', 'Delivery failed'],
    Email: ['Sent', 'Opened', 'Customer replied', 'No reply', 'Bounced'],
    Catalogue: ['Sent/shared', 'Customer requested details', 'Customer replied', 'Not delivered']
  })) {
    for (const outcome of outcomes) {
      assert.equal(taskContext({ task_type: 'Message', task_channel: channel, task_outcome: outcome }).task_outcome, outcome);
    }
  }
});

test('replacing a recent task clears stale current metadata and preserves the pending task', () => {
  assert.deepEqual(replaceTaskMetadata({
    source: 'test', task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Delivered',
    next_task_type: 'Message', next_task_subtype: 'SMS', next_task_channel: 'SMS', next_task_outcome: 'Delivered'
  }, taskContext({ task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested' }, { inferNextTaskType: false })), {
    source: 'test', task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested',
    next_task_type: 'Message', next_task_subtype: 'SMS', next_task_channel: 'SMS', next_task_outcome: 'Delivered'
  });
});

test('call workflow keeps the Answered state separate from its detailed result', () => {
  assert.deepEqual(taskContext({
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested'
  }), {
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested',
    next_task_type: 'Call', next_task_subtype: 'Answered', next_task_outcome: 'Interested'
  });
  assert.deepEqual(taskContext({
    task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Phone switched off'
  }), {
    task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Phone switched off',
    next_task_type: 'Call', next_task_subtype: 'Not answered', next_task_outcome: 'Phone switched off'
  });
});

test('recent task edits do not infer or rewrite the pending reminder type', () => {
  assert.deepEqual(taskContext({
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested', follow_up_type: 'Call'
  }, { inferNextTaskType: false }), {
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested'
  });
  assert.deepEqual(taskContext({
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested', next_task_type: 'Meet client'
  }, { inferNextTaskType: false }), {
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested', next_task_type: 'Meet client'
  });
});

test('legacy message channels are inferred and canonicalized', () => {
  assert.deepEqual(taskContext({ follow_up_type: 'Catalogue sent' }), {
    task_type: 'Message', task_subtype: 'Catalogue', task_channel: 'Catalogue', task_outcome: 'Sent/shared',
    next_task_type: 'Message', next_task_subtype: 'Catalogue', next_task_channel: 'Catalogue', next_task_outcome: 'Sent/shared'
  });
  assert.deepEqual(taskContext({ task_type: 'Call', task_subtype: 'not answered' }), {
    task_type: 'Call', task_subtype: 'Not Answered', task_outcome: 'Not Answered',
    next_task_type: 'Call', next_task_subtype: 'Not Answered', next_task_outcome: 'Not Answered'
  });
});

test('manager remarks are write-protected and task activity labels are specific', () => {
  const context = taskContext({ task_type: 'Call', manager_remarks: 'Needs manager review.' });
  assert.throws(() => assertManagerRemarksAccess(context, { role: 'sales_agent' }), /Only managers/);
  assert.doesNotThrow(() => assertManagerRemarksAccess(context, { role: 'sales_manager' }));
  assert.equal(activityTypeForTask(context, true), 'Call');
});

test('Not Interested task outcome is a terminal lifecycle command', () => {
  const plan = notePlan({ task_type: 'Meet client', task_outcome: 'Not interested', next_followup_days: 'custom', next_due_date: '2099-01-01', next_due_time: '10:00' });
  assert.equal(plan.terminal_status, 'Not Interested');
  assert.equal(plan.schedule, null);
  const callPlan = notePlan({ task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not interested', next_followup_days: 'custom', next_due_date: '2099-01-01', next_due_time: '10:00' });
  assert.equal(callPlan.terminal_status, 'Not Interested');
  assert.equal(callPlan.schedule, null);
});
