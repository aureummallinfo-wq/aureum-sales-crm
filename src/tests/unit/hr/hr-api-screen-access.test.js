'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHrStore, createHrApi } = require('../../../../backend/hr-attendance');

function testApi({ store = createMemoryHrStore({ seedDemo: false }), listCrmUsers = async () => [], body = {}, now = () => Date.parse('2026-12-19T10:00:00.000Z') } = {}) {
  return createHrApi({
    store,
    json(res, status, body) { res.status = status; res.body = body; },
    readBody: async () => body,
    sendText(res, status, body) { res.status = status; res.body = body; },
    listCrmUsers,
    now
  });
}

async function request(api, path, user, method = 'GET') {
  const res = {};
  const handled = await api.handle({ method }, res, new URL(`http://localhost${path}`), user, 'ws-test');
  return { handled, ...res };
}

test('HR API denies a known resource when its screen permission is absent', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-attendance'] };

  const overview = await request(api, '/api/hr/overview', user);
  const payroll = await request(api, '/api/hr/payroll', user);

  assert.equal(overview.handled, true);
  assert.equal(overview.status, 403);
  assert.equal(payroll.status, 403);
});

test('HR API allows the resource selected in screen access', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-attendance'] };
  const attendance = await request(api, '/api/hr/attendance?from=2026-12-19&to=2026-12-19', user);

  assert.equal(attendance.handled, true);
  assert.equal(attendance.status, 200);
  assert.ok(Array.isArray(attendance.body.data));
});

test('HR API exposes the approval queue only to an HR user with its screen permission', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-approvals'] };
  const approvals = await request(api, '/api/hr/approvals', user);

  assert.equal(approvals.handled, true);
  assert.equal(approvals.status, 200);
  assert.deepEqual(approvals.body.data.summary, { leaves: 0, overtime: 0, devices: 0, total: 0 });
});

test('HR API exposes onboarding readiness only to an HR user with its screen permission', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-onboarding'] };
  const onboarding = await request(api, '/api/hr/onboarding', user);

  assert.equal(onboarding.handled, true);
  assert.equal(onboarding.status, 200);
  assert.deepEqual(onboarding.body.data.summary, { active_employees: 0, ready: 0, needs_setup: 0, missing_crm: 0, missing_pin: 0, missing_shift: 0, missing_payroll: 0, missing_annual_quota: 0 });
});

test('HR Offboarding Control is available only with its own screen permission and remains read-only', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-offboarding'] };
  const offboarding = await request(api, '/api/hr/offboarding', user);
  const mutation = await request(api, '/api/hr/offboarding', user, 'POST');

  assert.equal(offboarding.handled, true);
  assert.equal(offboarding.status, 200);
  assert.deepEqual(offboarding.body.data.summary, { inactive_employees: 0, ready_to_close: 0, needs_review: 0, crm_access: 0, biometric_pins: 0, future_roster: 0, open_requests: 0, draft_payroll: 0, assets: 0 });
  assert.equal(mutation.status, 405);
});

test('HR Audit Trail is available only with its own screen permission and is read-only', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-audit'] };
  const audit = await request(api, '/api/hr/audit', user);
  const mutation = await request(api, '/api/hr/audit', user, 'POST');

  assert.equal(audit.handled, true);
  assert.equal(audit.status, 200);
  assert.deepEqual(audit.body.data, []);
  assert.equal(mutation.status, 405);
});

