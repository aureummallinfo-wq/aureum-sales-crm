const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TASK_SCHEMA_VERSION,
  TASK_TYPES,
  TEMPERATURE_PRIORITY,
  canonicalTaskType,
  taskTypeAliases,
  canonicalTemperature,
  taskContext,
  taskCentreContext,
  isSuccessfulContact,
  assertManagerRemarksAccess,
  activityTypeForTask,
  metadataForTask,
  replaceTaskMetadata
} = require('../../../../backend/followup-task-contract');
const { notePlan } = require('../../../../backend/followup-workflow');

const EVIDENCE_ID = '11111111-1111-4111-8111-111111111111';

function recentCall(outcome = 'Connected') {
  return { task_type: 'Call', task_subtype: 'Answered', task_outcome: outcome };
}

test('v2 taxonomy is canonical while legacy task labels remain readable', () => {
  assert.equal(TASK_SCHEMA_VERSION, 2);
  assert.deepEqual(TASK_TYPES, ['Call', 'Meeting', 'Message', 'Closed Won']);
  assert.equal(canonicalTaskType('Phone call'), 'Call');
  assert.equal(canonicalTaskType('WhatsApp'), 'Message');
  assert.equal(canonicalTaskType('Site Visit Reminder'), 'Meeting');
  assert.equal(canonicalTaskType('Booking Follow-up'), 'Meeting');
  assert.equal(canonicalTaskType('Payment Plan Follow-up'), 'Meeting');
  assert.equal(canonicalTaskType('Follow-up'), 'Meeting');
  assert.equal(canonicalTaskType('Follow-ups'), 'Meeting');
  const meetingAliases = taskTypeAliases('Meeting');
  for (const alias of ['follow-up', 'follow-ups', 'general follow-up', 'payment plan follow-up', 'booking follow-up', 'arrange meeting', 'meet client', 'site visit reminder']) {
    assert.equal(meetingAliases.includes(alias), true, `${alias} must stay visible in the Meeting filter`);
  }
});

test('generic task context emits schema v2 and preserves legacy message reads', () => {
  assert.deepEqual(taskContext({
    task_type: 'Message', task_channel: 'whatsapp',
    next_task_type: 'Arrange meeting', manager_remarks: '  Review the payment plan.  '
  }), {
    task_schema_version: 2,
    task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Sent',
    next_task_type: 'Meeting', manager_remarks: 'Review the payment plan.'
  });
  assert.deepEqual(taskContext({ follow_up_type: 'Catalogue sent' }), {
    task_schema_version: 2,
    task_type: 'Message', task_subtype: 'Catalogue', task_channel: 'Catalogue', task_outcome: 'Sent/shared',
    next_task_type: 'Message', next_task_subtype: 'Catalogue', next_task_channel: 'Catalogue', next_task_outcome: 'Sent/shared'
  });
});

test('Recent Meeting uses Meeting / subtype / Done-or-Attempt and requires evidence only outside the company', () => {
  const company = taskCentreContext({
    recent: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Company', task_outcome: 'Done' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later' }
  });
  assert.deepEqual(company.recent, {
    task_schema_version: 2, task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Company', task_outcome: 'Done'
  });
  assert.throws(() => taskCentreContext({
    recent: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Attempt' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later' }
  }), /requires at least one meeting image/i);
  const video = taskCentreContext({
    recent: { task_type: 'Meeting', task_subtype: 'Video Meeting', task_outcome: 'Attempt', evidence_ids: [EVIDENCE_ID] },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later' }
  });
  assert.deepEqual(video.evidenceIds, [EVIDENCE_ID]);
  assert.equal(video.recent.task_action, 'Meeting');
});

