const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const root = path.join(__dirname, '../../..');
const clientPath = require.resolve(path.join(root, 'backend/db/sql-client'));
const gatePath = path.join(root, 'scripts/apply-schema-migrations.js');

// Runs the gate script against PGlite by standing in for the pg pool it opens.
function gateRunner(db, { denyLock = false, lockTimeoutMs, queries } = {}) {
  const query = (text, params) => {
    if (queries) queries.push(text);
    if (denyLock && text.includes('pg_try_advisory_lock')) return Promise.resolve({ rows: [{ locked: false }] });
    return params && params.length ? db.query(text, params) : db.exec(text).then(results => results[results.length - 1] || { rows: [] });
  };
  return async (...args) => {
    let finished;
    const ended = new Promise(resolve => { finished = resolve; });
    require.cache[clientPath] = { id: clientPath, filename: clientPath, loaded: true, exports: { createPostgresSql: () => ({ pool: { connect: async () => ({ query, release() {} }), end: async () => finished() } }) } };
    delete require.cache[gatePath];
    const previous = { argv: process.argv, url: process.env.DATABASE_URL, lockTimeout: process.env.AUREUM_SCHEMA_LOCK_TIMEOUT_MS, log: console.log, error: console.error };
    const output = [];
    process.argv = ['node', gatePath, ...args];
    process.env.DATABASE_URL = 'postgres://fixture@localhost/crm';
    if (lockTimeoutMs !== undefined) process.env.AUREUM_SCHEMA_LOCK_TIMEOUT_MS = String(lockTimeoutMs);
    process.exitCode = 0;
    console.log = line => output.push(line); console.error = line => output.push(line);
    try {
      require(gatePath);
      await ended;
      await new Promise(resolve => setImmediate(resolve));
    } finally {
      Object.assign(console, { log: previous.log, error: previous.error });
      process.argv = previous.argv;
      if (previous.url === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous.url;
      if (previous.lockTimeout === undefined) delete process.env.AUREUM_SCHEMA_LOCK_TIMEOUT_MS; else process.env.AUREUM_SCHEMA_LOCK_TIMEOUT_MS = previous.lockTimeout;
    }
    const exit = process.exitCode || 0;
    process.exitCode = 0;
    let body = null;
    try { body = JSON.parse(output[output.length - 1]); } catch { body = output.join('\n'); }
    return { exit, body };
  };
}

test('schema gate applies only unrecorded migrations and never rewrites lead timestamps', async t => {
  const db = new PGlite(); t.after(() => db.close());
  const load = file => db.exec(fs.readFileSync(path.join(root, 'db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '004_crm_integration_metadata.sql', '010_request_rate_limits.sql', '012_opportunity_closure.sql']) await load(file);
  const [w] = (await db.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Gate test','gate') RETURNING id")).rows;
  for (const name of ['New', 'Closed Lost', 'Not Interested']) await db.query('INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES($1,$2,$3)', [w.id, name, name.toLowerCase().replace(' ', '-')]);
  await load('013_reconcile_legacy_not_interested.sql');
  await db.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,metadata,updated_at) VALUES($1,'lead_a','Fixture','{\"external_lead_id\":\"2345678901234567\"}','2026-01-01T00:00:00Z')", [w.id]);
  const gateQueries = [];
  const gate = gateRunner(db, { queries: gateQueries });

  await t.test('status reports the objects a database without 014 is missing', async () => {
    const { exit, body } = await gate('--status');
    assert.equal(exit, 4);
    assert.ok(body.missingObjects.includes('column crm.lead_notes.edited_by (from 014_edit_saved_notes.sql)'));
    assert.ok(body.missingObjects.includes('column crm.customer_notes.edited_by (from 014_edit_saved_notes.sql)'));
    assert.equal(body.counts.leads, 1);
    assert.equal((await db.query('SELECT to_regclass($1) AS t', ['crm.schema_migrations'])).rows[0].t, null);
    assert.equal((await gate('--require-current')).exit, 4);
    assert.equal((await db.query('SELECT to_regclass($1) AS t', ['crm.schema_migrations'])).rows[0].t, null);
    assert.equal(gateQueries.some(sql => /^\s*(?:CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)), false);
    assert.equal(gateQueries.some(sql => /pg_(?:try_)?advisory_lock/i.test(sql)), false);
  });

  await t.test('through requires exactly three digits without changing the database', async () => {
    const result = await gate('--apply', '--through=14');
    assert.equal(result.exit, 1);
    assert.match(result.body, /--through needs exactly three digits/);
    assert.equal((await db.query('SELECT to_regclass($1) AS t', ['crm.schema_migrations'])).rows[0].t, null);
    assert.equal((await gate('--apply', '--through')).exit, 1);
  });

  await t.test('a busy migration lock times out without creating the ledger', async () => {
    const blockedGate = gateRunner(db, { denyLock: true, lockTimeoutMs: 5 });
    const result = await blockedGate('--baseline-through=013');
    assert.equal(result.exit, 1);
    assert.match(result.body, /Could not acquire the schema migration lock within 5ms/);
    assert.equal((await db.query('SELECT to_regclass($1) AS t', ['crm.schema_migrations'])).rows[0].t, null);
  });

  await t.test('apply refuses to run before a baseline is recorded', async () => {
    assert.equal((await gate('--apply')).exit, 4);
    assert.equal((await db.query('SELECT to_regclass($1) AS t', ['crm.note_revisions'])).rows[0].t, null);
  });

  await t.test('baseline refuses to bless a database missing an earlier required object', async () => {
    await db.exec('DROP TABLE crm.request_rate_limits');
    const result = await gate('--baseline-through=013');
    assert.equal(result.exit, 1);
    assert.match(result.body, /Cannot baseline through 013/);
    await load('010_request_rate_limits.sql');
  });

  await t.test('after a baseline only the requested pending files run', async () => {
    assert.equal((await gate('--baseline-through=013')).body.baselined.length, 13);
    const step = await gate('--apply', '--through=014');
    assert.deepEqual(step.body.applied, ['014_edit_saved_notes.sql']);
    assert.deepEqual(step.body.countsAfter, step.body.countsBefore);
    assert.equal((await gate('--require-current')).exit, 1);
    assert.deepEqual((await gate('--apply', '--through=015')).body.applied, ['015_meta_crm_feedback.sql']);
    assert.equal((await gate('--require-current')).exit, 1);
    const expectedPending = fs.readdirSync(path.join(root, 'db/migrations')).filter(name => /^\d{3}_[\w-]+\.sql$/.test(name) && name.slice(0, 3) >= '016').sort();
    const applied = (await gate('--apply')).body.applied;
    assert.deepEqual(applied, expectedPending);
    assert.ok(applied.includes('035_goal_workspace_access.sql'));
    assert.ok(applied.includes('037_meta_assignment_needs_action.sql'));
    assert.ok(applied.includes('038_meta_duplicate_phone_quality.sql'));
    assert.equal((await gate('--require-current')).exit, 0);
    assert.deepEqual((await gate('--apply')).body.applied, []);
  });

  await t.test('the 015 backfill keeps updated_at and re-enables lead triggers', async () => {
    const [lead] = (await db.query("SELECT external_lead_id, updated_at FROM crm.leads WHERE legacy_id='lead_a'")).rows;
    assert.equal(lead.external_lead_id, '2345678901234567');
    assert.equal(lead.updated_at.toISOString(), '2026-01-01T00:00:00.000Z');
    const disabled = (await db.query("SELECT tgname FROM pg_trigger WHERE tgrelid='crm.leads'::regclass AND NOT tgisinternal AND tgenabled='D'")).rows;
    assert.deepEqual(disabled, []);
  });

  await t.test('production 002 historical checksum is accepted only for the exact reviewed file', async () => {
    const name = '002_production_crm_schema.sql';
    const current = (await db.query('SELECT checksum FROM crm.schema_migrations WHERE name=$1', [name])).rows[0].checksum;
    await db.query('UPDATE crm.schema_migrations SET checksum=$1 WHERE name=$2', ['fe501b00d1c718cedf5713a5a107c609af1a9f4aa447bf1ce1255782d440acbc', name]);
    const accepted = await gate('--require-current');
    assert.equal(accepted.exit, 0);
    assert.deepEqual(accepted.body.acceptedHistorical, [name]);
    assert.deepEqual(accepted.body.checksumMismatches, []);
    await db.query('UPDATE crm.schema_migrations SET checksum=$1 WHERE name=$2', ['unrecognized-history', name]);
    assert.equal((await gate('--require-current')).exit, 5);
    await db.query('UPDATE crm.schema_migrations SET checksum=$1 WHERE name=$2', [current, name]);
  });

  await t.test('exact retired production migrations are accepted while checksum drift still blocks', async () => {
    assert.match(
      fs.readFileSync(gatePath, 'utf8'),
      /\['051_hr_screen_access_control\\.sql', '65a9e99f8dd4cb8199831351ac11fbe62ef0181a61b647b0834884db9352f203'\]/
    );
    const retired = [
      ['023_sales_activity_reporting.sql', '8ae517776958e0734e9bed88c42a2fb07b248a3401135305e05098e9af106a3a'],
      ['024_followup_command_center.sql', 'cd5f0dc5547b96ccca53e83ca7b2134c849726ac0c0347801a5d46523f7c35a2'],
      ['025_canonicalize_not_interested.sql', '60b6118d79c6ded130caab95e9d408023e11395e76f5f5161ec6930d8e2db477']
    ];
    for (const [name, checksum] of retired) {
      await db.query('INSERT INTO crm.schema_migrations(name,checksum) VALUES($1,$2)', [name, checksum]);
    }
    let result = await gate('--require-current');
    assert.equal(result.exit, 0);
    assert.deepEqual(result.body.unknownApplied, []);
    for (const [name] of retired) assert.ok(result.body.acceptedHistorical.includes(name));

    await db.query("UPDATE crm.schema_migrations SET checksum='tampered-retired-value' WHERE name=$1", [retired[1][0]]);
    result = await gate('--require-current');
    assert.equal(result.exit, 5);
    assert.deepEqual(result.body.unknownApplied, [retired[1][0]]);
    assert.doesNotMatch(JSON.stringify(result.body), /tampered-retired-value/);

    await db.query('DELETE FROM crm.schema_migrations WHERE name = ANY($1::text[])', [retired.map(([name]) => name)]);
    assert.equal((await gate('--require-current')).exit, 0);
  });

  await t.test('checksum and unknown-file drift are reported safely and block writes', async () => {
    const migration = '042_manager_coaching_actions.sql';
    const original = (await db.query('SELECT checksum FROM crm.schema_migrations WHERE name=$1', [migration])).rows[0].checksum;
    await db.query("UPDATE crm.schema_migrations SET checksum='tampered-test-value' WHERE name=$1", [migration]);

    let result = await gate('--status');
    assert.equal(result.exit, 5);
    assert.deepEqual(result.body.checksumMismatches, [migration]);
    assert.deepEqual(result.body.unknownApplied, []);
    assert.doesNotMatch(JSON.stringify(result.body), /tampered-test-value/);
    assert.equal((await gate('--require-current')).exit, 5);
    result = await gate('--apply');
    assert.equal(result.exit, 5);
    assert.match(result.body.error, /ledger drift/i);

    await db.query('UPDATE crm.schema_migrations SET checksum=$1 WHERE name=$2', [original, migration]);
    await db.query("INSERT INTO crm.schema_migrations(name,checksum) VALUES('999_removed_migration.sql','fixture-only')");
    result = await gate('--status');
    assert.equal(result.exit, 5);
    assert.deepEqual(result.body.checksumMismatches, []);
    assert.deepEqual(result.body.unknownApplied, ['999_removed_migration.sql']);
    assert.doesNotMatch(JSON.stringify(result.body), /fixture-only/);
    assert.equal((await gate('--apply')).exit, 5);
    await db.query("DELETE FROM crm.schema_migrations WHERE name='999_removed_migration.sql'");
    assert.equal((await gate('--require-current')).exit, 0);
  });

  await t.test('required 040-046 checks detect schema and notification drift without returning rows', async () => {
    await db.exec(`
      DROP FUNCTION crm.transition_opportunity(uuid,uuid,uuid,text,text,jsonb,text);
      DROP TABLE crm.manager_coaching_action_events;
      DROP TABLE crm.manager_coaching_actions;
      DROP TABLE crm.follow_up_evidence;
      DROP TABLE crm.lead_temperature_history;
      ALTER TABLE crm.leads DROP COLUMN lead_temperature CASCADE;
      ALTER TABLE crm.follow_up_command_receipts DROP CONSTRAINT follow_up_command_receipts_idempotency_unique;
      DROP INDEX crm.uq_lead_phone_numbers_active_identity;
      DROP TRIGGER trg_sync_lead_phone_numbers_from_lead ON crm.leads;
      DROP TRIGGER trg_canonicalize_customer_city ON crm.customers;
      UPDATE crm.notification_definitions SET is_active=false WHERE event_key='opportunity_not_interested';
    `);
    const { body } = await gate('--status');
    assert.ok(body.missingObjects.includes('function crm.transition_opportunity(uuid,uuid,uuid,text,text,jsonb,text) (from 040_merge_closed_lost_into_not_interested.sql)'));
    assert.ok(body.missingObjects.includes('table crm.manager_coaching_actions (from 042_manager_coaching_actions.sql)'));
    assert.ok(body.missingObjects.includes('table crm.manager_coaching_action_events (from 042_manager_coaching_actions.sql)'));
    assert.ok(body.missingObjects.includes('column crm.leads.lead_temperature (from 043_followup_task_centre_v2.sql)'));
    assert.ok(body.missingObjects.includes('column crm.leads.lead_temperature_rank (from 043_followup_task_centre_v2.sql)'));
    assert.ok(body.missingObjects.includes('table crm.lead_temperature_history (from 043_followup_task_centre_v2.sql)'));
    assert.ok(body.missingObjects.includes('table crm.follow_up_evidence (from 043_followup_task_centre_v2.sql)'));
    assert.deepEqual(body.missingInvariants, [
      'canonical Not Interested notification definition is active and legacy definitions are inactive (from 041_canonical_not_interested_notifications.sql)',
      'lead temperature values and derived priority rank use the canonical scale (from 043_followup_task_centre_v2.sql)',
      'follow-up evidence lifecycle validation is active (from 043_followup_task_centre_v2.sql)',
      'follow-up command receipts enforce one idempotency key per actor command scope (from 044_followup_command_receipts.sql)',
      'active phone identities and primary numbers are uniquely constrained (from 045_lead_multi_phone_storage.sql)',
      'lead and customer phone synchronization and primary election triggers are active (from 045_lead_multi_phone_storage.sql)',
      'Pakistan city catalogue and write-time canonicalization triggers are active (from 046_pakistan_city_normalization.sql)'
    ]);
    assert.equal((await gate('--require-current')).exit, 1);
  });
});

