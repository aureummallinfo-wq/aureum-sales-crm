'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { startApiServer, createFixturePassword } = require('../helpers/api-test-server');
const { createMemoryHrStore, createSqlHrStore, createHrApi, parseAttlog, parseOperlogUsers, computeAttendance, summarize, addDays, localDate } = require('../../../backend/hr-attendance');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');

function readMigration(file) { return fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''); }

async function createHrActor(api, adminCookie = null) {
  adminCookie ||= await api.login('waqas@aureum.com');
  const password = createFixturePassword();
  const email = `hr-${crypto.randomUUID()}@example.test`;
  const created = await api.request('/api/users', { method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/json' }, body: JSON.stringify({ fullName: 'Disposable HR operator', email, role: 'hr', temporaryPassword: password, status: 'active', requirePasswordChangeOnFirstLogin: false, sendAccessEmail: false }) });
  assert.equal(created.response.status, 201, created.text);
  return { id: created.body.user.id, cookie: await api.login(email, password) };
}

async function createHrCookie(api) {
  const superAdminCookie = await api.login('waqas@aureum.com');
  const { response, body } = await api.request('/api/agents', {
    method: 'POST',
    headers: { cookie: superAdminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      full_name: 'HR Portal Tester',
      email: 'hr.portal.tester@aureum.test',
      password: 'HrPortal@123',
      role: 'hr',
      status: 'active'
    })
  });
  assert.equal(response.status, 201, `HR test user create failed: ${JSON.stringify(body)}`);
  return api.login('hr.portal.tester@aureum.test', 'HrPortal@123');
}

// Lightweight direct-API harness for policy and state-machine cases where a
// browser session would hide the exact screen permission being exercised.
// Keep it local to this functional suite so the same Goal 3 contracts are
// tested against the memory store and the real HTTP coverage remains intact.
function testApi({ store = createMemoryHrStore({ seedDemo: false }), listCrmUsers = async () => [], body = {}, now = () => Date.parse('2026-12-19T10:00:00.000Z') } = {}) {
  return createHrApi({
    store,
    json(res, status, responseBody) { res.status = status; res.body = responseBody; },
    readBody: async () => body,
    sendText(res, status, responseBody) { res.status = status; res.body = responseBody; },
    listCrmUsers,
    now
  });
}

async function request(api, path, user, method = 'GET') {
  const res = {};
  const handled = await api.handle({ method }, res, new URL(`http://localhost${path}`), user, 'ws-test');
  return { handled, ...res };
}

// ------------------------------------------------------------------ memory API
test('memory store: CRUD for employees, shifts, leave and devices', async t => {
  const store = createMemoryHrStore({ seedDemo: false });
  const ws = 'ws-test';

  // create a shift
  const shift = await store.create(ws, 'shifts', { name: 'Morning', start_time: '08:00', end_time: '17:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active' });
  assert.equal(shift.name, 'Morning');

  // duplicate shift name
  await assert.rejects(() => store.create(ws, 'shifts', { name: 'Morning', start_time: '09:00', end_time: '18:00', grace_minutes: 10, break_minutes: 60, color: '#c9a227', status: 'Active' }), /already exists/i);

  // create an employee
  const emp = await store.create(ws, 'employees', { full_name: 'Ali Raza', device_pin: '5', employee_code: 'EMP-005', department: 'Sales', designation: 'Executive', shift_id: shift.id, weekly_off_days: [5, 6], status: 'Active' });
  assert.equal(emp.full_name, 'Ali Raza');
  assert.equal(emp.device_pin, '5');

  // duplicate PIN
  await assert.rejects(() => store.create(ws, 'employees', { full_name: 'Other', device_pin: '5', status: 'Active' }), /PIN|employee/i);

  // update employee
  const updated = await store.update(ws, 'employees', emp.id, { status: 'Inactive' });
  assert.equal(updated.status, 'Inactive');

  // list employees
  const empList = await store.list(ws, 'employees');
  assert.equal(empList.length, 1);
  assert.equal(empList[0].id, emp.id);

  // leave
  const leave = await store.create(ws, 'leaves', { employee_id: emp.id, leave_type: 'Casual', start_date: '2026-12-20', end_date: '2026-12-22', status: 'Pending', reason: 'Personal' });
  assert.equal(leave.status, 'Pending');
  const patch = await store.update(ws, 'leaves', leave.id, { status: 'Approved' });
  assert.equal(patch.status, 'Approved');

  // device
  const device = await store.create(ws, 'devices', { serial_number: 'SN001', name: 'Main gate', status: 'Active', timezone_offset: '+05:00' });
  assert.equal(device.serial_number, 'SN001');
  const found = await store.findDevice(ws, 'SN001');
  assert.equal(found.id, device.id);

  // insert punches
  const inserted = await store.insertPunches(ws, [{ device_id: device.id, device_pin: '5', punched_at: '2026-12-15T04:02:00.000Z', local_date: '2026-12-15', status_code: '0', verify_mode: '1' }, { device_id: device.id, device_pin: '5', punched_at: '2026-12-15T04:02:00.000Z', local_date: '2026-12-15', status_code: '0', verify_mode: '1' }]);
  assert.equal(inserted, 1); // duplicate skipped

  // roster set
  await store.setRoster(ws, [{ employee_id: emp.id, work_date: '2026-12-16', assignment: 'off', note: 'comp off' }]);
  const rosterRows = await store.list(ws, 'roster', { from: '2026-12-16', to: '2026-12-16' });
  assert.equal(rosterRows.length, 1);
  assert.equal(rosterRows[0].is_off, true);
  // reset to default
  await store.setRoster(ws, [{ employee_id: emp.id, work_date: '2026-12-16', assignment: 'default' }]);
  const rosterRows2 = await store.list(ws, 'roster', { from: '2026-12-16', to: '2026-12-16' });
  assert.equal(rosterRows2.length, 0);
});

// ------------------------------------------------------------------ attendance computation
test('computeAttendance: present, late, absent and off', () => {
  const shift = { id: 's1', name: 'Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, status: 'Active' };
  const emp = { id: 'e1', full_name: 'Tester', device_pin: '1', shift_id: 's1', weekly_off_days: [0], status: 'Active' };
  const tz = '+05:00';
  const toMs = (date, time) => Date.parse(`${date}T${time}:00Z`) - 5 * 60 * 60000;
  const now = toMs('2026-12-15', '15:00');
  // Monday 2026-12-14: on time
  const rows = computeAttendance({ employees: [emp], shifts: [shift], roster: [], leaves: [], holidays: [], corrections: [], punches: [{ employee_id: 'e1', punched_at: new Date(toMs('2026-12-14', '09:05')).toISOString() }, { employee_id: 'e1', punched_at: new Date(toMs('2026-12-14', '18:10')).toISOString() }], from: '2026-12-14', to: '2026-12-14', now, tz });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'Present');
  assert.equal(rows[0].late_minutes, 0);

  // Monday 2026-12-07: late (09:30)
  const rows2 = computeAttendance({ employees: [emp], shifts: [shift], roster: [], leaves: [], holidays: [], corrections: [], punches: [{ employee_id: 'e1', punched_at: new Date(toMs('2026-12-07', '09:30')).toISOString() }, { employee_id: 'e1', punched_at: new Date(toMs('2026-12-07', '18:05')).toISOString() }], from: '2026-12-07', to: '2026-12-07', now: toMs('2026-12-07', '20:00'), tz });
  assert.equal(rows2[0].status, 'Late');
  assert.ok(rows2[0].late_minutes > 0);

  // Sunday 2026-12-13: off day
  const rows3 = computeAttendance({ employees: [emp], shifts: [shift], roster: [], leaves: [], holidays: [], corrections: [], punches: [], from: '2026-12-13', to: '2026-12-13', now: toMs('2026-12-13', '20:00'), tz });
  assert.equal(rows3[0].status, 'Off');

  // Monday 2026-12-01: absent
  const rows4 = computeAttendance({ employees: [emp], shifts: [shift], roster: [], leaves: [], holidays: [], corrections: [], punches: [], from: '2026-12-01', to: '2026-12-01', now: toMs('2026-12-01', '20:00'), tz });
  assert.equal(rows4[0].status, 'Absent');

  // Holiday override
  const rows5 = computeAttendance({ employees: [emp], shifts: [shift], roster: [], leaves: [], holidays: [{ holiday_date: '2026-12-01', name: 'Public Holiday' }], corrections: [], punches: [], from: '2026-12-01', to: '2026-12-01', now: toMs('2026-12-01', '20:00'), tz });
  assert.equal(rows5[0].status, 'Holiday');

  // Correction overrides check-in
  const rows6 = computeAttendance({ employees: [emp], shifts: [shift], roster: [], leaves: [], holidays: [], corrections: [{ employee_id: 'e1', work_date: '2026-12-08', check_in: new Date(toMs('2026-12-08', '09:00')).toISOString(), check_out: new Date(toMs('2026-12-08', '18:00')).toISOString(), reason: 'Manual', created_at: '2026-12-08T14:00:00.000Z' }], punches: [], from: '2026-12-08', to: '2026-12-08', now: toMs('2026-12-08', '20:00'), tz });
  assert.equal(rows6[0].status, 'Present');
  assert.equal(rows6[0].corrected, true);
});

test('attendance summaries keep exclusive daily statuses separate from credited attendance', () => {
  const summary = summarize([
    { status: 'Present', late_minutes: 0, worked_minutes: 480, overtime_minutes: 0 },
    { status: 'Late', late_minutes: 20, worked_minutes: 460, overtime_minutes: 0 },
    { status: 'Half day', late_minutes: 0, worked_minutes: 240, overtime_minutes: 0 },
    { status: 'Absent', late_minutes: 0, worked_minutes: 0, overtime_minutes: 0 }
  ]);

  // The API must never treat Late and Half day both as their own status and
  // as another "Present" status. Consumers use the exclusive counts for UI
  // cards/reports and the credited value only where a policy explicitly needs
  // day-equivalent attendance.
  assert.equal(summary.status_counts.Present, 1);
  assert.equal(summary.status_counts.Late, 1);
  assert.equal(summary.status_counts['Half day'], 1);
  assert.equal(summary.status_counts.Absent, 1);
  assert.equal(Object.values(summary.status_counts).reduce((total, value) => total + value, 0), 4);
  assert.equal(summary.present, 1);
  assert.equal(summary.attended_days, 2.5);
});

test('computeAttendance merges correction revisions field-by-field and only clears an override explicitly', () => {
  const shift = { id: 's1', name: 'Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, status: 'Active' };
  const employee = { id: 'e1', full_name: 'Correction Tester', device_pin: '1', shift_id: 's1', weekly_off_days: [0], status: 'Active' };
  const tz = '+05:00';
  const toMs = (date, time) => Date.parse(`${date}T${time}:00Z`) - 5 * 60 * 60000;
  const rawPunches = [
    { employee_id: employee.id, punched_at: new Date(toMs('2026-12-08', '09:07')).toISOString() },
    { employee_id: employee.id, punched_at: new Date(toMs('2026-12-08', '18:06')).toISOString() }
  ];
  const checkInCorrection = {
    employee_id: employee.id, work_date: '2026-12-08',
    check_in_action: 'set', check_in: new Date(toMs('2026-12-08', '09:00')).toISOString(),
    check_out_action: 'unchanged', check_out: null,
    reason: 'Verified gate-entry time', created_at: '2026-12-08T14:00:00.000Z'
  };
  const checkOutCorrection = {
    employee_id: employee.id, work_date: '2026-12-08',
    check_in_action: 'unchanged', check_in: null,
    check_out_action: 'set', check_out: new Date(toMs('2026-12-08', '18:15')).toISOString(),
    reason: 'Verified exit time', created_at: '2026-12-08T14:05:00.000Z'
  };
  const common = {
    employees: [employee], shifts: [shift], roster: [], leaves: [], holidays: [], punches: rawPunches,
    from: '2026-12-08', to: '2026-12-08', now: toMs('2026-12-08', '20:00'), tz
  };

  const merged = computeAttendance({ ...common, corrections: [checkInCorrection, checkOutCorrection] })[0];
  assert.equal(merged.check_in_local, '09:00');
  assert.equal(merged.check_out_local, '18:15');
  assert.equal(merged.corrected, true);

  const clearOnly = {
    employee_id: employee.id, work_date: '2026-12-08',
    check_in_action: 'clear', check_in: null,
    check_out_action: 'unchanged', check_out: null,
    reason: 'Use the original device check-in', created_at: '2026-12-08T14:10:00.000Z'
  };
  const cleared = computeAttendance({ ...common, corrections: [checkInCorrection, checkOutCorrection, clearOnly] })[0];
  assert.equal(cleared.check_in_local, '09:07', 'an explicit clear falls back to the original punch');
  assert.equal(cleared.check_out_local, '18:15', 'an unrelated clear cannot erase the previous check-out revision');
});

// ------------------------------------------------------------------ ADMS parser
test('parseAttlog handles valid and malformed lines', () => {
  const body = ['1\t2026-12-15 08:55:00\t0\t1', '2\t2026-12-15 09:10:30\t0\t15', 'bad\t\t\t', '', '99\t2026-12-15T17:58:00\t0\t1'].join('\n');
  const records = parseAttlog(body, '+05:00');
  assert.equal(records.length, 3);
  assert.equal(records[0].device_pin, '1');
  assert.equal(records[1].device_pin, '2');
  assert.equal(records[2].device_pin, '99');
  assert.ok(records[0].punched_at.includes('T'));
});

test('parseOperlogUsers extracts user lines', () => {
  const body = 'USER PIN=5\tName=Hamza\tcard=0\nUSER PIN=6\tName=Sara\nIGNORE me';
  const users = parseOperlogUsers(body);
  assert.equal(users.length, 2);
  assert.equal(users[0].device_pin, '5');
  assert.equal(users[0].name, 'Hamza');
  assert.equal(users[1].device_pin, '6');
});

// ------------------------------------------------------------------ API access control
test('HR API: only authorised HR operators receive HR data; Super Admin governs access', async t => {
  const api = await startApiServer(t);

  // unauthenticated
  const { response: unauth } = await api.request('/api/hr/overview');
  assert.equal(unauth.status, 401);

  // sales_agent (saqib@aureum.com)
  const agentCookie = await api.login('saqib@aureum.com');
  const { response: forbidden } = await api.request('/api/hr/overview', { headers: { cookie: agentCookie } });
  assert.equal(forbidden.status, 403);

  // Super Admin must not reach the dedicated HR portal.
  const adminCookie = await api.login('waqas@aureum.com');
  for (const route of ['/api/hr/overview', '/api/hr/employees', '/api/hr/payroll', '/api/hr/devices', '/api/hr/pay%72oll']) {
    assert.equal((await api.request(route, { headers: { cookie: adminCookie } })).response.status, 403);
  }
  const hr = await createHrActor(api, adminCookie);
  const { response: ok, body } = await api.request('/api/hr/overview', { headers: { cookie: hr.cookie } });
  assert.equal(ok.status, 200);
  assert.ok(body.data, 'overview should return data');
  const update = (route, data, cookie = adminCookie) => api.request(route, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(data) });
  assert.equal((await update(`/api/users/${hr.id}/screen-access`, { screenAccess: ['dashboard', 'hr-attendance'] })).response.status, 200);
  assert.equal((await api.request('/api/hr/%61ttendance', { headers: { cookie: hr.cookie } })).response.status, 200);
  assert.equal((await api.request('/api/hr/pay%72oll', { headers: { cookie: hr.cookie } })).response.status, 403, 'same session must see grant removal');
  assert.equal((await update(`/api/users/${hr.id}`, { screen_access: ['hr-payroll'] })).response.status, 422);
  assert.equal((await update(`/api/users/${hr.id}/screen-access`, { screenAccess: ['hr-payroll'] }, hr.cookie)).response.status, 403);
  assert.equal((await update(`/api/users/${hr.id}`, { role: 'sales_agent' })).response.status, 200);
  assert.equal((await api.request('/api/hr/attendance', { headers: { cookie: hr.cookie } })).response.status, 403);
  assert.equal((await update(`/api/users/${hr.id}/screen-access`, { screenAccess: ['dashboard', 'hr-attendance'] })).response.status, 422);
  assert.equal((await update(`/api/users/${hr.id}`, { role: 'hr' })).response.status, 200);
  assert.equal((await api.request('/api/hr/attendance', { headers: { cookie: hr.cookie } })).response.status, 403, 'old HR grant cannot resurrect after role changes');
  assert.equal((await update(`/api/users/${hr.id}/screen-access`, { screenAccess: ['hr-attendance'] })).response.status, 200);
  assert.equal((await api.request('/api/hr/attendance', { headers: { cookie: hr.cookie } })).response.status, 200);
});

test('HR API: employees CRUD and 422 on duplicate PIN', async t => {
  const api = await startApiServer(t);
  const { cookie } = await createHrActor(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  // list employees (demo data seeded)
  const { response: listRes, body: listBody } = await req('/employees');
  assert.equal(listRes.status, 200);
  assert.ok(Array.isArray(listBody.data));

  // HR receives a safe CRM identity directory for employee linking, not the
  // full User Management record.
  const { response: crmDirectoryRes, body: crmDirectoryBody } = await req('/employee-directory');
  assert.equal(crmDirectoryRes.status, 200);
  assert.ok(Array.isArray(crmDirectoryBody.data));
  assert.ok(crmDirectoryBody.data.length > 0);
  assert.equal('email' in crmDirectoryBody.data[0], false);
  assert.equal('password_hash' in crmDirectoryBody.data[0], false);
  const availableCrmUser = crmDirectoryBody.data.find(user => !user.linked_employee_id);
  assert.ok(availableCrmUser, 'the CRM directory should expose an available user for linking');
  const crmUserId = availableCrmUser.id;

  // add employee
  const { response: addRes, body: addBody } = await req('/employees', 'POST', { full_name: 'Test Employee', device_pin: '99', employee_code: 'T-099', crm_user_key: crmUserId, status: 'Active' });
  assert.equal(addRes.status, 201);
  const empId = addBody.data.id;

  // duplicate pin
  const { response: dupRes } = await req('/employees', 'POST', { full_name: 'Other', device_pin: '99', status: 'Active' });
  assert.equal(dupRes.status, 409);

  // A CRM login cannot be linked to more than one workforce record.
  const { response: crmLinkDupRes } = await req('/employees', 'POST', { full_name: 'Other identity', crm_user_key: crmUserId, status: 'Active' });
  assert.equal(crmLinkDupRes.status, 422);

  // Workforce terms are dated records; direct status edits cannot rewrite
  // historical attendance or payroll.
  const { response: patchRes, body: patchBody } = await req(`/employees/${empId}`, 'PATCH', { status: 'Inactive' });
  assert.equal(patchRes.status, 422);
  assert.match(patchBody.error, /effective-dated employment action/i);

  const endDate = addDays(addBody.data.joined_on, 1);
  const { response: separationRes, body: separationBody } = await req(`/employees/${empId}/employment`, 'POST', {
    action: 'separate', effective_on: endDate, separation_reason: 'Documented end of employment.'
  });
  assert.equal(separationRes.status, 200);
  assert.equal(separationBody.data.status, 'Separated');
});

test('HR API: Employee 360 returns the employee record and its permitted open-work signals', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { response: employeeResponse, body: employeeBody } = await req('/employees', 'POST', { full_name: 'Employee 360 Tester', employee_code: 'P-360', status: 'Active' });
  assert.equal(employeeResponse.status, 201);
  const employeeId = employeeBody.data.id;
  // The profile reads leave from the current Pakistan calendar year and
  // overtime from the most recent 90 days. Keep both fixtures in those windows.
  const fixtureDate = localDate(Date.now());
  const { response: leaveResponse } = await req('/leaves', 'POST', { employee_id: employeeId, leave_type: 'Casual', start_date: fixtureDate, end_date: addDays(fixtureDate, 1), reason: '360 profile leave' });
  assert.equal(leaveResponse.status, 201);
  const { response: overtimeResponse } = await req('/overtime', 'POST', { employee_id: employeeId, work_date: fixtureDate, overtime_minutes: 60, rate_multiplier: 1.5, note: '360 profile overtime' });
  assert.equal(overtimeResponse.status, 201);

  const { response: profileResponse, body: profileBody } = await req(`/employees/${employeeId}/profile`);
  assert.equal(profileResponse.status, 200);
  assert.equal(profileBody.data.employee.full_name, 'Employee 360 Tester');
  assert.equal(profileBody.data.open_requests.leaves.length, 1);
  assert.equal(profileBody.data.open_requests.overtime.length, 1);
  assert.ok(profileBody.data.permissions.attendance);
});

test('HR API: Onboarding Readiness finds the active employee setup gaps from source records', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { response: employeeResponse, body: employeeBody } = await req('/employees', 'POST', { full_name: 'Onboarding Gap Tester', employee_code: 'OB-101', status: 'Active' });
  assert.equal(employeeResponse.status, 201);
  const { response: onboardingResponse, body: onboardingBody } = await req('/onboarding');
  assert.equal(onboardingResponse.status, 200);
  const row = onboardingBody.data.rows.find(item => item.id === employeeBody.data.id);
  assert.ok(row);
  assert.equal(row.ready, false);
  assert.deepEqual(row.missing, ['crm', 'pin', 'shift', 'payroll', 'annual_quota']);
  assert.ok(onboardingBody.data.summary.needs_setup >= 1);
});

