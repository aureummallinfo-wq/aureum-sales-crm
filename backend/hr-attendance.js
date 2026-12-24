'use strict';
// HR roster and attendance portal.
//
// Authorized HR users manage employees, shifts, the weekly roster, leave,
// holidays and attendance corrections through /api/hr. Punches come from
// ZKTeco terminals over the ADMS "push" protocol on /iclock/*: the terminal
// calls the CRM, so no office PC or polling script is needed.
//
// Daily attendance is computed on read from punches + roster + leave +
// holidays + corrections, so a roster or correction change is reflected
// immediately in every report.
const crypto = require('node:crypto');
const { canAccessScreen, hrScreenForApiPath } = require('./security-utils');

// A copy-week preview is an approval boundary: applying it later must use the
// exact reviewed entries, not whatever the source week happens to contain by
// then. Production can pin this to a dedicated secret; the session secret is
// an appropriate shared fallback. A process-random development fallback is
// deliberately unforgeable (and simply expires on process restart).
const HR_ROSTER_COPY_PLAN_SECRET = String(process.env.AUREUM_HR_ROSTER_COPY_PLAN_SECRET
  || process.env.AUREUM_SESSION_SECRET
  || process.env.SESSION_SECRET
  || crypto.randomBytes(32).toString('hex'));
const HR_ROSTER_COPY_PLAN_TTL_MS = 10 * 60 * 1000;
const HR_ROLES = Object.freeze(['hr']);
const LEAVE_TYPES = Object.freeze(['Annual', 'Casual', 'Sick', 'Unpaid', 'Other']);
const QUOTA_MANAGED_LEAVE_TYPES = Object.freeze(['Annual', 'Casual', 'Sick']);
const LEAVE_STATUSES = Object.freeze(['Pending', 'Approved', 'Rejected', 'Cancelled']);
const DEVICE_STATUSES = Object.freeze(['Pending', 'Active', 'Disabled']);
const ATTENDANCE_STATUSES = Object.freeze(['Present', 'Late', 'Half day', 'Absent', 'Missing punch', 'On duty', 'Not yet in', 'Leave', 'Holiday', 'Off', 'Upcoming']);
// A status is one mutually-exclusive outcome for one employee work date. The
// aggregate definitions below keep Late and Half day from being counted again
// as Present by reports or payroll.
const ATTENDANCE_STATUS_CONTRACT = Object.freeze({
  'Present': Object.freeze({ attended_units: 1, payable_units: 1, exception: false, final: true }),
  'Late': Object.freeze({ attended_units: 1, payable_units: 1, exception: true, final: true }),
  'Half day': Object.freeze({ attended_units: 0.5, payable_units: 0.5, exception: true, final: true }),
  'Absent': Object.freeze({ attended_units: 0, payable_units: 0, exception: true, final: true }),
  'Missing punch': Object.freeze({ attended_units: 0, payable_units: 0, exception: true, final: false }),
  'On duty': Object.freeze({ attended_units: 0, payable_units: 0, exception: false, final: false }),
  'Not yet in': Object.freeze({ attended_units: 0, payable_units: 0, exception: false, final: false }),
  'Leave': Object.freeze({ attended_units: 0, payable_units: 0, exception: false, final: true }),
  'Holiday': Object.freeze({ attended_units: 0, payable_units: 0, exception: false, final: true }),
  'Off': Object.freeze({ attended_units: 0, payable_units: 0, exception: false, final: true }),
  'Upcoming': Object.freeze({ attended_units: 0, payable_units: 0, exception: false, final: false })
});
// `pending` is retained as the legacy API value for a submitted request. New
// APIs expose its normalized workflow state as `submitted`.
const OVERTIME_STATUSES = Object.freeze(['candidate', 'pending', 'submitted', 'approved', 'rejected', 'paid']);
const OVERTIME_DECISION_STATUSES = Object.freeze(['pending', 'submitted', 'approved', 'rejected', 'paid']);
const ATTENDANCE_ADJUSTMENT_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'applied', 'cancelled']);
const ATTENDANCE_ADJUSTMENT_TYPES = Object.freeze(['attendance_correction', 'leave_change', 'overtime_change']);
const SWAP_STATUSES = Object.freeze(['pending', 'approved', 'rejected']);
const PAYROLL_STATUSES = Object.freeze(['draft', 'finalized']);
const COMPLIANCE_DOCUMENT_TYPES = Object.freeze(['Employment contract', 'Offer letter', 'Identity record', 'Academic certificate', 'Professional certificate', 'Medical / fitness', 'Other']);
const COMPLIANCE_DOCUMENT_STATUSES = Object.freeze(['Pending', 'Verified', 'Rejected', 'Archived']);
const ASSET_CATEGORIES = Object.freeze(['Laptop', 'Phone', 'SIM', 'Access card', 'Keys', 'Uniform', 'Furniture', 'Other']);
const ASSET_STATUSES = Object.freeze(['Available', 'Assigned', 'Maintenance', 'Retired']);
const ASSET_ASSIGNMENT_STATUSES = Object.freeze(['Assigned', 'Returned', 'Lost', 'Damaged']);
const EMPLOYMENT_EPISODE_STATUSES = Object.freeze(['Active', 'Separated', 'Legacy inactive']);
const COMPENSATION_APPROVAL_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'cancelled']);
const TEMPORAL_EMPLOYEE_FIELDS = Object.freeze(['status', 'department', 'designation', 'shift_id', 'device_pin', 'weekly_off_days', 'basic_salary', 'joined_on']);
const DEFAULT_OFFSET = '+05:00'; // Asia/Karachi, no daylight saving
const MAX_RANGE_DAYS = 62;
const MINUTE = 60000;
const DAY = 86400000;

function isHrPath(pathname) { return pathname === '/api/hr' || pathname.startsWith('/api/hr/'); }
function isIclockPath(pathname) { return /^\/iclock\/(cdata|getrequest|devicecmd)(\.aspx)?$/i.test(pathname); }

// ---------------------------------------------------------------- time
function offsetMinutes(offset = DEFAULT_OFFSET) {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(String(offset || DEFAULT_OFFSET));
  if (!match) return 300;
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
}
const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const isTime = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''));
function localDate(ms, offset = DEFAULT_OFFSET) { return new Date(ms + offsetMinutes(offset) * MINUTE).toISOString().slice(0, 10); }
function localTime(ms, offset = DEFAULT_OFFSET) { return new Date(ms + offsetMinutes(offset) * MINUTE).toISOString().slice(11, 16); }
function localToMs(date, time, offset = DEFAULT_OFFSET) { return Date.parse(`${date}T${time}:00Z`) - offsetMinutes(offset) * MINUTE; }
function addDays(date, days) { return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10); }
function weekday(date) { return new Date(`${date}T00:00:00Z`).getUTCDay(); }
function daysBetween(from, to) { const days = []; for (let day = from; day <= to; day = addDays(day, 1)) days.push(day); return days; }

function overtimeWorkflowState(row) {
  const status = String(row?.status || 'pending').toLowerCase();
  if (status === 'pending') return 'submitted';
  return OVERTIME_DECISION_STATUSES.includes(status) ? status : 'submitted';
}

function correctionRevisionOrder(a, b) {
  const revision = Number(a.revision_number || 0) - Number(b.revision_number || 0);
  if (revision) return revision;
  const created = String(a.created_at || '').localeCompare(String(b.created_at || ''));
  return created || String(a.id || '').localeCompare(String(b.id || ''));
}

// A correction never replaces a device punch.  It is a small revision that
// changes only explicitly-set fields, so a later check-out correction keeps an
// earlier corrected check-in (and vice versa).
function resolveCorrectionHistory(revisions = []) {
  const history = revisions.slice().sort(correctionRevisionOrder);
  let resolvedCheckIn = null;
  let resolvedCheckOut = null;
  let checkInAction = 'unchanged';
  let checkOutAction = 'unchanged';
  history.forEach(revision => {
    const nextCheckInAction = revision.check_in_action || (revision.check_in ? 'set' : 'unchanged');
    const nextCheckOutAction = revision.check_out_action || (revision.check_out ? 'set' : 'unchanged');
    if (nextCheckInAction === 'set' && revision.check_in) {
      checkInAction = 'set';
      resolvedCheckIn = revision.check_in;
    } else if (nextCheckInAction === 'clear') {
      checkInAction = 'clear';
      resolvedCheckIn = null;
    }
    if (nextCheckOutAction === 'set' && revision.check_out) {
      checkOutAction = 'set';
      resolvedCheckOut = revision.check_out;
    } else if (nextCheckOutAction === 'clear') {
      checkOutAction = 'clear';
      resolvedCheckOut = null;
    }
  });
  const latest = history[history.length - 1] || null;
  return {
    latest,
    resolved_check_in: resolvedCheckIn,
    resolved_check_out: resolvedCheckOut,
    check_in_action: checkInAction,
    check_out_action: checkOutAction,
    history: history.map(item => ({
      id: item.id,
      revision_number: Number(item.revision_number || 1),
      supersedes_correction_id: item.supersedes_correction_id || null,
      check_in: item.check_in || null,
      check_out: item.check_out || null,
      check_in_action: item.check_in_action || (item.check_in ? 'set' : 'unchanged'),
      check_out_action: item.check_out_action || (item.check_out ? 'set' : 'unchanged'),
      reason: item.reason || null,
      created_by_name: item.created_by_name || null,
      created_at: item.created_at || null
    }))
  };
}