test('HR Compliance Register is HR-only, tracks expiry, and keeps DMS references out of the audit trail', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.create('ws-test', 'employees', { full_name: 'Compliance Tester', employee_code: 'CO-101', status: 'Active' });
  const complianceUser = { id: 'usr_compliance', full_name: 'Compliance HR', role: 'hr', screen_access: ['hr-compliance', 'hr-audit'] };
  const denied = await request(testApi({ store }), '/api/hr/compliance', { id: 'usr_hr', role: 'hr', screen_access: ['hr-overview'] });
  assert.equal(denied.status, 403);

  const created = await request(testApi({ store, body: {
    employee_id: employee.id, document_type: 'Employment contract', title: 'Signed employment contract',
    issued_date: '2026-01-01', expiry_date: '2026-12-18', status: 'Verified', storage_reference: 'HR-DMS-CONTRACT-101'
  } }), '/api/hr/compliance', complianceUser, 'POST');
  assert.equal(created.status, 201);
  assert.equal(created.body.data.effective_status, 'Expired');
  assert.ok(created.body.data.verified_at);

  const register = await request(testApi({ store }), '/api/hr/compliance', complianceUser);
  assert.equal(register.status, 200);
  assert.deepEqual(register.body.data.summary, { total: 1, verified: 0, expiring_soon: 0, expired: 1, action_needed: 1 });
  assert.equal(register.body.data.employees[0].full_name, 'Compliance Tester');
  assert.equal('basic_salary' in register.body.data.employees[0], false);

  const unsafe = await request(testApi({ store, body: {
    employee_id: employee.id, document_type: 'Identity record', title: 'Identity verification', storage_reference: 'https://unsafe.example/document'
  } }), '/api/hr/compliance', complianceUser, 'POST');
  assert.equal(unsafe.status, 422);
  assert.match(unsafe.body.error, /private DMS reference/i);

  const audit = await request(testApi({ store }), '/api/hr/audit', complianceUser);
  assert.equal(audit.status, 200);
  const event = audit.body.data.find(item => item.action === 'compliance.recorded');
  assert.ok(event);
  assert.equal(JSON.stringify(event.metadata).includes('HR-DMS-CONTRACT-101'), false);
});

test('Approval Inbox access never grants a decision on a source screen', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-approvals'] };
  const sourceMutation = await request(api, '/api/hr/overtime/ot_123', user, 'PATCH');

  assert.equal(sourceMutation.status, 403);
});

test('Super Admin cannot bypass the dedicated HR role or direct HR API policy', async () => {
  const api = testApi();
  const user = { id: 'usr_admin', role: 'super_admin', screen_access: ['dashboard', 'hr-payroll'] };
  assert.equal((await request(api, '/api/hr/payroll', user)).status, 403);
  assert.equal((await request(api, '/api/hr/payroll', { role: 'super_admin' })).status, 403);
  assert.equal((await request(api, '/api/hr/payroll', { role: 'sales_agent', screen_access: ['hr-payroll'] })).status, 403);
});

test('encoded HR resources enforce the same screen permission and malformed paths fail closed', async () => {
  const api = testApi();
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-attendance'] };
  assert.equal((await request(api, '/api/hr/pay%72oll', user)).status, 403);
  assert.equal((await request(api, '/api/hr/%61ttendance', user)).status, 200);
  assert.equal((await request(api, '/api/hr/%zz', { role: 'hr' })).status, 403);
  assert.equal((await request(api, '/api/hr/constructor', { role: 'hr' })).status, 403);
  assert.equal((await request(api, '/api/hr/attendance', { ...user, status: 'inactive' })).status, 403);
});

test('HR gets a safe CRM employee-linking directory and cannot double-link a CRM user', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const crmUsers = [
    { id: 'usr_sales_1', full_name: 'Ayesha Sales', role: 'sales_agent', team_name: 'Sales Team A', status: 'active', email: 'hidden@example.test', password_hash: 'never-expose' },
    { id: 'usr_hr_1', full_name: 'Farah HR', role: 'hr', team_name: null, status: 'active' }
  ];
  const firstEmployee = await store.create('ws-test', 'employees', { full_name: 'Ayesha Employee', crm_user_key: 'usr_sales_1', status: 'Active' });
  const api = testApi({ store, listCrmUsers: async () => crmUsers, body: { full_name: 'Duplicate identity', crm_user_key: 'usr_sales_1', status: 'Active' } });
  const user = { id: 'usr_hr_1', role: 'hr', screen_access: ['hr-employees'] };

  const directory = await request(api, '/api/hr/employee-directory', user);
  assert.equal(directory.status, 200);
  assert.deepEqual(directory.body.data[0], {
    id: 'usr_sales_1',
    full_name: 'Ayesha Sales',
    role: 'sales_agent',
    team_name: 'Sales Team A',
    status: 'active',
    linked_employee_id: firstEmployee.id,
    linked_employee_name: 'Ayesha Employee'
  });
  assert.equal('email' in directory.body.data[0], false);
  assert.equal('password_hash' in directory.body.data[0], false);

  const res = {};
  await api.handle({ method: 'POST' }, res, new URL('http://localhost/api/hr/employees'), user, 'ws-test');
  assert.equal(res.status, 422);
  assert.match(res.body.error, /already linked/i);
});