test('HR API: Audit Trail records accountable HR events without copying private request details', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { response: employeeResponse, body: employeeBody } = await req('/employees', 'POST', { full_name: 'Audit Trail Tester', employee_code: 'AT-101', status: 'Active' });
  assert.equal(employeeResponse.status, 201);
  const { response: leaveResponse, body: leaveBody } = await req('/leaves', 'POST', { employee_id: employeeBody.data.id, leave_type: 'Casual', start_date: '2026-12-20', end_date: '2026-12-20', reason: 'Private medical detail must stay on the source leave record' });
  assert.equal(leaveResponse.status, 201);

  const { response: auditResponse, body: auditBody } = await req('/audit');
  assert.equal(auditResponse.status, 200);
  const employeeEvent = auditBody.data.find(item => item.action === 'employee.created' && item.employee_id === employeeBody.data.id);
  const leaveEvent = auditBody.data.find(item => item.action === 'leave.submitted' && item.resource_id === leaveBody.data.id);
  assert.ok(employeeEvent);
  assert.ok(leaveEvent);
  assert.equal(leaveEvent.employee_name, 'Audit Trail Tester');
  assert.equal(JSON.stringify(leaveEvent).includes('Private medical detail'), false);
});

test('HR API: overtime follows a pending-to-approved review workflow', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { body: employeeBody } = await req('/employees', 'POST', { full_name: 'Overtime Tester', employee_code: 'OT-101', status: 'Active' });
  const employeeId = employeeBody.data.id;
  const { response: createResponse, body: createBody } = await req('/overtime', 'POST', { employee_id: employeeId, work_date: '2026-12-18', overtime_minutes: 120, rate_multiplier: 1.5, note: 'Client handover support' });
  assert.equal(createResponse.status, 201);
  assert.equal(createBody.data.status, 'pending');

  const { response: approveResponse, body: approvedBody } = await req(`/overtime/${createBody.data.id}`, 'PATCH', { status: 'approved' });
  assert.equal(approveResponse.status, 200);
  assert.equal(approvedBody.data.status, 'approved');
  assert.ok(approvedBody.data.reviewed_at);

  const { response: listResponse, body: listBody } = await req('/overtime?from=2026-12-18&to=2026-12-18');
  assert.equal(listResponse.status, 200);
  assert.equal(listBody.data[0].employee_name, 'Overtime Tester');
});

