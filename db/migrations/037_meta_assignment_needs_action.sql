-- Meta Intake assignments stay visually prominent until the assigned advisor
-- records the first meaningful activity. This is intentionally separate from
-- pipeline status and from the reassignment acknowledgement workflow.
ALTER TABLE crm.lead_assignment_history
  ADD COLUMN IF NOT EXISTS requires_action boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS first_action_at timestamptz,
  ADD COLUMN IF NOT EXISTS assignment_source text NOT NULL DEFAULT 'manual';

CREATE INDEX IF NOT EXISTS idx_crm_lead_assignment_needs_action
  ON crm.lead_assignment_history(to_agent_id, created_at DESC)
  WHERE requires_action = true AND first_action_at IS NULL;