test('Employee 360 combines permitted HR signals but never expands a custom screen grant', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.create('ws-test', 'employees', { full_name: 'Profile Tester', employee_code: 'PR-101', crm_user_key: 'usr_profile', status: 'Active' });
  await store.create('ws-test', 'leave_quotas', { employee_id: employee.id, year: 2026, leave_type: 'Annual', quota_days: 12, carried_days: 0 });
  await store.create('ws-test', 'leaves', { employee_id: employee.id, leave_type: 'Annual', start_date: '2026-12-18', end_date: '2026-12-18', status: 'Pending', reason: 'Profile leave' });
  await store.create('ws-test', 'overtime', { employee_id: employee.id, work_date: '2026-12-18', overtime_minutes: 90, rate_multiplier: 1.5, status: 'pending', note: 'Profile overtime' });
  const api = testApi({ store, listCrmUsers: async () => [{ id: 'usr_profile', full_name: 'Profile CRM Account', role: 'sales_agent', team_name: 'Sales', status: 'active', email: 'hidden@example.test', password_hash: 'never-expose' }] });
  const fullHr = { id: 'usr_hr', role: 'hr', screen_access: ['hr-employees', 'hr-attendance', 'hr-roster', 'hr-leave', 'hr-leave-quotas', 'hr-overtime'] };
  const profile = await request(api, `/api/hr/employees/${employee.id}/profile`, fullHr);

  assert.equal(profile.status, 200);
  assert.equal(profile.body.data.employee.full_name, 'Profile Tester');
  assert.equal(profile.body.data.crm_account.full_name, 'Profile CRM Account');
  assert.equal('email' in profile.body.data.crm_account, false);
  assert.equal(profile.body.data.open_requests.leaves.length, 1);
  assert.equal(profile.body.data.open_requests.overtime.length, 1);

  const directoryOnly = { id: 'usr_directory', role: 'hr', screen_access: ['hr-employees'] };
  const restricted = await request(api, `/api/hr/employees/${employee.id}/profile`, directoryOnly);
  assert.equal(restricted.status, 200);
  assert.equal(restricted.body.data.attendance, null);
  assert.deepEqual(restricted.body.data.leave_balances, []);
  assert.equal(restricted.body.data.open_requests.leaves.length, 0);
  assert.equal(restricted.body.data.open_requests.overtime.length, 0);
});

