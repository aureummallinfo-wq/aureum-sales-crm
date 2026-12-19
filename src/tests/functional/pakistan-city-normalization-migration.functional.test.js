const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { PAKISTAN_CITIES } = require('../../../frontend/shared/contact-geo-data');

const root = path.resolve(__dirname, '../../..');
const readMigration = name => fs.readFileSync(path.join(root, 'db', 'migrations', name), 'utf8');

test('046 canonicalizes Pakistan city aliases for legacy and future CRM contacts', async t => {
  const db = new PGlite();
  t.after(() => db.close());

  await db.exec(readMigration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  const [workspace] = (await db.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('City migration test','city-migration') RETURNING id")).rows;
  const originalUpdatedAt = '2026-01-02T03:04:05.000Z';

  const [lahoreAlias] = (await db.query(`INSERT INTO crm.leads
    (workspace_id,legacy_id,full_name,city,metadata,updated_at)
    VALUES ($1,'lead-lhr','Lahore alias','LHR','{"marker":"keep"}'::jsonb,$2)
    RETURNING id`, [workspace.id, originalUpdatedAt])).rows;
  const [lahoreCanonical] = (await db.query(`INSERT INTO crm.leads
    (workspace_id,legacy_id,full_name,city,metadata,updated_at)
    VALUES ($1,'lead-lahore','Lahore canonical','Lahore','{}'::jsonb,$2)
    RETURNING id`, [workspace.id, originalUpdatedAt])).rows;
  const [metadataAlias] = (await db.query(`INSERT INTO crm.leads
    (workspace_id,legacy_id,full_name,metadata,updated_at)
    VALUES ($1,'lead-dgk','Metadata alias','{"city":"D.G. Khan"}'::jsonb,$2)
    RETURNING id`, [workspace.id, originalUpdatedAt])).rows;
  const [unknownCity] = (await db.query(`INSERT INTO crm.leads
    (workspace_id,legacy_id,full_name,city,metadata,updated_at)
    VALUES ($1,'lead-dubai','International contact','Dubai','{"city":"Dubai"}'::jsonb,$2)
    RETURNING id`, [workspace.id, originalUpdatedAt])).rows;
  const [customer] = (await db.query(`INSERT INTO crm.customers
    (workspace_id,legacy_id,lead_id,full_name,metadata,updated_at)
    VALUES ($1,'customer-dgk',$2,'Metadata alias','{"city":"DG Khan","marker":"keep"}'::jsonb,$3)
    RETURNING id`, [workspace.id, metadataAlias.id, originalUpdatedAt])).rows;

  const migration = readMigration('046_pakistan_city_normalization.sql');
  await db.exec(migration);

  await t.test('the SQL catalogue stays in lockstep with shared canonical city data', async () => {
    const summary = (await db.query(`SELECT count(DISTINCT canonical_city)::int AS canonical_count,
      count(*)::int AS alias_count FROM crm.pakistan_city_aliases`)).rows[0];
    assert.equal(summary.canonical_count, PAKISTAN_CITIES.length);
    assert.ok(summary.alias_count > PAKISTAN_CITIES.length);

    for (const city of PAKISTAN_CITIES) {
      for (const input of [city.name, ...(city.aliases || [])]) {
        const actual = (await db.query('SELECT crm.normalize_pakistan_city($1) AS city', [input])).rows[0].city;
        assert.equal(actual, city.name, input);
      }
    }
    assert.equal((await db.query("SELECT crm.normalize_pakistan_city('  New   York  ') AS city")).rows[0].city, 'New York');
  });

  await t.test('legacy Lead and Customer aliases backfill without changing activity timestamps', async () => {
    const lead = (await db.query('SELECT city,metadata,updated_at FROM crm.leads WHERE id=$1', [lahoreAlias.id])).rows[0];
    assert.equal(lead.city, 'Lahore');
    assert.equal(lead.metadata.city, 'Lahore');
    assert.equal(lead.metadata.city_key, 'lhr');
    assert.equal(lead.metadata.city_province, 'Punjab');
    assert.equal(lead.metadata.marker, 'keep');
    assert.equal(lead.updated_at.toISOString(), originalUpdatedAt);

    const metadataLead = (await db.query('SELECT city,metadata,updated_at FROM crm.leads WHERE id=$1', [metadataAlias.id])).rows[0];
    assert.equal(metadataLead.city, 'Dera Ghazi Khan');
    assert.equal(metadataLead.metadata.city, 'Dera Ghazi Khan');
    assert.equal(metadataLead.metadata.city_key, 'd g khan');
    assert.equal(metadataLead.updated_at.toISOString(), originalUpdatedAt);

    const storedCustomer = (await db.query('SELECT metadata,updated_at FROM crm.customers WHERE id=$1', [customer.id])).rows[0];
    assert.equal(storedCustomer.metadata.city, 'Dera Ghazi Khan');
    assert.equal(storedCustomer.metadata.city_key, 'dg khan');
    assert.equal(storedCustomer.metadata.marker, 'keep');
    assert.equal(storedCustomer.updated_at.toISOString(), originalUpdatedAt);
  });

  await t.test('canonical values collapse legacy aliases into one filter facet', async () => {
    const cities = (await db.query("SELECT DISTINCT city FROM crm.leads WHERE id = ANY($1::uuid[]) ORDER BY city", [[lahoreAlias.id, lahoreCanonical.id]])).rows;
    assert.deepEqual(cities.map(row => row.city), ['Lahore']);
  });

  await t.test('unknown international cities remain unchanged', async () => {
    const stored = (await db.query('SELECT city,metadata,updated_at FROM crm.leads WHERE id=$1', [unknownCity.id])).rows[0];
    assert.equal(stored.city, 'Dubai');
    assert.equal(stored.metadata.city, 'Dubai');
    assert.equal(stored.updated_at.toISOString(), originalUpdatedAt);
  });

  await t.test('write-time triggers canonicalize direct integrations after migration', async () => {
    const [lead] = (await db.query(`INSERT INTO crm.leads
      (workspace_id,legacy_id,full_name,city,metadata)
      VALUES ($1,'lead-trigger','Trigger contact','KHI','{"source":"integration"}'::jsonb)
      RETURNING id,city,metadata`, [workspace.id])).rows;
    assert.equal(lead.city, 'Karachi');
    assert.equal(lead.metadata.city, 'Karachi');
    assert.equal(lead.metadata.city_province, 'Sindh');

    const updated = (await db.query("UPDATE crm.leads SET city='Pindi' WHERE id=$1 RETURNING city,metadata", [lead.id])).rows[0];
    assert.equal(updated.city, 'Rawalpindi');
    assert.equal(updated.metadata.city, 'Rawalpindi');

    const storedCustomer = (await db.query(`INSERT INTO crm.customers
      (workspace_id,legacy_id,lead_id,full_name,metadata)
      VALUES ($1,'customer-trigger',$2,'Trigger contact','{"city":"Wah Cantt"}'::jsonb)
      RETURNING metadata`, [workspace.id, lead.id])).rows[0];
    assert.equal(storedCustomer.metadata.city, 'Wah Cantonment');
    assert.equal(storedCustomer.metadata.city_province, 'Punjab');
  });

  await t.test('migration is idempotent and leaves each trigger installed once', async () => {
    await db.exec(migration);
    const triggers = (await db.query(`SELECT tgname,count(*)::int AS count
      FROM pg_trigger
      WHERE NOT tgisinternal
        AND tgname IN ('trg_canonicalize_lead_city','trg_canonicalize_customer_city')
      GROUP BY tgname
      ORDER BY tgname`)).rows;
    assert.deepEqual(triggers.map(row => [row.tgname, row.count]), [
      ['trg_canonicalize_customer_city', 1],
      ['trg_canonicalize_lead_city', 1]
    ]);
  });
});
