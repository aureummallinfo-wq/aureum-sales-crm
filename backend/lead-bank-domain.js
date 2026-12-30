const crypto = require('node:crypto');
const { analyzePhone } = require('./phone-quality');
const { JAECOO_KEY } = require('./society-source-rules');

const MEMBERSHIP_PATTERN = /^[A-Z]{1,12}-\d+[A-Z]?$/;
const QA_STATUS = Object.freeze({ READY: 'ready', REVIEW: 'review', DUPLICATE: 'duplicate', REJECTED: 'rejected' });
const PHONE_STATUS = Object.freeze({ VALID: 'valid', AMBIGUOUS: 'ambiguous', SCIENTIFIC: 'scientific', MISSING: 'missing', INVALID: 'invalid' });

function safeText(value, maxLength = 5000) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLength);
}
function sha256(value) { return crypto.createHash('sha256').update(String(value ?? '')).digest('hex'); }
function normalizeMembershipNo(value) { return safeText(value, 64).toUpperCase().replace(/\s+/g, ''); }
function validMembershipNo(value) { return MEMBERSHIP_PATTERN.test(normalizeMembershipNo(value)); }
function zeroPlaceholder(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return Boolean(digits) && /^0+$/.test(digits);
}
function scientificNotation(value) { return /^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(safeText(value, 80)); }

function normalizeBankPhone(value, sourceField = 'other') {
  const rawNumber = safeText(value, 80);
  const source = ['phone', 'phone_office', 'mobile', 'other'].includes(sourceField) ? sourceField : 'other';
  if (!rawNumber || zeroPlaceholder(rawNumber)) {
    return { sourceField: source, rawNumber, normalizedE164: null, status: PHONE_STATUS.MISSING, searchable: false, reason: 'Missing or zero placeholder.' };
  }
  if (scientificNotation(rawNumber)) {
    return { sourceField: source, rawNumber, normalizedE164: null, status: PHONE_STATUS.SCIENTIFIC, searchable: false, reason: 'Scientific notation requires source review.' };
  }

  const digits = rawNumber.replace(/\D/g, '');
  const explicitInternational = /^\+|^00/.test(rawNumber);
  if (!explicitInternational && /^\d{7,8}$/.test(digits)) {
    return { sourceField: source, rawNumber, normalizedE164: null, status: PHONE_STATUS.AMBIGUOUS, searchable: false, reason: 'Legacy local number has no reliable area/country context.' };
  }

  const analysis = analyzePhone(rawNumber);
  if (!analysis.valid) {
    return { sourceField: source, rawNumber, normalizedE164: null, status: PHONE_STATUS.INVALID, searchable: false, reason: analysis.reason || 'Invalid phone number.' };
  }
  return { sourceField: source, rawNumber, normalizedE164: analysis.normalizedPhone, status: PHONE_STATUS.VALID, searchable: true, reason: analysis.reason || 'Valid phone number.' };
}

function valueFrom(row, keys) {
  for (const key of keys) if (row && row[key] !== undefined && row[key] !== null && String(row[key]).trim() !== '') return row[key];
  return '';
}

function normalizeLeadBankRow(row = {}, sourceRowNumber = 0, { phoneNormalizer = normalizeBankPhone } = {}) {
  const membershipNo = normalizeMembershipNo(valueFrom(row, ['Membership No', 'MemberShip No', 'membership_no', 'membership', 'Membership']));
  const fullName = safeText(valueFrom(row, ['Name', 'name', 'full_name']), 240);
  const address = safeText(valueFrom(row, ['Address', 'address']), 5000);
  const societyArea = safeText(valueFrom(row, ['Society / Area', 'Society/Area', 'society_area', 'society']), 240) || null;
  const plotNo = safeText(valueFrom(row, ['Plot No', 'Plot No.', 'plot_no', 'plot']), 120) || null;
  const sourcePageValue = valueFrom(row, ['Source Page', 'source_page']);
  const sourcePage = /^\d+$/.test(String(sourcePageValue).trim()) ? Number(sourcePageValue) : null;
  const phones = [
    phoneNormalizer(valueFrom(row, ['Phone', 'phone']), 'phone'),
    phoneNormalizer(valueFrom(row, ['Phone office', 'Phone Office', 'phone_office']), 'phone_office'),
    phoneNormalizer(valueFrom(row, ['Mobile', 'mobile']), 'mobile')
  ];
  const issues = [];
  let qaStatus = QA_STATUS.READY;

  if (!membershipNo || !fullName) {
    qaStatus = QA_STATUS.REJECTED;
    if (!membershipNo) issues.push('Missing membership number.');
    if (!fullName) issues.push('Missing member name.');
  } else if (!validMembershipNo(membershipNo)) {
    qaStatus = QA_STATUS.REVIEW;
    issues.push('Membership number format requires review.');
  }

  const searchablePhones = phones.filter(phone => phone.searchable);
  const problematicPhones = phones.filter(phone => [PHONE_STATUS.SCIENTIFIC, PHONE_STATUS.INVALID].includes(phone.status));
  if (qaStatus !== QA_STATUS.REJECTED && !searchablePhones.length) {
    qaStatus = QA_STATUS.REVIEW;
    issues.push('No safely searchable phone is available.');
  }
  if (qaStatus === QA_STATUS.READY && problematicPhones.length) {
    qaStatus = QA_STATUS.REVIEW;
    issues.push('One or more phone values require source review.');
  }

  if (searchablePhones.length) {
    const preferred = searchablePhones.find(phone => phone.sourceField === 'mobile')
      || searchablePhones.find(phone => phone.sourceField === 'phone')
      || searchablePhones[0];
    phones.forEach(phone => { phone.isPrimary = phone === preferred; });
  } else phones.forEach(phone => { phone.isPrimary = false; });

  const canonical = { membershipNo, fullName, address, societyArea, plotNo, sourcePage, sourceRowNumber: Number(sourceRowNumber) || null };
  return {
    ...canonical,
    sourceRowHash: sha256(JSON.stringify({ ...canonical, phones: phones.map(({ sourceField, rawNumber }) => ({ sourceField, rawNumber })) })),
    qaStatus,
    qaNotes: issues,
    phones,
    rawRow: { ...row }
  };
}