test('Compensation data is visible and editable only with Payroll permission', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.createLifecycleEmployee('ws-test', { full_name: 'Compensation Tester', employee_code: 'CP-101', basic_salary: 125000, status: 'Active' }, 'usr_seed', '2026-12-19');
  const api = testApi({ store, body: { basic_salary: 150000 } });
  const employeesOnly = { id: 'usr_hr', role: 'hr', screen_access: ['hr-employees'] };

  const hiddenList = await request(api, '/api/hr/employees', employeesOnly);
  assert.equal(hiddenList.status, 200);
  assert.equal('basic_salary' in hiddenList.body.data[0], false);
  const hiddenProfile = await request(api, `/api/hr/employees/${employee.id}/profile`, employeesOnly);
  assert.equal(hiddenProfile.status, 200);
  assert.equal('basic_salary' in hiddenProfile.body.data.employee, false);
  assert.equal('compensation' in hiddenProfile.body.data.employment_history, false);
  const rejectedUpdate = await request(api, `/api/hr/employees/${employee.id}`, employeesOnly, 'PATCH');
  assert.equal(rejectedUpdate.status, 422);
  assert.match(rejectedUpdate.body.error, /effective-dated employment action/i);

  const payrollHr = { id: 'usr_payroll', role: 'hr', screen_access: ['hr-employees', 'hr-payroll'] };
  const payrollList = await request(api, '/api/hr/employees', payrollHr);
  assert.equal(payrollList.status, 200);
  assert.equal(payrollList.body.data[0].basic_salary, 125000);
  const directPayrollEdit = await request(api, `/api/hr/employees/${employee.id}`, payrollHr, 'PATCH');
  assert.equal(directPayrollEdit.status, 422);
  const proposed = await request(testApi({ store, body: {
    monthly_basic_salary: 150000, effective_from: '2027-01-01', reason: 'Annual approved increment'
  } }), `/api/hr/employees/${employee.id}/compensation`, payrollHr, 'POST');
  assert.equal(proposed.status, 201);
  assert.equal(proposed.body.data.approval_status, 'pending');
});

test('Audit events preserve the accountable action while redacting compensation values', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const user = { id: 'usr_audit', full_name: 'Audit HR', role: 'hr', screen_access: ['hr-employees', 'hr-payroll', 'hr-audit'] };
  const createApi = testApi({ store, body: { full_name: 'Audit Tester', employee_code: 'AU-101', basic_salary: 125000, status: 'Active' } });
  const created = await request(createApi, '/api/hr/employees', user, 'POST');
  assert.equal(created.status, 201);

  const proposalApi = testApi({ store, body: { monthly_basic_salary: 150000, effective_from: '2027-01-01', reason: 'Annual adjustment' } });
  const proposed = await request(proposalApi, `/api/hr/employees/${created.body.data.id}/compensation`, user, 'POST');
  assert.equal(proposed.status, 201);
  const selfDecision = await request(testApi({ store, body: { approval_status: 'approved', review_note: 'Self review is not allowed' } }), `/api/hr/payroll/compensation-changes/${proposed.body.data.id}`, user, 'PATCH');
  assert.equal(selfDecision.status, 422);
  const reviewer = { id: 'usr_reviewer', full_name: 'Payroll Reviewer', role: 'hr', screen_access: ['hr-payroll'] };
  const approved = await request(testApi({ store, body: { approval_status: 'approved', review_note: 'Reviewed and approved' } }), `/api/hr/payroll/compensation-changes/${proposed.body.data.id}`, reviewer, 'PATCH');
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.approval_status, 'approved');

  const auditApi = testApi({ store });
  const audit = await request(auditApi, '/api/hr/audit', user);
  assert.equal(audit.status, 200);
  const compensation = audit.body.data.filter(item => ['compensation.proposed', 'compensation.approved'].includes(item.action));
  assert.equal(compensation.length, 2);
  assert.equal(compensation.find(item => item.action === 'compensation.proposed').actor_name, 'Audit HR');
  assert.equal(JSON.stringify(compensation).includes('150000'), false);
  assert.equal(JSON.stringify(compensation).includes('basic_salary'), false);
});

