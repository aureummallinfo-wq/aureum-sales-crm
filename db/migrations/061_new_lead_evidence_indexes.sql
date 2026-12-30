-- Additive, non-unique lookup indexes for lifetime NEW evidence and canonical Follow-up history.
-- No rows, statuses, timestamps, assignments or notes are updated.
-- Includes historical/soft-deleted evidence; no partial live-row predicate.
-- Run within the existing reviewed migration transaction / paused-writer gate.
CREATE INDEX IF NOT EXISTS idx_crm_lead_activities_lead_history ON crm.lead_activities (lead_id);
CREATE INDEX IF NOT EXISTS idx_crm_lead_notes_lead_history ON crm.lead_notes (lead_id);
CREATE INDEX IF NOT EXISTS idx_crm_customer_activities_customer_history ON crm.customer_activities (customer_id);
CREATE INDEX IF NOT EXISTS idx_crm_customer_notes_customer_history ON crm.customer_notes (customer_id);
CREATE INDEX IF NOT EXISTS idx_crm_followups_workspace_lead_history ON crm.follow_ups (workspace_id, lead_id);
CREATE INDEX IF NOT EXISTS idx_crm_followups_workspace_customer_history ON crm.follow_ups (workspace_id, customer_id);

-- A conflicting pre-existing index name must not silently bless the release.
DO $$
BEGIN
  IF NOT (NOT EXISTS (
  SELECT 1
  FROM (VALUES
    ('idx_crm_lead_activities_lead_history', 'lead_activities', 'lead_id', NULL::text),
    ('idx_crm_lead_notes_lead_history', 'lead_notes', 'lead_id', NULL::text),
    ('idx_crm_customer_activities_customer_history', 'customer_activities', 'customer_id', NULL::text),
    ('idx_crm_customer_notes_customer_history', 'customer_notes', 'customer_id', NULL::text),
    ('idx_crm_followups_workspace_lead_history', 'follow_ups', 'workspace_id', 'lead_id'),
    ('idx_crm_followups_workspace_customer_history', 'follow_ups', 'workspace_id', 'customer_id')
  ) expected(index_name, table_name, first_key, second_key)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_namespace ns ON ns.oid = idx.relnamespace
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace table_ns ON table_ns.oid = tbl.relnamespace
    JOIN pg_am access_method ON access_method.oid = idx.relam
    WHERE ns.nspname = 'crm' AND table_ns.nspname = 'crm'
      AND idx.relname = expected.index_name AND tbl.relname = expected.table_name
      AND access_method.amname = 'btree' AND i.indisvalid AND i.indisready
      AND NOT i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
      AND i.indnatts = CASE WHEN expected.second_key IS NULL THEN 1 ELSE 2 END
      AND pg_get_indexdef(i.indexrelid, 1, true) = expected.first_key
      AND (expected.second_key IS NULL OR pg_get_indexdef(i.indexrelid, 2, true) = expected.second_key)
  )
)) THEN
    RAISE EXCEPTION 'NEW lead evidence index definitions are missing, invalid or mismatched';
  END IF;
END
$$;