function correctionHistoryByWorkday(corrections = []) {
  const grouped = new Map();
  corrections.forEach(correction => {
    const key = `${correction.employee_id}|${correction.work_date}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(correction);
  });
  return new Map([...grouped.entries()].map(([key, revisions]) => [key, resolveCorrectionHistory(revisions)]));
}

function leavePolicyConfigured(policy) {
  return Boolean(policy && policy.charge_basis && typeof policy.weekly_off_chargeable === 'boolean' && typeof policy.holiday_chargeable === 'boolean');
}

// An unconfigured workspace intentionally retains the historic calendar-day
// display, but labels it as legacy rather than claiming it is an approved
// payable-leave policy. A configured policy is explicit about off/holiday
// treatment; this helper never guesses it.
function leaveChargePlan(leave, { employee = null, holidays = [], policy = null, resolveEmployeeForDate = value => value } = {}) {
  const calendarDays = daysBetween(leave.start_date, leave.end_date);
  const holidayDates = new Set((holidays || []).map(item => item.holiday_date));
  const configured = leavePolicyConfigured(policy);
  const basis = configured ? policy.charge_basis : 'legacy_calendar';
  const charges = [];
  let excludedWeeklyOff = 0;
  let excludedHoliday = 0;
  calendarDays.forEach(chargeDate => {
    if (!configured) {
      charges.push({ charge_date: chargeDate, charge_units: 1, calculation_basis: basis });
      return;
    }
    const datedEmployee = resolveEmployeeForDate(employee, chargeDate) || employee || {};
    const isWeeklyOff = Array.isArray(datedEmployee.weekly_off_days) && datedEmployee.weekly_off_days.includes(weekday(chargeDate));
    const isHoliday = holidayDates.has(chargeDate);
    if (isWeeklyOff && policy.weekly_off_chargeable === false) { excludedWeeklyOff += 1; return; }
    if (isHoliday && policy.holiday_chargeable === false) { excludedHoliday += 1; return; }
    charges.push({ charge_date: chargeDate, charge_units: 1, calculation_basis: basis });
  });
  return {
    policy_configured: configured,
    calculation_basis: basis,
    calendar_days: calendarDays.length,
    chargeable_days: charges.reduce((total, item) => total + Number(item.charge_units || 0), 0),
    excluded_weekly_off_days: excludedWeeklyOff,
    excluded_holiday_days: excludedHoliday,
    charges
  };
}

function leaveDaysWithin(leave, from, to) {
  const start = leave.start_date > from ? leave.start_date : from;
  const end = leave.end_date < to ? leave.end_date : to;
  return start <= end ? daysBetween(start, end).length : 0;
}
function enrichLeaveQuotaBalances(rows, employees, leaves) {
  const names = new Map(employees.map(item => [item.id, item.full_name]));
  const usedByQuota = new Map();
  const years = [...new Set(rows.map(row => Number(row.year)).filter(Number.isInteger))];
  leaves.filter(item => item.status === 'Approved').forEach(leave => {
    years.forEach(year => {
      const key = `${leave.employee_id}:${leave.leave_type}:${year}`;
      const used = leaveDaysWithin(leave, `${year}-01-01`, `${year}-12-31`);
      if (used) usedByQuota.set(key, (usedByQuota.get(key) || 0) + used);
    });
  });
  return rows.map(row => {
    const usedDays = usedByQuota.get(`${row.employee_id}:${row.leave_type}:${row.year}`) || 0;
    const availableDays = Number(row.quota_days) + Number(row.carried_days) - usedDays;
    return {
      ...row,
      employee_name: names.get(row.employee_id) || 'Removed employee',
      // Balances must follow approved leave, not an editable counter that can drift.
      used_days: usedDays.toFixed(1),
      available_days: availableDays.toFixed(1)
    };
  });
}
const toMinutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

// ---------------------------------------------------------------- validation
class ValidationError extends Error { constructor(message) { super(message); this.status = 422; } }
const text = (max = 500) => value => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const result = String(value).trim();
  if (result.length > max) throw new ValidationError(`Keep text under ${max} characters.`);
  return result || null;
};
const required = (label, max = 160) => value => {
  const result = text(max)(value);
  if (!result) throw new ValidationError(`${label} is required.`);
  return result;
};
const oneOf = (label, list) => value => {
  if (value === undefined || value === null || value === '') return undefined;
  const match = list.find(item => item.toLowerCase() === String(value).trim().toLowerCase());
  if (!match) throw new ValidationError(`${label} must be one of: ${list.join(', ')}.`);
  return match;
};
const integer = (label, min, max) => value => {
  if (value === undefined || value === null || value === '') return undefined;
  const result = Number(value);
  if (!Number.isInteger(result) || result < min || result > max) throw new ValidationError(`${label} must be a whole number between ${min} and ${max}.`);
  return result;
};
const time = label => value => {
  if (value === undefined) return undefined;
  if (!isTime(value)) throw new ValidationError(`${label} must be a time like 09:00.`);
  return String(value);
};
const date = (label, { optional = false } = {}) => value => {
  if ((value === undefined || value === null || value === '') && optional) return value === undefined ? undefined : null;
  if (!isDate(value)) throw new ValidationError(`${label} must be a date like 2026-12-15.`);
  return String(value);
};
const pin = value => {
  const result = text(24)(value);
  if (result && !/^[0-9A-Za-z]{1,24}$/.test(result)) throw new ValidationError('Device PIN may only contain letters and numbers.');
  return result;
};
const phone = value => {
  const result = text(40)(value);
  if (result && !/^[+\d][\d\s()-]{5,}$/.test(result)) throw new ValidationError('Enter a valid phone number.');
  return result;
};
const color = value => {
  if (value === undefined || value === null || value === '') return undefined;
  if (!/^#[0-9a-fA-F]{6}$/.test(String(value))) throw new ValidationError('Colour must look like #c9a227.');
  return String(value);
};
const boolean = label => value => {
  if (value === undefined || value === null || value === '') return value === undefined ? undefined : null;
  if (value === true || value === false) return value;
  if (value === 'true' || value === '1' || value === 1) return true;
  if (value === 'false' || value === '0' || value === 0) return false;
  throw new ValidationError(`${label} must be true or false.`);
};
const weekdays = value => {
  if (value === undefined) return undefined;
  const list = (Array.isArray(value) ? value : String(value || '').split(',')).filter(item => item !== '' && item !== null).map(Number);
  if (list.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new ValidationError('Weekly off days must be weekday numbers 0 (Sunday) to 6 (Saturday).');
  return [...new Set(list)].sort();
};
const id = label => value => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const result = String(value).trim();
  if (!/^[\w-]{1,64}$/.test(result)) throw new ValidationError(`${label} is not valid.`);
  return result;
};
const offset = value => {
  if (value === undefined || value === null || value === '') return undefined;
  if (!/^[+-](0\d|1[0-4]):[0-5]\d$/.test(String(value))) throw new ValidationError('Timezone offset must look like +05:00.');
  return String(value);
};
const serial = value => {
  const result = required('Serial number', 64)(value);
  if (!/^[0-9A-Za-z_-]{3,64}$/.test(result)) throw new ValidationError('Serial number may only contain letters, numbers, dashes and underscores.');
  return result.toUpperCase();
};
const privateDocumentReference = value => {
  const result = text(160)(value);
  if (!result) return result;
  if (/^https?:\/\//i.test(result) || /\b\d{13}\b/.test(result)) throw new ValidationError('Use an approved private DMS reference, not a public URL or identity number.');
  return result;
};

const SCHEMAS = {
  employees: {
    full_name: required('Full name'), employee_code: text(40), device_pin: pin, crm_user_key: id('CRM user'), department: text(120), designation: text(120),
    phone, shift_id: id('Shift'), weekly_off_days: weekdays, joined_on: date('Joining date', { optional: true }), status: oneOf('Status', ['Active', 'Inactive']),
    basic_salary: value => { if (value === undefined) return undefined; const n = Number(value); if (!Number.isFinite(n) || n < 0) throw new ValidationError('Basic salary must be a non-negative number.'); return n; }
  },
  shifts: {
    name: required('Shift name', 80), start_time: time('Start time'), end_time: time('End time'), grace_minutes: integer('Grace minutes', 0, 240),
    break_minutes: integer('Break minutes', 0, 480), color, status: oneOf('Status', ['Active', 'Archived'])
  },
  leaves: {
    employee_id: id('Employee'), leave_type: oneOf('Leave type', LEAVE_TYPES), start_date: date('Start date'), end_date: date('End date'),
    status: oneOf('Status', LEAVE_STATUSES), reason: text(1000), override_reason: text(500), cancellation_reason: text(500)
  },
  holidays: { holiday_date: date('Date'), name: required('Holiday name', 120) },
  devices: { serial_number: serial, name: text(120), location: text(200), status: oneOf('Status', DEVICE_STATUSES), timezone_offset: offset },
  overtime: {
    employee_id: id('Employee'), work_date: date('Date'), overtime_minutes: integer('Overtime minutes', 1, 1440),
    rate_multiplier: value => { const n = Number(value ?? 1.5); if (!Number.isFinite(n) || n < 1 || n > 5) throw new ValidationError('Rate multiplier must be between 1 and 5.'); return n; },
    candidate_minutes: integer('Candidate minutes', 0, 1440), status: oneOf('Status', OVERTIME_STATUSES), note: text(500)
  },
  leave_quotas: {
    employee_id: id('Employee'), year: integer('Year', 2020, 2099), leave_type: oneOf('Leave type', LEAVE_TYPES),
    quota_days: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0 || n > 365) throw new ValidationError('Quota days must be 0-365.'); return n; },
    carried_days: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0 || n > 365) throw new ValidationError('Carried days must be 0-365.'); return n; }
  },
  shift_swaps: {
    requester_id: id('Requester employee'), swap_with_id: id('Swap-with employee'), swap_date: date('Swap date'),
    requester_shift_id: id('Requester shift'), swap_with_shift_id: id('Swap-with shift'),
    status: oneOf('Status', SWAP_STATUSES), note: text(500)
  },
  payroll_periods: {
    period_month: integer('Month', 1, 12), period_year: integer('Year', 2020, 2099),
    status: oneOf('Status', PAYROLL_STATUSES)
  },
  payslips: {
    employee_id: id('Employee'),
    basic_salary: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0) throw new ValidationError('Basic salary must be a non-negative number.'); return n; },
    late_deduction: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0) throw new ValidationError('Late deduction must be a non-negative number.'); return n; },
    absent_deduction: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0) throw new ValidationError('Absent deduction must be a non-negative number.'); return n; },
    overtime_amount: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0) throw new ValidationError('Overtime amount must be a non-negative number.'); return n; },
    leave_encashment: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0) throw new ValidationError('Leave encashment must be a non-negative number.'); return n; },
    tax_deduction: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0) throw new ValidationError('Tax deduction must be a non-negative number.'); return n; },
    other_deductions: value => { const n = Number(value ?? 0); if (!Number.isFinite(n) || n < 0) throw new ValidationError('Other deductions must be a non-negative number.'); return n; },
    note: text(1000)
  },
  compliance_documents: {
    employee_id: id('Employee'), document_type: oneOf('Document type', COMPLIANCE_DOCUMENT_TYPES), title: required('Document title', 160),
    issued_date: date('Issued date', { optional: true }), expiry_date: date('Expiry date', { optional: true }),
    status: oneOf('Status', COMPLIANCE_DOCUMENT_STATUSES), storage_reference: privateDocumentReference
  },
  assets: {
    asset_tag: required('Asset tag', 60), name: required('Asset name', 120), category: oneOf('Asset category', ASSET_CATEGORIES),
    inventory_reference: text(160), status: oneOf('Status', ASSET_STATUSES)
  },
  asset_assignments: {
    asset_id: id('Asset'), employee_id: id('Employee'), assigned_on: date('Assigned date'), returned_on: date('Returned date', { optional: true }),
    status: oneOf('Status', ASSET_ASSIGNMENT_STATUSES), note: text(500)
  },
  employment_episodes: {
    employee_id: id('Employee'), episode_number: integer('Episode number', 1, 10000), started_on: date('Employment start date'), ended_on: date('Employment end date', { optional: true }),
    status: oneOf('Employment status', EMPLOYMENT_EPISODE_STATUSES), separation_reason: text(500), source: oneOf('Episode source', ['manual', 'legacy_inferred'])
  },
  employee_job_history: {
    employee_id: id('Employee'), employment_episode_id: id('Employment episode'), effective_from: date('Effective date'), effective_to: date('Effective end date', { optional: true }),
    department: text(120), designation: text(120), shift_id: id('Shift'), weekly_off_days: weekdays, source: oneOf('History source', ['manual', 'legacy_inferred']), change_reason: text(500)
  },
  employee_pin_history: {
    employee_id: id('Employee'), employment_episode_id: id('Employment episode'), device_pin: pin, effective_from: date('Effective date'), effective_to: date('Effective end date', { optional: true }),
    source: oneOf('History source', ['manual', 'legacy_inferred']), change_reason: text(500)
  },
  employee_compensation_history: {
    employee_id: id('Employee'), employment_episode_id: id('Employment episode'), monthly_basic_salary: value => {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) throw new ValidationError('Monthly base salary must be a non-negative number.');
      return n;
    }, effective_from: date('Effective date'), effective_to: date('Effective end date', { optional: true }),
    approval_status: oneOf('Compensation decision', COMPENSATION_APPROVAL_STATUSES), reason: required('Compensation reason', 500), source: oneOf('History source', ['manual', 'legacy_inferred']), review_note: text(500)
  },
  leave_policies: {
    charge_basis: oneOf('Leave charge basis', ['calendar', 'working']),
    weekly_off_chargeable: boolean('Weekly-off chargeable'),
    holiday_chargeable: boolean('Holiday chargeable'),
    half_day_units: value => {
      if (value === undefined || value === null || value === '') return value === undefined ? undefined : null;
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0 || n > 1) throw new ValidationError('Half-day units must be greater than 0 and no more than 1.');
      return n;
    }
  }
};
const DEFAULTS = {
  employees: { weekly_off_days: [0], status: 'Active' },
  shifts: { grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active' },
  leaves: { leave_type: 'Casual', status: 'Pending' },
  holidays: {},
  devices: { status: 'Active', timezone_offset: DEFAULT_OFFSET },
  overtime: { rate_multiplier: 1.5, status: 'pending' },
  leave_quotas: { quota_days: 0, carried_days: 0 },
  shift_swaps: { status: 'pending' },
  payroll_periods: { status: 'draft' },
  payslips: { basic_salary: 0, late_deduction: 0, absent_deduction: 0, overtime_amount: 0, leave_encashment: 0, tax_deduction: 0, other_deductions: 0 },
  compliance_documents: { status: 'Pending' },
  assets: { status: 'Available' },
  asset_assignments: { status: 'Assigned' },
  employment_episodes: { status: 'Active', source: 'manual' },
  employee_job_history: { weekly_off_days: [0], source: 'manual' },
  employee_pin_history: { source: 'manual' },
  employee_compensation_history: { approval_status: 'pending', source: 'manual' }
};
const REQUIRED_ON_CREATE = { shifts: ['start_time', 'end_time'], leaves: ['employee_id', 'start_date', 'end_date'], holidays: ['holiday_date'], overtime: ['employee_id', 'work_date', 'overtime_minutes'], leave_quotas: ['employee_id', 'year', 'leave_type', 'quota_days'], shift_swaps: ['requester_id', 'swap_with_id', 'swap_date'], payroll_periods: ['period_month', 'period_year'], compliance_documents: ['employee_id', 'document_type', 'title'], assets: ['asset_tag', 'name', 'category'], asset_assignments: ['asset_id', 'employee_id', 'assigned_on'] };

function clean(kind, input, { partial = false } = {}) {
  const output = {};
  for (const [field, validate] of Object.entries(SCHEMAS[kind])) {
    if (partial && !(field in (input || {}))) continue;
    const value = validate(input?.[field]);
    if (value !== undefined) output[field] = value;
  }
  if (partial && !Object.keys(output).length) throw new ValidationError('Nothing to update.');
  if (!partial) {
    for (const field of REQUIRED_ON_CREATE[kind] || []) if (output[field] === undefined || output[field] === null) throw new ValidationError(`${field.replace(/_/g, ' ')} is required.`);
    for (const [field, value] of Object.entries(DEFAULTS[kind] || {})) if (output[field] === undefined || output[field] === null) output[field] = value;
  }
  if (kind === 'leaves' && output.start_date && output.end_date && output.end_date < output.start_date) throw new ValidationError('End date cannot be before the start date.');
  if (kind === 'shifts' && output.start_time && output.start_time === output.end_time) throw new ValidationError('A shift must end at a different time than it starts.');
  if (kind === 'compliance_documents' && output.issued_date && output.expiry_date && output.expiry_date < output.issued_date) throw new ValidationError('Expiry date cannot be before the issued date.');
  if (kind === 'asset_assignments' && output.assigned_on && output.returned_on && output.returned_on < output.assigned_on) throw new ValidationError('Return date cannot be before the assigned date.');
  return output;
}

function dateRange(params, { defaultDays = 7, maxDays = MAX_RANGE_DAYS, today }) {
  const to = params.get('to') || params.get('date') || today;
  const from = params.get('from') || params.get('date') || addDays(to, -(defaultDays - 1));
  if (!isDate(from) || !isDate(to)) throw new ValidationError('Dates must look like 2026-12-15.');
  if (to < from) throw new ValidationError('The end date cannot be before the start date.');
  if (daysBetween(from, to).length > maxDays) throw new ValidationError(`Choose a range of ${maxDays} days or fewer.`);
  return { from, to };
}

// ---------------------------------------------------------------- attendance
// Resolves the shift an employee is scheduled for on a date.
function scheduleFor(employee, workDate, { rosterByKey, shiftsById, defaultShift }) {
  const entry = rosterByKey.get(`${employee.id}|${workDate}`);
  if (entry) {
    if (entry.is_off) return { off: true, source: 'roster', note: entry.note || null };
    const shift = shiftsById.get(entry.shift_id);
    if (shift) return { off: false, shift, source: 'roster', note: entry.note || null };
  }
  if ((employee.weekly_off_days || [0]).map(Number).includes(weekday(workDate))) return { off: true, source: 'weekly' };
  const shift = shiftsById.get(employee.shift_id) || defaultShift;
  return shift ? { off: false, shift, source: 'default' } : { off: true, source: 'none' };
}

function shiftWindow(shift, workDate, tz) {
  const start = localToMs(workDate, shift.start_time, tz);
  let end = localToMs(workDate, shift.end_time, tz);
  if (end <= start) end += DAY; // overnight shift
  return { start, end, from: start - 4 * 60 * MINUTE, until: end + 6 * 60 * MINUTE };
}

function minutesBetween(a, b) { return Math.max(0, Math.round((b - a) / MINUTE)); }

function effectiveOn(row, date) {
  return Boolean(row && row.effective_from <= date && (!row.effective_to || row.effective_to >= date));
}

function employedOn(episode, date) {
  return Boolean(episode && episode.status !== 'Legacy inactive' && episode.started_on <= date && (!episode.ended_on || episode.ended_on >= date));
}

function latestEffective(rows, date, predicate = () => true) {
  return rows.filter(row => predicate(row) && effectiveOn(row, date)).sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0] || null;
}

// Resolves an employee's dated operating terms without modifying the master
// record. A legacy-inferred inactive employee intentionally does not claim a
// fabricated historical employment range until HR reviews it.
function employeeAsOf(employee, date, { episodes = [], jobHistory = [], pinHistory = [], compensationHistory = [] } = {}) {
  const employeeEpisodes = episodes.filter(item => item.employee_id === employee.id);
  if (!employeeEpisodes.length) return { ...employee, lifecycle_history_state: employee.lifecycle_history_state || 'legacy_inferred' };
  const episode = employeeEpisodes.filter(item => employedOn(item, date)).sort((a, b) => String(b.started_on).localeCompare(String(a.started_on)))[0] || null;
  if (!episode) return {
    ...employee,
    status: 'Inactive',
    device_pin: null,
    shift_id: null,
    employment_episode_id: null,
    lifecycle_history_state: employee.lifecycle_history_state || 'legacy_inferred'
  };
  const inEpisode = row => row.employee_id === employee.id && row.employment_episode_id === episode.id;
  const job = latestEffective(jobHistory, date, inEpisode);
  const pinRecord = latestEffective(pinHistory, date, inEpisode);
  const compensation = latestEffective(compensationHistory, date, row => inEpisode(row) && row.approval_status === 'approved');
  return {
    ...employee,
    status: 'Active',
    employment_episode_id: episode.id,
    employment_episode_number: episode.episode_number,
    employment_started_on: episode.started_on,
    employment_ended_on: episode.ended_on || null,
    department: job ? job.department : employee.department,
    designation: job ? job.designation : employee.designation,
    shift_id: job ? job.shift_id : employee.shift_id,
    weekly_off_days: job ? job.weekly_off_days : employee.weekly_off_days,
    device_pin: pinRecord ? pinRecord.device_pin : employee.device_pin,
    basic_salary: compensation ? Number(compensation.monthly_basic_salary) : Number(employee.basic_salary || 0),
    lifecycle_history_state: employee.lifecycle_history_state || 'legacy_inferred'
  };
}

// employees: stable employee identities; punches: [{ employee_id, punched_at }]
// Returns one row per employee per day in [from, to].
function computeAttendance({ employees, shifts, roster, leaves, holidays, corrections, punches, from, to, now = Date.now(), tz = DEFAULT_OFFSET, resolveEmployeeForDate = (employee, workDate) => (employee.joined_on && workDate < employee.joined_on ? null : employee) }) {
  const shiftsById = new Map(shifts.map(shift => [shift.id, shift]));
  const defaultShift = shifts.find(shift => shift.status !== 'Archived') || null;
  const rosterByKey = new Map(roster.map(entry => [`${entry.employee_id}|${entry.work_date}`, entry]));
  const holidayByDate = new Map(holidays.map(holiday => [holiday.holiday_date, holiday]));
  const correctionsByWorkday = correctionHistoryByWorkday(corrections);
  const punchesByEmployee = new Map();
  punches.forEach(punch => {
    if (!punch.employee_id) return;
    if (!punchesByEmployee.has(punch.employee_id)) punchesByEmployee.set(punch.employee_id, []);
    punchesByEmployee.get(punch.employee_id).push(Date.parse(punch.punched_at));
  });
  const days = daysBetween(from, to);
  const rows = [];
  for (const employee of employees) {
    const times = (punchesByEmployee.get(employee.id) || []).sort((a, b) => a - b);
    const used = new Set();
    // Include the previous day so a night shift that started yesterday claims its
    // early-morning check-out before today's window looks at it.
    for (const workDate of [addDays(from, -1), ...days]) {
      const effectiveEmployee = resolveEmployeeForDate(employee, workDate);
      if (!effectiveEmployee || effectiveEmployee.status !== 'Active') continue;
      const schedule = scheduleFor(effectiveEmployee, workDate, { rosterByKey, shiftsById, defaultShift });
      const shiftWin = schedule.off ? { from: localToMs(workDate, '00:00', tz), until: localToMs(workDate, '00:00', tz) + DAY } : shiftWindow(schedule.shift, workDate, tz);
      const own = [];
      times.forEach((value, index) => { if (!used.has(index) && value >= shiftWin.from && value < shiftWin.until) { own.push(value); used.add(index); } });
      if (workDate < from) continue;
      const correction = correctionsByWorkday.get(`${employee.id}|${workDate}`) || null;
      const rawCheckIn = own.length ? own[0] : null;
      const rawCheckOut = own.length > 1 && own[own.length - 1] - own[0] >= MINUTE ? own[own.length - 1] : null;
      let checkIn = rawCheckIn;
      let checkOut = rawCheckOut;
      // A clear action removes an earlier manual override; the immutable device
      // punch remains the source of truth when one exists.
      if (correction?.check_in_action === 'set' && correction.resolved_check_in) checkIn = Date.parse(correction.resolved_check_in);
      if (correction?.check_out_action === 'set' && correction.resolved_check_out) checkOut = Date.parse(correction.resolved_check_out);
      const holiday = holidayByDate.get(workDate);
      const leave = leaves.find(item => item.employee_id === employee.id && item.status === 'Approved' && item.start_date <= workDate && item.end_date >= workDate);
      const scheduledMinutes = schedule.off ? 0 : Math.max(0, minutesBetween(shiftWin.start, shiftWin.end) - Number(schedule.shift.break_minutes || 0));
      const row = {
        employee_id: employee.id, employee_name: employee.full_name, employee_code: employee.employee_code || null, department: effectiveEmployee.department || null, device_pin: effectiveEmployee.device_pin || null,
        employment_episode_id: effectiveEmployee.employment_episode_id || null, basic_salary: Number(effectiveEmployee.basic_salary) || 0,
        work_date: workDate, shift_id: schedule.shift?.id || null, shift_name: schedule.off ? 'Off' : schedule.shift.name,
        shift_start: schedule.shift && !schedule.off ? schedule.shift.start_time : null, shift_end: schedule.shift && !schedule.off ? schedule.shift.end_time : null,
        schedule_source: schedule.source,
        check_in: checkIn ? new Date(checkIn).toISOString() : null, check_out: checkOut ? new Date(checkOut).toISOString() : null,
        check_in_local: checkIn ? localTime(checkIn, tz) : null, check_out_local: checkOut ? localTime(checkOut, tz) : null,
        punch_count: own.length, scheduled_minutes: scheduledMinutes, late_minutes: 0, early_leave_minutes: 0, worked_minutes: 0, overtime_minutes: 0,
        raw_check_in: rawCheckIn ? new Date(rawCheckIn).toISOString() : null,
        raw_check_out: rawCheckOut ? new Date(rawCheckOut).toISOString() : null,
        raw_punches: own.map(value => ({ punched_at: new Date(value).toISOString(), local_time: localTime(value, tz) })),
        corrected: Boolean(correction), correction_reason: correction?.latest?.reason || null,
        correction_revision: correction?.latest?.revision_number || null,
        correction_history: correction?.history || [],
        leave_type: leave?.leave_type || null, holiday_name: holiday?.name || null, status: 'Absent'
      };
      if (checkIn && checkOut) row.worked_minutes = minutesBetween(checkIn, checkOut);
      if (!checkIn) {
        if (leave) row.status = 'Leave';
        else if (holiday) row.status = 'Holiday';
        else if (schedule.off) row.status = 'Off';
        else {
          if (now < shiftWin.start) row.status = 'Upcoming';
          else if (now < shiftWin.end) row.status = 'Not yet in';
          else row.status = 'Absent';
        }
        rows.push(row); continue;
      }
      if (schedule.off || holiday || leave) {
        row.status = checkOut ? 'Present' : (now < localToMs(workDate, '00:00', tz) + DAY ? 'On duty' : 'Missing punch');
        row.overtime_minutes = row.worked_minutes;
        row.note = holiday ? 'Worked on a holiday' : leave ? 'Worked during leave' : 'Worked on an off day';
        rows.push(row); continue;
      }
      const grace = Number(schedule.shift.grace_minutes || 0);
      const breakMinutes = Number(schedule.shift.break_minutes || 0);
      const scheduled = row.scheduled_minutes;
      if (checkIn > shiftWin.start + grace * MINUTE) row.late_minutes = minutesBetween(shiftWin.start, checkIn);
      if (!checkOut) {
        row.status = now < shiftWin.until ? 'On duty' : 'Missing punch';
        rows.push(row); continue;
      }
      if (checkOut < shiftWin.end) row.early_leave_minutes = minutesBetween(checkOut, shiftWin.end);
      const worked = row.worked_minutes > breakMinutes + 60 ? row.worked_minutes - breakMinutes : row.worked_minutes;
      row.worked_minutes = worked;
      row.overtime_minutes = Math.max(0, worked - scheduled);
      if (worked < scheduled / 2) row.status = 'Half day';
      else if (row.late_minutes) row.status = 'Late';
      else row.status = 'Present';
      rows.push(row);
    }
  }
  return rows.sort((a, b) => a.work_date.localeCompare(b.work_date) || a.employee_name.localeCompare(b.employee_name)).map(row => ({
    ...row,
    attended_units: ATTENDANCE_STATUS_CONTRACT[row.status]?.attended_units || 0,
    payable_units: ATTENDANCE_STATUS_CONTRACT[row.status]?.payable_units || 0,
    calculation: {
      planned: {
        shift_id: row.shift_id,
        shift_name: row.shift_name,
        start: row.shift_start,
        end: row.shift_end,
        schedule_source: row.schedule_source
      },
      raw_punches: row.raw_punches,
      scheduled_minutes: row.scheduled_minutes,
      correction: row.corrected ? {
        revision: row.correction_revision,
        revision_number: row.correction_revision,
        history: row.correction_history,
        resolved_check_in: row.check_in,
        resolved_check_out: row.check_out
      } : null,
      context: { leave_type: row.leave_type, holiday_name: row.holiday_name },
      minutes: {
        worked: row.worked_minutes,
        late: row.late_minutes,
        early_leave: row.early_leave_minutes,
        overtime_candidate: row.overtime_minutes
      },
      overtime_candidate_minutes: row.overtime_minutes,
      final_status: row.status
    }
  }));
}

function summarize(rows) {
  const status_counts = Object.fromEntries(ATTENDANCE_STATUSES.map(status => [status, 0]));
  rows.forEach(row => { if (Object.prototype.hasOwnProperty.call(status_counts, row.status)) status_counts[row.status] += 1; });
  const count = status => status_counts[status] || 0;
  const scheduled = rows.filter(row => !['Off', 'Holiday', 'Upcoming'].includes(row.status));
  const metric = key => rows.reduce((total, row) => total + Number(ATTENDANCE_STATUS_CONTRACT[row.status]?.[key] || 0), 0);
  const attendedDays = metric('attended_units');
  const payableDays = metric('payable_units');
  return {
    days: rows.length, scheduled_days: scheduled.length,
    // `present` is now the strict, exclusive Present status. Use
    // `attended_days` or `payable_days` for aggregate day units.
    status_counts,
    present: count('Present'),
    late: count('Late'), half_day: count('Half day'), absent: count('Absent'), missing_punch: count('Missing punch'), on_duty: count('On duty'),
    not_yet_in: count('Not yet in'), leave: count('Leave'), holiday: count('Holiday'), off: count('Off'),
    attended_days: attendedDays,
    payable_days: payableDays,
    unresolved_days: count('Missing punch') + count('On duty') + count('Not yet in'),
    exception_days: count('Late') + count('Half day') + count('Absent') + count('Missing punch'),
    late_minutes: rows.reduce((sum, row) => sum + row.late_minutes, 0),
    worked_minutes: rows.reduce((sum, row) => sum + row.worked_minutes, 0),
    overtime_minutes: rows.reduce((sum, row) => sum + row.overtime_minutes, 0)
  };
}

// ---------------------------------------------------------------- ADMS
// ATTLOG line: PIN \t YYYY-MM-DD HH:MM:SS \t status \t verify \t workcode ...
function parseAttlog(body, tz) {
  const records = [];
  for (const line of String(body || '').split(/\r?\n/)) {
    const parts = line.split('\t').map(part => part.trim());
    if (parts.length < 2 || !/^[0-9A-Za-z]{1,24}$/.test(parts[0])) continue;
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/.exec(parts[1]);
    if (!match || !isDate(match[1]) || !isTime(match[2])) continue;
    const ms = localToMs(match[1], match[2], tz) + Number(match[3] || 0) * 1000;
    records.push({ device_pin: parts[0], punched_at: new Date(ms).toISOString(), local_date: match[1], status_code: parts[2] || null, verify_mode: parts[3] || null });
  }
  return records;
}
// OPERLOG "USER PIN=1\tName=Ali\t..." lines carry enrolled user names.
function parseOperlogUsers(body) {
  const users = [];
  for (const line of String(body || '').split(/\r?\n/)) {
    if (!/^USER\s/i.test(line.trim())) continue;
    const fields = Object.fromEntries(line.trim().replace(/^USER\s+/i, '').split('\t').map(part => { const at = part.indexOf('='); return at > 0 ? [part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()] : [part, '']; }));
    if (fields.pin && /^[0-9A-Za-z]{1,24}$/.test(fields.pin)) users.push({ device_pin: fields.pin, name: (fields.name || '').slice(0, 160) || null });
  }
  return users;
}

// ---------------------------------------------------------------- stores
const KINDS = ['employees', 'shifts', 'roster', 'devices', 'punches', 'corrections', 'leaves', 'holidays', 'device_users', 'overtime', 'leave_quotas', 'leave_policies', 'leave_day_charges', 'shift_swaps', 'payroll_periods', 'payslips', 'payroll_adjustment_requests', 'overtime_payroll_allocations', 'audit_events', 'compliance_documents', 'assets', 'asset_assignments', 'employment_episodes', 'employee_job_history', 'employee_pin_history', 'employee_compensation_history'];
const RANGE_COLUMN = { roster: 'work_date', punches: 'local_date', corrections: 'work_date', holidays: 'holiday_date', overtime: 'work_date', leave_day_charges: 'charge_date', shift_swaps: 'swap_date', employment_episodes: 'started_on', employee_job_history: 'effective_from', employee_pin_history: 'effective_from', employee_compensation_history: 'effective_from' };
const conflict = message => { const error = new Error(message); error.status = 409; return error; };
const CONFLICT_MESSAGES = {
  employees: 'Another employee already uses this device PIN, employee code or CRM account.', shifts: 'A shift with this name already exists.',
  devices: 'This device serial number is already registered.', holidays: 'A holiday already exists on this date.',
  assets: 'Another asset already uses this asset tag.', asset_assignments: 'This asset already has an active handover record.',
  employment_episodes: 'This employment episode conflicts with existing employment history.', employee_job_history: 'This effective job change conflicts with existing history.',
  employee_pin_history: 'This effective PIN change conflicts with existing history.', employee_compensation_history: 'This compensation proposal conflicts with existing history.'
};

function payrollPeriodBounds(period) {
  const month = String(period.period_year) + '-' + String(period.period_month).padStart(2, '0');
  const nextMonth = Number(period.period_month) === 12
    ? String(Number(period.period_year) + 1) + '-01'
    : String(period.period_year) + '-' + String(Number(period.period_month) + 1).padStart(2, '0');
  return { from: month + '-01', to: addDays(nextMonth + '-01', -1) };
}

// Split a payslip overtime total into immutable source allocations without
// creating a rounding gap.  Largest-remainder cents allocation is stable and
// guarantees that every employee's allocations equal the payslip amount.
function overtimeAllocationPlan(approved, slips) {
  const slipsByEmployee = new Map(slips.map(item => [item.employee_id, item]));
  const byEmployee = new Map();
  for (const item of approved) {
    if (!byEmployee.has(item.employee_id)) byEmployee.set(item.employee_id, []);
    byEmployee.get(item.employee_id).push(item);
  }
  const plan = [];
  for (const [employeeId, sourceItems] of byEmployee) {
    const items = [...sourceItems].sort((left, right) => String(left.work_date).localeCompare(String(right.work_date)) || String(left.id).localeCompare(String(right.id)));
    if (!slipsByEmployee.has(employeeId)) throw new ValidationError('A payroll payslip is required for every employee with approved overtime before payroll can be finalized.');
    const weights = items.map(item => Number(item.overtime_minutes || 0) * Number(item.rate_multiplier || 1.5));
    const totalWeight = weights.reduce((sum, value) => sum + value, 0);
    if (!Number.isFinite(totalWeight) || totalWeight <= 0) throw new ValidationError('Approved overtime must have a positive weighted duration before payroll can be finalized.');
    const overtimeAmount = Number(slipsByEmployee.get(employeeId).overtime_amount || 0);
    if (!Number.isFinite(overtimeAmount) || overtimeAmount < 0) throw new ValidationError('Payroll overtime amount must be a non-negative number.');
    const totalCents = Math.round(overtimeAmount * 100);
    const portions = items.map((item, index) => {
      const rawCents = totalCents * weights[index] / totalWeight;
      return { item, index, cents: Math.floor(rawCents), remainder: rawCents - Math.floor(rawCents) };
    });
    let centsRemaining = totalCents - portions.reduce((sum, portion) => sum + portion.cents, 0);
    for (const portion of [...portions].sort((left, right) => right.remainder - left.remainder || String(left.item.id).localeCompare(String(right.item.id))).slice(0, centsRemaining)) portion.cents += 1;
    for (const portion of portions) plan.push({
      overtime: portion.item,
      employee_id: employeeId,
      allocated_minutes: Number(portion.item.overtime_minutes),
      allocated_amount: portion.cents / 100
    });
  }
  return plan;
}

function payrollFinalizationAudit(period, allocationCount, actorKey, actorName) {
  return {
    actor_user_id: actorKey || null,
    actor_name: String(actorName || '').trim().slice(0, 160) || null,
    action: 'payroll_period.finalized',
    resource: 'payroll_period',
    resource_id: period.id,
    employee_id: null,
    summary: `Finalized payroll for ${String(period.period_month).padStart(2, '0')}/${period.period_year}.`,
    metadata: JSON.stringify({
      period_month: period.period_month,
      period_year: period.period_year,
      status: period.status,
      overtime_allocations: allocationCount
    })
  };
}

function createMemoryHrStore({ seedDemo = false, testHooks = null } = {}) {
  const now = () => new Date().toISOString();
  const data = Object.fromEntries(KINDS.map(kind => [kind, []]));
  const failOnOvertimeAllocation = Math.max(0, Number(testHooks?.failOnOvertimeAllocation) || 0);
  let overtimeAllocationFailureConsumed = false;
  const uniqueKeys = {
    employees: [row => row.device_pin ? `pin:${row.device_pin}` : null, row => row.employee_code ? `code:${row.employee_code.toLowerCase()}` : null],
    shifts: [row => `name:${row.name.toLowerCase()}`], devices: [row => `sn:${row.serial_number}`], holidays: [row => `d:${row.holiday_date}`],
    assets: [row => `tag:${row.asset_tag.toLowerCase()}`],
    asset_assignments: [row => row.status === 'Assigned' ? `active_asset:${row.asset_id}` : null],
    employment_episodes: [row => row.status === 'Active' ? `open_episode:${row.employee_id}` : null, row => `${row.employee_id}:${row.episode_number}`],
    employee_job_history: [row => `${row.employee_id}:${row.employment_episode_id}:${row.effective_from}`],
    employee_pin_history: [row => `${row.employee_id}:${row.employment_episode_id}:${row.effective_from}`],
    employee_compensation_history: [row => ['pending', 'approved'].includes(row.approval_status) ? `${row.employee_id}:${row.effective_from}` : null],
    overtime: [row => `${row.employee_id}:${row.work_date}`],
    leave_quotas: [row => `${row.employee_id}:${row.year}:${row.leave_type}`],
    payroll_periods: [row => `${row.period_year}:${String(row.period_month).padStart(2, '0')}`],
    overtime_payroll_allocations: [row => `overtime:${row.overtime_id}`]
  };
  function assertUnique(kind, row, ignoreId) {
    for (const key of uniqueKeys[kind] || []) {
      const value = key(row);
      if (value && data[kind].some(other => other.id !== ignoreId && key(other) === value)) throw conflict(CONFLICT_MESSAGES[kind]);
    }
  }
  data.shifts.push({ id: 'shift_day', name: 'Day shift', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active', created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' });
  if (seedDemo) {
    data.shifts.push({ id: 'shift_evening', name: 'Evening shift', start_time: '14:00', end_time: '23:00', grace_minutes: 10, break_minutes: 45, color: '#5b7cfa', status: 'Active', created_at: now(), updated_at: now() });
    data.shifts.push({ id: 'shift_night', name: 'Night guard', start_time: '22:00', end_time: '07:00', grace_minutes: 15, break_minutes: 30, color: '#7a5af8', status: 'Active', created_at: now(), updated_at: now() });
    [['EMP-001', '1', 'Mian Waqas Ashraf', 'usr_001', 'Management', 'CEO', 'shift_day'], ['EMP-002', '2', 'Dua Rana', 'usr_002', 'Sales', 'Sales Manager', 'shift_day'], ['EMP-003', '3', 'Adan Abdul Rehman', 'usr_003', 'Sales', 'Sales Executive', 'shift_day'], ['EMP-004', '4', 'Saqib Ali Rao', 'usr_004', 'Sales', 'Sales Executive', 'shift_evening'], ['EMP-010', '10', 'Muhammad Akram', null, 'Security', 'Guard', 'shift_night'], ['EMP-011', '11', 'Shabbir Hussain', null, 'Admin', 'Office assistant', 'shift_day']]
      .forEach(([employee_code, device_pin, full_name, crm_user_key, department, designation, shift_id], index) => data.employees.push({ id: `emp_${index + 1}`, employee_code, device_pin, full_name, crm_user_key, department, designation, phone: null, shift_id, weekly_off_days: [0], joined_on: '2026-01-01', status: 'Active', created_at: now(), updated_at: now() }));
    data.devices.push({ id: 'dev_1', serial_number: 'CQZ7232460123', name: 'Main entrance', location: 'Aureum Mall ground floor', status: 'Active', timezone_offset: DEFAULT_OFFSET, last_seen_at: null, last_ip: null, firmware: null, att_stamp: null, op_stamp: null, created_at: now(), updated_at: now() });
    const today = localDate(Date.now());
    for (let back = 1; back <= 6; back += 1) {
      const day = addDays(today, -back);
      if (weekday(day) === 0) continue;
      [['1', '08:52', '18:10'], ['2', '09:21', '18:05'], ['3', '08:58', '17:20'], ['4', '14:05', '23:02'], ['11', '09:02', null]].forEach(([pinValue, inTime, outTime], index) => {
        if (back === 3 && index === 2) return; // one absence
        [inTime, outTime].filter(Boolean).forEach(value => { const ms = localToMs(day, value); data.punches.push({ id: crypto.randomUUID(), device_id: 'dev_1', device_pin: pinValue, punched_at: new Date(ms).toISOString(), local_date: day, status_code: '0', verify_mode: '1', source: 'device', created_at: now() }); });
      });
      const nightIn = localToMs(day, '21:55'); const nightOut = nightIn + 9 * 60 * MINUTE + 10 * MINUTE;
      [nightIn, nightOut].forEach(ms => data.punches.push({ id: crypto.randomUUID(), device_id: 'dev_1', device_pin: '10', punched_at: new Date(ms).toISOString(), local_date: localDate(ms), status_code: '0', verify_mode: '1', source: 'device', created_at: now() }));
    }
    data.device_users.push({ device_pin: '25', name: 'Rizwan Ahmed', device_id: 'dev_1', updated_at: now() });
    data.punches.push({ id: crypto.randomUUID(), device_id: 'dev_1', device_pin: '25', punched_at: new Date(localToMs(addDays(today, -1), '09:05')).toISOString(), local_date: addDays(today, -1), status_code: '0', verify_mode: '1', source: 'device', created_at: now() });
  }
  const copy = row => row ? JSON.parse(JSON.stringify(row)) : null;
  const rangesOverlap = (fromA, toA, fromB, toB) => fromA <= (toB || '9999-12-31') && fromB <= (toA || '9999-12-31');
  const episodeFor = (employeeId, onDate) => data.employment_episodes.filter(row => row.employee_id === employeeId && employedOn(row, onDate)).sort((a, b) => String(b.started_on).localeCompare(String(a.started_on)))[0] || null;
  const historyFor = (kind, employeeId, episodeId, onDate, predicate = () => true) => data[kind].filter(row => row.employee_id === employeeId && row.employment_episode_id === episodeId && predicate(row) && effectiveOn(row, onDate)).sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0] || null;
  function assertHistoryRange(kind, row, ignoreId) {
    const episode = data.employment_episodes.find(item => item.id === row.employment_episode_id && item.employee_id === row.employee_id);
    if (!episode) throw new ValidationError('Employment episode was not found for this employee.');
    if (episode.status !== 'Legacy inactive' && (row.effective_from < episode.started_on || (episode.ended_on && (row.effective_to || '9999-12-31') > episode.ended_on))) throw new ValidationError('Effective history must stay within the employment episode.');
    const activeRows = data[kind].filter(item => item.id !== ignoreId && item.employee_id === row.employee_id && item.employment_episode_id === row.employment_episode_id);
    // Pending compensation is a proposal, not an operating term. It may be
    // reviewed alongside the current approved salary; overlap matters only
    // once the proposal becomes an approved effective record.
    const needsExclusiveRange = kind !== 'employee_compensation_history' || row.approval_status === 'approved';
    if (needsExclusiveRange && episode.status !== 'Legacy inactive' && activeRows.some(item => rangesOverlap(item.effective_from, item.effective_to, row.effective_from, row.effective_to))) throw conflict('Effective history cannot overlap an existing record.');
    if (kind === 'employee_pin_history' && row.device_pin && episode.status !== 'Legacy inactive') {
      const collision = data.employee_pin_history.some(item => item.id !== ignoreId && item.device_pin === row.device_pin && item.employee_id !== row.employee_id && rangesOverlap(item.effective_from, item.effective_to, row.effective_from, row.effective_to));
      if (collision) throw conflict('This biometric PIN is already effective for another employee on the selected date.');
    }
    if (kind === 'employee_compensation_history' && row.approval_status === 'approved' && episode.status !== 'Legacy inactive') {
      const collision = data.employee_compensation_history.some(item => item.id !== ignoreId && item.employee_id === row.employee_id && item.approval_status === 'approved' && rangesOverlap(item.effective_from, item.effective_to, row.effective_from, row.effective_to));
      if (collision) throw conflict('Approved compensation records cannot overlap.');
    }
  }
  function assertEpisodeRange(row, ignoreId) {
    if (row.status === 'Legacy inactive') return;
    const collision = data.employment_episodes.some(item => item.id !== ignoreId && item.employee_id === row.employee_id && item.status !== 'Legacy inactive' && rangesOverlap(item.started_on, item.ended_on, row.started_on, row.ended_on));
    if (collision) throw conflict('Employment episodes cannot overlap.');
  }
  return {
    async list(_workspace, kind, { from, to, eq = {} } = {}) {
      const column = RANGE_COLUMN[kind];
      return data[kind].filter(row => {
        if (Object.entries(eq).some(([key, value]) => value !== undefined && row[key] !== value)) return false;
        if (kind === 'leaves') return (!from || row.end_date >= from) && (!to || row.start_date <= to);
        if (column) return (!from || row[column] >= from) && (!to || row[column] <= to);
        return true;
      }).map(copy);
    },
    async get(_workspace, kind, rowId) { return copy(data[kind].find(row => row.id === rowId)); },
    async create(_workspace, kind, input) {
      const row = { id: crypto.randomUUID(), ...input, created_at: now(), ...(kind === 'holidays' ? {} : { updated_at: now() }) };
      if (kind === 'employment_episodes') assertEpisodeRange(row);
      if (['employee_job_history', 'employee_pin_history', 'employee_compensation_history'].includes(kind)) assertHistoryRange(kind, row);
      assertUnique(kind, row);
      data[kind].push(row); return copy(row);
    },
    async update(_workspace, kind, rowId, patch) {
      const row = data[kind].find(item => item.id === rowId); if (!row) return null;
      const candidate = { ...row, ...patch };
      if (kind === 'employment_episodes') assertEpisodeRange(candidate, rowId);
      if (['employee_job_history', 'employee_pin_history', 'employee_compensation_history'].includes(kind)) assertHistoryRange(kind, candidate, rowId);
      assertUnique(kind, { ...row, ...patch }, rowId);
      Object.assign(row, patch, { updated_at: now() }); return copy(row);
    },
    async remove(_workspace, kind, rowId) { const index = data[kind].findIndex(row => row.id === rowId); if (index < 0) return false; data[kind].splice(index, 1); return true; },
    async setRoster(_workspace, entries) {
      // Roster edits are a plan, not a sequence of independent mutations. A
      // later validation or persistence failure must never leave half a week
      // assigned. Keep the memory store equivalent to the SQL transaction
      // below so demos and focused tests have the same safety contract.
      const keys = new Set();
      for (const entry of entries) {
        const key = `${entry.employee_id}|${entry.work_date}`;
        if (keys.has(key)) throw new ValidationError('A roster change can only include one assignment for each employee and date.');
        keys.add(key);
      }
      const snapshot = data.roster.map(copy);
      try {
        for (const entry of entries) {
          const index = data.roster.findIndex(row => row.employee_id === entry.employee_id && row.work_date === entry.work_date);
          if (index >= 0) data.roster.splice(index, 1);
          if (entry.assignment !== 'default') data.roster.push({ id: crypto.randomUUID(), employee_id: entry.employee_id, work_date: entry.work_date, shift_id: entry.assignment === 'off' ? null : entry.assignment, is_off: entry.assignment === 'off', note: entry.note || null, created_at: now(), updated_at: now() });
        }
      } catch (error) {
        data.roster.splice(0, data.roster.length, ...snapshot);
        throw error;
      }
    },
    async decideShiftSwapWithRoster(_workspace, swapId, expected, patch, entries) {
      const swap = data.shift_swaps.find(item => item.id === swapId);
      if (!swap) return null;
      if (swap.status !== 'pending') throw new ValidationError('A decided shift swap cannot be changed.');
      for (const [field, value] of Object.entries(expected || {})) {
        if (swap[field] !== value) throw new ValidationError('The shift swap changed while it was being reviewed. Refresh and try again.');
      }
      const rosterSnapshot = data.roster.map(copy);
      const swapSnapshot = copy(swap);
      try {
        await this.setRoster(_workspace, entries);
        Object.assign(swap, patch, { updated_at: now() });
        return copy(swap);
      } catch (error) {
        data.roster.splice(0, data.roster.length, ...rosterSnapshot);
        Object.assign(swap, swapSnapshot);
        throw error;
      }
    },
    async insertPunches(_workspace, rows) {
      let inserted = 0;
      for (const row of rows) {
        if (data.punches.some(other => other.device_pin === row.device_pin && Date.parse(other.punched_at) === Date.parse(row.punched_at))) continue;
        data.punches.push({ id: crypto.randomUUID(), source: 'device', ...row, created_at: now() }); inserted += 1;
      }
      return inserted;
    },
    async upsertDeviceUsers(_workspace, deviceId, rows) {
      for (const row of rows) {
        const found = data.device_users.find(item => item.device_pin === row.device_pin);
        if (found) Object.assign(found, { name: row.name || found.name, device_id: deviceId, updated_at: now() });
        else data.device_users.push({ ...row, device_id: deviceId, updated_at: now() });
      }
    },
    async lifecycle(_workspace, employeeId) {
      const employee = data.employees.find(item => item.id === employeeId);
      if (!employee) return null;
      return {
        employee: copy(employee),
        episodes: data.employment_episodes.filter(item => item.employee_id === employeeId).sort((a, b) => String(b.started_on).localeCompare(String(a.started_on))).map(copy),
        jobs: data.employee_job_history.filter(item => item.employee_id === employeeId).sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from))).map(copy),
        pins: data.employee_pin_history.filter(item => item.employee_id === employeeId).sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from))).map(copy),
        compensation: data.employee_compensation_history.filter(item => item.employee_id === employeeId).sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from))).map(copy)
      };
    },
    async createLifecycleEmployee(_workspace, input, actorKey, currentDate) {
      if (input.status === 'Inactive') throw new ValidationError('Create an active employee record, then end the employment episode with an effective date.');
      const startedOn = input.joined_on || currentDate;
      const employee = await this.create(_workspace, 'employees', { ...input, joined_on: startedOn, status: 'Active', lifecycle_history_state: 'verified' }, actorKey);
      const episode = await this.create(_workspace, 'employment_episodes', { employee_id: employee.id, episode_number: 1, started_on: startedOn, status: 'Active', source: 'manual' }, actorKey);
      await this.create(_workspace, 'employee_job_history', { employee_id: employee.id, employment_episode_id: episode.id, effective_from: startedOn, department: input.department || null, designation: input.designation || null, shift_id: input.shift_id || null, weekly_off_days: input.weekly_off_days || [0], source: 'manual', change_reason: 'Initial employment terms.' }, actorKey);
      await this.create(_workspace, 'employee_pin_history', { employee_id: employee.id, employment_episode_id: episode.id, device_pin: input.device_pin || null, effective_from: startedOn, source: 'manual', change_reason: 'Initial biometric PIN.' }, actorKey);
      // The opening Payroll baseline is recorded by Payroll at onboarding; it
      // is not a proposed salary change. Every later amount change must use
      // the pending, second-reviewer workflow below.
      await this.create(_workspace, 'employee_compensation_history', { employee_id: employee.id, employment_episode_id: episode.id, monthly_basic_salary: Number(input.basic_salary) || 0, effective_from: startedOn, approval_status: 'approved', reason: 'Initial Payroll baseline at onboarding.', source: 'manual', requested_by: null, reviewed_by: actorKey || null, reviewed_at: now(), review_note: 'Opening employment compensation baseline.' }, actorKey);
      return employee;
    },
    async addJobHistory(_workspace, employeeId, input, actorKey, currentDate) {
      const episode = episodeFor(employeeId, input.effective_from);
      if (!episode) throw new ValidationError('No active employment episode covers this effective date.');
      const current = historyFor('employee_job_history', employeeId, episode.id, input.effective_from);
      if (!current || input.effective_from <= current.effective_from) throw new ValidationError('Choose an effective date after the current job terms.');
      const next = { ...current, ...input, id: undefined, effective_to: null, employee_id: employeeId, employment_episode_id: episode.id, source: 'manual', created_by: actorKey || null };
      delete next.id; delete next.created_at; delete next.updated_at;
      // Validate the intended replacement against all other records while
      // excluding the open record this operation closes atomically next.
      assertHistoryRange('employee_job_history', next, current.id);
      await this.update(_workspace, 'employee_job_history', current.id, { effective_to: addDays(input.effective_from, -1) });
      const created = await this.create(_workspace, 'employee_job_history', next, actorKey);
      if (input.effective_from <= currentDate) await this.update(_workspace, 'employees', employeeId, { department: created.department, designation: created.designation, shift_id: created.shift_id, weekly_off_days: created.weekly_off_days, lifecycle_history_state: 'verified' });
      return created;
    },
    async addPinHistory(_workspace, employeeId, input, actorKey, currentDate) {
      const episode = episodeFor(employeeId, input.effective_from);
      if (!episode) throw new ValidationError('No active employment episode covers this effective date.');
      const current = historyFor('employee_pin_history', employeeId, episode.id, input.effective_from);
      if (!current || input.effective_from <= current.effective_from) throw new ValidationError('Choose an effective date after the current PIN record.');
      const next = { ...current, ...input, id: undefined, effective_to: null, employee_id: employeeId, employment_episode_id: episode.id, source: 'manual', created_by: actorKey || null };
      delete next.id; delete next.created_at; delete next.updated_at;
      // See the matching job-terms flow above: the current PIN row is being
      // closed by this same operation, so it is not a competing range.
      assertHistoryRange('employee_pin_history', next, current.id);
      await this.update(_workspace, 'employee_pin_history', current.id, { effective_to: addDays(input.effective_from, -1) });
      const created = await this.create(_workspace, 'employee_pin_history', next, actorKey);
      if (input.effective_from <= currentDate) await this.update(_workspace, 'employees', employeeId, { device_pin: created.device_pin, lifecycle_history_state: 'verified' });
      return created;
    },
    async endEmployment(_workspace, employeeId, input, actorKey, currentDate) {
      const effectiveOn = input.effective_on;
      const episode = episodeFor(employeeId, effectiveOn);
      if (!episode || effectiveOn <= episode.started_on) throw new ValidationError('Choose an employment end date after the episode start date.');
      const endDate = addDays(effectiveOn, -1);
      for (const kind of ['employee_job_history', 'employee_pin_history', 'employee_compensation_history']) {
        const predicate = kind === 'employee_compensation_history' ? row => row.approval_status === 'approved' : () => true;
        const current = historyFor(kind, employeeId, episode.id, effectiveOn, predicate);
        if (current?.effective_to === null || current?.effective_to === undefined) await this.update(_workspace, kind, current.id, { effective_to: endDate });
      }
      const separated = await this.update(_workspace, 'employment_episodes', episode.id, { status: 'Separated', ended_on: endDate, separation_reason: input.separation_reason || null });
      if (effectiveOn <= currentDate) await this.update(_workspace, 'employees', employeeId, { status: 'Inactive', device_pin: null, lifecycle_history_state: 'verified' });
      return separated;
    },
    async rehireEmployee(_workspace, employeeId, input, actorKey, currentDate) {
      const employee = data.employees.find(item => item.id === employeeId);
      if (!employee) return null;
      const start = input.started_on;
      if (episodeFor(employeeId, start)) throw new ValidationError('This employee already has an active employment episode on the selected date.');
      const prior = data.employment_episodes.filter(item => item.employee_id === employeeId && item.status !== 'Legacy inactive' && item.ended_on && item.ended_on < start).sort((a, b) => String(b.ended_on).localeCompare(String(a.ended_on)))[0];
      if (!prior) throw new ValidationError('End the previous employment episode before recording a rehire.');
      const episodeNumber = Math.max(0, ...data.employment_episodes.filter(item => item.employee_id === employeeId).map(item => Number(item.episode_number) || 0)) + 1;
      const episode = await this.create(_workspace, 'employment_episodes', { employee_id: employeeId, episode_number: episodeNumber, started_on: start, status: 'Active', source: 'manual' }, actorKey);
      const previousJob = historyFor('employee_job_history', employeeId, prior.id, prior.ended_on) || {};
      const previousPin = historyFor('employee_pin_history', employeeId, prior.id, prior.ended_on) || {};
      const previousComp = historyFor('employee_compensation_history', employeeId, prior.id, prior.ended_on, row => row.approval_status === 'approved') || {};
      const job = await this.create(_workspace, 'employee_job_history', { employee_id: employeeId, employment_episode_id: episode.id, effective_from: start, department: input.department ?? previousJob.department ?? null, designation: input.designation ?? previousJob.designation ?? null, shift_id: input.shift_id ?? previousJob.shift_id ?? null, weekly_off_days: input.weekly_off_days ?? previousJob.weekly_off_days ?? [0], source: 'manual', change_reason: 'Rehire employment terms.' }, actorKey);
      const pinRecord = await this.create(_workspace, 'employee_pin_history', { employee_id: employeeId, employment_episode_id: episode.id, device_pin: input.device_pin ?? previousPin.device_pin ?? null, effective_from: start, source: 'manual', change_reason: 'Rehire biometric PIN.' }, actorKey);
      // A rehire carries the last already-approved baseline into a distinct
      // episode. Any new amount still has to be proposed and independently
      // approved through the compensation workflow.
      const compensation = await this.create(_workspace, 'employee_compensation_history', { employee_id: employeeId, employment_episode_id: episode.id, monthly_basic_salary: Number(input.basic_salary ?? previousComp.monthly_basic_salary ?? 0), effective_from: start, approval_status: 'approved', reason: 'Previously approved rehire compensation baseline.', source: 'manual', requested_by: null, reviewed_by: actorKey || null, reviewed_at: now(), review_note: 'Rehire baseline carried from the prior approved episode.' }, actorKey);
      if (start <= currentDate) await this.update(_workspace, 'employees', employeeId, { status: 'Active', joined_on: start, department: job.department, designation: job.designation, shift_id: job.shift_id, weekly_off_days: job.weekly_off_days, device_pin: pinRecord.device_pin, basic_salary: compensation.monthly_basic_salary, lifecycle_history_state: 'verified' });
      return episode;
    },
    async proposeCompensation(_workspace, employeeId, input, actorKey) {
      const episode = episodeFor(employeeId, input.effective_from);
      if (!episode) throw new ValidationError('No active employment episode covers this compensation effective date.');
      return this.create(_workspace, 'employee_compensation_history', { employee_id: employeeId, employment_episode_id: episode.id, monthly_basic_salary: input.monthly_basic_salary, effective_from: input.effective_from, approval_status: 'pending', reason: input.reason, source: 'manual', requested_by: actorKey || null }, actorKey);
    },
    async decideCompensation(_workspace, employeeId, changeId, input, actorKey, currentDate) {
      const proposal = data.employee_compensation_history.find(item => item.id === changeId && item.employee_id === employeeId);
      if (!proposal) return null;
      if (proposal.approval_status !== 'pending') throw new ValidationError('This compensation proposal has already been decided.');
      if (proposal.requested_by && actorKey && proposal.requested_by === actorKey) throw new ValidationError('A different Payroll reviewer must approve or reject this compensation proposal.');
      if (input.approval_status === 'approved') {
        const current = historyFor('employee_compensation_history', employeeId, proposal.employment_episode_id, proposal.effective_from, row => row.approval_status === 'approved');
        if (current && proposal.effective_from <= current.effective_from) throw new ValidationError('Choose an effective date after the current approved compensation record.');
        if (current?.effective_to === null || current?.effective_to === undefined) await this.update(_workspace, 'employee_compensation_history', current.id, { effective_to: addDays(proposal.effective_from, -1) });
      }
      const decided = await this.update(_workspace, 'employee_compensation_history', changeId, { approval_status: input.approval_status, reviewed_by: actorKey || null, reviewed_at: now(), review_note: input.review_note || null });
      if (decided.approval_status === 'approved' && decided.effective_from <= currentDate) await this.update(_workspace, 'employees', employeeId, { basic_salary: decided.monthly_basic_salary, lifecycle_history_state: 'verified' });
      return decided;
    },
    async compensationQueue(_workspace) { return data.employee_compensation_history.filter(item => item.approval_status === 'pending').sort((a, b) => String(a.requested_at).localeCompare(String(b.requested_at))).map(copy); },
    async finalizePayrollWithOvertime(workspace, periodId, patch, actorKey, actorName) {
      const snapshot = Object.fromEntries(KINDS.map(kind => [kind, copy(data[kind])]));
      const restore = () => KINDS.forEach(kind => data[kind].splice(0, data[kind].length, ...snapshot[kind]));
      try {
        const period = data.payroll_periods.find(item => item.id === periodId);
        if (!period) return null;
        if (period.status === 'finalized') throw new ValidationError('A finalized payroll period cannot be changed.');
        const { from, to } = payrollPeriodBounds(period);
        const approved = data.overtime.filter(item => item.status === 'approved' && item.work_date >= from && item.work_date <= to);
        const allocated = new Set(data.overtime_payroll_allocations.map(item => item.overtime_id));
        if (approved.some(item => allocated.has(item.id))) throw new ValidationError('Approved overtime already has a payroll allocation and must be reconciled before finalizing this payroll period.');
        const plan = overtimeAllocationPlan(approved, data.payslips.filter(item => item.period_id === periodId));
        const updated = await this.update(workspace, 'payroll_periods', periodId, patch);
        if (!updated) return null;
        const allocations = [];
        let allocationWriteCount = 0;
        for (const entry of plan) {
          allocationWriteCount += 1;
          if (!overtimeAllocationFailureConsumed && failOnOvertimeAllocation && allocationWriteCount === failOnOvertimeAllocation) {
            overtimeAllocationFailureConsumed = true;
            throw new ValidationError('Payroll finalization could not write every overtime allocation. No payroll changes were saved.');
          }
          const allocation = await this.create(workspace, 'overtime_payroll_allocations', {
            overtime_id: entry.overtime.id,
            payroll_period_id: periodId,
            employee_id: entry.employee_id,
            allocated_minutes: entry.allocated_minutes,
            allocated_amount: entry.allocated_amount,
            allocated_by: actorKey || null,
            allocated_at: now()
          }, actorKey);
          const paid = await this.update(workspace, 'overtime', entry.overtime.id, { status: 'paid' });
          if (!paid) throw new ValidationError('Approved overtime could not be marked paid. No payroll changes were saved.');
          allocations.push(allocation);
        }
        const audit = await this.create(workspace, 'audit_events', payrollFinalizationAudit(updated, allocations.length, actorKey, actorName), actorKey);
        return { period: updated, allocations, audit };
      } catch (error) {
        restore();
        throw error;
      }
    },
    async findDevice(_workspace, serialNumber) { return copy(data.devices.find(row => row.serial_number === serialNumber)); },
    async recentPunches(_workspace, limit) { return data.punches.slice().sort((a, b) => b.punched_at.localeCompare(a.punched_at)).slice(0, limit).map(copy); }
  };
}

const TABLES = {
  employees: { table: 'crm.hr_employees', dates: ['joined_on'], order: 'lower(full_name)' },
  shifts: { table: 'crm.hr_shifts', order: 'start_time, lower(name)' },
  roster: { table: 'crm.hr_roster', dates: ['work_date'], order: 'crm.hr_roster.work_date' },
  devices: { table: 'crm.hr_devices', order: 'created_at' },
  punches: { table: 'crm.hr_punches', dates: ['local_date'], order: 'punched_at' },
  corrections: { table: 'crm.hr_corrections', dates: ['work_date'], order: 'created_at DESC' },
  leaves: { table: 'crm.hr_leaves', dates: ['start_date', 'end_date'], order: 'crm.hr_leaves.start_date DESC' },
  holidays: { table: 'crm.hr_holidays', dates: ['holiday_date'], order: 'crm.hr_holidays.holiday_date' },
  device_users: { table: 'crm.hr_device_users', order: 'device_pin' },
  overtime: { table: 'crm.hr_overtime', dates: ['work_date'], order: 'crm.hr_overtime.work_date DESC' },
  leave_quotas: { table: 'crm.hr_leave_quotas', order: 'year DESC, leave_type' },
  leave_policies: { table: 'crm.hr_leave_policies', order: 'created_at DESC' },
  leave_day_charges: { table: 'crm.hr_leave_day_charges', dates: ['charge_date'], order: 'crm.hr_leave_day_charges.charge_date DESC, crm.hr_leave_day_charges.created_at DESC' },
  shift_swaps: { table: 'crm.hr_shift_swaps', dates: ['swap_date'], order: 'crm.hr_shift_swaps.swap_date DESC' },
  payroll_periods: { table: 'crm.hr_payroll_periods', order: 'period_year DESC, period_month DESC' },
  payslips: { table: 'crm.hr_payslips', order: 'created_at' },
  payroll_adjustment_requests: { table: 'crm.hr_payroll_adjustment_requests', dates: ['work_date'], order: 'requested_at DESC' },
  overtime_payroll_allocations: { table: 'crm.hr_overtime_payroll_allocations', order: 'allocated_at DESC' },
  audit_events: { table: 'crm.hr_audit_events', order: 'created_at DESC' },
  compliance_documents: { table: 'crm.hr_compliance_documents', dates: ['issued_date', 'expiry_date'], order: 'expiry_date NULLS LAST, created_at DESC' },
  assets: { table: 'crm.hr_assets', order: 'lower(asset_tag)' },
  asset_assignments: { table: 'crm.hr_asset_assignments', dates: ['assigned_on', 'returned_on'], order: 'assigned_on DESC, created_at DESC' },
  // Date fields are emitted twice by selectList (the database value and its
  // text-safe alias).  Keep these ORDER BY clauses table-qualified so Postgres
  // and PGlite do not treat that output alias as an ambiguous column.
  employment_episodes: { table: 'crm.hr_employment_episodes', dates: ['started_on', 'ended_on'], order: 'crm.hr_employment_episodes.started_on DESC, crm.hr_employment_episodes.episode_number DESC' },
  employee_job_history: { table: 'crm.hr_employee_job_history', dates: ['effective_from', 'effective_to'], order: 'crm.hr_employee_job_history.effective_from DESC, crm.hr_employee_job_history.created_at DESC' },
  employee_pin_history: { table: 'crm.hr_employee_pin_history', dates: ['effective_from', 'effective_to'], order: 'crm.hr_employee_pin_history.effective_from DESC, crm.hr_employee_pin_history.created_at DESC' },
  employee_compensation_history: { table: 'crm.hr_employee_compensation_history', dates: ['effective_from', 'effective_to'], order: 'crm.hr_employee_compensation_history.effective_from DESC, crm.hr_employee_compensation_history.requested_at DESC' }
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_COLUMNS = new Set(['id', 'employee_id', 'shift_id', 'device_id', 'requester_id', 'swap_with_id', 'requester_shift_id', 'swap_with_shift_id', 'period_id', 'asset_id', 'reviewed_by', 'verified_by', 'finalized_by', 'actor_user_id', 'resource_id', 'employment_episode_id', 'requested_by', 'leave_id', 'overtime_id', 'payroll_period_id', 'source_payroll_period_id', 'source_correction_id', 'applied_payroll_period_id', 'applied_by', 'allocated_by', 'configured_by', 'voided_by', 'cancelled_by', 'override_by', 'supersedes_correction_id']);

function createSqlHrStore(sql) {
  const uuid = value => UUID_PATTERN.test(String(value || '')) ? String(value) : null;
  // Dates are selected as text so they never shift with the server timezone.
  const selectList = kind => ['*', ...(TABLES[kind].dates || []).map(column => `${column}::text AS ${column}`)].join(', ');
  const normalize = row => {
    if (!row) return null;
    const output = {};
    for (const [key, value] of Object.entries(row)) output[key] = value instanceof Date ? value.toISOString() : value;
    return output;
  };
  const rowsOf = rows => rows.map(normalize);
  // Rejects foreign keys that are not UUIDs before they reach a uuid column.
  function assertIds(input) {
    for (const column of UUID_COLUMNS) if (input[column] !== undefined && input[column] !== null && !uuid(input[column])) throw new ValidationError(`${column.replace(/_id$/, '')} was not found.`);
  }
  const translate = kind => error => {
    if (error?.code === '23505') throw conflict(CONFLICT_MESSAGES[kind] || 'This record already exists.');
    if (error?.code === '23503') throw new ValidationError('A linked record was not found.');
    if (error?.code === 'P0001') throw new ValidationError(String(error.message || 'This workforce history change is not allowed.'));
    throw error;
  };
  const queryRows = async (runner, query, params = []) => {
    const result = await runner.query(query, params);
    // `pg` returns date columns as Date instances while the lightweight
    // PGlite test adapter does the same for a number of queries.  The
    // lifecycle rules compare ISO calendar dates, so normalise every custom
    // transaction row just as `list` and `get` already do.  Without this a
    // value such as `Thu Jan 01 ...` is compared lexically to `2026-02-01`
    // and a valid future effective change is rejected.
    return (Array.isArray(result) ? result : (result?.rows || [])).map(normalize);
  };
  async function transaction(work) {
    // Production PostgreSQL exposes a pool so every statement shares one
    // checked-out client. The lightweight PGlite adapter used by focused
    // tests has no pool, but it still supports BEGIN/COMMIT on its query
    // connection; use it rather than silently running financial writes as
    // independent statements.
    const client = sql.pool?.connect ? await sql.pool.connect() : { query: sql.query.bind(sql), release() {} };
    let began = false;
    try {
      await client.query('BEGIN');
      began = true;
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (began) try { await client.query('ROLLBACK'); } catch { /* preserve the original failure */ }
      throw error;
    } finally { client.release(); }
  }
  const temporalEpisode = async (runner, workspace, employeeId, effectiveFrom) => {
    const [episode] = await queryRows(runner, `SELECT * FROM crm.hr_employment_episodes
      WHERE workspace_id = $1 AND employee_id = $2 AND status = 'Active'
        AND started_on <= $3::date AND (ended_on IS NULL OR ended_on >= $3::date)
      ORDER BY started_on DESC LIMIT 1`, [workspace, employeeId, effectiveFrom]);
    return episode || null;
  };
  const latestHistory = async (runner, table, workspace, employeeId, episodeId) => {
    const [row] = await queryRows(runner, `SELECT * FROM ${table}
      WHERE workspace_id = $1 AND employee_id = $2 AND employment_episode_id = $3
      ORDER BY effective_from DESC, created_at DESC LIMIT 1`, [workspace, employeeId, episodeId]);
    return row || null;
  };
  return {
    async list(workspace, kind, { from, to, eq = {} } = {}) {
      const params = [workspace]; const where = ['workspace_id = $1'];
      for (const [key, value] of Object.entries(eq)) {
        if (value === undefined) continue;
        if (UUID_COLUMNS.has(key) && !uuid(value)) return [];
        params.push(value); where.push(`${key} = $${params.length}`);
      }
      if (kind === 'leaves') {
        if (from) { params.push(from); where.push(`end_date >= $${params.length}::date`); }
        if (to) { params.push(to); where.push(`start_date <= $${params.length}::date`); }
      } else if (RANGE_COLUMN[kind]) {
        if (from) { params.push(from); where.push(`${RANGE_COLUMN[kind]} >= $${params.length}::date`); }
        if (to) { params.push(to); where.push(`${RANGE_COLUMN[kind]} <= $${params.length}::date`); }
      }
      return rowsOf(await sql.query(`SELECT ${selectList(kind)} FROM ${TABLES[kind].table} WHERE ${where.join(' AND ')} ORDER BY ${TABLES[kind].order}`, params));
    },
    async get(workspace, kind, rowId) {
      if (!uuid(rowId)) return null;
      return normalize((await sql.query(`SELECT ${selectList(kind)} FROM ${TABLES[kind].table} WHERE workspace_id = $1 AND id = $2`, [workspace, rowId]))[0]);
    },
    async create(workspace, kind, input, actorKey) {
      assertIds(input);
      const row = { workspace_id: workspace, ...input };
      // These accounting ledgers use their own accountable actor columns;
      // do not add a generic created_by field that their schema does not own.
      if (!['device_users', 'audit_events', 'leave_policies', 'payroll_adjustment_requests', 'overtime_payroll_allocations'].includes(kind)) row.created_by = uuid(actorKey);
      const columns = Object.keys(row);
      const values = columns.map(column => row[column]);
      try {
        const [created] = await sql.query(`INSERT INTO ${TABLES[kind].table} (${columns.join(', ')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING id`, values);
        return this.get(workspace, kind, created.id);
      } catch (error) { return translate(kind)(error); }
    },
    async update(workspace, kind, rowId, patch) {
      if (!uuid(rowId)) return null;
      assertIds(patch);
      const columns = Object.keys(patch);
      const touch = ['holidays', 'punches', 'corrections', 'leave_day_charges', 'overtime_payroll_allocations'].includes(kind) ? '' : ', updated_at = now()';
      try {
        const rows = await sql.query(`UPDATE ${TABLES[kind].table} SET ${columns.map((column, index) => `${column} = $${index + 3}`).join(', ')}${touch} WHERE workspace_id = $1 AND id = $2 RETURNING id`, [workspace, rowId, ...columns.map(column => patch[column])]);
        return rows[0] ? this.get(workspace, kind, rowId) : null;
      } catch (error) { return translate(kind)(error); }
    },
    async remove(workspace, kind, rowId) {
      if (!uuid(rowId)) return false;
      return (await sql.query(`DELETE FROM ${TABLES[kind].table} WHERE workspace_id = $1 AND id = $2 RETURNING id`, [workspace, rowId])).length > 0;
    },
    async setRoster(workspace, entries, actorKey) {
      const keys = new Set();
      for (const entry of entries) {
        if (!uuid(entry.employee_id)) throw new ValidationError('Employee was not found.');
        const key = `${entry.employee_id}|${entry.work_date}`;
        if (keys.has(key)) throw new ValidationError('A roster change can only include one assignment for each employee and date.');
        keys.add(key);
        if (entry.assignment !== 'default' && entry.assignment !== 'off' && !uuid(entry.assignment)) throw new ValidationError('Shift was not found.');
      }
      try {
        await transaction(async runner => {
          for (const entry of entries) {
            if (entry.assignment === 'default') {
              await runner.query('DELETE FROM crm.hr_roster WHERE workspace_id = $1 AND employee_id = $2 AND work_date = $3::date', [workspace, entry.employee_id, entry.work_date]);
              continue;
            }
            const shiftId = entry.assignment === 'off' ? null : uuid(entry.assignment);
            await runner.query(`INSERT INTO crm.hr_roster (workspace_id, employee_id, work_date, shift_id, is_off, note, created_by) VALUES ($1, $2, $3::date, $4, $5, $6, $7)
              ON CONFLICT (employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, is_off = EXCLUDED.is_off, note = EXCLUDED.note, updated_at = now()`, [workspace, entry.employee_id, entry.work_date, shiftId, entry.assignment === 'off', entry.note || null, uuid(actorKey)]);
          }
        });
      } catch (error) { translate('roster')(error); }
    },
    async decideShiftSwapWithRoster(workspace, swapId, expected, patch, entries, actorKey) {
      if (!uuid(swapId)) return null;
      assertIds(patch);
      const keys = new Set();
      for (const entry of entries) {
        if (!uuid(entry.employee_id)) throw new ValidationError('Employee was not found.');
        const key = `${entry.employee_id}|${entry.work_date}`;
        if (keys.has(key)) throw new ValidationError('A roster change can only include one assignment for each employee and date.');
        keys.add(key);
        if (entry.assignment !== 'default' && entry.assignment !== 'off' && !uuid(entry.assignment)) throw new ValidationError('Shift was not found.');
      }
      try {
        const decidedId = await transaction(async runner => {
          const [swap] = await queryRows(runner, `SELECT * FROM crm.hr_shift_swaps
            WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [workspace, swapId]);
          if (!swap) return null;
          if (swap.status !== 'pending') throw new ValidationError('A decided shift swap cannot be changed.');
          for (const [field, value] of Object.entries(expected || {})) {
            if (swap[field] !== value) throw new ValidationError('The shift swap changed while it was being reviewed. Refresh and try again.');
          }
          for (const entry of entries) {
            if (entry.assignment === 'default') {
              await runner.query('DELETE FROM crm.hr_roster WHERE workspace_id = $1 AND employee_id = $2 AND work_date = $3::date', [workspace, entry.employee_id, entry.work_date]);
              continue;
            }
            const shiftId = entry.assignment === 'off' ? null : uuid(entry.assignment);
            await runner.query(`INSERT INTO crm.hr_roster (workspace_id, employee_id, work_date, shift_id, is_off, note, created_by) VALUES ($1, $2, $3::date, $4, $5, $6, $7)
              ON CONFLICT (employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, is_off = EXCLUDED.is_off, note = EXCLUDED.note, updated_at = now()`, [workspace, entry.employee_id, entry.work_date, shiftId, entry.assignment === 'off', entry.note || null, uuid(actorKey)]);
          }
          const columns = Object.keys(patch);
          const [updated] = await queryRows(runner, `UPDATE crm.hr_shift_swaps
            SET ${columns.map((column, index) => `${column} = $${index + 3}`).join(', ')}, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND status = 'pending' RETURNING id`, [workspace, swapId, ...columns.map(column => patch[column])]);
          if (!updated) throw new ValidationError('The shift swap changed while it was being reviewed. Refresh and try again.');
          return updated.id;
        });
        return decidedId ? this.get(workspace, 'shift_swaps', decidedId) : null;
      } catch (error) { return translate('shift_swaps')(error); }
    },
    async insertPunches(workspace, rows) {
      let inserted = 0;
      for (const row of rows) {
        const result = await sql.query(`INSERT INTO crm.hr_punches (workspace_id, device_id, device_pin, punched_at, local_date, status_code, verify_mode, source) VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8)
          ON CONFLICT (workspace_id, device_pin, punched_at) DO NOTHING RETURNING id`, [workspace, uuid(row.device_id), row.device_pin, row.punched_at, row.local_date, row.status_code || null, row.verify_mode || null, row.source || 'device']);
        inserted += result.length;
      }
      return inserted;
    },
    async upsertDeviceUsers(workspace, deviceId, rows) {
      for (const row of rows) {
        await sql.query(`INSERT INTO crm.hr_device_users (workspace_id, device_pin, name, device_id) VALUES ($1, $2, $3, $4)
          ON CONFLICT (workspace_id, device_pin) DO UPDATE SET name = COALESCE(EXCLUDED.name, crm.hr_device_users.name), device_id = EXCLUDED.device_id, updated_at = now()`, [workspace, row.device_pin, row.name, uuid(deviceId)]);
      }
    },
    async lifecycle(workspace, employeeId) {
      const employee = await this.get(workspace, 'employees', employeeId);
      if (!employee) return null;
      const [episodes, jobs, pins, compensation] = await Promise.all([
        this.list(workspace, 'employment_episodes', { eq: { employee_id: employeeId } }),
        this.list(workspace, 'employee_job_history', { eq: { employee_id: employeeId } }),
        this.list(workspace, 'employee_pin_history', { eq: { employee_id: employeeId } }),
        this.list(workspace, 'employee_compensation_history', { eq: { employee_id: employeeId } })
      ]);
      return { employee, episodes, jobs, pins, compensation };
    },
    async createLifecycleEmployee(workspace, input, actorKey, currentDate) {
      if (input.status === 'Inactive') throw new ValidationError('Create an active employee record, then end the employment episode with an effective date.');
      assertIds(input);
      const startedOn = input.joined_on || currentDate;
      const actorId = uuid(actorKey);
      try {
        const employeeId = await transaction(async runner => {
          const [employee] = await queryRows(runner, `INSERT INTO crm.hr_employees (
            workspace_id, full_name, employee_code, device_pin, crm_user_key, department,
            designation, phone, shift_id, weekly_off_days, joined_on, status, basic_salary,
            lifecycle_history_state, created_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::date, 'Active', $12, 'verified', $13)
          RETURNING id`, [workspace, input.full_name, input.employee_code || null, input.device_pin || null, input.crm_user_key || null, input.department || null, input.designation || null, input.phone || null, uuid(input.shift_id), input.weekly_off_days || [0], startedOn, Number(input.basic_salary) || 0, actorId]);
          const [episode] = await queryRows(runner, `INSERT INTO crm.hr_employment_episodes (
            workspace_id, employee_id, episode_number, started_on, status, source, created_by
          ) VALUES ($1, $2, 1, $3::date, 'Active', 'manual', $4) RETURNING id`, [workspace, employee.id, startedOn, actorId]);
          await queryRows(runner, `INSERT INTO crm.hr_employee_job_history (
            workspace_id, employee_id, employment_episode_id, effective_from, department,
            designation, shift_id, weekly_off_days, source, change_reason, created_by
          ) VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, 'manual', 'Initial employment terms.', $9)`, [workspace, employee.id, episode.id, startedOn, input.department || null, input.designation || null, uuid(input.shift_id), input.weekly_off_days || [0], actorId]);
          await queryRows(runner, `INSERT INTO crm.hr_employee_pin_history (
            workspace_id, employee_id, employment_episode_id, device_pin, effective_from,
            source, change_reason, created_by
          ) VALUES ($1, $2, $3, $4, $5::date, 'manual', 'Initial biometric PIN.', $6)`, [workspace, employee.id, episode.id, input.device_pin || null, startedOn, actorId]);
          await queryRows(runner, `INSERT INTO crm.hr_employee_compensation_history (
            workspace_id, employee_id, employment_episode_id, monthly_basic_salary,
            effective_from, approval_status, reason, source, requested_by, reviewed_by,
            reviewed_at, review_note
          ) VALUES ($1, $2, $3, $4, $5::date, 'approved',
            'Initial Payroll baseline at onboarding.', 'manual', NULL, $6, now(),
            'Opening employment compensation baseline.')`, [workspace, employee.id, episode.id, Number(input.basic_salary) || 0, startedOn, actorId]);
          return employee.id;
        });
        return this.get(workspace, 'employees', employeeId);
      } catch (error) { return translate('employees')(error); }
    },
    async addJobHistory(workspace, employeeId, input, actorKey, currentDate) {
      if (!uuid(employeeId)) throw new ValidationError('Employee was not found.');
      assertIds(input);
      try {
        const id = await transaction(async runner => {
          const episode = await temporalEpisode(runner, workspace, employeeId, input.effective_from);
          if (!episode) throw new ValidationError('No active employment episode covers this effective date.');
          const current = await latestHistory(runner, 'crm.hr_employee_job_history', workspace, employeeId, episode.id);
          if (!current || input.effective_from <= String(current.effective_from).slice(0, 10)) throw new ValidationError('Choose an effective date after the current job terms.');
          const [created] = await queryRows(runner, `WITH closed AS (
              UPDATE crm.hr_employee_job_history
              SET effective_to = $4::date - 1
              WHERE workspace_id = $1 AND id = $2 AND effective_to IS NULL
              RETURNING id
            ) INSERT INTO crm.hr_employee_job_history (
              workspace_id, employee_id, employment_episode_id, effective_from,
              department, designation, shift_id, weekly_off_days, source, change_reason, created_by
            ) SELECT $1, $3, $5, $4::date, $6, $7, $8, $9, 'manual', $10, $11
              FROM closed RETURNING id`, [workspace, current.id, employeeId, input.effective_from, episode.id, input.department ?? current.department ?? null, input.designation ?? current.designation ?? null, uuid(input.shift_id ?? current.shift_id), input.weekly_off_days ?? current.weekly_off_days ?? [0], input.change_reason || null, uuid(actorKey)]);
          if (!created) throw new ValidationError('The current job terms changed. Refresh and try again.');
          if (input.effective_from <= currentDate) await queryRows(runner, `UPDATE crm.hr_employees SET department = $3, designation = $4, shift_id = $5, weekly_off_days = $6, lifecycle_history_state = 'verified', updated_at = now() WHERE workspace_id = $1 AND id = $2`, [workspace, employeeId, input.department ?? current.department ?? null, input.designation ?? current.designation ?? null, uuid(input.shift_id ?? current.shift_id), input.weekly_off_days ?? current.weekly_off_days ?? [0]]);
          return created.id;
        });
        return this.get(workspace, 'employee_job_history', id);
      } catch (error) { return translate('employee_job_history')(error); }
    },
    async addPinHistory(workspace, employeeId, input, actorKey, currentDate) {
      if (!uuid(employeeId)) throw new ValidationError('Employee was not found.');
      try {
        const id = await transaction(async runner => {
          const episode = await temporalEpisode(runner, workspace, employeeId, input.effective_from);
          if (!episode) throw new ValidationError('No active employment episode covers this effective date.');
          const current = await latestHistory(runner, 'crm.hr_employee_pin_history', workspace, employeeId, episode.id);
          if (!current || input.effective_from <= String(current.effective_from).slice(0, 10)) throw new ValidationError('Choose an effective date after the current PIN record.');
          const [created] = await queryRows(runner, `WITH closed AS (
              UPDATE crm.hr_employee_pin_history
              SET effective_to = $4::date - 1
              WHERE workspace_id = $1 AND id = $2 AND effective_to IS NULL
              RETURNING id
            ) INSERT INTO crm.hr_employee_pin_history (
              workspace_id, employee_id, employment_episode_id, device_pin,
              effective_from, source, change_reason, created_by
            ) SELECT $1, $3, $5, $6, $4::date, 'manual', $7, $8
              FROM closed RETURNING id`, [workspace, current.id, employeeId, input.effective_from, episode.id, input.device_pin ?? current.device_pin ?? null, input.change_reason || null, uuid(actorKey)]);
          if (!created) throw new ValidationError('The current PIN record changed. Refresh and try again.');
          if (input.effective_from <= currentDate) await queryRows(runner, `UPDATE crm.hr_employees SET device_pin = $3, lifecycle_history_state = 'verified', updated_at = now() WHERE workspace_id = $1 AND id = $2`, [workspace, employeeId, input.device_pin ?? current.device_pin ?? null]);
          return created.id;
        });
        return this.get(workspace, 'employee_pin_history', id);
      } catch (error) { return translate('employee_pin_history')(error); }
    },
    async endEmployment(workspace, employeeId, input, actorKey, currentDate) {
      if (!uuid(employeeId)) throw new ValidationError('Employee was not found.');
      try {
        const id = await transaction(async runner => {
          const episode = await temporalEpisode(runner, workspace, employeeId, input.effective_on);
          if (!episode || input.effective_on <= String(episode.started_on).slice(0, 10)) throw new ValidationError('Choose an employment end date after the episode start date.');
          const endDate = addDays(input.effective_on, -1);
          await queryRows(runner, `UPDATE crm.hr_employee_job_history SET effective_to = $3::date WHERE workspace_id = $1 AND employment_episode_id = $2 AND effective_to IS NULL`, [workspace, episode.id, endDate]);
          await queryRows(runner, `UPDATE crm.hr_employee_pin_history SET effective_to = $3::date WHERE workspace_id = $1 AND employment_episode_id = $2 AND effective_to IS NULL`, [workspace, episode.id, endDate]);
          await queryRows(runner, `UPDATE crm.hr_employee_compensation_history SET effective_to = $3::date WHERE workspace_id = $1 AND employment_episode_id = $2 AND approval_status = 'approved' AND effective_to IS NULL`, [workspace, episode.id, endDate]);
          const [updated] = await queryRows(runner, `UPDATE crm.hr_employment_episodes SET status = 'Separated', ended_on = $3::date, separation_reason = $4, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING id`, [workspace, episode.id, endDate, input.separation_reason || null]);
          if (!updated) throw new ValidationError('Employment episode could not be ended.');
          if (input.effective_on <= currentDate) await queryRows(runner, `UPDATE crm.hr_employees SET status = 'Inactive', device_pin = NULL, lifecycle_history_state = 'verified', updated_at = now() WHERE workspace_id = $1 AND id = $2`, [workspace, employeeId]);
          return updated.id;
        });
        return this.get(workspace, 'employment_episodes', id);
      } catch (error) { return translate('employment_episodes')(error); }
    },
    async rehireEmployee(workspace, employeeId, input, actorKey, currentDate) {
      if (!uuid(employeeId)) throw new ValidationError('Employee was not found.');
      assertIds(input);
      try {
        const id = await transaction(async runner => {
          const [employee] = await queryRows(runner, `SELECT * FROM crm.hr_employees WHERE workspace_id = $1 AND id = $2`, [workspace, employeeId]);
          if (!employee) throw new ValidationError('Employee was not found.');
          const [prior] = await queryRows(runner, `SELECT * FROM crm.hr_employment_episodes WHERE workspace_id = $1 AND employee_id = $2 AND status = 'Separated' AND ended_on < $3::date ORDER BY ended_on DESC LIMIT 1`, [workspace, employeeId, input.started_on]);
          if (!prior) throw new ValidationError('End the previous employment episode before recording a rehire.');
          const [overlap] = await queryRows(runner, `SELECT id FROM crm.hr_employment_episodes WHERE workspace_id = $1 AND employee_id = $2 AND status = 'Active' AND started_on <= $3::date LIMIT 1`, [workspace, employeeId, input.started_on]);
          if (overlap) throw new ValidationError('This employee already has an active employment episode on the selected date.');
          const [episode] = await queryRows(runner, `INSERT INTO crm.hr_employment_episodes (workspace_id, employee_id, episode_number, started_on, status, source, created_by)
            SELECT $1, $2, COALESCE(MAX(episode_number), 0) + 1, $3::date, 'Active', 'manual', $4
            FROM crm.hr_employment_episodes WHERE workspace_id = $1 AND employee_id = $2 RETURNING id`, [workspace, employeeId, input.started_on, uuid(actorKey)]);
          const priorJob = await latestHistory(runner, 'crm.hr_employee_job_history', workspace, employeeId, prior.id) || {};
          const priorPin = await latestHistory(runner, 'crm.hr_employee_pin_history', workspace, employeeId, prior.id) || {};
          const [priorComp] = await queryRows(runner, `SELECT * FROM crm.hr_employee_compensation_history WHERE workspace_id = $1 AND employee_id = $2 AND employment_episode_id = $3 AND approval_status = 'approved' ORDER BY effective_from DESC LIMIT 1`, [workspace, employeeId, prior.id]);
          const job = { department: input.department ?? priorJob.department ?? null, designation: input.designation ?? priorJob.designation ?? null, shift_id: uuid(input.shift_id ?? priorJob.shift_id), weekly_off_days: input.weekly_off_days ?? priorJob.weekly_off_days ?? [0] };
          const devicePin = input.device_pin ?? priorPin.device_pin ?? null;
          await queryRows(runner, `INSERT INTO crm.hr_employee_job_history (workspace_id, employee_id, employment_episode_id, effective_from, department, designation, shift_id, weekly_off_days, source, change_reason, created_by)
            VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,'manual','Rehire employment terms.',$9)`, [workspace, employeeId, episode.id, input.started_on, job.department, job.designation, job.shift_id, job.weekly_off_days, uuid(actorKey)]);
          await queryRows(runner, `INSERT INTO crm.hr_employee_pin_history (workspace_id, employee_id, employment_episode_id, device_pin, effective_from, source, change_reason, created_by)
            VALUES ($1,$2,$3,$4,$5::date,'manual','Rehire biometric PIN.',$6)`, [workspace, employeeId, episode.id, devicePin, input.started_on, uuid(actorKey)]);
          await queryRows(runner, `INSERT INTO crm.hr_employee_compensation_history (workspace_id, employee_id, employment_episode_id, monthly_basic_salary, effective_from, approval_status, reason, source, requested_by, reviewed_by, reviewed_at, review_note)
            VALUES ($1,$2,$3,$4,$5::date,'approved','Previously approved rehire compensation baseline.','manual',NULL,$6,now(),'Rehire baseline carried from the prior approved episode.')`, [workspace, employeeId, episode.id, Number(priorComp?.monthly_basic_salary || 0), input.started_on, uuid(actorKey)]);
          if (input.started_on <= currentDate) await queryRows(runner, `UPDATE crm.hr_employees SET status = 'Active', joined_on = $3::date, department = $4, designation = $5, shift_id = $6, weekly_off_days = $7, device_pin = $8, basic_salary = $9, lifecycle_history_state = 'verified', updated_at = now() WHERE workspace_id = $1 AND id = $2`, [workspace, employeeId, input.started_on, job.department, job.designation, job.shift_id, job.weekly_off_days, devicePin, Number(priorComp?.monthly_basic_salary || 0)]);
          return episode.id;
        });
        return this.get(workspace, 'employment_episodes', id);
      } catch (error) { return translate('employment_episodes')(error); }
    },
    async proposeCompensation(workspace, employeeId, input, actorKey) {
      if (!uuid(employeeId)) throw new ValidationError('Employee was not found.');
      try {
        const id = await transaction(async runner => {
          const episode = await temporalEpisode(runner, workspace, employeeId, input.effective_from);
          if (!episode) throw new ValidationError('No active employment episode covers this compensation effective date.');
          const [proposal] = await queryRows(runner, `INSERT INTO crm.hr_employee_compensation_history (
            workspace_id, employee_id, employment_episode_id, monthly_basic_salary,
            effective_from, approval_status, reason, source, requested_by
          ) VALUES ($1,$2,$3,$4,$5::date,'pending',$6,'manual',$7) RETURNING id`, [workspace, employeeId, episode.id, input.monthly_basic_salary, input.effective_from, input.reason, uuid(actorKey)]);
          return proposal.id;
        });
        return this.get(workspace, 'employee_compensation_history', id);
      } catch (error) { return translate('employee_compensation_history')(error); }
    },
    async decideCompensation(workspace, employeeId, changeId, input, actorKey, currentDate) {
      if (!uuid(employeeId)) throw new ValidationError('Employee was not found.');
      if (!uuid(changeId)) return null;
      try {
        const id = await transaction(async runner => {
          const [proposal] = await queryRows(runner, `SELECT * FROM crm.hr_employee_compensation_history WHERE workspace_id = $1 AND id = $2 AND employee_id = $3`, [workspace, changeId, employeeId]);
          if (!proposal) return null;
          if (proposal.approval_status !== 'pending') throw new ValidationError('This compensation proposal has already been decided.');
          const actorId = uuid(actorKey);
          if (proposal.requested_by && actorId && proposal.requested_by === actorId) throw new ValidationError('A different Payroll reviewer must approve or reject this compensation proposal.');
          if (input.approval_status === 'approved') {
            const [current] = await queryRows(runner, `SELECT * FROM crm.hr_employee_compensation_history WHERE workspace_id = $1 AND employee_id = $2 AND employment_episode_id = $3 AND approval_status = 'approved' ORDER BY effective_from DESC LIMIT 1`, [workspace, employeeId, proposal.employment_episode_id]);
            if (current && proposal.effective_from <= String(current.effective_from).slice(0, 10)) throw new ValidationError('Choose an effective date after the current approved compensation record.');
            if (current?.effective_to === null || current?.effective_to === undefined) await queryRows(runner, `UPDATE crm.hr_employee_compensation_history SET effective_to = $3::date - 1 WHERE workspace_id = $1 AND id = $2 AND effective_to IS NULL`, [workspace, current.id, proposal.effective_from]);
          }
          const [updated] = await queryRows(runner, `UPDATE crm.hr_employee_compensation_history SET approval_status = $4, reviewed_by = $5, reviewed_at = now(), review_note = $6 WHERE workspace_id = $1 AND id = $2 AND employee_id = $3 RETURNING id`, [workspace, changeId, employeeId, input.approval_status, actorId, input.review_note || null]);
          if (!updated) throw new ValidationError('Compensation proposal could not be decided.');
          if (input.approval_status === 'approved' && proposal.effective_from <= currentDate) await queryRows(runner, `UPDATE crm.hr_employees SET basic_salary = $3, lifecycle_history_state = 'verified', updated_at = now() WHERE workspace_id = $1 AND id = $2`, [workspace, employeeId, proposal.monthly_basic_salary]);
          return updated.id;
        });
        return id ? this.get(workspace, 'employee_compensation_history', id) : null;
      } catch (error) { return translate('employee_compensation_history')(error); }
    },
    async compensationQueue(workspace) { return this.list(workspace, 'employee_compensation_history', { eq: { approval_status: 'pending' } }); },
    async finalizePayrollWithOvertime(workspace, periodId, patch, actorKey, actorName) {
      if (!uuid(periodId)) return null;
      assertIds(patch);
      try {
        return await transaction(async runner => {
          const [period] = await queryRows(runner, `SELECT * FROM crm.hr_payroll_periods
            WHERE workspace_id = $1 AND id = $2 FOR UPDATE`, [workspace, periodId]);
          if (!period) return null;
          if (period.status === 'finalized') throw new ValidationError('A finalized payroll period cannot be changed.');
          const { from, to } = payrollPeriodBounds(period);
          const [approved, allocations, slips] = await Promise.all([
            queryRows(runner, `SELECT * FROM crm.hr_overtime
              WHERE workspace_id = $1 AND work_date >= $2::date AND work_date <= $3::date AND status = 'approved'
              ORDER BY employee_id, work_date, id FOR UPDATE`, [workspace, from, to]),
            queryRows(runner, 'SELECT overtime_id FROM crm.hr_overtime_payroll_allocations WHERE workspace_id = $1', [workspace]),
            queryRows(runner, 'SELECT * FROM crm.hr_payslips WHERE workspace_id = $1 AND period_id = $2', [workspace, periodId])
          ]);
          const allocated = new Set(allocations.map(item => item.overtime_id));
          if (approved.some(item => allocated.has(item.id))) throw new ValidationError('Approved overtime already has a payroll allocation and must be reconciled before finalizing this payroll period.');
          const plan = overtimeAllocationPlan(approved, slips);
          const columns = Object.keys(patch);
          const [updated] = await queryRows(runner, `UPDATE crm.hr_payroll_periods
            SET ${columns.map((column, index) => `${column} = $${index + 3}`).join(', ')}, updated_at = now()
            WHERE workspace_id = $1 AND id = $2
            RETURNING *`, [workspace, periodId, ...columns.map(column => patch[column])]);
          if (!updated) return null;
          const actorId = uuid(actorKey);
          const created = [];
          for (const entry of plan) {
            const [allocation] = await queryRows(runner, `INSERT INTO crm.hr_overtime_payroll_allocations (
              workspace_id, overtime_id, payroll_period_id, employee_id, allocated_minutes,
              allocated_amount, allocated_by, allocated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING *`, [
              workspace, entry.overtime.id, periodId, entry.employee_id, entry.allocated_minutes,
              entry.allocated_amount, actorId
            ]);
            const [paid] = await queryRows(runner, `UPDATE crm.hr_overtime SET status = 'paid', updated_at = now()
              WHERE workspace_id = $1 AND id = $2 AND status = 'approved' RETURNING id`, [workspace, entry.overtime.id]);
            if (!paid) throw new ValidationError('Approved overtime could not be marked paid. No payroll changes were saved.');
            created.push(allocation);
          }
          const audit = payrollFinalizationAudit(updated, created.length, actorId, actorName);
          const [auditRow] = await queryRows(runner, `INSERT INTO crm.hr_audit_events (
            workspace_id, actor_user_id, actor_name, action, resource, resource_id,
            employee_id, summary, metadata
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) RETURNING *`, [
            workspace, audit.actor_user_id, audit.actor_name, audit.action, audit.resource,
            audit.resource_id, audit.employee_id, audit.summary, audit.metadata
          ]);
          return { period: normalize(updated), allocations: rowsOf(created), audit: normalize(auditRow) };
        });
      } catch (error) { return translate('overtime_payroll_allocations')(error); }
    },
    async findDevice(workspace, serialNumber) { return normalize((await sql.query('SELECT * FROM crm.hr_devices WHERE workspace_id = $1 AND serial_number = $2', [workspace, serialNumber]))[0]); },
    async recentPunches(workspace, limit) { return rowsOf(await sql.query('SELECT *, local_date::text AS local_date FROM crm.hr_punches WHERE workspace_id = $1 ORDER BY punched_at DESC LIMIT $2', [workspace, limit])); }
  };
}

