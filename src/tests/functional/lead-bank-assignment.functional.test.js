const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { metaAttributionRecord, leadOriginRecord } = require('../../../backend/lead-origin');

test('count assignment preserves ownership, source, audit and retry safety', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const directory = path.resolve(__dirname, '../../../db/migrations');
  const required = new Set(['002','008','012','016','017','023','037','043','044','045','046','047','058']);
  for (const file of fs.readdirSync(directory).sort().filter(name => required.has(name.slice(0, 3)))) {
    await db.exec(fs.readFileSync(path.join(directory, file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const query = async (sql, values = []) => (await db.query(sql, values)).rows;
  const [workspace] = await query("INSERT INTO crm.workspaces(name) VALUES ('Synthetic assignment') RETURNING id");
  const [other] = await query("INSERT INTO crm.workspaces(name) VALUES ('Other workspace') RETURNING id");
  const [team] = await query("INSERT INTO crm.teams(workspace_id,name) VALUES ($1,'Sales') RETURNING id", [workspace.id]);
  async function user(email, role, ws = workspace.id, teamId = team.id) {
    return (await query("INSERT INTO crm.users(workspace_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,$2,$2,'test',$3,$4) RETURNING id", [ws,email,role,teamId]))[0].id;
  }
  const admin = await user('admin@qa.test', 'super_admin');
  const agent = await user('agent@qa.test', 'sales_agent');
  const manager = await user('manager@qa.test', 'sales_manager');
  const noTeam = await user('noteam@qa.test', 'sales_agent', workspace.id, null);
  const foreign = await user('foreign@qa.test', 'sales_agent', other.id, null);
  await query("INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES ($1,'New','new')", [workspace.id]);
  const [batch] = await query("INSERT INTO crm.lead_bank_import_batches(workspace_id,source_name,source_sha256,created_by,status,published_at) VALUES ($1,'QA',$2,$3,'published',now()) RETURNING id", [workspace.id,'a'.repeat(64),admin]);
  async function member(n, phone) {
    const [record] = await query("INSERT INTO crm.lead_bank_records(workspace_id,import_batch_id,membership_no,full_name,society_area,plot_no,source_row_hash,qa_status,state) VALUES ($1,$2,$3,$4,'Test Society','P-1',$5,'ready','available') RETURNING id", [workspace.id,batch.id,'M-'+n,'Synthetic '+n,String(n).padStart(64,'b')]);
    if (phone) await query("INSERT INTO crm.lead_bank_phones(workspace_id,lead_bank_record_id,source_field,raw_number,normalized_e164,validation_status,searchable,is_primary) VALUES ($1,$2,'mobile',$3,$3,'valid',true,true)", [workspace.id,record.id,phone]);
    return record.id;
  }
  const first = await member(1, '+923001234561');
  await member(2, '+923001234562');
  await member(3, '+923001234563');
  await member(4, '+923001234563');
  await member(5, null);
  const assign = (actor,target,count,key) => query('SELECT crm.assign_lead_bank_count($1,$2,$3,$4,$5) AS result', [workspace.id,actor,target,count,key]);
  await assert.rejects(assign(manager,agent,1,'qa-manager-key'), /ASSIGN_FORBIDDEN/);
  await assert.rejects(assign(admin,noTeam,1,'qa-no-team-key'), /AGENT_TEAM_REQUIRED/);
  await assert.rejects(assign(admin,foreign,1,'qa-foreign-key'), /TARGET_AGENT_REQUIRED/);
  await assert.rejects(assign(admin,agent,3,'qa-too-many-key'), /INSUFFICIENT_SAFE_INVENTORY/);
  assert.equal((await query('SELECT count(*)::int n FROM crm.leads WHERE workspace_id=$1',[workspace.id]))[0].n, 0);
  const [allocated] = await assign(admin,agent,2,'qa-allocate-key');
  assert.equal(allocated.result.assignedCount, 2);
  assert.deepEqual((await assign(admin,agent,2,'qa-allocate-key'))[0].result, allocated.result);
  await assert.rejects(assign(admin,agent,1,'qa-allocate-key'), /IDEMPOTENCY_CONFLICT/);
  const [lead] = await query("SELECT l.assigned_agent_id,l.assigned_team_id,l.external_source,l.external_lead_id,l.metadata->>'assignment_source' source,l.metadata->>'plot_no' plot,(SELECT count(*)::int FROM crm.lead_phone_numbers p WHERE p.lead_id=l.id AND p.deleted_at IS NULL) phones,(SELECT count(*)::int FROM crm.lead_assignment_history h WHERE h.lead_id=l.id) history FROM crm.leads l JOIN crm.lead_bank_records r ON r.crm_lead_id=l.id WHERE r.id=$1", [first]);
  assert.deepEqual(lead, {assigned_agent_id:agent,assigned_team_id:team.id,external_source:'lead-bank',external_lead_id:'M-1',source:'lead_bank_admin_assignment',plot:'P-1',phones:1,history:1});
  const metaAttribution = metaAttributionRecord(lead);
  assert.equal(metaAttribution, null);
  assert.equal(leadOriginRecord({ externalSource: lead.external_source, metaAttribution }).lead_origin, 'lead_bank');
  await assert.rejects(assign(admin,agent,1,'qa-empty-key'), /INSUFFICIENT_SAFE_INVENTORY/);
});
