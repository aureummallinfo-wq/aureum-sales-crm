const test = require('node:test');
const assert = require('node:assert/strict');
const geo = require('../../../frontend/shared/contact-geo');

test('country reference data stays curated, unique, immutable, and structurally valid', () => {
  assert.ok(geo.COUNTRY_CALLING_CODES.length >= 70 && geo.COUNTRY_CALLING_CODES.length <= 80);
  assert.equal(Object.isFrozen(geo.COUNTRY_CALLING_CODES), true);

  const isoCodes = new Set();
  const sharedCodes = new Map();
  for (const country of geo.COUNTRY_CALLING_CODES) {
    assert.match(country.iso2, /^[A-Z]{2}$/);
    assert.match(country.dialCode, /^\+[1-9]\d{0,2}$/);
    assert.ok(country.name.length >= 3);
    assert.equal(isoCodes.has(country.iso2), false, `duplicate ISO code ${country.iso2}`);
    isoCodes.add(country.iso2);
    const rows = sharedCodes.get(country.dialCode) || [];
    rows.push(country);
    sharedCodes.set(country.dialCode, rows);
  }

  for (const [dialCode, countries] of sharedCodes) {
    if (countries.length === 1) continue;
    assert.ok(countries.every(country => country.sharedGroup), `${dialCode} must be explicitly marked shared`);
    assert.equal(new Set(countries.map(country => country.sharedGroup)).size, 1);
  }
  assert.equal(geo.countryForIso2('pk').name, 'Pakistan');
  assert.equal(geo.countryForIso2('XX'), null);
});

test('detects explicit and 00-prefixed international numbers by calling code', () => {
  const uae = geo.detectCountryFromPhone('+971 50 123 4567');
  assert.deepEqual(
    { countryCode: uae.countryCode, name: uae.countryName, dialCode: uae.dialCode, e164: uae.e164, status: uae.status },
    { countryCode: 'AE', name: 'United Arab Emirates', dialCode: '+971', e164: '+971501234567', status: 'detected' }
  );

  const uk = geo.detectCountryFromPhone('0044 20 7946 0958');
  assert.equal(uk.countryCode, 'GB');
  assert.equal(uk.e164, '+442079460958');
  assert.equal(uk.inputFormat, 'international');
});

test('uses the longest reviewed calling-code match for three-digit country codes', () => {
  const finland = geo.detectCountryFromPhone('+358 40 123 4567');
  const uzbekistan = geo.detectCountryFromPhone('+998 90 123 4567');
  assert.equal(finland.dialCode, '+358');
  assert.equal(finland.countryCode, 'FI');
  assert.equal(uzbekistan.dialCode, '+998');
  assert.equal(uzbekistan.countryCode, 'UZ');
});

test('normalizes Pakistan-first national formats without changing the raw input', () => {
  const expected = '+923001234567';
  for (const phone of ['03001234567', '3001234567']) {
    const result = geo.detectCountryFromPhone(phone);
    assert.equal(result.raw, phone);
    assert.equal(result.e164, expected);
    assert.equal(result.countryCode, 'PK');
    assert.equal(result.status, 'defaulted');
    assert.equal(result.defaulted, true);
  }

  const explicit = geo.detectCountryFromPhone('0092 300 1234567');
  assert.equal(explicit.e164, expected);
  assert.equal(explicit.status, 'detected');
  assert.equal(explicit.defaulted, false);
});

test('supports reviewed bare international values and can disable that fallback', () => {
  const detected = geo.detectCountryFromPhone('971501234567');
  assert.equal(detected.countryCode, 'AE');
  assert.equal(detected.inputFormat, 'bare-international');

  const strict = geo.detectCountryFromPhone('971501234567', { allowBareInternational: false });
  assert.equal(strict.status, 'unknown');
  assert.equal(strict.countryCode, null);
  assert.equal(strict.e164, null);
});

test('reports shared +1 and +7 calling codes as ambiguous', () => {
  const nanp = geo.detectCountryFromPhone('+1 212 555 0123');
  assert.equal(nanp.status, 'ambiguous');
  assert.equal(nanp.countryCode, null);
  assert.deepEqual(nanp.candidates.map(candidate => candidate.iso2), ['CA', 'US']);

  const seven = geo.detectCountryFromPhone('+7 701 123 4567');
  assert.equal(seven.status, 'ambiguous');
  assert.equal(seven.countryCode, null);
  assert.deepEqual(seven.candidates.map(candidate => candidate.iso2), ['KZ', 'RU']);
});

