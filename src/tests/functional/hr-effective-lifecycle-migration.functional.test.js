'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

function readMigration(file) {
  return fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8')
    .replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
}

async function rejectsWithMessage(operation, message) {
  await assert.rejects(operation, error => {
    assert.equal(error.code, 'P0001', error.message);
    assert.match(error.message, new RegExp(message, 'i'));
    return true;
  });
}

test('effective employee lifecycle migration backfills safely and enforces dated history', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const query = async (text, params = []) => (await db.query(text, params)).rows;
  const workspaceId = '11111111-1111-4111-8111-111111111111';
  const hrUserId = '22222222-2222-4222-8222-222222222222';
  const payrollUserId = '33333333-3333-4333-8333-333333333333';
  const activeEmployeeId = '44444444-4444-4444-8444-444444444444';
  const inactiveEmployeeId = '55555555-5555-4555-8555-555555555555';
  const reuseEmployeeId = '66666666-6666-4666-8666-666666666666';
  const conflictingEmployeeId = '77777777-7777-4777-8777-777777777777';
  const shiftId = '88888888-8888-4888-8888-888888888888';

  for (const file of [
    '002_production_crm_schema.sql',
    '049_hr_attendance.sql',
    '050_hr_payroll.sql',
    '052_hr_employee_crm_user_link.sql',
    '053_hr_audit_events.sql'
  ]) await db.exec(readMigration(file));

  await query("INSERT INTO crm.workspaces (id, legacy_id, name) VALUES ($1, 'lifecycle-test', 'Lifecycle test')", [workspaceId]);
  await query(`INSERT INTO crm.users (id, workspace_id, legacy_id, email, full_name, password_hash, role_key)
    VALUES ($1, $2, 'hr', 'hr.lifecycle@test', 'HR Lifecycle', 'test', 'super_admin'),
           ($3, $2, 'payroll', 'payroll.lifecycle@test', 'Payroll Lifecycle', 'test', 'super_admin')`, [hrUserId, workspaceId, payrollUserId]);
  await query(`INSERT INTO crm.hr_shifts (id, workspace_id, name, start_time, end_time)
    VALUES ($1, $2, 'Day', '09:00', '18:00')`, [shiftId, workspaceId]);
  await query(`INSERT INTO crm.hr_employees (
      id, workspace_id, employee_code, full_name, department, designation,
      device_pin, shift_id, weekly_off_days, joined_on, status, basic_salary, created_by
    ) VALUES
      ($1, $2, 'EMP-001', 'Active Legacy', 'Sales', 'Executive', '100', $3, ARRAY[0,6], '2026-01-01', 'Active', 100000, $4),
      ($5, $2, 'EMP-002', 'Inactive Legacy', 'Support', 'Coordinator', '200', $3, ARRAY[0], '2025-01-01', 'Inactive', 60000, $4)`,
    [activeEmployeeId, workspaceId, shiftId, hrUserId, inactiveEmployeeId]);

  const migration = readMigration('056_hr_effective_employee_lifecycle.sql');
  await db.exec(migration);

  const baseline = await query(`SELECT employee_code, lifecycle_history_state, episode_status, job_source, pin_source, compensation_status, compensation_source
    FROM (
      SELECT employee.employee_code,
             employee.lifecycle_history_state,
             episode.status AS episode_status,
             job.source AS job_source,
             pin.source AS pin_source,
             compensation.approval_status AS compensation_status,
             compensation.source AS compensation_source
      FROM crm.hr_employees employee
      JOIN crm.hr_employment_episodes episode
        ON episode.workspace_id = employee.workspace_id AND episode.employee_id = employee.id
      JOIN crm.hr_employee_job_history job ON job.employment_episode_id = episode.id
      JOIN crm.hr_employee_pin_history pin ON pin.employment_episode_id = episode.id
      JOIN crm.hr_employee_compensation_history compensation ON compensation.employment_episode_id = episode.id
      WHERE employee.workspace_id = $1
    ) lifecycle ORDER BY employee_code`, [workspaceId]);
  assert.deepEqual(baseline.map(row => row.employee_code), ['EMP-001', 'EMP-002']);
  assert.equal(baseline[0].lifecycle_history_state, 'legacy_inferred');
  assert.equal(baseline[0].episode_status, 'Active');
  assert.equal(baseline[1].episode_status, 'Legacy inactive');
  for (const row of baseline) {
    assert.equal(row.job_source, 'legacy_inferred');
    assert.equal(row.pin_source, 'legacy_inferred');
    assert.equal(row.compensation_status, 'approved');
    assert.equal(row.compensation_source, 'legacy_inferred');
  }

  // A rerun must not duplicate history or overwrite records that were later
  // verified by HR; this is important for safe repeatable schema deployment.
  await query("UPDATE crm.hr_employees SET lifecycle_history_state = 'verified' WHERE id = $1", [activeEmployeeId]);
  await db.exec(migration);
  const [rerun] = await query(`SELECT lifecycle_history_state,
    (SELECT count(*) FROM crm.hr_employment_episodes WHERE workspace_id = $1) AS episodes,
    (SELECT count(*) FROM crm.hr_employee_job_history WHERE workspace_id = $1) AS jobs,
    (SELECT count(*) FROM crm.hr_employee_pin_history WHERE workspace_id = $1) AS pins,
    (SELECT count(*) FROM crm.hr_employee_compensation_history WHERE workspace_id = $1) AS compensation
    FROM crm.hr_employees WHERE id = $2`, [workspaceId, activeEmployeeId]);
  assert.equal(rerun.lifecycle_history_state, 'verified');
  assert.deepEqual([Number(rerun.episodes), Number(rerun.jobs), Number(rerun.pins), Number(rerun.compensation)], [2, 2, 2, 2]);

  const [activeEpisode] = await query(`SELECT id FROM crm.hr_employment_episodes WHERE employee_id = $1`, [activeEmployeeId]);
  const [baselineJob] = await query(`SELECT id FROM crm.hr_employee_job_history WHERE employee_id = $1`, [activeEmployeeId]);
  const [baselinePin] = await query(`SELECT id FROM crm.hr_employee_pin_history WHERE employee_id = $1`, [activeEmployeeId]);
  const [baselineCompensation] = await query(`SELECT id FROM crm.hr_employee_compensation_history WHERE employee_id = $1`, [activeEmployeeId]);

  // Close the legacy values once, then schedule their replacements. The old
  // rows become immutable evidence rather than mutable current-state fields.
  await query("UPDATE crm.hr_employee_job_history SET effective_to = '2026-01-31' WHERE id = $1", [baselineJob.id]);
  await query("UPDATE crm.hr_employee_pin_history SET effective_to = '2026-01-31' WHERE id = $1", [baselinePin.id]);
  await query("UPDATE crm.hr_employee_compensation_history SET effective_to = '2026-01-31' WHERE id = $1", [baselineCompensation.id]);
  const [newJob] = await query(`INSERT INTO crm.hr_employee_job_history
    (workspace_id, employee_id, employment_episode_id, effective_from, department, designation, shift_id, weekly_off_days, change_reason, created_by)
    VALUES ($1, $2, $3, '2026-02-01', 'Enterprise Sales', 'Senior Executive', $4, ARRAY[0,6], 'Promotion', $5)
    RETURNING id`, [workspaceId, activeEmployeeId, activeEpisode.id, shiftId, hrUserId]);
  const [newPin] = await query(`INSERT INTO crm.hr_employee_pin_history
    (workspace_id, employee_id, employment_episode_id, device_pin, effective_from, change_reason, created_by)
    VALUES ($1, $2, $3, '101', '2026-02-01', 'Terminal reassignment', $4)
    RETURNING id`, [workspaceId, activeEmployeeId, activeEpisode.id, hrUserId]);
  assert.ok(newJob.id);
  assert.ok(newPin.id);

  await rejectsWithMessage(
    () => query(`INSERT INTO crm.hr_employee_job_history
      (workspace_id, employee_id, employment_episode_id, effective_from, effective_to, department, designation, weekly_off_days, change_reason, created_by)
      VALUES ($1, $2, $3, '2026-01-15', '2026-01-20', 'Sales', 'Executive', ARRAY[0], 'Invalid overlap', $4)`,
      [workspaceId, activeEmployeeId, activeEpisode.id, hrUserId]),
    'Effective job records cannot overlap'
  );
  await rejectsWithMessage(
    () => query("UPDATE crm.hr_employee_job_history SET designation = 'Altered' WHERE id = $1", [newJob.id]),
    'Job history is immutable'
  );

  // The permanent master PIN index is intentionally gone: a PIN may be reused
  // after the documented previous interval ends, but never during an overlap.
  await query(`INSERT INTO crm.hr_employees
    (id, workspace_id, employee_code, full_name, device_pin, joined_on, status, basic_salary, created_by)
    VALUES ($1, $2, 'EMP-003', 'Sequential PIN Reuse', '100', '2026-02-01', 'Active', 50000, $3)`,
    [reuseEmployeeId, workspaceId, hrUserId]);
  const [reuseEpisode] = await query(`INSERT INTO crm.hr_employment_episodes
    (workspace_id, employee_id, episode_number, started_on, status, source, created_by)
    VALUES ($1, $2, 1, '2026-02-01', 'Active', 'manual', $3) RETURNING id`, [workspaceId, reuseEmployeeId, hrUserId]);
  await query(`INSERT INTO crm.hr_employee_pin_history
    (workspace_id, employee_id, employment_episode_id, device_pin, effective_from, change_reason, created_by)
    VALUES ($1, $2, $3, '100', '2026-02-01', 'Previous holder left PIN', $4)`,
    [workspaceId, reuseEmployeeId, reuseEpisode.id, hrUserId]);

  await query(`INSERT INTO crm.hr_employees
    (id, workspace_id, employee_code, full_name, device_pin, joined_on, status, basic_salary, created_by)
    VALUES ($1, $2, 'EMP-004', 'Overlapping PIN', '100', '2026-01-01', 'Active', 50000, $3)`,
    [conflictingEmployeeId, workspaceId, hrUserId]);
  const [conflictEpisode] = await query(`INSERT INTO crm.hr_employment_episodes
    (workspace_id, employee_id, episode_number, started_on, status, source, created_by)
    VALUES ($1, $2, 1, '2026-01-01', 'Active', 'manual', $3) RETURNING id`, [workspaceId, conflictingEmployeeId, hrUserId]);
  await rejectsWithMessage(
    () => query(`INSERT INTO crm.hr_employee_pin_history
      (workspace_id, employee_id, employment_episode_id, device_pin, effective_from, change_reason, created_by)
      VALUES ($1, $2, $3, '100', '2026-01-15', 'Invalid overlap', $4)`,
      [workspaceId, conflictingEmployeeId, conflictEpisode.id, hrUserId]),
    'This biometric PIN is already effective'
  );

  // Approved compensation can be closed once for a new effective record, but
  // neither the approved rate nor the interval can be rewritten afterwards.
  const [proposal] = await query(`INSERT INTO crm.hr_employee_compensation_history
    (workspace_id, employee_id, employment_episode_id, monthly_basic_salary, effective_from, approval_status, reason, requested_by)
    VALUES ($1, $2, $3, 135000, '2026-02-01', 'pending', 'Annual pay review', $4)
    RETURNING id`, [workspaceId, activeEmployeeId, activeEpisode.id, hrUserId]);
  await query(`UPDATE crm.hr_employee_compensation_history
    SET approval_status = 'approved', reviewed_by = $1, reviewed_at = now(), review_note = 'Approved after payroll review'
    WHERE id = $2`, [payrollUserId, proposal.id]);
  await rejectsWithMessage(
    () => query('UPDATE crm.hr_employee_compensation_history SET monthly_basic_salary = 136000 WHERE id = $1', [proposal.id]),
    'Approved compensation history is immutable'
  );
});
