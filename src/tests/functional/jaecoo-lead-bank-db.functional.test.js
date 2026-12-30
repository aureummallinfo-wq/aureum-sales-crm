'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');

test('migration 061 preserves existing sources and enforces the Jaecoo source boundary', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const dir = path.resolve(__dirname, '../../../db/migrations');
  const required = new Set(['002','008','012','016','017','023','037','043','044','045','046','047','058','059','060']);
  for (const file of fs.readdirSync(dir).sort().filter(name => required.has(name.slice(0, 3)))) {
    await db.exec(fs.readFileSync(path.join(dir, file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const q = async (text, values=[]) => (await db.query(text, values)).rows;
  const id = async (text, values=[]) => (await q(text, values))[0].id;
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  const bankStates = async () => (await q(`SELECT id,state,qa_status,crm_lead_id,claimed_by
    FROM crm.lead_bank_records ORDER BY id`));
  const ws = await id("INSERT INTO crm.workspaces(name) VALUES ('Jaecoo synthetic database QA') RETURNING id");
  const foreignWs = await id("INSERT INTO crm.workspaces(name) VALUES ('Unrelated workspace QA') RETURNING id");
  const teamA = await id("INSERT INTO crm.teams(workspace_id,name) VALUES ($1,'Team A') RETURNING id",[ws]);
  const teamB = await id("INSERT INTO crm.teams(workspace_id,name) VALUES ($1,'Team B') RETURNING id",[ws]);
  const user = (name,role,team) => id(`INSERT INTO crm.users(workspace_id,email,full_name,password_hash,role_key,team_id,status)
    VALUES ($1,$2,$3,'qa-hash',$4,$5,'active') RETURNING id`,[ws,`${name}@example.test`,name,role,team]);
  const admin = await user('admin','super_admin',null);
  const manager = await user('manager','sales_manager',teamA);
  const agent = await user('agent','sales_agent',teamA);
  const otherAgent = await user('other-agent','sales_agent',teamB);
  await q("INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES ($1,'New','new')",[ws]);

  const tag = (key,label,workspace=ws) => id(`INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name)
    VALUES ($1,$2,$3) RETURNING id`,[workspace,key,label]);
  const batch = (name,dataset) => id(`INSERT INTO crm.lead_bank_import_batches(workspace_id,source_name,source_sha256,created_by,status,published_at,source_dataset_key)
    VALUES ($1,$2,$3,$4,'published',now(),$5) RETURNING id`,[ws,name,sha(name),admin,dataset]);
  const classify = (recordId,batchId,tagId,dataset,workspace=ws) => q(`INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,mapping_version,classified_by)
    VALUES ($1,$2,$3,$4,$5,'synthetic-qa',$6)`,[workspace,recordId,batchId,tagId,dataset,admin]);
  async function record(batchId,membership,tagId,dataset,{qa='ready',state='available',phone=null}={}) {
    const recordId = await id(`INSERT INTO crm.lead_bank_records(workspace_id,import_batch_id,membership_no,full_name,source_row_hash,qa_status,state)
      VALUES ($1,$2,$3,'Synthetic fixture',$4,$5,$6) RETURNING id`,[ws,batchId,membership,sha(membership),qa,state]);
    if (phone) await q(`INSERT INTO crm.lead_bank_phones(workspace_id,lead_bank_record_id,source_field,raw_number,normalized_e164,validation_status,searchable,is_primary)
      VALUES ($1,$2,'mobile',$3,$3,'valid',true,true)`,[ws,recordId,phone]);
    if (tagId) await classify(recordId,batchId,tagId,dataset);
    return recordId;
  }
  const count = async (actor,target,n,key,source) => (await q('SELECT crm.assign_lead_bank_count($1,$2,$3,$4,$5,$6) result',[ws,actor,target,n,key,source]))[0].result;
  const assign = async (recordId,actor,target,key,source) => (await q('SELECT crm.assign_lead_bank_record($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',
    [ws,recordId,actor,target,key,sha(key),null,null,false,source]))[0].result;
  const btlTag = await tag('bahria_town_lahore','Bahria Town Lahore');
  const suiTag = await tag('sui_gas_housing_society','Sui Gas Housing Society');
  const otherBtlTag = await tag('bahria_town_lahore','Bahria Town Lahore',foreignWs);
  const btlBatch = await batch('BTL QA.xlsx','btl_lahore_register');
  const suiBatch = await batch('Sui QA.xlsx','sui_gas_register');
  const btlReady = await record(btlBatch,'BTL-1',btlTag,'btl_lahore_register',{phone:'+923001230001'});
  const btlReview = await record(btlBatch,'BTL-2',btlTag,'btl_lahore_register',{qa:'review',state:'quarantined'});
  const btlSafe = await record(btlBatch,'BTL-3',btlTag,'btl_lahore_register',{phone:'+923001230006'});
  const suiReady = await record(suiBatch,'SUI-1',suiTag,'sui_gas_register',{phone:'+923001230002'});
  const suiSafe = await record(suiBatch,'SUI-2',suiTag,'sui_gas_register',{phone:'+923001230007'});
  const oldLead = await assign(suiReady,admin,otherAgent,'old-source-assigned','sui_gas_housing_society');
  await assert.rejects(tag('jaecoo','Jaecoo'),/check constraint/i);

  const oldTables = ['society_source_tags','lead_bank_import_batches','lead_bank_records','lead_bank_phones',
    'lead_bank_source_classifications','lead_bank_claim_receipts','lead_bank_assignment_batches','leads',
    'lead_assignment_history','lead_phone_numbers','audit_events'];
  async function snapshot() {
    return Promise.all(oldTables.map(name => q(`SELECT to_jsonb(rowdata) data FROM crm.${name} rowdata ORDER BY to_jsonb(rowdata)::text`)));
  }
  const oldSnapshot = await snapshot();
  const migration = fs.readFileSync(path.join(dir,'061_jaecoo_lead_bank_source.sql'),'utf8');
  await db.exec('BEGIN;');
  try { await db.exec(migration); await db.exec('COMMIT;'); }
  catch (error) { await db.exec('ROLLBACK;'); throw error; }
  assert.deepEqual(await snapshot(),oldSnapshot,'all pre-existing rows/IDs/metadata/ownership must survive byte-equivalently as JSON');
  assert.equal(await assign(suiReady,admin,otherAgent,'old-source-assigned','sui_gas_housing_society'),oldLead,'old receipts still replay');
  assert.equal((await q("SELECT count(*)::int n FROM crm.society_source_tags WHERE tag_key='jaecoo'"))[0].n,0,'migration must not seed unrelated workspaces');

  const jaecooTag = await tag('jaecoo','Jaecoo');
  const catalog = await q('SELECT tag_key,display_name,dataset_key FROM crm.society_source_tags WHERE workspace_id=$1 ORDER BY tag_key',[ws]);
  assert.deepEqual(catalog,[
    {tag_key:'bahria_town_lahore',display_name:'Bahria Town Lahore',dataset_key:'btl_lahore_register'},
    {tag_key:'jaecoo',display_name:'Jaecoo',dataset_key:'jaecoo_register'},
    {tag_key:'sui_gas_housing_society',display_name:'Sui Gas Housing Society',dataset_key:'sui_gas_register'}]);
  assert.equal((await q("SELECT count(*)::int n FROM crm.society_source_tags WHERE workspace_id=$1 AND tag_key='jaecoo'",[foreignWs]))[0].n,0);
  await assert.rejects(tag('unknown','Unknown'),/check constraint/i);
  await assert.rejects(tag('jaecoo','Jaecoo copy'),/unique constraint/i);
  await assert.rejects(q("UPDATE crm.society_source_tags SET dataset_key='btl_lahore_register' WHERE id=$1",[jaecooTag]),error=>error.code==='428C9');
  await assert.rejects(batch('Invalid source.xlsx','unknown_register'),/check constraint/i);

  const jBatch = await batch('Jaecoo synthetic.xlsx','jaecoo_register');
  const j1 = await record(jBatch,'JAECOO-1',jaecooTag,'jaecoo_register',{phone:'+923001230003'});
  const j2 = await record(jBatch,'JAECOO-2',jaecooTag,'jaecoo_register',{phone:'+923001230004'});
  const j3 = await record(jBatch,'JAECOO-3',jaecooTag,'jaecoo_register',{phone:'+923001230005'});
  const jReview = await record(jBatch,'JAECOO-4',jaecooTag,'jaecoo_register',{qa:'review',state:'quarantined'});
  const jShared = await record(jBatch,'JAECOO-5',jaecooTag,'jaecoo_register',{phone:'+923001230001'});
  const jStaged = await record(jBatch,'JAECOO-6',null,null,{state:'staged'});
  await assert.rejects(classify(jStaged,jBatch,btlTag,'jaecoo_register'),/foreign key constraint/i);
  await assert.rejects(classify(jStaged,jBatch,otherBtlTag,'jaecoo_register'),/foreign key constraint/i);
  await assert.rejects(classify(jStaged,btlBatch,jaecooTag,'jaecoo_register'),/foreign key constraint/i);
  await assert.rejects(classify(jStaged,jBatch,btlTag,'btl_lahore_register'),/foreign key constraint/i);
  await assert.rejects(classify(jStaged,jBatch,jaecooTag,'unknown_register'),/check constraint/i);
  await classify(jStaged,jBatch,jaecooTag,'jaecoo_register');
  await assert.rejects(classify(jStaged,jBatch,jaecooTag,'jaecoo_register'),/unique constraint/i);
  await assert.rejects(q('DELETE FROM crm.society_source_tags WHERE id=$1',[jaecooTag]),/foreign key constraint/i);
  await assert.rejects(q("UPDATE crm.lead_bank_import_batches SET source_dataset_key='btl_lahore_register' WHERE id=$1",[jBatch]),/foreign key constraint/i);
  await assert.rejects(q("UPDATE crm.lead_bank_source_classifications SET dataset_key='btl_lahore_register' WHERE lead_bank_record_id=$1",[j1]),/foreign key constraint/i);

  const beforeFail = await snapshot();
  await assert.rejects(assign(j1,manager,agent,'wrong-source-single','bahria_town_lahore'),/LEAD_BANK_SOURCE_MISMATCH/);
  await assert.rejects(assign(btlReady,manager,agent,'wrong-legacy-source-single','jaecoo'),/LEAD_BANK_SOURCE_MISMATCH/);
  await assert.rejects(assign(j1,manager,otherAgent,'wrong-team-single','jaecoo'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(count(manager,otherAgent,1,'wrong-team-count','jaecoo'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(count(agent,agent,1,'wrong-role-count','jaecoo'),/LEAD_BANK_ASSIGN_FORBIDDEN/);
  await assert.rejects(count(manager,agent,1,'unknown-source-count','invented'),/LEAD_BANK_SOURCE_REQUIRED/);
  await assert.rejects(count(manager,agent,4,'insufficient-safe-jaecoo','jaecoo'),/LEAD_BANK_INSUFFICIENT_SAFE_INVENTORY/);
  await assert.rejects(assign(jReview,admin,agent,'jaecoo-quarantine-block','jaecoo'),/LEAD_BANK_RECORD_NOT_AVAILABLE/);
  await assert.rejects(assign(jShared,admin,agent,'jaecoo-shared-block','jaecoo'),/LEAD_BANK_SHARED_PHONE_CONFIRMATION_REQUIRED/);
  await assert.rejects(q('SELECT crm.assign_lead_bank_count($1,$2,$3,1,$4)',[ws,admin,agent,'legacy-count']),/LEAD_BANK_SOURCE_REQUIRED/);
  await assert.rejects(q('SELECT crm.assign_lead_bank_record($1,$2,$3,$4,$5,$6)',[ws,j1,admin,agent,'legacy-single',sha('legacy-single')]),/LEAD_BANK_SOURCE_REQUIRED/);
  assert.deepEqual(await snapshot(),beforeFail,'failed attempts must not generate leads, claims, audit events or receipts');

  const assigned = await count(manager,agent,1,'jaecoo-manager-count','jaecoo');
  assert.equal(assigned.sourceTagKey,'jaecoo'); assert.equal(assigned.assignedCount,1);
  assert.deepEqual(await count(manager,agent,1,'jaecoo-manager-count','jaecoo'),assigned);
  await assert.rejects(count(manager,agent,1,'jaecoo-manager-count','sui_gas_housing_society'),/LEAD_BANK_IDEMPOTENCY_CONFLICT/);
  const claimedByManager = (await q(`SELECT r.id,l.assigned_agent_id,l.created_by,l.external_source,s.tag_key
    FROM crm.lead_bank_records r JOIN crm.leads l ON l.id=r.crm_lead_id
    JOIN crm.lead_bank_source_classifications c ON c.workspace_id=r.workspace_id AND c.lead_bank_record_id=r.id
    JOIN crm.society_source_tags s ON s.workspace_id=c.workspace_id AND s.id=c.source_tag_id
    WHERE l.id=$1`,[assigned.leadIds[0]]))[0];
  assert.ok([j1,j2,j3].includes(claimedByManager.id));
  assert.deepEqual({...claimedByManager,id:undefined},{id:undefined,assigned_agent_id:agent,created_by:manager,external_source:'lead-bank',tag_key:'jaecoo'});
  const remaining = [j1,j2,j3].filter(value => value !== claimedByManager.id);
  const adminLead = await assign(remaining[0],admin,otherAgent,'jaecoo-admin-cross-team','jaecoo');
  assert.equal((await q('SELECT assigned_agent_id FROM crm.leads WHERE id=$1',[adminLead]))[0].assigned_agent_id,otherAgent);
  assert.equal(await assign(remaining[0],admin,otherAgent,'jaecoo-admin-cross-team','jaecoo'),adminLead);
  await q('UPDATE crm.society_source_tags SET active=false WHERE id=$1',[jaecooTag]);
  await assert.rejects(assign(remaining[0],admin,otherAgent,'jaecoo-admin-cross-team','jaecoo'),/LEAD_BANK_SOURCE_MISMATCH/);
  await assert.rejects(count(manager,agent,1,'jaecoo-inactive-count','jaecoo'),/LEAD_BANK_INSUFFICIENT_SAFE_INVENTORY/);
  await q('UPDATE crm.society_source_tags SET active=true WHERE id=$1',[jaecooTag]);
  const selfLead = (await q('SELECT crm.claim_lead_bank_record($1,$2,$3,$4,$5,$6,$7,$8) result',
    [ws,remaining[1],agent,'jaecoo-agent-self-claim',sha('jaecoo-agent-self-claim'),null,null,false]))[0].result;
  assert.equal((await q('SELECT crm_lead_id FROM crm.lead_bank_records WHERE id=$1',[remaining[1]]))[0].crm_lead_id,selfLead);
  assert.equal((await q('SELECT dataset_key FROM crm.lead_bank_source_classifications WHERE lead_bank_record_id=$1',[remaining[1]]))[0].dataset_key,'jaecoo_register');
  const states = new Map((await bankStates()).map(row=>[row.id,row]));
  assert.equal(states.get(btlReady).state,'available'); assert.equal(states.get(btlReview).state,'quarantined');
  assert.equal(states.get(suiReady).crm_lead_id,oldLead); assert.equal(states.get(suiReady).claimed_by,otherAgent);
  assert.equal(states.get(btlSafe).state,'available'); assert.equal(states.get(suiSafe).state,'available');
  assert.equal(states.get(jReview).state,'quarantined'); assert.equal(states.get(jStaged).state,'staged');
  assert.equal(states.get(jShared).state,'available');
  assert.equal((await q(`SELECT count(*)::int n FROM crm.lead_bank_records r JOIN crm.lead_bank_source_classifications c
    ON c.workspace_id=r.workspace_id AND c.lead_bank_record_id=r.id WHERE c.dataset_key='jaecoo_register' AND r.state='claimed'`))[0].n,3);
  // Both original sources must still be allocatable after the new migration.
  const btlAllocation = await count(manager,agent,1,'post-migrate-btl','bahria_town_lahore');
  const suiAllocation = await count(manager,agent,1,'post-migrate-sui','sui_gas_housing_society');
  assert.equal((await q('SELECT crm_lead_id FROM crm.lead_bank_records WHERE id=$1',[btlSafe]))[0].crm_lead_id,btlAllocation.leadIds[0]);
  assert.equal((await q('SELECT crm_lead_id FROM crm.lead_bank_records WHERE id=$1',[suiSafe]))[0].crm_lead_id,suiAllocation.leadIds[0]);
  assert.equal((await q('SELECT state FROM crm.lead_bank_records WHERE id=$1',[jShared]))[0].state,'available');
});
