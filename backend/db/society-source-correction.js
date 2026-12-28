'use strict';

// Explicit, one-batch correction. A caller must provide a real Super Admin
// session; an arbitrary user ID is never accepted as proof of identity.
const { createHash } = require('node:crypto');
const { TAGS } = require('../society-source-rules');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCES = Object.freeze({
  sui_gas_housing_society: 'sui_gas_register',
  bahria_town_lahore: 'btl_lahore_register'
});
const TAG_FOR_DATASET = Object.freeze(Object.fromEntries(Object.entries(SOURCES).map(([key, value]) => [value, key])));
const REASON_CODES = Object.freeze(['source_identification_error','verified_register_mismatch','documented_other']);

function validateRequest(request) {
  if (!request || !UUID.test(request.workspaceId || '') || !UUID.test(request.batchId || '') ||
      !Object.hasOwn(SOURCES, request.targetSource) || !/^[a-f0-9]{64}$/.test(request.expectedBatchSha256 || '')) {
    throw new Error('SOURCE_CORRECTION_INPUT_INVALID');
  }
  const reasonCode = request.reasonCode;
  const evidenceSha256 = request.evidenceSha256;
  const note = request.note === undefined ? '' : request.note;
  if (!REASON_CODES.includes(reasonCode) || !/^[a-f0-9]{64}$/.test(evidenceSha256 || '') ||
      typeof note !== 'string' || note.length > 500) {
    throw new Error('SOURCE_CORRECTION_EVIDENCE_REQUIRED');
  }
  return { workspaceId: request.workspaceId.toLowerCase(), batchId: request.batchId.toLowerCase(),
    targetSource: request.targetSource, expectedBatchSha256: request.expectedBatchSha256, reasonCode, evidenceSha256, note };
}

async function authorize(client, workspaceId, sessionToken, lock) {
  if (typeof sessionToken !== 'string' || !sessionToken.trim() || sessionToken.length > 4096) throw new Error('SOURCE_CORRECTION_SESSION_REQUIRED');
  const tokenHash = createHash('sha256').update(sessionToken).digest('hex');
  const result = await client.query(`SELECT u.id AS actor_id,s.id AS session_id
    FROM crm.sessions s JOIN crm.users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND u.workspace_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
      AND u.role_key='super_admin' AND u.status='active' AND u.deleted_at IS NULL
      AND coalesce(u.must_change_password,false)=false${lock ? ' FOR SHARE OF s,u' : ''}`, [tokenHash,workspaceId]);
  if (result.rows.length !== 1) throw new Error('SOURCE_CORRECTION_FORBIDDEN');
  return result.rows[0];
}

