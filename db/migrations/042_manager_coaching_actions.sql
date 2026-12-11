-- Persistent manager coaching actions linked to the report snapshot and metric
-- that prompted the coaching discussion.
CREATE TABLE IF NOT EXISTS crm.manager_coaching_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  manager_user_id uuid NOT NULL REFERENCES crm.users(id) ON DELETE RESTRICT,
  agent_user_id uuid NOT NULL REFERENCES crm.users(id) ON DELETE RESTRICT,
  report_snapshot_id text,
  metric_key text NOT NULL,
  metric_value jsonb,
  action_text text NOT NULL CHECK (char_length(btrim(action_text)) BETWEEN 1 AND 2000),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'overdue')),
  agent_acknowledged_at timestamptz,
  agent_acknowledgement text CHECK (agent_acknowledgement IS NULL OR char_length(agent_acknowledgement) <= 1000),
  completed_at timestamptz,
  completed_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_manager_coaching_actions_agent_due
  ON crm.manager_coaching_actions (workspace_id, agent_user_id, due_date, status)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_manager_coaching_actions_manager_created
  ON crm.manager_coaching_actions (workspace_id, manager_user_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS crm.manager_coaching_action_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action_id uuid NOT NULL REFERENCES crm.manager_coaching_actions(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN ('created', 'acknowledged', 'started', 'completed', 'reopened', 'edited')),
  note text CHECK (note IS NULL OR char_length(note) <= 2000),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_manager_coaching_action_events_history
  ON crm.manager_coaching_action_events (action_id, created_at DESC);

INSERT INTO crm.notification_definitions (event_key, event_name, is_active)
VALUES ('manager_coaching_action_assigned', 'Manager coaching action assigned', true)
ON CONFLICT (event_key) DO UPDATE
SET event_name = EXCLUDED.event_name, is_active = true;

INSERT INTO crm.notification_settings (user_id, event_key, in_app_enabled, email_enabled, whatsapp_enabled, sms_enabled)
SELECT id, 'manager_coaching_action_assigned', true, false, false, false
FROM crm.users
WHERE deleted_at IS NULL
ON CONFLICT (user_id, event_key) DO NOTHING;
