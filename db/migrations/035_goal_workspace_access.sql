-- Per-user operational screen access. Administration screens are never stored
-- here; they remain reserved for the Super Admin role in the application.
ALTER TABLE crm.users
  ADD COLUMN IF NOT EXISTS screen_access jsonb;

CREATE TABLE IF NOT EXISTS crm.goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  legacy_id text NOT NULL,
  title text NOT NULL,
  description text,
  metric text NOT NULL DEFAULT 'Completed tasks',
  target_value numeric(14,2) NOT NULL DEFAULT 0 CHECK (target_value >= 0),
  current_value numeric(14,2) NOT NULL DEFAULT 0 CHECK (current_value >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'at_risk', 'complete', 'paused', 'cancelled')),
  start_date date,
  due_date date,
  assigned_to uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (workspace_id, legacy_id)
);

CREATE INDEX IF NOT EXISTS idx_crm_goals_workspace_status_due
  ON crm.goals(workspace_id, status, due_date)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_crm_goals_assignee
  ON crm.goals(workspace_id, assigned_to, due_date)
  WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS set_updated_at ON crm.goals;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON crm.goals
  FOR EACH ROW EXECUTE FUNCTION crm.set_updated_at();

-- Give the requested HR account its operational workspace immediately while
-- keeping Users, Settings, and Access Control exclusive to Super Admin.
UPDATE crm.users
SET screen_access = '["dashboard","leads","my-leads","meta-inbox","add-lead","customers","follow-ups","tasks","reports","goals","my-account","company-data"]'::jsonb,
    updated_at = now()
WHERE lower(email) = 'hr@aureum.com'
  AND role_key = 'hr'
  AND deleted_at IS NULL;