async function readPlan(client, input, actor, lock) {
  const batches = await client.query(`SELECT id,source_name,source_sha256,status,source_dataset_key,metadata
    FROM crm.lead_bank_import_batches WHERE workspace_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`,
    [input.workspaceId,input.batchId]);
  if (batches.rows.length !== 1) throw new Error('SOURCE_CORRECTION_BATCH_NOT_FOUND');
  const batch = batches.rows[0];
  if (batch.source_sha256 !== input.expectedBatchSha256) throw new Error('SOURCE_CORRECTION_BATCH_HASH_MISMATCH');
  if (!['staged','published'].includes(batch.status) || !Object.hasOwn(TAG_FOR_DATASET, batch.source_dataset_key)) {
    throw new Error('SOURCE_CORRECTION_BATCH_STATE_UNSUPPORTED');
  }
  const originalTag = TAG_FOR_DATASET[batch.source_dataset_key];
  if (originalTag === input.targetSource) throw new Error('SOURCE_CORRECTION_NO_CHANGE');
  if (!batch.metadata || Array.isArray(batch.metadata) || typeof batch.metadata !== 'object' ||
      (batch.metadata.source_tag_key && batch.metadata.source_tag_key !== originalTag)) throw new Error('SOURCE_CORRECTION_BATCH_CONFLICT');

  // Lock all member rows first, in the same direction as count allocation.
  // The batch row lock also prevents incoming FK references while rows are read.
  if (lock) {
    await client.query(`SELECT id FROM crm.lead_bank_records WHERE workspace_id=$1 AND import_batch_id=$2 ORDER BY id FOR UPDATE`, [input.workspaceId,input.batchId]);
    // The reviewed digest includes current owner/team and deletion state. Keep
    // every linked lead stable through the comparison and correction commit.
    await client.query(`SELECT l.id FROM crm.leads l
      WHERE l.workspace_id=$1 AND l.id IN (SELECT r.crm_lead_id FROM crm.lead_bank_records r
        WHERE r.workspace_id=$1 AND r.import_batch_id=$2 AND r.crm_lead_id IS NOT NULL)
      ORDER BY l.id FOR SHARE OF l`, [input.workspaceId,input.batchId]);
    await client.query(`SELECT lead_bank_record_id FROM crm.lead_bank_source_classifications WHERE workspace_id=$1 AND import_batch_id=$2 ORDER BY lead_bank_record_id FOR UPDATE`, [input.workspaceId,input.batchId]);
  }
  const tags = await client.query(`SELECT id,tag_key,dataset_key,display_name,active FROM crm.society_source_tags
    WHERE workspace_id=$1 AND tag_key=ANY($2::text[]) ORDER BY tag_key${lock ? ' FOR UPDATE' : ''}`,
    [input.workspaceId,[originalTag,input.targetSource]]);
  if (tags.rows.some(row => !row.active || !TAGS.some(tag => tag.key === row.tag_key && tag.label === row.display_name))) {
    throw new Error('SOURCE_CORRECTION_TAG_CONFLICT');
  }
  const rows = (await client.query(`SELECT r.id,r.version,r.state,r.qa_status,r.claimed_by,r.claimed_team_id,r.crm_lead_id,
      l.workspace_id AS lead_workspace_id,l.assigned_agent_id AS current_agent_id,l.assigned_team_id AS current_team_id,l.deleted_at AS lead_deleted_at,
      sc.source_tag_id,sc.dataset_key,sc.source_category,sc.mapping_version,sc.classified_at,sc.classified_by
    FROM crm.lead_bank_records r
    LEFT JOIN crm.leads l ON l.id=r.crm_lead_id
    LEFT JOIN crm.lead_bank_source_classifications sc ON sc.workspace_id=r.workspace_id AND sc.lead_bank_record_id=r.id AND sc.import_batch_id=r.import_batch_id
    WHERE r.workspace_id=$1 AND r.import_batch_id=$2 ORDER BY r.id`, [input.workspaceId,input.batchId])).rows;
  if (!rows.length) throw new Error('SOURCE_CORRECTION_EMPTY_BATCH');
  const sourceTag = tags.rows.find(row => row.tag_key === originalTag);
  if (rows.some(row => row.state === 'claimed' && (!row.crm_lead_id || row.lead_workspace_id !== input.workspaceId)) ||
      rows.some(row => row.source_tag_id && (!sourceTag || row.source_tag_id !== sourceTag.id || row.dataset_key !== batch.source_dataset_key))) {
    throw new Error('SOURCE_CORRECTION_RECORD_CONFLICT');
  }
  const totalClassified = (await client.query(`SELECT count(*)::integer AS n FROM crm.lead_bank_source_classifications
    WHERE workspace_id=$1 AND import_batch_id=$2`, [input.workspaceId,input.batchId])).rows[0].n;
  const classified = rows.filter(row => row.source_tag_id !== null);
  if (classified.length !== totalClassified) throw new Error('SOURCE_CORRECTION_RECORD_CONFLICT');
  const snapshot = { version:1,request:input,actor,batch,tags:tags.rows,rows };
  // Only serializable data is digested; credentials are excluded.
  const digest = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return { ...snapshot, rowsDigestSha256:digest, total:rows.length, classified:classified.length, unclassified:rows.length-classified.length };
}