test('HR API: Approval Inbox aggregates only pending leave, overtime and terminal decisions', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { body: employeeBody } = await req('/employees', 'POST', { full_name: 'Approval Inbox Tester', employee_code: 'AI-101', status: 'Active' });
  const employeeId = employeeBody.data.id;
  const { response: leaveResponse, body: leaveBody } = await req('/leaves', 'POST', { employee_id: employeeId, leave_type: 'Casual', start_date: '2026-12-20', end_date: '2026-12-21', reason: 'Approval Inbox leave' });
  assert.equal(leaveResponse.status, 201);
  const { response: overtimeResponse, body: overtimeBody } = await req('/overtime', 'POST', { employee_id: employeeId, work_date: '2026-12-18', overtime_minutes: 90, rate_multiplier: 1.5, note: 'Approval Inbox overtime' });
  assert.equal(overtimeResponse.status, 201);
  const { response: deviceResponse, body: deviceBody } = await req('/devices', 'POST', { serial_number: 'APPROVALINBOX01', name: 'Approval Inbox terminal', location: 'HR test floor', status: 'Pending', timezone_offset: '+05:00' });
  assert.equal(deviceResponse.status, 201);

  const { response: inboxResponse, body: inboxBody } = await req('/approvals');
  assert.equal(inboxResponse.status, 200);
  assert.ok(inboxBody.data.summary.total >= 3);
  const inboxLeave = inboxBody.data.leaves.find(item => item.id === leaveBody.data.id);
  const inboxOvertime = inboxBody.data.overtime.find(item => item.id === overtimeBody.data.id);
  const inboxDevice = inboxBody.data.devices.find(item => item.id === deviceBody.data.id);
  assert.equal(inboxLeave.employee_name, 'Approval Inbox Tester');
  assert.equal(inboxLeave.days, 2);
  assert.equal(inboxOvertime.employee_name, 'Approval Inbox Tester');
  assert.equal(inboxDevice.serial_number, 'APPROVALINBOX01');

  const { response: approveResponse } = await req(`/overtime/${overtimeBody.data.id}`, 'PATCH', { status: 'approved' });
  assert.equal(approveResponse.status, 200);
  const { body: refreshedInbox } = await req('/approvals');
  assert.equal(refreshedInbox.data.overtime.some(item => item.id === overtimeBody.data.id), false);
});

test('HR API: leave review and company holidays stay separate and date-filtered', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { body: employeeBody } = await req('/employees', 'POST', { full_name: 'Leave Tester', employee_code: 'LV-101', status: 'Active' });
  const employeeId = employeeBody.data.id;
  const { response: quotaResponse } = await req('/leave-quotas', 'POST', { employee_id: employeeId, year: 2026, leave_type: 'Annual', quota_days: 10, carried_days: 0 });
  assert.equal(quotaResponse.status, 201);
  const { response: leaveCreate, body: leaveBody } = await req('/leaves', 'POST', { employee_id: employeeId, leave_type: 'Annual', start_date: '2026-12-20', end_date: '2026-12-22', reason: 'Family commitment' });
  assert.equal(leaveCreate.status, 201);
  assert.equal(leaveBody.data.status, 'Pending');

  const { response: approvalResponse, body: approvalBody } = await req(`/leaves/${leaveBody.data.id}`, 'PATCH', { status: 'Approved' });
  assert.equal(approvalResponse.status, 200);
  assert.equal(approvalBody.data.status, 'Approved');
  assert.ok(approvalBody.data.decided_at);

  const { response: holidayCreate, body: holidayBody } = await req('/holidays', 'POST', { holiday_date: '2026-12-25', name: 'Company Holiday' });
  assert.equal(holidayCreate.status, 201);

  const { response: leaveListResponse, body: leaveList } = await req('/leaves?from=2026-12-21&to=2026-12-21');
  assert.equal(leaveListResponse.status, 200);
  assert.equal(leaveList.data.length, 1);
  assert.equal(leaveList.data[0].days, 3);
  assert.equal(leaveList.data[0].employee_name, 'Leave Tester');

  const { response: holidayListResponse, body: holidayList } = await req('/holidays?from=2026-12-25&to=2026-12-25');
  assert.equal(holidayListResponse.status, 200);
  assert.equal(holidayList.data[0].id, holidayBody.data.id);
});

test('HR API: leave quota balances use approved leave and clip leave across entitlement years', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { body: employeeBody } = await req('/employees', 'POST', { full_name: 'Quota Balance Tester', employee_code: 'QT-101', status: 'Active' });
  const employeeId = employeeBody.data.id;
  const { response: quota2026Response, body: quota2026Body } = await req('/leave-quotas', 'POST', { employee_id: employeeId, year: 2026, leave_type: 'Annual', quota_days: 10, carried_days: 2 });
  const { response: quota2027Response } = await req('/leave-quotas', 'POST', { employee_id: employeeId, year: 2027, leave_type: 'Annual', quota_days: 15, carried_days: 0 });
  assert.equal(quota2026Response.status, 201);
  assert.equal(quota2027Response.status, 201);

  const { body: leaveBody } = await req('/leaves', 'POST', { employee_id: employeeId, leave_type: 'Annual', start_date: '2026-12-30', end_date: '2027-01-02', reason: 'Year-end leave' });
  await req(`/leaves/${leaveBody.data.id}`, 'PATCH', { status: 'Approved' });
  await req('/leaves', 'POST', { employee_id: employeeId, leave_type: 'Annual', start_date: '2026-12-28', end_date: '2026-12-29', reason: 'Still pending' });

  const { body: balance2026 } = await req('/leave-quotas?year=2026');
  const { body: balance2027 } = await req('/leave-quotas?year=2027');
  assert.equal(balance2026.data[0].used_days, '2.0');
  assert.equal(balance2026.data[0].available_days, '10.0');
  assert.equal(balance2027.data[0].used_days, '2.0');
  assert.equal(balance2027.data[0].available_days, '13.0');

  const { response: patchResponse, body: patchedQuota } = await req(`/leave-quotas/${quota2026Body.data.id}`, 'PATCH', { quota_days: 11, carried_days: 3 });
  assert.equal(patchResponse.status, 200);
  assert.equal(patchedQuota.data.used_days, '2.0');
  assert.equal(patchedQuota.data.available_days, '12.0');
});

