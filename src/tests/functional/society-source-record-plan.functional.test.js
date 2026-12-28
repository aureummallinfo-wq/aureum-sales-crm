const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { buildRecordPlan } = require('../../../backend/db/society-source-record-plan');
const { applyVerifiedSourcePlan } = require('../../../backend/db/society-source-backfill');

test('record plan verifies the batch, preserves state and ownership, and flags unsafe rows', async t => {
  const db = new PGlite(); t.after(() => db.close());
  const w='10000000-0000-0000-0000-000000000001', w2='10000000-0000-0000-0000-000000000002';
  const b='20000000-0000-0000-0000-000000000001', lead='30000000-0000-0000-0000-000000000001';
  const original='50000000-0000-0000-0000-000000000001', current='50000000-0000-0000-0000-000000000002';
  const id=n=>`40000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
  await db.exec(`CREATE SCHEMA crm;
    CREATE TABLE crm.lead_bank_import_batches(id uuid,workspace_id uuid,source_sha256 text,status text,source_name text,source_dataset_key text);
    CREATE TABLE crm.leads(id uuid,workspace_id uuid,assigned_agent_id uuid,deleted_at timestamptz);
    CREATE TABLE crm.lead_bank_records(id uuid,workspace_id uuid,import_batch_id uuid,version int,state text,qa_status text,crm_lead_id uuid,claimed_by uuid,society_area text,raw_row jsonb);
    INSERT INTO crm.lead_bank_import_batches VALUES ('${b}','${w}','${'a'.repeat(64)}','published','BTL_Lead_Bank_Stage_01.xlsx',NULL);
    INSERT INTO crm.leads VALUES ('${lead}','${w}','${current}',NULL);
    INSERT INTO crm.lead_bank_records VALUES
     ('${id(1)}','${w}','${b}',1,'available','ready',NULL,NULL,'Overseas Enclave','{}'),
     ('${id(2)}','${w}','${b}',2,'claimed','ready','${lead}','${original}','Bahria Orchard','{}'),
     ('${id(3)}','${w}','${b}',1,'quarantined','review',NULL,NULL,NULL,'{"Source Society / Area":"Bahria Orchard"}'),
     ('${id(4)}','${w}','${b}',1,'quarantined','review',NULL,NULL,'Unknown','{}'),
     ('${id(5)}','${w}','${b}',1,'staged','duplicate',NULL,NULL,'Bahria Orchard','{}'),
     ('${id(6)}','${w}','${b}',1,'claimed','ready','30000000-0000-0000-0000-000000000099','${original}','Bahria Orchard','{}'),
     ('${id(7)}','${w2}','${b}',1,'available','ready',NULL,NULL,'Bahria Orchard','{}'),
     ('${id(8)}','${w}','${b}',1,'quarantined','review',NULL,NULL,'Bahria Orchard','{"Source Society / Area":"Bahria Town Lahore"}');`);
  const manifest=[{sha256:'a'.repeat(64),datasetKey:'btl_lahore_register',sourceName:'BTL_Lead_Bank_Stage_01.xlsx'}];
  const result=await buildRecordPlan(db,w,manifest);
  assert.deepEqual(result.summary,{candidate:5,excluded_state:1,invalid_lead_link:1});
  assert.equal(result.rows.find(x=>x.record_id===id(1)).tag_key,'bahria_town_lahore');
  const assigned=result.rows.find(x=>x.record_id===id(2));
  assert.equal(assigned.current_agent_id,current);assert.equal(assigned.claimed_by,original);assert.equal(assigned.version,2);
  assert.equal(result.rows.find(x=>x.record_id===id(3)).state,'quarantined');
  assert.equal(result.rows.find(x=>x.record_id===id(8)).tag_key,'bahria_town_lahore');assert.equal(result.rows.find(x=>x.record_id===id(8)).category_conflict,true);
  assert.equal((await buildRecordPlan(db,w,manifest)).rowsDigestSha256,result.rowsDigestSha256);
  await assert.rejects(buildRecordPlan(db,w2,manifest),/published batch/);
  await assert.rejects(buildRecordPlan(db,w,[{...manifest[0],sha256:'b'.repeat(64)}]),/published batch/);
  assert.equal((await db.query('SELECT count(*)::int n FROM crm.lead_bank_records')).rows[0].n,8);
  // Isolated synthetic fixture: exercise backfill decisions; lock behavior requires real PostgreSQL testing.
  await db.exec(`DELETE FROM crm.lead_bank_records WHERE id IN ('${id(4)}','${id(5)}','${id(6)}','${id(8)}');
    CREATE TABLE crm.users(id uuid,workspace_id uuid,role_key text,status text,deleted_at timestamptz);
    CREATE TABLE crm.society_source_tags(id uuid DEFAULT gen_random_uuid(),workspace_id uuid,tag_key text,display_name text,active boolean DEFAULT true,UNIQUE(workspace_id,tag_key));
    CREATE TABLE crm.lead_bank_source_classifications(workspace_id uuid,lead_bank_record_id uuid,import_batch_id uuid,source_tag_id uuid,dataset_key text,source_category text,mapping_version text,classified_by uuid,PRIMARY KEY(workspace_id,lead_bank_record_id));
    CREATE TABLE crm.audit_events(workspace_id uuid,actor_user_id uuid,action text,entity_type text,entity_id uuid,after_data jsonb);
    INSERT INTO crm.users VALUES ('${original}','${w}','super_admin','active',NULL);`);
  const tx={query:(sql,args)=>sql.startsWith('LOCK TABLE')?Promise.resolve({rows:[]}):db.query(sql,args)};
  const fresh=await buildRecordPlan(tx,w,manifest);
  await assert.rejects(applyVerifiedSourcePlan(tx,w,manifest,'0'.repeat(64),original),/SOURCE_PLAN_STALE/);
  assert.equal((await db.query('SELECT source_dataset_key FROM crm.lead_bank_import_batches WHERE id=$1',[b])).rows[0].source_dataset_key,null);
  await db.query("UPDATE crm.lead_bank_import_batches SET source_dataset_key='sui_gas_register' WHERE id=$1",[b]);
  await assert.rejects(applyVerifiedSourcePlan(tx,w,manifest,fresh.rowsDigestSha256,original),/SOURCE_BATCH_CONFLICT/);
  assert.equal((await db.query('SELECT count(*)::int n FROM crm.lead_bank_source_classifications')).rows[0].n,0);
  await db.query('UPDATE crm.lead_bank_import_batches SET source_dataset_key=NULL WHERE id=$1',[b]);
  const done=await applyVerifiedSourcePlan(tx,w,manifest,fresh.rowsDigestSha256,original);
  assert.equal(done.inserted,3);
  assert.equal((await db.query('SELECT source_dataset_key FROM crm.lead_bank_import_batches WHERE id=$1',[b])).rows[0].source_dataset_key,'btl_lahore_register');
  const retry=await applyVerifiedSourcePlan(tx,w,manifest,fresh.rowsDigestSha256,original);
  assert.equal(retry.inserted,0);assert.equal(retry.alreadyClassified,3);
  await assert.rejects(applyVerifiedSourcePlan(tx,w,manifest,fresh.rowsDigestSha256,null,{system:'github-actions',releaseSha:'bad',runId:'123'}),/SOURCE_BACKFILL_ACTOR_REQUIRED/);
  await assert.rejects(applyVerifiedSourcePlan(tx,w,manifest,fresh.rowsDigestSha256,original,{system:'github-actions',releaseSha:'a'.repeat(40),runId:'123'}),/SOURCE_BACKFILL_ACTOR_REQUIRED/);
  await db.query('DELETE FROM crm.lead_bank_source_classifications');
  const system=await applyVerifiedSourcePlan(tx,w,manifest,fresh.rowsDigestSha256,null,{system:'github-actions',releaseSha:'a'.repeat(40),runId:'123'});
  assert.equal(system.inserted,3);
  const audit=(await db.query('SELECT actor_user_id,after_data FROM crm.audit_events WHERE actor_user_id IS NULL')).rows[0];
  assert.equal(audit.actor_user_id,null);
  assert.deepEqual(audit.after_data.operator,{type:'deployment_system',system:'github-actions',releaseSha:'a'.repeat(40),runId:'123'});
  assert.equal((await db.query('SELECT count(*)::int n FROM crm.lead_bank_source_classifications WHERE classified_by IS NOT NULL')).rows[0].n,0);
  await db.query("UPDATE crm.lead_bank_source_classifications SET dataset_key='sui_gas_register' WHERE lead_bank_record_id=$1",[id(1)]);
  await assert.rejects(applyVerifiedSourcePlan(tx,w,manifest,fresh.rowsDigestSha256,original),/SOURCE_EXISTING_CONFLICT/);
});
