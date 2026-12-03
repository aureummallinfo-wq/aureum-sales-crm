-- Module 15: immutable chatbot qualification snapshots and versioned receipts.
-- Existing lead.registered receipts are preserved and backfilled before constraints tighten.
BEGIN;

-- A repeated dry-run or isolated validation may encounter the trigger created
-- by a prior run. Remove it before the receipt backfill, then restore it below.
DROP TRIGGER IF EXISTS trg_chatbot_event_receipts_immutable
  ON crm.chatbot_event_receipts;

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_id_workspace
  ON crm.leads (id, workspace_id);

ALTER TABLE crm.chatbot_event_receipts
  ADD COLUMN IF NOT EXISTS event_type text,
  ADD COLUMN IF NOT EXISTS sequence smallint,
  ADD COLUMN IF NOT EXISTS contract_version text;

UPDATE crm.chatbot_event_receipts
SET event_type = 'lead.registered',
    sequence = 1,
    contract_version = 'aureum-platform-contract-2026-11-26.v1'
WHERE event_type IS NULL OR sequence IS NULL OR contract_version IS NULL;

ALTER TABLE crm.chatbot_event_receipts
  ALTER COLUMN event_type SET NOT NULL,
  ALTER COLUMN event_type SET DEFAULT 'lead.registered',
  ALTER COLUMN sequence SET NOT NULL,
  ALTER COLUMN sequence SET DEFAULT 1,
  ALTER COLUMN contract_version SET NOT NULL,
  ALTER COLUMN contract_version SET DEFAULT 'aureum-platform-contract-2026-11-26.v1',
  ALTER COLUMN normalized_phone DROP NOT NULL,
  ALTER COLUMN consent_version DROP NOT NULL,
  ALTER COLUMN consent_accepted_at DROP NOT NULL;

ALTER TABLE crm.chatbot_event_receipts
  DROP CONSTRAINT IF EXISTS chatbot_event_receipts_workspace_id_conversation_id_key,
  DROP CONSTRAINT IF EXISTS chatbot_event_receipts_event_shape_check,
  DROP CONSTRAINT IF EXISTS chatbot_event_receipts_event_contract_check,
  DROP CONSTRAINT IF EXISTS chatbot_event_receipts_workspace_conversation_event_key,
  DROP CONSTRAINT IF EXISTS chatbot_event_receipts_workspace_conversation_sequence_key,
  DROP CONSTRAINT IF EXISTS chatbot_event_receipts_lead_workspace_fkey;