// ---------------------------------------------------------------- API
function csvCell(value) { const textValue = String(value ?? ''); return /[",\n]/.test(textValue) ? `"${textValue.replace(/"/g, '""')}"` : textValue; }
const hours = minutes => Math.round(minutes / 6) / 10;

function createHrApi({ store, json, readBody, sendText, listCrmUsers = async () => [], now = () => Date.now(), tz = DEFAULT_OFFSET, onlineWindowMs = 5 * 60 * 1000 }) {
  const userKey = user => user.db_id || user.id;
  const copyPlanActor = user => String(userKey(user) || '');
  const copyPlanClock = () => {
    const value = Number(now());
    return Number.isFinite(value) ? value : Date.now();
  };
  const copyPlanSignature = encodedPayload => crypto.createHmac('sha256', HR_ROSTER_COPY_PLAN_SECRET)
    .update(`hr-roster-copy-plan.v1.${encodedPayload}`)
    .digest();
  const copyPlanEntries = entries => entries.map(entry => ({
    employee_id: entry.employee_id,
    work_date: entry.work_date,
    assignment: entry.assignment,
    note: entry.note || null
  }));
  function mintCopyPlanToken(workspace, user, copied, plan) {
    const issuedAt = copyPlanClock();
    const payload = {
      v: 1,
      purpose: 'hr-roster-copy-week',
      workspace: String(workspace),
      actor: copyPlanActor(user),
      issued_at: issuedAt,
      expires_at: issuedAt + HR_ROSTER_COPY_PLAN_TTL_MS,
      source_from: copied.source_from,
      target_from: copied.target_from,
      note: plan.note || null,
      entries: copyPlanEntries(plan.entries)
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `rcp1.${encodedPayload}.${copyPlanSignature(encodedPayload).toString('hex')}`;
  }
  function verifiedCopyPlanToken(workspace, user, suppliedToken) {
    const token = text(120000)(suppliedToken);
    if (!token) throw new ValidationError('A reviewed copy plan token is required. Preview the copy again before applying it.');
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'rcp1' || !/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[0-9a-f]{64}$/i.test(parts[2])) {
      throw new ValidationError('The copy plan token is invalid. Preview the copy again before applying it.');
    }
    const suppliedSignature = Buffer.from(parts[2], 'hex');
    const expectedSignature = copyPlanSignature(parts[1]);
    if (suppliedSignature.length !== expectedSignature.length || !crypto.timingSafeEqual(suppliedSignature, expectedSignature)) {
      throw new ValidationError('The copy plan token is invalid. Preview the copy again before applying it.');
    }
    let payload;
    try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { throw new ValidationError('The copy plan token is invalid. Preview the copy again before applying it.'); }
    const issuedAt = Number(payload?.issued_at);
    const expiresAt = Number(payload?.expires_at);
    const validEnvelope = payload?.v === 1
      && payload?.purpose === 'hr-roster-copy-week'
      && payload?.workspace === String(workspace)
      && payload?.actor === copyPlanActor(user)
      && Number.isFinite(issuedAt)
      && Number.isFinite(expiresAt)
      && expiresAt > issuedAt
      && expiresAt - issuedAt <= HR_ROSTER_COPY_PLAN_TTL_MS
      && expiresAt >= copyPlanClock()
      && isDate(payload?.source_from)
      && isDate(payload?.target_from)
      && Array.isArray(payload?.entries)
      && payload.entries.length > 0
      && payload.entries.length <= 500;
    if (!validEnvelope) throw new ValidationError('The copy plan token is expired or does not belong to this reviewer. Preview the copy again before applying it.');
    return payload;
  }
  const forbid = res => json(res, 403, { error: 'Access denied — insufficient permission' });
  const today = () => localDate(now(), tz);
  const employeeForViewer = (employee, user) => {
    if (!employee || canAccessScreen(user, 'hr-payroll')) return employee;
    const { basic_salary, ...safeEmployee } = employee;
    return safeEmployee;
  };

  // The master employee row is an identity record. These helpers deliberately
  // resolve operating terms from dated history so an edit made today cannot
  // rewrite a prior attendance day or payroll period.
  const employeeLifecycle = (workspace, employeeId) => store.lifecycle(workspace, employeeId);
  const lifecycleTerms = lifecycle => ({
    episodes: lifecycle?.episodes || [],
    jobHistory: lifecycle?.jobs || [],
    pinHistory: lifecycle?.pins || [],
    compensationHistory: lifecycle?.compensation || []
  });
  const currentEmployeeFromLifecycle = lifecycle => {
    if (!lifecycle?.employee) return null;
    return employeeAsOf(lifecycle.employee, today(), lifecycleTerms(lifecycle));
  };
  const safeEmploymentHistory = (lifecycle, user) => {
    if (!lifecycle) return null;
    const history = {
      history_state: lifecycle.employee?.lifecycle_history_state || 'legacy_inferred',
      episodes: lifecycle.episodes || [],
      job_terms: lifecycle.jobs || [],
      pins: lifecycle.pins || []
    };
    // Compensation is intentionally absent (not merely blank) for staff who
    // do not have payroll access.
    if (canAccessScreen(user, 'hr-payroll')) history.compensation = lifecycle.compensation || [];
    return history;
  };
  const hasOwn = (input, field) => Object.prototype.hasOwnProperty.call(input || {}, field);
  const employeeTemporalFields = input => TEMPORAL_EMPLOYEE_FIELDS.filter(field => hasOwn(input, field));
  const temporalFieldMessage = fields => `Use an effective-dated employment action for ${fields.map(field => field.replace(/_/g, ' ')).join(', ')}.`;
  const payrollMonthsAffectedFrom = effectiveDate => {
    if (!effectiveDate) return [];
    return effectiveDate <= today() ? payrollMonthsInRange(effectiveDate, today()) : [payrollMonthForDate(effectiveDate)];
  };
  const requireFirstFuturePayrollMonth = effectiveDate => {
    if (!effectiveDate || effectiveDate <= today() || !effectiveDate.endsWith('-01')) {
      throw new ValidationError('Salary changes must be scheduled for the first day of a future payroll month.');
    }
  };

  // Audit entries are intentionally append-only. They provide a compact,
  // human-readable evidence trail without copying financial amounts,
  // credentials, CRM contact data, or free-text HR notes into a second store.
  async function recordAudit(workspace, user, { action, resource, resourceId = null, employeeId = null, summary, metadata = {} }) {
    const asUuid = value => UUID_PATTERN.test(String(value || '')) ? String(value) : null;
    await store.create(workspace, 'audit_events', {
      actor_user_id: asUuid(userKey(user)),
      actor_name: text(160)(user?.full_name || user?.name || '') || null,
      action: required('Audit action', 80)(action),
      resource: required('Audit resource', 80)(resource),
      resource_id: asUuid(resourceId),
      employee_id: asUuid(employeeId),
      summary: required('Audit summary', 500)(summary),
      metadata: JSON.stringify(metadata)
    });
  }

  // HR needs a deliberately narrow view of the CRM directory.  It is enough to
  // establish a workforce identity, but never exposes account credentials,
  // phone numbers, screen access, or other user-management data.
  const crmUserReference = item => {
    const id = String(item?.id || '').trim();
    if (!id) return null;
    return {
      id,
      full_name: String(item.full_name || '').trim() || 'Unnamed CRM user',
      role: String(item.role || '').trim() || 'user',
      team_name: String(item.team_name || '').trim() || null,
      status: String(item.status || 'active').trim() || 'active'
    };
  };

  async function crmDirectory(workspace, user) {
    const [employees, rawUsers] = await Promise.all([
      store.list(workspace, 'employees'),
      listCrmUsers(workspace, user)
    ]);
    const linkedEmployeeByUser = new Map(employees.filter(employee => employee.crm_user_key).map(employee => [String(employee.crm_user_key), employee]));
    const users = (Array.isArray(rawUsers) ? rawUsers : []).map(crmUserReference).filter(Boolean).map(crmUser => ({
      ...crmUser,
      linked_employee_id: linkedEmployeeByUser.get(crmUser.id)?.id || null,
      linked_employee_name: linkedEmployeeByUser.get(crmUser.id)?.full_name || null
    }));
    return { users, employees };
  }

  async function validateCrmUserLink(workspace, user, input, employeeId = null) {
    if (!Object.prototype.hasOwnProperty.call(input, 'crm_user_key')) return;
    const crmUserKey = input.crm_user_key;
    if (!crmUserKey) return;
    const directory = await crmDirectory(workspace, user);
    if (!directory.users.some(crmUser => crmUser.id === crmUserKey)) throw new ValidationError('Select a CRM user from the workforce directory.');
    const linked = directory.employees.find(employee => String(employee.crm_user_key || '') === crmUserKey && employee.id !== employeeId);
    if (linked) throw new ValidationError(`This CRM user is already linked to ${linked.full_name || 'another employee'}.`);
  }

  async function validateLeaveQuotaForApproval(workspace, leave, excludeLeaveId = null) {
    if (!QUOTA_MANAGED_LEAVE_TYPES.includes(leave.leave_type)) return;
    const firstYear = Number(leave.start_date.slice(0, 4));
    const lastYear = Number(leave.end_date.slice(0, 4));
    const [quotas, leaves, employee, policies, holidays, recordedCharges] = await Promise.all([
      store.list(workspace, 'leave_quotas', { eq: { employee_id: leave.employee_id } }),
      store.list(workspace, 'leaves', { from: `${firstYear}-01-01`, to: `${lastYear}-12-31`, eq: { employee_id: leave.employee_id } }),
      store.get(workspace, 'employees', leave.employee_id),
      store.list(workspace, 'leave_policies'),
      store.list(workspace, 'holidays', { from: `${firstYear}-01-01`, to: `${lastYear}-12-31` }),
      store.list(workspace, 'leave_day_charges', { from: `${firstYear}-01-01`, to: `${lastYear}-12-31`, eq: { employee_id: leave.employee_id } })
    ]);
    const policy = policies[0] || null;
    const activeChargeByLeave = new Map();
    recordedCharges.filter(charge => !charge.voided_at).forEach(charge => {
      if (!activeChargeByLeave.has(charge.leave_id)) activeChargeByLeave.set(charge.leave_id, []);
      activeChargeByLeave.get(charge.leave_id).push(charge);
    });
    const chargeableDaysWithin = (item, year) => {
      const from = String(year) + '-01-01';
      const to = String(year) + '-12-31';
      const recorded = activeChargeByLeave.get(item.id);
      if (recorded?.length) return recorded
        .filter(charge => charge.charge_date >= from && charge.charge_date <= to)
        .reduce((total, charge) => total + Number(charge.charge_units || 0), 0);
      return leaveChargePlan(item, { employee, holidays, policy }).charges
        .filter(charge => charge.charge_date >= from && charge.charge_date <= to)
        .reduce((total, charge) => total + Number(charge.charge_units || 0), 0);
    };

    for (let year = firstYear; year <= lastYear; year += 1) {
      const requestedDays = chargeableDaysWithin(leave, year);
      if (!requestedDays) continue;
      const quota = quotas.find(row => Number(row.year) === year && row.leave_type === leave.leave_type);
      if (!quota) {
        const article = /^[aeiou]/i.test(leave.leave_type) ? 'an' : 'a';
        throw new ValidationError(`Allocate ${article} ${leave.leave_type} leave quota for ${year} before approving this request.`);
      }
      const approvedDays = leaves
        .filter(item => item.id !== excludeLeaveId && item.status === 'Approved' && item.leave_type === leave.leave_type)
        .reduce((total, item) => total + chargeableDaysWithin(item, year), 0);
      const entitlement = Number(quota.quota_days) + Number(quota.carried_days);
      const available = entitlement - approvedDays;
      if (requestedDays > available) {
        throw new ValidationError(`Cannot approve ${leave.leave_type} leave for ${year}: ${Math.max(0, available).toFixed(1)} day${available === 1 ? '' : 's'} available, ${requestedDays.toFixed(1)} requested.`);
      }
    }
  }

  // Pending and approved leave requests reserve the same operational window.
  // An explicit override is retained on the record and is the only way to
  // deliberately create a conflicting interval.
  async function assertLeaveIntervalAvailable(workspace, leave, excludeLeaveId = null) {
    if (leave.override_reason) return;
    const rows = await store.list(workspace, 'leaves', {
      from: leave.start_date,
      to: leave.end_date,
      eq: { employee_id: leave.employee_id }
    });
    const conflictRow = rows.find(item => item.id !== excludeLeaveId
      && ['Pending', 'Approved'].includes(item.status)
      && item.start_date <= leave.end_date
      && item.end_date >= leave.start_date);
    if (conflictRow) throw conflict('This leave request overlaps an active leave interval for the employee.');
  }

  async function leaveAccountingPlan(workspace, leave, employee) {
    const [policies, holidays] = await Promise.all([
      store.list(workspace, 'leave_policies'),
      store.list(workspace, 'holidays', { from: leave.start_date, to: leave.end_date })
    ]);
    const policy = policies[0] || null;
    const plan = leaveChargePlan(leave, { employee, holidays, policy });
    return {
      ...plan,
      policy,
      policy_explanation: plan.policy_configured
        ? 'Configured ' + plan.calculation_basis + ' leave policy applied to this request.'
        : 'Legacy calendar calculation shown until a leave charging policy is configured.'
    };
  }

  async function recordLeaveCharges(workspace, leave, employee, actorKey) {
    if (leave.status !== 'Approved') return [];
    const [plan, existing] = await Promise.all([
      leaveAccountingPlan(workspace, leave, employee),
      store.list(workspace, 'leave_day_charges', { from: leave.start_date, to: leave.end_date, eq: { leave_id: leave.id } })
    ]);
    const existingDates = new Set(existing.map(item => item.charge_date));
    const policySnapshot = JSON.stringify({
      configured: plan.policy_configured,
      charge_basis: plan.calculation_basis,
      weekly_off_chargeable: plan.policy?.weekly_off_chargeable ?? null,
      holiday_chargeable: plan.policy?.holiday_chargeable ?? null,
      half_day_units: plan.policy?.half_day_units ?? null
    });
    const created = [];
    for (const charge of plan.charges) {
      if (existingDates.has(charge.charge_date)) continue;
      created.push(await store.create(workspace, 'leave_day_charges', {
        leave_id: leave.id,
        employee_id: leave.employee_id,
        charge_date: charge.charge_date,
        charge_units: charge.charge_units,
        calculation_basis: charge.calculation_basis,
        policy_snapshot: policySnapshot
      }, actorKey));
    }
    return created;
  }

  async function voidLeaveCharges(workspace, leave, actorKey, reason) {
    const charges = await store.list(workspace, 'leave_day_charges', {
      from: leave.start_date,
      to: leave.end_date,
      eq: { leave_id: leave.id }
    });
    const voided = [];
    for (const charge of charges.filter(item => !item.voided_at)) {
      const updated = await store.update(workspace, 'leave_day_charges', charge.id, {
        voided_by: actorKey,
        voided_at: new Date(now()).toISOString(),
        void_reason: reason
      });
      if (updated) voided.push(updated);
    }
    return voided;
  }

  const payrollMonthForDate = value => /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(String(value || '')) ? String(value).slice(0, 7) : null;
  const payrollMonthsInRange = (from, to) => {
    const first = payrollMonthForDate(from);
    const last = payrollMonthForDate(to);
    if (!first || !last || first > last) return [];
    const [firstYear, firstMonth] = first.split('-').map(Number);
    const [lastYear, lastMonth] = last.split('-').map(Number);
    const months = [];
    for (let index = firstYear * 12 + firstMonth - 1, end = lastYear * 12 + lastMonth - 1; index <= end; index += 1) {
      months.push(`${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`);
    }
    return months;
  };

  // Finalized payroll is a financial record, so its calculated sources must
  // remain stable too. Device punches are deliberately not blocked: they are
  // raw evidence, while any resulting financial adjustment belongs in a new
  // draft payroll period with its own documented approval trail.
  async function assertPayrollSourcesOpen(workspace, monthKeys, action) {
    const protectedMonths = [...new Set((monthKeys || []).filter(Boolean))];
    if (!protectedMonths.length) return;
    const periods = await store.list(workspace, 'payroll_periods');
    const finalized = periods.find(period => {
      const key = `${period.period_year}-${String(period.period_month).padStart(2, '0')}`;
      return String(period.status || '').toLowerCase() === 'finalized' && protectedMonths.includes(key);
    });
    if (finalized) {
      const month = `${String(finalized.period_month).padStart(2, '0')}/${finalized.period_year}`;
      throw new ValidationError(`Cannot ${action}: payroll for ${month} is finalized. Record a documented adjustment in a new draft payroll period.`);
    }
  }

  function complianceSnapshot(document, employee) {
    const expiryDate = document.expiry_date || null;
    const effectiveStatus = document.status === 'Archived' ? 'Archived' : expiryDate && expiryDate < today() ? 'Expired' : document.status;
    const daysToExpiry = expiryDate ? Math.round((Date.parse(`${expiryDate}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / DAY) : null;
    return {
      ...document,
      employee_name: employee?.full_name || 'Removed employee',
      employee_code: employee?.employee_code || null,
      department: employee?.department || null,
      effective_status: effectiveStatus,
      days_to_expiry: daysToExpiry,
      expiring_soon: effectiveStatus !== 'Archived' && daysToExpiry !== null && daysToExpiry >= 0 && daysToExpiry <= 30
    };
  }

  async function complianceRegister(workspace) {
    const [documents, employees] = await Promise.all([
      store.list(workspace, 'compliance_documents'),
      store.list(workspace, 'employees')
    ]);
    const employeeById = new Map(employees.map(employee => [employee.id, employee]));
    const rows = documents.map(document => complianceSnapshot(document, employeeById.get(document.employee_id)))
      .sort((a, b) => Number(b.effective_status === 'Expired') - Number(a.effective_status === 'Expired') || Number(b.expiring_soon) - Number(a.expiring_soon) || String(a.employee_name).localeCompare(String(b.employee_name)));
    const count = status => rows.filter(row => row.effective_status === status).length;
    return {
      summary: {
        total: rows.length,
        verified: count('Verified'),
        expiring_soon: rows.filter(row => row.expiring_soon).length,
        expired: count('Expired'),
        action_needed: rows.filter(row => ['Pending', 'Rejected', 'Expired'].includes(row.effective_status)).length
      },
      data: rows,
      employees: employees.map(employee => ({ id: employee.id, full_name: employee.full_name, employee_code: employee.employee_code || null, department: employee.department || null }))
    };
  }

  async function assetRegister(workspace) {
    const [assets, assignments, employees] = await Promise.all([
      store.list(workspace, 'assets'),
      store.list(workspace, 'asset_assignments'),
      store.list(workspace, 'employees')
    ]);
    const employeesById = new Map(employees.map(employee => [employee.id, employee]));
    const assetsById = new Map(assets.map(asset => [asset.id, asset]));
    const activeByAsset = new Map(assignments.filter(item => item.status === 'Assigned').map(item => [item.asset_id, item]));
    const rows = assets.map(asset => {
      const assignment = activeByAsset.get(asset.id) || null;
      const employee = assignment ? employeesById.get(assignment.employee_id) : null;
      return {
        ...asset,
        assignment_id: assignment?.id || null,
        assigned_on: assignment?.assigned_on || null,
        assigned_employee_id: employee?.id || null,
        assigned_employee_name: employee?.full_name || null,
        assigned_employee_code: employee?.employee_code || null
      };
    }).sort((a, b) => Number(b.status === 'Assigned') - Number(a.status === 'Assigned') || String(a.asset_tag).localeCompare(String(b.asset_tag)));
    const assignmentHistory = assignments.map(assignment => ({
      ...assignment,
      asset_tag: assetsById.get(assignment.asset_id)?.asset_tag || 'Removed asset',
      asset_name: assetsById.get(assignment.asset_id)?.name || 'Removed asset',
      employee_name: employeesById.get(assignment.employee_id)?.full_name || 'Removed employee'
    })).sort((a, b) => String(b.assigned_on || '').localeCompare(String(a.assigned_on || '')));
    return {
      summary: {
        total: rows.length,
        available: rows.filter(row => row.status === 'Available').length,
        assigned: rows.filter(row => row.status === 'Assigned').length,
        maintenance: rows.filter(row => row.status === 'Maintenance').length,
        retired: rows.filter(row => row.status === 'Retired').length
      },
      data: rows,
      assignments: assignmentHistory,
      employees: employees.filter(employee => employee.status === 'Active').map(employee => ({ id: employee.id, full_name: employee.full_name, employee_code: employee.employee_code || null, department: employee.department || null }))
    };
  }

  async function context(workspace, from, to, { employeeId } = {}) {
    const [employees, episodes, jobHistory, pinHistory, compensationHistory, shifts, roster, leaves, holidays, corrections, punches] = await Promise.all([
      store.list(workspace, 'employees'), store.list(workspace, 'employment_episodes'), store.list(workspace, 'employee_job_history'), store.list(workspace, 'employee_pin_history'), store.list(workspace, 'employee_compensation_history'),
      store.list(workspace, 'shifts'), store.list(workspace, 'roster', { from: addDays(from, -1), to }),
      store.list(workspace, 'leaves', { from, to }), store.list(workspace, 'holidays', { from, to }), store.list(workspace, 'corrections', { from, to }),
      store.list(workspace, 'punches', { from: addDays(from, -1), to: addDays(to, 1) })
    ]);
    const lifecycle = { episodes, jobHistory, pinHistory, compensationHistory };
    const resolveEmployee = (employee, date) => employeeAsOf(employee, date, lifecycle);
    const selected = employees.filter(item => !employeeId || item.id === employeeId);
    const linked = punches.map(punch => {
      const punchDate = punch.local_date || localDate(Date.parse(punch.punched_at), tz);
      const employee = selected.find(item => resolveEmployee(item, punchDate)?.device_pin && resolveEmployee(item, punchDate).device_pin === punch.device_pin);
      return { ...punch, employee_id: employee?.id || null };
    });
    const activeForDate = dateValue => selected.filter(item => resolveEmployee(item, dateValue).status === 'Active');
    return { employees, episodes, jobHistory, pinHistory, compensationHistory, shifts, roster, leaves, holidays, corrections, punches: linked, selected, resolveEmployee, activeForDate, active: activeForDate(to) };
  }

  async function attendance(workspace, from, to, options = {}) {
    const ctx = await context(workspace, from, to, options);
    const rows = computeAttendance({ employees: ctx.selected, shifts: ctx.shifts, roster: ctx.roster, leaves: ctx.leaves, holidays: ctx.holidays, corrections: ctx.corrections, punches: ctx.punches, from, to, now: now(), tz, resolveEmployeeForDate: ctx.resolveEmployee });
    const periods = await store.list(workspace, 'payroll_periods');
    const finalizedMonths = new Set(periods
      .filter(period => String(period.status || '').toLowerCase() === 'finalized')
      .map(period => String(period.period_year) + '-' + String(period.period_month).padStart(2, '0')));
    return {
      rows: rows.map(row => {
        const payrollClosed = finalizedMonths.has(String(row.work_date).slice(0, 7));
        return {
          ...row,
          payroll_closed: payrollClosed,
          adjustment_required: payrollClosed,
          calculation: { ...row.calculation, payroll_closed: payrollClosed, adjustment_required: payrollClosed }
        };
      }),
      ctx
    };
  }

  // The roster is a planning surface, not an attendance report. Keep its
  // read model independent from punches, corrections and calculated daily
  // attendance so a late arrival can never be mistaken for a planned shift.
  const rosterEntryKey = (employeeId, workDate) => `${employeeId}|${workDate}`;
  const rosterSafeEmployee = employee => ({
    id: employee.id,
    full_name: employee.full_name || 'Unnamed employee',
    employee_code: employee.employee_code || null,
    department: employee.department || null,
    designation: employee.designation || null,
    shift_id: employee.shift_id || null,
    weekly_off_days: Array.isArray(employee.weekly_off_days) ? employee.weekly_off_days : [],
    status: employee.status || 'Inactive'
  });
  const rosterSafeShift = shift => ({
    id: shift.id,
    name: shift.name,
    start_time: shift.start_time,
    end_time: shift.end_time,
    grace_minutes: shift.grace_minutes,
    break_minutes: shift.break_minutes,
    color: shift.color,
    status: shift.status
  });
  const rosterSafeEntry = entry => ({
    id: entry.id,
    employee_id: entry.employee_id,
    work_date: entry.work_date,
    shift_id: entry.shift_id || null,
    is_off: Boolean(entry.is_off),
    note: entry.note || null,
    updated_at: entry.updated_at || null
  });
  const rosterSafeLeave = leave => ({
    id: leave.id,
    employee_id: leave.employee_id,
    leave_type: leave.leave_type,
    start_date: leave.start_date,
    end_date: leave.end_date,
    status: leave.status
  });
  const rosterSafeHoliday = holiday => ({ id: holiday.id, holiday_date: holiday.holiday_date, name: holiday.name });

  async function rosterPlanningData(workspace, from, to) {
    const [employees, episodes, jobHistory, pinHistory, compensationHistory, shifts, roster, leaves, holidays] = await Promise.all([
      store.list(workspace, 'employees'),
      store.list(workspace, 'employment_episodes'),
      store.list(workspace, 'employee_job_history'),
      store.list(workspace, 'employee_pin_history'),
      store.list(workspace, 'employee_compensation_history'),
      store.list(workspace, 'shifts'),
      store.list(workspace, 'roster', { from, to }),
      store.list(workspace, 'leaves', { from, to }),
      store.list(workspace, 'holidays', { from, to })
    ]);
    const lifecycle = { episodes, jobHistory, pinHistory, compensationHistory };
    const approvedLeaves = leaves.filter(item => item.status === 'Approved');
    const leavesByEmployee = new Map();
    approvedLeaves.forEach(item => {
      if (!leavesByEmployee.has(item.employee_id)) leavesByEmployee.set(item.employee_id, []);
      leavesByEmployee.get(item.employee_id).push(item);
    });
    return {
      employees,
      shifts,
      roster,
      approvedLeaves,
      holidays,
      lifecycle,
      employeesById: new Map(employees.map(item => [item.id, item])),
      shiftsById: new Map(shifts.map(item => [item.id, item])),
      rosterByKey: new Map(roster.map(item => [rosterEntryKey(item.employee_id, item.work_date), item])),
      leavesByEmployee,
      holidaysByDate: new Map(holidays.map(item => [item.holiday_date, item]))
    };
  }

  function rosterConflictsForDay(employeeId, workDate, planData) {
    const conflicts = [];
    for (const leave of planData.leavesByEmployee.get(employeeId) || []) {
      if (leave.start_date <= workDate && leave.end_date >= workDate) {
        conflicts.push({
          type: 'approved_leave',
          employee_id: employeeId,
          work_date: workDate,
          leave_id: leave.id,
          leave_type: leave.leave_type,
          start_date: leave.start_date,
          end_date: leave.end_date
        });
      }
    }
    const holiday = planData.holidaysByDate.get(workDate);
    if (holiday) conflicts.push({
      type: 'holiday',
      employee_id: employeeId,
      work_date: workDate,
      holiday_id: holiday.id,
      holiday_name: holiday.name
    });
    return conflicts;
  }

  function plannedRosterDay(employee, workDate, planData) {
    const conflicts = rosterConflictsForDay(employee.id, workDate, planData);
    const common = {
      employee_id: employee.id,
      work_date: workDate,
      conflicts,
      conflict_count: conflicts.length,
      has_approved_leave: conflicts.some(item => item.type === 'approved_leave'),
      has_holiday: conflicts.some(item => item.type === 'holiday')
    };
    if (employee.status !== 'Active') {
      return { ...common, assignment: 'unavailable', shift_id: null, shift_name: null, is_off: false, schedule_source: 'unavailable', planned_state: 'unavailable', planned_status: 'Unavailable' };
    }
    const entry = planData.rosterByKey.get(rosterEntryKey(employee.id, workDate));
    if (entry?.is_off) {
      return { ...common, assignment: 'off', shift_id: null, shift_name: 'Off', is_off: true, schedule_source: 'roster', planned_state: 'off', planned_status: 'Off', roster_entry_id: entry.id, note: entry.note || null };
    }
    if (entry?.shift_id) {
      const shift = planData.shiftsById.get(entry.shift_id);
      if (!shift || String(shift.status || '').toLowerCase() === 'archived') {
        return { ...common, assignment: entry.shift_id, shift_id: entry.shift_id, shift_name: shift?.name || 'Unavailable shift', is_off: false, schedule_source: 'roster', planned_state: 'archived_shift', planned_status: 'Archived shift', roster_entry_id: entry.id, note: entry.note || null };
      }
      return { ...common, assignment: shift.id, shift_id: shift.id, shift_name: shift.name, is_off: false, schedule_source: 'roster', planned_state: 'assigned', planned_status: 'Scheduled', roster_entry_id: entry.id, note: entry.note || null };
    }
    if ((employee.weekly_off_days || [0]).map(Number).includes(weekday(workDate))) {
      return { ...common, assignment: 'off', shift_id: null, shift_name: 'Off', is_off: true, schedule_source: 'weekly', planned_state: 'weekly_off', planned_status: 'Off' };
    }
    const defaultShift = employee.shift_id ? planData.shiftsById.get(employee.shift_id) : null;
    if (defaultShift && String(defaultShift.status || '').toLowerCase() !== 'archived') {
      return { ...common, assignment: 'default', shift_id: defaultShift.id, shift_name: defaultShift.name, is_off: false, schedule_source: 'default', planned_state: 'default', planned_status: 'Scheduled' };
    }
    return { ...common, assignment: 'default', shift_id: null, shift_name: null, is_off: false, schedule_source: 'none', planned_state: defaultShift ? 'archived_default_shift' : 'unassigned', planned_status: defaultShift ? 'Archived default shift' : 'Unassigned' };
  }

  function rosterFilters(params) {
    const rawEmployeeId = params.get('employee_id');
    const rawShiftId = params.get('shift_id');
    return {
      employeeId: rawEmployeeId ? id('Employee filter')(rawEmployeeId) : null,
      department: text(120)(params.get('department')) || null,
      shiftId: rawShiftId ? id('Shift filter')(rawShiftId) : null
    };
  }

  async function rosterPlanner(workspace, from, to, filters = {}) {
    const planData = await rosterPlanningData(workspace, from, to);
    const dates = daysBetween(from, to);
    const department = String(filters.department || '').trim().toLowerCase();
    const selected = planData.employees.map(employee => {
      const dated = dates.map(workDate => employeeAsOf(employee, workDate, planData.lifecycle));
      const activeTerms = dated.filter(item => item.status === 'Active');
      return { employee, activeTerms, display: activeTerms[activeTerms.length - 1] || dated[dated.length - 1] || employee };
    }).filter(item => {
      if (!item.activeTerms.length) return false;
      if (filters.employeeId && item.employee.id !== filters.employeeId) return false;
      if (department && !item.activeTerms.some(term => String(term.department || '').trim().toLowerCase() === department)) return false;
      if (filters.shiftId && !item.activeTerms.some(term => term.shift_id === filters.shiftId)
        && !planData.roster.some(entry => entry.employee_id === item.employee.id && entry.shift_id === filters.shiftId && entry.work_date >= from && entry.work_date <= to)) return false;
      return true;
    });
    const selectedIds = new Set(selected.map(item => item.employee.id));
    const days = selected.flatMap(item => dates.map(workDate => plannedRosterDay(employeeAsOf(item.employee, workDate, planData.lifecycle), workDate, planData)));
    const conflicts = days.flatMap(day => day.conflicts);
    return {
      from,
      to,
      filters: { employee_id: filters.employeeId || null, department: filters.department || null, shift_id: filters.shiftId || null },
      employees: selected.map(item => rosterSafeEmployee(item.display)),
      shifts: planData.shifts.map(rosterSafeShift),
      entries: planData.roster.filter(entry => selectedIds.has(entry.employee_id) && entry.work_date >= from && entry.work_date <= to).map(rosterSafeEntry),
      days,
      holidays: planData.holidays.map(rosterSafeHoliday),
      leaves: planData.approvedLeaves.filter(item => selectedIds.has(item.employee_id)).map(rosterSafeLeave),
      conflicts
    };
  }

  function rosterPlanSummary(entries, conflicts) {
    const count = assignment => entries.filter(entry => entry.assignment === assignment).length;
    const assigned = entries.filter(entry => !['default', 'off'].includes(entry.assignment)).length;
    return {
      total: entries.length,
      employees: new Set(entries.map(entry => entry.employee_id)).size,
      default: count('default'),
      off: count('off'),
      assigned,
      shift: assigned,
      conflicts: conflicts.length
    };
  }

  function rosterReasonFrom(body) {
    const supplied = Object.prototype.hasOwnProperty.call(body || {}, 'note') ? body.note : body?.reason;
    return text(500)(supplied) || null;
  }

  async function prepareRosterPlan(workspace, body, { requireReason = false, requireConflictAcknowledgement = false, checkPayroll = false } = {}) {
    const input = body && typeof body === 'object' ? body : {};
    const rawEntries = Array.isArray(input.entries) ? input.entries : [];
    if (!rawEntries.length || rawEntries.length > 500) throw new ValidationError('Send between 1 and 500 roster changes.');
    const keys = new Set();
    const entries = rawEntries.map(rawEntry => {
      const employeeId = id('Employee')(rawEntry?.employee_id);
      if (!employeeId) throw new ValidationError('Employee is required for each roster change.');
      const workDate = date('Date')(rawEntry?.work_date);
      const suppliedAssignment = rawEntry?.assignment ?? (rawEntry?.is_off ? 'off' : rawEntry?.shift_id);
      const rawAssignment = String(suppliedAssignment || '').trim();
      const lowered = rawAssignment.toLowerCase();
      const assignment = ['default', 'off'].includes(lowered) ? lowered : rawAssignment;
      if (!assignment) throw new ValidationError('Choose a shift, Off or Default for each day.');
      const key = rosterEntryKey(employeeId, workDate);
      if (keys.has(key)) throw new ValidationError('A roster change can only include one assignment for each employee and date.');
      keys.add(key);
      return { employee_id: employeeId, work_date: workDate, assignment, note: text(300)(rawEntry?.note) || null };
    });
    const sortedDates = entries.map(item => item.work_date).sort();
    const planData = await rosterPlanningData(workspace, sortedDates[0], sortedDates.at(-1));
    for (const entry of entries) {
      const employee = planData.employeesById.get(entry.employee_id);
      if (!employee) throw new ValidationError('Employee was not found.');
      const effectiveEmployee = employeeAsOf(employee, entry.work_date, planData.lifecycle);
      if (effectiveEmployee.status !== 'Active') throw new ValidationError('Only active employees can receive roster assignments.');
      if (!['default', 'off'].includes(entry.assignment)) {
        const shift = planData.shiftsById.get(entry.assignment);
        if (!shift) throw new ValidationError('Shift was not found.');
        if (String(shift.status || '').toLowerCase() === 'archived') throw new ValidationError('An archived shift cannot be assigned to the roster.');
      }
    }
    const conflicts = entries.flatMap(entry => rosterConflictsForDay(entry.employee_id, entry.work_date, planData));
    const note = rosterReasonFrom(input);
    const requiresReason = entries.length > 1 && (!note || note.length < 8);
    const acknowledged = boolean('Conflict acknowledgement')(input.acknowledge_conflicts) === true;
    if (requireReason && requiresReason) throw new ValidationError('Give a reason of at least 8 characters for a multi-entry roster change.');
    if (requireConflictAcknowledgement && conflicts.length && !acknowledged) throw new ValidationError(`Review and acknowledge ${conflicts.length} approved leave or holiday conflict${conflicts.length === 1 ? '' : 's'} before saving roster changes.`);
    if (checkPayroll) await assertPayrollSourcesOpen(workspace, entries.map(entry => payrollMonthForDate(entry.work_date)), 'change this roster');
    return {
      entries,
      changes: entries,
      conflicts,
      note: note || entries.find(entry => entry.note)?.note || null,
      acknowledged,
      requires_acknowledgement: conflicts.length > 0 && !acknowledged,
      requires_reason: requiresReason,
      summary: rosterPlanSummary(entries, conflicts)
    };
  }

  async function copyRosterWeekEntries(workspace, body) {
    const input = body && typeof body === 'object' ? body : {};
    const sourceFrom = date('Source week start')(input.source_from);
    const targetFrom = date('Target week start')(input.target_from);
    if (sourceFrom === targetFrom) throw new ValidationError('Choose a different target week to copy this roster.');
    const sourceTo = addDays(sourceFrom, 6);
    const targetTo = addDays(targetFrom, 6);
    const from = sourceFrom < targetFrom ? sourceFrom : targetFrom;
    const to = sourceTo > targetTo ? sourceTo : targetTo;
    const planData = await rosterPlanningData(workspace, from, to);
    let selectedIds = null;
    if (input.employee_ids !== undefined) {
      if (!Array.isArray(input.employee_ids) || !input.employee_ids.length) throw new ValidationError('Employee IDs must be a non-empty list when supplied.');
      selectedIds = new Set(input.employee_ids.map(value => {
        const employeeId = id('Employee')(value);
        if (!employeeId) throw new ValidationError('Employee IDs must be valid.');
        return employeeId;
      }));
    }
    const targetDates = daysBetween(targetFrom, targetTo);
    const employees = planData.employees.filter(employee => {
      if (selectedIds && !selectedIds.has(employee.id)) return false;
      return targetDates.every(workDate => employeeAsOf(employee, workDate, planData.lifecycle).status === 'Active');
    });
    if (selectedIds && employees.length !== selectedIds.size) throw new ValidationError('Only active employees can receive copied roster assignments.');
    if (!employees.length) throw new ValidationError('No active employees are available for the target week.');
    const entries = employees.flatMap(employee => targetDates.map((workDate, offset) => {
      const source = planData.rosterByKey.get(rosterEntryKey(employee.id, addDays(sourceFrom, offset)));
      return {
        employee_id: employee.id,
        work_date: workDate,
        assignment: source?.is_off ? 'off' : source?.shift_id || 'default',
        // Operational notes (for example a prior shift swap) are not copied
        // into a new week. The copy action carries its own documented reason.
        note: null
      };
    }));
    return { source_from: sourceFrom, target_from: targetFrom, entries };
  }

  async function approvedShiftSwapRosterPlan(workspace, swap) {
    const planData = await rosterPlanningData(workspace, swap.swap_date, swap.swap_date);
    const requester = planData.employeesById.get(swap.requester_id);
    const swapWith = planData.employeesById.get(swap.swap_with_id);
    if (!requester || !swapWith) throw new ValidationError('Both employees must still exist before this shift swap can be approved.');
    const requesterDay = plannedRosterDay(employeeAsOf(requester, swap.swap_date, planData.lifecycle), swap.swap_date, planData);
    const swapWithDay = plannedRosterDay(employeeAsOf(swapWith, swap.swap_date, planData.lifecycle), swap.swap_date, planData);
    const valid = day => day.shift_id && ['assigned', 'default'].includes(day.planned_state) && !day.conflict_count;
    if (!valid(requesterDay) || !valid(swapWithDay)) throw new ValidationError('Both employees must still have an active, conflict-free planned shift on the swap date.');
    if (requesterDay.shift_id !== swap.requester_shift_id || swapWithDay.shift_id !== swap.swap_with_shift_id) {
      throw new ValidationError('The captured shift assignments are stale. Refresh the roster and submit a new swap request.');
    }
    return [
      { employee_id: swap.requester_id, work_date: swap.swap_date, assignment: swap.swap_with_shift_id, note: 'Approved shift swap' },
      { employee_id: swap.swap_with_id, work_date: swap.swap_date, assignment: swap.requester_shift_id, note: 'Approved shift swap' }
    ];
  }

  const deviceView = device => ({ ...device, online: Boolean(device.last_seen_at && now() - Date.parse(device.last_seen_at) < onlineWindowMs) });

  async function overview(workspace, params) {
    const day = params.get('date') || today();
    if (!isDate(day)) throw new ValidationError('Date must look like 2026-12-15.');
    const { rows, ctx } = await attendance(workspace, day, day);
    const devices = (await store.list(workspace, 'devices')).map(deviceView);
    const recent = await store.recentPunches(workspace, 15);
    const nameForPunch = punch => ctx.employees.find(employee => ctx.resolveEmployee(employee, punch.local_date || day).device_pin === punch.device_pin)?.full_name || null;
    return {
      date: day, summary: { employees: ctx.activeForDate(day).length, ...summarize(rows) }, rows,
      devices: { total: devices.length, online: devices.filter(item => item.online && item.status === 'Active').length, pending: devices.filter(item => item.status === 'Pending').length },
      recent_punches: recent.map(punch => ({ ...punch, employee_name: nameForPunch(punch), local_time: localTime(Date.parse(punch.punched_at), tz) })),
      pending_leaves: ctx.leaves.filter(item => item.status === 'Pending').length
    };
  }

  async function employee360Profile(workspace, user, employeeId) {
    const lifecycle = await employeeLifecycle(workspace, employeeId);
    if (!lifecycle?.employee) return null;
    const employee = lifecycle.employee;
    const effectiveEmployee = currentEmployeeFromLifecycle(lifecycle) || employee;
    const permissions = {
      attendance: canAccessScreen(user, 'hr-attendance'),
      roster: canAccessScreen(user, 'hr-roster'),
      leave: canAccessScreen(user, 'hr-leave'),
      leave_quotas: canAccessScreen(user, 'hr-leave-quotas'),
      overtime: canAccessScreen(user, 'hr-overtime'),
      payroll: canAccessScreen(user, 'hr-payroll')
    };
    const historyFrom = addDays(today(), -29);
    const scheduleTo = addDays(today(), 6);
    const [directory, attendanceHistory, schedule, leaves, quotas, overtime] = await Promise.all([
      crmDirectory(workspace, user),
      permissions.attendance ? attendance(workspace, historyFrom, today(), { employeeId }) : Promise.resolve({ rows: [] }),
      permissions.roster ? attendance(workspace, today(), scheduleTo, { employeeId }) : Promise.resolve({ rows: [] }),
      (permissions.leave || permissions.leave_quotas) ? store.list(workspace, 'leaves', { from: `${today().slice(0, 4)}-01-01`, to: `${today().slice(0, 4)}-12-31`, eq: { employee_id: employeeId } }) : Promise.resolve([]),
      permissions.leave_quotas ? store.list(workspace, 'leave_quotas', { eq: { employee_id: employeeId, year: Number(today().slice(0, 4)) } }) : Promise.resolve([]),
      permissions.overtime ? store.list(workspace, 'overtime', { from: addDays(today(), -89), to: today(), eq: { employee_id: employeeId } }) : Promise.resolve([])
    ]);
    const crmAccount = employee.crm_user_key ? directory.users.find(item => item.id === String(employee.crm_user_key)) || null : null;
    const approvedLeave = leaves.filter(item => item.status === 'Approved');
    const leaveBalances = permissions.leave_quotas ? enrichLeaveQuotaBalances(quotas, [employee], leaves) : [];
    const recentAttendance = attendanceHistory.rows.slice(-7).reverse();
    const pendingLeaves = permissions.leave ? leaves.filter(item => item.status === 'Pending') : [];
    const pendingOvertime = permissions.overtime ? overtime.filter(item => item.status === 'pending') : [];
    return {
      employee: employeeForViewer(effectiveEmployee, user),
      permissions,
      employment_history: safeEmploymentHistory(lifecycle, user),
      crm_account: crmAccount,
      attendance: permissions.attendance ? { from: historyFrom, to: today(), summary: summarize(attendanceHistory.rows), recent: recentAttendance } : null,
      upcoming_schedule: permissions.roster ? schedule.rows.map(row => ({ work_date: row.work_date, shift_name: row.shift_name, status: row.status, schedule_source: row.schedule_source })) : [],
      leave_balances: leaveBalances,
      open_requests: { leaves: pendingLeaves, overtime: pendingOvertime },
      approved_leave_days: approvedLeave.reduce((total, leave) => total + daysBetween(leave.start_date, leave.end_date).length, 0),
      recent_overtime: permissions.overtime ? overtime.sort((a, b) => String(b.work_date).localeCompare(String(a.work_date))).slice(0, 5) : []
    };
  }

  async function onboardingReadiness(workspace, user) {
    const year = Number(today().slice(0, 4));
    const [employees, episodes, jobs, pins, compensation, shifts, quotas, directory] = await Promise.all([
      store.list(workspace, 'employees'),
      store.list(workspace, 'employment_episodes'),
      store.list(workspace, 'employee_job_history'),
      store.list(workspace, 'employee_pin_history'),
      store.list(workspace, 'employee_compensation_history'),
      store.list(workspace, 'shifts'),
      store.list(workspace, 'leave_quotas', { eq: { year } }),
      crmDirectory(workspace, user)
    ]);
    const crmUsers = new Set(directory.users.map(item => item.id));
    const shiftNames = new Map(shifts.map(item => [item.id, item.name]));
    const annualQuotaEmployees = new Set(quotas.filter(item => item.leave_type === 'Annual').map(item => item.employee_id));
    const lifecycle = { episodes, jobHistory: jobs, pinHistory: pins, compensationHistory: compensation };
    const activeEmployees = employees.map(employee => employeeAsOf(employee, today(), lifecycle)).filter(item => item.status === 'Active');
    const rows = activeEmployees.map(employee => {
      const checks = {
        crm: Boolean(employee.crm_user_key && crmUsers.has(String(employee.crm_user_key))),
        pin: Boolean(employee.device_pin),
        shift: Boolean(employee.shift_id && shiftNames.has(employee.shift_id)),
        payroll: Number(employee.basic_salary) > 0,
        annual_quota: annualQuotaEmployees.has(employee.id)
      };
      const missing = Object.entries(checks).filter(([, complete]) => !complete).map(([key]) => key);
      return {
        id: employee.id,
        full_name: employee.full_name,
        employee_code: employee.employee_code || null,
        department: employee.department || null,
        designation: employee.designation || null,
        shift_name: shiftNames.get(employee.shift_id) || null,
        checks,
        missing,
        ready: missing.length === 0
      };
    }).sort((a, b) => Number(a.ready) - Number(b.ready) || String(a.full_name).localeCompare(String(b.full_name)));
    const countMissing = key => rows.filter(row => !row.checks[key]).length;
    return {
      year,
      summary: {
        active_employees: rows.length,
        ready: rows.filter(row => row.ready).length,
        needs_setup: rows.filter(row => !row.ready).length,
        missing_crm: countMissing('crm'),
        missing_pin: countMissing('pin'),
        missing_shift: countMissing('shift'),
        missing_payroll: countMissing('payroll'),
        missing_annual_quota: countMissing('annual_quota')
      },
      rows
    };
  }

  // Offboarding does not revoke a CRM account, erase biometric history, or
  // mutate payroll by itself. It is a protected control view that reveals the
  // follow-up work remaining after an employee record has been made inactive.
  async function offboardingControl(workspace, user) {
    const horizon = addDays(today(), 90);
    const [directory, episodes, jobs, pins, compensation, roster, leaves, overtime, periods, payslips, assetAssignments] = await Promise.all([
      crmDirectory(workspace, user),
      store.list(workspace, 'employment_episodes'),
      store.list(workspace, 'employee_job_history'),
      store.list(workspace, 'employee_pin_history'),
      store.list(workspace, 'employee_compensation_history'),
      store.list(workspace, 'roster', { from: today(), to: horizon }),
      store.list(workspace, 'leaves'),
      store.list(workspace, 'overtime'),
      store.list(workspace, 'payroll_periods'),
      store.list(workspace, 'payslips'),
      store.list(workspace, 'asset_assignments')
    ]);
    const crmById = new Map(directory.users.map(item => [String(item.id), item]));
    const rosterByEmployee = new Map();
    roster.forEach(entry => {
      if (!rosterByEmployee.has(entry.employee_id)) rosterByEmployee.set(entry.employee_id, []);
      rosterByEmployee.get(entry.employee_id).push(entry);
    });
    const pendingLeaves = new Set(leaves.filter(item => item.status === 'Pending').map(item => item.employee_id));
    const pendingOvertime = new Set(overtime.filter(item => item.status === 'pending').map(item => item.employee_id));
    const draftPeriods = new Set(periods.filter(item => String(item.status || '').toLowerCase() === 'draft').map(item => item.id));
    const draftPayrollEmployees = new Set(payslips.filter(item => draftPeriods.has(item.period_id)).map(item => item.employee_id));
    const activeAssetsByEmployee = new Map();
    assetAssignments.filter(item => item.status === 'Assigned').forEach(item => activeAssetsByEmployee.set(item.employee_id, (activeAssetsByEmployee.get(item.employee_id) || 0) + 1));
    const lifecycle = { episodes, jobHistory: jobs, pinHistory: pins, compensationHistory: compensation };
    const inactive = directory.employees.map(employee => employeeAsOf(employee, today(), lifecycle))
      .filter(employee => String(employee.status || '').toLowerCase() === 'inactive');
    const rows = inactive.map(employee => {
      const crmAccount = employee.crm_user_key ? crmById.get(String(employee.crm_user_key)) || null : null;
      const crmAccessRemains = Boolean(employee.crm_user_key && (!crmAccount || String(crmAccount.status || 'active').toLowerCase() === 'active'));
      const rosterEntries = rosterByEmployee.get(employee.id) || [];
      const checks = {
        crm_access: crmAccessRemains,
        biometric_pin: Boolean(employee.device_pin),
        future_roster: rosterEntries.length > 0,
        open_requests: pendingLeaves.has(employee.id) || pendingOvertime.has(employee.id),
        draft_payroll: draftPayrollEmployees.has(employee.id),
        assets: Boolean(activeAssetsByEmployee.get(employee.id))
      };
      const remaining = Object.entries(checks).filter(([, value]) => value).map(([key]) => key);
      return {
        id: employee.id,
        full_name: employee.full_name,
        employee_code: employee.employee_code || null,
        department: employee.department || null,
        designation: employee.designation || null,
        joined_on: employee.joined_on || null,
        crm_status: crmAccount?.status || (employee.crm_user_key ? 'Unknown linked account' : null),
        future_roster_count: rosterEntries.length,
        pending_leave_count: leaves.filter(item => item.employee_id === employee.id && item.status === 'Pending').length,
        pending_overtime_count: overtime.filter(item => item.employee_id === employee.id && item.status === 'pending').length,
        assigned_asset_count: activeAssetsByEmployee.get(employee.id) || 0,
        checks,
        remaining,
        clear: remaining.length === 0
      };
    }).sort((a, b) => Number(a.clear) - Number(b.clear) || b.remaining.length - a.remaining.length || String(a.full_name || '').localeCompare(String(b.full_name || '')));
    const countRemaining = key => rows.filter(row => row.checks[key]).length;
    return {
      horizon,
      summary: {
        inactive_employees: rows.length,
        ready_to_close: rows.filter(row => row.clear).length,
        needs_review: rows.filter(row => !row.clear).length,
        crm_access: countRemaining('crm_access'),
        biometric_pins: countRemaining('biometric_pin'),
        future_roster: countRemaining('future_roster'),
        open_requests: countRemaining('open_requests'),
        draft_payroll: countRemaining('draft_payroll'),
        assets: countRemaining('assets')
      },
      rows
    };
  }

  async function monthly(workspace, params) {
    const month = params.get('month') || today().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ValidationError('Month must look like 2026-12.');
    const from = `${month}-01`;
    const to = addDays(`${month.slice(0, 4)}-${String(Number(month.slice(5)) % 12 + 1).padStart(2, '0')}-01`.replace(/^(\d{4})-01-01$/, (_, year) => `${Number(year) + (month.endsWith('12') ? 1 : 0)}-01-01`), -1);
    const end = to > today() ? today() : to;
    const { rows, ctx } = await attendance(workspace, from, end < from ? from : end);
    const employeesById = new Map(ctx.selected.map(employee => [employee.id, employee]));
    const employeeIds = [...new Set(rows.map(row => row.employee_id))];
    const data = employeeIds.map(employeeId => {
      const employee = employeesById.get(employeeId);
      const own = rows.filter(row => row.employee_id === employeeId);
      const s = summarize(own);
      const latestTerms = own.slice().sort((a, b) => String(b.work_date).localeCompare(String(a.work_date)))[0] || {};
      return { employee_id: employeeId, employee_name: employee?.full_name || latestTerms.employee_name || 'Removed employee', employee_code: employee?.employee_code || null, department: latestTerms.department || employee?.department || null, ...s, worked_hours: hours(s.worked_minutes), overtime_hours: hours(s.overtime_minutes) };
    });
    return { month, from, to, data, days: rows };
  }

  async function handle(req, res, url, user, workspace) {
    if (!isHrPath(url.pathname)) return false;
    if (!user) { json(res, 401, { error: 'Authentication required' }); return true; }
    if (user.must_change_password) { json(res, 403, { error: 'Password change required before accessing the workspace.', code: 'PASSWORD_CHANGE_REQUIRED' }); return true; }
    if (user.status !== undefined && String(user.status || '').toLowerCase() !== 'active') { forbid(res); return true; }
    if (!HR_ROLES.includes(String(user.role || '').toLowerCase())) { forbid(res); return true; }
    const requiredScreen = hrScreenForApiPath(url.pathname);
    if (!requiredScreen || !canAccessScreen(user, requiredScreen)) { forbid(res); return true; }
    let segments;
    try { segments = url.pathname.split('/').filter(Boolean).slice(2).map(decodeURIComponent); } // drop "api", "hr"
    catch { json(res, 404, { error: 'Not found' }); return true; }
    const [resource, rowId, extra, detail] = segments;
    const params = url.searchParams;
    try {
      const employeeActions = new Set(['profile', 'history', 'employment', 'job-history', 'pin-history', 'compensation']);
      if (detail !== undefined) { json(res, 404, { error: 'Not found' }); return true; }
      if (extra !== undefined && resource !== 'payroll' && !(resource === 'employees' && employeeActions.has(extra)) && !(resource === 'assets' && extra === 'assign') && !(resource === 'corrections' && extra === 'history')) { json(res, 404, { error: 'Not found' }); return true; }
      if (!resource || resource === 'overview') {
        if (req.method !== 'GET') { json(res, 405, { error: 'Method not allowed' }); return true; }
        json(res, 200, { data: await overview(workspace, params) }); return true;
      }
      if (resource === 'onboarding') {
        if (req.method !== 'GET' || rowId) { json(res, 405, { error: 'Method not allowed' }); return true; }
        json(res, 200, { data: await onboardingReadiness(workspace, user) }); return true;
      }
      if (resource === 'offboarding') {
        if (req.method !== 'GET' || rowId) { json(res, 405, { error: 'Method not allowed' }); return true; }
        json(res, 200, { data: await offboardingControl(workspace, user) }); return true;
      }
      if (resource === 'audit') {
        if (req.method !== 'GET' || rowId) { json(res, 405, { error: 'Method not allowed' }); return true; }
        const [events, employees] = await Promise.all([
          store.list(workspace, 'audit_events'),
          store.list(workspace, 'employees')
        ]);
        const names = new Map(employees.map(employee => [employee.id, employee.full_name]));
        json(res, 200, {
          data: events.slice(0, 250).map(event => ({
            ...event,
            employee_name: event.employee_id ? names.get(event.employee_id) || 'Removed employee' : null
          }))
        });
        return true;
      }
      if (resource === 'compliance') {
        if (req.method === 'GET' && !rowId) {
          json(res, 200, { data: await complianceRegister(workspace) }); return true;
        }
        if (req.method === 'POST' && !rowId) {
          const input = clean('compliance_documents', await readBody(req));
          const employee = await store.get(workspace, 'employees', input.employee_id);
          if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
          if (input.status === 'Verified') Object.assign(input, { verified_by: userKey(user), verified_at: new Date(now()).toISOString() });
          const created = await store.create(workspace, 'compliance_documents', input, userKey(user));
          await recordAudit(workspace, user, {
            action: 'compliance.recorded', resource: 'compliance_document', resourceId: created.id, employeeId: created.employee_id,
            summary: `Recorded ${created.document_type} compliance for ${employee.full_name || 'an employee'}.`,
            metadata: { document_type: created.document_type, status: created.status, has_expiry: Boolean(created.expiry_date), has_storage_reference: Boolean(created.storage_reference) }
          });
          json(res, 201, { data: complianceSnapshot(created, employee) }); return true;
        }
        if (req.method === 'PATCH' && rowId) {
          const existing = await store.get(workspace, 'compliance_documents', rowId);
          if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
          const patch = clean('compliance_documents', await readBody(req), { partial: true });
          const merged = { ...existing, ...patch };
          if (merged.issued_date && merged.expiry_date && merged.expiry_date < merged.issued_date) throw new ValidationError('Expiry date cannot be before the issued date.');
          if (patch.status === 'Verified' && existing.status !== 'Verified') Object.assign(patch, { verified_by: userKey(user), verified_at: new Date(now()).toISOString() });
          const updated = await store.update(workspace, 'compliance_documents', rowId, patch);
          const employee = await store.get(workspace, 'employees', updated.employee_id);
          await recordAudit(workspace, user, {
            action: 'compliance.updated', resource: 'compliance_document', resourceId: updated.id, employeeId: updated.employee_id,
            summary: `Updated ${updated.document_type} compliance for ${employee?.full_name || 'an employee'}.`,
            metadata: { document_type: updated.document_type, status: updated.status, has_expiry: Boolean(updated.expiry_date), fields: Object.keys(patch).filter(field => !['storage_reference', 'verified_by'].includes(field)) }
          });
          json(res, 200, { data: complianceSnapshot(updated, employee) }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      if (resource === 'assets') {
        if (req.method === 'GET' && !rowId) {
          json(res, 200, { data: await assetRegister(workspace) }); return true;
        }
        if (req.method === 'POST' && !rowId) {
          // An item becomes assigned only by the handover endpoint below.
          const input = clean('assets', { ...(await readBody(req)), status: 'Available' });
          const created = await store.create(workspace, 'assets', input, userKey(user));
          await recordAudit(workspace, user, {
            action: 'asset.registered', resource: 'asset', resourceId: created.id,
            summary: `Registered ${created.name} in the workplace asset register.`,
            metadata: { category: created.category, status: created.status, has_inventory_reference: Boolean(created.inventory_reference) }
          });
          json(res, 201, { data: created }); return true;
        }
        if (req.method === 'POST' && rowId && extra === 'assign') {
          const asset = await store.get(workspace, 'assets', rowId);
          if (!asset) { json(res, 404, { error: 'Asset not found' }); return true; }
          if (asset.status !== 'Available') throw new ValidationError('Only an available asset can be assigned.');
          // A handover always starts as assigned. Do not let a caller pre-resolve
          // it or backdate a return through this create endpoint.
          const input = clean('asset_assignments', { ...(await readBody(req)), asset_id: rowId, status: 'Assigned', returned_on: null });
          const employee = await store.get(workspace, 'employees', input.employee_id);
          if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
          if (employee.status !== 'Active') throw new ValidationError('Only an active employee can receive an asset.');
          const current = (await store.list(workspace, 'asset_assignments', { eq: { asset_id: rowId } })).find(item => item.status === 'Assigned');
          if (current) throw conflict('This asset already has an active handover record.');
          const created = await store.create(workspace, 'asset_assignments', input, userKey(user));
          await store.update(workspace, 'assets', rowId, { status: 'Assigned' });
          await recordAudit(workspace, user, {
            action: 'asset.assigned', resource: 'asset_assignment', resourceId: created.id, employeeId: employee.id,
            summary: `Assigned ${asset.name} to ${employee.full_name || 'an employee'}.`,
            metadata: { asset_tag: asset.asset_tag, category: asset.category, assigned_on: created.assigned_on }
          });
          json(res, 201, { data: created }); return true;
        }
        if (req.method === 'PATCH' && rowId && !extra) {
          const existing = await store.get(workspace, 'assets', rowId);
          if (!existing) { json(res, 404, { error: 'Asset not found' }); return true; }
          const patch = clean('assets', await readBody(req), { partial: true });
          const current = (await store.list(workspace, 'asset_assignments', { eq: { asset_id: rowId } })).find(item => item.status === 'Assigned');
          if (current && patch.status && patch.status !== 'Assigned') throw new ValidationError('Return or resolve the active handover before changing this asset status.');
          if (!current && patch.status === 'Assigned') throw new ValidationError('Use a handover to assign this asset to an employee.');
          const updated = await store.update(workspace, 'assets', rowId, patch);
          await recordAudit(workspace, user, {
            action: 'asset.updated', resource: 'asset', resourceId: updated.id,
            summary: `Updated ${updated.name} in the workplace asset register.`,
            metadata: { category: updated.category, status: updated.status, fields: Object.keys(patch).filter(field => field !== 'inventory_reference') }
          });
          json(res, 200, { data: updated }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      if (resource === 'asset-assignments') {
        if (req.method !== 'PATCH' || !rowId) { json(res, 405, { error: 'Method not allowed' }); return true; }
        const existing = await store.get(workspace, 'asset_assignments', rowId);
        if (!existing) { json(res, 404, { error: 'Handover record not found' }); return true; }
        if (existing.status !== 'Assigned') throw new ValidationError('A resolved handover record cannot be changed.');
        // A recorded handover is immutable apart from its resolution details.
        // Its asset, recipient and original handover date must never move.
        const body = await readBody(req);
        const immutableFields = ['asset_id', 'employee_id', 'assigned_on'].filter(field => Object.prototype.hasOwnProperty.call(body, field));
        if (immutableFields.length) throw new ValidationError('A recorded handover cannot change its asset, employee, or assigned date.');
        const submitted = clean('asset_assignments', body, { partial: true });
        const patch = Object.fromEntries(Object.entries(submitted).filter(([field]) => ['status', 'returned_on', 'note'].includes(field)));
        if (!patch.status || !['Returned', 'Lost', 'Damaged'].includes(patch.status)) throw new ValidationError('Resolve the handover as Returned, Lost, or Damaged.');
        const merged = { ...existing, ...patch, returned_on: patch.returned_on || today() };
        if (merged.returned_on < existing.assigned_on) throw new ValidationError('Return date cannot be before the assigned date.');
        Object.assign(patch, { returned_on: merged.returned_on });
        const updated = await store.update(workspace, 'asset_assignments', rowId, patch);
        const asset = await store.get(workspace, 'assets', existing.asset_id);
        const employee = await store.get(workspace, 'employees', existing.employee_id);
        if (asset) await store.update(workspace, 'assets', asset.id, { status: updated.status === 'Returned' ? 'Available' : updated.status === 'Damaged' ? 'Maintenance' : 'Retired' });
        await recordAudit(workspace, user, {
          action: `asset.${String(updated.status).toLowerCase()}`, resource: 'asset_assignment', resourceId: updated.id, employeeId: updated.employee_id,
          summary: `${updated.status} ${asset?.name || 'a workplace asset'} from ${employee?.full_name || 'an employee'}.`,
          metadata: { asset_tag: asset?.asset_tag || null, status: updated.status, returned_on: updated.returned_on }
        });
        json(res, 200, { data: updated }); return true;
      }
      if (resource === 'employee-directory') {
        if (req.method !== 'GET' || rowId) { json(res, 405, { error: 'Method not allowed' }); return true; }
        const directory = await crmDirectory(workspace, user);
        json(res, 200, { data: directory.users }); return true;
      }
      if (resource === 'attendance') {
        if (req.method !== 'GET' || rowId) { json(res, 405, { error: 'Method not allowed' }); return true; }
        const { from, to } = dateRange(params, { defaultDays: 1, today: today() });
        const { rows } = await attendance(workspace, from, to, { employeeId: params.get('employee_id') || undefined });
        const status = params.get('status');
        const filtered = status ? rows.filter(row => row.status === status) : rows;
        json(res, 200, { data: filtered, summary: summarize(rows), from, to }); return true;
      }
      if (resource === 'roster') {
        if (req.method === 'GET' && !rowId) {
          const { from, to } = dateRange(params, { defaultDays: 7, maxDays: 42, today: today() });
          json(res, 200, await rosterPlanner(workspace, from, to, rosterFilters(params)));
          return true;
        }
        if (req.method === 'POST' && rowId === 'preview') {
          const body = await readBody(req);
          const plan = await prepareRosterPlan(workspace, body, { requireReason: true, checkPayroll: true });
          json(res, 200, { data: plan }); return true;
        }
        if (req.method === 'POST' && rowId === 'copy-week') {
          const body = await readBody(req);
          const mode = String(body?.mode ?? (body?.apply === true ? 'apply' : 'preview')).trim().toLowerCase();
          if (!['preview', 'apply'].includes(mode)) throw new ValidationError('Copy mode must be preview or apply.');
          let copied;
          let plan;
          let copyPlanToken = null;
          if (mode === 'preview') {
            copied = await copyRosterWeekEntries(workspace, body);
            plan = await prepareRosterPlan(workspace, { ...body, entries: copied.entries }, {
              requireReason: true,
              checkPayroll: true
            });
            copyPlanToken = mintCopyPlanToken(workspace, user, copied, plan);
          } else {
            const snapshot = verifiedCopyPlanToken(workspace, user, body?.copy_plan_token);
            if (hasOwn(body, 'source_from') && date('Source week start')(body.source_from) !== snapshot.source_from) throw new ValidationError('The copy plan source changed. Preview the copy again before applying it.');
            if (hasOwn(body, 'target_from') && date('Target week start')(body.target_from) !== snapshot.target_from) throw new ValidationError('The copy plan target changed. Preview the copy again before applying it.');
            if ((hasOwn(body, 'note') || hasOwn(body, 'reason')) && rosterReasonFrom(body) !== (snapshot.note || null)) throw new ValidationError('The copy plan reason changed. Preview the copy again before applying it.');
            copied = { source_from: snapshot.source_from, target_from: snapshot.target_from, entries: copyPlanEntries(snapshot.entries) };
            plan = await prepareRosterPlan(workspace, {
              entries: copied.entries,
              note: snapshot.note || null,
              acknowledge_conflicts: body?.acknowledge_conflicts
            }, {
              requireReason: true,
              requireConflictAcknowledgement: true,
              checkPayroll: true
            });
          }
          const data = { ...plan, source_from: copied.source_from, target_from: copied.target_from, applied: false, ...(copyPlanToken ? { copy_plan_token: copyPlanToken } : {}) };
          if (mode === 'apply') {
            await store.setRoster(workspace, plan.entries, userKey(user));
            data.applied = true;
            await recordAudit(workspace, user, {
              action: 'roster.week_copied', resource: 'roster',
              summary: `Copied ${plan.entries.length} roster assignment${plan.entries.length === 1 ? '' : 's'} to a new week.`,
              metadata: { assignments: plan.entries.length, reason: plan.note, conflicts_acknowledged: plan.conflicts.length }
            });
          }
          json(res, 200, { data }); return true;
        }
        if (req.method === 'PUT' && !rowId) {
          const body = await readBody(req);
          const plan = await prepareRosterPlan(workspace, body, {
            requireReason: true,
            requireConflictAcknowledgement: true,
            checkPayroll: true
          });
          await store.setRoster(workspace, plan.entries, userKey(user));
          await recordAudit(workspace, user, {
            action: 'roster.updated', resource: 'roster',
            summary: `Updated ${plan.entries.length} roster assignment${plan.entries.length === 1 ? '' : 's'}.`,
            metadata: { assignments: plan.entries.length, reason: plan.note, conflicts_acknowledged: plan.conflicts.length }
          });
          json(res, 200, { ok: true, updated: plan.entries.length, data: { ...plan, updated: plan.entries.length } }); return true;
        }
        if (rowId) { json(res, 404, { error: 'Not found' }); return true; }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      if (resource === 'leave-policy') {
        if (rowId) { json(res, 404, { error: 'Not found' }); return true; }
        if (req.method === 'GET') {
          const policy = (await store.list(workspace, 'leave_policies'))[0] || null;
          json(res, 200, {
            data: policy
              ? { ...policy, configured: leavePolicyConfigured(policy) }
              : { configured: false, calculation_basis: 'legacy_calendar', policy_explanation: 'No leave charging policy is configured yet.' }
          });
          return true;
        }
        if (req.method === 'PUT' || req.method === 'PATCH') {
          const body = await readBody(req);
          if (!hasOwn(body, 'charge_basis') || !hasOwn(body, 'weekly_off_chargeable') || !hasOwn(body, 'holiday_chargeable')) {
            throw new ValidationError('Choose a charge basis and explicitly state weekly-off and holiday treatment.');
          }
          const input = clean('leave_policies', body, { partial: true });
          const existing = (await store.list(workspace, 'leave_policies'))[0] || null;
          const policyPatch = {
            ...input,
            configured_by: userKey(user),
            configured_at: new Date(now()).toISOString()
          };
          const saved = existing
            ? await store.update(workspace, 'leave_policies', existing.id, policyPatch)
            : await store.create(workspace, 'leave_policies', policyPatch, userKey(user));
          await recordAudit(workspace, user, {
            action: existing ? 'leave_policy.updated' : 'leave_policy.configured',
            resource: 'leave_policy', resourceId: saved.id,
            summary: (existing ? 'Updated' : 'Configured') + ' leave charging policy.',
            metadata: { charge_basis: saved.charge_basis, weekly_off_chargeable: saved.weekly_off_chargeable, holiday_chargeable: saved.holiday_chargeable }
          });
          json(res, existing ? 200 : 201, { data: { ...saved, configured: leavePolicyConfigured(saved) } }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      if (resource === 'corrections') {
        if (rowId && !(req.method === 'GET' && extra === 'history')) { json(res, 404, { error: 'Not found' }); return true; }
        if (rowId && req.method === 'GET' && extra === 'history') {
          const correction = await store.get(workspace, 'corrections', rowId);
          if (!correction) { json(res, 404, { error: 'Correction not found' }); return true; }
          const revisions = await store.list(workspace, 'corrections', {
            from: correction.work_date,
            to: correction.work_date,
            eq: { employee_id: correction.employee_id }
          });
          json(res, 200, { data: resolveCorrectionHistory(revisions) });
          return true;
        }
        if (req.method === 'GET') {
          const { from, to } = dateRange(params, { defaultDays: 31, today: today() });
          const [rows, employees] = await Promise.all([store.list(workspace, 'corrections', { from, to }), store.list(workspace, 'employees')]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          const histories = correctionHistoryByWorkday(rows);
          json(res, 200, { data: rows.map(row => {
            const history = histories.get(row.employee_id + '|' + row.work_date);
            return {
              ...row,
              employee_name: names.get(row.employee_id) || 'Removed employee',
              check_in_local: row.check_in ? localTime(Date.parse(row.check_in), tz) : null,
              check_out_local: row.check_out ? localTime(Date.parse(row.check_out), tz) : null,
              resolved_check_in: history?.resolved_check_in || null,
              resolved_check_out: history?.resolved_check_out || null,
              history: history?.history || []
            };
          }) });
          return true;
        }
        if (req.method === 'POST') {
          const body = await readBody(req);
          const employeeId = id('Employee')(body.employee_id);
          const workDate = date('Date')(body.work_date);
          const reason = required('Reason', 500)(body.reason);
          if (reason.length < 3) throw new ValidationError('Give a short reason for the correction.');
          const correctionAction = field => {
            const explicit = body[field + '_action'];
            const value = body[field];
            const action = explicit === undefined || explicit === null || explicit === ''
              ? (value ? 'set' : 'unchanged')
              : String(explicit).trim().toLowerCase();
            if (!['set', 'clear', 'unchanged'].includes(action)) throw new ValidationError('Correction actions must be set, clear or unchanged.');
            if (action === 'set' && !value) throw new ValidationError('A set correction action requires a time.');
            if (action !== 'set' && value) throw new ValidationError('Only a set correction action may include a time.');
            return action;
          };
          const checkInAction = correctionAction('check_in');
          const checkOutAction = correctionAction('check_out');
          const checkInTime = checkInAction === 'set' ? time('Check-in')(body.check_in) : null;
          const checkOutTime = checkOutAction === 'set' ? time('Check-out')(body.check_out) : null;
          if (checkInAction === 'unchanged' && checkOutAction === 'unchanged') throw new ValidationError('Change or clear at least one correction field.');
          const employee = await store.get(workspace, 'employees', employeeId);
          if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
          if (workDate > today()) throw new ValidationError('Corrections can only be made for today or earlier.');
          await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(workDate)], 'record this attendance correction');
          const revisions = await store.list(workspace, 'corrections', { from: workDate, to: workDate, eq: { employee_id: employeeId } });
          const history = resolveCorrectionHistory(revisions);
          const checkIn = checkInTime ? localToMs(workDate, checkInTime, tz) : null;
          let checkOut = checkOutTime ? localToMs(workDate, checkOutTime, tz) : null;
          const effectiveCheckIn = checkIn || (history.check_in_action === 'set' && history.resolved_check_in ? Date.parse(history.resolved_check_in) : null);
          if (effectiveCheckIn && checkOut && checkOut <= effectiveCheckIn) checkOut += DAY; // overnight
          const nextRevision = revisions.reduce((highest, item) => Math.max(highest, Number(item.revision_number) || 0), 0) + 1;
          const created = await store.create(workspace, 'corrections', {
            employee_id: employeeId, work_date: workDate,
            check_in: checkIn ? new Date(checkIn).toISOString() : null,
            check_out: checkOut ? new Date(checkOut).toISOString() : null,
            check_in_action: checkInAction, check_out_action: checkOutAction,
            revision_number: nextRevision, supersedes_correction_id: history.latest?.id || null,
            reason, created_by_name: user.full_name || null
          }, userKey(user));
          await recordAudit(workspace, user, {
            action: 'attendance.corrected', resource: 'attendance_correction', resourceId: created.id, employeeId,
            summary: `Recorded an attendance correction for ${employee.full_name || 'an employee'}.`,
            metadata: { work_date: workDate, revision_number: nextRevision, check_in_action: checkInAction, check_out_action: checkOutAction }
          });
          json(res, 201, { data: created }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      // Closed attendance sources remain immutable. HR can document a late
      // finding here, and Payroll owns the separate financial decision.
      if (resource === 'attendance-adjustments') {
        if (rowId || req.method !== 'POST') { json(res, 405, { error: 'Method not allowed' }); return true; }
        const body = await readBody(req);
        const employeeId = id('Employee')(body.employee_id);
        const workDate = date('Date')(body.work_date);
        const reason = required('Reason', 500)(body.reason);
        if (reason.length < 3) throw new ValidationError('Give a short reason for the adjustment request.');
        const employee = await store.get(workspace, 'employees', employeeId);
        if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
        const periodKey = payrollMonthForDate(workDate);
        const periods = await store.list(workspace, 'payroll_periods');
        const sourcePeriod = periods.find(period => String(period.status || '').toLowerCase() === 'finalized'
          && String(period.period_year) + '-' + String(period.period_month).padStart(2, '0') === periodKey);
        if (!sourcePeriod) throw new ValidationError('Attendance adjustments are for a finalized payroll period; update the open attendance source instead.');
        const checkIn = body.check_in ? time('Check-in')(body.check_in) : null;
        const checkOut = body.check_out ? time('Check-out')(body.check_out) : null;
        if (!checkIn && !checkOut) throw new ValidationError('Include a check-in or check-out value in the documented adjustment.');
        const created = await store.create(workspace, 'payroll_adjustment_requests', {
          employee_id: employeeId,
          work_date: workDate,
          adjustment_type: 'attendance_correction',
          request_payload: JSON.stringify({
            check_in: checkIn,
            check_out: checkOut,
            check_in_action: body.check_in_action || (checkIn ? 'set' : 'unchanged'),
            check_out_action: body.check_out_action || (checkOut ? 'set' : 'unchanged'),
            evidence_reference: text(160)(body.evidence_reference) || null
          }),
          reason,
          source_payroll_period_id: sourcePeriod.id,
          status: 'pending',
          requested_by: userKey(user),
          requested_at: new Date(now()).toISOString()
        }, userKey(user));
        await recordAudit(workspace, user, {
          action: 'attendance_adjustment.submitted', resource: 'payroll_adjustment', resourceId: created.id, employeeId,
          summary: 'Submitted a closed-period attendance adjustment for Payroll review.',
          metadata: { work_date: workDate, source_payroll_period_id: sourcePeriod.id }
        });
        json(res, 202, { data: { ...created, source_type: 'attendance_correction' } }); return true;
      }
      if (resource === 'payroll-adjustments') {
        if (req.method === 'GET' && !rowId) {
          const [rows, employees] = await Promise.all([
            store.list(workspace, 'payroll_adjustment_requests'),
            store.list(workspace, 'employees')
          ]);
          const names = new Map(employees.map(employee => [employee.id, employee.full_name]));
          json(res, 200, { data: rows.map(row => ({
            ...row,
            employee_name: names.get(row.employee_id) || 'Removed employee',
            source_type: row.adjustment_type
          })) });
          return true;
        }
        if (req.method === 'PATCH' && rowId) {
          const existing = await store.get(workspace, 'payroll_adjustment_requests', rowId);
          if (!existing) { json(res, 404, { error: 'Adjustment request not found' }); return true; }
          if (existing.status !== 'pending') throw new ValidationError('A decided payroll adjustment request cannot be changed.');
          if (existing.requested_by && String(existing.requested_by) === String(userKey(user))) throw new ValidationError('The requester cannot review their own payroll adjustment.');
          const body = await readBody(req);
          const status = String(body.status || '').trim().toLowerCase();
          if (!['approved', 'rejected'].includes(status)) throw new ValidationError('Payroll must approve or reject the pending adjustment.');
          const reviewNote = text(500)(body.review_note) || null;
          const updated = await store.update(workspace, 'payroll_adjustment_requests', rowId, {
            status,
            reviewed_by: userKey(user),
            reviewed_at: new Date(now()).toISOString(),
            review_note: reviewNote
          });
          await recordAudit(workspace, user, {
            action: 'payroll_adjustment.' + status, resource: 'payroll_adjustment', resourceId: updated.id, employeeId: updated.employee_id,
            summary: (status === 'approved' ? 'Approved' : 'Rejected') + ' a payroll adjustment request.',
            metadata: { adjustment_type: updated.adjustment_type, work_date: updated.work_date, status }
          });
          json(res, 200, { data: { ...updated, source_type: updated.adjustment_type } }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      if (resource === 'reports') {
        if (req.method !== 'GET' || rowId !== 'monthly') { json(res, 404, { error: 'Not found' }); return true; }
        const report = await monthly(workspace, params);
        if (params.get('format') === 'csv') {
          const header = ['Employee code', 'Employee', 'Department', 'Scheduled days', 'Present', 'Late', 'Half day', 'Absent', 'Missing punch', 'Leave', 'Holiday', 'Off', 'Late minutes', 'Worked hours', 'Overtime hours'];
          const lines = [header, ...report.data.map(row => [row.employee_code, row.employee_name, row.department, row.scheduled_days, row.present, row.late, row.half_day, row.absent, row.missing_punch, row.leave, row.holiday, row.off, row.late_minutes, row.worked_hours, row.overtime_hours])];
          if (params.get('detail') === 'daily') {
            lines.push([], ['Date', 'Employee', 'Shift', 'Check-in', 'Check-out', 'Status', 'Late minutes', 'Worked hours', 'Overtime hours', 'Corrected']);
            report.days.forEach(row => lines.push([row.work_date, row.employee_name, row.shift_name, row.check_in_local, row.check_out_local, row.status, row.late_minutes, hours(row.worked_minutes), hours(row.overtime_minutes), row.corrected ? 'Yes' : '']));
          }
          sendText(res, 200, `﻿${lines.map(line => line.map(csvCell).join(',')).join('\r\n')}`, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="attendance-${report.month}.csv"` });
          return true;
        }
        json(res, 200, { month: report.month, from: report.from, to: report.to, data: report.data }); return true;
      }
      if (resource === 'punches') {
        if (req.method !== 'GET' || rowId) { json(res, 405, { error: 'Method not allowed' }); return true; }
        const { from, to } = dateRange(params, { defaultDays: 1, maxDays: 31, today: today() });
        const [punches, employees, devices] = await Promise.all([store.list(workspace, 'punches', { from, to }), store.list(workspace, 'employees'), store.list(workspace, 'devices')]);
        const names = new Map(employees.filter(item => item.device_pin).map(item => [item.device_pin, item.full_name]));
        const deviceNames = new Map(devices.map(item => [item.id, item.name || item.serial_number]));
        json(res, 200, { data: punches.reverse().map(punch => ({ ...punch, employee_name: names.get(punch.device_pin) || null, device_name: deviceNames.get(punch.device_id) || null, local_time: localTime(Date.parse(punch.punched_at), tz) })) });
        return true;
      }
      if (resource === 'unmatched-pins') {
        if (req.method !== 'GET') { json(res, 405, { error: 'Method not allowed' }); return true; }
        const [employees, deviceUsers, punches] = await Promise.all([store.list(workspace, 'employees'), store.list(workspace, 'device_users'), store.list(workspace, 'punches', { from: addDays(today(), -30), to: today() })]);
        const known = new Set(employees.map(item => item.device_pin).filter(Boolean));
        const pins = new Map();
        deviceUsers.forEach(item => { if (!known.has(item.device_pin)) pins.set(item.device_pin, { device_pin: item.device_pin, name: item.name || null, punches_30d: 0, last_punch_at: null }); });
        punches.forEach(punch => {
          if (known.has(punch.device_pin)) return;
          const entry = pins.get(punch.device_pin) || { device_pin: punch.device_pin, name: null, punches_30d: 0, last_punch_at: null };
          entry.punches_30d += 1;
          if (!entry.last_punch_at || punch.punched_at > entry.last_punch_at) entry.last_punch_at = punch.punched_at;
          pins.set(punch.device_pin, entry);
        });
        json(res, 200, { data: [...pins.values()].sort((a, b) => String(a.device_pin).localeCompare(String(b.device_pin), undefined, { numeric: true })) });
        return true;
      }
      // ---- approval inbox ----
      if (resource === 'approvals') {
        if (req.method !== 'GET' || rowId) { json(res, 405, { error: 'Method not allowed' }); return true; }
        const [leaves, overtime, devices, employees] = await Promise.all([
          store.list(workspace, 'leaves'),
          store.list(workspace, 'overtime'),
          store.list(workspace, 'devices'),
          store.list(workspace, 'employees')
        ]);
        const names = new Map(employees.map(item => [item.id, item.full_name]));
        const byOldest = (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''));
        const pendingLeaves = leaves.filter(item => item.status === 'Pending').map(item => ({
          ...item,
          employee_name: names.get(item.employee_id) || 'Removed employee',
          days: daysBetween(item.start_date, item.end_date).length
        })).sort(byOldest);
        const pendingOvertime = overtime.filter(item => item.status === 'pending').map(item => ({
          ...item,
          employee_name: names.get(item.employee_id) || 'Removed employee'
        })).sort(byOldest);
        const pendingDevices = devices.filter(item => item.status === 'Pending').map(deviceView).sort(byOldest);
        json(res, 200, {
          data: {
            summary: { leaves: pendingLeaves.length, overtime: pendingOvertime.length, devices: pendingDevices.length, total: pendingLeaves.length + pendingOvertime.length + pendingDevices.length },
            leaves: pendingLeaves,
            overtime: pendingOvertime,
            devices: pendingDevices
          }
        });
        return true;
      }
      // ---- overtime ----
      if (resource === 'overtime') {
        if (req.method === 'GET' && rowId === 'candidates' && extra === undefined) {
          const { from, to } = dateRange(params, { defaultDays: 31, today: today() });
          const { rows } = await attendance(workspace, from, to);
          const candidates = rows
            .filter(row => Number(row.overtime_minutes) > 0)
            .map(row => ({
              employee_id: row.employee_id,
              employee_name: row.employee_name,
              employee_code: row.employee_code,
              work_date: row.work_date,
              candidate_minutes: Number(row.overtime_minutes),
              worked_minutes: Number(row.worked_minutes),
              shift_name: row.shift_name,
              observed_status: row.status,
              payable: false,
              payment_status: 'candidate',
              calculation: row.calculation
            }));
          json(res, 200, { data: candidates, from, to }); return true;
        }
        if (req.method === 'GET' && !rowId) {
          const { from, to } = dateRange(params, { defaultDays: 31, today: today() });
          const [rows, employees, allocations] = await Promise.all([
            store.list(workspace, 'overtime', { from, to }),
            store.list(workspace, 'employees'),
            store.list(workspace, 'overtime_payroll_allocations')
          ]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          const allocationByOvertime = new Map(allocations.map(item => [item.overtime_id, item]));
          json(res, 200, { data: rows.map(row => {
            const allocation = allocationByOvertime.get(row.id);
            return {
              ...row,
              employee_name: names.get(row.employee_id) || 'Removed employee',
              candidate_minutes: Number(row.candidate_minutes ?? row.overtime_minutes ?? 0),
              payment_status: allocation ? 'paid' : overtimeWorkflowState(row),
              paid_period_id: allocation?.payroll_period_id || null,
              paid_at: allocation?.allocated_at || null,
              payable: Boolean(allocation)
            };
          }) }); return true;
        }
        if (req.method === 'POST' && !rowId) {
          const body = await readBody(req);
          const input = clean('overtime', body);
          const employee = await store.get(workspace, 'employees', input.employee_id);
          if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
          if (input.work_date > today()) throw new ValidationError('Overtime date cannot be in the future.');
          await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(input.work_date)], 'record this overtime');
          const created = await store.create(workspace, 'overtime', {
            ...input,
            candidate_minutes: input.candidate_minutes ?? input.overtime_minutes,
            submitted_at: new Date(now()).toISOString()
          }, userKey(user));
          await recordAudit(workspace, user, {
            action: 'overtime.submitted', resource: 'overtime', resourceId: created.id, employeeId: created.employee_id,
            summary: `Submitted overtime for ${employee.full_name || 'an employee'}.`,
            metadata: { work_date: created.work_date, status: created.status || 'pending' }
          });
          json(res, 201, { data: created }); return true;
        }
        if (req.method === 'PATCH' && rowId) {
          const body = await readBody(req);
          const existing = await store.get(workspace, 'overtime', rowId);
          if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
          if (String(existing.status || '').toLowerCase() === 'paid') throw new ValidationError('Paid overtime cannot be changed.');
          const patch = clean('overtime', body, { partial: true });
          await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(existing.work_date), payrollMonthForDate(patch.work_date)], 'change this overtime record');
          if (patch.status && patch.status !== existing.status) Object.assign(patch, { reviewed_by: userKey(user), reviewed_at: new Date(now()).toISOString() });
          const updated = await store.update(workspace, 'overtime', rowId, patch);
          if (patch.status && patch.status !== existing.status) {
            const employee = await store.get(workspace, 'employees', updated.employee_id);
            await recordAudit(workspace, user, {
              action: `overtime.${updated.status}`, resource: 'overtime', resourceId: updated.id, employeeId: updated.employee_id,
              summary: `${updated.status === 'approved' ? 'Approved' : 'Rejected'} overtime for ${employee?.full_name || 'an employee'}.`,
              metadata: { status: updated.status, work_date: updated.work_date }
            });
          }
          json(res, 200, { data: updated }); return true;
        }
        if (req.method === 'DELETE' && rowId) {
          const existing = await store.get(workspace, 'overtime', rowId);
          if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
          await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(existing.work_date)], 'delete this overtime record');
          if (!await store.remove(workspace, 'overtime', rowId)) { json(res, 404, { error: 'Record not found' }); return true; }
          await recordAudit(workspace, user, {
            action: 'overtime.deleted', resource: 'overtime', resourceId: rowId, employeeId: existing.employee_id,
            summary: 'Removed an overtime record.', metadata: { work_date: existing.work_date }
          });
          json(res, 200, { ok: true }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      // ---- leave quotas ----
      if (resource === 'leave-quotas') {
        if (req.method === 'GET' && !rowId) {
          const empId = params.get('employee_id');
          const year = params.get('year') ? integer('Year', 2020, 2099)(params.get('year')) : null;
          const eq = {};
          if (empId) eq.employee_id = empId;
          if (year) eq.year = year;
          const [rows, employees] = await Promise.all([
            store.list(workspace, 'leave_quotas', { eq }),
            store.list(workspace, 'employees')
          ]);
          const years = rows.map(row => Number(row.year)).filter(Number.isInteger);
          const leaves = years.length ? await store.list(workspace, 'leaves', { from: `${Math.min(...years)}-01-01`, to: `${Math.max(...years)}-12-31` }) : [];
          const enriched = enrichLeaveQuotaBalances(rows, employees, leaves);
          json(res, 200, { data: enriched }); return true;
        }
        if (req.method === 'POST' && !rowId) {
          const input = clean('leave_quotas', await readBody(req));
          if (!await store.get(workspace, 'employees', input.employee_id)) { json(res, 404, { error: 'Employee not found' }); return true; }
          try {
            const created = await store.create(workspace, 'leave_quotas', input, userKey(user));
            await recordAudit(workspace, user, {
              action: 'leave_quota.created', resource: 'leave_quota', resourceId: created.id, employeeId: created.employee_id,
              summary: `Allocated a ${created.leave_type} leave entitlement.`,
              metadata: { leave_type: created.leave_type, year: created.year }
            });
            json(res, 201, { data: created });
          } catch (error) { if (error.status === 409) throw new ValidationError('A quota for this employee, year and leave type already exists.'); throw error; }
          return true;
        }
        if (req.method === 'PATCH' && rowId) {
          const patch = clean('leave_quotas', await readBody(req), { partial: true });
          const updated = await store.update(workspace, 'leave_quotas', rowId, patch);
          if (!updated) { json(res, 404, { error: 'Record not found' }); return true; }
          const [employees, leaves] = await Promise.all([
            store.list(workspace, 'employees'),
            store.list(workspace, 'leaves', { from: `${updated.year}-01-01`, to: `${updated.year}-12-31` })
          ]);
          await recordAudit(workspace, user, {
            action: 'leave_quota.updated', resource: 'leave_quota', resourceId: updated.id, employeeId: updated.employee_id,
            summary: `Updated a ${updated.leave_type} leave entitlement.`,
            metadata: { leave_type: updated.leave_type, year: updated.year }
          });
          json(res, 200, { data: enrichLeaveQuotaBalances([updated], employees, leaves)[0] }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      // ---- shift swaps ----
      if (resource === 'shift-swaps') {
        if (req.method === 'GET' && !rowId) {
          const { from, to } = dateRange(params, { defaultDays: 31, today: today() });
          const [rows, employees, shifts] = await Promise.all([store.list(workspace, 'shift_swaps', { from, to }), store.list(workspace, 'employees'), store.list(workspace, 'shifts')]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          const shiftNames = new Map(shifts.map(item => [item.id, item.name]));
          json(res, 200, { data: rows.map(row => ({ ...row, requester_name: names.get(row.requester_id) || 'Removed employee', swap_with_name: names.get(row.swap_with_id) || 'Removed employee', requester_shift_name: shiftNames.get(row.requester_shift_id) || 'Unassigned', swap_with_shift_name: shiftNames.get(row.swap_with_shift_id) || 'Unassigned' })) }); return true;
        }
        if (req.method === 'POST' && !rowId) {
          const input = clean('shift_swaps', await readBody(req));
          const [req1, req2] = await Promise.all([store.get(workspace, 'employees', input.requester_id), store.get(workspace, 'employees', input.swap_with_id)]);
          if (!req1) { json(res, 404, { error: 'Requester employee not found' }); return true; }
          if (!req2) { json(res, 404, { error: 'Swap-with employee not found' }); return true; }
          if (input.requester_id === input.swap_with_id) throw new ValidationError('An employee cannot swap a shift with themselves.');
          if (req1.status !== 'Active' || req2.status !== 'Active') throw new ValidationError('Both employees must be active to request a shift swap.');
          await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(input.swap_date)], 'submit this shift swap');
          const planData = await rosterPlanningData(workspace, input.swap_date, input.swap_date);
          const requesterDay = plannedRosterDay(employeeAsOf(req1, input.swap_date, planData.lifecycle), input.swap_date, planData);
          const swapWithDay = plannedRosterDay(employeeAsOf(req2, input.swap_date, planData.lifecycle), input.swap_date, planData);
          const canSwap = day => day.shift_id && ['assigned', 'default'].includes(day.planned_state) && !day.conflict_count;
          if (!canSwap(requesterDay) || !canSwap(swapWithDay)) throw new ValidationError('Both employees need an active, conflict-free planned shift on the selected date.');
          if (requesterDay.shift_id === swapWithDay.shift_id) throw new ValidationError('These employees already have the same scheduled shift.');
          const sameDay = await store.list(workspace, 'shift_swaps', { from: input.swap_date, to: input.swap_date });
          const duplicate = sameDay.some(row => ['pending', 'approved'].includes(row.status) && ((row.requester_id === input.requester_id && row.swap_with_id === input.swap_with_id) || (row.requester_id === input.swap_with_id && row.swap_with_id === input.requester_id)));
          if (duplicate) throw conflict('An active shift swap request already exists for these employees on this date.');
          const created = await store.create(workspace, 'shift_swaps', { ...input, requester_shift_id: requesterDay.shift_id, swap_with_shift_id: swapWithDay.shift_id }, userKey(user));
          await recordAudit(workspace, user, {
            action: 'shift_swap.submitted', resource: 'shift_swap', resourceId: created.id, employeeId: created.requester_id,
            summary: `Submitted a shift swap request between ${req1.full_name || 'an employee'} and ${req2.full_name || 'an employee'}.`,
            metadata: { swap_date: created.swap_date, status: created.status }
          });
          json(res, 201, { data: created }); return true;
        }
        if (req.method === 'PATCH' && rowId) {
          const body = await readBody(req);
          const existing = await store.get(workspace, 'shift_swaps', rowId);
          if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
          const patch = clean('shift_swaps', body, { partial: true });
          if (Object.keys(patch).some(key => key !== 'status')) throw new ValidationError('Only the approval status can be changed after a swap request is submitted.');
          // Repeating a decision is safe for retrying clients: it must not
          // write the roster, move review timestamps, or emit another audit.
          if (patch.status === existing.status) { json(res, 200, { data: existing, idempotent: true }); return true; }
          await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(existing.swap_date)], 'change this shift swap');
          if (existing.status !== 'pending') throw new ValidationError('A decided shift swap cannot be changed.');
          Object.assign(patch, { reviewed_by: userKey(user), reviewed_at: new Date(now()).toISOString() });
          let updated;
          if (patch.status === 'approved') {
            const rosterEntries = await approvedShiftSwapRosterPlan(workspace, existing);
            // Status and the two roster entries share one store transaction.
            // The expected snapshot protects a delayed reviewer from applying
            // a decision to a different request, while the planning check
            // above rejects a stale captured shift before anything is saved.
            updated = await store.decideShiftSwapWithRoster(workspace, rowId, {
              status: 'pending',
              requester_id: existing.requester_id,
              swap_with_id: existing.swap_with_id,
              swap_date: existing.swap_date,
              requester_shift_id: existing.requester_shift_id,
              swap_with_shift_id: existing.swap_with_shift_id
            }, patch, rosterEntries, userKey(user));
          } else {
            updated = await store.update(workspace, 'shift_swaps', rowId, patch);
          }
          if (!updated) { json(res, 404, { error: 'Record not found' }); return true; }
          await recordAudit(workspace, user, {
            action: `shift_swap.${updated.status}`, resource: 'shift_swap', resourceId: updated.id, employeeId: updated.requester_id,
            summary: `${updated.status === 'approved' ? 'Approved' : 'Rejected'} a shift swap request.`,
            metadata: { swap_date: updated.swap_date, status: updated.status }
          });
          json(res, 200, { data: updated }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      // ---- payroll ----
      if (resource === 'payroll') {
        // Compensation moves through Payroll rather than the generic approval
        // inbox: amounts stay inside the payroll permission boundary and the
        // requester can never approve their own proposal.
        if (rowId === 'compensation-changes') {
          if (req.method === 'GET' && extra === undefined) {
            const [changes, employees, episodes, jobs, pins, compensation] = await Promise.all([
              store.compensationQueue(workspace),
              store.list(workspace, 'employees'),
              store.list(workspace, 'employment_episodes'),
              store.list(workspace, 'employee_job_history'),
              store.list(workspace, 'employee_pin_history'),
              store.list(workspace, 'employee_compensation_history')
            ]);
            const lifecycle = { episodes, jobHistory: jobs, pinHistory: pins, compensationHistory: compensation };
            const activeEmployees = employees.map(employee => employeeAsOf(employee, today(), lifecycle)).filter(employee => employee.status === 'Active');
            const employeesById = new Map(activeEmployees.map(employee => [employee.id, employee]));
            const items = changes.map(change => ({
              ...change,
              employee_name: employeesById.get(change.employee_id)?.full_name || employees.find(employee => employee.id === change.employee_id)?.full_name || 'Removed employee',
              employee_code: employeesById.get(change.employee_id)?.employee_code || employees.find(employee => employee.id === change.employee_id)?.employee_code || null,
              department: employeesById.get(change.employee_id)?.department || employees.find(employee => employee.id === change.employee_id)?.department || null
            }));
            json(res, 200, { data: {
              items,
              employees: activeEmployees.map(employee => ({ id: employee.id, full_name: employee.full_name, employee_code: employee.employee_code || null, department: employee.department || null }))
            } });
            return true;
          }
          if (req.method === 'PATCH' && extra && detail === undefined) {
            const proposal = await store.get(workspace, 'employee_compensation_history', extra);
            if (!proposal) { json(res, 404, { error: 'Compensation proposal not found' }); return true; }
            const body = await readBody(req);
            const input = clean('employee_compensation_history', body, { partial: true });
            if (!['approved', 'rejected'].includes(input.approval_status) || Object.keys(input).some(field => !['approval_status', 'review_note'].includes(field))) {
              throw new ValidationError('A Payroll reviewer may only approve or reject a pending compensation proposal with an optional review note.');
            }
            // A proposal can sit in the queue while time passes. Revalidate
            // it at the decision boundary so a late approval can never reach
            // backwards into a closed payroll month.
            if (input.approval_status === 'approved') {
              requireFirstFuturePayrollMonth(proposal.effective_from);
              await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(proposal.effective_from)], 'approve this salary change');
            }
            const updated = await store.decideCompensation(workspace, proposal.employee_id, proposal.id, input, userKey(user), today());
            if (!updated) { json(res, 404, { error: 'Compensation proposal not found' }); return true; }
            const employee = await store.get(workspace, 'employees', proposal.employee_id);
            await recordAudit(workspace, user, {
              action: `compensation.${updated.approval_status}`,
              resource: 'employee_compensation', resourceId: updated.id, employeeId: proposal.employee_id,
              summary: `${updated.approval_status === 'approved' ? 'Approved' : 'Rejected'} a compensation proposal for ${employee?.full_name || 'an employee'}.`,
              metadata: { effective_from: updated.effective_from, decision: updated.approval_status }
            });
            json(res, 200, { data: updated }); return true;
          }
          json(res, 405, { error: 'Method not allowed' }); return true;
        }
        // GET /api/hr/payroll — list periods
        if (req.method === 'GET' && !rowId && extra === undefined) {
          const rows = await store.list(workspace, 'payroll_periods');
          json(res, 200, { data: rows }); return true;
        }
        // POST /api/hr/payroll — create period
        if (req.method === 'POST' && !rowId && extra === undefined) {
          const input = clean('payroll_periods', await readBody(req));
          try {
            const created = await store.create(workspace, 'payroll_periods', input, userKey(user));
            await recordAudit(workspace, user, {
              action: 'payroll_period.created', resource: 'payroll_period', resourceId: created.id,
              summary: `Created payroll draft for ${String(created.period_month).padStart(2, '0')}/${created.period_year}.`,
              metadata: { period_month: created.period_month, period_year: created.period_year, status: created.status }
            });
            json(res, 201, { data: created });
          } catch (error) { if (error.status === 409) throw new ValidationError('A payroll period for this month already exists.'); throw error; }
          return true;
        }
        // GET /api/hr/payroll/:id — period + slips
        if (req.method === 'GET' && rowId && extra === undefined) {
          const period = await store.get(workspace, 'payroll_periods', rowId);
          if (!period) { json(res, 404, { error: 'Payroll period not found' }); return true; }
          const [slips, employees] = await Promise.all([store.list(workspace, 'payslips', { eq: { period_id: rowId } }), store.list(workspace, 'employees')]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          const enrichedSlips = slips.map(slip => ({ ...slip, employee_name: names.get(slip.employee_id) || 'Removed employee' }));
          json(res, 200, { data: { ...period, slips: enrichedSlips } }); return true;
        }
        // PATCH /api/hr/payroll/:id — finalize or update period
        if (req.method === 'PATCH' && rowId && extra === undefined) {
          const period = await store.get(workspace, 'payroll_periods', rowId);
          if (!period) { json(res, 404, { error: 'Payroll period not found' }); return true; }
          if (period.status === 'finalized') throw new ValidationError('A finalized payroll period cannot be changed.');
          const body = await readBody(req);
          const patch = clean('payroll_periods', body, { partial: true });
          if (patch.status === 'finalized') Object.assign(patch, { finalized_by: userKey(user), finalized_at: new Date(now()).toISOString() });
          const finalizing = patch.status === 'finalized' && period.status !== 'finalized';
          const finalized = finalizing ? await store.finalizePayrollWithOvertime(workspace, rowId, patch, userKey(user), user.full_name || user.name || null) : null;
          const updated = finalized?.period || await store.update(workspace, 'payroll_periods', rowId, patch);
          if (!updated) { json(res, 404, { error: 'Payroll period not found' }); return true; }
          json(res, 200, { data: updated }); return true;
        }
        // POST /api/hr/payroll/:id/compute — generate/refresh slips
        if (req.method === 'POST' && rowId && extra === 'compute') {
          const period = await store.get(workspace, 'payroll_periods', rowId);
          if (!period) { json(res, 404, { error: 'Payroll period not found' }); return true; }
          if (period.status === 'finalized') throw new ValidationError('Cannot recompute a finalized payroll period.');
          const monthStr = `${period.period_year}-${String(period.period_month).padStart(2, '0')}`;
          const from = `${monthStr}-01`;
          const nextMonth = period.period_month === 12 ? `${period.period_year + 1}-01` : `${period.period_year}-${String(period.period_month + 1).padStart(2, '0')}`;
          const to = addDays(`${nextMonth}-01`, -1);
          const capTo = to > today() ? today() : to;
          const { rows, ctx } = await attendance(workspace, from, capTo);
          // A period may include an employee who has since separated. Use the
          // dated attendance rows rather than today's master status so an old
          // payroll draft stays true to the period it represents.
          const employees = ctx.selected.filter(employee => rows.some(row => row.employee_id === employee.id));
          const totalDays = daysBetween(from, to).length;
          const results = [];
          for (const employee of employees) {
            const own = rows.filter(row => row.employee_id === employee.id);
            const s = summarize(own);
            const salaryTerms = own.find(row => row.basic_salary !== undefined && row.basic_salary !== null) || {};
            const basicSalary = Number(salaryTerms.basic_salary) || 0;
            const dailyRate = basicSalary > 0 ? basicSalary / totalDays : 0;
            const workedDays = s.attended_days;
            const absentDays = s.absent + s.missing_punch;
            const lateDeduction = basicSalary > 0 ? Math.round((s.late_minutes / (8 * 60)) * dailyRate * 100) / 100 : 0;
            const absentDeduction = Math.round(absentDays * dailyRate * 100) / 100;
            const approvedOvertime = await store.list(workspace, 'overtime', { from, to, eq: { employee_id: employee.id, status: 'approved' } });
            const overtimeAmount = approvedOvertime.reduce((sum, row) => {
              const datedTerms = ctx.resolveEmployee(employee, row.work_date);
              const datedSalary = Number(datedTerms?.basic_salary ?? basicSalary) || 0;
              return sum + (datedSalary / (totalDays * 8 * 60)) * row.overtime_minutes * (row.rate_multiplier || 1.5);
            }, 0);
            const existing = (await store.list(workspace, 'payslips', { eq: { period_id: rowId, employee_id: employee.id } }))[0];
            // A draft recompute refreshes attendance and approved overtime, but it
            // must not silently discard a documented manual payroll adjustment.
            const manual = existing ? {
              leave_encashment: Number(existing.leave_encashment) || 0,
              tax_deduction: Number(existing.tax_deduction) || 0,
              other_deductions: Number(existing.other_deductions) || 0,
              note: existing.note || null
            } : { leave_encashment: 0, tax_deduction: 0, other_deductions: 0, note: null };
            const grossSalary = basicSalary - absentDeduction - lateDeduction + overtimeAmount + manual.leave_encashment;
            const netSalary = Math.max(0, grossSalary - manual.tax_deduction - manual.other_deductions);
            const slipData = {
              period_id: rowId, employee_id: employee.id, basic_salary: basicSalary, worked_days: parseFloat(workedDays.toFixed(1)), absent_days: parseFloat(absentDays.toFixed(1)),
              late_deduction: parseFloat(lateDeduction.toFixed(2)), absent_deduction: parseFloat(absentDeduction.toFixed(2)), overtime_amount: parseFloat(overtimeAmount.toFixed(2)),
              leave_encashment: manual.leave_encashment, gross_salary: parseFloat(grossSalary.toFixed(2)), tax_deduction: manual.tax_deduction, other_deductions: manual.other_deductions, net_salary: parseFloat(netSalary.toFixed(2)), note: manual.note
            };
            if (existing) { results.push(await store.update(workspace, 'payslips', existing.id, slipData)); }
            else { results.push(await store.create(workspace, 'payslips', slipData, userKey(user))); }
          }
          json(res, 200, { ok: true, count: results.length, period_id: rowId }); return true;
        }
        // PATCH /api/hr/payroll/:periodId/slips/:slipId — edit one slip manually
        if (req.method === 'PATCH' && rowId && extra && extra !== 'compute') {
          const slipId = extra;
          const period = await store.get(workspace, 'payroll_periods', rowId);
          if (!period) { json(res, 404, { error: 'Payroll period not found' }); return true; }
          if (period.status === 'finalized') throw new ValidationError('A finalized payroll period cannot be changed.');
          const slip = await store.get(workspace, 'payslips', slipId);
          if (!slip || slip.period_id !== rowId) { json(res, 404, { error: 'Payslip not found' }); return true; }
          const patch = clean('payslips', await readBody(req), { partial: true });
          const grossSalary = (patch.basic_salary ?? slip.basic_salary) - (patch.absent_deduction ?? slip.absent_deduction) - (patch.late_deduction ?? slip.late_deduction) + (patch.overtime_amount ?? slip.overtime_amount) + (patch.leave_encashment ?? slip.leave_encashment);
          const netSalary = Math.max(0, grossSalary - (patch.tax_deduction ?? slip.tax_deduction) - (patch.other_deductions ?? slip.other_deductions));
          const updated = await store.update(workspace, 'payslips', slipId, { ...patch, gross_salary: parseFloat(grossSalary.toFixed(2)), net_salary: parseFloat(netSalary.toFixed(2)) });
          json(res, 200, { data: updated }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      // ---- effective-dated employee lifecycle ----
      if (resource === 'employees' && rowId && extra === 'history') {
        if (req.method !== 'GET') { json(res, 405, { error: 'Method not allowed' }); return true; }
        const lifecycle = await employeeLifecycle(workspace, rowId);
        if (!lifecycle?.employee) { json(res, 404, { error: 'Employee not found' }); return true; }
        json(res, 200, {
          data: {
            employee: employeeForViewer(currentEmployeeFromLifecycle(lifecycle) || lifecycle.employee, user),
            employment_history: safeEmploymentHistory(lifecycle, user)
          }
        });
        return true;
      }
      if (resource === 'employees' && rowId && extra === 'employment') {
        if (req.method !== 'POST') { json(res, 405, { error: 'Method not allowed' }); return true; }
        const employee = await store.get(workspace, 'employees', rowId);
        if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
        const body = await readBody(req);
        const action = String(body.action || '').trim().toLowerCase();
        if (action === 'separate') {
          const effectiveOn = date('Employment end date')(body.effective_on);
          const separationReason = required('Separation reason', 500)(body.separation_reason);
          await assertPayrollSourcesOpen(workspace, payrollMonthsAffectedFrom(effectiveOn), 'end this employment episode');
          const episode = await store.endEmployment(workspace, rowId, { effective_on: effectiveOn, separation_reason: separationReason }, userKey(user), today());
          await recordAudit(workspace, user, {
            action: 'employment.episode_separated', resource: 'employment_episode', resourceId: episode.id, employeeId: rowId,
            summary: `Ended an employment episode for ${employee.full_name || 'an employee'}.`,
            metadata: { effective_on: effectiveOn, episode_number: episode.episode_number || null }
          });
          json(res, 200, { data: episode }); return true;
        }
        if (action === 'rehire') {
          if (hasOwn(body, 'basic_salary')) throw new ValidationError('Salary is controlled through the Payroll compensation workflow.');
          const startedOn = date('Rehire date')(body.started_on);
          const rehire = {
            started_on: startedOn,
            department: text(120)(body.department),
            designation: text(120)(body.designation),
            shift_id: id('Shift')(body.shift_id),
            weekly_off_days: weekdays(body.weekly_off_days),
            device_pin: pin(body.device_pin)
          };
          if (rehire.shift_id && !await store.get(workspace, 'shifts', rehire.shift_id)) throw new ValidationError('Shift was not found.');
          await assertPayrollSourcesOpen(workspace, payrollMonthsAffectedFrom(startedOn), 'start this rehire episode');
          const episode = await store.rehireEmployee(workspace, rowId, rehire, userKey(user), today());
          if (!episode) { json(res, 404, { error: 'Employee not found' }); return true; }
          await recordAudit(workspace, user, {
            action: 'employment.rehired', resource: 'employment_episode', resourceId: episode.id, employeeId: rowId,
            summary: `Started a rehire employment episode for ${employee.full_name || 'an employee'}.`,
            metadata: { started_on: startedOn, episode_number: episode.episode_number || null }
          });
          json(res, 201, { data: episode }); return true;
        }
        throw new ValidationError('Choose either separate or rehire for the employment action.');
      }
      if (resource === 'employees' && rowId && extra === 'job-history') {
        if (req.method !== 'POST') { json(res, 405, { error: 'Method not allowed' }); return true; }
        const employee = await store.get(workspace, 'employees', rowId);
        if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
        const body = await readBody(req);
        if (!hasOwn(body, 'effective_from')) throw new ValidationError('An effective date is required for a job terms change.');
        const input = clean('employee_job_history', body, { partial: true });
        if (!['department', 'designation', 'shift_id', 'weekly_off_days'].some(field => hasOwn(input, field))) throw new ValidationError('Change at least one job term before scheduling it.');
        if (input.shift_id && !await store.get(workspace, 'shifts', input.shift_id)) throw new ValidationError('Shift was not found.');
        await assertPayrollSourcesOpen(workspace, payrollMonthsAffectedFrom(input.effective_from), 'schedule this job terms change');
        const created = await store.addJobHistory(workspace, rowId, input, userKey(user), today());
        await recordAudit(workspace, user, {
          action: 'employee.job_terms_scheduled', resource: 'employee_job_history', resourceId: created.id, employeeId: rowId,
          summary: `Scheduled effective job terms for ${employee.full_name || 'an employee'}.`,
          metadata: { effective_from: created.effective_from, fields: ['department', 'designation', 'shift_id', 'weekly_off_days'].filter(field => hasOwn(input, field)) }
        });
        json(res, 201, { data: created }); return true;
      }
      if (resource === 'employees' && rowId && extra === 'pin-history') {
        if (req.method !== 'POST') { json(res, 405, { error: 'Method not allowed' }); return true; }
        const employee = await store.get(workspace, 'employees', rowId);
        if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
        const body = await readBody(req);
        if (!hasOwn(body, 'effective_from') || !hasOwn(body, 'device_pin')) throw new ValidationError('An effective date and a biometric PIN value are required. Use a blank PIN only to remove it.');
        const input = clean('employee_pin_history', body, { partial: true });
        await assertPayrollSourcesOpen(workspace, payrollMonthsAffectedFrom(input.effective_from), 'schedule this biometric PIN change');
        const created = await store.addPinHistory(workspace, rowId, input, userKey(user), today());
        await recordAudit(workspace, user, {
          action: 'employee.pin_scheduled', resource: 'employee_pin_history', resourceId: created.id, employeeId: rowId,
          summary: `Scheduled a biometric PIN change for ${employee.full_name || 'an employee'}.`,
          metadata: { effective_from: created.effective_from, pin_assigned: Boolean(created.device_pin) }
        });
        json(res, 201, { data: created }); return true;
      }
      if (resource === 'employees' && rowId && extra === 'compensation') {
        if (!canAccessScreen(user, 'hr-payroll')) { forbid(res); return true; }
        if (req.method !== 'POST') { json(res, 405, { error: 'Method not allowed' }); return true; }
        const employee = await store.get(workspace, 'employees', rowId);
        if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
        const body = await readBody(req);
        if (hasOwn(body, 'approval_status') || hasOwn(body, 'effective_to') || hasOwn(body, 'reviewed_by') || hasOwn(body, 'reviewed_at')) throw new ValidationError('Compensation proposals always begin pending Payroll review.');
        if (!hasOwn(body, 'monthly_basic_salary') || !hasOwn(body, 'effective_from') || !hasOwn(body, 'reason')) throw new ValidationError('Salary, effective date, and reason are required for a compensation proposal.');
        const input = clean('employee_compensation_history', body, { partial: true });
        requireFirstFuturePayrollMonth(input.effective_from);
        await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(input.effective_from)], 'propose this salary change');
        const created = await store.proposeCompensation(workspace, rowId, input, userKey(user));
        await recordAudit(workspace, user, {
          action: 'compensation.proposed', resource: 'employee_compensation', resourceId: created.id, employeeId: rowId,
          summary: `Proposed an effective compensation change for ${employee.full_name || 'an employee'}.`,
          metadata: { effective_from: created.effective_from }
        });
        json(res, 201, { data: created }); return true;
      }
      if (resource === 'employees' && rowId && extra === 'profile') {
        if (req.method !== 'GET') { json(res, 405, { error: 'Method not allowed' }); return true; }
        const profile = await employee360Profile(workspace, user, rowId);
        if (!profile) { json(res, 404, { error: 'Employee not found' }); return true; }
        json(res, 200, { data: profile }); return true;
      }
      const CRUD = { employees: 'employees', shifts: 'shifts', leaves: 'leaves', holidays: 'holidays', devices: 'devices' };
      const kind = CRUD[resource];
      if (!kind) { json(res, 404, { error: 'Not found' }); return true; }
      if (req.method === 'GET' && !rowId) {
        const range = kind === 'leaves' || kind === 'holidays' ? { from: params.get('from') || undefined, to: params.get('to') || undefined } : {};
        if ((range.from && !isDate(range.from)) || (range.to && !isDate(range.to))) throw new ValidationError('Dates must look like 2026-12-15.');
        let rows = await store.list(workspace, kind, range);
        if (kind === 'devices') rows = rows.map(deviceView);
        if (kind === 'employees') {
          const [episodes, jobs, pins, compensation] = await Promise.all([
            store.list(workspace, 'employment_episodes'),
            store.list(workspace, 'employee_job_history'),
            store.list(workspace, 'employee_pin_history'),
            store.list(workspace, 'employee_compensation_history')
          ]);
          const lifecycle = { episodes, jobHistory: jobs, pinHistory: pins, compensationHistory: compensation };
          rows = rows.map(row => employeeForViewer(employeeAsOf(row, today(), lifecycle), user));
        }
        if (kind === 'leaves') {
          const [employees, policies, holidays, charges] = await Promise.all([
            store.list(workspace, 'employees'),
            store.list(workspace, 'leave_policies'),
            store.list(workspace, 'holidays', range),
            store.list(workspace, 'leave_day_charges', range)
          ]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          const employeesById = new Map(employees.map(item => [item.id, item]));
          const chargesByLeave = new Map();
          charges.filter(charge => !charge.voided_at).forEach(charge => {
            if (!chargesByLeave.has(charge.leave_id)) chargesByLeave.set(charge.leave_id, []);
            chargesByLeave.get(charge.leave_id).push(charge);
          });
          const policy = policies[0] || null;
          rows = rows.map(row => {
            const plan = leaveChargePlan(row, {
              employee: employeesById.get(row.employee_id),
              holidays: holidays.filter(holiday => holiday.holiday_date >= row.start_date && holiday.holiday_date <= row.end_date),
              policy
            });
            const activeCharges = chargesByLeave.get(row.id) || [];
            const chargeableDays = activeCharges.length
              ? activeCharges.reduce((total, charge) => total + Number(charge.charge_units || 0), 0)
              : plan.chargeable_days;
            const policyExplanation = plan.policy_configured
              ? 'Configured ' + plan.calculation_basis + ' leave policy applied.'
              : 'Legacy calendar calculation shown until a leave charging policy is configured.';
            return {
              ...row,
              employee_name: names.get(row.employee_id) || 'Removed employee',
              days: daysBetween(row.start_date, row.end_date).length,
              chargeable_days: chargeableDays,
              calculation_basis: activeCharges[0]?.calculation_basis || plan.calculation_basis,
              policy_configured: plan.policy_configured,
              charge_summary: {
                ...plan,
                chargeable_days: chargeableDays,
                recorded_charge_count: activeCharges.length,
                policy_explanation: policyExplanation
              },
              policy_explanation: policyExplanation
            };
          });
        }
        json(res, 200, { data: rows }); return true;
      }
      if (req.method === 'POST' && !rowId) {
        const input = clean(kind, await readBody(req));
        let linkedEmployee = null;
        if (kind === 'leaves') {
          linkedEmployee = await store.get(workspace, 'employees', input.employee_id);
          if (!linkedEmployee) { json(res, 404, { error: 'Employee not found' }); return true; }
          await assertLeaveIntervalAvailable(workspace, input);
          await assertPayrollSourcesOpen(workspace, payrollMonthsInRange(input.start_date, input.end_date), input.status === 'Approved' ? 'approve this leave request' : 'submit this leave request');
          if (input.status === 'Approved') await validateLeaveQuotaForApproval(workspace, input);
          if (input.override_reason) Object.assign(input, { override_by: userKey(user), override_at: new Date(now()).toISOString() });
          if (input.status !== 'Pending') Object.assign(input, { decided_by_name: user.full_name || null, decided_at: new Date(now()).toISOString() });
        }
        if (kind === 'holidays') await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(input.holiday_date)], 'add this holiday');
        if (kind === 'employees' && input.shift_id && !await store.get(workspace, 'shifts', input.shift_id)) throw new ValidationError('Shift was not found.');
        if (kind === 'employees' && input.basic_salary !== undefined && !canAccessScreen(user, 'hr-payroll')) { forbid(res); return true; }
        if (kind === 'employees') await validateCrmUserLink(workspace, user, input);
        const created = kind === 'employees'
          ? await store.createLifecycleEmployee(workspace, input, userKey(user), today())
          : await store.create(workspace, kind, input, userKey(user));
        const leaveCharges = kind === 'leaves' && created.status === 'Approved'
          ? await recordLeaveCharges(workspace, created, linkedEmployee, userKey(user))
          : [];
        if (kind === 'employees') await recordAudit(workspace, user, {
          action: 'employee.created', resource: 'employee', resourceId: created.id, employeeId: created.id,
          summary: `Created employee record for ${created.full_name || 'an employee'}.`,
          metadata: { has_crm_link: Boolean(created.crm_user_key), has_device_pin: Boolean(created.device_pin), has_default_shift: Boolean(created.shift_id) }
        });
        if (kind === 'leaves') await recordAudit(workspace, user, {
          action: created.status === 'Approved' ? 'leave.approved' : 'leave.submitted', resource: 'leave', resourceId: created.id, employeeId: created.employee_id,
          summary: `${created.status === 'Approved' ? 'Approved' : 'Submitted'} ${created.leave_type} leave for ${linkedEmployee.full_name || 'an employee'}.`,
          metadata: { leave_type: created.leave_type, start_date: created.start_date, end_date: created.end_date, status: created.status, leave_charges: leaveCharges.length }
        });
        if (kind === 'devices') await recordAudit(workspace, user, {
          action: created.status === 'Active' ? 'device.approved' : 'device.registered', resource: 'device', resourceId: created.id,
          summary: created.status === 'Active' ? 'Registered and approved an attendance terminal.' : 'Registered an attendance terminal for review.',
          metadata: { status: created.status }
        });
        if (kind === 'shifts') await recordAudit(workspace, user, {
          action: 'shift.created', resource: 'shift', resourceId: created.id,
          summary: 'Created a workforce shift definition.', metadata: { status: created.status || 'Active' }
        });
        if (kind === 'holidays') await recordAudit(workspace, user, {
          action: 'holiday.created', resource: 'holiday', resourceId: created.id,
          summary: 'Added a company holiday to the workforce calendar.', metadata: { holiday_date: created.holiday_date }
        });
        json(res, 201, { data: kind === 'employees' ? employeeForViewer(created, user) : created }); return true;
      }
      if (req.method === 'PATCH' && rowId) {
        const body = await readBody(req);
        if (kind === 'employees') {
          const blocked = employeeTemporalFields(body);
          if (blocked.length) throw new ValidationError(temporalFieldMessage(blocked));
        }
        const patch = clean(kind, body, { partial: true });
        let existing = null;
        if (kind === 'leaves') {
          existing = await store.get(workspace, 'leaves', rowId);
          if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
          const merged = { ...existing, ...patch };
          if (merged.end_date < merged.start_date) throw new ValidationError('End date cannot be before the start date.');
          await assertPayrollSourcesOpen(workspace, [
            ...payrollMonthsInRange(existing.start_date, existing.end_date),
            ...payrollMonthsInRange(merged.start_date, merged.end_date)
          ], 'change this leave request');
          const cancelling = patch.status === 'Cancelled' && ['Pending', 'Approved'].includes(existing.status);
          const changesDecidedLeave = Object.entries(patch).some(([key, value]) => key !== 'status' || value !== existing.status);
          if (existing.status !== 'Pending' && changesDecidedLeave && !cancelling) throw new ValidationError('A decided leave record cannot be changed. Create a new request if dates or leave type must change.');
          if (cancelling) {
            if (!patch.cancellation_reason || patch.cancellation_reason.length < 3) throw new ValidationError('Provide a cancellation reason before cancelling this leave request.');
            Object.assign(patch, { cancelled_by: userKey(user), cancelled_at: new Date(now()).toISOString() });
          } else if (patch.status === 'Cancelled') {
            throw new ValidationError('Only a pending or approved leave record can be cancelled.');
          }
          if (patch.override_reason) Object.assign(patch, { override_by: userKey(user), override_at: new Date(now()).toISOString() });
          if (!cancelling) await assertLeaveIntervalAvailable(workspace, merged, existing.id);
          if (patch.status === 'Approved' && existing.status !== 'Approved') await validateLeaveQuotaForApproval(workspace, merged, existing.id);
          if (patch.status && patch.status !== existing.status) Object.assign(patch, { decided_by_name: user.full_name || null, decided_at: new Date(now()).toISOString() });
        }
        if (kind === 'employees') await validateCrmUserLink(workspace, user, patch, rowId);
        if (!existing) existing = await store.get(workspace, kind, rowId);
        if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
        const updated = await store.update(workspace, kind, rowId, patch);
        if (!updated) { json(res, 404, { error: 'Record not found' }); return true; }
        let leaveChargeCount = 0;
        if (kind === 'leaves' && patch.status && patch.status !== existing.status) {
          const chargeEmployee = await store.get(workspace, 'employees', updated.employee_id);
          if (updated.status === 'Approved') leaveChargeCount = (await recordLeaveCharges(workspace, updated, chargeEmployee, userKey(user))).length;
          if (updated.status === 'Cancelled') leaveChargeCount = (await voidLeaveCharges(workspace, updated, userKey(user), patch.cancellation_reason)).length;
        }
        if (kind === 'employees') await recordAudit(workspace, user, {
          action: 'employee.identity_updated', resource: 'employee', resourceId: updated.id, employeeId: updated.id,
          summary: `Updated identity details for ${updated.full_name || 'an employee'}.`,
          metadata: { fields: Object.keys(patch) }
        });
        if (kind === 'leaves' && patch.status && patch.status !== existing.status) {
          const employee = await store.get(workspace, 'employees', updated.employee_id);
          await recordAudit(workspace, user, {
            action: `leave.${String(updated.status || '').toLowerCase()}`, resource: 'leave', resourceId: updated.id, employeeId: updated.employee_id,
            summary: `${updated.status} ${updated.leave_type} leave for ${employee?.full_name || 'an employee'}.`,
            metadata: { leave_type: updated.leave_type, start_date: updated.start_date, end_date: updated.end_date, status: updated.status, leave_charges: leaveChargeCount }
          });
        }
        if (kind === 'devices' && patch.status && patch.status !== existing.status) await recordAudit(workspace, user, {
          action: updated.status === 'Active' ? 'device.approved' : 'device.status_updated', resource: 'device', resourceId: updated.id,
          summary: updated.status === 'Active' ? 'Approved an attendance terminal.' : `Changed an attendance terminal to ${updated.status}.`,
          metadata: { status: updated.status }
        });
        if (kind === 'shifts') await recordAudit(workspace, user, {
          action: 'shift.updated', resource: 'shift', resourceId: updated.id,
          summary: 'Updated a workforce shift definition.', metadata: { fields: Object.keys(patch) }
        });
        json(res, 200, { data: kind === 'devices' ? deviceView(updated) : kind === 'employees' ? employeeForViewer(updated, user) : updated }); return true;
      }
      if (req.method === 'DELETE' && rowId && kind === 'holidays') {
        const existing = await store.get(workspace, kind, rowId);
        if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
        await assertPayrollSourcesOpen(workspace, [payrollMonthForDate(existing.holiday_date)], 'delete this holiday');
        if (!await store.remove(workspace, kind, rowId)) { json(res, 404, { error: 'Record not found' }); return true; }
        await recordAudit(workspace, user, {
          action: 'holiday.deleted', resource: 'holiday', resourceId: rowId,
          summary: 'Removed a company holiday from the workforce calendar.', metadata: { holiday_date: existing.holiday_date }
        });
        json(res, 200, { ok: true }); return true;
      }
      json(res, 405, { error: 'Method not allowed' }); return true;
    } catch (error) {
      if (error instanceof ValidationError || error.status === 422) { json(res, 422, { error: error.message }); return true; }
      if (error.status === 409) { json(res, 409, { error: error.message }); return true; }
      throw error;
    }
  }

  // ZKTeco ADMS push endpoints. Terminals are not CRM users: a terminal is
  // trusted only once HR has approved its serial number. Unknown terminals
  // are recorded as Pending so HR can approve them from the Devices screen.
  async function handleIclock(req, res, url, workspace, { readRawBody, clientIp } = {}) {
    if (!isIclockPath(url.pathname)) return false;
    const endpoint = url.pathname.toLowerCase().replace(/^\/iclock\//, '').replace(/\.aspx$/, '');
    const reply = (status, body) => sendText(res, status, body, { 'Content-Type': 'text/plain; charset=utf-8' });
    const rawSerial = String(url.searchParams.get('SN') || url.searchParams.get('sn') || '').trim().toUpperCase();
    if (!/^[0-9A-Z_-]{3,64}$/.test(rawSerial)) { reply(400, 'ERROR: missing SN'); return true; }
    let device = await store.findDevice(workspace, rawSerial);
    const seen = { last_seen_at: new Date(now()).toISOString(), last_ip: clientIp ? String(clientIp).slice(0, 64) : null };
    if (!device) {
      try { device = await store.create(workspace, 'devices', { serial_number: rawSerial, name: null, location: null, status: 'Pending', timezone_offset: tz, ...seen }); }
      catch (error) { if (error.status !== 409) throw error; device = await store.findDevice(workspace, rawSerial); }
    } else {
      const firmware = url.searchParams.get('pushver') || url.searchParams.get('pushcommkey') ? String(url.searchParams.get('pushver') || device.firmware || '').slice(0, 60) || null : device.firmware;
      device = await store.update(workspace, 'devices', device.id, { ...seen, ...(firmware !== device.firmware ? { firmware } : {}) }) || device;
    }
    const approved = device.status === 'Active';
    const deviceTz = device.timezone_offset || tz;
    if (endpoint === 'cdata' && req.method === 'GET') {
      // Handshake: tell the terminal what to upload and how often.
      const tzHours = offsetMinutes(deviceTz) / 60;
      reply(200, [`GET OPTION FROM: ${rawSerial}`, `ATTLOGStamp=${device.att_stamp || 'None'}`, `OPERLOGStamp=${device.op_stamp || 'None'}`, 'ATTPHOTOStamp=None', 'ErrorDelay=60', 'Delay=30', 'TransTimes=00:00;14:05', 'TransInterval=1', 'TransFlag=TransData AttLog OpLog EnrollUser', `TimeZone=${Number.isInteger(tzHours) ? tzHours : tzHours.toFixed(1)}`, 'Realtime=1', 'Encrypt=None', ''].join('\r\n'));
      return true;
    }
    if (endpoint === 'cdata' && req.method === 'POST') {
      const table = String(url.searchParams.get('table') || '').toUpperCase();
      const body = await readRawBody(req);
      // A terminal waiting for approval keeps its records and resends them later.
      if (!approved) { reply(200, device.status === 'Disabled' ? 'OK' : 'ERROR: device not approved'); return true; }
      const stamp = String(url.searchParams.get('Stamp') || url.searchParams.get('stamp') || '').slice(0, 40) || null;
      if (table === 'ATTLOG') {
        const records = parseAttlog(body, deviceTz).map(record => ({ ...record, device_id: device.id }));
        await store.insertPunches(workspace, records);
        if (stamp) await store.update(workspace, 'devices', device.id, { att_stamp: stamp });
        reply(200, `OK: ${records.length}`); return true;
      }
      if (table === 'OPERLOG') {
        const users = parseOperlogUsers(body);
        if (users.length) await store.upsertDeviceUsers(workspace, device.id, users);
        if (stamp) await store.update(workspace, 'devices', device.id, { op_stamp: stamp });
        reply(200, `OK: ${String(body || '').split(/\r?\n/).filter(Boolean).length}`); return true;
      }
      reply(200, 'OK'); return true;
    }
    if (endpoint === 'getrequest') { reply(200, 'OK'); return true; }
    if (endpoint === 'devicecmd') { if (req.method === 'POST') await readRawBody(req); reply(200, 'OK'); return true; }
    reply(405, 'ERROR: method not allowed'); return true;
  }

  return { handle, handleIclock };
}

module.exports = {
  HR_ROLES, LEAVE_TYPES, LEAVE_STATUSES, DEVICE_STATUSES, ATTENDANCE_STATUSES, OVERTIME_STATUSES, SWAP_STATUSES, PAYROLL_STATUSES,
  isHrPath, isIclockPath, localDate, localToMs, addDays, parseAttlog, parseOperlogUsers, computeAttendance, summarize,
  createMemoryHrStore, createSqlHrStore, createHrApi
};
