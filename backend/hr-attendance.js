'use strict';
// HR roster and attendance portal.
//
// HR (and the super admin) manage employees, shifts, the weekly roster, leave,
// holidays and attendance corrections through /api/hr. Punches come from
// ZKTeco terminals over the ADMS "push" protocol on /iclock/*: the terminal
// calls the CRM, so no office PC or polling script is needed.
//
// Daily attendance is computed on read from punches + roster + leave +
// holidays + corrections, so a roster or correction change is reflected
// immediately in every report.
const crypto = require('node:crypto');
const { canAccessScreen, hrScreenForApiPath } = require('./security-utils');

const HR_ROLES = Object.freeze(['hr']);
const LEAVE_TYPES = Object.freeze(['Annual', 'Casual', 'Sick', 'Unpaid', 'Other']);
const LEAVE_STATUSES = Object.freeze(['Pending', 'Approved', 'Rejected', 'Cancelled']);
const DEVICE_STATUSES = Object.freeze(['Pending', 'Active', 'Disabled']);
const ATTENDANCE_STATUSES = Object.freeze(['Present', 'Late', 'Half day', 'Absent', 'Missing punch', 'On duty', 'Not yet in', 'Leave', 'Holiday', 'Off', 'Upcoming']);
const OVERTIME_STATUSES = Object.freeze(['pending', 'approved', 'rejected']);
const SWAP_STATUSES = Object.freeze(['pending', 'approved', 'rejected']);
const PAYROLL_STATUSES = Object.freeze(['draft', 'finalized']);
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
    status: oneOf('Status', LEAVE_STATUSES), reason: text(1000)
  },
  holidays: { holiday_date: date('Date'), name: required('Holiday name', 120) },
  devices: { serial_number: serial, name: text(120), location: text(200), status: oneOf('Status', DEVICE_STATUSES), timezone_offset: offset },
  overtime: {
    employee_id: id('Employee'), work_date: date('Date'), overtime_minutes: integer('Overtime minutes', 1, 1440),
    rate_multiplier: value => { const n = Number(value ?? 1.5); if (!Number.isFinite(n) || n < 1 || n > 5) throw new ValidationError('Rate multiplier must be between 1 and 5.'); return n; },
    status: oneOf('Status', OVERTIME_STATUSES), note: text(500)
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
  payslips: { basic_salary: 0, late_deduction: 0, absent_deduction: 0, overtime_amount: 0, leave_encashment: 0, tax_deduction: 0, other_deductions: 0 }
};
const REQUIRED_ON_CREATE = { shifts: ['start_time', 'end_time'], leaves: ['employee_id', 'start_date', 'end_date'], holidays: ['holiday_date'], overtime: ['employee_id', 'work_date', 'overtime_minutes'], leave_quotas: ['employee_id', 'year', 'leave_type', 'quota_days'], shift_swaps: ['requester_id', 'swap_with_id', 'swap_date'], payroll_periods: ['period_month', 'period_year'] };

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