test('Next Meeting canonicalizes the four peer Next Task choices', () => {
  for (const subtype of ['Arrange Meeting', 'Meet Client', 'Follow-up']) {
    const context = taskCentreContext({
      recent: recentCall(),
      next: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: subtype }
    });
    assert.equal(context.terminal, false);
    assert.deepEqual(context.next, {
      next_task_type: 'Meeting', next_task_action: 'Arrange Meeting', next_task_subtype: subtype
    });
  }
  assert.throws(() => taskCentreContext({
    recent: recentCall(),
    next: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Meet Client' }
  }), /Arrange Meeting/);
});

test('terminal disposition validates the full Meeting command and preserves salesperson remarks', () => {
  const context = taskCentreContext({
    recent: recentCall(),
    next: null,
    terminal_disposition: {
      task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client',
      task_outcome: 'Not Interested', notes: '  Line 1\r\n  Sales Remarks: Line 2  '
    }
  });
  assert.equal(context.terminal, true);
  assert.equal(context.terminalStatus, 'Not Interested');
  assert.deepEqual(context.terminalDisposition, {
    task_schema_version: 2, task_type: 'Meeting', task_action: 'Arrange Meeting',
    task_subtype: 'Not Interested Client', task_outcome: 'Not Interested', notes: 'Line 1\nSales Remarks: Line 2'
  });
  assert.throws(() => taskCentreContext({
    recent: recentCall(), next: null,
    terminal_disposition: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up', task_outcome: 'Not Interested' }
  }), /Not Interested Client/);
  assert.throws(() => taskCentreContext({
    recent: recentCall(), next: null,
    terminal_disposition: {
      task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client',
      task_outcome: 'Not Interested', notes: ' \r\n  '
    }
  }), /notes are required/i);
});

test('legacy terminal_outcome stays compatible but always returns canonical Not Interested data', () => {
  const context = taskCentreContext({ recent: recentCall(), next: null, terminal_outcome: 'Closed Lost', terminal_notes: 'Legacy client note.' });
  assert.equal(context.terminalStatus, 'Not Interested');
  assert.equal(context.terminalDisposition.task_outcome, 'Not Interested');
  assert.equal(context.terminalDisposition.notes, 'Legacy client note.');
  assert.doesNotMatch(JSON.stringify(context), /Closed Lost/);
});

test('Closed Won is a Recent terminal task and cannot be scheduled', () => {
  const context = taskCentreContext({ recent: { task_type: 'Closed Won', task_outcome: 'Won' }, next: null });
  assert.equal(context.terminal, true);
  assert.equal(context.terminalStatus, 'Closed Won');
  assert.equal(context.recent.task_action, 'Close Opportunity');
  assert.throws(() => taskCentreContext({ recent: recentCall(), next: { task_type: 'Closed Won' } }), /cannot be scheduled/i);
});

test('temperature accepts display or normalized values and exposes stable priority', () => {
  assert.equal(canonicalTemperature('Very Hot'), 'very_hot');
  assert.equal(canonicalTemperature('very-cold'), 'very_cold');
  assert.deepEqual(TEMPERATURE_PRIORITY, { very_cold: 1, cold: 2, moderate: 3, hot: 4, very_hot: 5 });
  const withTemperature = taskCentreContext({ recent: recentCall(), next: { task_type: 'Call' }, temperature: 'Very Hot' });
  assert.equal(withTemperature.temperature, 'very_hot');
  assert.equal(withTemperature.recent.temperature_at_event, 'very_hot');
  assert.equal(taskCentreContext({ recent: recentCall(), next: { task_type: 'Call' } }).temperature, '');
  assert.throws(() => taskCentreContext({ recent: recentCall(), next: { task_type: 'Call' }, temperature: 'Boiling' }), /Very Cold/);
});

