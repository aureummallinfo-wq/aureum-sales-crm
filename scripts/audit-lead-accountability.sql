-- Goal 00: legacy assignment coverage audit. Read-only; no individual data returned.
-- Run with psql -X -v ON_ERROR_STOP=1 -v workspace_id=<verified workspace UUID> -f scripts/audit-lead-accountability.sql
-- An operator must supply an authorized workspace UUID. This is not a repair or migration.
\set ON_ERROR_STOP on
\if :{?workspace_id}
\else
  \echo 'Required: verified workspace_id. No query executed.'
  \quit
\endif
BEGIN READ ONLY;
SET LOCAL statement_timeout = '20s';
SET LOCAL lock_timeout = '1s';

WITH scoped AS (
  SELECT l.id, l.workspace_id, l.assigned_agent_id,
         CASE WHEN lower(coalesce(src.name,'')) LIKE '%meta%' THEN 'Meta'
              WHEN lower(coalesce(src.name,'')) LIKE '%bank%' THEN 'Lead Bank'
              WHEN lower(coalesce(src.name,'')) LIKE '%manual%' THEN 'Manual'
              WHEN lower(coalesce(src.name,'')) LIKE '%webhook%' THEN 'Webhook'
              ELSE 'Other / unspecified' END AS source_bucket,
         h.id AS history_id, h.to_agent_id, h.created_at AS assigned_at,
         h.requires_action, h.first_action_at
  FROM crm.leads l
  LEFT JOIN crm.lead_sources src ON src.id=l.source_id AND src.workspace_id=l.workspace_id
  LEFT JOIN LATERAL (
    SELECT h.id, h.to_agent_id, h.created_at, h.requires_action, h.first_action_at
    FROM crm.lead_assignment_history h WHERE h.lead_id=l.id
    ORDER BY h.created_at DESC, h.id DESC LIMIT 1
  ) h ON true
  WHERE l.workspace_id=:'workspace_id'::uuid AND l.deleted_at IS NULL
)
SELECT coalesce(source_bucket,'All scoped leads') AS acquisition_bucket,
  count(*) AS total_active_records,
  count(*) FILTER (WHERE assigned_agent_id IS NOT NULL) AS currently_assigned,
  count(*) FILTER (WHERE assigned_agent_id IS NOT NULL AND history_id IS NULL) AS missing_assignment_history,
  count(*) FILTER (WHERE assigned_agent_id IS NOT NULL AND history_id IS NOT NULL
       AND to_agent_id IS DISTINCT FROM assigned_agent_id) AS latest_history_owner_mismatch,
  count(*) FILTER (WHERE assigned_agent_id IS NOT NULL AND to_agent_id=assigned_agent_id
       AND requires_action IS NOT TRUE) AS legacy_not_required,
  count(*) FILTER (WHERE assigned_agent_id IS NOT NULL AND to_agent_id=assigned_agent_id
       AND requires_action IS TRUE AND first_action_at IS NULL) AS legacy_pending_marker,
  count(*) FILTER (WHERE assigned_agent_id IS NOT NULL AND to_agent_id=assigned_agent_id
       AND requires_action IS TRUE AND first_action_at IS NULL
       AND assigned_at <= now()-interval '24 hours') AS legacy_pending_older_than_24h,
  count(*) FILTER (WHERE assigned_agent_id IS NOT NULL AND to_agent_id=assigned_agent_id
       AND first_action_at IS NOT NULL) AS legacy_first_action_stamp_present,
  count(*) FILTER (WHERE assigned_agent_id IS NOT NULL AND to_agent_id=assigned_agent_id
       AND (first_action_at < assigned_at OR first_action_at > now())) AS invalid_stamp_clock
FROM scoped
GROUP BY GROUPING SETS ((source_bucket), ())
ORDER BY grouping(source_bucket) DESC, source_bucket;

-- These are legacy evidence-quality counters, NOT response/SLA performance.
-- Neither a first_action_at stamp nor its absence establishes customer contact.
-- No historic repairs, new alerts or performance penalties are authorized by these counts.
ROLLBACK;