test('HR API: quota-managed leave needs entitlement and cannot overdraw or be re-decided', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { body: employeeBody } = await req('/employees', 'POST', { full_name: 'Quota Guard Tester', employee_code: 'QG-101', status: 'Active' });
  const employeeId = employeeBody.data.id;
  const { body: annualLeave } = await req('/leaves', 'POST', { employee_id: employeeId, leave_type: 'Annual', start_date: '2026-12-10', end_date: '2026-12-12', reason: 'Three day annual leave' });

  const { response: missingQuotaResponse, body: missingQuotaBody } = await req(`/leaves/${annualLeave.data.id}`, 'PATCH', { status: 'Approved' });
  assert.equal(missingQuotaResponse.status, 422);
  assert.match(missingQuotaBody.error, /Allocate an Annual leave quota/i);

  await req('/leave-quotas', 'POST', { employee_id: employeeId, year: 2026, leave_type: 'Annual', quota_days: 2, carried_days: 0 });
  const { response: overdrawResponse, body: overdrawBody } = await req(`/leaves/${annualLeave.data.id}`, 'PATCH', { status: 'Approved' });
  assert.equal(overdrawResponse.status, 422);
  assert.match(overdrawBody.error, /2\.0 days available, 3\.0 requested/i);
  const { response: directApprovalResponse } = await req('/leaves', 'POST', { employee_id: employeeId, leave_type: 'Annual', start_date: '2026-12-15', end_date: '2026-12-17', status: 'Approved', reason: 'Direct approval cannot bypass quota' });
  assert.equal(directApprovalResponse.status, 422);

  const { body: unpaidLeave } = await req('/leaves', 'POST', { employee_id: employeeId, leave_type: 'Unpaid', start_date: '2026-12-20', end_date: '2026-12-22', reason: 'Unpaid leave remains flexible' });
  const { response: unpaidApprovalResponse } = await req(`/leaves/${unpaidLeave.data.id}`, 'PATCH', { status: 'Approved' });
  assert.equal(unpaidApprovalResponse.status, 200);
  const { response: redecisionResponse, body: redecisionBody } = await req(`/leaves/${unpaidLeave.data.id}`, 'PATCH', { status: 'Rejected' });
  assert.equal(redecisionResponse.status, 422);
  assert.match(redecisionBody.error, /decided leave record cannot be changed/i);
});

test('HR API: payroll recompute preserves documented draft adjustments and finalization locks payslips', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { body: employeeBody } = await req('/employees', 'POST', { full_name: 'Payroll Tester', employee_code: 'PY-101', basic_salary: 31000, joined_on: '2026-12-01', status: 'Active' });
  assert.ok(employeeBody.data.id);
  const { response: periodCreate, body: periodBody } = await req('/payroll', 'POST', { period_year: 2026, period_month: 12 });
  assert.equal(periodCreate.status, 201);
  const periodId = periodBody.data.id;

  const { response: computeResponse, body: computeBody } = await req(`/payroll/${periodId}/compute`, 'POST');
  assert.equal(computeResponse.status, 200);
  assert.ok(computeBody.count >= 1);
  const { body: detailBody } = await req(`/payroll/${periodId}`);
  const slip = detailBody.data.slips.find(item => item.employee_name === 'Payroll Tester');
  assert.ok(slip);
  assert.equal(slip.employee_name, 'Payroll Tester');

  const { response: adjustmentResponse, body: adjustmentBody } = await req(`/payroll/${periodId}/${slip.id}`, 'PATCH', { tax_deduction: 1000, other_deductions: 250, leave_encashment: 500, note: 'Approved leave encashment' });
  assert.equal(adjustmentResponse.status, 200);
  assert.equal(adjustmentBody.data.tax_deduction, 1000);
  assert.equal(adjustmentBody.data.net_salary, adjustmentBody.data.gross_salary - 1250);

  const { response: recomputeResponse } = await req(`/payroll/${periodId}/compute`, 'POST');
  assert.equal(recomputeResponse.status, 200);
  const { body: recomputedDetail } = await req(`/payroll/${periodId}`);
  const recomputedSlip = recomputedDetail.data.slips.find(item => item.id === slip.id);
  assert.ok(recomputedSlip);
  assert.equal(recomputedSlip.tax_deduction, 1000);
  assert.equal(recomputedSlip.other_deductions, 250);
  assert.equal(recomputedSlip.leave_encashment, 500);
  assert.equal(recomputedSlip.note, 'Approved leave encashment');

  const { response: finalizeResponse } = await req(`/payroll/${periodId}`, 'PATCH', { status: 'finalized' });
  assert.equal(finalizeResponse.status, 200);
  const { response: lockedSlipResponse } = await req(`/payroll/${periodId}/${slip.id}`, 'PATCH', { tax_deduction: 0 });
  assert.equal(lockedSlipResponse.status, 422);

  const closedMonthRequests = [
    ['/corrections', 'POST', { employee_id: employeeBody.data.id, work_date: '2026-12-18', check_in: '09:00', check_out: '18:00', reason: 'Post-close correction' }],
    ['/overtime', 'POST', { employee_id: employeeBody.data.id, work_date: '2026-12-18', overtime_minutes: 60, note: 'Post-close overtime' }],
    ['/leaves', 'POST', { employee_id: employeeBody.data.id, leave_type: 'Casual', start_date: '2026-12-18', end_date: '2026-12-18', reason: 'Post-close leave' }],
    ['/holidays', 'POST', { holiday_date: '2026-12-25', name: 'Post-close holiday' }],
    ['/roster', 'PUT', { entries: [{ employee_id: employeeBody.data.id, work_date: '2026-12-18', assignment: 'off' }] }]
  ];
  for (const [path, method, body] of closedMonthRequests) {
    const { response, body: responseBody } = await req(path, method, body);
    assert.equal(response.status, 422, `${method} ${path} must be rejected after payroll close`);
    assert.match(responseBody.error, /finalized/i);
  }
});

test('HR API: a shift swap captures roster assignments, applies once, and cannot be re-decided', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const swapDate = '2026-12-22';

  const { body: employeeBody } = await req('/employees');
  const requester = employeeBody.data.find(item => item.full_name === 'Mian Waqas Ashraf');
  const swapWith = employeeBody.data.find(item => item.full_name === 'Saqib Ali Rao');
  assert.ok(requester && swapWith);

  const { response: createResponse, body: createBody } = await req('/shift-swaps', 'POST', { requester_id: requester.id, swap_with_id: swapWith.id, swap_date: swapDate, note: 'Coverage exchange' });
  assert.equal(createResponse.status, 201);
  assert.ok(createBody.data.requester_shift_id);
  assert.ok(createBody.data.swap_with_shift_id);
  assert.notEqual(createBody.data.requester_shift_id, createBody.data.swap_with_shift_id);

  const { body: listBody } = await req(`/shift-swaps?from=${swapDate}&to=${swapDate}`);
  assert.equal(listBody.data[0].requester_shift_name, 'Day shift');
  assert.equal(listBody.data[0].swap_with_shift_name, 'Evening shift');

  const { response: approvalResponse } = await req(`/shift-swaps/${createBody.data.id}`, 'PATCH', { status: 'approved' });
  assert.equal(approvalResponse.status, 200);
  const { body: rosterBody } = await req(`/roster?from=${swapDate}&to=${swapDate}`);
  const requesterEntry = rosterBody.entries.find(item => item.employee_id === requester.id && item.work_date === swapDate);
  const swapWithEntry = rosterBody.entries.find(item => item.employee_id === swapWith.id && item.work_date === swapDate);
  assert.equal(requesterEntry.shift_id, createBody.data.swap_with_shift_id);
  assert.equal(swapWithEntry.shift_id, createBody.data.requester_shift_id);

  const { response: secondDecisionResponse } = await req(`/shift-swaps/${createBody.data.id}`, 'PATCH', { status: 'rejected' });
  assert.equal(secondDecisionResponse.status, 422);
  const { response: duplicateResponse } = await req('/shift-swaps', 'POST', { requester_id: swapWith.id, swap_with_id: requester.id, swap_date: swapDate });
  assert.equal(duplicateResponse.status, 409);
});

test('HR API: a swap decision is atomic, idempotent, and rejects a stale captured plan', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const day = await store.create('ws-test', 'shifts', {
    name: 'Swap Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active'
  });
  const evening = await store.create('ws-test', 'shifts', {
    name: 'Swap Evening', start_time: '14:00', end_time: '23:00', grace_minutes: 10, break_minutes: 45, color: '#5668d9', status: 'Active'
  });
  const late = await store.create('ws-test', 'shifts', {
    name: 'Swap Late', start_time: '16:00', end_time: '01:00', grace_minutes: 10, break_minutes: 45, color: '#4e5cbd', status: 'Active'
  });
  const requester = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Atomic Swap Requester', employee_code: 'AS-101', shift_id: day.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  const partner = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Atomic Swap Partner', employee_code: 'AS-102', shift_id: evening.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  const user = { id: 'usr_swap_decider', role: 'hr', screen_access: ['hr-shift-swaps'] };

  await store.setRoster('ws-test', [
    { employee_id: requester.id, work_date: '2026-12-22', assignment: day.id },
    { employee_id: partner.id, work_date: '2026-12-22', assignment: evening.id }
  ]);
  const accepted = await store.create('ws-test', 'shift_swaps', {
    requester_id: requester.id, swap_with_id: partner.id, swap_date: '2026-12-22', requester_shift_id: day.id, swap_with_shift_id: evening.id, status: 'pending'
  });

  const approved = await request(testApi({ store, body: { status: 'approved' } }), `/api/hr/shift-swaps/${accepted.id}`, user, 'PATCH');
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.status, 'approved');
  const afterFirstDecision = await store.list('ws-test', 'roster', { from: '2026-12-22', to: '2026-12-22' });
  assert.equal(afterFirstDecision.find(row => row.employee_id === requester.id).shift_id, evening.id);
  assert.equal(afterFirstDecision.find(row => row.employee_id === partner.id).shift_id, day.id);
  assert.equal((await store.list('ws-test', 'audit_events')).filter(item => item.action === 'shift_swap.approved').length, 1);

  const repeated = await request(testApi({ store, body: { status: 'approved' } }), `/api/hr/shift-swaps/${accepted.id}`, user, 'PATCH');
  assert.equal(repeated.status, 200, 'repeating the same decision is safe and does not apply the roster a second time');
  assert.equal(repeated.body.data.status, 'approved');
  assert.deepEqual(await store.list('ws-test', 'roster', { from: '2026-12-22', to: '2026-12-22' }), afterFirstDecision);
  assert.equal((await store.list('ws-test', 'audit_events')).filter(item => item.action === 'shift_swap.approved').length, 1);

  await store.setRoster('ws-test', [
    { employee_id: requester.id, work_date: '2026-12-23', assignment: day.id },
    { employee_id: partner.id, work_date: '2026-12-23', assignment: evening.id }
  ]);
  const stale = await store.create('ws-test', 'shift_swaps', {
    requester_id: requester.id, swap_with_id: partner.id, swap_date: '2026-12-23', requester_shift_id: day.id, swap_with_shift_id: evening.id, status: 'pending'
  });
  await store.setRoster('ws-test', [{ employee_id: requester.id, work_date: '2026-12-23', assignment: late.id }]);

  const staleDecision = await request(testApi({ store, body: { status: 'approved' } }), `/api/hr/shift-swaps/${stale.id}`, user, 'PATCH');
  assert.equal(staleDecision.status, 422);
  assert.match(staleDecision.body.error, /stale|captured|changed/i);
  assert.equal((await store.get('ws-test', 'shift_swaps', stale.id)).status, 'pending');
  const afterStaleDecision = await store.list('ws-test', 'roster', { from: '2026-12-23', to: '2026-12-23' });
  assert.equal(afterStaleDecision.find(row => row.employee_id === requester.id).shift_id, late.id);
  assert.equal(afterStaleDecision.find(row => row.employee_id === partner.id).shift_id, evening.id);
  assert.equal((await store.list('ws-test', 'audit_events')).filter(item => item.action === 'shift_swap.approved').length, 1);
});