test('Payroll owns salary proposals and cannot approve them after their effective month closes', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Payroll-only Compensation Tester', employee_code: 'PC-101', basic_salary: 100000, joined_on: '2026-12-19', status: 'Active'
  }, 'usr_onboarding', '2026-12-19');
  const proposer = { id: 'usr_payroll_proposer', role: 'hr', screen_access: ['hr-payroll'] };
  const proposed = await request(testApi({ store, body: {
    monthly_basic_salary: 110000, effective_from: '2027-01-01', reason: 'Next-year compensation adjustment'
  } }), `/api/hr/employees/${employee.id}/compensation`, proposer, 'POST');
  assert.equal(proposed.status, 201, 'Payroll permission must be sufficient for a controlled proposal');
  await store.create('ws-test', 'payroll_periods', { period_month: 1, period_year: 2027, status: 'finalized' });

  const reviewer = { id: 'usr_payroll_reviewer', role: 'hr', screen_access: ['hr-payroll'] };
  const lateApproval = await request(testApi({
    store,
    body: { approval_status: 'approved', review_note: 'Late review' },
    now: () => Date.parse('2027-02-15T10:00:00.000Z')
  }), `/api/hr/payroll/compensation-changes/${proposed.body.data.id}`, reviewer, 'PATCH');
  assert.equal(lateApproval.status, 422);
  assert.match(lateApproval.body.error, /future payroll month|finalized/i);
  assert.equal((await store.get('ws-test', 'employee_compensation_history', proposed.body.data.id)).approval_status, 'pending');
});

test('Employee lifecycle uses dated terms, preserves historical PIN matching, and protects finalized payroll', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const user = { id: 'usr_lifecycle', full_name: 'Lifecycle HR', role: 'hr', screen_access: ['hr-employees', 'hr-attendance', 'hr-payroll', 'hr-audit'] };
  const created = await request(testApi({ store, body: {
    full_name: 'Dated Lifecycle Tester', employee_code: 'LC-101', device_pin: '701', department: 'Sales', designation: 'Executive', joined_on: '2026-12-19', status: 'Active'
  } }), '/api/hr/employees', user, 'POST');
  assert.equal(created.status, 201);
  const employeeId = created.body.data.id;

  const directEdit = await request(testApi({ store, body: { designation: 'Manager', status: 'Inactive' } }), `/api/hr/employees/${employeeId}`, user, 'PATCH');
  assert.equal(directEdit.status, 422);
  assert.match(directEdit.body.error, /effective-dated employment action/i);

  const job = await request(testApi({ store, body: {
    effective_from: '2027-01-01', department: 'Leadership', designation: 'Sales Manager', change_reason: 'Promotion effective next payroll month'
  } }), `/api/hr/employees/${employeeId}/job-history`, user, 'POST');
  assert.equal(job.status, 201);
  const pin = await request(testApi({ store, body: {
    effective_from: '2027-01-01', device_pin: '702', change_reason: 'Replacement biometric enrollment'
  } }), `/api/hr/employees/${employeeId}/pin-history`, user, 'POST');
  assert.equal(pin.status, 201);

  await store.insertPunches('ws-test', [
    { device_pin: '701', punched_at: '2026-12-20T04:05:00.000Z', local_date: '2026-12-20' },
    { device_pin: '701', punched_at: '2026-12-20T13:05:00.000Z', local_date: '2026-12-20' },
    { device_pin: '702', punched_at: '2027-01-02T04:05:00.000Z', local_date: '2027-01-02' },
    { device_pin: '702', punched_at: '2027-01-02T13:05:00.000Z', local_date: '2027-01-02' }
  ]);
  const oldAttendance = await request(testApi({ store }), '/api/hr/attendance?from=2026-12-20&to=2026-12-20', user);
  const newAttendance = await request(testApi({ store }), '/api/hr/attendance?from=2027-01-02&to=2027-01-02', user);
  assert.equal(oldAttendance.status, 200);
  assert.equal(oldAttendance.body.data[0].device_pin, '701');
  assert.equal(oldAttendance.body.data[0].department, 'Sales');
  assert.equal(newAttendance.status, 200);
  assert.equal(newAttendance.body.data[0].device_pin, '702');
  assert.equal(newAttendance.body.data[0].department, 'Leadership');

  await store.create('ws-test', 'payroll_periods', { period_month: 1, period_year: 2027, status: 'finalized' });
  const finalizedGuard = await request(testApi({ store, body: {
    effective_from: '2027-01-15', designation: 'Sales Director', change_reason: 'Must not change finalized payroll inputs'
  } }), `/api/hr/employees/${employeeId}/job-history`, user, 'POST');
  assert.equal(finalizedGuard.status, 422);
  assert.match(finalizedGuard.body.error, /finalized/i);

  const separated = await request(testApi({ store, body: {
    action: 'separate', effective_on: '2027-02-01', separation_reason: 'Contract ended and recorded.'
  } }), `/api/hr/employees/${employeeId}/employment`, user, 'POST');
  assert.equal(separated.status, 200);
  assert.equal(separated.body.data.status, 'Separated');
  const rehired = await request(testApi({ store, body: {
    action: 'rehire', started_on: '2027-03-01', device_pin: '701'
  } }), `/api/hr/employees/${employeeId}/employment`, user, 'POST');
  assert.equal(rehired.status, 201);
  const history = await request(testApi({ store }), `/api/hr/employees/${employeeId}/history`, user);
  assert.equal(history.status, 200);
  assert.equal(history.body.data.employment_history.episodes.length, 2);
  assert.equal(history.body.data.employment_history.pins.some(item => item.device_pin === '701' && item.effective_from === '2027-03-01'), true);
});

