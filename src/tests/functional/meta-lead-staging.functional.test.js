const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');

const migration = file => fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');

test('Meta leads can be reviewed in staging and promoted idempotently into the CRM', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '004_crm_integration_metadata.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '015_meta_crm_feedback.sql', '023_lead_received_at.sql', '027_meta_lead_staging.sql', '028_meta_lead_attribution.sql', '029_meta_lead_final_fields.sql', '038_meta_duplicate_phone_quality.sql', '045_lead_multi_phone_storage.sql']) await db.exec(migration(file));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repo = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Meta staging test','meta-staging') RETURNING id");
  await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key) VALUES($1,'admin','admin@example.test','Admin','fixture-only','super_admin')", [workspace.id]);
  const actor = { id: 'admin', role: 'super_admin', full_name: 'Admin' };

  const first = await repo.createMetaLeadStaging(workspace.id, {
    external_lead_id: 'meta-987654321',
    idempotency_key: 'meta-987654321',
    form_id: 'form-123',
    form_name: 'Aureum Mall Lahore',
    platform: 'fb',
    full_name: 'Staging Buyer',
    phone: '+92 300 1234567',
    email: 'buyer@example.test',
    city: 'Lahore',
    interested_in: '2 Bed Apartment',
    created_time: '2026-11-23T10:00:00+05:00'
  });
  assert.equal(first.review_status, 'Pending review');
  assert.equal(first.feedback_status, 'Not queued');
  assert.equal(first.external_lead_id, 'meta-987654321');
  assert.equal(first.source_channel, 'meta_lead_ads');
  assert.equal(first.ingested_via, 'zapier');
  assert.equal(first.normalized_phone, '+923001234567');
  assert.equal(first.phone_validation_status, 'valid');
  assert.equal(first.duplicate_status, 'Unique');

  const pending = await repo.listMetaLeadStaging(workspace.id, { status: 'Pending review' });
  assert.equal(pending.length, 1);
  const bySource = await repo.listMetaLeadStaging(workspace.id, { source: 'meta_lead_ads' });
  assert.equal(bySource.length, 1);
  const bySearch = await repo.listMetaLeadStaging(workspace.id, { search: 'Staging Buyer' });
  assert.equal(bySearch.length, 1);
  const byInterest = await repo.listMetaLeadStaging(workspace.id, { interest: '2 Bed' });
  assert.equal(byInterest.length, 1);
  const byDate = await repo.listMetaLeadStaging(workspace.id, { dateFrom: '2026-11-23', dateTo: '2026-11-23' });
  assert.equal(byDate.length, 1);
  const stagingSummary = await repo.getMetaLeadStagingSummary(workspace.id);
  assert.deepEqual(
    {
      total: stagingSummary.total,
      pendingReview: stagingSummary.pendingReview,
      sentToCrm: stagingSummary.sentToCrm,
      readyForMeta: stagingSummary.readyForMeta,
    },
    { total: 1, pendingReview: 1, sentToCrm: 0, readyForMeta: 0 },
  );
  assert.ok(!Number.isNaN(Date.parse(stagingSummary.updatedAt)));
  assert.equal(stagingSummary.version, `1:${stagingSummary.updatedAt}`);
  assert.deepEqual(pending[0].raw_payload, {});

  const retry = await repo.createMetaLeadStaging(workspace.id, { external_lead_id: 'meta-987654321', idempotency_key: 'meta-987654321', full_name: 'Staging Buyer Updated' });
  assert.equal(retry.id, first.id);
  assert.equal(retry.review_status, 'Pending review');
  await assert.rejects(() => repo.promoteMetaLeadStaging(workspace.id, first.id, actor), /choose an outcome/);

  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team-bulk','Bulk Team') RETURNING id", [workspace.id]);
  await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'bulk-agent','bulk-agent@example.test','Bulk Agent','fixture-only','sales_agent',$2)", [workspace.id, team.id]);
  const bulkPending = await repo.createMetaLeadStaging(workspace.id, {
    external_lead_id: 'meta-bulk-pending-1',
    idempotency_key: 'meta-bulk-pending-1',
    form_name: 'Bulk Intake Form',
    full_name: 'Bulk Pending Buyer',
    phone: '+92 300 9876543',
    email: 'bulk-pending@example.test',
    interested_in: 'Studio',
    created_time: '2026-11-25T10:00:00+05:00'
  });
  const bulkPromoted = await repo.promoteMetaLeadStaging(workspace.id, bulkPending.id, actor, { bulk_approve: true, assigned_agent_id: 'bulk-agent', outcome: 'New' });
  assert.equal(bulkPromoted.review_status, 'Sent to CRM');
  const metaOriginLeads = await repo.listLeads({ workspaceId: workspace.id, user: actor, origin: 'meta' });
  assert.ok(metaOriginLeads.some(lead => lead.external_lead_id === 'meta-bulk-pending-1' && lead.lead_origin === 'meta' && lead.lead_origin_label === 'Meta Lead Ads'));
  const pendingActionLead = metaOriginLeads.find(lead => lead.external_lead_id === 'meta-bulk-pending-1');
  assert.equal(pendingActionLead.status, 'New', 'import and assignment alone do not count as saved work');
  assert.equal(pendingActionLead.needs_action, true);
  assert.equal(pendingActionLead.assignment_source, 'meta_intake');
  assert.ok(pendingActionLead.needs_action_since);
  const needsAction = await repo.listLeads({ workspaceId: workspace.id, user: actor, assignment: 'needs-action' });
  assert.ok(needsAction.some(lead => lead.id === pendingActionLead.id));

  await repo.addLeadActivity(workspace.id, pendingActionLead.id, actor, 'Manager reviewed', 'Manager inspected the Meta lead.');
  assert.equal((await repo.getLead(workspace.id, pendingActionLead.id)).needs_action, true, 'manager activity must not clear an advisor action queue');
  const assignedActor = { id: 'bulk-agent', role: 'sales_agent', team_id: 'team-bulk', full_name: 'Bulk Agent' };
  await repo.addLeadActivity(workspace.id, pendingActionLead.id, assignedActor, 'Call initiated', 'Assigned advisor started the first call.');
  const actionedLead = await repo.getLead(workspace.id, pendingActionLead.id);
  assert.equal(actionedLead.needs_action, false);
  assert.ok(actionedLead.first_action_at);
  assert.ok(!(await repo.listLeads({ workspaceId: workspace.id, user: assignedActor, assignment: 'needs-action' })).some(lead => lead.id === pendingActionLead.id));
  const [bulkLead] = await sql.query("SELECT u.legacy_id AS assigned_agent, s.name AS status FROM crm.leads l LEFT JOIN crm.users u ON u.id=l.assigned_agent_id LEFT JOIN crm.lead_statuses s ON s.id=l.status_id WHERE l.id=$1", [bulkPromoted.crm_lead_id]);
  assert.deepEqual(bulkLead, { assigned_agent: 'bulk-agent', status: 'Contacted' });
  await sql.query("UPDATE crm.leads SET metadata=jsonb_build_object('tags',jsonb_build_array('Contacted','Hot')) WHERE id=$1", [bulkPromoted.crm_lead_id]);
  const reconciled = await repo.getMetaLeadStaging(workspace.id, bulkPending.id);
  assert.equal(reconciled.crm_assigned_agent, 'Bulk Agent');
  assert.equal(reconciled.crm_assigned_team, 'Bulk Team');
  assert.equal(reconciled.crm_status, 'Contacted');
  assert.equal(reconciled.crm_priority, 'Medium');
  assert.deepEqual(reconciled.crm_tags, ['Contacted', 'Hot']);
  const reconciledList = await repo.listMetaLeadStaging(workspace.id, { status: 'Sent to CRM' });
  assert.ok(reconciledList.some(item => item.id === bulkPending.id && item.crm_assigned_agent === 'Bulk Agent' && item.crm_status === 'Contacted'));

  const reviewed = await repo.updateMetaLeadStaging(workspace.id, first.id, actor, { review_status: 'Reviewed', outcome: 'Qualified', review_notes: 'Verified by sales manager', feedback_status: 'Ready for Meta' });
  assert.equal(reviewed.review_status, 'Reviewed');
  assert.equal(reviewed.outcome, 'Qualified');

  const promoted = await repo.promoteMetaLeadStaging(workspace.id, first.id, actor);
  assert.equal(promoted.review_status, 'Sent to CRM');
  assert.ok(promoted.crm_lead_id);
  const [lead] = await sql.query('SELECT l.external_source,l.external_lead_id,l.full_name,s.name AS status FROM crm.leads l LEFT JOIN crm.lead_statuses s ON s.id=l.status_id WHERE l.id=$1', [promoted.crm_lead_id]);
  assert.deepEqual(lead, { external_source: 'meta', external_lead_id: 'meta-987654321', full_name: 'Staging Buyer', status: 'Qualified' });

  const secondPromotion = await repo.promoteMetaLeadStaging(workspace.id, first.id, actor);
  assert.equal(secondPromotion.crm_lead_id, promoted.crm_lead_id);
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM crm.leads WHERE external_lead_id='meta-987654321'"))[0].n, 1);

  const manual = await repo.createLead({ workspaceId: workspace.id, actor, lead: {
    full_name: 'Existing Manual Buyer',
    phone: '03001112222',
    email: 'manual@example.test',
    interested_in: '1 Bed Apartment',
    lead_source: 'Manual Entry',
    status: 'New'
  } });
  const matchedStaging = await repo.createMetaLeadStaging(workspace.id, {
    external_lead_id: 'meta-manual-match-1',
    form_id: 'form-manual-match',
    form_name: 'Aureum Mall Local',
    campaign_id: 'campaign-1',
    campaign_name: 'Local campaign',
    full_name: 'Existing Manual Buyer',
    phone: '+92 300 1112222',
    email: 'different-email@example.test',
    created_time: '2026-11-24T10:00:00+05:00'
  });
  assert.equal(matchedStaging.duplicate_status, 'Duplicate');
  assert.equal(matchedStaging.duplicate_review_status, 'Pending review');
  assert.equal(matchedStaging.duplicate_match_lead_id, manual.id);
  await repo.updateMetaLeadStaging(workspace.id, matchedStaging.id, actor, { review_status: 'Reviewed', outcome: 'Qualified' });
  await assert.rejects(() => repo.promoteMetaLeadStaging(workspace.id, matchedStaging.id, actor), /duplicate warning/);
  await repo.updateMetaLeadStaging(workspace.id, matchedStaging.id, actor, { duplicate_review_status: 'Confirmed duplicate' });
  const matchedPromotion = await repo.promoteMetaLeadStaging(workspace.id, matchedStaging.id, actor);
  const [manualRow] = await sql.query('SELECT id FROM crm.leads WHERE legacy_id=$1', [manual.id]);
  assert.equal(matchedPromotion.crm_lead_id, manualRow.id, 'matching should link the existing manual lead');
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM crm.leads WHERE phone='03001112222'"))[0].n, 1, 'matching must not create a second CRM lead');
  const [matchedLead] = await sql.query("SELECT metadata->'meta_attribution' AS meta_attribution FROM crm.leads WHERE legacy_id=$1", [manual.id]);
  assert.equal(matchedLead.meta_attribution.match_method, 'phone');
  assert.equal(matchedLead.meta_attribution.reconciliation_status, 'linked_existing');
  assert.equal(matchedLead.meta_attribution.form_name, 'Aureum Mall Local');

  const pendingDuplicate = await repo.createMetaLeadStaging(workspace.id, {
    external_lead_id: 'meta-pending-delete-1',
    idempotency_key: 'meta-pending-delete-1',
    full_name: 'Existing Manual Buyer',
    phone: '+92 300 1112222',
    email: 'pending-duplicate@example.test'
  });
  const confirmedDuplicate = await repo.createMetaLeadStaging(workspace.id, {
    external_lead_id: 'meta-confirmed-delete-1',
    idempotency_key: 'meta-confirmed-delete-1',
    full_name: 'Existing Manual Buyer',
    phone: '+92 300 1112222',
    email: 'confirmed-duplicate@example.test'
  });
  await repo.updateMetaLeadStaging(workspace.id, confirmedDuplicate.id, actor, { review_status: 'Reviewed', duplicate_review_status: 'Confirmed duplicate' });
  const deleteResult = await repo.bulkDeleteMetaLeadStaging(workspace.id, [pendingDuplicate.id, confirmedDuplicate.id, matchedStaging.id], actor);
  assert.deepEqual(deleteResult.deleted, [confirmedDuplicate.id]);
  assert.ok(deleteResult.skipped.includes(pendingDuplicate.id));
  assert.ok(deleteResult.skipped.includes(matchedStaging.id));
  assert.equal(await repo.getMetaLeadStaging(workspace.id, confirmedDuplicate.id), null);
  assert.ok(await repo.getMetaLeadStaging(workspace.id, pendingDuplicate.id));
  assert.ok(await repo.getMetaLeadStaging(workspace.id, matchedStaging.id));

  const overseasLead = await repo.createLead({ workspaceId: workspace.id, actor, lead: {
    full_name: 'Overseas Buyer',
    phone: '+971 50 123 4567',
    email: 'overseas@example.test',
    interested_in: 'Studio',
    lead_source: 'Manual Entry',
    status: 'New'
  } });
  const overseasStaging = await repo.createMetaLeadStaging(workspace.id, {
    external_lead_id: 'meta-overseas-match-1',
    idempotency_key: 'meta-overseas-match-1',
    full_name: 'Overseas Buyer',
    phone: '00971 50 123 4567',
    email: 'another-overseas@example.test'
  });
  assert.equal(overseasStaging.normalized_phone, '+971501234567');
  assert.equal(overseasStaging.duplicate_status, 'Duplicate');
  assert.equal(overseasStaging.duplicate_match_lead_id, overseasLead.id);

  const alternatePhoneLead = await repo.createLead({ workspaceId: workspace.id, actor, lead: {
    full_name: 'Alternate Phone Buyer',
    email: 'alternate-phone@example.test',
    lead_source: 'Manual Entry',
    status: 'New',
    phone_numbers: [
      { number: '+92 300 2223344', label: 'Primary', is_primary: true },
      { number: '+971 55 444 3322', label: 'UAE alternate' }
    ]
  } });
  const alternatePhoneStaging = await repo.createMetaLeadStaging(workspace.id, {
    external_lead_id: 'meta-alternate-phone-match-1',
    idempotency_key: 'meta-alternate-phone-match-1',
    full_name: 'Alternate Phone Buyer',
    phone: '00971 55 444 3322',
    email: 'different-alternate@example.test'
  });
  assert.equal(alternatePhoneStaging.duplicate_status, 'Duplicate');
  assert.equal(alternatePhoneStaging.duplicate_match_lead_id, alternatePhoneLead.id, 'Meta Intake duplicate detection must match an active alternate number');

  const invalidPhone = await repo.createMetaLeadStaging(workspace.id, {
    external_lead_id: 'meta-invalid-phone-1',
    idempotency_key: 'meta-invalid-phone-1',
    full_name: 'Invalid Number Buyer',
    phone: '+92 300 1234567899',
    email: 'invalid-number@example.test'
  });
  assert.equal(invalidPhone.phone_validation_status, 'too_long');
  assert.equal(invalidPhone.normalized_phone, null);
  await assert.rejects(() => repo.promoteMetaLeadStaging(workspace.id, invalidPhone.id, actor, { bulk_approve: true, outcome: 'New' }), /Correct the invalid phone number/);
  const phoneIssues = await repo.listMetaLeadStaging(workspace.id, { quality: 'invalid_phone' });
  assert.ok(phoneIssues.some(item => item.id === invalidPhone.id));
});
