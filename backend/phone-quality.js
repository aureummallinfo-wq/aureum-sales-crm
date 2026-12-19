const contactGeo = require('../frontend/shared/contact-geo');

const PHONE_STATUS = Object.freeze({
  VALID: 'valid',
  MISSING: 'missing',
  INCOMPLETE: 'incomplete',
  TOO_LONG: 'too_long',
  INVALID_FORMAT: 'invalid_format'
});

function withoutExtension(value) {
  return String(value ?? '')
    .trim()
    .replace(/^=/, '')
    .replace(/\.00$/, '')
    .replace(/\s*(?:x|ext\.?|extension)\s*\d+$/i, '')
    .trim();
}

function digitsOnly(value) {
  return withoutExtension(value).replace(/\D/g, '');
}

// Aureum's lead intake is Pakistan-first. Keep missing numbers separate so
// they are never silently mixed into either client segment.
function clientTypeForPhone(value) {
  const raw = withoutExtension(value);
  const explicitInternational = raw.startsWith('+') || /^00/.test(raw);
  let digits = digitsOnly(raw);
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!digits) return 'unknown';
  if (digits.startsWith('92') || digits.startsWith('0')) return 'local';
  // A bare Pakistani mobile number is commonly submitted without +92. Do
  // not apply that fallback to explicitly international numbers such as
  // +33..., +39..., or +346..., which also begin with the digit 3.
  if (!explicitInternational && /^3\d{9}$/.test(digits)) return 'local';
  return 'international';
}

function result(raw, status, normalizedPhone, reason) {
  const detection = normalizedPhone ? contactGeo.detectCountryFromPhone(normalizedPhone) : null;
  return {
    raw: String(raw ?? '').trim(),
    status,
    valid: status === PHONE_STATUS.VALID,
    normalizedPhone: normalizedPhone || null,
    comparisonDigits: normalizedPhone ? normalizedPhone.replace(/\D/g, '') : null,
    reason,
    countryCode: detection?.countryCode || null,
    countryName: detection?.countryName || null,
    dialCode: detection?.dialCode || null,
    countryCandidates: detection?.candidates || [],
    countryAmbiguous: Boolean(detection?.ambiguous),
    extension: contactGeo.parsePhoneInput(raw).extension || null
  };
}

function analyzePhone(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return result(raw, PHONE_STATUS.MISSING, null, 'Phone number was not provided.');

  const base = withoutExtension(raw);
  if (!base || !/^[+0-9().\-\s]+$/.test(base)) {
    return result(raw, PHONE_STATUS.INVALID_FORMAT, null, 'Phone number contains unsupported characters.');
  }

  let digits = digitsOnly(base);
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!digits) return result(raw, PHONE_STATUS.INVALID_FORMAT, null, 'Phone number does not contain digits.');

  const pakistanLocalMobile = digits.startsWith('03');
  const pakistanBareMobile = !base.startsWith('+') && digits.startsWith('3');
  const pakistanInternationalMobile = digits.startsWith('923');

  if (digits.length > 15 || (pakistanLocalMobile && digits.length > 11) || (pakistanInternationalMobile && digits.length > 12) || (pakistanBareMobile && digits.length > 10)) {
    return result(raw, PHONE_STATUS.TOO_LONG, null, 'Phone number contains more digits than the supported format.');
  }

  if (digits.length < 7 || (pakistanLocalMobile && digits.length < 11) || (pakistanInternationalMobile && digits.length < 12) || (pakistanBareMobile && digits.length < 10)) {
    return result(raw, PHONE_STATUS.INCOMPLETE, null, 'Phone number is incomplete.');
  }

  if (/^03\d{9}$/.test(digits)) return result(raw, PHONE_STATUS.VALID, `+92${digits.slice(1)}`, 'Valid Pakistani mobile number.');
  if (/^3\d{9}$/.test(digits)) return result(raw, PHONE_STATUS.VALID, `+92${digits}`, 'Valid Pakistani mobile number.');
  if (/^923\d{9}$/.test(digits)) return result(raw, PHONE_STATUS.VALID, `+${digits}`, 'Valid Pakistani mobile number.');

  // Preserve valid E.164-style international contacts. A national number with
  // a leading zero is treated as Pakistani because Aureum's lead intake is
  // Pakistan-first; this also covers common landline submissions.
  if (/^0\d{8,10}$/.test(digits)) return result(raw, PHONE_STATUS.VALID, `+92${digits.slice(1)}`, 'Valid Pakistani national number.');
  if (/^[1-9]\d{6,14}$/.test(digits)) return result(raw, PHONE_STATUS.VALID, `+${digits}`, 'Valid international phone number.');

  return result(raw, PHONE_STATUS.INVALID_FORMAT, null, 'Phone number does not match a supported local or international format.');
}