test('HR API: ADMS iclock handshake and punch push', async t => {
  const api = await startApiServer(t);
  const { cookie: hrCookie } = await createHrActor(api);

  // Register a device via HR API first (approve it)
  const { response: devRes, body: devBody } = await api.request('/api/hr/devices', { method: 'POST', headers: { cookie: hrCookie, 'content-type': 'application/json' }, body: JSON.stringify({ serial_number: 'TEST001', name: 'Gate 1', status: 'Active', timezone_offset: '+05:00' }) });
  assert.equal(devRes.status, 201, `device create failed: ${JSON.stringify(devBody)}`);

  // Handshake
  const { response: handshake, text: handshakeText } = await api.request('/iclock/cdata?SN=TEST001');
  assert.equal(handshake.status, 200);
  assert.ok(handshakeText.includes('ATTLOGStamp'));

  // Push attendance log
  const punchBody = `1\t2026-12-14 09:02:00\t0\t1\n2\t2026-12-14 09:30:00\t0\t1\n`;
  const { response: pushRes, text: pushText } = await api.request('/iclock/cdata?SN=TEST001&table=ATTLOG&Stamp=100', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: punchBody });
  assert.equal(pushRes.status, 200);
  assert.match(pushText, /^OK: \d+/);

  // Punches should appear in the attendance API
  const { response: attRes, body: attBody } = await api.request('/api/hr/punches?from=2026-12-14&to=2026-12-14', { headers: { cookie: hrCookie } });
  assert.equal(attRes.status, 200);
  assert.ok(attBody.data.length >= 2);
});

test('HR API: recent unmatched biometric PINs are available for HR resolution', async t => {
  const api = await startApiServer(t);
  const hrCookie = await createHrCookie(api);

  const { response: deviceCreate } = await api.request('/api/hr/devices', { method: 'POST', headers: { cookie: hrCookie, 'content-type': 'application/json' }, body: JSON.stringify({ serial_number: 'PINQUEUE01', name: 'HR test terminal', status: 'Active', timezone_offset: '+05:00' }) });
  assert.equal(deviceCreate.status, 201);

  const { response: punchPush, text: pushText } = await api.request('/iclock/cdata?SN=PINQUEUE01&table=ATTLOG&Stamp=1', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '77\t2026-12-20 09:05:00\t0\t1\n' });
  assert.equal(punchPush.status, 200);
  assert.match(pushText, /^OK: 1/);

  const { response: unmatchedResponse, body: unmatchedBody } = await api.request('/api/hr/unmatched-pins', { headers: { cookie: hrCookie } });
  assert.equal(unmatchedResponse.status, 200);
  const unresolved = unmatchedBody.data.find(item => item.device_pin === '77');
  assert.ok(unresolved, 'recent terminal PIN should be available to HR');
  assert.equal(unresolved.punches_30d, 1);
});

test('HR API: unknown device is auto-created as Pending and push is rejected until approved', async t => {
  const api = await startApiServer(t);
  const { cookie: hrCookie } = await createHrActor(api);

  // Push from unknown serial
  const { response: handshake } = await api.request('/iclock/cdata?SN=UNKNOWNSN99');
  assert.equal(handshake.status, 200); // handshake always succeeds

  const { response: push, text: pushText } = await api.request('/iclock/cdata?SN=UNKNOWNSN99&table=ATTLOG&Stamp=1', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '5\t2026-12-14 09:00:00\t0\t1\n' });
  assert.equal(push.status, 200);
  assert.ok(!pushText.startsWith('OK:'), 'Pending device should not get OK');

  // Device should appear in devices list as Pending
  const { body: devList } = await api.request('/api/hr/devices', { headers: { cookie: hrCookie } });
  const pending = devList.data.find(d => d.serial_number === 'UNKNOWNSN99');
  assert.ok(pending, 'device should be auto-created');
  assert.equal(pending.status, 'Pending');

  // Approve device
  const { response: approveRes } = await api.request(`/api/hr/devices/${pending.id}`, { method: 'PATCH', headers: { cookie: hrCookie, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'Active' }) });
  assert.equal(approveRes.status, 200);

  // Now push should succeed
  const { text: pushText2 } = await api.request('/iclock/cdata?SN=UNKNOWNSN99&table=ATTLOG&Stamp=2', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '5\t2026-12-14 09:00:00\t0\t1\n' });
  assert.match(pushText2, /^OK: 1/);
});

