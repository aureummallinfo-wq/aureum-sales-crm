-- Reassignment is an ownership event, not a sales-pipeline status.  Keep the
-- existing assignment history as the source of truth and add only the fields
-- needed to distinguish a transfer from an initial assignment and to let the
-- new owner acknowledge the handoff.
ALTER TABLE crm.lead_assignment_history
  ADD COLUMN IF NOT EXISTS event_type text NOT NULL DEFAULT 'reassigned',
  ADD COLUMN IF NOT EXISTS reassignment_reason text,
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz;

-- Existing rows with a previous owner are transfers.  Rows created from an
-- unassigned queue are initial assignments and should not enter the new
-- owner's reassignment queue.
UPDATE crm.lead_assignment_history
SET event_type = CASE
  WHEN to_agent_id IS NULL THEN 'unassigned'
  WHEN from_agent_id IS NULL THEN 'initial_assignment'
  ELSE 'reassigned'
END
WHERE event_type IS NULL OR event_type = 'reassigned';

CREATE INDEX IF NOT EXISTS idx_crm_lead_assignment_active_reassignment
  ON crm.lead_assignment_history(lead_id, to_agent_id, created_at DESC)
  WHERE event_type = 'reassigned' AND acknowledged_at IS NULL;

INSERT INTO crm.notification_definitions (event_key, event_name, is_active)
VALUES ('lead_reassigned', 'Lead reassigned', true)
ON CONFLICT (event_key) DO UPDATE
SET event_name = EXCLUDED.event_name, is_active = true;

INSERT INTO crm.notification_settings (user_id, event_key, in_app_enabled, email_enabled, whatsapp_enabled, sms_enabled)
SELECT id, 'lead_reassigned', true, false, false, false
FROM crm.users
WHERE deleted_at IS NULL
ON CONFLICT (user_id, event_key) DO NOTHING;
