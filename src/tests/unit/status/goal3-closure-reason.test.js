const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const policy = require('../../../../frontend/shared/crm-status-tags');
const root = path.resolve(__dirname, '../../../..');
const window = { AureumCRMStatusTags: policy };
vm.runInNewContext(fs.readFileSync(path.join(root, 'frontend/features/follow-ups/utils/followup-note-ui.js'), 'utf8'), { window, document: {addEventListener(){}} });
const ui = window.AureumFollowUpNoteUI;

test('closure reasons follow actual terminal transitions, not every inactive status', () => {
  assert.equal(policy.isClosingStatus('Not Interested'), true);
  assert.equal(policy.isClosingStatus('Closed Won'), true);
  assert.equal(policy.isClosingStatus('Invalid'), false);
  assert.equal(policy.isClosingStatus('New'), false);
  assert.equal(policy.closingStatusFromTags(['Closed Won', 'Not Interested']), 'Not Interested');
  assert.equal(policy.closingStatusFromTags(['Closed Won']), 'Closed Won');
  assert.equal(policy.closingStatusFromTags(['Invalid', 'New']), '');
  assert.match(ui.closureReasonField('Invalid'), /hidden disabled/);
  assert.match(ui.closureReasonHintField('New'), /hidden/);
  assert.match(ui.closureReasonField('Closed Won'), /default: Closed Won/);
  assert.match(ui.closureReasonField('Not Interested'), /default: Not Interested/);
  assert.equal(ui.statusChangePayload({status:'New',closure_reason:'Old draft',priority:'High'}).closure_reason,undefined);
  assert.equal(ui.statusChangePayload({status:'Invalid',closure_reason:'Old draft'}).closure_reason,undefined);
  assert.equal(ui.statusChangePayload({status:'Closed Won',closure_reason:'  Confirmed  '}).closure_reason,'Confirmed');
  assert.equal(ui.statusChangePayload({status:'Not Interested',closure_reason:'  '}).closure_reason,undefined);
});

test('status selection resets stale text and toggles visible/disabled controls', () => {
  const input = { value: 'Old reason', hidden: false, disabled: false };
  const hint = { hidden: false, textContent: '' };
  const form = { querySelector: selector => selector === '[name="closure_reason"]' ? input : hint };
  ui.syncClosureReason(form,'New');
  assert.equal(input.value,''); assert.equal(input.hidden,true); assert.equal(input.disabled,true); assert.equal(hint.hidden,true);
  ui.syncClosureReason(form,'Closed Won');
  assert.equal(input.hidden,false); assert.equal(input.disabled,false); assert.match(input.placeholder,/Closed Won/); assert.equal(hint.hidden,false);
  input.value='Won draft'; ui.syncClosureReason(form,'Not Interested');
  assert.equal(input.value,''); assert.match(input.placeholder,/Not Interested/);
});
