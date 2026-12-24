-- Workplace asset register and immutable handover history. This covers
-- operational company property only; it does not hold passwords, SIM PINs,
-- device contents, or employee personal information.
CREATE TABLE IF NOT EXISTS crm.hr_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  asset_tag text NOT NULL CHECK (asset_tag = btrim(asset_tag) AND char_length(asset_tag) BETWEEN 1 AND 60),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  category text NOT NULL CHECK (category IN ('Laptop', 'Phone', 'SIM', 'Access card', 'Keys', 'Uniform', 'Furniture', 'Other')),
  inventory_reference text,
  status text NOT NULL DEFAULT 'Available' CHECK (status IN ('Available', 'Assigned', 'Maintenance', 'Retired')),
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_assets_workspace_asset_tag_ci
  ON crm.hr_assets (workspace_id, lower(asset_tag));
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_employees_workspace_identity
  ON crm.hr_employees (workspace_id, id);

CREATE TABLE IF NOT EXISTS crm.hr_asset_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  assigned_on date NOT NULL,
  returned_on date,
  status text NOT NULL DEFAULT 'Assigned' CHECK (status IN ('Assigned', 'Returned', 'Lost', 'Damaged')),
  note text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (returned_on IS NULL OR returned_on >= assigned_on),
  CHECK (
    (status = 'Assigned' AND returned_on IS NULL)
    OR (status IN ('Returned', 'Lost', 'Damaged') AND returned_on IS NOT NULL)
  ),
  FOREIGN KEY (workspace_id, asset_id)
    REFERENCES crm.hr_assets(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, employee_id)
    REFERENCES crm.hr_employees(workspace_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_asset_assignments_one_active_asset
  ON crm.hr_asset_assignments (workspace_id, asset_id)
  WHERE status = 'Assigned';
CREATE INDEX IF NOT EXISTS idx_hr_asset_assignments_employee_active
  ON crm.hr_asset_assignments (workspace_id, employee_id, status)
  WHERE status = 'Assigned';

-- The resolution is the only permitted mutation to a handover record. This
-- protects its original asset, recipient, and handover date even if a later
-- import or direct database operation bypasses the application API.
CREATE OR REPLACE FUNCTION crm.guard_hr_asset_assignment_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Asset handover history cannot be deleted';
  END IF;
  IF OLD.status <> 'Assigned' THEN
    RAISE EXCEPTION 'A resolved asset handover cannot be changed';
  END IF;
  IF NEW.asset_id IS DISTINCT FROM OLD.asset_id
    OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
    OR NEW.assigned_on IS DISTINCT FROM OLD.assigned_on
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
    RAISE EXCEPTION 'Asset handover identity cannot be changed';
  END IF;
  IF NEW.status NOT IN ('Returned', 'Lost', 'Damaged') THEN
    RAISE EXCEPTION 'Resolve the handover as Returned, Lost, or Damaged';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_hr_asset_assignment_history ON crm.hr_asset_assignments;
CREATE TRIGGER trg_guard_hr_asset_assignment_history
  BEFORE UPDATE OR DELETE ON crm.hr_asset_assignments
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_asset_assignment_history();

UPDATE crm.users AS user_record
SET screen_access = (
      SELECT jsonb_agg(permission ORDER BY permission)
      FROM (
        SELECT DISTINCT permission
        FROM jsonb_array_elements_text(
          (CASE
            WHEN jsonb_typeof(user_record.screen_access) = 'array' THEN user_record.screen_access
            ELSE '[]'::jsonb
          END) || '["hr-assets"]'::jsonb
        ) AS permissions(permission)
      ) AS normalized_permissions
    ),
    updated_at = now()
WHERE user_record.role_key = 'hr'
  AND user_record.deleted_at IS NULL
  AND (
    user_record.screen_access IS NULL
    OR jsonb_typeof(user_record.screen_access) <> 'array'
    OR NOT user_record.screen_access @> '["hr-assets"]'::jsonb
  );
