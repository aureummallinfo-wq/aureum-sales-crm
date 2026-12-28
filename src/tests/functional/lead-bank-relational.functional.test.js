const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { prepareLeadBankImport } = require('../../../backend/lead-bank-domain');

const root = path.join(__dirname, '../../..');

function pgliteSql(db) {
  const sql = {
    query: async (text, values = []) => (await db.query(text, values)).rows
  };
  sql.pool = {
    connect: async () => ({
      query: (text, values = []) => db.query(text, values),
      release() {}
    })
  };
  return sql;
}

async function loadCurrentSchema(db) {
  const directory = path.join(root, 'db/migrations');
  const files = fs.readdirSync(directory)
    .filter(name => /^\d{3}_[\w-]+\.sql$/.test(name) && name.slice(0, 3) >= '002' && name.slice(0, 3) <= '047')
    .sort();

  let workspace;
  for (const file of files) {
    let sql = fs.readFileSync(path.join(directory, file), 'utf8');
    if (file === '002_production_crm_schema.sql') {
      sql = sql.replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
      await db.exec(sql);
      workspace = (await db.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Lead Bank test','lead-bank-test') RETURNING id")).rows[0];
      for (const [name, slug, isDefault, sortOrder] of [
        ['New', 'new', true, 1],
        ['Closed Lost', 'closed-lost', false, 90],
        ['Not Interested', 'not-interested', false, 91],
        ['Closed Won', 'closed-won', false, 92]
      ]) {
        await db.query(
          'INSERT INTO crm.lead_statuses(workspace_id,name,slug,is_default,is_active,sort_order) VALUES($1,$2,$3,$4,true,$5)',
          [workspace.id, name, slug, isDefault, sortOrder]
        );
      }
      continue;
    }
    await db.exec(sql);
  }
  await db.exec(fs.readFileSync(path.join(directory, '059_society_source_tags.sql'),'utf8'));
  return workspace;
}

test('Lead Bank relational flow stages, publishes and atomically claims without fake activity', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const workspace = await loadCurrentSchema(db);

  const team = (await db.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team-a','Team A') RETURNING id", [workspace.id])).rows[0];
  await db.query(
    "INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,status) VALUES($1,'admin','admin@example.test','Admin','hash','super_admin','active')",
    [workspace.id]
  );
  await db.query(
    "INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id,status) VALUES($1,'agent-a','a@example.test','Agent A','hash','sales_agent',$2,'active'),($1,'agent-b','b@example.test','Agent B','hash','sales_agent',$2,'active')",
    [workspace.id, team.id]
  );

  const repository = createNeonRepository(pgliteSql(db));
  const admin = { id: 'admin', role: 'super_admin' };
  const agentA = { id: 'agent-a', role: 'sales_agent', team_id: 'team-a' };
  const agentB = { id: 'agent-b', role: 'sales_agent', team_id: 'team-a' };

  const preview = prepareLeadBankImport([
    { 'Membership No': 'S-100', Name: 'Member One', Address: 'One address', 'Society / Area': 'DHA Lahore', Mobile: '03001234567', 'Plot No': '10-A' },
    { 'Membership No': 'S-101', Name: 'Member Two', Address: 'Two address', 'Society / Area': 'DHA Lahore', Mobile: '+923001234567', 'Plot No': '11-B' }
  ]);
  assert.deepEqual(preview.summary, { total: 2, ready: 2, review: 0, duplicate: 0, rejected: 0 });

  const batch = await repository.createLeadBankImportBatch(workspace.id, admin, {
    sourceName: 'members.xlsx',
    sourceSha256: 'a'.repeat(64),
    sourceTagKey: 'sui_gas_housing_society',
    sheetName: 'Members',
    headerRow: 4,
    preview
  });
  assert.equal(batch.total, 2);
  assert.equal(batch.ready, 2);
  assert.equal((await db.query('SELECT source_dataset_key FROM crm.lead_bank_import_batches WHERE id=$1',[batch.id])).rows[0].source_dataset_key,'sui_gas_register');
  assert.equal((await db.query('SELECT count(*)::int n FROM crm.lead_bank_source_classifications WHERE import_batch_id=$1',[batch.id])).rows[0].n,2);
  await assert.rejects(repository.createLeadBankImportBatch(workspace.id,admin,{sourceName:'members.xlsx',sourceSha256:'a'.repeat(64),sourceTagKey:'bahria_town_lahore',preview}),/LEAD_BANK_SOURCE_CONFLICT/);

  const published = await repository.publishLeadBankBatch(workspace.id, admin, batch.id);
  assert.equal(Number(published.available), 2);
  assert.equal(Number(published.quarantined), 0);

  const duplicatePreview = prepareLeadBankImport([
    { 'Membership No': 'S-100', Name: 'Member One duplicate source', Address: 'Changed source row', 'Society / Area': 'DHA Lahore', Mobile: '03111234567', 'Plot No': '10-A' }
  ]);
  const duplicateBatch = await repository.createLeadBankImportBatch(workspace.id, admin, {
    sourceName: 'members-correction.xlsx',
    sourceSha256: 'b'.repeat(64),
    sourceTagKey: 'bahria_town_lahore',
    sheetName: 'Members',
    headerRow: 4,
    preview: duplicatePreview
  });
  assert.equal(duplicateBatch.total, 1);
  assert.equal(duplicateBatch.duplicate, 1);
  const duplicateStored = (await db.query(
    'SELECT qa_status,state,raw_row FROM crm.lead_bank_records WHERE import_batch_id=$1',
    [duplicateBatch.id]
  )).rows[0];
  assert.equal(duplicateStored.qa_status, 'duplicate');
  assert.equal(duplicateStored.state, 'staged');
  assert.equal(duplicateStored.raw_row.Name, 'Member One duplicate source');
  const duplicatePublished = await repository.publishLeadBankBatch(workspace.id, admin, duplicateBatch.id);
  assert.equal(Number(duplicatePublished.available), 0);
  assert.equal(Number(duplicatePublished.quarantined), 1);
  assert.equal((await db.query('SELECT state FROM crm.lead_bank_records WHERE import_batch_id=$1', [duplicateBatch.id])).rows[0].state, 'quarantined');

  const phoneMatches = await repository.searchLeadBank(workspace.id, agentA, { normalizedPhone: '+923001234567' });
  assert.equal(phoneMatches.length, 2);
  assert.ok(phoneMatches.every(row => row.sharedPhoneCount === 2));
  assert.ok(phoneMatches.every(row => row.maskedPhone === '*** *** 4567'));

  const membershipMatches = await repository.searchLeadBank(workspace.id, agentA, { membershipNo: 'S-100' });
  assert.equal(membershipMatches.length, 1);
  assert.equal(membershipMatches[0].sharedPhoneCount, 2, 'membership search must surface a shared phone');
  await assert.rejects(
    repository.claimLeadBankRecord(workspace.id, agentA, {
      recordId: membershipMatches[0].id,
      expectedVersion: membershipMatches[0].version,
      matchedPhoneE164: null,
      allowSharedPhone: false,
      idempotencyKey: 'claim-membership-shared-001'
    }),
    /LEAD_BANK_SHARED_PHONE_CONFIRMATION_REQUIRED/
  );

  await assert.rejects(
    repository.claimLeadBankRecord(workspace.id, agentA, {
      recordId: phoneMatches[0].id,
      expectedVersion: phoneMatches[0].version,
      matchedPhoneE164: '+923001234567',
      allowSharedPhone: false,
      idempotencyKey: 'claim-shared-001'
    }),
    /LEAD_BANK_SHARED_PHONE_CONFIRMATION_REQUIRED/
  );

  const lead = await repository.claimLeadBankRecord(workspace.id, agentA, {
    recordId: phoneMatches[0].id,
    expectedVersion: phoneMatches[0].version,
    matchedPhoneE164: '+923001234567',
    allowSharedPhone: true,
    idempotencyKey: 'claim-shared-001'
  });
  assert.ok(lead);
  assert.equal(lead.assigned_agent_id, 'agent-a');
  assert.equal(lead.lead_source, 'Lead Bank');
  assert.equal(lead.society_source_tag, 'Sui Gas Housing Society');
  assert.equal(lead.status, 'New');
  assert.equal(lead.lead_temperature, 'very_cold');

  const replay = await repository.claimLeadBankRecord(workspace.id, agentA, {
    recordId: phoneMatches[0].id,
    expectedVersion: phoneMatches[0].version,
    matchedPhoneE164: '+923001234567',
    allowSharedPhone: true,
    idempotencyKey: 'claim-shared-001'
  });
  assert.equal(replay.id, lead.id);

  const agentBMatchesAfterClaim = await repository.searchLeadBank(workspace.id, agentB, { normalizedPhone: '+923001234567' });
  assert.equal(agentBMatchesAfterClaim.length, 1, 'another agent must not see the claimed member');
  assert.equal(agentBMatchesAfterClaim[0].membershipNo, 'S-101');
  assert.equal(agentBMatchesAfterClaim[0].existingCrmContact, true);
  assert.equal(agentBMatchesAfterClaim[0].claimEligible, false);

  const agentAMatchesAfterClaim = await repository.searchLeadBank(workspace.id, agentA, { normalizedPhone: '+923001234567' });
  assert.ok(agentAMatchesAfterClaim.some(item => item.membershipNo === 'S-100' && item.ownLeadId === lead.id));

  await assert.rejects(
    repository.claimLeadBankRecord(workspace.id, agentB, {
      recordId: phoneMatches[0].id,
      expectedVersion: phoneMatches[0].version,
      matchedPhoneE164: '+923001234567',
      allowSharedPhone: true,
      idempotencyKey: 'claim-shared-002'
    }),
    /LEAD_BANK_ALREADY_CLAIMED/
  );

  await assert.rejects(
    repository.claimLeadBankRecord(workspace.id, agentB, {
      recordId: phoneMatches[1].id,
      expectedVersion: phoneMatches[1].version,
      matchedPhoneE164: '+923001234567',
      allowSharedPhone: true,
      idempotencyKey: 'claim-shared-003'
    }),
    /LEAD_BANK_EXISTING_CRM_LEAD/
  );

  const myLeads = await repository.listLeads({ workspaceId: workspace.id, user: agentA });
  assert.equal(myLeads.filter(item => item.id === lead.id).length, 1);
  assert.equal(Number((await db.query('SELECT count(*) AS n FROM crm.lead_activities')).rows[0].n), 0);
  assert.equal(Number((await db.query('SELECT count(*) AS n FROM crm.customers')).rows[0].n), 0);
  assert.equal(Number((await db.query('SELECT count(*) AS n FROM crm.follow_ups')).rows[0].n), 0);

  const bankState = (await db.query('SELECT state,crm_lead_id,version FROM crm.lead_bank_records WHERE id=$1', [phoneMatches[0].id])).rows[0];
  assert.equal(bankState.state, 'claimed');
  assert.equal(String(bankState.crm_lead_id), String(lead.db_id || lead.id));
  assert.equal(Number(bankState.version), phoneMatches[0].version + 1);
});
