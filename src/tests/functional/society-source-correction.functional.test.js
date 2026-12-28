'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const fs = require('node:fs');
const path = require('node:path');
const { previewSourceCorrection, applySourceCorrection } = require('../../../backend/db/society-source-correction');

const w='10000000-0000-0000-0000-000000000001', b='20000000-0000-0000-0000-000000000001';
const admin='30000000-0000-0000-0000-000000000001', session='30000000-0000-0000-0000-000000000002';
const tag='40000000-0000-0000-0000-000000000001', lead='50000000-0000-0000-0000-000000000001';
const record=n=>`60000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const token='synthetic-valid-super-admin-session';
const request={workspaceId:w,batchId:b,targetSource:'sui_gas_housing_society',expectedBatchSha256:'a'.repeat(64),
  reasonCode:'verified_register_mismatch',evidenceSha256:'c'.repeat(64),note:'Private supporting details 03001234567'};

async function fixture(t) {
  const db=new PGlite(); t.after(()=>db.close());
  const tokenHash=createHash('sha256').update(token).digest('hex');
  await db.exec(`CREATE SCHEMA crm;
    CREATE TABLE crm.workspaces(id uuid PRIMARY KEY);
    CREATE TABLE crm.users(id uuid PRIMARY KEY,workspace_id uuid,role_key text,status text,deleted_at timestamptz,must_change_password boolean DEFAULT false);
    CREATE TABLE crm.sessions(id uuid PRIMARY KEY,user_id uuid,token_hash text,expires_at timestamptz,revoked_at timestamptz);
    CREATE TABLE crm.leads(id uuid PRIMARY KEY,workspace_id uuid,assigned_agent_id uuid,assigned_team_id uuid,deleted_at timestamptz);
    CREATE TABLE crm.lead_bank_import_batches(id uuid PRIMARY KEY,workspace_id uuid,source_name text,source_sha256 text,status text,metadata jsonb);
    CREATE TABLE crm.lead_bank_records(id uuid PRIMARY KEY,workspace_id uuid,import_batch_id uuid,version int,state text,qa_status text,claimed_by uuid,claimed_team_id uuid,crm_lead_id uuid);
    CREATE TABLE crm.audit_events(workspace_id uuid,actor_user_id uuid,action text,entity_type text,entity_id uuid,before_data jsonb,after_data jsonb);
    INSERT INTO crm.workspaces VALUES ('${w}');
    INSERT INTO crm.users(id,workspace_id,role_key,status) VALUES ('${admin}','${w}','super_admin','active');
    INSERT INTO crm.sessions VALUES ('${session}','${admin}','${tokenHash}',now()+interval '1 hour',NULL);
    INSERT INTO crm.lead_bank_import_batches VALUES ('${b}','${w}','register.xlsx','${'a'.repeat(64)}','published','{"source_tag_key":"bahria_town_lahore","private_note":"03001234567"}');
    INSERT INTO crm.leads VALUES ('${lead}','${w}','${admin}',NULL,NULL);
    INSERT INTO crm.lead_bank_records VALUES
      ('${record(1)}','${w}','${b}',1,'available','ready',NULL,NULL,NULL),
      ('${record(2)}','${w}','${b}',2,'claimed','ready','${admin}',NULL,'${lead}'),
      ('${record(3)}','${w}','${b}',1,'quarantined','review',NULL,NULL,NULL),
      ('${record(4)}','${w}','${b}',1,'staged','duplicate',NULL,NULL,NULL);`);
  await db.exec(fs.readFileSync(path.join(__dirname,'../../../db/migrations/059_society_source_tags.sql'),'utf8'));
  await db.exec(`UPDATE crm.lead_bank_import_batches SET source_dataset_key='btl_lahore_register';
    INSERT INTO crm.society_source_tags(id,workspace_id,tag_key,display_name) VALUES ('${tag}','${w}','bahria_town_lahore','Bahria Town Lahore');
    INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,source_category,mapping_version,classified_at,classified_by) VALUES
      ('${w}','${record(1)}','${b}','${tag}','btl_lahore_register','Original area','v1','2020-01-01T00:00:00Z','${admin}'),
      ('${w}','${record(2)}','${b}','${tag}','btl_lahore_register','Other area','v1','2020-01-02T00:00:00Z','${admin}'),
      ('${w}','${record(3)}','${b}','${tag}','btl_lahore_register','Review area','v1','2020-01-03T00:00:00Z','${admin}');`);
  return db;
}

test('reviewed correction atomically changes one batch source and preserves original record details',async t=>{
  const db=await fixture(t);
  const before=(await db.query('SELECT * FROM crm.lead_bank_records ORDER BY id')).rows;
  const oldClasses=(await db.query('SELECT lead_bank_record_id,source_category,mapping_version,classified_at,classified_by FROM crm.lead_bank_source_classifications ORDER BY lead_bank_record_id')).rows;
  const plan=await previewSourceCorrection(db,request,token);
  assert.equal(plan.total,4);assert.equal(plan.classified,3);assert.equal(plan.unclassified,1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM crm.audit_events')).rows[0].n,0);
  const calls=[];
  const traced={query:(sql,params)=>{calls.push(sql);return db.query(sql,params);}};
  const done=await applySourceCorrection(traced,request,token,plan.rowsDigestSha256);
  assert.equal(done.classified,3);
  const memberLock=calls.findIndex(sql=>sql.includes('FROM crm.lead_bank_records WHERE') && sql.includes('ORDER BY id FOR UPDATE'));
  const leadLock=calls.findIndex(sql=>sql.includes('FROM crm.leads l') && sql.includes('ORDER BY l.id FOR SHARE OF l'));
  const classificationLock=calls.findIndex(sql=>sql.includes('FROM crm.lead_bank_source_classifications WHERE') && sql.includes('ORDER BY lead_bank_record_id FOR UPDATE'));
  const planRead=calls.findIndex(sql=>sql.includes('LEFT JOIN crm.leads l ON l.id=r.crm_lead_id'));
  assert.ok(memberLock>=0 && memberLock<leadLock && leadLock<classificationLock && classificationLock<planRead);
  assert.deepEqual((await db.query('SELECT * FROM crm.lead_bank_records ORDER BY id')).rows,before);
  assert.deepEqual((await db.query('SELECT lead_bank_record_id,source_category,mapping_version,classified_at,classified_by FROM crm.lead_bank_source_classifications ORDER BY lead_bank_record_id')).rows,oldClasses);
  const batch=(await db.query('SELECT * FROM crm.lead_bank_import_batches WHERE id=$1',[b])).rows[0];
  assert.equal(batch.source_dataset_key,'sui_gas_register');assert.equal(batch.metadata.source_tag_key,'sui_gas_housing_society');assert.equal(batch.metadata.private_note,'03001234567');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM crm.lead_bank_source_classifications c JOIN crm.society_source_tags t ON t.id=c.source_tag_id WHERE c.dataset_key='sui_gas_register' AND t.tag_key='sui_gas_housing_society'")).rows[0].n,3);
  assert.equal((await db.query("SELECT display_name FROM crm.society_source_tags WHERE tag_key='sui_gas_housing_society'")).rows[0].display_name,'Sui Gas Housing Society');
  const audit=(await db.query('SELECT * FROM crm.audit_events')).rows[0];
  assert.equal(audit.actor_user_id,admin);assert.equal(audit.after_data.sessionId,session);assert.equal(audit.after_data.reviewedDigest,plan.rowsDigestSha256);
  assert.equal(audit.after_data.reasonCode,'verified_register_mismatch');assert.equal(audit.after_data.evidenceSha256,'c'.repeat(64));
  assert.doesNotMatch(JSON.stringify(audit),/03001234567/);
  await assert.rejects(previewSourceCorrection(db,request,token),/SOURCE_CORRECTION_NO_CHANGE/);
});

test('authorization, stale plans, conflicting metadata and audit failure leave the batch unchanged',async t=>{
  const db=await fixture(t);
  await assert.rejects(previewSourceCorrection(db,request,'invalid-session'),/SOURCE_CORRECTION_FORBIDDEN/);
  await db.query("UPDATE crm.users SET role_key='sales_manager' WHERE id=$1",[admin]);
  await assert.rejects(previewSourceCorrection(db,request,token),/SOURCE_CORRECTION_FORBIDDEN/);
  await db.query("UPDATE crm.users SET role_key='super_admin' WHERE id=$1",[admin]);
  await db.query('UPDATE crm.sessions SET revoked_at=now() WHERE id=$1',[session]);
  await assert.rejects(previewSourceCorrection(db,request,token),/SOURCE_CORRECTION_FORBIDDEN/);
  await db.query('UPDATE crm.sessions SET revoked_at=NULL WHERE id=$1',[session]);
  await assert.rejects(previewSourceCorrection(db,{...request,expectedBatchSha256:'b'.repeat(64)},token),/BATCH_HASH_MISMATCH/);
  await assert.rejects(previewSourceCorrection(db,{...request,reasonCode:'unreviewed'},token),/EVIDENCE_REQUIRED/);
  const first=await previewSourceCorrection(db,request,token);
  await assert.rejects(applySourceCorrection(db,{...request,reasonCode:'documented_other'},token,first.rowsDigestSha256),/PLAN_STALE/);
  await assert.rejects(applySourceCorrection(db,{...request,evidenceSha256:'d'.repeat(64)},token,first.rowsDigestSha256),/PLAN_STALE/);
  await db.query('UPDATE crm.leads SET assigned_agent_id=NULL WHERE id=$1',[lead]);
  await assert.rejects(applySourceCorrection(db,request,token,first.rowsDigestSha256),/PLAN_STALE/);
  assert.equal((await db.query('SELECT source_dataset_key FROM crm.lead_bank_import_batches WHERE id=$1',[b])).rows[0].source_dataset_key,'btl_lahore_register');
  await db.query('UPDATE crm.leads SET assigned_agent_id=$1 WHERE id=$2',[admin,lead]);
  await db.query('UPDATE crm.lead_bank_records SET version=version+1 WHERE id=$1',[record(1)]);
  await assert.rejects(applySourceCorrection(db,request,token,first.rowsDigestSha256),/PLAN_STALE/);
  assert.equal((await db.query('SELECT source_dataset_key FROM crm.lead_bank_import_batches WHERE id=$1',[b])).rows[0].source_dataset_key,'btl_lahore_register');
  const second=await previewSourceCorrection(db,request,token);
  await db.exec("CREATE FUNCTION crm.reject_test_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$; CREATE TRIGGER reject_test_audit BEFORE INSERT ON crm.audit_events FOR EACH ROW EXECUTE FUNCTION crm.reject_test_audit();");
  await assert.rejects(applySourceCorrection(db,request,token,second.rowsDigestSha256),/audit unavailable/);
  assert.equal((await db.query('SELECT source_dataset_key FROM crm.lead_bank_import_batches WHERE id=$1',[b])).rows[0].source_dataset_key,'btl_lahore_register');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM crm.lead_bank_source_classifications WHERE dataset_key='btl_lahore_register'")).rows[0].n,3);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM crm.society_source_tags WHERE tag_key='sui_gas_housing_society'")).rows[0].n,0);
});

test('rejects expired, inactive and password-change sessions and unsupported correction inputs',async t=>{
  const db=await fixture(t);
  await db.query("UPDATE crm.sessions SET expires_at=now()-interval '1 minute' WHERE id=$1",[session]);
  await assert.rejects(previewSourceCorrection(db,request,token),/SOURCE_CORRECTION_FORBIDDEN/);
  await db.query("UPDATE crm.sessions SET expires_at=now()+interval '1 hour' WHERE id=$1",[session]);
  await db.query("UPDATE crm.users SET status='inactive' WHERE id=$1",[admin]);
  await assert.rejects(previewSourceCorrection(db,request,token),/SOURCE_CORRECTION_FORBIDDEN/);
  await db.query("UPDATE crm.users SET status='active',must_change_password=true WHERE id=$1",[admin]);
  await assert.rejects(previewSourceCorrection(db,request,token),/SOURCE_CORRECTION_FORBIDDEN/);
  await db.query('UPDATE crm.users SET must_change_password=false WHERE id=$1',[admin]);
  await assert.rejects(previewSourceCorrection(db,{...request,targetSource:'bahria_orchard'},token),/INPUT_INVALID/);
  await assert.rejects(previewSourceCorrection(db,{...request,evidenceSha256:'short'},token),/EVIDENCE_REQUIRED/);
  await assert.rejects(previewSourceCorrection(db,{...request,workspaceId:'10000000-0000-0000-0000-000000000099'},token),/FORBIDDEN/);
  await db.query("INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name,active) VALUES ($1,'sui_gas_housing_society','Sui Gas Housing Society',false)",[w]);
  await assert.rejects(previewSourceCorrection(db,request,token),/SOURCE_CORRECTION_TAG_CONFLICT/);
  await db.query("UPDATE crm.society_source_tags SET active=true WHERE tag_key='sui_gas_housing_society'");
  await db.query("UPDATE crm.lead_bank_import_batches SET metadata=metadata || '{\"source_tag_key\":\"sui_gas_housing_society\"}'::jsonb WHERE id=$1",[b]);
  await assert.rejects(previewSourceCorrection(db,request,token),/SOURCE_CORRECTION_BATCH_CONFLICT/);
  await db.query("UPDATE crm.lead_bank_import_batches SET metadata=metadata || '{\"source_tag_key\":\"bahria_town_lahore\"}'::jsonb WHERE id=$1",[b]);
  const empty='20000000-0000-0000-0000-000000000099';
  await db.query("INSERT INTO crm.lead_bank_import_batches(id,workspace_id,source_name,source_sha256,status,metadata,source_dataset_key) VALUES ($1,$2,'empty.xlsx',$3,'staged','{}','btl_lahore_register')",[empty,w,'b'.repeat(64)]);
  await assert.rejects(previewSourceCorrection(db,{...request,batchId:empty,expectedBatchSha256:'b'.repeat(64)},token),/SOURCE_CORRECTION_EMPTY_BATCH/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM crm.audit_events')).rows[0].n,0);
});