test('HR API: active leave intervals cannot overlap and an approved open-period leave can be cancelled safely', async t => {
  const api = await startApiServer(t);
  const cookie = await createHrCookie(api);
  const req = (path, method = 'GET', body) => api.request(`/api/hr${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const { response: employeeResponse, body: employeeBody } = await req('/employees', 'POST', {
    full_name: 'Leave Interval Tester', employee_code: 'LI-101', status: 'Active'
  });
  assert.equal(employeeResponse.status, 201);
  const employeeId = employeeBody.data.id;
  const { response: firstResponse, body: firstBody } = await req('/leaves', 'POST', {
    employee_id: employeeId, leave_type: 'Unpaid', start_date: '2026-12-20', end_date: '2026-12-22', reason: 'Planned unpaid leave'
  });
  assert.equal(firstResponse.status, 201);

  const { response: overlapResponse, body: overlapBody } = await req('/leaves', 'POST', {
    employee_id: employeeId, leave_type: 'Unpaid', start_date: '2026-12-21', end_date: '2026-12-23', reason: 'This must not overlap an active request'
  });
  assert.ok([409, 422].includes(overlapResponse.status));
  assert.match(overlapBody.error, /overlap|conflict/i);

  const { response: approveResponse } = await req(`/leaves/${firstBody.data.id}`, 'PATCH', { status: 'Approved' });
  assert.equal(approveResponse.status, 200);
  const { response: cancelResponse, body: cancelBody } = await req(`/leaves/${firstBody.data.id}`, 'PATCH', {
    status: 'Cancelled', cancellation_reason: 'Employee cancelled before the affected work dates.', reason: 'Employee cancelled before the affected work dates.'
  });
  assert.equal(cancelResponse.status, 200);
  assert.equal(cancelBody.data.status, 'Cancelled');

  const { response: replacementResponse, body: replacementBody } = await req('/leaves', 'POST', {
    employee_id: employeeId, leave_type: 'Unpaid', start_date: '2026-12-21', end_date: '2026-12-23', reason: 'Replacement request after cancellation'
  });
  assert.equal(replacementResponse.status, 201);
  assert.equal(replacementBody.data.status, 'Pending');
});

test('HR API: a PATCH leave override records the authenticated actor and server timestamp', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.create('ws-test', 'employees', {
    full_name: 'Leave Override Tester', employee_code: 'LO-101', status: 'Active'
  });
  const actor = { id: 'usr_leave_override', role: 'hr', screen_access: ['hr-leave'] };
  const overrideAt = '2026-12-19T12:34:56.000Z';
  const fixedNow = () => Date.parse(overrideAt);
  const first = await request(testApi({ store, body: {
    employee_id: employee.id, leave_type: 'Unpaid', start_date: '2026-12-20', end_date: '2026-12-22', reason: 'Existing active leave interval'
  }, now: fixedNow }), '/api/hr/leaves', actor, 'POST');
  assert.equal(first.status, 201);
  const later = await request(testApi({ store, body: {
    employee_id: employee.id, leave_type: 'Unpaid', start_date: '2026-12-24', end_date: '2026-12-24', reason: 'Leave that needs a documented interval override'
  }, now: fixedNow }), '/api/hr/leaves', actor, 'POST');
  assert.equal(later.status, 201);

  const override = await request(testApi({ store, body: {
    start_date: '2026-12-21', end_date: '2026-12-23',
    override_reason: 'Operations approved the exception after reviewing both requests.',
    // These must be ignored: the server, not the client, identifies the actor
    // and timestamps the policy bypass.
    override_by: 'usr_spoofed', override_at: '1999-01-01T00:00:00.000Z'
  }, now: fixedNow }), `/api/hr/leaves/${later.body.data.id}`, actor, 'PATCH');
  assert.equal(override.status, 200);
  assert.equal(override.body.data.override_reason, 'Operations approved the exception after reviewing both requests.');
  assert.equal(override.body.data.override_by, actor.id);
  assert.equal(override.body.data.override_at, overrideAt);

  const persisted = await store.get('ws-test', 'leaves', later.body.data.id);
  assert.equal(persisted.override_by, actor.id);
  assert.equal(persisted.override_at, overrideAt);
  assert.equal(persisted.start_date, '2026-12-21');
  assert.equal(persisted.end_date, '2026-12-23');
});

test('HR API: observed overtime candidates are non-payable until independently approved and finalized once', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const shift = await store.create('ws-test', 'shifts', {
    name: 'Candidate day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active'
  });
  const employee = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Overtime Allocation Tester', employee_code: 'OA-101', device_pin: 'OA101', shift_id: shift.id,
    joined_on: '2026-12-01', basic_salary: 90000, status: 'Active'
  }, 'usr_seed', '2026-12-01');
  await store.insertPunches('ws-test', [
    { device_pin: 'OA101', punched_at: '2026-12-18T04:00:00.000Z', local_date: '2026-12-18' },
    { device_pin: 'OA101', punched_at: '2026-12-18T16:00:00.000Z', local_date: '2026-12-18' }
  ]);
  const payrollAndOvertime = { id: 'usr_ot_prepare', role: 'hr', screen_access: ['hr-overtime', 'hr-payroll'] };
  const reviewer = { id: 'usr_ot_reviewer', role: 'hr', screen_access: ['hr-overtime', 'hr-payroll'] };

  const candidates = await request(testApi({ store }), '/api/hr/overtime/candidates?from=2026-12-18&to=2026-12-18', payrollAndOvertime);
  assert.equal(candidates.status, 200);
  const candidateRows = Array.isArray(candidates.body.data) ? candidates.body.data : candidates.body.data.items;
  const candidate = candidateRows.find(item => item.employee_id === employee.id && item.work_date === '2026-12-18');
  assert.ok(candidate);
  assert.ok(Number(candidate.candidate_minutes) > 0);
  assert.equal(candidate.payable, false, 'observed extra work cannot become payable by itself');

  const submitted = await request(testApi({ store, body: {
    employee_id: employee.id, work_date: '2026-12-18', overtime_minutes: 120, note: 'Customer handover after scheduled shift'
  } }), '/api/hr/overtime', payrollAndOvertime, 'POST');
  assert.equal(submitted.status, 201);
  assert.equal(submitted.body.data.status, 'pending');

  const approved = await request(testApi({ store, body: { status: 'approved', review_note: 'Evidence reviewed by a second HR user.' } }), `/api/hr/overtime/${submitted.body.data.id}`, reviewer, 'PATCH');
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.status, 'approved');

  const period = await request(testApi({ store, body: { period_year: 2026, period_month: 12 } }), '/api/hr/payroll', payrollAndOvertime, 'POST');
  assert.equal(period.status, 201);
  const computed = await request(testApi({ store }), `/api/hr/payroll/${period.body.data.id}/compute`, payrollAndOvertime, 'POST');
  assert.equal(computed.status, 200);
  const finalized = await request(testApi({ store, body: { status: 'finalized' } }), `/api/hr/payroll/${period.body.data.id}`, payrollAndOvertime, 'PATCH');
  assert.equal(finalized.status, 200);

  const overtimeList = await request(testApi({ store }), '/api/hr/overtime?from=2026-12-18&to=2026-12-18', payrollAndOvertime);
  assert.equal(overtimeList.status, 200);
  const paid = overtimeList.body.data.find(item => item.id === submitted.body.data.id);
  assert.equal(paid.payment_status, 'paid');
  assert.equal(paid.paid_period_id, period.body.data.id);
  assert.ok(paid.paid_at);

  const recompute = await request(testApi({ store }), `/api/hr/payroll/${period.body.data.id}/compute`, payrollAndOvertime, 'POST');
  assert.equal(recompute.status, 422);
  const afterRetry = await request(testApi({ store }), '/api/hr/overtime?from=2026-12-18&to=2026-12-18', payrollAndOvertime);
  const retryRow = afterRetry.body.data.find(item => item.id === submitted.body.data.id);
  assert.equal(retryRow.paid_period_id, period.body.data.id, 'a finalized overtime item keeps one payment allocation');
});

test('HR API: payroll finalization atomically allocates approved overtime and reconciles every payslip cent', async () => {
  // The test hook fails exactly once on the second allocation write. It models
  // a persistence failure after an earlier allocation would otherwise exist.
  const store = createMemoryHrStore({
    seedDemo: false,
    testHooks: { failOnOvertimeAllocation: 2 }
  });
  const firstEmployee = await store.create('ws-test', 'employees', {
    full_name: 'Allocation Rounding One', employee_code: 'AR-101', status: 'Active'
  });
  const secondEmployee = await store.create('ws-test', 'employees', {
    full_name: 'Allocation Rounding Two', employee_code: 'AR-102', status: 'Active'
  });
  const period = await store.create('ws-test', 'payroll_periods', {
    period_year: 2026, period_month: 12, status: 'draft'
  });
  // Three equal weighted items deliberately require a one-cent residual
  // assignment: independent rounding would produce 33.33 x 3 = 99.99.
  await store.create('ws-test', 'payslips', { period_id: period.id, employee_id: firstEmployee.id, overtime_amount: 100 });
  await store.create('ws-test', 'payslips', { period_id: period.id, employee_id: secondEmployee.id, overtime_amount: 55.55 });
  const overtimeRows = [];
  for (const workDate of ['2026-12-18', '2026-12-19', '2026-12-20']) {
    overtimeRows.push(await store.create('ws-test', 'overtime', {
      employee_id: firstEmployee.id, work_date: workDate, overtime_minutes: 60, rate_multiplier: 1.5, status: 'approved'
    }));
  }
  overtimeRows.push(await store.create('ws-test', 'overtime', {
    employee_id: secondEmployee.id, work_date: '2026-12-18', overtime_minutes: 30, rate_multiplier: 1.5, status: 'approved'
  }));
  overtimeRows.push(await store.create('ws-test', 'overtime', {
    employee_id: secondEmployee.id, work_date: '2026-12-19', overtime_minutes: 60, rate_multiplier: 1.5, status: 'approved'
  }));

  const payrollUser = { id: 'usr_atomic_payroll', role: 'hr', screen_access: ['hr-payroll'] };
  const fixedNow = () => Date.parse('2026-12-19T14:00:00.000Z');
  const failed = await request(testApi({ store, body: { status: 'finalized' }, now: fixedNow }), `/api/hr/payroll/${period.id}`, payrollUser, 'PATCH');
  assert.equal(failed.status, 422, 'an allocation write failure must reject the entire payroll close');

  const afterFailurePeriod = await store.get('ws-test', 'payroll_periods', period.id);
  assert.equal(afterFailurePeriod.status, 'draft', 'failed allocation cannot leave a payroll period finalized');
  assert.equal(afterFailurePeriod.finalized_by || null, null, 'failed allocation cannot retain a finalization actor');
  assert.equal(afterFailurePeriod.finalized_at || null, null, 'failed allocation cannot retain a finalization timestamp');
  const afterFailureAllocations = await store.list('ws-test', 'overtime_payroll_allocations');
  assert.equal(afterFailureAllocations.length, 0, 'failed allocation cannot leave partial payment evidence');
  const afterFailureOvertime = await store.list('ws-test', 'overtime');
  assert.ok(afterFailureOvertime.every(item => item.status === 'approved'), 'failed allocation cannot mark any overtime item paid');
  const afterFailureAudit = await store.list('ws-test', 'audit_events');
  assert.equal(afterFailureAudit.filter(item => item.action === 'payroll_period.finalized').length, 0, 'failed finalization cannot write a finalized audit event');

  const finalized = await request(testApi({ store, body: { status: 'finalized' }, now: fixedNow }), `/api/hr/payroll/${period.id}`, payrollUser, 'PATCH');
  assert.equal(finalized.status, 200, 'the same draft period can be safely retried after rollback');
  const allocations = await store.list('ws-test', 'overtime_payroll_allocations');
  assert.equal(allocations.length, overtimeRows.length);
  const cents = value => Math.round(Number(value || 0) * 100);
  for (const [employeeId, expectedAmount] of [[firstEmployee.id, 100], [secondEmployee.id, 55.55]]) {
    const employeeAllocations = allocations.filter(item => item.employee_id === employeeId);
    assert.ok(employeeAllocations.length > 0);
    assert.equal(
      employeeAllocations.reduce((sum, item) => sum + cents(item.allocated_amount), 0),
      cents(expectedAmount),
      `allocated overtime must reconcile exactly to ${employeeId}'s payslip overtime amount`
    );
  }
  const paid = await store.list('ws-test', 'overtime');
  assert.ok(paid.every(item => item.status === 'paid'));
  const finalizedAudit = await store.list('ws-test', 'audit_events');
  assert.equal(finalizedAudit.filter(item => item.action === 'payroll_period.finalized').length, 1);
});

test('HR API: payroll finalization rejects approved overtime when its employee has no payslip', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.create('ws-test', 'employees', {
    full_name: 'Missing Overtime Payslip', employee_code: 'MP-101', status: 'Active'
  });
  const period = await store.create('ws-test', 'payroll_periods', {
    period_year: 2026, period_month: 12, status: 'draft'
  });
  const overtime = await store.create('ws-test', 'overtime', {
    employee_id: employee.id, work_date: '2026-12-18', overtime_minutes: 60, rate_multiplier: 1.5, status: 'approved'
  });
  const payrollUser = { id: 'usr_missing_payslip', role: 'hr', screen_access: ['hr-payroll'] };
  const response = await request(testApi({ store, body: { status: 'finalized' } }), `/api/hr/payroll/${period.id}`, payrollUser, 'PATCH');
  assert.equal(response.status, 422);
  assert.match(response.body.error, /payslip/i);

  const protectedPeriod = await store.get('ws-test', 'payroll_periods', period.id);
  assert.equal(protectedPeriod.status, 'draft');
  assert.equal(protectedPeriod.finalized_by || null, null);
  assert.equal(protectedPeriod.finalized_at || null, null);
  assert.equal((await store.list('ws-test', 'overtime_payroll_allocations')).length, 0);
  assert.equal((await store.get('ws-test', 'overtime', overtime.id)).status, 'approved');
  assert.equal((await store.list('ws-test', 'audit_events')).filter(item => item.action === 'payroll_period.finalized').length, 0);
});

test('HR API: closed-period attendance corrections enter a Payroll adjustment queue without mutating attendance', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Closed Correction Tester', employee_code: 'CA-101', joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  await store.create('ws-test', 'payroll_periods', { period_month: 12, period_year: 2026, status: 'finalized' });
  const correctionUser = { id: 'usr_correction', role: 'hr', screen_access: ['hr-corrections'] };
  const payrollUser = { id: 'usr_payroll', role: 'hr', screen_access: ['hr-payroll'] };
  const requested = {
    employee_id: employee.id, work_date: '2026-12-18', check_in: '09:00', check_out: '18:00',
    reason: 'Terminal interruption evidence received after monthly close.', evidence_reference: 'HR-ADJ-2026-12-18'
  };

  const directSourceEdit = await request(testApi({ store, body: requested }), '/api/hr/corrections', correctionUser, 'POST');
  assert.equal(directSourceEdit.status, 422);
  assert.match(directSourceEdit.body.error, /finalized/i);

  const intake = await request(testApi({ store, body: requested }), '/api/hr/attendance-adjustments', correctionUser, 'POST');
  assert.equal(intake.status, 202);
  assert.equal(intake.body.data.status, 'pending');
  assert.equal(intake.body.data.source_type, 'attendance_correction');
  assert.equal(intake.body.data.employee_id, employee.id);

  const correctionLedger = await request(testApi({ store }), '/api/hr/corrections?from=2026-12-18&to=2026-12-18', correctionUser);
  assert.equal(correctionLedger.status, 200);
  assert.equal(correctionLedger.body.data.length, 0, 'an adjustment request cannot rewrite the protected attendance source');

  const queue = await request(testApi({ store }), '/api/hr/payroll-adjustments', payrollUser);
  assert.equal(queue.status, 200);
  const queued = queue.body.data.find(item => item.id === intake.body.data.id);
  assert.ok(queued);
  assert.equal(queued.status, 'pending');

  const rejected = await request(testApi({ store, body: { status: 'rejected', review_note: 'Insufficient supporting evidence for a financial adjustment.' } }), `/api/hr/payroll-adjustments/${queued.id}`, payrollUser, 'PATCH');
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.data.status, 'rejected');
});

