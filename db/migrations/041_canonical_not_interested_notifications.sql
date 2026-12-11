-- Page 2: canonical notification event for the Not Interested outcome.
--
-- This migration changes notification configuration only. It deliberately
-- does not rewrite or delete crm.notifications rows, so the notification
-- history remains intact. The API presents legacy Closed Lost outcome rows as
-- Not Interested while their original database event key remains auditable.

INSERT INTO crm.notification_definitions (event_key, event_name, is_active)
VALUES ('opportunity_not_interested', 'Not Interested outcome', true)
ON CONFLICT (event_key) DO UPDATE
SET event_name = EXCLUDED.event_name,
    is_active = true;

UPDATE crm.notification_definitions
SET is_active = false
WHERE event_key IN ('deal_closed_lost', 'opportunity_closed_lost');

INSERT INTO crm.notification_settings (user_id, event_key, in_app_enabled, email_enabled, whatsapp_enabled, sms_enabled)
SELECT id, 'opportunity_not_interested', true, false, false, false
FROM crm.users
WHERE deleted_at IS NULL
ON CONFLICT (user_id, event_key) DO NOTHING;

-- No notification row, push delivery, or ring is created by this migration.
