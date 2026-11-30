-- Add the event used by the CRM visual notification layer for inbound Meta and webhook leads.
INSERT INTO crm.notification_definitions (event_key, event_name, is_active)
VALUES ('new_lead_received', 'New lead received', true)
ON CONFLICT (event_key) DO UPDATE SET event_name = EXCLUDED.event_name, is_active = true;

INSERT INTO crm.notification_settings (user_id, event_key, in_app_enabled, email_enabled, whatsapp_enabled, sms_enabled)
SELECT id, 'new_lead_received', true, false, false, false
FROM crm.users
WHERE deleted_at IS NULL
ON CONFLICT (user_id, event_key) DO NOTHING;

