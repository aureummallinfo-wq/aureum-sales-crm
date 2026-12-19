'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const migration = fs.readFileSync(path.resolve(__dirname, '../../../db/migrations/051_hr_screen_access_control.sql'), 'utf8');

test('migration grants all HR screens without changing other roles or duplicating access', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA crm;
    CREATE TABLE crm.users (
      id text PRIMARY KEY,
      role_key text NOT NULL,
      screen_access jsonb,
      deleted_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO crm.users (id, role_key, screen_access) VALUES
      ('hr-user', 'hr', '["dashboard","hr-attendance"]'::jsonb),
      ('sales-user', 'sales_agent', '["dashboard"]'::jsonb);
  `);

  await db.exec(migration);
  await db.exec(migration);

  const result = await db.query('SELECT id, screen_access FROM crm.users ORDER BY id');
  const hr = result.rows.find(row => row.id === 'hr-user');
  const sales = result.rows.find(row => row.id === 'sales-user');

  assert.equal(hr.screen_access.includes('dashboard'), true);
  assert.equal(hr.screen_access.includes('hr-payroll'), true);
  assert.equal(hr.screen_access.includes('hr-devices'), true);
  assert.equal(hr.screen_access.filter(value => value === 'hr-attendance').length, 1);
  assert.deepEqual(sales.screen_access, ['dashboard']);
  await db.close();
});