test('HR API: roster planning exposes a filtered schedule projection without calculated attendance status', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const dayShift = await store.create('ws-test', 'shifts', {
    name: 'Roster Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active'
  });
  const salesEmployee = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Roster Sales Planner', employee_code: 'RP-101', department: 'Sales', designation: 'Advisor', shift_id: dayShift.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  await store.createLifecycleEmployee('ws-test', {
    full_name: 'Roster Operations Planner', employee_code: 'RP-102', department: 'Operations', designation: 'Coordinator', shift_id: dayShift.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  await store.create('ws-test', 'leaves', {
    employee_id: salesEmployee.id, leave_type: 'Casual', start_date: '2026-12-22', end_date: '2026-12-22', status: 'Approved', reason: 'Approved leave signal'
  });
  await store.create('ws-test', 'holidays', { holiday_date: '2026-12-23', name: 'Roster planning holiday' });
  const user = { id: 'usr_roster_view', role: 'hr', screen_access: ['hr-roster'] };

  const response = await request(testApi({ store }), '/api/hr/roster?from=2026-12-22&to=2026-12-23&department=Sales', user);
  assert.equal(response.status, 200);
  const roster = response.body.data || response.body;
  assert.equal(roster.employees.length, 1);
  assert.equal(roster.employees[0].id, salesEmployee.id);
  assert.ok(roster.days.length > 0);
  assert.ok(roster.days.every(row => !Object.hasOwn(row, 'status')), 'the planning projection must not leak calculated attendance as a roster value');
  assert.ok(Array.isArray(roster.conflicts));
  assert.ok(roster.conflicts.some(item => /leave/i.test(item.type || '') && item.employee_id === salesEmployee.id));
  assert.ok(roster.conflicts.some(item => item.type === 'holiday' && item.work_date === '2026-12-23'));
});

test('HR API: roster preview validates a governed bulk plan and apply is atomic', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const shift = await store.create('ws-test', 'shifts', {
    name: 'Roster Apply Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active'
  });
  const archivedShift = await store.create('ws-test', 'shifts', {
    name: 'Roster Archived', start_time: '12:00', end_time: '21:00', grace_minutes: 10, break_minutes: 45, color: '#777777', status: 'Archived'
  });
  const activeOne = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Bulk Planner One', employee_code: 'BP-101', department: 'Sales', shift_id: shift.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  const activeTwo = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Bulk Planner Two', employee_code: 'BP-102', department: 'Sales', shift_id: shift.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  const inactive = await store.create('ws-test', 'employees', {
    full_name: 'Inactive Planner', employee_code: 'BP-103', department: 'Sales', status: 'Inactive'
  });
  const user = { id: 'usr_roster_apply', role: 'hr', screen_access: ['hr-roster'] };
  const baseEntries = [
    { employee_id: activeOne.id, work_date: '2026-12-22', assignment: shift.id },
    { employee_id: activeTwo.id, work_date: '2026-12-22', assignment: 'off' }
  ];

  const missingNote = await request(testApi({ store, body: { entries: baseEntries } }), '/api/hr/roster/preview', user, 'POST');
  assert.equal(missingNote.status, 422);
  assert.match(missingNote.body.error, /note|reason/i);

  const invalidLastEntry = await request(testApi({ store, body: {
    entries: [...baseEntries, { employee_id: activeOne.id, work_date: '2026-12-23', assignment: 'missing-shift' }],
    note: 'Rebalance the Sales coverage plan.'
  } }), '/api/hr/roster', user, 'PUT');
  assert.equal(invalidLastEntry.status, 422);
  assert.equal((await store.list('ws-test', 'roster')).length, 0, 'a validation failure must not partially save an earlier roster entry');
  assert.equal((await store.list('ws-test', 'audit_events')).filter(item => item.action === 'roster.updated').length, 0, 'a failed atomic plan must not emit a roster audit event');

  const duplicate = await request(testApi({ store, body: {
    entries: [baseEntries[0], { ...baseEntries[0], assignment: 'off' }], note: 'This duplicate roster entry must be rejected.'
  } }), '/api/hr/roster/preview', user, 'POST');
  assert.equal(duplicate.status, 422);
  assert.match(duplicate.body.error, /duplicate|one assignment/i);

  const preview = await request(testApi({ store, body: { entries: baseEntries, note: 'Rebalance the Sales coverage plan.' } }), '/api/hr/roster/preview', user, 'POST');
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.summary.total, 2);
  assert.equal((await store.list('ws-test', 'roster')).length, 0, 'preview must not mutate the roster');

  const applied = await request(testApi({ store, body: { entries: baseEntries, note: 'Rebalance the Sales coverage plan.' } }), '/api/hr/roster', user, 'PUT');
  assert.equal(applied.status, 200);
  assert.equal(applied.body.data.updated, 2);
  assert.equal((await store.list('ws-test', 'roster')).length, 2);
  assert.equal((await store.list('ws-test', 'audit_events')).filter(item => item.action === 'roster.updated').length, 1);

  const inactiveRejected = await request(testApi({ store, body: {
    entries: [{ employee_id: inactive.id, work_date: '2026-12-24', assignment: shift.id }], note: 'Inactive employee must not be planned.'
  } }), '/api/hr/roster/preview', user, 'POST');
  assert.equal(inactiveRejected.status, 422);
  assert.match(inactiveRejected.body.error, /active|employee/i);

  const archivedRejected = await request(testApi({ store, body: {
    entries: [{ employee_id: activeOne.id, work_date: '2026-12-24', assignment: archivedShift.id }], note: 'Archived shift must not be planned.'
  } }), '/api/hr/roster/preview', user, 'POST');
  assert.equal(archivedRejected.status, 422);
  assert.match(archivedRejected.body.error, /archiv|shift/i);

  await store.create('ws-test', 'payroll_periods', { period_month: 12, period_year: 2026, status: 'finalized' });
  const finalizedRejected = await request(testApi({ store, body: {
    entries: [{ employee_id: activeOne.id, work_date: '2026-12-24', assignment: shift.id }], note: 'A finalized payroll period cannot be replanned.'
  } }), '/api/hr/roster/preview', user, 'POST');
  assert.equal(finalizedRejected.status, 422);
  assert.match(finalizedRejected.body.error, /finalized/i);
});

test('HR API: roster preview surfaces leave and holiday impacts before an acknowledged plan is applied', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const shift = await store.create('ws-test', 'shifts', {
    name: 'Conflict Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active'
  });
  const employee = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Conflict Planner', employee_code: 'CP-101', shift_id: shift.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  await store.create('ws-test', 'leaves', {
    employee_id: employee.id, leave_type: 'Casual', start_date: '2026-12-22', end_date: '2026-12-22', status: 'Approved', reason: 'Approved leave conflict'
  });
  await store.create('ws-test', 'holidays', { holiday_date: '2026-12-23', name: 'Company planning holiday' });
  const user = { id: 'usr_roster_conflict', role: 'hr', screen_access: ['hr-roster'] };
  const entries = [
    { employee_id: employee.id, work_date: '2026-12-22', assignment: shift.id },
    { employee_id: employee.id, work_date: '2026-12-23', assignment: shift.id }
  ];
  const body = { entries, note: 'Documented coverage exception for the planning window.' };

  const preview = await request(testApi({ store, body }), '/api/hr/roster/preview', user, 'POST');
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.requires_acknowledgement, true);
  assert.ok(preview.body.data.conflicts.some(item => /leave/i.test(item.type || '')));
  assert.ok(preview.body.data.conflicts.some(item => item.type === 'holiday'));
  assert.equal((await store.list('ws-test', 'roster')).length, 0);

  const unacknowledged = await request(testApi({ store, body }), '/api/hr/roster', user, 'PUT');
  assert.equal(unacknowledged.status, 422);
  assert.match(unacknowledged.body.error, /acknowledge|leave|holiday/i);
  assert.equal((await store.list('ws-test', 'roster')).length, 0);

  const acknowledged = await request(testApi({ store, body: { ...body, acknowledge_conflicts: true } }), '/api/hr/roster', user, 'PUT');
  assert.equal(acknowledged.status, 200);
  assert.equal((await store.list('ws-test', 'roster')).length, 2);
});

test('HR API: copy-week previews Default, Off and named shifts before it applies them', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const dayShift = await store.create('ws-test', 'shifts', {
    name: 'Copy Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active'
  });
  const eveningShift = await store.create('ws-test', 'shifts', {
    name: 'Copy Evening', start_time: '14:00', end_time: '23:00', grace_minutes: 10, break_minutes: 45, color: '#5668d9', status: 'Active'
  });
  const employee = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Copy Planner', employee_code: 'CW-101', shift_id: dayShift.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  await store.setRoster('ws-test', [
    { employee_id: employee.id, work_date: '2026-12-07', assignment: 'off', note: 'Source day off' },
    { employee_id: employee.id, work_date: '2026-12-08', assignment: eveningShift.id, note: 'Source evening coverage' }
  ]);
  const user = { id: 'usr_roster_copy', role: 'hr', screen_access: ['hr-roster'] };
  const body = {
    source_from: '2026-12-07', target_from: '2026-12-14', mode: 'preview', employee_ids: [employee.id],
    note: 'Copy the previous weekly coverage plan.'
  };

  const preview = await request(testApi({ store, body }), '/api/hr/roster/copy-week', user, 'POST');
  assert.equal(preview.status, 200);
  assert.equal(preview.body.data.applied, false);
  assert.match(preview.body.data.copy_plan_token, /^rcp1\./, 'a preview must mint a reviewed-plan token for the later apply');
  assert.ok(preview.body.data.entries.some(item => item.work_date === '2026-12-14' && item.assignment === 'off'));
  assert.ok(preview.body.data.entries.some(item => item.work_date === '2026-12-15' && item.assignment === eveningShift.id));
  assert.ok(preview.body.data.entries.some(item => item.assignment === 'default'), 'copy preview must preserve ordinary default-schedule days');
  assert.equal((await store.list('ws-test', 'roster', { from: '2026-12-14', to: '2026-12-20' })).length, 0, 'copy preview must not mutate the target week');

  // The source week may change after review. Applying the token must use the
  // reviewed snapshot rather than silently copying a newly changed source day.
  await store.setRoster('ws-test', [{ employee_id: employee.id, work_date: '2026-12-07', assignment: dayShift.id, note: 'Changed after preview' }]);
  const applied = await request(testApi({ store, body: { ...body, mode: 'apply', copy_plan_token: preview.body.data.copy_plan_token } }), '/api/hr/roster/copy-week', user, 'POST');
  assert.equal(applied.status, 200);
  assert.equal(applied.body.data.applied, true);
  const targetEntries = await store.list('ws-test', 'roster', { from: '2026-12-14', to: '2026-12-20' });
  assert.ok(targetEntries.some(item => item.work_date === '2026-12-14' && item.is_off));
  assert.ok(targetEntries.some(item => item.work_date === '2026-12-15' && item.shift_id === eveningShift.id));
  assert.ok(!targetEntries.some(item => item.work_date === '2026-12-16'), 'a copied Default assignment remains a default rather than an unnecessary explicit row');
});

