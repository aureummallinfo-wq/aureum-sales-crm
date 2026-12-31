-- Operational legacy NEW lead reminders. No historical assignments, responses,
-- lead statuses, dates or work evidence are written by this migration.
INSERT INTO crm.notification_definitions(event_key,event_name,is_active)
VALUES ('lead_needs_attention','Lead needs attention',true)
ON CONFLICT (event_key) DO NOTHING;

-- Both notification workers use a small workspace-scoped keyset page.
CREATE INDEX IF NOT EXISTS idx_crm_leads_workspace_live_id
ON crm.leads(workspace_id,id) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_crm_lead_attention_notifications
ON crm.notifications(user_id,related_entity_id,event_key)
WHERE related_entity_type='lead_attention';

