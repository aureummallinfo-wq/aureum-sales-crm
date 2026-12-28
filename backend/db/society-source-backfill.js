'use strict';

const { buildRecordPlan } = require('./society-source-record-plan');
const { VERSION } = require('../society-source-rules');

// Caller must use one serializable transaction. Locks protect the reviewed snapshot
// through insertion; no Lead Bank or CRM lead rows are changed.
async function applyVerifiedSourcePlan(client, workspaceId, manifest, expectedDigest, actorId, deployment = null) {
  if (!/^[a-f0-9]{64}$/.test(expectedDigest || '')) throw new Error('SOURCE_PLAN_DIGEST_REQUIRED');
  const systemActor = !actorId && deployment && deployment.system === 'github-actions'
    && /^[a-f0-9]{40}$/.test(deployment.releaseSha || '')
    && /^[1-9][0-9]{0,19}$/.test(deployment.runId || '');
  if ((!actorId && !systemActor) || (actorId && deployment)) throw new Error('SOURCE_BACKFILL_ACTOR_REQUIRED');
  await client.query('LOCK TABLE crm.lead_bank_import_batches, crm.lead_bank_records, crm.leads IN SHARE MODE');
  await client.query('LOCK TABLE crm.society_source_tags, crm.lead_bank_source_classifications IN SHARE ROW EXCLUSIVE MODE');
  if (actorId) {
    const actor = await client.query("SELECT id FROM crm.users WHERE workspace_id=$1 AND id=$2 AND role_key='super_admin' AND status='active' AND deleted_at IS NULL", [workspaceId,actorId]);
    if (actor.rows.length !== 1) throw new Error('SOURCE_BACKFILL_FORBIDDEN');
  }
  const plan = await buildRecordPlan(client, workspaceId, manifest);
  if (plan.rowsDigestSha256 !== expectedDigest) throw new Error('SOURCE_PLAN_STALE');
  if (plan.rows.some(row => row.disposition !== 'candidate')) throw new Error('SOURCE_PLAN_REQUIRES_REVIEW');
  // Establish batch sources only from the same verified filename/hash manifest.
  // A different existing source is a conflict, never an automatic correction.
  const batchManifest = JSON.stringify(plan.batches);
  const batchSources = await client.query(`WITH manifest AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(sha256 text,dataset_key text,source_name text)
  ) SELECT b.source_dataset_key,m.dataset_key FROM manifest m
    JOIN crm.lead_bank_import_batches b ON b.workspace_id=$1 AND b.source_sha256=m.sha256
      AND b.source_name=m.source_name AND b.status='published'`, [workspaceId,batchManifest]);
  if (batchSources.rows.length !== plan.verifiedBatches || batchSources.rows.some(row =>
    row.source_dataset_key !== null && row.source_dataset_key !== row.dataset_key)) throw new Error('SOURCE_BATCH_CONFLICT');
  await client.query(`WITH manifest AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(sha256 text,dataset_key text,source_name text)
  ) UPDATE crm.lead_bank_import_batches b SET source_dataset_key=m.dataset_key FROM manifest m
    WHERE b.workspace_id=$1 AND b.source_sha256=m.sha256 AND b.source_name=m.source_name
      AND b.status='published' AND b.source_dataset_key IS NULL`, [workspaceId,batchManifest]);
  const tags = [
    ['sui_gas_housing_society','Sui Gas Housing Society'],
    ['bahria_town_lahore','Bahria Town Lahore']
  ];
  for (const [key,label] of tags) {
    await client.query(`INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name)
      VALUES ($1,$2,$3) ON CONFLICT (workspace_id,tag_key) DO NOTHING`, [workspaceId,key,label]);
  }
  const existing = await client.query(`SELECT sc.lead_bank_record_id,st.tag_key,st.active,sc.dataset_key,sc.import_batch_id,sc.source_category,sc.mapping_version
    FROM crm.lead_bank_source_classifications sc JOIN crm.society_source_tags st
      ON st.workspace_id=sc.workspace_id AND st.id=sc.source_tag_id WHERE sc.workspace_id=$1`, [workspaceId]);
  const byId = new Map(existing.rows.map(row => [row.lead_bank_record_id,row]));
  for (const row of plan.rows) {
    const current = byId.get(row.record_id);
    if (current && (!current.active || current.tag_key !== row.tag_key || current.dataset_key !== row.dataset_key || current.import_batch_id !== row.import_batch_id || current.source_category !== (row.raw_category || row.category || null) || current.mapping_version !== VERSION)) throw new Error('SOURCE_EXISTING_CONFLICT');
  }
  let inserted = 0;
  for (let i=0; i<plan.rows.length; i+=1000) {
    const items = plan.rows.slice(i,i+1000).map(row => ({id:row.record_id,batch:row.import_batch_id,key:row.tag_key,dataset:row.dataset_key,category:row.raw_category || row.category}));
    const result = await client.query(`INSERT INTO crm.lead_bank_source_classifications
      (workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,source_category,mapping_version,classified_by)
      SELECT $1,x.id,x.batch,t.id,x.dataset,x.category,$3,$4::uuid
      FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,batch uuid,key text,dataset text,category text)
      JOIN crm.society_source_tags t ON t.workspace_id=$1 AND t.tag_key=x.key AND t.active
      ON CONFLICT (workspace_id,lead_bank_record_id) DO NOTHING RETURNING lead_bank_record_id`,
      [workspaceId,JSON.stringify(items),VERSION,actorId || null]);
    inserted += result.rows.length;
  }
  const expectedExisting = plan.rows.filter(row => byId.has(row.record_id)).length;
  if (inserted + expectedExisting !== plan.rows.length) throw new Error('SOURCE_BACKFILL_INCOMPLETE');
  await client.query(`INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
    VALUES ($1,$2::uuid,'lead_bank_sources_backfilled','workspace',$1,$3::jsonb)`,
    [workspaceId,actorId || null,JSON.stringify({mappingVersion:VERSION,digest:expectedDigest,total:plan.rows.length,inserted,
      operator: systemActor ? { type:'deployment_system', system:'github-actions', releaseSha:deployment.releaseSha, runId:deployment.runId } : { type:'crm_user', userId:actorId }})]);
  return {total:plan.rows.length,inserted,alreadyClassified:expectedExisting,digest:expectedDigest};
}
module.exports = { applyVerifiedSourcePlan };
