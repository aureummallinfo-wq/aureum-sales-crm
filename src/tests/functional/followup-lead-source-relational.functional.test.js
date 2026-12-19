const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');

const migration = file => fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');

test('relational source context uses the linked Meta snapshot and redacts its sensitive payload', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '004_crm_integration_metadata.sql', '012_opportunity_closure.sql', '015_meta_crm_feedback.sql', '023_lead_received_at.sql', '027_meta_lead_staging.sql', '028_meta_lead_attribution.sql', '029_meta_lead_final_fields.sql', '038_meta_duplicate_phone_quality.sql', '045_lead_multi_phone_storage.sql']) await db.exec(migration(file));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Lead source context','lead-source-context') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'sales','Sales') RETURNING id", [workspace.id]);
  const [agent] = await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'agent','agent@example.test','Agent','fixture','sales_agent',$2) RETURNING id", [workspace.id, team.id]);
  await sql.query("INSERT INTO crm.lead_statuses(workspace_id,legacy_id,name,slug) VALUES($1,'new','New','new')", [workspace.id]);
  const [source] = await sql.query("INSERT INTO crm.lead_sources(workspace_id,name,slug,is_default) VALUES($1,'Facebook','facebook',true) RETURNING id", [workspace.id]);
  const staging = await repository.createMetaLeadStaging(workspace.id, { external_lead_id: 'meta-source-001', idempotency_key: 'meta-source-001', form_name: 'Aureum investor form', campaign_name: 'December campaign', full_name: 'Source Buyer', phone: '+92 333 4759153', email: 'source@example.test', city: 'Lahore', interested_in: '2 Bed Apartment', residential_budget: 'PKR 22M', purchase_timeline: 'Within 30 days', field_data: [{ name: 'whatsapp_number', values: ['+923334759153'] }], access_token: 'must-not-leave-the-server' });
  const [leadStatus] = await sql.query("SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New'", [workspace.id]);
  const [lead] = await sql.query(`INSERT INTO crm.leads(workspace_id,legacy_id,full_name,phone,email,source_id,status_id,assigned_agent_id,assigned_team_id,external_source,external_lead_id,metadata) VALUES($1,'lead-source-001','Source Buyer','+923334759153','source@example.test',$2,$3,$4,$5,'meta',$6,$7::jsonb) RETURNING id`, [workspace.id, source.id, leadStatus.id, agent.id, team.id, staging.external_lead_id, JSON.stringify({ meta_staging_id: staging.id, external_lead_id: staging.external_lead_id, meta_attribution: { staging_id: staging.id, campaign_name: 'December campaign' }, meta_raw_payload: { phone: '+923334759153', access_token: 'must-not-leave-the-server' } })]);
  const [customer] = await sql.query(`INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,phone,email,assigned_agent_id,assigned_team_id,customer_status) VALUES($1,'customer-source-001',$2,'Source Buyer','+923334759153','source@example.test',$3,$4,'New') RETURNING id`, [workspace.id, lead.id, agent.id, team.id]);
  const [followUp] = await sql.query(`INSERT INTO crm.follow_ups(workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,status) VALUES($1,'followup-source-001',$2,$3,$4,$5,'Call','2099-01-01T10:00:00+05:00','Pending') RETURNING legacy_id`, [workspace.id, lead.id, customer.id, agent.id, team.id]);

  const context = await repository.getFollowUpLeadSourceContext(workspace.id, await repository.getFollowUp(workspace.id, followUp.legacy_id));
  assert.equal(context.origin, 'meta');
  assert.equal(context.origin_label, 'Meta - Lead Ads');
  assert.equal(context.lead_and_contact.meta_lead_id, 'meta-source-001');
  assert.equal(context.qualification.interested_in, '2 Bed Apartment');
  assert.equal(context.attribution.campaign_name, 'December campaign');
  assert.equal(context.data_quality.phone_validation_status, 'valid');
  assert.equal(context.original_payload.access_token, '[redacted]');
  assert.equal(context.original_payload.phone, '*** *** 9153');
  assert.equal(context.original_payload.field_data[0].values[0], '*** *** 9153');
});
