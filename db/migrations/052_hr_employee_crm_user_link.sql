-- Each CRM login can represent only one HR employee within a workspace.
-- The key intentionally remains text because CRM records retain their stable
-- legacy id alongside database UUIDs.
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_employees_workspace_crm_user_key
  ON crm.hr_employees (workspace_id, crm_user_key)
  WHERE crm_user_key IS NOT NULL;
