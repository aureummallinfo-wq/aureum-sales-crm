const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeFollowUpSearch, followUpPhoneVariants, matchesFollowUpSearch } = require('../../../../backend/followup-search');

test('Follow-up search normalizes whitespace, case and phone formats', () => {
  assert.equal(normalizeFollowUpSearch('  Roof   Terrace  '), 'roof terrace');
  assert.deepEqual(followUpPhoneVariants('0311-5557788'), ['03115557788', '923115557788']);
  assert.ok(followUpPhoneVariants('0092 311 5557788').includes('03115557788'));
  assert.deepEqual(followUpPhoneVariants('Roof 3'), []);
  const row = { customer_name: 'Ahmed Khan', notes: 'Roof   terrace', last_activity_description: 'Requested floor plan' };
  const contact = { phone_numbers: [{ number: '+92 311 5557788' }] };
  assert.equal(matchesFollowUpSearch(row, '  AHMED   KHAN '), true);
  assert.equal(matchesFollowUpSearch(row, ' roof terrace '), true);
  assert.equal(matchesFollowUpSearch(row, 'requested floor'), true);
  assert.equal(matchesFollowUpSearch(row, '03115557788', contact), true);
  assert.equal(matchesFollowUpSearch(row, '5557788', contact), true);
  assert.equal(matchesFollowUpSearch(row, 'roof%terrace'), false);
  assert.equal(matchesFollowUpSearch(row, '999999999', contact), false);
});
