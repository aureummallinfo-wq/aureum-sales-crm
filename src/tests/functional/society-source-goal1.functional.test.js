const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { getSocietySourceSummary } = require('../../../backend/db/society-source-summary');
const { previewSourceBackfill, validateManifest } = require('../../../backend/db/society-source-dry-run');
const { classify, TAGS } = require('../../../backend/society-source-rules');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const vm = require('node:vm');

const w1='10000000-0000-0000-0000-000000000001', w2='10000000-0000-0000-0000-000000000002';
const b1='20000000-0000-0000-0000-000000000001', b2='20000000-0000-0000-0000-000000000002', b3='20000000-0000-0000-0000-000000000003';
const tag1='30000000-0000-0000-0000-000000000001', tag2='30000000-0000-0000-0000-000000000002';
const rec=n=>`40000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const lead1='50000000-0000-0000-0000-000000000001', lead2='50000000-0000-0000-0000-000000000002';

async function fixture(t) {
  const db = new PGlite(); t.after(()=>db.close());
  await db.exec(`CREATE SCHEMA crm;
    CREATE TABLE crm.workspaces(id uuid PRIMARY KEY);
    CREATE TABLE crm.users(id uuid PRIMARY KEY,workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),deleted_at timestamptz);
    CREATE TABLE crm.leads(id uuid PRIMARY KEY,workspace_id uuid NOT NULL,assigned_agent_id uuid,deleted_at timestamptz,assigned_team_id uuid);
    CREATE TABLE crm.lead_bank_import_batches(id uuid PRIMARY KEY,workspace_id uuid NOT NULL,source_sha256 text NOT NULL,status text NOT NULL,source_name text NOT NULL);
    CREATE TABLE crm.lead_bank_records(id uuid PRIMARY KEY,workspace_id uuid NOT NULL,import_batch_id uuid NOT NULL,state text NOT NULL,qa_status text NOT NULL,society_area text,raw_row jsonb NOT NULL DEFAULT '{}'::jsonb,crm_lead_id uuid);
    INSERT INTO crm.workspaces VALUES ('${w1}'),('${w2}');
    INSERT INTO crm.users(id,workspace_id) VALUES ('${tag1}','${w1}'),('${tag2}','${w1}');
    INSERT INTO crm.leads(id,workspace_id,assigned_agent_id) VALUES ('${lead1}','${w1}','${tag1}'),('${lead2}','${w1}','${tag2}');
    INSERT INTO crm.lead_bank_import_batches VALUES ('${b1}','${w1}','${'a'.repeat(64)}','published','BTL_Lead_Bank_Stage_01.xlsx'),('${b2}','${w1}','${'b'.repeat(64)}','staged','BTL_Lead_Bank_Stage_02.xlsx'),('${b3}','${w2}','${'c'.repeat(64)}','published','BTL_Lead_Bank_Stage_03.xlsx');`);
  await db.exec(fs.readFileSync(path.join(__dirname,'../../../db/migrations/059_society_source_tags.sql'),'utf8'));
  await db.exec(`UPDATE crm.lead_bank_import_batches SET source_dataset_key='btl_lahore_register';
    INSERT INTO crm.society_source_tags(id,workspace_id,tag_key,display_name) VALUES ('${tag1}','${w1}','bahria_town_lahore','Bahria Town Lahore'),('${tag2}','${w2}','bahria_town_lahore','Bahria Town Lahore');
    INSERT INTO crm.lead_bank_records(id,workspace_id,import_batch_id,state,qa_status,society_area,raw_row) VALUES
      ('${rec(1)}','${w1}','${b1}','available','ready','Bahria Orchard','{}'),
      ('${rec(2)}','${w1}','${b1}','claimed','ready','Bahria Orchard','{}'),
      ('${rec(3)}','${w1}','${b1}','quarantined','review',NULL,'{"Source Society / Area":"Bahria Orchard"}'),
      ('${rec(4)}','${w1}','${b1}','quarantined','review','Unknown','{}'),
      ('${rec(5)}','${w1}','${b2}','staged','duplicate','Bahria Orchard','{}'),
      ('${rec(6)}','${w2}','${b3}','available','ready','Bahria Town Lahore','{}');
    UPDATE crm.lead_bank_records SET crm_lead_id='${lead2}' WHERE id='${rec(2)}';
    INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,mapping_version) VALUES
      ('${w1}','${rec(1)}','${b1}','${tag1}','btl_lahore_register','v1'),
      ('${w1}','${rec(2)}','${b1}','${tag1}','btl_lahore_register','v1'),
      ('${w1}','${rec(3)}','${b1}','${tag1}','btl_lahore_register','v1'),
      ('${w1}','${rec(5)}','${b2}','${tag1}','btl_lahore_register','v1');`);
  return db;
}

test('summary uses current states, excludes staged duplicates and reports unclassified coverage', async t=>{
  const db=await fixture(t);
  const summary=await getSocietySourceSummary({query:async(q,p)=>(await db.query(q,p)).rows},w1);
  assert.deepEqual(summary.coverage,{eligible:4,classified:3,unclassified:1});
  assert.equal(summary.tags.length,1);
  const { total, assigned, available, under_review } = summary.tags[0];
  assert.deepEqual({total,assigned,available,under_review},{total:3,assigned:1,available:1,under_review:1});
  await db.query("UPDATE crm.lead_bank_records SET state='claimed',crm_lead_id=$2 WHERE id=$1",[rec(1),lead1]);
  const refreshed=await getSocietySourceSummary({query:async(q,p)=>(await db.query(q,p)).rows},w1);
  assert.equal(refreshed.tags[0].assigned,2); assert.equal(refreshed.tags[0].available,0);
});

test('database rejects cross-workspace, wrong-batch, wrong-source and duplicate classifications', async t=>{
  const db=await fixture(t);
  const insert='INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,mapping_version) VALUES ($1,$2,$3,$4,$5,$6)';
  await assert.rejects(db.query(insert,[w1,rec(4),b1,tag2,'btl_lahore_register','v1']));
  await assert.rejects(db.query(insert,[w1,rec(4),b2,tag1,'btl_lahore_register','v1']));
  await assert.rejects(db.query(insert,[w1,rec(1),b1,tag1,'btl_lahore_register','v1']));
  await assert.rejects(db.query(insert,[w1,rec(4),b1,tag1,'sui_gas_register','v1']));
  await assert.rejects(db.query("UPDATE crm.lead_bank_source_classifications SET dataset_key='sui_gas_register' WHERE lead_bank_record_id=$1",[rec(1)]));
  await assert.rejects(db.query("UPDATE crm.society_source_tags SET tag_key='sui_gas_housing_society' WHERE id=$1",[tag1]));
  await assert.rejects(db.query("INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name) VALUES ($1,'bahria_orchard','Bahria Orchard')",[w1]));
  const sui=(await db.query("INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name) VALUES ($1,'sui_gas_housing_society','Sui Gas Housing Society') RETURNING id",[w1])).rows[0].id;
  await assert.rejects(db.query(insert,[w1,rec(4),b1,sui,'sui_gas_register','v1']));
  await assert.rejects(db.query("UPDATE crm.lead_bank_import_batches SET source_dataset_key='sui_gas_register' WHERE id=$1",[b1]));
  const counts=await db.query('SELECT state,qa_status FROM crm.lead_bank_records WHERE id=$1',[rec(3)]);
  assert.deepEqual(counts.rows[0],{state:'quarantined',qa_status:'review'});
});

test('dry run requires published verified hashes and reports unresolved categories without changes', async t=>{
  const db=await fixture(t);
  const manifest=[{sha256:'a'.repeat(64),datasetKey:'btl_lahore_register',sourceName:'BTL_Lead_Bank_Stage_01.xlsx'}];
  const before=(await db.query('SELECT count(*)::int AS n FROM crm.lead_bank_source_classifications')).rows[0].n;
  const result=await previewSourceBackfill(db,w1,manifest);
  assert.equal(result.candidateOnly,true); assert.equal(result.verifiedBatches,1);
  assert.deepEqual(result.rows.find(x=>x.tag_key==='bahria_town_lahore'),{tag_key:'bahria_town_lahore',total:4,assigned:1,available:1,under_review:2,excluded_other:0});
  assert.equal(result.rows.some(x=>x.tag_key===null),false);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM crm.lead_bank_source_classifications')).rows[0].n,before);
  await db.query("INSERT INTO crm.lead_bank_records(id,workspace_id,import_batch_id,state,qa_status,society_area,raw_row) VALUES ($1,$2,$3,'quarantined','review','Bahria Orchard',$4::jsonb)",[rec(7),w1,b1,JSON.stringify({'Source Society / Area':'Bahria Town Lahore'})]);
  const conflict=await previewSourceBackfill(db,w1,manifest);
  assert.equal(conflict.rows.some(x=>x.tag_key===null),false);
  assert.equal(conflict.rows.find(x=>x.tag_key==='bahria_town_lahore').under_review,3);
  await assert.rejects(previewSourceBackfill(db,w1,[{sha256:'b'.repeat(64),datasetKey:'btl_lahore_register',sourceName:'BTL_Lead_Bank_Stage_02.xlsx'}]),/published batch/);
  await assert.rejects(previewSourceBackfill(db,w2,manifest),/published batch/);
  assert.throws(()=>validateManifest([manifest[0],manifest[0]]),/Duplicate/);
  assert.throws(()=>validateManifest([{...manifest[0],datasetKey:'sui_gas_register'}]),/filename/);
  await assert.rejects(previewSourceBackfill(db,w1,[{...manifest[0],sourceName:'BTL_Lead_Bank_Stage_09.xlsx'}]),/published batch/);
});

test('approved source choices preserve dataset versus geography',()=>{
  assert.equal(classify('btl_lahore_register','Overseas Enclave'),'bahria_town_lahore');
  assert.equal(classify('btl_lahore_register','Bahria Orchard'),'bahria_town_lahore');
  assert.equal(classify('btl_lahore_register','Awami Villas'),'bahria_town_lahore');
  assert.equal(classify('sui_gas_register','Johar Town'),'sui_gas_housing_society');
  assert.equal(classify('btl_lahore_register','unknown'),'bahria_town_lahore');
  assert.equal(classify('unverified','Bahria Orchard'),null);
  assert.equal(TAGS.length,2);
});

test('source summary permits Super Admin and Sales Manager, scoped to the API workspace',async()=>{
  let calls=0; let workspace;
  const api=createRelationalApi({workspaceId:w1,repository:{listSocietySourceSummary:async w=>{calls++;workspace=w;return {tags:[],coverage:{}};}},json:(res,status,body)=>{res.status=status;res.body=body;return true;}});
  for(const role of ['sales_agent','project_manager']) {
    const res={}; await api.handle({method:'GET'},res,new URL('/api/lead-bank/source-tags/summary','http://local'),{id:'a',role,screen_access:['lead-bank']}); assert.equal(res.status,403);
  }
  assert.equal(calls,0);
  const res={};await api.handle({method:'GET'},res,new URL('/api/lead-bank/source-tags/summary','http://local'),{id:'admin',role:'super_admin',screen_access:['lead-bank']});
  assert.equal(res.status,200); assert.equal(calls,1); assert.equal(workspace,w1);
  const manager={};await api.handle({method:'GET'},manager,new URL('/api/lead-bank/source-tags/summary','http://local'),{id:'manager',role:'sales_manager',screen_access:['lead-bank']});
  assert.equal(manager.status,200);assert.equal(calls,2);
});

test('real Lead Bank assignment preserves source association and updates summary',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  const directory=path.resolve(__dirname,'../../../db/migrations');
  const required=new Set(['002','008','012','016','017','023','037','043','044','045','046','047','058','059','060']);
  for(const file of fs.readdirSync(directory).sort().filter(name=>required.has(name.slice(0,3)))) {
    await db.exec(fs.readFileSync(path.join(directory,file),'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;',''));
  }
  const q=async(text,params=[]) => (await db.query(text,params)).rows;
  const workspace=(await q("INSERT INTO crm.workspaces(name) VALUES ('Source tags QA') RETURNING id"))[0].id;
  const team=(await q("INSERT INTO crm.teams(workspace_id,name) VALUES ($1,'Sales') RETURNING id",[workspace]))[0].id;
  const users=await q("INSERT INTO crm.users(workspace_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'tag-admin@qa.test','Admin','hash','super_admin',$2),($1,'tag-agent@qa.test','Agent','hash','sales_agent',$2) RETURNING id,role_key",[workspace,team]);
  const admin=users.find(x=>x.role_key==='super_admin').id, agent=users.find(x=>x.role_key==='sales_agent').id;
  await q("INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES ($1,'New','new')",[workspace]);
  const batch=(await q("INSERT INTO crm.lead_bank_import_batches(workspace_id,source_name,source_sha256,created_by,status,published_at,source_dataset_key) VALUES ($1,'QA',$2,$3,'published',now(),'btl_lahore_register') RETURNING id",[workspace,'a'.repeat(64),admin]))[0].id;
  const record=(await q("INSERT INTO crm.lead_bank_records(workspace_id,import_batch_id,membership_no,full_name,society_area,source_row_hash,qa_status,state) VALUES ($1,$2,'SOURCE-1','Synthetic','Bahria Orchard',$3,'ready','available') RETURNING id",[workspace,batch,'b'.repeat(64)]))[0].id;
  await q("INSERT INTO crm.lead_bank_phones(workspace_id,lead_bank_record_id,source_field,raw_number,normalized_e164,validation_status,searchable,is_primary) VALUES ($1,$2,'mobile','+923001234561','+923001234561','valid',true,true)",[workspace,record]);
  const tag=(await q("INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name) VALUES ($1,'bahria_town_lahore','Bahria Town Lahore') RETURNING id",[workspace]))[0].id;
  await q("INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,mapping_version) VALUES ($1,$2,$3,$4,'btl_lahore_register','v1')",[workspace,record,batch,tag]);
  await assert.rejects(q("SELECT crm.assign_lead_bank_count($1,$2,$3,1,'source-tag-old-key')",[workspace,admin,agent]),/LEAD_BANK_SOURCE_REQUIRED/);
  await assert.rejects(q("SELECT crm.assign_lead_bank_count($1,$2,$3,1,'source-tag-wrong-key','sui_gas_housing_society')",[workspace,admin,agent]),/LEAD_BANK_INSUFFICIENT_SAFE_INVENTORY/);
  await q("SELECT crm.assign_lead_bank_count($1,$2,$3,1,'source-tag-qa-key','bahria_town_lahore')",[workspace,admin,agent]);
  await assert.rejects(q("SELECT crm.assign_lead_bank_count($1,$2,$3,1,'source-tag-qa-key','sui_gas_housing_society')",[workspace,admin,agent]),/LEAD_BANK_IDEMPOTENCY_CONFLICT/);
  const summary=await getSocietySourceSummary({query:q},workspace);
  assert.equal(summary.tags[0].total,1);assert.equal(summary.tags[0].assigned,1);assert.equal(summary.tags[0].available,0);
  const [result]=await q("SELECT r.state,l.external_source,l.assigned_agent_id,c.source_tag_id FROM crm.lead_bank_records r JOIN crm.leads l ON l.id=r.crm_lead_id JOIN crm.lead_bank_source_classifications c ON c.lead_bank_record_id=r.id WHERE r.id=$1",[record]);
  assert.deepEqual(result,{state:'claimed',external_source:'lead-bank',assigned_agent_id:agent,source_tag_id:tag});
  const self=(await q("INSERT INTO crm.lead_bank_records(workspace_id,import_batch_id,membership_no,full_name,society_area,source_row_hash,qa_status,state) VALUES ($1,$2,'SOURCE-2','Synthetic Two','Bahria Orchard',$3,'ready','available') RETURNING id",[workspace,batch,'c'.repeat(64)]))[0].id;
  await q("INSERT INTO crm.lead_bank_phones(workspace_id,lead_bank_record_id,source_field,raw_number,normalized_e164,validation_status,searchable,is_primary) VALUES ($1,$2,'mobile','+923001234562','+923001234562','valid',true,true)",[workspace,self]);
  await q("INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,mapping_version) VALUES ($1,$2,$3,$4,'btl_lahore_register','v1')",[workspace,self,batch,tag]);
  const claim=()=>q("SELECT crm.claim_lead_bank_record($1,$2,$3,$4,$5,1,NULL,false) AS id",[workspace,self,agent,'source-self-claim-key','d'.repeat(64)]);
  const first=await claim();const repeated=await claim();assert.deepEqual(repeated,first);
  const updated=await getSocietySourceSummary({query:q},workspace);
  assert.equal(updated.tags[0].total,2);assert.equal(updated.tags[0].assigned,2);assert.equal(updated.tags[0].available,0);
});

test('admin UI shows source counts and unclassified coverage without exposing it to agents',async()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/features/lead-bank/lead-bank-module.js'),'utf8');
  const state={role:'SUPER_ADMIN',screen:'lead-bank'};
  const endpoints=[];
  const context={state,window:{},sessionStorage:{getItem:()=>null,removeItem(){},setItem(){}},document:{addEventListener(){}},
    pageHeader:()=>'',render(){},URLSearchParams,apiFetch:async url=>{endpoints.push(url);if(url.endsWith('/summary'))return {data:{tags:[{display_name:'Sui Gas',total:5,assigned:1,available:3,under_review:1}],coverage:{unclassified:2,eligible:7}}};return {data:[]};}};
  vm.runInNewContext(source,context);await context.window.loadLeadBank();
  const html=context.window.renderLeadBank();
  assert.match(html,/Society source counts/);assert.match(html,/Sui Gas/);assert.match(html,/Unclassified: 2 of 7/);
  assert.match(html,/name="source_tag_key"/);assert.match(html,/Sui Gas Housing Society/);assert.match(html,/Bahria Town Lahore/);
  assert.ok(endpoints.includes('/api/lead-bank/source-tags/summary'));
  state.role='SALES_AGENT';assert.doesNotMatch(context.window.renderLeadBank(),/Society source counts/);
});
