'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

function migration(file) {
  return fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8')
    .replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
}

async function rejects(operation, expected) {
  await assert.rejects(operation, error => {
    assert.match(String(error.message || ''), expected);
    return true;
  });
}

test('attendance accounting migration is repeatable and protects correction, adjustment, leave, and overtime evidence', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (text, params = []) => (await db.query(text, params)).rows;
  const workspaceId = '11111111-1111-4111-8111-111111111111';
  const otherWorkspaceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const userId = '22222222-2222-4222-8222-222222222222';
  const employeeId = '33333333-3333-4333-8333-333333333333';
  const otherEmployeeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const periodId = '44444444-4444-4444-8444-444444444444';
  const draftPeriodId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const wrongMonthPeriodId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  for (const file of ['002_production_crm_schema.sql', '049_hr_attendance.sql', '050_hr_payroll.sql']) {
    await db.exec(migration(file));
  }
  await query("INSERT INTO crm.workspaces (id, legacy_id, name) VALUES ($1, 'attendance-accounting', 'Attendance accounting')", [workspaceId]);
  await query("INSERT INTO crm.workspaces (id, legacy_id, name) VALUES ($1, 'attendance-accounting-other', 'Other attendance workspace')", [otherWorkspaceId]);
  await query(`INSERT INTO crm.users (id, workspace_id, legacy_id, email, full_name, password_hash, role_key)
    VALUES ($1, $2, 'hr', 'hr.accounting@test', 'HR Accounting', 'test', 'super_admin')`, [userId, workspaceId]);
  await query(`INSERT INTO crm.hr_employees (id, workspace_id, employee_code, full_name, status)
    VALUES ($1, $2, 'EMP-ACCOUNTING', 'Accounting Tester', 'Active')`, [employeeId, workspaceId]);
  await query(`INSERT INTO crm.hr_employees (id, workspace_id, employee_code, full_name, status)
    VALUES ($1, $2, 'EMP-ACCOUNTING-OTHER', 'Other Accounting Tester', 'Active')`, [otherEmployeeId, workspaceId]);
  await query(`INSERT INTO crm.hr_payroll_periods (id, workspace_id, period_month, period_year, status)
    VALUES ($1, $2, 12, 2026, 'finalized')`, [periodId, workspaceId]);
  await query(`INSERT INTO crm.hr_payroll_periods (id, workspace_id, period_month, period_year, status)
    VALUES ($1, $2, 1, 2027, 'draft'), ($3, $2, 2, 2027, 'finalized')`, [draftPeriodId, workspaceId, wrongMonthPeriodId]);
  await query(`INSERT INTO crm.hr_corrections (workspace_id, employee_id, work_date, check_in, check_out, reason, created_by, created_at)
    VALUES ($1, $2, '2026-12-18', '2026-12-18T04:00:00Z', NULL, 'Initial correction', $3, '2026-12-18T12:00:00Z'),
           ($1, $2, '2026-12-18', NULL, '2026-12-18T13:00:00Z', 'Later checkout-only correction', $3, '2026-12-18T12:05:00Z')`, [workspaceId, employeeId, userId]);
  // This represents an approved source record that already existed before the
  // integrity migration. The migration must not rewrite it, but all new
  // source writes for its finalized month must be blocked afterwards.
  const [overtime] = await query(`INSERT INTO crm.hr_overtime (
      workspace_id, employee_id, work_date, overtime_minutes, rate_multiplier, status, created_by
    ) VALUES ($1, $2, '2026-12-18', 60, 1.5, 'approved', $3) RETURNING id`,
  [workspaceId, employeeId, userId]);
  const [pendingOvertime] = await query(`INSERT INTO crm.hr_overtime (
      workspace_id, employee_id, work_date, overtime_minutes, rate_multiplier, status, created_by
    ) VALUES ($1, $2, '2026-12-16', 30, 1.5, 'pending', $3) RETURNING id`,
  [workspaceId, employeeId, userId]);

  const integrityMigration = migration('057_hr_attendance_accounting_integrity.sql');
  await db.exec(integrityMigration);

  const revisions = await query(`SELECT revision_number, check_in_action, check_out_action
    FROM crm.hr_corrections WHERE workspace_id = $1 ORDER BY revision_number`, [workspaceId]);
  assert.deepEqual(revisions.map(row => [Number(row.revision_number), row.check_in_action, row.check_out_action]), [
    [1, 'set', 'unchanged'],
    [2, 'unchanged', 'set']
  ]);

  // Reapplying a migration must preserve the append-only source evidence and
  // never renumber an already recorded correction revision.
  await db.exec(integrityMigration);
  const repeated = await query(`SELECT revision_number FROM crm.hr_corrections WHERE workspace_id = $1 ORDER BY revision_number`, [workspaceId]);
  assert.deepEqual(repeated.map(row => Number(row.revision_number)), [1, 2]);

  // Explicit clear is distinct from an omitted/unchanged field. This lets HR
  // remove an earlier override without ever mutating the device-punch source.
  await query(`INSERT INTO crm.hr_corrections (
      workspace_id, employee_id, work_date, reason, revision_number,
      check_in_action, check_out_action, created_by
    ) VALUES ($1, $2, '2026-12-18', 'Use the original terminal check-in', 3, 'clear', 'unchanged', $3)`,
  [workspaceId, employeeId, userId]);
  await rejects(
    () => query("UPDATE crm.hr_corrections SET reason = 'rewritten' WHERE workspace_id = $1 AND revision_number = 1", [workspaceId]),
    /append-only/i
  );

  const [adjustment] = await query(`INSERT INTO crm.hr_payroll_adjustment_requests (
      workspace_id, employee_id, work_date, adjustment_type, request_payload,
      reason, source_payroll_period_id, requested_by
    ) VALUES ($1, $2, '2026-12-18', 'attendance_correction', '{}'::jsonb,
      'Verified device outage after finalization', $3, $4) RETURNING id`,
  [workspaceId, employeeId, periodId, userId]);
  await query(`UPDATE crm.hr_payroll_adjustment_requests
    SET status = 'rejected', reviewed_by = $2, reviewed_at = now(), review_note = 'Evidence was insufficient'
    WHERE id = $1`, [adjustment.id, userId]);
  await rejects(
    () => query("UPDATE crm.hr_payroll_adjustment_requests SET reason = 'altered' WHERE id = $1", [adjustment.id]),
    /immutable/i
  );

  const [policy] = await query(`INSERT INTO crm.hr_leave_policies (
      workspace_id, charge_basis, weekly_off_chargeable, holiday_chargeable, configured_by, configured_at
    ) VALUES ($1, 'working', false, false, $2, now()) RETURNING id`, [workspaceId, userId]);
  assert.ok(policy.id);
  const [leave] = await query(`INSERT INTO crm.hr_leaves (
      workspace_id, employee_id, leave_type, start_date, end_date, status, reason, created_by
    ) VALUES ($1, $2, 'Annual', '2026-12-20', '2026-12-20', 'Approved', 'Approved leave', $3) RETURNING id`,
  [workspaceId, employeeId, userId]);
  const [charge] = await query(`INSERT INTO crm.hr_leave_day_charges (
      workspace_id, leave_id, employee_id, charge_date, charge_units, calculation_basis, created_by
    ) VALUES ($1, $2, $3, '2026-12-20', 1, 'working', $4) RETURNING id`,
  [workspaceId, leave.id, employeeId, userId]);
  await rejects(
    () => query('DELETE FROM crm.hr_leave_day_charges WHERE id = $1', [charge.id]),
    /cannot be deleted/i
  );

  // A paid state must never be inserted directly. The allocation is the
  // durable proof of which finalized payroll period paid the overtime.
  await rejects(
    () => query(`INSERT INTO crm.hr_overtime (
      workspace_id, employee_id, work_date, overtime_minutes, rate_multiplier, status, created_by
    ) VALUES ($1, $2, '2027-01-17', 30, 1.5, 'paid', $3)`, [workspaceId, employeeId, userId]),
    /Paid overtime requires one .*payroll allocation/i
  );
  const directPaidRows = await query(`SELECT id FROM crm.hr_overtime
    WHERE workspace_id = $1 AND work_date = '2027-01-17' AND status = 'paid'`, [workspaceId]);
  assert.equal(directPaidRows.length, 0, 'a rejected direct paid-overtime insert must not persist a source row');

  await rejects(
    () => query(`INSERT INTO crm.hr_overtime (
      workspace_id, employee_id, work_date, overtime_minutes, rate_multiplier, status, created_by
    ) VALUES ($1, $2, '2026-12-17', 30, 1.5, 'approved', $3)`, [workspaceId, employeeId, userId]),
    /finalized/i
  );
  await rejects(
    () => query('UPDATE crm.hr_overtime SET overtime_minutes = 61 WHERE id = $1', [overtime.id]),
    /finalized/i
  );
  const [unchangedLegacyOvertime] = await query('SELECT overtime_minutes FROM crm.hr_overtime WHERE id = $1', [overtime.id]);
  assert.equal(Number(unchangedLegacyOvertime.overtime_minutes), 60);
  await rejects(
    () => query(`INSERT INTO crm.hr_overtime_payroll_allocations (
      workspace_id, overtime_id, payroll_period_id, employee_id, allocated_minutes, allocated_amount, allocated_by
    ) VALUES ($1, $2, $3, $4, 30, 500, $5)`, [workspaceId, pendingOvertime.id, periodId, employeeId, userId]),
    /match|approved/i
  );
  await rejects(
    () => query(`INSERT INTO crm.hr_overtime_payroll_allocations (
      workspace_id, overtime_id, payroll_period_id, employee_id, allocated_minutes, allocated_amount, allocated_by
    ) VALUES ($1, $2, $3, $4, 60, 1000, $5)`, [workspaceId, overtime.id, periodId, otherEmployeeId, userId]),
    /employee|match/i
  );
  await rejects(
    () => query(`INSERT INTO crm.hr_overtime_payroll_allocations (
      workspace_id, overtime_id, payroll_period_id, employee_id, allocated_minutes, allocated_amount, allocated_by
    ) VALUES ($1, $2, $3, $4, 60, 1000, $5)`, [otherWorkspaceId, overtime.id, periodId, employeeId, userId]),
    /workspace|match/i
  );
  const [draftOvertime] = await query(`INSERT INTO crm.hr_overtime (
      workspace_id, employee_id, work_date, overtime_minutes, rate_multiplier, status, created_by
    ) VALUES ($1, $2, '2027-01-18', 45, 1.5, 'approved', $3) RETURNING id`,
  [workspaceId, employeeId, userId]);
  await rejects(
    () => query(`INSERT INTO crm.hr_overtime_payroll_allocations (
      workspace_id, overtime_id, payroll_period_id, employee_id, allocated_minutes, allocated_amount, allocated_by
    ) VALUES ($1, $2, $3, $4, 45, 750, $5)`, [workspaceId, draftOvertime.id, draftPeriodId, employeeId, userId]),
    /finalized/i
  );
  await rejects(
    () => query(`INSERT INTO crm.hr_overtime_payroll_allocations (
      workspace_id, overtime_id, payroll_period_id, employee_id, allocated_minutes, allocated_amount, allocated_by
    ) VALUES ($1, $2, $3, $4, 60, 1000, $5)`, [workspaceId, overtime.id, wrongMonthPeriodId, employeeId, userId]),
    /month|match/i
  );
  await query(`INSERT INTO crm.hr_overtime_payroll_allocations (
      workspace_id, overtime_id, payroll_period_id, employee_id, allocated_minutes, allocated_amount, allocated_by
    ) VALUES ($1, $2, $3, $4, 60, 1000, $5)`, [workspaceId, overtime.id, periodId, employeeId, userId]);
  await query("UPDATE crm.hr_overtime SET status = 'paid' WHERE id = $1", [overtime.id]);

  await rejects(
    () => query(`INSERT INTO crm.hr_overtime_payroll_allocations (
      workspace_id, overtime_id, payroll_period_id, employee_id, allocated_minutes, allocated_amount, allocated_by
    ) VALUES ($1, $2, $3, $4, 60, 1000, $5)`, [workspaceId, overtime.id, periodId, employeeId, userId]),
    /unique|duplicate|match|approved/i
  );
});
