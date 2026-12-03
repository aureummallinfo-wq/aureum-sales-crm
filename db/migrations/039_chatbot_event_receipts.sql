-- Module 12: durable, transactional receipts for signed chatbot lead events.
-- Migration 038 supplies crm.normalize_phone_for_match for safe CRM duplicate checks.
CREATE TABLE IF NOT EXISTS crm.chatbot_event_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  chatbot_workspace_id uuid NOT NULL,
  event_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  lead_id uuid NOT NULL REFERENCES crm.leads(id) ON DELETE RESTRICT,
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  normalized_phone text NOT NULL,
  consent_version text NOT NULL,
  consent_accepted_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, event_id),
  UNIQUE (workspace_id, conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_chatbot_receipts_lead
  ON crm.chatbot_event_receipts (lead_id, created_at DESC);