test('Offboarding Control identifies source-record dependencies without changing them', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.create('ws-test', 'employees', { full_name: 'Exit Control Tester', employee_code: 'EX-101', crm_user_key: 'crm_exit', device_pin: 'EX101', status: 'Inactive' });
  await store.setRoster('ws-test', [{ employee_id: employee.id, work_date: '2026-12-22', assignment: 'off' }]);
  await store.create('ws-test', 'leaves', { employee_id: employee.id, leave_type: 'Casual', start_date: '2026-12-20', end_date: '2026-12-20', status: 'Pending', reason: 'Exit control test' });
  await store.create('ws-test', 'overtime', { employee_id: employee.id, work_date: '2026-12-18', overtime_minutes: 90, rate_multiplier: 1.5, status: 'pending', note: 'Exit control test' });
  const period = await store.create('ws-test', 'payroll_periods', { period_month: 12, period_year: 2026, status: 'draft' });
  await store.create('ws-test', 'payslips', { period_id: period.id, employee_id: employee.id, basic_salary: 125000 });
  const api = testApi({ store, listCrmUsers: async () => [{ id: 'crm_exit', full_name: 'Exit CRM Account', role: 'sales_agent', status: 'active' }] });
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-offboarding'] };

  const result = await request(api, '/api/hr/offboarding', user);
  assert.equal(result.status, 200);
  const row = result.body.data.rows[0];
  assert.equal(row.full_name, 'Exit Control Tester');
  assert.deepEqual(row.checks, { crm_access: true, biometric_pin: true, future_roster: true, open_requests: true, draft_payroll: true, assets: false });
  assert.equal(row.clear, false);
  assert.equal(row.pending_leave_count, 1);
  assert.equal(row.pending_overtime_count, 1);
  assert.equal('basic_salary' in row, false);
  assert.equal((await store.get('ws-test', 'employees', employee.id)).status, 'Inactive');
});