// employees: active employees; punches: [{ employee_id, punched_at }]
// Returns one row per employee per day in [from, to].
function computeAttendance({ employees, shifts, roster, leaves, holidays, corrections, punches, from, to, now = Date.now(), tz = DEFAULT_OFFSET }) {
  const shiftsById = new Map(shifts.map(shift => [shift.id, shift]));
  const defaultShift = shifts.find(shift => shift.status !== 'Archived') || null;
  const rosterByKey = new Map(roster.map(entry => [`${entry.employee_id}|${entry.work_date}`, entry]));
  const holidayByDate = new Map(holidays.map(holiday => [holiday.holiday_date, holiday]));
  const latestCorrection = new Map();
  corrections.slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).forEach(item => latestCorrection.set(`${item.employee_id}|${item.work_date}`, item));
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
      const schedule = scheduleFor(employee, workDate, { rosterByKey, shiftsById, defaultShift });
      const shiftWin = schedule.off ? { from: localToMs(workDate, '00:00', tz), until: localToMs(workDate, '00:00', tz) + DAY } : shiftWindow(schedule.shift, workDate, tz);
      const own = [];
      times.forEach((value, index) => { if (!used.has(index) && value >= shiftWin.from && value < shiftWin.until) { own.push(value); used.add(index); } });
      if (workDate < from) continue;
      if (employee.joined_on && workDate < employee.joined_on) continue;
      const correction = latestCorrection.get(`${employee.id}|${workDate}`);
      let checkIn = own.length ? own[0] : null;
      let checkOut = own.length > 1 && own[own.length - 1] - own[0] >= MINUTE ? own[own.length - 1] : null;
      if (correction?.check_in) checkIn = Date.parse(correction.check_in);
      if (correction?.check_out) checkOut = Date.parse(correction.check_out);
      const holiday = holidayByDate.get(workDate);
      const leave = leaves.find(item => item.employee_id === employee.id && item.status === 'Approved' && item.start_date <= workDate && item.end_date >= workDate);
      const row = {
        employee_id: employee.id, employee_name: employee.full_name, employee_code: employee.employee_code || null, department: employee.department || null, device_pin: employee.device_pin || null,
        work_date: workDate, shift_id: schedule.shift?.id || null, shift_name: schedule.off ? 'Off' : schedule.shift.name,
        shift_start: schedule.shift && !schedule.off ? schedule.shift.start_time : null, shift_end: schedule.shift && !schedule.off ? schedule.shift.end_time : null,
        schedule_source: schedule.source,
        check_in: checkIn ? new Date(checkIn).toISOString() : null, check_out: checkOut ? new Date(checkOut).toISOString() : null,
        check_in_local: checkIn ? localTime(checkIn, tz) : null, check_out_local: checkOut ? localTime(checkOut, tz) : null,
        punch_count: own.length, late_minutes: 0, early_leave_minutes: 0, worked_minutes: 0, overtime_minutes: 0,
        corrected: Boolean(correction), correction_reason: correction?.reason || null, leave_type: leave?.leave_type || null, holiday_name: holiday?.name || null, status: 'Absent'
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
      const scheduled = Math.max(0, minutesBetween(shiftWin.start, shiftWin.end) - breakMinutes);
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
  return rows.sort((a, b) => a.work_date.localeCompare(b.work_date) || a.employee_name.localeCompare(b.employee_name));
}

