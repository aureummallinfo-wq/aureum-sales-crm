'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { startApiServer, createFixturePassword } = require('../helpers/api-test-server');
const { createMemoryHrStore, createSqlHrStore, createHrApi, parseAttlog, parseOperlogUsers, computeAttendance, addDays, localDate } = require('../../../backend/hr-attendance');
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

  // super_admin (waqas@aureum.com)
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

  // add employee
  const { response: addRes, body: addBody } = await req('/employees', 'POST', { full_name: 'Test Employee', device_pin: '99', employee_code: 'T-099', status: 'Active' });
  assert.equal(addRes.status, 201);
  const empId = addBody.data.id;

  // duplicate pin
  const { response: dupRes } = await req('/employees', 'POST', { full_name: 'Other', device_pin: '99', status: 'Active' });
  assert.equal(dupRes.status, 409);

  // patch
  const { response: patchRes, body: patchBody } = await req(`/employees/${empId}`, 'PATCH', { status: 'Inactive' });
  assert.equal(patchRes.status, 200);
  assert.equal(patchBody.data.status, 'Inactive');
});

test('HR API: ADMS iclock handshake and punch push', async t => {
  const api = await startApiServer(t);
  const { cookie: adminCookie } = await createHrActor(api);

  // Register a device via HR API first (approve it)
  const { response: devRes, body: devBody } = await api.request('/api/hr/devices', { method: 'POST', headers: { cookie: adminCookie, 'content-type': 'application/json' }, body: JSON.stringify({ serial_number: 'TEST001', name: 'Gate 1', status: 'Active', timezone_offset: '+05:00' }) });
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
  const { response: attRes, body: attBody } = await api.request('/api/hr/punches?from=2026-12-14&to=2026-12-14', { headers: { cookie: adminCookie } });
  assert.equal(attRes.status, 200);
  assert.ok(attBody.data.length >= 2);
});

test('HR API: unknown device is auto-created as Pending and push is rejected until approved', async t => {
  const api = await startApiServer(t);
  const { cookie: adminCookie } = await createHrActor(api);

  // Push from unknown serial
  const { response: handshake } = await api.request('/iclock/cdata?SN=UNKNOWNSN99');
  assert.equal(handshake.status, 200); // handshake always succeeds

  const { response: push, text: pushText } = await api.request('/iclock/cdata?SN=UNKNOWNSN99&table=ATTLOG&Stamp=1', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '5\t2026-12-14 09:00:00\t0\t1\n' });
  assert.equal(push.status, 200);
  assert.ok(!pushText.startsWith('OK:'), 'Pending device should not get OK');

  // Device should appear in devices list as Pending
  const { body: devList } = await api.request('/api/hr/devices', { headers: { cookie: adminCookie } });
  const pending = devList.data.find(d => d.serial_number === 'UNKNOWNSN99');
  assert.ok(pending, 'device should be auto-created');
  assert.equal(pending.status, 'Pending');

  // Approve device
  const { response: approveRes } = await api.request(`/api/hr/devices/${pending.id}`, { method: 'PATCH', headers: { cookie: adminCookie, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'Active' }) });
  assert.equal(approveRes.status, 200);

  // Now push should succeed
  const { text: pushText2 } = await api.request('/iclock/cdata?SN=UNKNOWNSN99&table=ATTLOG&Stamp=2', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '5\t2026-12-14 09:00:00\t0\t1\n' });
  assert.match(pushText2, /^OK: 1/);
});

// ------------------------------------------------------------------ SQL store (PGlite)
test('SQL store: shifts, employees and punches round-trip via PGlite', async t => {
  const db = new PGlite(); t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '017_staff_positions.sql', '049_hr_attendance.sql']) {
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
  const emp = await store.create(wsId, 'employees', { full_name: 'SQL Tester', device_pin: '7', employee_code: 'SQL-007', shift_id: shift.id, weekly_off_days: [0], status: 'Active' });
  assert.equal(emp.full_name, 'SQL Tester');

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
});
