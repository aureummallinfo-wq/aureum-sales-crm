'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

test('database enforces manager same-team scope at both assignment boundaries', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const dir = path.resolve(__dirname, '../../../db/migrations');
  const required = new Set(['002','008','012','016','017','023','037','043','044','045','046','047','058','059','060']);
  for (const file of fs.readdirSync(dir).sort().filter(name => required.has(name.slice(0, 3)))) {
    await db.exec(fs.readFileSync(path.join(dir, file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const q = async (text, values=[]) => (await db.query(text, values)).rows;
  const ws=(await q("INSERT INTO crm.workspaces(name) VALUES ('Manager assignment QA') RETURNING id"))[0].id;
  const otherWs=(await q("INSERT INTO crm.workspaces(name) VALUES ('Other manager workspace') RETURNING id"))[0].id;
  const teams=await q("INSERT INTO crm.teams(workspace_id,name) VALUES ($1,'Team A'),($1,'Team B'),($2,'Other Team') RETURNING id,name",[ws,otherWs]);
  const teamA=teams.find(x=>x.name==='Team A').id, teamB=teams.find(x=>x.name==='Team B').id, otherTeam=teams.find(x=>x.name==='Other Team').id;
  async function user(name,role,team,status='active',workspace=ws) {
    return (await q('INSERT INTO crm.users(workspace_id,email,full_name,password_hash,role_key,team_id,status) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [workspace,`${name}@example.test`,name,'hash',role,team,status]))[0].id;
  }
  const admin=await user('admin','super_admin',null);
  const manager=await user('manager','sales_manager',teamA);
  const managerNoTeam=await user('manager-no-team','sales_manager',null);
  const managerInactive=await user('manager-inactive','sales_manager',teamA,'inactive');
  const outsider=await user('other-manager','sales_manager',otherTeam,'active',otherWs);
  const sameAgent=await user('same-agent','sales_agent',teamA);
  const otherAgent=await user('other-agent','sales_agent',teamB);
  const inactiveAgent=await user('inactive-agent','sales_agent',teamA,'inactive');
  const foreignAgent=await user('foreign-agent','sales_agent',otherTeam,'active',otherWs);
  await q("INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES ($1,'New','new')",[ws]);
  const btl=(await q("INSERT INTO crm.lead_bank_import_batches(workspace_id,source_name,source_sha256,created_by,status,published_at,source_dataset_key) VALUES ($1,'BTL QA',$2,$3,'published',now(),'btl_lahore_register') RETURNING id",[ws,'a'.repeat(64),admin]))[0].id;
  const sui=(await q("INSERT INTO crm.lead_bank_import_batches(workspace_id,source_name,source_sha256,created_by,status,published_at,source_dataset_key) VALUES ($1,'Sui QA',$2,$3,'published',now(),'sui_gas_register') RETURNING id",[ws,'b'.repeat(64),admin]))[0].id;
  const tags=await q("INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name) VALUES ($1,'bahria_town_lahore','Bahria Town Lahore'),($1,'sui_gas_housing_society','Sui Gas Housing Society') RETURNING id,tag_key",[ws]);
  const tagMap=new Map(tags.map(x=>[x.tag_key,x.id]));
  async function record(batch,n,tag,dataset) {
    const row=(await q("INSERT INTO crm.lead_bank_records(workspace_id,import_batch_id,membership_no,full_name,society_area,source_row_hash,qa_status,state) VALUES ($1,$2,$3,$4,'QA',$5,'ready','available') RETURNING id",[ws,batch,`MANAGER-${n}`,`Member ${n}`,String(n).repeat(64)]))[0];
    const phone=`+92300123456${n}`;
    await q("INSERT INTO crm.lead_bank_phones(workspace_id,lead_bank_record_id,source_field,raw_number,normalized_e164,validation_status,searchable,is_primary) VALUES ($1,$2,'mobile',$3,$3,'valid',true,true)",[ws,row.id,phone]);
    await q("INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,mapping_version) VALUES ($1,$2,$3,$4,$5,'qa')",[ws,row.id,batch,tagMap.get(tag),dataset]);
    return row.id;
  }
  const btl1=await record(btl,1,'bahria_town_lahore','btl_lahore_register');
  const btl2=await record(btl,2,'bahria_town_lahore','btl_lahore_register');
  const sui1=await record(sui,3,'sui_gas_housing_society','sui_gas_register');
  const btl3=await record(btl,4,'bahria_town_lahore','btl_lahore_register');
  const count=(actor,target,key,source='bahria_town_lahore') => q('SELECT crm.assign_lead_bank_count($1,$2,$3,1,$4,$5) result',[ws,actor,target,key,source]);
  const single=(actor,target,key,source='bahria_town_lahore',recordId=btl1) => q('SELECT crm.assign_lead_bank_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',[ws,recordId,actor,target,key,'a'.repeat(64),null,null,false,source]);

  // Failed authorization must not create a receipt, assignment, or lead.
  await assert.rejects(count(manager,otherAgent,'cross-team-count'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(single(manager,otherAgent,'cross-team-single'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(count(managerNoTeam,sameAgent,'no-team-count'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(single(managerNoTeam,sameAgent,'no-team-single'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(count(managerInactive,sameAgent,'inactive-manager-count'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(single(managerInactive,sameAgent,'inactive-manager-single'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(count(outsider,sameAgent,'cross-workspace-actor'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(single(outsider,sameAgent,'cross-workspace-single'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(count(manager,foreignAgent,'cross-workspace-target'),/LEAD_BANK_TARGET_AGENT_REQUIRED/);
  await assert.rejects(single(manager,foreignAgent,'cross-workspace-target-single'),/LEAD_BANK_TARGET_AGENT_REQUIRED/);
  await assert.rejects(count(manager,inactiveAgent,'inactive-agent-count'),/LEAD_BANK_TARGET_AGENT_REQUIRED/);
  await assert.rejects(single(manager,inactiveAgent,'inactive-agent-single'),/LEAD_BANK_TARGET_AGENT_REQUIRED/);
  await assert.rejects(single(manager,sameAgent,'manager-wrong-source','sui_gas_housing_society'),/LEAD_BANK_SOURCE_MISMATCH/);
  await assert.rejects(single(admin,sameAgent,'admin-wrong-source','sui_gas_housing_society'),/LEAD_BANK_SOURCE_MISMATCH/);
  await assert.rejects(single(manager,sameAgent,'manager-no-source',null),/LEAD_BANK_SOURCE_REQUIRED/);
  await assert.rejects(q('SELECT crm.assign_lead_bank_record($1,$2,$3,$4,$5,$6)',[ws,btl1,admin,sameAgent,'legacy-no-source','a'.repeat(64)]),/LEAD_BANK_SOURCE_REQUIRED/);
  await q("UPDATE crm.users SET role_key='sales_agent' WHERE id=$1",[manager]);
  await assert.rejects(count(manager,sameAgent,'revoked-role-count'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(single(manager,sameAgent,'revoked-role-single'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await q("UPDATE crm.users SET role_key='sales_manager' WHERE id=$1",[manager]);
  await q("UPDATE crm.users SET role_key='project_manager' WHERE id=$1",[manager]);
  await assert.rejects(single(manager,sameAgent,'project-manager-single'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(count(manager,sameAgent,'project-manager-count'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await q("UPDATE crm.users SET role_key='sales_manager' WHERE id=$1",[manager]);
  assert.equal((await q('SELECT count(*)::int n FROM crm.lead_bank_assignment_batches'))[0].n,0);
  assert.equal((await q('SELECT count(*)::int n FROM crm.lead_bank_claim_receipts'))[0].n,0);
  assert.equal((await q('SELECT count(*)::int n FROM crm.leads'))[0].n,0);

  // Each manager allocation chooses only its requested source and is replay-safe.
  const first=(await count(manager,sameAgent,'manager-sui-count','sui_gas_housing_society'))[0].result;
  assert.equal(first.assignedCount,1);
  assert.equal(first.sourceTagKey,'sui_gas_housing_society');
  assert.deepEqual((await count(manager,sameAgent,'manager-sui-count','sui_gas_housing_society'))[0].result,first);
  const selected=await q('SELECT c.dataset_key,l.assigned_agent_id,l.created_by FROM crm.lead_bank_records r JOIN crm.leads l ON l.id=r.crm_lead_id JOIN crm.lead_bank_source_classifications c ON c.lead_bank_record_id=r.id WHERE r.id=$1',[sui1]);
  assert.deepEqual(selected[0],{dataset_key:'sui_gas_register',assigned_agent_id:sameAgent,created_by:manager});
  await assert.rejects(count(manager,sameAgent,'manager-sui-count','bahria_town_lahore'),/LEAD_BANK_IDEMPOTENCY_CONFLICT/);
  await count(manager,sameAgent,'manager-bahria-count');
  assert.equal((await q('SELECT state FROM crm.lead_bank_records WHERE id=$1',[btl1]))[0].state,'claimed');
  // Super Admin keeps authority to assign across teams; check the inner function directly.
  const direct=await single(admin,otherAgent,'admin-cross-team','bahria_town_lahore',btl2);
  assert.deepEqual(await single(admin,otherAgent,'admin-cross-team','bahria_town_lahore',btl2),direct);
  await assert.rejects(single(admin,sameAgent,'admin-cross-team','bahria_town_lahore',btl2),/LEAD_BANK_IDEMPOTENCY_CONFLICT/);
  await assert.rejects(single(admin,otherAgent,'admin-cross-team','sui_gas_housing_society',btl2),/LEAD_BANK_SOURCE_MISMATCH/);
  // A saved receipt cannot bypass an inactive source; restoring it permits the same replay.
  await q('UPDATE crm.society_source_tags SET active=false WHERE id=$1',[tagMap.get('bahria_town_lahore')]);
  await assert.rejects(single(admin,otherAgent,'admin-cross-team','bahria_town_lahore',btl2),/LEAD_BANK_SOURCE_MISMATCH/);
  await q('UPDATE crm.society_source_tags SET active=true WHERE id=$1',[tagMap.get('bahria_town_lahore')]);
  assert.deepEqual(await single(admin,otherAgent,'admin-cross-team','bahria_town_lahore',btl2),direct);
  assert.equal((await q('SELECT claimed_by FROM crm.lead_bank_records WHERE id=$1',[btl2]))[0].claimed_by,otherAgent);
  const managerDirect=await single(manager,sameAgent,'manager-direct-source','bahria_town_lahore',btl3);
  assert.deepEqual(await single(manager,sameAgent,'manager-direct-source','bahria_town_lahore',btl3),managerDirect);
  await assert.rejects(single(manager,sameAgent,'manager-direct-source','sui_gas_housing_society',btl3),/LEAD_BANK_SOURCE_MISMATCH/);
  await assert.rejects(q('SELECT crm.assign_lead_bank_record($1,$2,$3,$4,$5,$6)',[ws,btl3,manager,sameAgent,'manager-direct-source','a'.repeat(64)]),/LEAD_BANK_SOURCE_REQUIRED/);
  assert.equal((await q('SELECT claimed_by FROM crm.lead_bank_records WHERE id=$1',[btl3]))[0].claimed_by,sameAgent);
  // Revoked managers cannot replay an earlier receipt either.
  await q("UPDATE crm.users SET status='inactive' WHERE id=$1",[manager]);
  await assert.rejects(count(manager,sameAgent,'manager-sui-count','sui_gas_housing_society'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(single(manager,sameAgent,'manager-direct-source','bahria_town_lahore',btl3),/LEAD_BANK_ASSIGN_FORBIDDEN/);
});


test('direct assignment takes record, classification, and tag locks in correction order before replay', () => {
  const migration = fs.readFileSync(path.resolve(__dirname, '../../../db/migrations/060_lead_bank_source_assignment.sql'), 'utf8');
  const correction = fs.readFileSync(path.resolve(__dirname, '../../../backend/db/society-source-correction.js'), 'utf8');
  const direct = migration.slice(0, migration.indexOf('-- The legacy source-less database entry point'));
  const recordLock = direct.indexOf('SELECT * INTO bank_record FROM crm.lead_bank_records');
  const classificationLock = direct.indexOf('FROM crm.lead_bank_source_classifications sc');
  const tagLock = direct.indexOf('PERFORM 1 FROM crm.society_source_tags st');
  const replay = direct.indexOf("IF receipt.status='completed' THEN RETURN");
  assert.ok(recordLock >= 0 && recordLock < classificationLock && classificationLock < tagLock && tagLock < replay);
  assert.match(direct.slice(recordLock, classificationLock), /FOR UPDATE/);
  assert.match(direct.slice(classificationLock, tagLock), /FOR SHARE OF sc/);
  assert.match(direct.slice(tagLock, replay), /FOR SHARE OF st/);
  const correctionRecord = correction.indexOf('SELECT id FROM crm.lead_bank_records');
  const correctionClassification = correction.indexOf('SELECT lead_bank_record_id FROM crm.lead_bank_source_classifications');
  const correctionTags = correction.indexOf('FROM crm.society_source_tags', correctionClassification);
  assert.ok(correctionRecord >= 0 && correctionRecord < correctionClassification && correctionClassification < correctionTags);
});
