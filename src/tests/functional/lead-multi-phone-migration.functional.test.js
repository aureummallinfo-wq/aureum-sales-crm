const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const root = path.resolve(__dirname, '../../..');
const readMigration = name => fs.readFileSync(path.join(root, 'db', 'migrations', name), 'utf8');

test('045 adds idempotent, lead-owned multi-phone storage without changing legacy contacts', async t => {
  const db = new PGlite();
  t.after(() => db.close());

  await db.exec(readMigration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  const [workspace] = (await db.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Phone migration test','phone-migration') RETURNING id")).rows;

  const leadMetadata = {
    existing_key: 'preserved',
    phone_numbers: [
      {
        number: '+971 50 123 4567',
        label: 'Dubai office',
        country_code: 'AE',
        is_whatsapp: true,
        sort_order: 2,
        custom_note: 'keep this payload field'
      },
      '+44 20 7946 0958'
    ]
  };
  const [lead] = (await db.query(`INSERT INTO crm.leads
      (workspace_id,legacy_id,full_name,phone,whatsapp_number,metadata)
      VALUES ($1,'lead-multi','Multi phone buyer','0300-1234567','+92 300 1234567',$2::jsonb)
      RETURNING id,phone,whatsapp_number`, [workspace.id, JSON.stringify(leadMetadata)])).rows;

  const [otherLead] = (await db.query(`INSERT INTO crm.leads
      (workspace_id,legacy_id,full_name,phone,metadata)
      VALUES ($1,'lead-same-number','Another buyer','0300-1234567','{}'::jsonb)
      RETURNING id`, [workspace.id])).rows;

  const customerMetadata = {
    customer_key: 'preserved',
    phone_numbers: [
      { raw_number: '00971 50 123 4567', label: 'UAE WhatsApp', is_whatsapp: true },
      { raw_number: '+966 50 987 6543', label: 'Saudi secondary', country_code: 'SA', sort_order: 4 }
    ]
  };
  const [customer] = (await db.query(`INSERT INTO crm.customers
      (workspace_id,legacy_id,lead_id,full_name,phone,whatsapp_number,metadata)
      VALUES ($1,'customer-multi',$2,'Multi phone buyer','+44 20 7946 0958','+971501234567',$3::jsonb)
      RETURNING id,phone,whatsapp_number`, [workspace.id, lead.id, JSON.stringify(customerMetadata)])).rows;

  const migration = readMigration('045_lead_multi_phone_storage.sql');
  await db.exec(migration);

  await t.test('legacy columns and unrelated metadata are preserved', async () => {
    const storedLead = (await db.query('SELECT phone,whatsapp_number,metadata FROM crm.leads WHERE id=$1', [lead.id])).rows[0];
    const storedCustomer = (await db.query('SELECT phone,whatsapp_number,metadata FROM crm.customers WHERE id=$1', [customer.id])).rows[0];
    assert.equal(storedLead.phone, lead.phone);
    assert.equal(storedLead.whatsapp_number, lead.whatsapp_number);
    assert.equal(storedCustomer.phone, customer.phone);
    assert.equal(storedCustomer.whatsapp_number, customer.whatsapp_number);
    assert.equal(storedLead.metadata.existing_key, 'preserved');
    assert.equal(storedCustomer.metadata.customer_key, 'preserved');
  });

  await t.test('all sources converge into one ordered collection per Lead', async () => {
    const phones = (await db.query(`SELECT raw_number,normalized_e164,country_code,label,is_whatsapp,is_primary,sort_order,source,created_at,updated_at
      FROM crm.lead_phone_numbers WHERE lead_id=$1 AND deleted_at IS NULL
      ORDER BY is_primary DESC,sort_order,normalized_e164`, [lead.id])).rows;

    assert.equal(phones.length, 4, 'same PK, UAE, and UK values from multiple sources must be deduplicated');
    assert.equal(phones.filter(phone => phone.is_primary).length, 1);
    const pakistan = phones.find(phone => phone.normalized_e164 === '+923001234567');
    assert.ok(pakistan);
    assert.equal(pakistan.country_code, 'PK');
    assert.equal(pakistan.is_whatsapp, true);
    assert.equal(pakistan.is_primary, true);
    const uae = phones.find(phone => phone.normalized_e164 === '+971501234567');
    assert.equal(uae.country_code, 'AE');
    assert.equal(uae.label, 'Dubai office');
    assert.equal(uae.is_whatsapp, true);
    assert.ok(phones.every(phone => phone.created_at && phone.updated_at));
  });

  await t.test('canonical arrays are backfilled to Lead and Customer metadata', async () => {
    const storedLead = (await db.query('SELECT metadata FROM crm.leads WHERE id=$1', [lead.id])).rows[0];
    const storedCustomer = (await db.query('SELECT metadata FROM crm.customers WHERE id=$1', [customer.id])).rows[0];
    assert.equal(storedLead.metadata.phone_numbers.length, 4);
    assert.deepEqual(storedCustomer.metadata.phone_numbers, storedLead.metadata.phone_numbers);
    assert.equal(storedLead.metadata.phone_numbers.filter(phone => phone.is_primary).length, 1);
    const uae = storedLead.metadata.phone_numbers.find(phone => phone.normalized_e164 === '+971501234567');
    assert.equal(uae.custom_note, 'keep this payload field');
    assert.equal(uae.label, 'Dubai office');
  });

  await t.test('the same normalized number is allowed on a different Lead', async () => {
    const first = (await db.query("SELECT count(*)::int AS count FROM crm.lead_phone_numbers WHERE lead_id=$1 AND normalized_e164='+923001234567' AND deleted_at IS NULL", [lead.id])).rows[0].count;
    const second = (await db.query("SELECT count(*)::int AS count FROM crm.lead_phone_numbers WHERE lead_id=$1 AND normalized_e164='+923001234567' AND deleted_at IS NULL", [otherLead.id])).rows[0].count;
    assert.equal(first, 1);
    assert.equal(second, 1);
  });

  await t.test('active duplicates and a second primary are rejected within one Lead', async () => {
    await assert.rejects(
      db.query(`INSERT INTO crm.lead_phone_numbers
        (lead_id,raw_number,normalized_e164,label,is_primary)
        VALUES ($1,'+92 300 1234567','+923001234567','Duplicate',false)`, [lead.id]),
      /unique|duplicate/i
    );
    await assert.rejects(
      db.query(`INSERT INTO crm.lead_phone_numbers
        (lead_id,raw_number,normalized_e164,label,is_primary)
        VALUES ($1,'+92 311 7654321','+923117654321','Second primary',true)`, [lead.id]),
      /unique|duplicate/i
    );
  });

  await t.test('soft deletion permits re-adding the same number without losing history', async () => {
    const original = (await db.query("SELECT id FROM crm.lead_phone_numbers WHERE lead_id=$1 AND normalized_e164='+966509876543' AND deleted_at IS NULL", [lead.id])).rows[0];
    await db.query('UPDATE crm.lead_phone_numbers SET deleted_at=now() WHERE id=$1', [original.id]);
    await db.query(`INSERT INTO crm.lead_phone_numbers
      (lead_id,raw_number,normalized_e164,country_code,label,is_primary,sort_order)
      VALUES ($1,'+966 50 987 6543','+966509876543','SA','Saudi replacement',false,4)`, [lead.id]);
    const rows = (await db.query("SELECT deleted_at FROM crm.lead_phone_numbers WHERE lead_id=$1 AND normalized_e164='+966509876543' ORDER BY created_at", [lead.id])).rows;
    assert.equal(rows.length, 2);
    assert.ok(rows.some(row => row.deleted_at));
    assert.ok(rows.some(row => !row.deleted_at));
  });

  await t.test('legacy and metadata updates synchronize additively after migration', async () => {
    await db.query("UPDATE crm.leads SET phone='+974 5512 3456' WHERE id=$1", [lead.id]);
    await db.query(`UPDATE crm.customers SET metadata=jsonb_set(metadata,'{phone_numbers}',
      (metadata->'phone_numbers') || $2::jsonb,true) WHERE id=$1`, [customer.id, JSON.stringify([{ number: '+90 532 123 4567', label: 'Turkey office' }])]);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM crm.lead_phone_numbers WHERE lead_id=$1 AND normalized_e164='+97455123456' AND deleted_at IS NULL", [lead.id])).rows[0].count, 1);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM crm.lead_phone_numbers WHERE lead_id=$1 AND normalized_e164='+905321234567' AND deleted_at IS NULL", [lead.id])).rows[0].count, 1);
  });

  await t.test('all required indexes are installed', async () => {
    const names = (await db.query("SELECT indexname FROM pg_indexes WHERE schemaname='crm' AND tablename='lead_phone_numbers'")).rows.map(row => row.indexname);
    for (const name of [
      'uq_lead_phone_numbers_active_identity',
      'uq_lead_phone_numbers_active_primary',
      'idx_lead_phone_numbers_lead_order',
      'idx_lead_phone_numbers_normalized',
      'idx_lead_phone_numbers_country',
      'idx_lead_phone_numbers_whatsapp'
    ]) assert.ok(names.includes(name), name);
  });

  await t.test('a non-empty active collection always has exactly one primary', async () => {
    const [manualLead] = (await db.query(`INSERT INTO crm.leads
      (workspace_id,legacy_id,full_name,metadata)
      VALUES ($1,'manual-phone-owner','Manual phone owner','{}'::jsonb) RETURNING id`, [workspace.id])).rows;
    await db.query(`INSERT INTO crm.lead_phone_numbers
      (lead_id,raw_number,normalized_e164,label,is_primary,sort_order)
      VALUES ($1,'+92 333 1112233','+923331112233','First',false,1)`, [manualLead.id]);
    let active = (await db.query('SELECT id,is_primary FROM crm.lead_phone_numbers WHERE lead_id=$1 AND deleted_at IS NULL', [manualLead.id])).rows;
    assert.equal(active.length, 1);
    assert.equal(active[0].is_primary, true, 'the first active number is elected automatically');

    await db.query(`INSERT INTO crm.lead_phone_numbers
      (lead_id,raw_number,normalized_e164,label,is_primary,sort_order)
      VALUES ($1,'+92 334 1112233','+923341112233','Second',false,2)`, [manualLead.id]);
    const formerPrimary = (await db.query('SELECT id FROM crm.lead_phone_numbers WHERE lead_id=$1 AND is_primary AND deleted_at IS NULL', [manualLead.id])).rows[0];
    await db.query('UPDATE crm.lead_phone_numbers SET deleted_at=now() WHERE id=$1', [formerPrimary.id]);
    active = (await db.query('SELECT id,is_primary FROM crm.lead_phone_numbers WHERE lead_id=$1 AND deleted_at IS NULL', [manualLead.id])).rows;
    assert.equal(active.length, 1);
    assert.equal(active[0].is_primary, true, 'soft deleting the primary elects the remaining active number');

    await db.query('UPDATE crm.lead_phone_numbers SET is_primary=false WHERE id=$1', [active[0].id]);
    assert.equal((await db.query('SELECT is_primary FROM crm.lead_phone_numbers WHERE id=$1', [active[0].id])).rows[0].is_primary, true);
  });

  await t.test('rerunning 045 is idempotent', async () => {
    const before = (await db.query('SELECT count(*)::int AS count FROM crm.lead_phone_numbers')).rows[0].count;
    await db.exec(migration);
    const after = (await db.query('SELECT count(*)::int AS count FROM crm.lead_phone_numbers')).rows[0].count;
    assert.equal(after, before);
    const duplicateGroups = (await db.query(`SELECT lead_id,identity_key,count(*)::int AS count
      FROM crm.lead_phone_numbers WHERE deleted_at IS NULL
      GROUP BY lead_id,identity_key HAVING count(*) > 1`)).rows;
    assert.deepEqual(duplicateGroups, []);
    const primaryGroups = (await db.query(`SELECT lead_id,count(*) FILTER (WHERE is_primary)::int AS primary_count
      FROM crm.lead_phone_numbers WHERE deleted_at IS NULL GROUP BY lead_id`)).rows;
    assert.ok(primaryGroups.every(row => row.primary_count === 1));
  });
});