test('declared country resolves a shared code and flags a genuine prefix conflict', () => {
  const resolvedShared = geo.resolveCountryForPhone('+1 212 555 0123', 'US');
  assert.equal(resolvedShared.countryCode, 'US');
  assert.equal(resolvedShared.resolution, 'declared');
  assert.equal(resolvedShared.conflict, false);
  assert.equal(resolvedShared.e164, '+12125550123');

  const conflict = geo.resolveCountryForPhone('+971 50 123 4567', 'PK');
  assert.equal(conflict.countryCode, 'PK');
  assert.equal(conflict.detectedCountry.iso2, 'AE');
  assert.equal(conflict.expectedDialCode, '+92');
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.e164, '+971501234567', 'a declaration must not rewrite the submitted phone');
});

test('preserves extensions and rejects missing, malformed, short, or unreviewed prefixes', () => {
  const extension = geo.detectCountryFromPhone('+44 20 7946 0958 ext 123');
  assert.equal(extension.extension, '123');
  assert.equal(extension.e164, '+442079460958');

  assert.equal(geo.detectCountryFromPhone('').status, 'missing');
  assert.equal(geo.detectCountryFromPhone('phone: 03001234567').status, 'invalid');
  assert.equal(geo.detectCountryFromPhone('+92 300').status, 'invalid');
  assert.equal(geo.detectCountryFromPhone('+599 1234567').status, 'unknown');
});

test('Pakistan city data remains canonical, alias-safe, and immutable', () => {
  assert.ok(geo.PAKISTAN_CITIES.length >= 70 && geo.PAKISTAN_CITIES.length <= 80);
  assert.equal(Object.isFrozen(geo.PAKISTAN_CITIES), true);

  const canonicalNames = new Set();
  const aliasOwners = new Map();
  for (const city of geo.PAKISTAN_CITIES) {
    assert.ok(city.name);
    assert.ok(city.province);
    assert.equal(Object.isFrozen(city), true);
    assert.equal(Object.isFrozen(city.aliases), true);
    assert.equal(canonicalNames.has(city.name), false, `duplicate city ${city.name}`);
    canonicalNames.add(city.name);
    for (const label of [city.name, ...city.aliases]) {
      const key = geo.normalizeLookupText(label);
      const owner = aliasOwners.get(key);
      assert.ok(!owner || owner === city.name, `city alias ${label} is shared by ${owner} and ${city.name}`);
      aliasOwners.set(key, city.name);
    }
  }
});

test('normalizes common Pakistan city abbreviations, historic names, and punctuation variants', () => {
  const cases = [
    [' lhr ', 'Lahore', 'Punjab'],
    ['PINDI', 'Rawalpindi', 'Punjab'],
    ['D.G. Khan', 'Dera Ghazi Khan', 'Punjab'],
    ['Shaheed Benazirabad', 'Nawabshah', 'Sindh'],
    ['Mirpur AJK', 'Mirpur', 'Azad Jammu and Kashmir'],
    ['Wah Cantt', 'Wah Cantonment', 'Punjab']
  ];
  for (const [input, canonical, province] of cases) {
    const result = geo.normalizeCity(input);
    assert.equal(result.canonical, canonical);
    assert.equal(result.province, province);
    assert.equal(result.matched, true);
  }
});

test('preserves unknown and international city text while exposing a stable lookup key', () => {
  const unknown = geo.normalizeCity('  New   Garden Town  ');
  assert.deepEqual(
    { raw: unknown.raw, canonical: unknown.canonical, key: unknown.key, matched: unknown.matched },
    { raw: 'New Garden Town', canonical: 'New Garden Town', key: 'new garden town', matched: false }
  );

  const international = geo.normalizeCity('  Dubai  ', { countryCode: 'AE' });
  assert.equal(international.canonical, 'Dubai');
  assert.equal(international.countryCode, 'AE');
  assert.equal(international.matched, false);
});

test('city suggestions match aliases, rank exact aliases first, and honor limits', () => {
  const pindi = geo.citySuggestions('pindi', 5);
  assert.equal(pindi[0].name, 'Rawalpindi');

  const mirpur = geo.citySuggestions('mirpur', 10).map(city => city.name);
  assert.ok(mirpur.includes('Mirpur'));
  assert.ok(mirpur.includes('Mirpur Khas'));
  assert.equal(geo.citySuggestions('', 7).length, 7);
});