test('Assets & Handover keeps a single controlled lifecycle and exposes asset return in offboarding', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.create('ws-test', 'employees', { full_name: 'Asset Holder', employee_code: 'AS-101', status: 'Active' });
  const user = { id: 'usr_assets', full_name: 'Asset HR', role: 'hr', screen_access: ['hr-assets', 'hr-audit', 'hr-offboarding'] };

  const denied = await request(testApi({ store }), '/api/hr/assets', { id: 'usr_hr', role: 'hr', screen_access: ['hr-overview'] });
  assert.equal(denied.status, 403);

  const created = await request(testApi({ store, body: {
    asset_tag: 'AM-LAP-101', name: 'Dell Latitude 5440', category: 'Laptop', inventory_reference: 'INV-PRIVATE-101', status: 'Assigned'
  } }), '/api/hr/assets', user, 'POST');
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, 'Available');

  const duplicate = await request(testApi({ store, body: {
    asset_tag: 'am-lap-101', name: 'Duplicate tag', category: 'Laptop'
  } }), '/api/hr/assets', user, 'POST');
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.body.error, /asset tag/i);

  const assigned = await request(testApi({ store, body: {
    employee_id: employee.id, assigned_on: '2026-12-18', note: 'Issued in good condition', status: 'Lost', returned_on: '2026-12-18'
  } }), `/api/hr/assets/${created.body.data.id}/assign`, user, 'POST');
  assert.equal(assigned.status, 201);
  assert.equal(assigned.body.data.status, 'Assigned');
  assert.equal(assigned.body.data.returned_on || null, null);

  const register = await request(testApi({ store }), '/api/hr/assets', user);
  assert.equal(register.status, 200);
  assert.deepEqual(register.body.data.summary, { total: 1, available: 0, assigned: 1, maintenance: 0, retired: 0 });
  assert.equal(register.body.data.data[0].assigned_employee_name, 'Asset Holder');
  assert.equal(register.body.data.assignments[0].status, 'Assigned');

  const identityChange = await request(testApi({ store, body: {
    asset_id: created.body.data.id, status: 'Returned', returned_on: '2026-12-19'
  } }), `/api/hr/asset-assignments/${assigned.body.data.id}`, user, 'PATCH');
  assert.equal(identityChange.status, 422);
  assert.match(identityChange.body.error, /cannot change/i);

  const resolved = await request(testApi({ store, body: {
    status: 'Returned', returned_on: '2026-12-19', note: 'Received by HR'
  } }), `/api/hr/asset-assignments/${assigned.body.data.id}`, user, 'PATCH');
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.data.status, 'Returned');

  const second = await request(testApi({ store, body: {
    employee_id: employee.id, assigned_on: '2026-12-20'
  } }), `/api/hr/assets/${created.body.data.id}/assign`, user, 'POST');
  assert.equal(second.status, 201);
  const immutable = await request(testApi({ store, body: {
    status: 'Damaged', returned_on: '2026-12-21'
  } }), `/api/hr/asset-assignments/${assigned.body.data.id}`, user, 'PATCH');
  assert.equal(immutable.status, 422);
  assert.match(immutable.body.error, /resolved/i);

  await store.update('ws-test', 'employees', employee.id, { status: 'Inactive' });
  const offboarding = await request(testApi({ store }), '/api/hr/offboarding', user);
  assert.equal(offboarding.status, 200);
  assert.equal(offboarding.body.data.rows[0].checks.assets, true);
  assert.equal(offboarding.body.data.rows[0].assigned_asset_count, 1);

  const finalReturn = await request(testApi({ store, body: {
    status: 'Returned', returned_on: '2026-12-21'
  } }), `/api/hr/asset-assignments/${second.body.data.id}`, user, 'PATCH');
  assert.equal(finalReturn.status, 200);
  const clearOffboarding = await request(testApi({ store }), '/api/hr/offboarding', user);
  assert.equal(clearOffboarding.body.data.rows[0].checks.assets, false);

  const audit = await request(testApi({ store }), '/api/hr/audit', user);
  const assetAudit = audit.body.data.find(item => item.action === 'asset.registered');
  assert.ok(assetAudit);
  assert.equal(JSON.stringify(assetAudit.metadata).includes('INV-PRIVATE-101'), false);
});

