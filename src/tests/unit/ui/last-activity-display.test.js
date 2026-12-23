const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

function ui(window = {}) {
  vm.runInNewContext(read('frontend/features/follow-ups/utils/followup-note-ui.js'), {
    window,
    document: { addEventListener() {} }
  });
  return window.AureumFollowUpNoteUI;
}

test('a record creation or edited timestamp is not a customer activity', () => {
  const shared = ui();
  const updated = '2026-10-08T00:00:00Z';
  for (const last_activity_description of ['', '  ', 'No activity yet', 'No activity recorded.']) {
    const item = { last_activity_description, created_at: updated, updated_at: updated, last_activity_at: updated };
    const details = shared.activityDetails(item);
    assert.equal(details.hasActivity, false);
    assert.equal(details.description, 'No activity yet');
    assert.equal(details.timestamp, null);
    assert.equal(details.time, '');
    assert.equal(shared.activity(item, { dateTimeOnly: true }), '-');
    assert.doesNotMatch(shared.activity(item), /2026|5:00|person-meta|<time/);
  }
  assert.equal(shared.activityDetails({ updated_at: updated }).timestamp, null);
});

test('completed customer activity retains the true instant, actor and Pakistan display', () => {
  const shared = ui();
  const instant = '2026-10-08T20:30:00Z';
  const item = {
    last_activity_description: 'Customer answered the call.',
    last_activity_type: 'Call',
    last_activity_by: 'Sales Agent',
    last_activity_at: instant,
    updated_at: instant
  };
  const details = shared.activityDetails(item);
  assert.equal(details.hasActivity, true);
  assert.equal(details.timestamp, Date.parse(instant));
  assert.match(details.time, /Oct 9, 2026/);
  assert.match(details.time, /1:30\s*AM/i);
  assert.match(shared.activity(item), /Customer answered the call\./);
  assert.match(shared.activity(item), /Sales Agent/);
  assert.match(shared.activity(item, { dateTimeOnly: true }), /datetime="2026-10-08T20:30:00\.000Z"/);
});

test('a later edit or reassignment cannot replace the recorded event instant', () => {
  const shared = ui();
  const item = {
    last_activity_description: 'Meeting complete',
    last_activity_type: 'Meeting',
    last_activity_by: 'Previous Owner',
    last_activity_at: '2026-10-08T12:00:00Z',
    updated_at: '2026-10-20T12:00:00Z',
    assigned_agent: 'New Owner'
  };
  assert.equal(shared.activityDetails(item).timestamp, Date.parse(item.last_activity_at));
  assert.equal(shared.activityDetails(item).actor, 'Previous Owner');
  assert.doesNotMatch(shared.activity(item), /Oct 20|New Owner/);
  delete item.last_activity_at;
  assert.equal(shared.activityDetails(item).hasActivity, true);
  assert.equal(shared.activityDetails(item).timestamp, null);
  assert.equal(shared.activity(item, { dateTimeOnly: true }), '-');
});

test('missing, date-only, unqualified or invalid event timestamps remain undisplayed', () => {
  const shared = ui();
  for (const last_activity_at of [undefined, null, '', 'wrong-date', '2026-10-08', '2026-10-08T12:00:00']) {
    const item = {
      last_activity_description: 'A genuine legacy remark',
      last_activity_at,
      updated_at: '2026-10-20T12:00:00Z'
    };
    assert.equal(shared.activityDetails(item).description, 'A genuine legacy remark');
    assert.equal(shared.activityDetails(item).timestamp, null);
    assert.equal(shared.activity(item, { dateTimeOnly: true }), '-');
    assert.doesNotMatch(shared.activity(item), /Invalid Date|Oct 20|<time/);
  }
});

test('a legacy description is shown without treating an uncorroborated generic date as activity', () => {
  const shared = ui();
  const item = {
    last_activity_description: 'A legacy activity remark',
    last_activity_at: '2026-10-20T12:00:00Z',
    updated_at: '2026-10-20T12:00:00Z'
  };
  assert.equal(shared.activityDetails(item).hasActivity, true);
  assert.equal(shared.activityDetails(item).description, item.last_activity_description);
  assert.equal(shared.activityDetails(item).time, '');
  assert.equal(shared.activity(item, { dateTimeOnly: true }), '-');
  const priorInstant = { ...item, last_activity_at: '2026-10-09T12:00:00Z' };
  assert.equal(shared.activityDetails(priorInstant).timestamp, Date.parse(priorInstant.last_activity_at));
});

test('scheduled task remarks do not become fabricated prior activity; real completion still displays', () => {
  const shared = ui();
  const scheduled = {
    due_date: '2026-10-21',
    lifecycle_status: 'Pending',
    notes: 'Arrange a future meeting',
    last_activity_description: 'Arrange a future meeting',
    last_activity_at: '2026-10-20T12:00:00Z',
    updated_at: '2026-10-20T12:00:00Z'
  };
  assert.equal(shared.activityDetails(scheduled).hasActivity, false);
  assert.equal(shared.activityDetails(scheduled).timestamp, null);
  const completed = {
    ...scheduled,
    lifecycle_status: 'Completed',
    completed_at: scheduled.last_activity_at,
    notes: 'Meeting actually completed',
    last_activity_description: 'Meeting actually completed'
  };
  assert.equal(shared.activityDetails(completed).hasActivity, true);
  assert.equal(shared.activityDetails(completed).timestamp, Date.parse(completed.completed_at));
  assert.match(shared.activity(completed), /Meeting actually completed/);
});

test('activity rendering escapes supplied strings and never mutates event or history data', () => {
  const shared = ui();
  const item = Object.freeze({
    last_activity_description: '<script>test</script>',
    last_activity_by: 'Name <one>',
    last_activity_at: '2026-10-08T12:00:00Z',
    history: Object.freeze([Object.freeze({ id: 'event-1', description: 'Saved historical event' })])
  });
  const before = JSON.stringify(item);
  const markup = shared.activity(item);
  assert.match(markup, /&lt;script&gt;test&lt;\/script&gt;/);
  assert.match(markup, /Name &lt;one&gt;/);
  assert.doesNotMatch(markup, /<script>/);
  shared.activity(item, { dateTimeOnly: true });
  assert.equal(JSON.stringify(item), before);
});

test('client and follow-up list cells consume the shared event evidence without client time fallback', () => {
  const customers = read('frontend/features/customers/customers-module.js');
  const followups = read('frontend/features/follow-ups/followups-module.js');
  assert.match(customers, /AureumFollowUpNoteUI\.activity\(customer\)/);
  assert.doesNotMatch(customers, /last_activity_at:\s*customer\.last_activity_at\s*\|\|\s*customer\.updated_at/);
  assert.match(followups, /AureumFollowUpNoteUI\.activityDetails\(item\)\.description/);
  assert.match(followups, /AureumFollowUpNoteUI\.activity\(item,\s*\{\s*dateTimeOnly:\s*true\s*\}\)/);
});
