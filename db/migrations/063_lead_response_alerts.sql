-- Durable in-app lead response alerts; no legacy assignment or work backfill.
-- Generation is disabled until the standalone PostgreSQL server explicitly opts in.
INSERT INTO crm.notification_definitions (event_key,event_name,is_active)
VALUES ('lead_response_due_soon','Lead response due soon',true),
       ('lead_response_overdue','Lead response overdue',true)
ON CONFLICT (event_key) DO NOTHING;

-- Only new immutable accountability markers, not arbitrary legacy audit rows.
CREATE INDEX IF NOT EXISTS idx_crm_lead_response_assignment_audit
ON crm.audit_events(workspace_id,entity_id,((after_data->>'assignment_history_id')))
WHERE entity_type='lead' AND action='lead_assignment_epoch_started';

CREATE INDEX IF NOT EXISTS idx_crm_lead_response_work_audit
ON crm.audit_events(workspace_id,entity_id,((after_data->>'assignment_history_id')))
WHERE entity_type='lead' AND action='lead_assignment_response_recorded';

CREATE INDEX IF NOT EXISTS idx_crm_lead_response_notifications
ON crm.notifications(user_id,related_entity_id,event_key)
WHERE related_entity_type='lead_assignment_response';

CREATE INDEX IF NOT EXISTS idx_crm_assignment_lead_epoch_lookup
ON crm.lead_assignment_history(lead_id,created_at DESC,id DESC);