test('HR API: copy-week apply accepts only the exact actor-bound reviewed plan token', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const dayShift = await store.create('ws-test', 'shifts', {
    name: 'Token Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active'
  });
  const eveningShift = await store.create('ws-test', 'shifts', {
    name: 'Token Evening', start_time: '14:00', end_time: '23:00', grace_minutes: 10, break_minutes: 45, color: '#5668d9', status: 'Active'
  });
  const employee = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Copy Token Planner', employee_code: 'CT-101', shift_id: dayShift.id, joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  await store.setRoster('ws-test', [{ employee_id: employee.id, work_date: '2026-12-07', assignment: eveningShift.id }]);
  const reviewer = { id: 'usr_copy_reviewer', role: 'hr', screen_access: ['hr-roster'] };
  const anotherReviewer = { id: 'usr_copy_other_reviewer', role: 'hr', screen_access: ['hr-roster'] };
  const previewBody = {
    source_from: '2026-12-07', target_from: '2026-12-14', mode: 'preview', employee_ids: [employee.id],
    note: 'Copy the reviewed coverage plan.'
  };

  const preview = await request(testApi({ store, body: previewBody }), '/api/hr/roster/copy-week', reviewer, 'POST');
  assert.equal(preview.status, 200);
  const token = preview.body.data.copy_plan_token;
  assert.match(token, /^rcp1\./);

  const auditCount = async () => (await store.list('ws-test', 'audit_events')).filter(item => item.action === 'roster.week_copied').length;
  const targetRows = async () => store.list('ws-test', 'roster', { from: '2026-12-14', to: '2026-12-20' });
  const attempt = async (body, actor = reviewer) => request(testApi({ store, body }), '/api/hr/roster/copy-week', actor, 'POST');

  const missing = await attempt({ ...previewBody, mode: 'apply' });
  assert.equal(missing.status, 422);
  assert.match(missing.body.error, /token|preview/i);
  assert.equal((await targetRows()).length, 0);
  assert.equal(await auditCount(), 0);

  const tamperedToken = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`;
  const tampered = await attempt({ ...previewBody, mode: 'apply', copy_plan_token: tamperedToken });
  assert.equal(tampered.status, 422);
  assert.match(tampered.body.error, /token|preview/i);
  assert.equal((await targetRows()).length, 0);
  assert.equal(await auditCount(), 0);

  const crossActor = await attempt({ ...previewBody, mode: 'apply', copy_plan_token: token }, anotherReviewer);
  assert.equal(crossActor.status, 422);
  assert.match(crossActor.body.error, /token|reviewer|preview/i);
  assert.equal((await targetRows()).length, 0);
  assert.equal(await auditCount(), 0);
});

// ------------------------------------------------------------------ SQL store (PGlite)
test('SQL store: shifts, employees and punches round-trip via PGlite', async t => {
  const db = new PGlite(); t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '017_staff_positions.sql', '049_hr_attendance.sql', '050_hr_payroll.sql', '051_hr_screen_access_control.sql', '052_hr_employee_crm_user_link.sql', '053_hr_audit_events.sql', '056_hr_effective_employee_lifecycle.sql']) {
    await db.exec(readMigration(file));
  }
  const sql = { query: async (q, params) => (await db.query(q, params)).rows };
  const store = createSqlHrStore(sql);
  const [ws] = await sql.query("INSERT INTO crm.workspaces (name, legacy_id) VALUES ('HR Test', 'hr-test') RETURNING id");
  const wsId = ws.id;

  // shift
  const shift = await store.create(wsId, 'shifts', { name: 'SQL Day', start_time: '09:00', end_time: '18:00', grace_minutes: 15, break_minutes: 60, color: '#c9a227', status: 'Active' });
  assert.equal(shift.name, 'SQL Day');
  assert.ok(typeof shift.start_time === 'string');

  // employee
  const emp = await store.create(wsId, 'employees', { full_name: 'SQL Tester', device_pin: '7', employee_code: 'SQL-007', crm_user_key: 'usr_sql_tester', shift_id: shift.id, weekly_off_days: [0], status: 'Active' });
  assert.equal(emp.full_name, 'SQL Tester');
  await assert.rejects(() => store.create(wsId, 'employees', { full_name: 'Duplicate CRM account', crm_user_key: 'usr_sql_tester', status: 'Active' }), /CRM account/i);

  // device
  const device = await store.create(wsId, 'devices', { serial_number: 'SQLSN01', name: 'Test gate', status: 'Active', timezone_offset: '+05:00' });
  assert.equal(device.status, 'Active');

  // punches
  const inserted = await store.insertPunches(wsId, [{ device_id: device.id, device_pin: '7', punched_at: '2026-12-15T04:02:00.000Z', local_date: '2026-12-15', status_code: '0', verify_mode: '1' }]);
  assert.equal(inserted, 1);
  const inserted2 = await store.insertPunches(wsId, [{ device_id: device.id, device_pin: '7', punched_at: '2026-12-15T04:02:00.000Z', local_date: '2026-12-15', status_code: '0', verify_mode: '1' }]);
  assert.equal(inserted2, 0, 'duplicate punch must be skipped');

  // roster
  await store.setRoster(wsId, [{ employee_id: emp.id, work_date: '2026-12-16', assignment: 'off' }], null);
  const roster = await store.list(wsId, 'roster', { from: '2026-12-16', to: '2026-12-16' });
  assert.equal(roster.length, 1);
  assert.equal(roster[0].is_off, true);

  // device users upsert
  await store.upsertDeviceUsers(wsId, device.id, [{ device_pin: '8', name: 'Unknown person' }]);
  await store.upsertDeviceUsers(wsId, device.id, [{ device_pin: '8', name: 'Still unknown' }]);
  const du = await store.list(wsId, 'device_users');
  assert.ok(du.some(row => row.device_pin === '8'));

  // Exercise the SQL-backed role/session/access-control flow with the same
  // HR handler used by the real relational API dispatch.
  const repo = createNeonRepository(sql);
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id, legacy_id, name) VALUES($1,'team','QA team') RETURNING id", [wsId]);
  for (const [id, role, access] of [['admin', 'super_admin', ['hr-employees']], ['operator', 'hr', ['hr-employees']], ['manager', 'sales_manager', null], ['agent', 'sales_agent', null]]) {
    await sql.query("INSERT INTO crm.users(workspace_id, legacy_id, email, full_name, role_key, team_id, status, password_hash, screen_access) VALUES($1,$2,$3,$2,$4,$5,'active','fixture',$6::jsonb)", [wsId, id, `${id}@example.test`, role, team.id, access ? JSON.stringify(access) : null]);
  }
  const admin = await repo.findUser(wsId, 'admin');
  const operator = await repo.findUser(wsId, 'operator');
  const manager = await repo.findUser(wsId, 'manager');
  await repo.createSession({ userId: operator.db_id, token: 'disposable-hr-session', expiresAt: new Date(Date.now() + 3600000).toISOString() });
  const session = () => repo.findSession('disposable-hr-session', wsId);
  const json = (res, status, body) => { Object.assign(res, { status, body }); return true; };
  const hrApi = createHrApi({ store, json, readBody: async req => req.body, sendText: json });
  const relationalApi = createRelationalApi({ repository: repo, workspaceId: wsId, json, readBody: async req => req.body, userManagementView: (_, row) => ({ id: row.id }), publicUser: row => ({ id: row.id }) });
  async function hrRequest(route, user) { const res = {}; await hrApi.handle({ method: 'GET' }, res, new URL(route, 'http://local.test'), user, wsId); return res; }
  async function edit(route, actor, body) { const res = {}; await relationalApi.handle({ method: 'PATCH', body }, res, new URL(route, 'http://local.test'), actor); return res; }
  assert.equal((await hrRequest('/api/hr/employees', admin)).status, 403);
  assert.equal((await hrRequest('/api/hr/%65mployees', await session())).status, 200);
  assert.equal((await hrRequest('/api/hr/pay%72oll', await session())).status, 403);
  assert.equal((await edit('/api/users/agent', manager, { screen_access: ['hr-payroll'] })).status, 422);
  assert.equal((await edit('/api/users/agent/screen-access', admin, { screenAccess: ['hr-payroll'] })).status, 422);
  assert.equal((await edit('/api/users/operator', admin, { role: 'sales_agent' })).status, 200);
  assert.equal((await hrRequest('/api/hr/employees', await session())).status, 403);
  assert.deepEqual((await session()).screen_access, []);
  assert.equal((await edit('/api/users/operator', admin, { role: 'hr' })).status, 200);
  assert.equal((await hrRequest('/api/hr/employees', await session())).status, 403);
  assert.equal((await edit('/api/users/operator/screen-access', admin, { screenAccess: ['hr-employees'] })).status, 200);
  assert.equal((await hrRequest('/api/hr/employees', await session())).status, 200);

  const auditEvent = await store.create(wsId, 'audit_events', { action: 'employee.created', resource: 'employee', resource_id: emp.id, employee_id: emp.id, summary: 'Created employee record.', metadata: '{}' });
  const auditRows = await store.list(wsId, 'audit_events');
  assert.ok(auditRows.some(row => row.id === auditEvent.id && row.action === 'employee.created'));
});
