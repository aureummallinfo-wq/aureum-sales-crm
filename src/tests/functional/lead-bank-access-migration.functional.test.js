'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const migration = fs.readFileSync(path.resolve(__dirname, '../../../db/migrations/062_restore_sales_agent_lead_bank_access.sql'), 'utf8');

test('restore only sales-agent Lead Bank access without losing other screens, and remain idempotent', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA crm;
      CREATE TABLE crm.users (id text PRIMARY KEY, role_key text NOT NULL, screen_access jsonb, deleted_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO crm.users (id, role_key, screen_access) VALUES
        ('affected', 'sales_agent', '["dashboard","my-leads","follow-ups"]'),
        ('already', 'sales_agent', '["dashboard","lead-bank"]'),
        ('default', 'sales_agent', NULL),
        ('empty', 'sales_agent', '[]'),
        ('malformed', 'sales_agent', '{"dashboard":true}'),
        ('manager', 'sales_manager', '["dashboard"]'),
        ('hr', 'hr', '["dashboard"]');
      INSERT INTO crm.users (id, role_key, screen_access, deleted_at) VALUES ('deleted', 'sales_agent', '["dashboard"]', now());
    `);
    await db.exec(migration);
    await db.exec(migration);
    const { rows } = await db.query('SELECT id, screen_access FROM crm.users ORDER BY id');
    const users = Object.fromEntries(rows.map(row => [row.id, row.screen_access]));
    assert.deepEqual(users.affected, ['dashboard', 'my-leads', 'follow-ups', 'lead-bank']);
    assert.deepEqual(users.already, ['dashboard', 'lead-bank']);
    assert.deepEqual(users.empty, ['lead-bank']);
    assert.equal(users.default, null);
    assert.deepEqual(users.malformed, { dashboard: true });
    assert.deepEqual(users.manager, ['dashboard']);
    assert.deepEqual(users.hr, ['dashboard']);
    assert.deepEqual(users.deleted, ['dashboard']);
  } finally { await db.close(); }
});