ALTER TABLE crm.chatbot_event_receipts
  ADD CONSTRAINT chatbot_event_receipts_event_shape_check CHECK (
    (event_type = 'lead.registered' AND sequence = 1
      AND normalized_phone IS NOT NULL
      AND consent_version IS NOT NULL
      AND consent_accepted_at IS NOT NULL)
    OR
    (event_type = 'lead.qualified' AND sequence = 2
      AND normalized_phone IS NULL
      AND consent_version IS NULL
      AND consent_accepted_at IS NULL)
  ),
  ADD CONSTRAINT chatbot_event_receipts_event_contract_check CHECK (
    (event_type = 'lead.registered'
      AND contract_version = 'aureum-platform-contract-2026-11-26.v1')
    OR
    (event_type = 'lead.qualified'
      AND contract_version = 'aureum-platform-contract-2026-11-26.v1')
  ),
  ADD CONSTRAINT chatbot_event_receipts_workspace_conversation_event_key
    UNIQUE (workspace_id, conversation_id, event_type),
  ADD CONSTRAINT chatbot_event_receipts_workspace_conversation_sequence_key
    UNIQUE (workspace_id, conversation_id, sequence),
  ADD CONSTRAINT chatbot_event_receipts_lead_workspace_fkey
    FOREIGN KEY (lead_id, workspace_id)
    REFERENCES crm.leads (id, workspace_id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_chatbot_event_receipts_id_workspace
  ON crm.chatbot_event_receipts (id, workspace_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_chatbot_event_receipts_snapshot_link
  ON crm.chatbot_event_receipts (
    id, workspace_id, conversation_id, event_id, lead_id, event_type, sequence
  );

CREATE TABLE IF NOT EXISTS crm.chatbot_lead_qualifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  chatbot_workspace_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  event_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  lead_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type = 'lead.qualified'),
  sequence smallint NOT NULL CHECK (sequence = 2),
  contract_version text NOT NULL
    CHECK (contract_version = 'aureum-platform-contract-2026-11-26.v1'),
  qualification_version text NOT NULL
    CHECK (qualification_version = 'aureum-lead-qualification-2026-12-03.v1'),
  disclosure_version text NOT NULL
    CHECK (disclosure_version = 'aureum-lead-qualification-disclosure-2026-12-03.v1'),
  disclosure_accepted_at timestamptz NOT NULL,
  intent text NOT NULL
    CHECK (intent IN ('residential', 'commercial', 'investment', 'site_visit', 'general')),
  budget_band text NOT NULL
    CHECK (budget_band IN ('under_10m', '10m_25m', '25m_50m', '50m_plus', 'undisclosed')),
  timeline text NOT NULL
    CHECK (timeline IN ('now_3m', '3_6m', '6_12m', 'exploring')),
  contact_preference text NOT NULL
    CHECK (contact_preference IN ('phone', 'whatsapp', 'email')),
  preferred_language text NOT NULL
    CHECK (preferred_language IN ('en', 'ur', 'ur-Latn')),
  score_rule_version text NOT NULL
    CHECK (score_rule_version = 'aureum-lead-score-2026-12-03.v1'),
  sales_ready_threshold smallint NOT NULL
    CHECK (sales_ready_threshold BETWEEN 60 AND 90),
  score smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  stage text NOT NULL
    CHECK (stage IN ('new', 'engaged', 'qualified', 'sales_ready')),
  completed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chatbot_qualifications_workspace_conversation_key
    UNIQUE (workspace_id, conversation_id),
  CONSTRAINT chatbot_qualifications_workspace_event_key
    UNIQUE (workspace_id, event_id),
  CONSTRAINT chatbot_qualifications_receipt_link_fkey
    FOREIGN KEY (
      receipt_id, workspace_id, conversation_id, event_id, lead_id, event_type, sequence
    ) REFERENCES crm.chatbot_event_receipts (
      id, workspace_id, conversation_id, event_id, lead_id, event_type, sequence
    ) ON DELETE RESTRICT,
  CONSTRAINT chatbot_qualifications_lead_workspace_fkey
    FOREIGN KEY (lead_id, workspace_id)
    REFERENCES crm.leads (id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT chatbot_qualifications_score_policy_check CHECK (
    score =
      CASE intent
        WHEN 'site_visit' THEN 35
        WHEN 'general' THEN 5
        ELSE 25
      END
      + CASE WHEN budget_band = 'undisclosed' THEN 0 ELSE 25 END
      + CASE timeline
          WHEN 'now_3m' THEN 30
          WHEN '3_6m' THEN 20
          WHEN '6_12m' THEN 10
          ELSE 0
        END
      + 10
  ),
  CONSTRAINT chatbot_qualifications_stage_policy_check CHECK (
    (score < 25 AND stage = 'new')
    OR (score BETWEEN 25 AND 49 AND stage = 'engaged')
    OR (score >= 50 AND score < sales_ready_threshold AND stage = 'qualified')
    OR (score >= sales_ready_threshold AND stage = 'sales_ready')
  ),
  CONSTRAINT chatbot_qualifications_timestamp_order_check CHECK (
    disclosure_accepted_at <= completed_at
  )
);

CREATE INDEX IF NOT EXISTS idx_chatbot_qualifications_lead
  ON crm.chatbot_lead_qualifications (workspace_id, lead_id, completed_at DESC);

CREATE OR REPLACE FUNCTION crm.reject_chatbot_receipt_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'chatbot event receipts are immutable'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_chatbot_event_receipts_immutable
  ON crm.chatbot_event_receipts;
CREATE TRIGGER trg_chatbot_event_receipts_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON crm.chatbot_event_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION crm.reject_chatbot_receipt_mutation();

CREATE OR REPLACE FUNCTION crm.reject_chatbot_qualification_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'chatbot qualification snapshots are immutable'
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS trg_chatbot_qualifications_immutable
  ON crm.chatbot_lead_qualifications;
CREATE TRIGGER trg_chatbot_qualifications_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON crm.chatbot_lead_qualifications
  FOR EACH STATEMENT EXECUTE FUNCTION crm.reject_chatbot_qualification_mutation();

COMMIT;
