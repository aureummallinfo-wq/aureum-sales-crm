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
  return {
    raw: String(raw ?? '').trim(),
    status,
    valid: status === PHONE_STATUS.VALID,
    normalizedPhone: normalizedPhone || null,
    comparisonDigits: normalizedPhone ? normalizedPhone.replace(/\D/g, '') : null,
    reason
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

module.exports = {
  PHONE_STATUS,
  analyzePhone,
  digitsOnly,
  clientTypeForPhone,
  normalizeIdentityName,
  normalizeIdentityEmail,
  sameSupportingIdentity
};