function normalizeIdentityName(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeIdentityEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function sameSupportingIdentity(left = {}, right = {}) {
  const leftName = normalizeIdentityName(left.full_name || left.fullName);
  const rightName = normalizeIdentityName(right.full_name || right.fullName);
  const leftEmail = normalizeIdentityEmail(left.email);
  const rightEmail = normalizeIdentityEmail(right.email);
  return Boolean((leftName && rightName && leftName === rightName) || (leftEmail && rightEmail && leftEmail === rightEmail));
}

function normalizePhoneEntries({ phoneNumbers, phone, whatsappNumber, maxEntries = 5 } = {}) {
  const source = Array.isArray(phoneNumbers) ? phoneNumbers : [];
  const candidates = source.map((entry, index) => typeof entry === 'string'
    ? { number: entry, label: index ? 'Alternate' : 'Primary' }
    : { ...entry, number: entry?.number ?? entry?.phone ?? entry?.value ?? entry?.raw ?? '' });
  if (phone) candidates.push({ number: phone, label: 'Primary', is_primary: true });
  if (whatsappNumber) candidates.push({ number: whatsappNumber, label: 'WhatsApp', is_whatsapp: true });

  const byNumber = new Map();
  for (const candidate of candidates) {
    const raw = String(candidate.number || '').trim();
    if (!raw) continue;
    const analysis = analyzePhone(raw);
    if (!analysis.valid) throw new Error(analysis.reason || 'Enter a valid phone number.');
    const declaredCountry = candidate.country_code || candidate.countryCode || '';
    const geo = contactGeo.resolveCountryForPhone(analysis.normalizedPhone, declaredCountry);
    const key = analysis.normalizedPhone;
    const existing = byNumber.get(key);
    const next = {
      number: raw,
      normalized_number: analysis.normalizedPhone,
      label: String(candidate.label || candidate.type || 'Alternate').trim().slice(0, 40) || 'Alternate',
      is_primary: Boolean(candidate.is_primary ?? candidate.isPrimary),
      is_whatsapp: Boolean(candidate.is_whatsapp ?? candidate.isWhatsapp),
      country_code: geo.countryCode || null,
      country_name: geo.countryName || null,
      dial_code: geo.dialCode || null,
      extension: analysis.extension || null,
      country_ambiguous: Boolean(geo.ambiguous),
      country_conflict: Boolean(geo.conflict)
    };
    if (existing) {
      existing.is_primary ||= next.is_primary;
      existing.is_whatsapp ||= next.is_whatsapp;
      if (existing.label === 'Alternate' && next.label !== 'Alternate') existing.label = next.label;
    } else byNumber.set(key, next);
  }
  const entries = [...byNumber.values()];
  if (entries.length > Math.max(1, Number(maxEntries) || 5)) throw new Error(`Add no more than ${Math.max(1, Number(maxEntries) || 5)} phone numbers.`);
  if (!entries.length) return [];
  const requestedPrimary = entries.findIndex(entry => entry.is_primary);
  const primaryIndex = requestedPrimary >= 0 ? requestedPrimary : 0;
  entries.forEach((entry, index) => { entry.is_primary = index === primaryIndex; entry.sort_order = index; });
  return entries;
}

module.exports = {
  PHONE_STATUS,
  analyzePhone,
  digitsOnly,
  clientTypeForPhone,
  normalizePhoneEntries,
  normalizeIdentityName,
  normalizeIdentityEmail,
  sameSupportingIdentity
};
