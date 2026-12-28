'use strict';

// Only published, non-duplicate operational records count in the four columns.
// One statement supplies a consistent snapshot for rows and coverage.
const SUMMARY_SQL = `
WITH eligible AS (
 SELECT r.id,r.state,r.qa_status,c.source_tag_id
 FROM crm.lead_bank_records r
 JOIN crm.lead_bank_import_batches b ON b.id=r.import_batch_id AND b.workspace_id=r.workspace_id
 LEFT JOIN crm.lead_bank_source_classifications c ON c.workspace_id=r.workspace_id AND c.lead_bank_record_id=r.id
 WHERE r.workspace_id=$1 AND b.status='published'
   AND ((r.state IN ('available','claimed') AND r.qa_status='ready')
     OR (r.state='quarantined' AND r.qa_status='review'))
), tag_counts AS (
 SELECT t.tag_key,t.display_name,t.active,
        count(e.id)::integer AS total,
        count(e.id) FILTER (WHERE e.state='claimed')::integer AS assigned,
        count(e.id) FILTER (WHERE e.state='available')::integer AS available,
        count(e.id) FILTER (WHERE e.state='quarantined')::integer AS under_review
 FROM crm.society_source_tags t
 LEFT JOIN eligible e ON e.source_tag_id=t.id
 WHERE t.workspace_id=$1
 GROUP BY t.id
), coverage AS (
 SELECT count(*)::integer AS eligible,
        count(*) FILTER (WHERE source_tag_id IS NOT NULL)::integer AS classified,
        count(*) FILTER (WHERE source_tag_id IS NULL)::integer AS unclassified
 FROM eligible
)
SELECT coalesce((SELECT json_agg(tag_counts ORDER BY display_name) FROM tag_counts),'[]'::json) AS tags,
       (SELECT row_to_json(coverage) FROM coverage) AS coverage,
       statement_timestamp() AS observed_at`;

async function getSocietySourceSummary(sql, workspace) {
  if (!workspace) throw new Error('SOURCE_TAG_WORKSPACE_REQUIRED');
  const rows = await sql.query(SUMMARY_SQL, [workspace]);
  return rows[0];
}
module.exports = { SUMMARY_SQL, getSocietySourceSummary };
