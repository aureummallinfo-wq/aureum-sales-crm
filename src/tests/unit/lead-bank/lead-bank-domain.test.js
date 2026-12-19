const test = require('node:test');
const assert = require('node:assert/strict');
const {
  QA_STATUS,
  PHONE_STATUS,
  normalizeMembershipNo,
  normalizeBankPhone,
  normalizeLeadBankRow,
  prepareLeadBankImport,
  maskPhone
} = require('../../../../backend/lead-bank-domain');

test('Lead Bank membership numbers preserve letter suffixes and normalize spaces', () => {
  assert.equal(normalizeMembershipNo(' s-1237a '), 'S-1237A');
});

test('Lead Bank phone normalization accepts Pakistan mobile variants deterministically', () => {
  for (const value of ['03001234567', '3001234567', '923001234567', '+923001234567', '00923001234567']) {
    const result = normalizeBankPhone(value, 'mobile');
    assert.equal(result.status, PHONE_STATUS.VALID);
    assert.equal(result.normalizedE164, '+923001234567');
    assert.equal(result.searchable, true);
  }
});

test('Lead Bank phone normalization does not search placeholders, scientific notation, or legacy short landlines', () => {
  assert.equal(normalizeBankPhone('0').status, PHONE_STATUS.MISSING);
  assert.equal(normalizeBankPhone('4.47738E+11').status, PHONE_STATUS.SCIENTIFIC);
  assert.equal(normalizeBankPhone('5728407').status, PHONE_STATUS.AMBIGUOUS);
  assert.equal(normalizeBankPhone('5728407').searchable, false);
});

test('Lead Bank row keeps raw source data and selects a safe mobile primary', () => {
  const row = normalizeLeadBankRow({
    'Membership No': 'S-1',
    Name: 'MR. TEST MEMBER',
    Address: '111-E, DHA, LAHORE',
    'Society / Area': 'DHA Lahore',
    Phone: '5728407',
    Mobile: '0300-1234567',
    'Plot No': '108-H'
  }, 1);
  assert.equal(row.qaStatus, QA_STATUS.READY);
  assert.equal(row.membershipNo, 'S-1');
  assert.equal(row.rawRow.Phone, '5728407');
  assert.equal(row.phones.find(phone => phone.sourceField === 'mobile').isPrimary, true);
  assert.equal(row.phones.find(phone => phone.sourceField === 'phone').searchable, false);
});

test('Lead Bank row is quarantined when there is no safely searchable phone', () => {
  const row = normalizeLeadBankRow({ 'Membership No': 'S-2', Name: 'Legacy', Phone: '5728407', Mobile: '0' }, 2);
  assert.equal(row.qaStatus, QA_STATUS.REVIEW);
  assert.ok(row.qaNotes.some(note => /No safely searchable phone/.test(note)));
});

test('Lead Bank preview detects duplicate memberships and shared valid phones without merging people', () => {
  const preview = prepareLeadBankImport([
    { 'Membership No': 'S-10', Name: 'A', Mobile: '03001234567' },
    { 'Membership No': 'S-11', Name: 'B', Mobile: '+923001234567' },
    { 'Membership No': 'S-11', Name: 'B duplicate', Mobile: '03211234567' }
  ]);
  assert.equal(preview.summary.total, 3);
  assert.equal(preview.summary.duplicate, 2);
  assert.deepEqual(preview.rows[0].sharedPhoneMatches, ['+923001234567']);
  assert.deepEqual(preview.rows[1].sharedPhoneMatches, ['+923001234567']);
});

test('Lead Bank phone masking reveals only the final four digits', () => {
  assert.equal(maskPhone('+923001234567'), '*** *** 4567');
});
