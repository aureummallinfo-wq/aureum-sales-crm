'use strict';

const { CATEGORIES, TAGS, VERSION } = require('../society-source-rules');

function validateManifest(manifest) {
  if (!Array.isArray(manifest) || !manifest.length) throw new Error('A non-empty verified batch manifest is required.');
  const seen = new Set();
  const seenNames = new Set();
  return manifest.map(item => {
    if (!item || !/^[a-f0-9]{64}$/.test(item.sha256 || '') || !['sui_gas_register', 'btl_lahore_register'].includes(item.datasetKey)
      || typeof item.sourceName !== 'string' || item.sourceName.length > 180
      || (item.datasetKey === 'sui_gas_register' && item.sourceName !== 'Member ph-2 (1).xlsx')
      || (item.datasetKey === 'btl_lahore_register' && !/^BTL_(Lead_Bank|Review)_[A-Za-z0-9_]+\.xlsx$/.test(item.sourceName))) {
      throw new Error('Manifest entries require a valid source filename, lowercase SHA-256 and matching dataset key.');
    }
    if (seen.has(item.sha256) || seenNames.has(item.sourceName)) throw new Error('Duplicate batch hashes or names are not allowed.');
    seen.add(item.sha256);
    seenNames.add(item.sourceName);
    return { sha256: item.sha256, dataset_key: item.datasetKey, source_name: item.sourceName };
  });
}

const VERIFY_SQL = `
WITH manifest AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(sha256 text,dataset_key text,source_name text))
SELECT count(*)::integer AS expected,
 count(b.id)::integer AS found,
 count(b.id) FILTER (WHERE b.status='published')::integer AS published
FROM manifest m LEFT JOIN crm.lead_bank_import_batches b
  ON b.workspace_id=$1 AND b.source_sha256=m.sha256 AND b.source_name=m.source_name`;

// No names, membership numbers or phones are returned; no rows are modified.
// Grouped data is a candidate preview until approved and backfilled.
const PREVIEW_SQL = `
WITH manifest AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(sha256 text,dataset_key text,source_name text)),
rules AS (SELECT * FROM jsonb_to_recordset($3::jsonb) AS x(category text,tag_key text)),
source AS (
 SELECT r.state,r.qa_status,m.dataset_key,
        nullif(btrim(r.society_area),'') AS category,
        nullif(btrim(r.raw_row->>'Source Society / Area'),'') AS raw_category
 FROM manifest m JOIN crm.lead_bank_import_batches b
   ON b.workspace_id=$1 AND b.source_sha256=m.sha256 AND b.source_name=m.source_name AND b.status='published'
 JOIN crm.lead_bank_records r ON r.workspace_id=b.workspace_id AND r.import_batch_id=b.id
), mapped AS (
 SELECT s.*,
   CASE WHEN s.dataset_key='sui_gas_register' THEN 'sui_gas_housing_society'
        WHEN s.dataset_key='btl_lahore_register' THEN 'bahria_town_lahore'
        ELSE NULL END AS tag_key
 FROM source s LEFT JOIN rules ON rules.category=coalesce(s.category,s.raw_category)
), counted AS (
 SELECT tag_key,
   count(*) FILTER (WHERE (state IN ('available','claimed') AND qa_status='ready') OR (state='quarantined' AND qa_status='review'))::integer AS total,
   count(*) FILTER (WHERE state='claimed' AND qa_status='ready')::integer AS assigned,
   count(*) FILTER (WHERE state='available' AND qa_status='ready')::integer AS available,
   count(*) FILTER (WHERE state='quarantined' AND qa_status='review')::integer AS under_review,
   count(*) FILTER (WHERE NOT ((state IN ('available','claimed') AND qa_status='ready') OR (state='quarantined' AND qa_status='review')))::integer AS excluded_other
 FROM mapped GROUP BY tag_key
)
SELECT tag_key,total,assigned,available,under_review,excluded_other FROM counted ORDER BY tag_key NULLS LAST`;

async function previewSourceBackfill(client, workspaceId, manifest) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId || '')) throw new Error('A valid workspace UUID is required.');
  const validated = validateManifest(manifest);
  const json = JSON.stringify(validated);
  const verification = (await client.query(VERIFY_SQL, [workspaceId, json])).rows[0];
  if (!verification || verification.expected !== validated.length || verification.found !== validated.length || verification.published !== validated.length) {
    throw new Error('Manifest did not match exactly one published batch per hash in the selected workspace.');
  }
  const rules = Object.entries(CATEGORIES).map(([category, tag_key]) => ({ category, tag_key }));
  const rows = (await client.query(PREVIEW_SQL, [workspaceId, json, JSON.stringify(rules)])).rows;
  return { mappingVersion: VERSION, candidateOnly: true, workspaceId, verifiedBatches: verification.found, tagCatalog: TAGS, rows };
}
module.exports = { validateManifest, VERIFY_SQL, PREVIEW_SQL, previewSourceBackfill };
