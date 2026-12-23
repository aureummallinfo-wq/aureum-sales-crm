'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const migration = fs.readFileSync(path.resolve(__dirname, '../../../db/migrations/055_hr_assets_handover.sql'), 'utf8');

async function rejectsWithCode(operation, code) {
  try {
    await operation();
    assert.fail(`Expected database error ${code}`);
  } catch (error) {
    assert.equal(error.code, code, error.message);
  }
}

test('asset migration preserves tenant boundaries, controlled resolutions, and additive HR access', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const w1 = '11111111-1111-4111-8111-111111111111';
  const w2 = '22222222-2222-4222-8222-222222222222';
  const hrUser = '33333333-3333-4333-8333-333333333333';
  const salesUser = '44444444-4444-4444-8444-444444444444';
  const employeeOne = '55555555-5555-4555-8555-555555555555';
  const employeeTwo = '66666666-6666-4666-8666-666666666666';
  const assetOne = '77777777-7777-4777-8777-777777777777';

  await db.exec(`
    CREATE SCHEMA crm;
    CREATE TABLE crm.workspaces (id uuid PRIMARY KEY);
    CREATE TABLE crm.users (
      id uuid PRIMARY KEY,
      role_key text NOT NULL,
      screen_access jsonb,
      deleted_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE crm.hr_employees (
      id uuid PRIMARY KEY,
      workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE
    );
    INSERT INTO crm.workspaces (id) VALUES ('${w1}'), ('${w2}');
    INSERT INTO crm.users (id, role_key, screen_access) VALUES
      ('${hrUser}', 'hr', '["dashboard","hr-attendance"]'::jsonb),
      ('${salesUser}', 'sales_agent', '["dashboard"]'::jsonb);
    INSERT INTO crm.hr_employees (id, workspace_id) VALUES
      ('${employeeOne}', '${w1}'), ('${employeeTwo}', '${w2}');
  `);

  await db.exec(migration);
  await db.exec(migration);

  const users = (await db.query('SELECT id, screen_access FROM crm.users ORDER BY id')).rows;
  const hr = users.find(row => row.id === hrUser);
  const sales = users.find(row => row.id === salesUser);
  assert.equal(hr.screen_access.includes('hr-assets'), true);
  assert.equal(hr.screen_access.filter(item => item === 'hr-assets').length, 1);
  assert.deepEqual(sales.screen_access, ['dashboard']);

  await db.query(`INSERT INTO crm.hr_assets (id, workspace_id, asset_tag, name, category)
    VALUES ('${assetOne}', '${w1}', 'AM-LAP-001', 'Dell Latitude', 'Laptop')`);
  await rejectsWithCode(
    () => db.query(`INSERT INTO crm.hr_assets (workspace_id, asset_tag, name, category)
      VALUES ('${w1}', 'am-lap-001', 'Duplicate', 'Laptop')`),
    '23505'
  );
  await rejectsWithCode(
    () => db.query(`INSERT INTO crm.hr_assets (workspace_id, asset_tag, name, category)
      VALUES ('${w1}', ' AM-LAP-002', 'Whitespace tag', 'Laptop')`),
    '23514'
  );
  await rejectsWithCode(
    () => db.query(`INSERT INTO crm.hr_asset_assignments (workspace_id, asset_id, employee_id, assigned_on, status)
      VALUES ('${w1}', '${assetOne}', '${employeeTwo}', '2026-12-18', 'Assigned')`),
    '23503'
  );
  await rejectsWithCode(
    () => db.query(`INSERT INTO crm.hr_asset_assignments (workspace_id, asset_id, employee_id, assigned_on, status)
      VALUES ('${w1}', '${assetOne}', '${employeeOne}', '2026-12-18', 'Returned')`),
    '23514'
  );

  const assignmentOne = '88888888-8888-4888-8888-888888888888';
  await db.query(`INSERT INTO crm.hr_asset_assignments (id, workspace_id, asset_id, employee_id, assigned_on, status)
    VALUES ('${assignmentOne}', '${w1}', '${assetOne}', '${employeeOne}', '2026-12-18', 'Assigned')`);
  await rejectsWithCode(
    () => db.query(`INSERT INTO crm.hr_asset_assignments (workspace_id, asset_id, employee_id, assigned_on, status)
      VALUES ('${w1}', '${assetOne}', '${employeeOne}', '2026-12-19', 'Assigned')`),
    '23505'
  );
  await db.query(`UPDATE crm.hr_asset_assignments
    SET status = 'Returned', returned_on = '2026-12-19'
    WHERE id = '${assignmentOne}'`);
  await rejectsWithCode(
    () => db.query(`UPDATE crm.hr_asset_assignments SET note = 'Mutated' WHERE id = '${assignmentOne}'`),
    'P0001'
  );
  await db.query(`INSERT INTO crm.hr_asset_assignments (workspace_id, asset_id, employee_id, assigned_on, status)
    VALUES ('${w1}', '${assetOne}', '${employeeOne}', '2026-12-20', 'Assigned')`);
});
