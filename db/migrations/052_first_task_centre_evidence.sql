-- Stage first Task Centre evidence against a lead before its follow-up exists.
-- The save command attaches it to the follow-up and activity in one transaction.
ALTER TABLE crm.follow_up_evidence
  ADD COLUMN IF NOT EXISTS lead_id uuid REFERENCES crm.leads(id) ON DELETE CASCADE;

ALTER TABLE crm.follow_up_evidence
  ALTER COLUMN follow_up_id DROP NOT NULL;

ALTER TABLE crm.follow_up_evidence
  ADD CONSTRAINT follow_up_evidence_record_check
  CHECK ((follow_up_id IS NOT NULL OR lead_id IS NOT NULL)
    AND (state <> 'attached' OR follow_up_id IS NOT NULL));

CREATE INDEX IF NOT EXISTS idx_follow_up_evidence_lead_staged
  ON crm.follow_up_evidence (workspace_id, lead_id, uploaded_by, expires_at)
  WHERE state = 'staged' AND lead_id IS NOT NULL;
