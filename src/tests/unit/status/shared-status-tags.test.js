const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const policy = require('../../../../frontend/shared/crm-status-tags');
const { notePlan } = require('../../../../backend/followup-workflow');
const root = path.resolve(__dirname, '../../../..');
const expected = ['New', 'Contacted', 'Qualified', 'Hot', 'Warm', 'Cold', 'Follow-up', 'Visit Scheduled', 'Visit Completed', 'Meeting Scheduled', 'Negotiation', 'Booking', 'Closed Won', 'No Response', 'Not Interested', 'Invalid'];
const expectedTags = ['New', 'Contacted', 'Qualified', 'Cold', 'Follow-up', 'Visit Scheduled', 'Negotiation', 'Closed Won', 'No Response', 'Not Interested', 'Invalid'];
const expectedTemperatures = ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold'];

test('lead, customer and report forms expose canonical statuses while Follow-ups use one temperature', () => {
  const window = {};
  const context = vm.createContext({ window, document: { addEventListener() {} } });
  for (const file of ['shared/crm-status-tags.js', 'features/leads/constants/lead-statuses.js', 'features/leads/constants/lead-sources.js', 'features/customers/constants/customer-options.js', 'features/reports/constants/report-canonical-enums.js', 'features/follow-ups/constants/followup-options.js', 'features/follow-ups/utils/followup-note-ui.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'frontend', file), 'utf8'), context);
  }
  for (const values of [policy.values, window.AureumLeadConstants.statuses, window.AureumCustomerConstants.statuses, window.AureumReportEnums.leadStatuses, window.AureumReportEnums.customerStatuses]) assert.deepEqual(Array.from(values), expected);
  for (const values of [policy.tagValues, window.AureumLeadConstants.tags, window.AureumCustomerConstants.tags]) assert.deepEqual(Array.from(values), expectedTags);
  const form = window.AureumFollowUpNoteUI.scheduleFields({ temperature: 'Hot' });
  assert.match(form, /followup-status-tag-label">Lead temperature/);
  assert.doesNotMatch(form, /name="followup_tag"|data-followup-status-tag=/, 'lifecycle status tags stay outside the Task Centre editor');
  assert.match(form, /name="temperature" value="Hot"/);
  assert.deepEqual([...form.matchAll(/data-followup-temperature="([^"]+)"/g)].map(match => match[1]), expectedTemperatures);
  assert.match(form, /aria-checked="true"[^>]*data-followup-temperature="Hot"/);
});

test('workflow validates status tags and replaces a previous status without erasing historical labels', () => {
  for (const tag of expectedTags.filter(tag => tag !== 'New')) assert.equal(notePlan({ followup_tag: tag, next_followup_days: 'none' }).tag, tag);
  for (const tag of ['New', 'Active']) assert.equal(notePlan({ followup_tag: tag, next_followup_days: 'none' }).tag, undefined, 'reserved legacy New is automatically ignored');
  for (const tag of ['Hot', 'Warm', 'Visit Completed', 'Meeting Scheduled', 'Booking', 'Closed Lost']) assert.throws(() => notePlan({ followup_tag: tag }), /valid CRM status tag/);
  for (const tag of ['VIP', 'Interested', 'Follow-up Needed', '<invalid>']) assert.throws(() => notePlan({ followup_tag: tag }), /valid CRM status tag/);
  assert.deepEqual(policy.withStatus(['Imported Lead', 'Hot', 'VIP'], 'Negotiation'), ['Imported Lead', 'Hot', 'VIP', 'Negotiation']);
  assert.deepEqual(policy.withStatus(['Imported Lead', 'New'], ['Qualified', 'Follow-up', 'Visit Scheduled']), ['Imported Lead', 'Qualified', 'Follow-up', 'Visit Scheduled']);
  assert.deepEqual(notePlan({ followup_tag: ['Qualified', 'Follow-up'], next_followup_days: 'none' }).tags, ['Qualified', 'Follow-up']);
  assert.equal(policy.normalize('Closed Lost'), 'Not Interested');
  assert.equal(policy.normalize('Booking'), 'Booking');
  assert.equal(policy.normalize('Active'), 'New');
  assert.equal(policy.isTerminal('Closed Won', []), true);
  assert.equal(policy.isTerminal('Not Interested', []), true);
  assert.equal(policy.isTerminal('New', ['Closed Lost']), true);
  assert.equal(policy.isTerminal('New', ['Hot']), false);
});