// A non-society customer register: validate only PK mobiles in the
// explicit Jaecoo import, retain every raw value, never infer locations.
function normalizeJaecooPhone(value, sourceField = 'mobile') {
  const base = normalizeBankPhone(value, sourceField);
  if (base.status === PHONE_STATUS.MISSING || base.status === PHONE_STATUS.SCIENTIFIC) return base;
  const compact = base.rawNumber.replace(/[\s().-]/g, '');
  const match = compact.match(/^(?:\+92|0092|92|0)?(3\d{9})$/);
  if (!match) return { ...base, normalizedE164: null, status: PHONE_STATUS.INVALID, searchable: false, reason: 'Jaecoo contact requires verification as a Pakistan mobile number.' };
  return { ...base, normalizedE164: '+92' + match[1], status: PHONE_STATUS.VALID, searchable: true, reason: 'Pakistan mobile number.' };
}

function normalizeJaecooRow(row, index) {
  const headers = Object.fromEntries(Object.entries(row || {}).map(([key, value]) => [key.trim().toLowerCase().replace(/[^a-z0-9]/g, ''), value]));
  const sourceRowNumber = Number(row?.__row_number) || index + 1;
  const serial = String(headers.sr ?? '').trim();
  // This is a single named register with a stable serial namespace. Do not
  // generate identifiers from physical row position or guess missing names.
  if (!/^[0-9]+$/.test(serial) || !Number.isSafeInteger(Number(serial)) || Number(serial) < 1) {
    throw new Error('Jaecoo row ' + sourceRowNumber + ' needs a positive, stable Sr.');
  }
  const name = safeText(headers.customer, 240);
  if (!name) throw new Error('Jaecoo row ' + sourceRowNumber + ' needs a Customer name.');
  const mapped = normalizeLeadBankRow({
    'Membership No': 'JAECOO-' + Number(serial),
    Name: name,
    Mobile: headers.contactno ?? ''
  }, sourceRowNumber, { phoneNormalizer: normalizeJaecooPhone });
  mapped.rawRow = { ...row };
  return mapped;
}

function summarizeLeadBankRows(rows) {
  const summary = { total: rows.length, ready: 0, review: 0, duplicate: 0, rejected: 0 };
  for (const row of rows) summary[row.qaStatus] += 1;
  return summary;
}

function prepareLeadBankImport(rows = [], { sourceTagKey = '' } = {}) {
  if (!Array.isArray(rows)) throw new TypeError('Lead Bank rows must be an array.');
  const isJaecoo = sourceTagKey === JAECOO_KEY;
  const normalized = rows.map((row, index) => isJaecoo ? normalizeJaecooRow(row, index) : normalizeLeadBankRow(row, index + 1));
  const membershipCounts = new Map();
  for (const row of normalized) membershipCounts.set(row.membershipNo, (membershipCounts.get(row.membershipNo) || 0) + 1);

  for (const row of normalized) {
    if (row.membershipNo && membershipCounts.get(row.membershipNo) > 1 && row.qaStatus !== QA_STATUS.REJECTED) {
      row.qaStatus = QA_STATUS.DUPLICATE;
      if (!row.qaNotes.includes('Duplicate membership number in this import.')) row.qaNotes.push('Duplicate membership number in this import.');
    }
  }

  const phoneOwners = new Map();
  for (const row of normalized) for (const phone of row.phones) if (phone.searchable) {
    const owners = phoneOwners.get(phone.normalizedE164) || new Set();
    owners.add(row.membershipNo);
    phoneOwners.set(phone.normalizedE164, owners);
  }
  for (const row of normalized) {
    const shared = [...new Set(row.phones.filter(phone => phone.searchable && (phoneOwners.get(phone.normalizedE164)?.size || 0) > 1).map(phone => phone.normalizedE164))];
    row.sharedPhoneMatches = shared;
    if (isJaecoo && shared.length) {
      if (row.qaStatus === QA_STATUS.READY) row.qaStatus = QA_STATUS.REVIEW;
      row.qaNotes.push('Phone is shared by multiple records in this Jaecoo import; verify identity before assignment.');
    }
  }

  return { rows: normalized, summary: summarizeLeadBankRows(normalized) };
}

function maskPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  const tail = digits.slice(-4);
  return `*** *** ${tail}`;
}

module.exports = {
  QA_STATUS,
  PHONE_STATUS,
  normalizeMembershipNo,
  validMembershipNo,
  normalizeBankPhone,
  normalizeLeadBankRow,
  prepareLeadBankImport,
  normalizeJaecooPhone,
  summarizeLeadBankRows,
  maskPhone,
  sha256
};
