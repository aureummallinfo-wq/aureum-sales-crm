'use strict';

// Candidate record plan only: this module contains no database writes.
const { CATEGORIES, VERSION } = require('../society-source-rules');
const { validateManifest, VERIFY_SQL } = require('./society-source-dry-run');
const { createHash } = require('node:crypto');

const PLAN_SQL = `
WITH manifest AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(sha256 text,dataset_key text,source_name text)),
rules AS (SELECT * FROM jsonb_to_recordset($3::jsonb) AS x(category text,tag_key text)),
source AS (
 SELECT r.id AS record_id,r.import_batch_id,r.version,r.state,r.qa_status,r.crm_lead_id,r.claimed_by,
        l.assigned_agent_id AS current_agent_id,l.workspace_id AS lead_workspace_id,l.deleted_at AS lead_deleted_at,
        m.dataset_key,nullif(btrim(r.society_area),'') AS category,
        nullif(btrim(r.raw_row->>'Source Society / Area'),'') AS raw_category
 FROM manifest m JOIN crm.lead_bank_import_batches b
   ON b.workspace_id=$1 AND b.source_sha256=m.sha256 AND b.source_name=m.source_name AND b.status='published'
 JOIN crm.lead_bank_records r ON r.workspace_id=b.workspace_id AND r.import_batch_id=b.id
 LEFT JOIN crm.leads l ON l.id=r.crm_lead_id
), mapped AS (
 SELECT s.*,CASE WHEN s.dataset_key='sui_gas_register' THEN 'sui_gas_housing_society'
      WHEN s.dataset_key='btl_lahore_register' THEN 'bahria_town_lahore'
      ELSE NULL END AS tag_key
 FROM source s LEFT JOIN rules ON rules.category=coalesce(s.category,s.raw_category)
)
SELECT record_id,import_batch_id,version,state,qa_status,crm_lead_id,claimed_by,current_agent_id,
       dataset_key,category,raw_category,tag_key,
       (category IS NOT NULL AND raw_category IS NOT NULL AND category<>raw_category) AS category_conflict,
       CASE WHEN NOT ((state IN ('available','claimed') AND qa_status='ready') OR (state='quarantined' AND qa_status='review')) THEN 'excluded_state'
            WHEN tag_key IS NULL THEN 'unresolved_category'
            WHEN state='claimed' AND (crm_lead_id IS NULL OR lead_workspace_id IS DISTINCT FROM $1::uuid OR lead_deleted_at IS NOT NULL OR current_agent_id IS NULL) THEN 'invalid_lead_link'
            ELSE 'candidate' END AS disposition
FROM mapped ORDER BY record_id`;

async function buildRecordPlan(client, workspaceId, manifest) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId || '')) throw new Error('A valid workspace UUID is required.');
  const verified = validateManifest(manifest);
  const json = JSON.stringify(verified);
  const check = (await client.query(VERIFY_SQL, [workspaceId, json])).rows[0];
  if (!check || check.expected !== verified.length || check.found !== verified.length || check.published !== verified.length) throw new Error('Manifest did not match exactly one published batch per hash in the selected workspace.');
  const rules = Object.entries(CATEGORIES).map(([category, tag_key]) => ({category, tag_key}));
  const rows = (await client.query(PLAN_SQL, [workspaceId, json, JSON.stringify(rules)])).rows;
  const summary = {};
  for (const row of rows) summary[row.disposition] = (summary[row.disposition] || 0) + 1;
  const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return {planVersion: 1, candidateOnly: true, workspaceId, mappingVersion: VERSION,
    verifiedBatches: check.found, batches: verified, rowsDigestSha256: digest, summary, rows};
}

module.exports = { PLAN_SQL, buildRecordPlan };
