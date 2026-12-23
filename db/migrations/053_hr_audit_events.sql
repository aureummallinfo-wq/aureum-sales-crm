-- Immutable HR evidence for sensitive workforce operations.  The summary is
-- deliberately human-readable while structured metadata remains redacted: we
-- never store raw salary values, passwords, or CRM account credentials here.
CREATE TABLE IF NOT EXISTS crm.hr_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  actor_name text,
  action text NOT NULL CHECK (char_length(btrim(action)) BETWEEN 1 AND 80),
  resource text NOT NULL CHECK (char_length(btrim(resource)) BETWEEN 1 AND 80),
  resource_id uuid,
  employee_id uuid REFERENCES crm.hr_employees(id) ON DELETE SET NULL,
  summary text NOT NULL CHECK (char_length(btrim(summary)) BETWEEN 1 AND 500),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_audit_events_workspace_created
  ON crm.hr_audit_events (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hr_audit_events_employee_created
  ON crm.hr_audit_events (workspace_id, employee_id, created_at DESC)
  WHERE employee_id IS NOT NULL;
