(function initializeAureumContactGeo(root, factory) {
  const data = typeof module === 'object' && module.exports
    ? require('./contact-geo-data')
    : root?.AureumContactGeoData;
  const api = factory(data);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AureumContactGeo = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createAureumContactGeo(data) {
  'use strict';

  if (!data?.COUNTRY_CALLING_CODES || !data?.PAKISTAN_CITIES) {
    throw new Error('AureumContactGeoData must be loaded before AureumContactGeo.');
  }

  const countryRows = data.COUNTRY_CALLING_CODES;
  const cityRows = data.PAKISTAN_CITIES;

  function normalizeLookupText(value) {
    return String(value ?? '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/&/g, ' and ')
      .replace(/[^a-zA-Z0-9]+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  }

  function compactRawText(value) {
    return String(value ?? '').trim().replace(/\s+/g, ' ');
  }

  const countryByIso2 = new Map(countryRows.map(country => [country.iso2, country]));
  const countriesByCallingDigits = new Map();
  for (const country of countryRows) {
    const digits = country.dialCode.replace(/\D/g, '');
    const matches = countriesByCallingDigits.get(digits) || [];
    matches.push(country);
    countriesByCallingDigits.set(digits, matches);
  }
  const callingCodeDigits = Object.freeze([...countriesByCallingDigits.keys()].sort((left, right) => right.length - left.length || left.localeCompare(right)));

  const cityAliasIndex = new Map();
  for (const city of cityRows) {
    for (const value of [city.name, ...(city.aliases || [])]) {
      const key = normalizeLookupText(value);
      if (key && !cityAliasIndex.has(key)) cityAliasIndex.set(key, city);
    }
  }

  function countryForIso2(value) {
    return countryByIso2.get(String(value || '').trim().toUpperCase()) || null;
  }

  function parsePhoneInput(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return { raw, base: '', digits: '', extension: '', explicitInternational: false, validCharacters: true };

    const withoutSpreadsheetPrefix = raw.replace(/^=/, '').replace(/^p:/i, '').replace(/\.00$/, '').trim();
    const extensionMatch = withoutSpreadsheetPrefix.match(/\s*(?:x|ext\.?|extension)\s*(\d+)\s*$/i);
    const extension = extensionMatch?.[1] || '';
    const base = extensionMatch ? withoutSpreadsheetPrefix.slice(0, extensionMatch.index).trim() : withoutSpreadsheetPrefix;
    const explicitInternational = base.startsWith('+') || /^00/.test(base);
    const validCharacters = /^[+0-9().\-\s]+$/.test(base);
    let digits = base.replace(/\D/g, '');
    if (/^00/.test(base)) digits = digits.slice(2);
    return { raw, base, digits, extension, explicitInternational, validCharacters };
  }

  function matchCallingCode(digits) {
    const callingDigits = callingCodeDigits.find(code => digits.startsWith(code));
    if (!callingDigits) return null;
    const countries = countriesByCallingDigits.get(callingDigits) || [];
    return {
      callingDigits,
      dialCode: `+${callingDigits}`,
      countries,
      subscriberDigits: digits.slice(callingDigits.length)
    };
  }

  function countryCandidate(country) {
    return { iso2: country.iso2, name: country.name, dialCode: country.dialCode };
  }

  function emptyDetection(parsed, status, inputFormat = 'unknown') {
    return {
      raw: parsed.raw,
      digits: parsed.digits,
      extension: parsed.extension || null,
      e164: null,
      dialCode: null,
      countryCode: null,
      countryName: null,
      candidates: [],
      status,
      inputFormat,
      ambiguous: false,
      defaulted: false
    };
  }

  function detectedResult(parsed, match, { status = 'detected', inputFormat = 'international', e164Digits = parsed.digits } = {}) {
    const candidates = match.countries.map(countryCandidate);
    const unique = candidates.length === 1 ? candidates[0] : null;
    const ambiguous = candidates.length > 1;
    return {
      raw: parsed.raw,
      digits: e164Digits,
      extension: parsed.extension || null,
      e164: `+${e164Digits}`,
      dialCode: match.dialCode,
      countryCode: unique?.iso2 || null,
      countryName: unique?.name || null,
      candidates,
      status: ambiguous ? 'ambiguous' : status,
      inputFormat,
      ambiguous,
      defaulted: status === 'defaulted'
    };
  }

  function detectCountryFromPhone(value, options = {}) {
    const parsed = parsePhoneInput(value);
    if (!parsed.raw) return emptyDetection(parsed, 'missing');
    if (!parsed.validCharacters || !parsed.digits) return emptyDetection(parsed, 'invalid');
    if (parsed.digits.length < 7 || parsed.digits.length > 15) return emptyDetection(parsed, 'invalid');

    const defaultCountryCode = String(options.defaultCountryCode || 'PK').trim().toUpperCase();
    const defaultCountry = countryForIso2(defaultCountryCode);

    // Pakistan-first national intake. A leading zero or a bare ten-digit
    // mobile is local only when the configured default country is Pakistan.
    if (!parsed.explicitInternational && defaultCountryCode === 'PK') {
      let e164Digits = '';
      if (/^03\d{9}$/.test(parsed.digits)) e164Digits = `92${parsed.digits.slice(1)}`;
      else if (/^3\d{9}$/.test(parsed.digits)) e164Digits = `92${parsed.digits}`;
      else if (/^0\d{8,10}$/.test(parsed.digits)) e164Digits = `92${parsed.digits.slice(1)}`;
      if (e164Digits && defaultCountry) {
        return detectedResult(parsed, {
          dialCode: defaultCountry.dialCode,
          countries: [defaultCountry]
        }, { status: 'defaulted', inputFormat: 'national', e164Digits });
      }
    }

    if (!parsed.explicitInternational && options.allowBareInternational === false) {
      return emptyDetection(parsed, 'unknown', 'national');
    }

    const match = matchCallingCode(parsed.digits);
    if (!match || match.subscriberDigits.length < 4) {
      return emptyDetection(parsed, 'unknown', parsed.explicitInternational ? 'international' : 'bare-international');
    }
    return detectedResult(parsed, match, {
      status: 'detected',
      inputFormat: parsed.explicitInternational ? 'international' : 'bare-international'
    });
  }

  function resolveCountryForPhone(value, declaredCountryCode, options = {}) {
    const detection = detectCountryFromPhone(value, options);
    const declared = countryForIso2(declaredCountryCode);
    const detectedCountry = detection.countryCode ? countryForIso2(detection.countryCode) : null;
    if (!String(declaredCountryCode || '').trim()) {
      return { ...detection, declaredCountry: null, detectedCountry, conflict: false, resolution: detection.status };
    }
    if (!declared) {
      return { ...detection, declaredCountry: null, detectedCountry, conflict: false, resolution: 'invalid-declaration' };
    }

    const candidateCodes = new Set(detection.candidates.map(candidate => candidate.iso2));
    const conflict = Boolean(detection.dialCode && !candidateCodes.has(declared.iso2));
    return {
      ...detection,
      detectedCountry,
      declaredCountry: declared,
      countryCode: declared.iso2,
      countryName: declared.name,
      conflict,
      resolution: 'declared',
      expectedDialCode: declared.dialCode
    };
  }

  function findPakistanCity(value) {
    return cityAliasIndex.get(normalizeLookupText(value)) || null;
  }

  function normalizeCity(value, options = {}) {
    const raw = compactRawText(value);
    const key = normalizeLookupText(raw);
    const countryCode = String(options.countryCode || 'PK').trim().toUpperCase();
    if (!raw) return { raw, key, canonical: '', countryCode, province: null, matched: false };
    if (countryCode !== 'PK') return { raw, key, canonical: raw, countryCode, province: null, matched: false };
    const match = cityAliasIndex.get(key) || null;
    return {
      raw,
      key,
      canonical: match?.name || raw,
      countryCode,
      province: match?.province || null,
      matched: Boolean(match)
    };
  }

  function citySuggestions(query = '', limit = 20) {
    const search = normalizeLookupText(query);
    const cap = Math.max(1, Math.min(100, Number(limit) || 20));
    const rows = cityRows.map(city => {
      const keys = [city.name, ...(city.aliases || [])].map(normalizeLookupText);
      const exact = search && keys.includes(search);
      const prefix = search && keys.some(key => key.startsWith(search));
      const contains = !search || keys.some(key => key.includes(search));
      return { city, rank: exact ? 0 : prefix ? 1 : contains ? 2 : 3 };
    }).filter(item => item.rank < 3)
      .sort((left, right) => left.rank - right.rank || left.city.name.localeCompare(right.city.name))
      .slice(0, cap)
      .map(item => item.city);
    return rows;
  }

  return Object.freeze({
    COUNTRY_CALLING_CODES: countryRows,
    PAKISTAN_CITIES: cityRows,
    countryForIso2,
    detectCountryFromPhone,
    findPakistanCity,
    normalizeCity,
    normalizeLookupText,
    parsePhoneInput,
    resolveCountryForPhone,
    citySuggestions,
    version: data.version
  });
});