test('A finalized payroll month blocks source-record changes, including existing records', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.create('ws-test', 'employees', { full_name: 'Payroll Lock Tester', employee_code: 'PL-101', status: 'Active' });
  const colleague = await store.create('ws-test', 'employees', { full_name: 'Payroll Lock Colleague', employee_code: 'PL-102', status: 'Active' });
  const overtime = await store.create('ws-test', 'overtime', { employee_id: employee.id, work_date: '2026-12-18', overtime_minutes: 60, rate_multiplier: 1.5, status: 'pending', note: 'Existing overtime' });
  const leave = await store.create('ws-test', 'leaves', { employee_id: employee.id, leave_type: 'Casual', start_date: '2026-12-18', end_date: '2026-12-18', status: 'Pending', reason: 'Existing leave' });
  const holiday = await store.create('ws-test', 'holidays', { holiday_date: '2026-12-25', name: 'Existing holiday' });
  await store.create('ws-test', 'payroll_periods', { period_month: 12, period_year: 2026, status: 'finalized' });
  const user = { id: 'usr_hr', role: 'hr', screen_access: ['hr-corrections', 'hr-overtime', 'hr-leave', 'hr-roster', 'hr-shift-swaps'] };

  const attempts = [
    [testApi({ store, body: { status: 'approved' } }), `/api/hr/overtime/${overtime.id}`, 'PATCH'],
    [testApi({ store }), `/api/hr/overtime/${overtime.id}`, 'DELETE'],
    [testApi({ store, body: { status: 'Approved' } }), `/api/hr/leaves/${leave.id}`, 'PATCH'],
    [testApi({ store }), `/api/hr/holidays/${holiday.id}`, 'DELETE'],
    [testApi({ store, body: { entries: [{ employee_id: employee.id, work_date: '2026-12-18', assignment: 'off' }] } }), '/api/hr/roster', 'PUT'],
    [testApi({ store, body: { requester_id: employee.id, swap_with_id: colleague.id, swap_date: '2026-12-18', note: 'Closed month swap' } }), '/api/hr/shift-swaps', 'POST']
  ];
  for (const [api, path, method] of attempts) {
    const result = await request(api, path, user, method);
    assert.equal(result.status, 422, `${method} ${path} must be blocked`);
    assert.match(result.body.error, /finalized/i);
  }
  assert.equal((await store.get('ws-test', 'overtime', overtime.id)).status, 'pending');
  assert.equal((await store.get('ws-test', 'leaves', leave.id)).status, 'Pending');
  assert.ok(await store.get('ws-test', 'holidays', holiday.id));
});

test('Attendance-adjustment intake and Payroll adjustment review remain separate HR permissions', async () => {
  const store = createMemoryHrStore({ seedDemo: false });
  const employee = await store.createLifecycleEmployee('ws-test', {
    full_name: 'Adjustment Permission Tester', employee_code: 'AP-101', joined_on: '2026-12-01', status: 'Active'
  }, 'usr_seed', '2026-12-01');
  await store.create('ws-test', 'payroll_periods', { period_month: 12, period_year: 2026, status: 'finalized' });
  const requestBody = {
    employee_id: employee.id, work_date: '2026-12-18', check_in: '09:00', check_out: '18:00',
    reason: 'Verified late evidence after payroll close.'
  };
  const correctionOnly = { id: 'usr_correction', role: 'hr', screen_access: ['hr-corrections'] };
  const payrollOnly = { id: 'usr_payroll', role: 'hr', screen_access: ['hr-payroll'] };

  const submitted = await request(testApi({ store, body: requestBody }), '/api/hr/attendance-adjustments', correctionOnly, 'POST');
  assert.equal(submitted.status, 202);
  assert.equal(submitted.body.data.status, 'pending');

  const payrollCannotSubmit = await request(testApi({ store, body: requestBody }), '/api/hr/attendance-adjustments', payrollOnly, 'POST');
  assert.equal(payrollCannotSubmit.status, 403);
  const correctionsCannotReview = await request(testApi({ store }), '/api/hr/payroll-adjustments', correctionOnly);
  assert.equal(correctionsCannotReview.status, 403);
  const payrollQueue = await request(testApi({ store }), '/api/hr/payroll-adjustments', payrollOnly);
  assert.equal(payrollQueue.status, 200);
  assert.equal(payrollQueue.body.data[0].id, submitted.body.data.id);
});

