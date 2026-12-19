const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzePhone, PHONE_STATUS, clientTypeForPhone, normalizePhoneEntries, sameSupportingIdentity } = require('../../../backend/phone-quality');

test('normalizes common Pakistani mobile formats to one comparison value', () => {
  for (const value of ['03214151453', '923214151453', '+92 321 4151453', '3214151453']) {
    const result = analyzePhone(value);
    assert.equal(result.status, PHONE_STATUS.VALID);
    assert.equal(result.normalizedPhone, '+923214151453');
  }
});

test('classifies oversized, incomplete, malformed, and missing phone values', () => {
  assert.equal(analyzePhone('+92 321 415145399').status, PHONE_STATUS.TOO_LONG);
  assert.equal(analyzePhone('0321415').status, PHONE_STATUS.INCOMPLETE);
  assert.equal(analyzePhone('phone: 03214151453').status, PHONE_STATUS.INVALID_FORMAT);
  assert.equal(analyzePhone('').status, PHONE_STATUS.MISSING);
});

test('retains valid international E.164-style contacts', () => {
  for (const value of ['+971 50 123 4567', '00971 50 123 4567', '971501234567']) {
    const result = analyzePhone(value);
    assert.equal(result.status, PHONE_STATUS.VALID);
    assert.equal(result.normalizedPhone, '+971501234567');
  }
});

test('classifies local, international, and missing client phone segments', () => {
  assert.equal(clientTypeForPhone('0300-1234567'), 'local');
  assert.equal(clientTypeForPhone('+92 300 1234567'), 'local');
  assert.equal(clientTypeForPhone('0092 300 1234567'), 'local');
  assert.equal(clientTypeForPhone('+971 50 123 4567'), 'international');
  assert.equal(clientTypeForPhone('+33 6 12 34 56 78'), 'international');
  assert.equal(clientTypeForPhone('+39 333 1234567'), 'international');
  assert.equal(clientTypeForPhone(''), 'unknown');
});

test('requires matching name or email as supporting duplicate identity', () => {
  assert.equal(sameSupportingIdentity({ full_name: 'Saif Rehman' }, { full_name: ' saif   rehman ' }), true);
  assert.equal(sameSupportingIdentity({ email: 'SAIF@example.test' }, { email: 'saif@example.test' }), true);
  assert.equal(sameSupportingIdentity({ full_name: 'Saif Rehman' }, { full_name: 'Another Person' }), false);
});

test('normalizes and deduplicates a five-number contact collection without losing roles', () => {
  const entries = normalizePhoneEntries({
    phoneNumbers: [
      { number: '0321 4151453', label: 'Primary', is_primary: true },
      { number: '+92 321 4151453', label: 'Duplicate local' },
      { number: '+971 50 123 4567', label: 'Dubai', is_whatsapp: true },
      { number: '+44 20 7946 0958', label: 'UK office' }
    ]
  });

  assert.equal(entries.length, 3);
  assert.deepEqual(entries.map(entry => entry.normalized_number), ['+923214151453', '+971501234567', '+442079460958']);
  assert.equal(entries.filter(entry => entry.is_primary).length, 1);
  assert.equal(entries[0].is_primary, true);
  assert.equal(entries[1].is_whatsapp, true);
  assert.equal(entries[1].country_code, 'AE');
  assert.equal(entries[2].country_code, 'GB');
});

test('multi-phone normalization enforces validation and the configured collection limit', () => {
  assert.throws(() => normalizePhoneEntries({ phoneNumbers: ['not-a-phone'] }), /unsupported characters/i);
  assert.throws(() => normalizePhoneEntries({
    phoneNumbers: ['+971501234501', '+971501234502', '+971501234503', '+971501234504', '+971501234505', '+971501234506']
  }), /no more than 5 phone numbers/i);
});