function summarize(rows) {
  const count = status => rows.filter(row => row.status === status).length;
  const scheduled = rows.filter(row => !['Off', 'Holiday', 'Upcoming'].includes(row.status));
  return {
    days: rows.length, scheduled_days: scheduled.length,
    present: count('Present') + count('Late') + count('Half day') + count('On duty') + count('Missing punch'),
    late: count('Late'), half_day: count('Half day'), absent: count('Absent'), missing_punch: count('Missing punch'), on_duty: count('On duty'),
    not_yet_in: count('Not yet in'), leave: count('Leave'), holiday: count('Holiday'), off: count('Off'),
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
const KINDS = ['employees', 'shifts', 'roster', 'devices', 'punches', 'corrections', 'leaves', 'holidays', 'device_users', 'overtime', 'leave_quotas', 'shift_swaps', 'payroll_periods', 'payslips'];
const RANGE_COLUMN = { roster: 'work_date', punches: 'local_date', corrections: 'work_date', holidays: 'holiday_date', overtime: 'work_date', shift_swaps: 'swap_date' };
const conflict = message => { const error = new Error(message); error.status = 409; return error; };
const CONFLICT_MESSAGES = {
  employees: 'Another employee already uses this device PIN or employee code.', shifts: 'A shift with this name already exists.',
  devices: 'This device serial number is already registered.', holidays: 'A holiday already exists on this date.'
};

function createMemoryHrStore({ seedDemo = false } = {}) {
  const now = () => new Date().toISOString();
  const data = Object.fromEntries(KINDS.map(kind => [kind, []]));
  const uniqueKeys = {
    employees: [row => row.device_pin ? `pin:${row.device_pin}` : null, row => row.employee_code ? `code:${row.employee_code.toLowerCase()}` : null],
    shifts: [row => `name:${row.name.toLowerCase()}`], devices: [row => `sn:${row.serial_number}`], holidays: [row => `d:${row.holiday_date}`],
    overtime: [row => `${row.employee_id}:${row.work_date}`],
    leave_quotas: [row => `${row.employee_id}:${row.year}:${row.leave_type}`],
    payroll_periods: [row => `${row.period_year}:${String(row.period_month).padStart(2, '0')}`]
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
      assertUnique(kind, row);
      data[kind].push(row); return copy(row);
    },
    async update(_workspace, kind, rowId, patch) {
      const row = data[kind].find(item => item.id === rowId); if (!row) return null;
      assertUnique(kind, { ...row, ...patch }, rowId);
      Object.assign(row, patch, { updated_at: now() }); return copy(row);
    },
    async remove(_workspace, kind, rowId) { const index = data[kind].findIndex(row => row.id === rowId); if (index < 0) return false; data[kind].splice(index, 1); return true; },
    async setRoster(_workspace, entries) {
      for (const entry of entries) {
        const index = data.roster.findIndex(row => row.employee_id === entry.employee_id && row.work_date === entry.work_date);
        if (index >= 0) data.roster.splice(index, 1);
        if (entry.assignment !== 'default') data.roster.push({ id: crypto.randomUUID(), employee_id: entry.employee_id, work_date: entry.work_date, shift_id: entry.assignment === 'off' ? null : entry.assignment, is_off: entry.assignment === 'off', note: entry.note || null, created_at: now(), updated_at: now() });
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
  shift_swaps: { table: 'crm.hr_shift_swaps', dates: ['swap_date'], order: 'crm.hr_shift_swaps.swap_date DESC' },
  payroll_periods: { table: 'crm.hr_payroll_periods', order: 'period_year DESC, period_month DESC' },
  payslips: { table: 'crm.hr_payslips', order: 'created_at' }
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_COLUMNS = new Set(['id', 'employee_id', 'shift_id', 'device_id', 'requester_id', 'swap_with_id', 'requester_shift_id', 'swap_with_shift_id', 'period_id', 'reviewed_by', 'finalized_by']);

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
    throw error;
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
      if (kind !== 'device_users') row.created_by = uuid(actorKey);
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
      const touch = kind === 'holidays' || kind === 'punches' || kind === 'corrections' ? '' : ', updated_at = now()';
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
      for (const entry of entries) {
        if (!uuid(entry.employee_id)) throw new ValidationError('Employee was not found.');
        if (entry.assignment === 'default') { await sql.query('DELETE FROM crm.hr_roster WHERE workspace_id = $1 AND employee_id = $2 AND work_date = $3::date', [workspace, entry.employee_id, entry.work_date]); continue; }
        const shiftId = entry.assignment === 'off' ? null : uuid(entry.assignment);
        if (entry.assignment !== 'off' && !shiftId) throw new ValidationError('Shift was not found.');
        try {
          await sql.query(`INSERT INTO crm.hr_roster (workspace_id, employee_id, work_date, shift_id, is_off, note, created_by) VALUES ($1, $2, $3::date, $4, $5, $6, $7)
            ON CONFLICT (employee_id, work_date) DO UPDATE SET shift_id = EXCLUDED.shift_id, is_off = EXCLUDED.is_off, note = EXCLUDED.note, updated_at = now()`, [workspace, entry.employee_id, entry.work_date, shiftId, entry.assignment === 'off', entry.note || null, uuid(actorKey)]);
        } catch (error) { translate('roster')(error); }
      }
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
    async findDevice(workspace, serialNumber) { return normalize((await sql.query('SELECT * FROM crm.hr_devices WHERE workspace_id = $1 AND serial_number = $2', [workspace, serialNumber]))[0]); },
    async recentPunches(workspace, limit) { return rowsOf(await sql.query('SELECT *, local_date::text AS local_date FROM crm.hr_punches WHERE workspace_id = $1 ORDER BY punched_at DESC LIMIT $2', [workspace, limit])); }
  };
}

// ---------------------------------------------------------------- API
function csvCell(value) { const textValue = String(value ?? ''); return /[",\n]/.test(textValue) ? `"${textValue.replace(/"/g, '""')}"` : textValue; }
const hours = minutes => Math.round(minutes / 6) / 10;

function createHrApi({ store, json, readBody, sendText, now = () => Date.now(), tz = DEFAULT_OFFSET, onlineWindowMs = 5 * 60 * 1000 }) {
  const userKey = user => user.db_id || user.id;
  const forbid = res => json(res, 403, { error: 'Access denied — insufficient permission' });
  const today = () => localDate(now(), tz);

  async function context(workspace, from, to, { employeeId } = {}) {
    const [employees, shifts, roster, leaves, holidays, corrections, punches] = await Promise.all([
      store.list(workspace, 'employees'), store.list(workspace, 'shifts'), store.list(workspace, 'roster', { from: addDays(from, -1), to }),
      store.list(workspace, 'leaves', { from, to }), store.list(workspace, 'holidays', { from, to }), store.list(workspace, 'corrections', { from, to }),
      store.list(workspace, 'punches', { from: addDays(from, -1), to: addDays(to, 1) })
    ]);
    const byPin = new Map(employees.filter(item => item.device_pin).map(item => [item.device_pin, item.id]));
    const linked = punches.map(punch => ({ ...punch, employee_id: byPin.get(punch.device_pin) || null }));
    const active = employees.filter(item => item.status === 'Active' && (!employeeId || item.id === employeeId));
    return { employees, shifts, roster, leaves, holidays, corrections, punches: linked, active };
  }

  async function attendance(workspace, from, to, options = {}) {
    const ctx = await context(workspace, from, to, options);
    const rows = computeAttendance({ employees: ctx.active, shifts: ctx.shifts, roster: ctx.roster, leaves: ctx.leaves, holidays: ctx.holidays, corrections: ctx.corrections, punches: ctx.punches, from, to, now: now(), tz });
    return { rows, ctx };
  }

  const deviceView = device => ({ ...device, online: Boolean(device.last_seen_at && now() - Date.parse(device.last_seen_at) < onlineWindowMs) });

  async function overview(workspace, params) {
    const day = params.get('date') || today();
    if (!isDate(day)) throw new ValidationError('Date must look like 2026-12-15.');
    const { rows, ctx } = await attendance(workspace, day, day);
    const devices = (await store.list(workspace, 'devices')).map(deviceView);
    const recent = await store.recentPunches(workspace, 15);
    const names = new Map(ctx.employees.filter(item => item.device_pin).map(item => [item.device_pin, item.full_name]));
    return {
      date: day, summary: { employees: ctx.active.length, ...summarize(rows) }, rows,
      devices: { total: devices.length, online: devices.filter(item => item.online && item.status === 'Active').length, pending: devices.filter(item => item.status === 'Pending').length },
      recent_punches: recent.map(punch => ({ ...punch, employee_name: names.get(punch.device_pin) || null, local_time: localTime(Date.parse(punch.punched_at), tz) })),
      pending_leaves: ctx.leaves.filter(item => item.status === 'Pending').length
    };
  }

  async function monthly(workspace, params) {
    const month = params.get('month') || today().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ValidationError('Month must look like 2026-12.');
    const from = `${month}-01`;
    const to = addDays(`${month.slice(0, 4)}-${String(Number(month.slice(5)) % 12 + 1).padStart(2, '0')}-01`.replace(/^(\d{4})-01-01$/, (_, year) => `${Number(year) + (month.endsWith('12') ? 1 : 0)}-01-01`), -1);
    const end = to > today() ? today() : to;
    const { rows, ctx } = await attendance(workspace, from, end < from ? from : end);
    const data = ctx.active.map(employee => {
      const own = rows.filter(row => row.employee_id === employee.id);
      const s = summarize(own);
      return { employee_id: employee.id, employee_name: employee.full_name, employee_code: employee.employee_code || null, department: employee.department || null, ...s, worked_hours: hours(s.worked_minutes), overtime_hours: hours(s.overtime_minutes) };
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
    const [resource, rowId, extra] = segments;
    const params = url.searchParams;
    try {
      if (extra !== undefined && resource !== 'payroll') { json(res, 404, { error: 'Not found' }); return true; }
      if (!resource || resource === 'overview') {
        if (req.method !== 'GET') { json(res, 405, { error: 'Method not allowed' }); return true; }
        json(res, 200, { data: await overview(workspace, params) }); return true;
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
        if (rowId) { json(res, 404, { error: 'Not found' }); return true; }
        if (req.method === 'GET') {
          const { from, to } = dateRange(params, { defaultDays: 7, maxDays: 42, today: today() });
          const { rows, ctx } = await attendance(workspace, from, to);
          json(res, 200, { from, to, employees: ctx.active, shifts: ctx.shifts, entries: ctx.roster.filter(entry => entry.work_date >= from), days: rows.map(row => ({ employee_id: row.employee_id, work_date: row.work_date, shift_id: row.shift_id, shift_name: row.shift_name, schedule_source: row.schedule_source, status: row.status })), holidays: ctx.holidays, leaves: ctx.leaves.filter(item => item.status === 'Approved') });
          return true;
        }
        if (req.method === 'PUT') {
          const body = await readBody(req);
          const entries = Array.isArray(body.entries) ? body.entries : [];
          if (!entries.length || entries.length > 500) throw new ValidationError('Send between 1 and 500 roster changes.');
          const shifts = await store.list(workspace, 'shifts');
          const cleaned = entries.map(entry => {
            const assignment = String(entry.assignment || '');
            if (!['default', 'off'].includes(assignment) && !shifts.some(shift => shift.id === assignment)) throw new ValidationError('Choose a shift, Off or Default for each day.');
            return { employee_id: id('Employee')(entry.employee_id), work_date: date('Date')(entry.work_date), assignment, note: text(300)(entry.note) || null };
          });
          await store.setRoster(workspace, cleaned, userKey(user));
          json(res, 200, { ok: true, updated: cleaned.length }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      if (resource === 'corrections') {
        if (rowId) { json(res, 404, { error: 'Not found' }); return true; }
        if (req.method === 'GET') {
          const { from, to } = dateRange(params, { defaultDays: 31, today: today() });
          const [rows, employees] = await Promise.all([store.list(workspace, 'corrections', { from, to }), store.list(workspace, 'employees')]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          json(res, 200, { data: rows.map(row => ({ ...row, employee_name: names.get(row.employee_id) || 'Removed employee', check_in_local: row.check_in ? localTime(Date.parse(row.check_in), tz) : null, check_out_local: row.check_out ? localTime(Date.parse(row.check_out), tz) : null })) });
          return true;
        }
        if (req.method === 'POST') {
          const body = await readBody(req);
          const employeeId = id('Employee')(body.employee_id);
          const workDate = date('Date')(body.work_date);
          const reason = required('Reason', 500)(body.reason);
          if (reason.length < 3) throw new ValidationError('Give a short reason for the correction.');
          const checkInTime = body.check_in ? time('Check-in')(body.check_in) : null;
          const checkOutTime = body.check_out ? time('Check-out')(body.check_out) : null;
          if (!checkInTime && !checkOutTime) throw new ValidationError('Enter a check-in or check-out time.');
          const employee = await store.get(workspace, 'employees', employeeId);
          if (!employee) { json(res, 404, { error: 'Employee not found' }); return true; }
          if (workDate > today()) throw new ValidationError('Corrections can only be made for today or earlier.');
          const checkIn = checkInTime ? localToMs(workDate, checkInTime, tz) : null;
          let checkOut = checkOutTime ? localToMs(workDate, checkOutTime, tz) : null;
          if (checkIn && checkOut && checkOut <= checkIn) checkOut += DAY; // overnight
          const created = await store.create(workspace, 'corrections', { employee_id: employeeId, work_date: workDate, check_in: checkIn ? new Date(checkIn).toISOString() : null, check_out: checkOut ? new Date(checkOut).toISOString() : null, reason, created_by_name: user.full_name || null }, userKey(user));
          json(res, 201, { data: created }); return true;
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
      // ---- overtime ----
      if (resource === 'overtime') {
        if (req.method === 'GET' && !rowId) {
          const { from, to } = dateRange(params, { defaultDays: 31, today: today() });
          const [rows, employees] = await Promise.all([store.list(workspace, 'overtime', { from, to }), store.list(workspace, 'employees')]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          json(res, 200, { data: rows.map(row => ({ ...row, employee_name: names.get(row.employee_id) || 'Removed employee' })) }); return true;
        }
        if (req.method === 'POST' && !rowId) {
          const body = await readBody(req);
          const input = clean('overtime', body);
          if (!await store.get(workspace, 'employees', input.employee_id)) { json(res, 404, { error: 'Employee not found' }); return true; }
          if (input.work_date > today()) throw new ValidationError('Overtime date cannot be in the future.');
          const created = await store.create(workspace, 'overtime', input, userKey(user));
          json(res, 201, { data: created }); return true;
        }
        if (req.method === 'PATCH' && rowId) {
          const body = await readBody(req);
          const existing = await store.get(workspace, 'overtime', rowId);
          if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
          const patch = clean('overtime', body, { partial: true });
          if (patch.status && patch.status !== existing.status) Object.assign(patch, { reviewed_by: userKey(user), reviewed_at: new Date(now()).toISOString() });
          const updated = await store.update(workspace, 'overtime', rowId, patch);
          json(res, 200, { data: updated }); return true;
        }
        if (req.method === 'DELETE' && rowId) {
          if (!await store.remove(workspace, 'overtime', rowId)) { json(res, 404, { error: 'Record not found' }); return true; }
          json(res, 200, { ok: true }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      // ---- leave quotas ----
      if (resource === 'leave-quotas') {
        if (req.method === 'GET' && !rowId) {
          const empId = params.get('employee_id');
          const year = params.get('year') ? Number(params.get('year')) : null;
          const eq = {};
          if (empId) eq.employee_id = empId;
          if (year) eq.year = year;
          const [rows, employees] = await Promise.all([store.list(workspace, 'leave_quotas', { eq }), store.list(workspace, 'employees')]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          const enriched = rows.map(row => ({ ...row, employee_name: names.get(row.employee_id) || 'Removed employee', available_days: (Number(row.quota_days) + Number(row.carried_days) - Number(row.used_days)).toFixed(1) }));
          json(res, 200, { data: enriched }); return true;
        }
        if (req.method === 'POST' && !rowId) {
          const input = clean('leave_quotas', await readBody(req));
          if (!await store.get(workspace, 'employees', input.employee_id)) { json(res, 404, { error: 'Employee not found' }); return true; }
          try { json(res, 201, { data: await store.create(workspace, 'leave_quotas', input, userKey(user)) }); } catch (error) { if (error.status === 409) throw new ValidationError('A quota for this employee, year and leave type already exists.'); throw error; }
          return true;
        }
        if (req.method === 'PATCH' && rowId) {
          const patch = clean('leave_quotas', await readBody(req), { partial: true });
          const updated = await store.update(workspace, 'leave_quotas', rowId, patch);
          if (!updated) { json(res, 404, { error: 'Record not found' }); return true; }
          json(res, 200, { data: { ...updated, available_days: (Number(updated.quota_days) + Number(updated.carried_days) - Number(updated.used_days)).toFixed(1) } }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      // ---- shift swaps ----
      if (resource === 'shift-swaps') {
        if (req.method === 'GET' && !rowId) {
          const { from, to } = dateRange(params, { defaultDays: 31, today: today() });
          const [rows, employees] = await Promise.all([store.list(workspace, 'shift_swaps', { from, to }), store.list(workspace, 'employees')]);
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          json(res, 200, { data: rows.map(row => ({ ...row, requester_name: names.get(row.requester_id) || 'Removed employee', swap_with_name: names.get(row.swap_with_id) || 'Removed employee' })) }); return true;
        }
        if (req.method === 'POST' && !rowId) {
          const input = clean('shift_swaps', await readBody(req));
          const [req1, req2] = await Promise.all([store.get(workspace, 'employees', input.requester_id), store.get(workspace, 'employees', input.swap_with_id)]);
          if (!req1) { json(res, 404, { error: 'Requester employee not found' }); return true; }
          if (!req2) { json(res, 404, { error: 'Swap-with employee not found' }); return true; }
          if (input.requester_id === input.swap_with_id) throw new ValidationError('An employee cannot swap a shift with themselves.');
          json(res, 201, { data: await store.create(workspace, 'shift_swaps', input, userKey(user)) }); return true;
        }
        if (req.method === 'PATCH' && rowId) {
          const body = await readBody(req);
          const existing = await store.get(workspace, 'shift_swaps', rowId);
          if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
          const patch = clean('shift_swaps', body, { partial: true });
          if (patch.status && patch.status !== existing.status) {
            Object.assign(patch, { reviewed_by: userKey(user), reviewed_at: new Date(now()).toISOString() });
            if (patch.status === 'approved') {
              // Apply swap to roster
              const [requesterShift, swapWithShift] = await Promise.all([
                existing.requester_shift_id ? store.get(workspace, 'shifts', existing.requester_shift_id) : Promise.resolve(null),
                existing.swap_with_shift_id ? store.get(workspace, 'shifts', existing.swap_with_shift_id) : Promise.resolve(null)
              ]);
              await store.setRoster(workspace, [
                { employee_id: existing.requester_id, work_date: existing.swap_date, assignment: existing.swap_with_shift_id || 'off', note: 'Shift swap' },
                { employee_id: existing.swap_with_id, work_date: existing.swap_date, assignment: existing.requester_shift_id || 'off', note: 'Shift swap' }
              ], userKey(user));
              void requesterShift; void swapWithShift;
            }
          }
          const updated = await store.update(workspace, 'shift_swaps', rowId, patch);
          json(res, 200, { data: updated }); return true;
        }
        json(res, 405, { error: 'Method not allowed' }); return true;
      }
      // ---- payroll ----
      if (resource === 'payroll') {
        // GET /api/hr/payroll — list periods
        if (req.method === 'GET' && !rowId && extra === undefined) {
          const rows = await store.list(workspace, 'payroll_periods');
          json(res, 200, { data: rows }); return true;
        }
        // POST /api/hr/payroll — create period
        if (req.method === 'POST' && !rowId && extra === undefined) {
          const input = clean('payroll_periods', await readBody(req));
          try { json(res, 201, { data: await store.create(workspace, 'payroll_periods', input, userKey(user)) }); } catch (error) { if (error.status === 409) throw new ValidationError('A payroll period for this month already exists.'); throw error; }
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
          const updated = await store.update(workspace, 'payroll_periods', rowId, patch);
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
          const { rows } = await attendance(workspace, from, capTo);
          const employees = await store.list(workspace, 'employees');
          const totalDays = daysBetween(from, to).length;
          const results = [];
          for (const employee of employees.filter(item => item.status === 'Active')) {
            const own = rows.filter(row => row.employee_id === employee.id);
            const s = summarize(own);
            const basicSalary = Number(employee.basic_salary) || 0;
            const dailyRate = basicSalary > 0 ? basicSalary / totalDays : 0;
            const workedDays = s.present + s.late + s.half_day * 0.5;
            const absentDays = s.absent + s.missing_punch;
            const lateDeduction = basicSalary > 0 ? Math.round((s.late_minutes / (8 * 60)) * dailyRate * 100) / 100 : 0;
            const absentDeduction = Math.round(absentDays * dailyRate * 100) / 100;
            const approvedOvertime = await store.list(workspace, 'overtime', { from, to, eq: { employee_id: employee.id, status: 'approved' } });
            const overtimeAmount = approvedOvertime.reduce((sum, row) => sum + (basicSalary / (totalDays * 8 * 60)) * row.overtime_minutes * (row.rate_multiplier || 1.5), 0);
            const grossSalary = basicSalary - absentDeduction - lateDeduction + overtimeAmount;
            const netSalary = Math.max(0, grossSalary);
            const existing = (await store.list(workspace, 'payslips', { eq: { period_id: rowId, employee_id: employee.id } }))[0];
            const slipData = {
              period_id: rowId, employee_id: employee.id, basic_salary: basicSalary, worked_days: parseFloat(workedDays.toFixed(1)), absent_days: parseFloat(absentDays.toFixed(1)),
              late_deduction: parseFloat(lateDeduction.toFixed(2)), absent_deduction: parseFloat(absentDeduction.toFixed(2)), overtime_amount: parseFloat(overtimeAmount.toFixed(2)),
              leave_encashment: 0, gross_salary: parseFloat(grossSalary.toFixed(2)), tax_deduction: 0, other_deductions: 0, net_salary: parseFloat(netSalary.toFixed(2))
            };
            if (existing) { results.push(await store.update(workspace, 'payslips', existing.id, slipData)); }
            else { results.push(await store.create(workspace, 'payslips', slipData, userKey(user))); }
          }
          json(res, 200, { ok: true, count: results.length, period_id: rowId }); return true;
        }
        // PATCH /api/hr/payroll/:periodId/slips/:slipId — edit one slip manually
        if (req.method === 'PATCH' && rowId && extra && extra !== 'compute') {
          const slipId = extra;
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
      const CRUD = { employees: 'employees', shifts: 'shifts', leaves: 'leaves', holidays: 'holidays', devices: 'devices' };
      const kind = CRUD[resource];
      if (!kind) { json(res, 404, { error: 'Not found' }); return true; }
      if (req.method === 'GET' && !rowId) {
        const range = kind === 'leaves' || kind === 'holidays' ? { from: params.get('from') || undefined, to: params.get('to') || undefined } : {};
        if ((range.from && !isDate(range.from)) || (range.to && !isDate(range.to))) throw new ValidationError('Dates must look like 2026-12-15.');
        let rows = await store.list(workspace, kind, range);
        if (kind === 'devices') rows = rows.map(deviceView);
        if (kind === 'leaves') {
          const employees = await store.list(workspace, 'employees');
          const names = new Map(employees.map(item => [item.id, item.full_name]));
          rows = rows.map(row => ({ ...row, employee_name: names.get(row.employee_id) || 'Removed employee', days: daysBetween(row.start_date, row.end_date).length }));
        }
        json(res, 200, { data: rows }); return true;
      }
      if (req.method === 'POST' && !rowId) {
        const input = clean(kind, await readBody(req));
        if (kind === 'leaves') {
          if (!await store.get(workspace, 'employees', input.employee_id)) { json(res, 404, { error: 'Employee not found' }); return true; }
          if (input.status !== 'Pending') Object.assign(input, { decided_by_name: user.full_name || null, decided_at: new Date(now()).toISOString() });
        }
        if (kind === 'employees' && input.shift_id && !await store.get(workspace, 'shifts', input.shift_id)) throw new ValidationError('Shift was not found.');
        json(res, 201, { data: await store.create(workspace, kind, input, userKey(user)) }); return true;
      }
      if (req.method === 'PATCH' && rowId) {
        const patch = clean(kind, await readBody(req), { partial: true });
        if (kind === 'leaves') {
          const existing = await store.get(workspace, 'leaves', rowId);
          if (!existing) { json(res, 404, { error: 'Record not found' }); return true; }
          const merged = { ...existing, ...patch };
          if (merged.end_date < merged.start_date) throw new ValidationError('End date cannot be before the start date.');
          if (patch.status && patch.status !== existing.status) Object.assign(patch, { decided_by_name: user.full_name || null, decided_at: new Date(now()).toISOString() });
        }
        if (kind === 'employees' && patch.shift_id && !await store.get(workspace, 'shifts', patch.shift_id)) throw new ValidationError('Shift was not found.');
        const updated = await store.update(workspace, kind, rowId, patch);
        if (!updated) { json(res, 404, { error: 'Record not found' }); return true; }
        json(res, 200, { data: kind === 'devices' ? deviceView(updated) : updated }); return true;
      }
      if (req.method === 'DELETE' && rowId && kind === 'holidays') {
        if (!await store.remove(workspace, kind, rowId)) { json(res, 404, { error: 'Record not found' }); return true; }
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