test('evidence IDs are canonical, deduplicated, validated, and survive history metadata replacement', () => {
  const task = taskContext({
    task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done',
    evidence_ids: [EVIDENCE_ID, EVIDENCE_ID]
  }, { inferNextTaskType: false });
  assert.deepEqual(task.evidence_ids, [EVIDENCE_ID]);
  assert.deepEqual(metadataForTask(task).evidence_ids, [EVIDENCE_ID]);
  const replaced = replaceTaskMetadata({ task_type: 'Call', task_evidence_ids: ['legacy'], evidence_ids: ['stale'], source: 'test' }, task);
  assert.deepEqual(replaced.evidence_ids, [EVIDENCE_ID]);
  assert.equal(replaced.task_evidence_ids, undefined);
  assert.throws(() => taskContext({ task_type: 'Call', evidence_ids: ['not-a-uuid'] }), /valid uploaded meeting evidence/i);
});

test('invalid channel/outcome combinations and future terminal Call results are rejected', () => {
  assert.throws(() => taskContext({ task_type: 'Import' }), /valid task type/);
  assert.throws(() => taskContext({ task_type: 'Call', task_channel: 'WhatsApp' }), /only be used with the Message/);
  assert.throws(() => taskContext({ task_type: 'Message' }), /Choose WhatsApp/);
  assert.throws(() => taskCentreContext({
    recent: recentCall(),
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not interested' }
  }), /cannot be scheduled as a future task/i);
});

test('manager remarks remain protected and legacy Not Interested history remains readable', () => {
  const context = taskContext({ task_type: 'Call', manager_remarks: 'Needs manager review.' });
  assert.throws(() => assertManagerRemarksAccess(context, { role: 'sales_agent' }), /Only managers/);
  assert.doesNotThrow(() => assertManagerRemarksAccess(context, { role: 'sales_manager' }));
  assert.equal(activityTypeForTask(context, true), 'Call');
  const plan = notePlan({ task_type: 'Meet client', task_outcome: 'Not interested', next_followup_days: 'custom', next_due_date: '2099-01-01', next_due_time: '10:00' });
  assert.equal(plan.terminal_status, 'Not Interested');
  assert.equal(plan.schedule, null);
});

test('successful contact is classified from the completed Recent Task, not from merely scheduling work', () => {
  const cases = [
    [{ task_type: 'Call', task_outcome: 'Connected' }, true],
    [{ task_type: 'Call', task_outcome: 'Interested' }, true],
    [{ task_type: 'Call', task_outcome: 'Needs more details' }, true],
    [{ task_type: 'Call', task_outcome: 'Requested site visit' }, true],
    [{ task_type: 'Call', task_outcome: 'Asked to call later' }, true],
    [{ task_type: 'Call', task_outcome: 'Payment-plan discussion' }, true],
    [{ task_type: 'Call', task_outcome: 'Not Answered' }, false],
    [{ task_type: 'Call', task_outcome: 'Busy' }, false],
    [{ task_type: 'Call', task_outcome: 'Wrong Number' }, false],
    [{ task_type: 'Meeting', task_outcome: 'Done' }, true],
    [{ task_type: 'Meeting', task_outcome: 'Attempt' }, false],
    [{ task_type: 'Message', task_outcome: 'Customer replied' }, true],
    [{ task_type: 'Message', task_outcome: 'Customer requested details' }, true],
    [{ task_type: 'Message', task_outcome: 'Sent' }, false],
    [{ task_type: 'Message', task_outcome: 'Delivered' }, false],
    [{ task_type: 'Message', task_outcome: 'Read' }, false],
    [{ task_type: 'Message', task_outcome: 'No reply' }, false],
    [{ task_type: 'Closed Won', task_outcome: 'Won' }, false],
    [{ task_type: 'Call', task_outcome: 'Not Interested' }, false]
  ];
  for (const [task, expected] of cases) assert.equal(isSuccessfulContact(task), expected, JSON.stringify(task));

  const contacted = taskCentreContext({
    recent: recentCall('Connected'),
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later' }
  });
  const attempted = taskCentreContext({
    recent: recentCall('Busy'),
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later' }
  });
  assert.equal(contacted.successfulContact, true);
  assert.equal(attempted.successfulContact, false);
});
