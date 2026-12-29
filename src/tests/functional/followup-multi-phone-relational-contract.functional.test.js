const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');

test('Lead, Client, phone storage, and Follow-up projection share one canonical contact set', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8');
  await db.exec(migration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(migration('003_workspace_settings.sql'));
  await db.exec(migration('012_opportunity_closure.sql'));
  await db.exec(migration('014_edit_saved_notes.sql'));
  await db.exec(migration('016_closed_won_followup_lifecycle.sql'));
  await db.exec(migration('040_merge_closed_lost_into_not_interested.sql'));
  await db.exec(migration('043_followup_task_centre_v2.sql'));
  await db.exec(migration('045_lead_multi_phone_storage.sql'));

  const sql = {
    query: async (text, params) => (await db.query(text, params)).rows,
    // Exercise the same explicit transaction path used by production's pg Pool.
    pool: {
      connect: async () => ({
        query: (text, params) => db.query(text, params),
        release() {}
      })
    }
  };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Phone contract','phone-contract') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  await sql.query(`INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id)
    VALUES ($1,'agent','agent@example.test','Agent','test','sales_agent',$2)`, [workspace.id, team.id]);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team', full_name: 'Agent' };
  const api = createRelationalApi({
    repository,
    workspaceId: workspace.id,
    json: (res, status, body) => { Object.assign(res, { status, body }); return true; },
    readBody: async req => req.body,
    safeText: value => String(value ?? '').trim(),
    validateEmail: () => true,
    validatePhone: value => /\d/.test(String(value || '')),
    leadView: row => row,
    customerView: row => row,
    followUpView: row => row
  });
  const patchLead = async body => {
    const response = {};
    await api.handle(
      { method: 'PATCH', body },
      response,
      new URL(`http://crm.test/api/leads/${created.id}`),
      actor
    );
    return response;
  };

  const created = await repository.createLead({
    workspaceId: workspace.id,
    actor,
    lead: {
      full_name: 'Multi Phone Customer',
      status: 'New',
      lead_source: 'Manual Entry',
      assigned_agent_id: 'agent',
      assigned_team_id: 'team',
      city: 'LHR',
      phone_numbers: [
        { number: '0300 1234567', label: 'Primary', is_primary: true },
        { number: '+44 7911 123456', label: 'UK WhatsApp', country_code: 'GB', is_whatsapp: true }
      ]
    }
  });

  assert.equal(created.phone, '0300 1234567');
  assert.equal(created.whatsapp_number, '+44 7911 123456');
  assert.equal(created.city, 'Lahore');
  assert.deepEqual(created.phone_numbers.map(entry => entry.normalized_number), ['+923001234567', '+447911123456']);

  const customer = await repository.convertLeadToCustomer(workspace.id, created.id, actor);
  assert.deepEqual(customer.phone_numbers.map(entry => entry.normalized_number), ['+923001234567', '+447911123456']);

  const followUp = await repository.createFollowUp(workspace.id, actor, {
    lead_id: created.id,
    customer_id: customer.id,
    follow_up_type: 'Call',
    due_date: '2099-12-20',
    due_time: '11:00',
    notes: 'Verify every number is available to the salesperson.'
  });
  assert.deepEqual(followUp.phone_numbers.map(entry => entry.normalized_number), ['+923001234567', '+447911123456']);
  assert.equal(followUp.city, 'Lahore');

  const initiallyStored = await sql.query(`SELECT raw_number,normalized_e164,is_primary,is_whatsapp
    FROM crm.lead_phone_numbers
    WHERE lead_id=(SELECT id FROM crm.leads WHERE workspace_id=$1 AND legacy_id=$2) AND deleted_at IS NULL
    ORDER BY is_primary DESC,sort_order,id`, [workspace.id, created.id]);
  assert.deepEqual(initiallyStored.map(row => row.normalized_e164), ['+923001234567', '+447911123456']);
  assert.equal(initiallyStored.filter(row => row.is_primary).length, 1);
  assert.equal(initiallyStored.filter(row => row.is_whatsapp).length, 1);

  const updated = await repository.updateLead(workspace.id, created.id, actor, {
    city: 'RWP',
    phone_numbers: [
      { number: '+92 311 1111111', label: 'Primary', is_primary: true },
      { number: '+44 7911 123456', label: 'UK WhatsApp', country_code: 'GB', is_whatsapp: true }
    ]
  });
  assert.equal(updated.phone, '+92 311 1111111');
  assert.equal(updated.city, 'Rawalpindi');
  assert.deepEqual(updated.phone_numbers.map(entry => entry.normalized_number), ['+923111111111', '+447911123456']);

  const updatedCustomer = await repository.getCustomer(workspace.id, customer.id);
  const updatedFollowUp = await repository.getFollowUp(workspace.id, followUp.id);
  for (const record of [updatedCustomer, updatedFollowUp]) {
    assert.equal(record.city, 'Rawalpindi');
    assert.deepEqual(record.phone_numbers.map(entry => entry.normalized_number), ['+923111111111', '+447911123456']);
  }

  const storedAfterReplacement = await sql.query(`SELECT normalized_e164,is_primary,is_whatsapp
    FROM crm.lead_phone_numbers
    WHERE lead_id=(SELECT id FROM crm.leads WHERE workspace_id=$1 AND legacy_id=$2) AND deleted_at IS NULL
    ORDER BY is_primary DESC,sort_order,id`, [workspace.id, created.id]);
  assert.deepEqual(
    storedAfterReplacement.map(row => row.normalized_e164),
    ['+923111111111', '+447911123456'],
    'the canonical table must replace removed contacts instead of retaining a stale active number'
  );
  assert.equal(storedAfterReplacement.filter(row => row.is_primary).length, 1);

  await repository.updateLead(workspace.id, created.id, actor, {
    phone_numbers: [
      { number: '+44 7911 123456', label: 'UK primary', country_code: 'GB', is_primary: true },
      { number: '+92 311 1111111', label: 'Pakistan WhatsApp', country_code: 'PK', is_whatsapp: true }
    ]
  });
  const rolesAfterPromotion = await sql.query(`SELECT normalized_e164,country_code,label,is_primary,is_whatsapp,sort_order
    FROM crm.lead_phone_numbers
    WHERE lead_id=(SELECT id FROM crm.leads WHERE workspace_id=$1 AND legacy_id=$2) AND deleted_at IS NULL
    ORDER BY sort_order,id`, [workspace.id, created.id]);
  assert.deepEqual(rolesAfterPromotion, [
    { normalized_e164: '+447911123456', country_code: 'GB', label: 'UK primary', is_primary: true, is_whatsapp: false, sort_order: 0 },
    { normalized_e164: '+923111111111', country_code: 'PK', label: 'Pakistan WhatsApp', is_primary: false, is_whatsapp: true, sort_order: 1 }
  ], 'existing contacts must support authoritative primary, WhatsApp, label, country, and order changes');

  const clearedResponse = await patchLead({
    phone_numbers: [
      { number: '+44 7911 123456', label: 'UK primary', country_code: 'GB', is_primary: true },
      { number: '+92 311 1111111', label: 'Pakistan alternate', country_code: 'PK' }
    ]
  });
  assert.equal(clearedResponse.status, 200);
  const withoutWhatsapp = clearedResponse.body.data;
  assert.equal(withoutWhatsapp.whatsapp_number, null);
  const rolesWithoutWhatsapp = await sql.query(`SELECT is_whatsapp
    FROM crm.lead_phone_numbers
    WHERE lead_id=(SELECT id FROM crm.leads WHERE workspace_id=$1 AND legacy_id=$2) AND deleted_at IS NULL`, [workspace.id, created.id]);
  assert.equal(rolesWithoutWhatsapp.some(row => row.is_whatsapp), false, 'an explicit collection must be able to clear the WhatsApp role');

  for (const [phoneNumbers, message] of [
    [[{ number: '0300' }], /incomplete|valid phone/i],
    [Array.from({ length: 6 }, (_, index) => ({ number: `+9232211112${20 + index}` })), /no more than 5/i],
    ['not-an-array', /list/i],
    [[], /at least one/i]
  ]) {
    const rejected = await patchLead({ phone_numbers: phoneNumbers });
    assert.equal(rejected.status, 422);
    assert.match(rejected.body.error, message);
  }
  assert.equal((await repository.getLead(workspace.id, created.id)).phone, '+44 7911 123456', 'invalid collections must not mutate the Lead');

  const [leadRow] = await sql.query('SELECT id FROM crm.leads WHERE workspace_id=$1 AND legacy_id=$2', [workspace.id, created.id]);
  await sql.query(`INSERT INTO crm.lead_phone_numbers
    (lead_id,raw_number,normalized_e164,country_code,label,is_whatsapp,is_primary,sort_order,source)
    VALUES ($1,'+971 55 777 8899','+971557778899','AE','UAE alternate',false,false,2,'contract_test')`, [leadRow.id]);

  const searchedLeads = await repository.listLeads({
    workspaceId: workspace.id,
    user: actor,
    search: '557778899'
  });
  const searchedCustomers = await repository.listCustomers({
    workspaceId: workspace.id,
    user: actor,
    search: '557778899'
  });
  const searchedFollowUps = await repository.listFollowUps({
    workspaceId: workspace.id,
    user: actor,
    search: '557778899',
    notify: false
  });
  assert.equal(searchedLeads.some(record => record.id === created.id), true, 'Lead search must include a canonical alternate phone');
  assert.equal(searchedCustomers.some(record => record.id === customer.id), true, 'Client search must include a canonical alternate phone');
  assert.equal(searchedFollowUps.some(record => record.id === followUp.id), true, 'Follow-up search must include a canonical alternate phone');

  const duplicate = await repository.findLeadDuplicate(workspace.id, { phone: '00971 55 777 8899' });
  assert.equal(duplicate?.id, created.id, 'duplicate matching must include every active canonical phone');
  const existingContact = await repository.findExistingContact(workspace.id, { phone: '+971557778899' });
  assert.equal(existingContact?.customer?.id, customer.id, 'contact lookup must include every active canonical phone');

  const beforeFailedLead = await repository.getLead(workspace.id, created.id);
  const beforeFailedCustomer = await repository.getCustomer(workspace.id, customer.id);
  assert.equal(beforeFailedLead.status, 'Contacted', 'the saved follow-up has already removed New');
  assert.equal(beforeFailedCustomer.customer_status, 'Contacted');

  await db.exec(`
    CREATE FUNCTION crm.fail_combined_contact_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.phone = '+971 50 111 1222' THEN
        RAISE EXCEPTION 'injected combined contact failure';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fail_combined_contact_update
      BEFORE UPDATE ON crm.customers
      FOR EACH ROW EXECUTE FUNCTION crm.fail_combined_contact_update();
  `);
  await assert.rejects(
    repository.updateLead(workspace.id, created.id, actor, {
      status: 'Not Interested',
      city: 'KHI',
      phone_numbers: [
        { number: '+971 50 111 1222', label: 'UAE primary', country_code: 'AE', is_primary: true },
        { number: '+44 7911 123456', label: 'UK alternate', country_code: 'GB' }
      ]
    }),
    /injected combined contact failure/
  );
  const rolledBackLead = await repository.getLead(workspace.id, created.id);
  const rolledBackCustomer = await repository.getCustomer(workspace.id, customer.id);
  assert.equal(rolledBackLead.status, beforeFailedLead.status, 'a failed paired contact update must roll back the status transition');
  assert.equal(rolledBackCustomer.customer_status, beforeFailedCustomer.customer_status);
  assert.equal(rolledBackLead.phone, '+44 7911 123456');
  assert.equal(rolledBackCustomer.phone, '+44 7911 123456');
  assert.equal(
    (await sql.query(`SELECT count(*)::int AS count FROM crm.lead_phone_numbers
      WHERE lead_id=(SELECT id FROM crm.leads WHERE workspace_id=$1 AND legacy_id=$2)
        AND normalized_e164='+971501111222' AND deleted_at IS NULL`, [workspace.id, created.id]))[0].count,
    0,
    'a failed paired update must not leak a canonical phone row'
  );
  await db.exec('DROP TRIGGER fail_combined_contact_update ON crm.customers; DROP FUNCTION crm.fail_combined_contact_update();');

  const closedCustomer = await repository.updateCustomer(workspace.id, customer.id, actor, {
    customer_status: 'Not Interested',
    city: 'KHI',
    phone_numbers: [
      { number: '+92 322 1111222', label: 'Pakistan primary', country_code: 'PK', is_primary: true },
      { number: '+44 7911 123456', label: 'UK alternate', country_code: 'GB' }
    ]
  });
  const closedLead = await repository.getLead(workspace.id, created.id);
  assert.equal(closedLead.status, 'Not Interested');
  assert.equal(closedCustomer.customer_status, 'Not Interested');
  assert.equal(closedLead.phone, '+92 322 1111222');
  assert.equal(closedCustomer.phone, '+92 322 1111222');
  assert.equal(closedLead.city, 'Karachi');
  assert.equal(closedCustomer.city, 'Karachi');
  assert.equal(closedLead.whatsapp_number, null);
  assert.equal(closedCustomer.whatsapp_number, null);
});