async function withTransaction(client, mode, work) {
  await client.query(mode === 'preview' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN ISOLATION LEVEL SERIALIZABLE');
  try {
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='60s'");
    const result = await work();
    await client.query(mode === 'preview' ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
}

async function previewSourceCorrection(client, request, sessionToken) {
  const input = validateRequest(request);
  return withTransaction(client, 'preview', async () => readPlan(client,input,await authorize(client,input.workspaceId,sessionToken,false),false));
}

async function applySourceCorrection(client, request, sessionToken, expectedDigest) {
  const input = validateRequest(request);
  if (!/^[a-f0-9]{64}$/.test(expectedDigest || '')) throw new Error('SOURCE_CORRECTION_DIGEST_REQUIRED');
  return withTransaction(client, 'apply', async () => {
    const actor = await authorize(client,input.workspaceId,sessionToken,true);
    const plan = await readPlan(client,input,actor,true);
    if (plan.rowsDigestSha256 !== expectedDigest) throw new Error('SOURCE_CORRECTION_PLAN_STALE');
    const target = TAGS.find(tag => tag.key === input.targetSource);
    const targetRows = await client.query(`INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name)
      VALUES($1,$2,$3) ON CONFLICT(workspace_id,tag_key) DO NOTHING RETURNING id`, [input.workspaceId,target.key,target.label]);
    const existingTarget = plan.tags.find(tag => tag.tag_key === input.targetSource);
    const targetId = existingTarget?.id || targetRows.rows[0]?.id;
    if (!targetId) throw new Error('SOURCE_CORRECTION_TAG_CONFLICT');

    // The source FKs are immediate. Preserve complete classification rows in a
    // private temporary table, then delete/change/reinsert within one transaction.
    await client.query(`CREATE TEMP TABLE source_correction_rows ON COMMIT DROP AS
      SELECT * FROM crm.lead_bank_source_classifications WHERE workspace_id=$1 AND import_batch_id=$2`, [input.workspaceId,input.batchId]);
    const removed = await client.query('DELETE FROM crm.lead_bank_source_classifications WHERE workspace_id=$1 AND import_batch_id=$2 RETURNING lead_bank_record_id', [input.workspaceId,input.batchId]);
    if (removed.rows.length !== plan.classified) throw new Error('SOURCE_CORRECTION_RECORD_CONFLICT');
    const changed = await client.query(`UPDATE crm.lead_bank_import_batches
      SET source_dataset_key=$3,metadata=metadata || jsonb_build_object('source_tag_key',$4::text)
      WHERE workspace_id=$1 AND id=$2 AND source_dataset_key=$5 RETURNING id`,
      [input.workspaceId,input.batchId,SOURCES[input.targetSource],input.targetSource,plan.batch.source_dataset_key]);
    if (changed.rows.length !== 1) throw new Error('SOURCE_CORRECTION_BATCH_CONFLICT');
    const restored = await client.query(`INSERT INTO crm.lead_bank_source_classifications
      (workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,source_category,mapping_version,classified_at,classified_by)
      SELECT workspace_id,lead_bank_record_id,import_batch_id,$1,$2,source_category,mapping_version,classified_at,classified_by
      FROM source_correction_rows ORDER BY lead_bank_record_id RETURNING lead_bank_record_id`, [targetId,SOURCES[input.targetSource]]);
    if (restored.rows.length !== plan.classified) throw new Error('SOURCE_CORRECTION_RECORD_CONFLICT');
    await client.query(`INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,before_data,after_data)
      VALUES($1,$2,'lead_bank_source_corrected','lead_bank_import_batch',$3,$4::jsonb,$5::jsonb)`,
      [input.workspaceId,actor.actor_id,input.batchId,
        JSON.stringify({sourceTag:TAG_FOR_DATASET[plan.batch.source_dataset_key],datasetKey:plan.batch.source_dataset_key,classified:plan.classified}),
        JSON.stringify({sourceTag:input.targetSource,datasetKey:SOURCES[input.targetSource],classified:plan.classified,
          batchSha256:input.expectedBatchSha256,reviewedDigest:expectedDigest,reasonCode:input.reasonCode,evidenceSha256:input.evidenceSha256,sessionId:actor.session_id})]);
    return {batchId:input.batchId,total:plan.total,classified:plan.classified,unclassified:plan.unclassified,sourceTag:input.targetSource,reviewedDigest:expectedDigest};
  });
}

module.exports = { validateRequest, previewSourceCorrection, applySourceCorrection };
