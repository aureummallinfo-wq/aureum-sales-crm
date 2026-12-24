-- Employee-document compliance register. This table records status and a
-- private document-management reference only; it deliberately does not store
-- file bytes, identity numbers, or public document URLs in the CRM database.
CREATE TABLE IF NOT EXISTS crm.hr_compliance_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  document_type text NOT NULL CHECK (document_type IN (
    'Employment contract', 'Offer letter', 'Identity record',
    'Academic certificate', 'Professional certificate', 'Medical / fitness', 'Other'
  )),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  issued_date date,
  expiry_date date,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Verified', 'Rejected', 'Archived')),
  storage_reference text,
  verified_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expiry_date IS NULL OR issued_date IS NULL OR expiry_date >= issued_date)
);

CREATE INDEX IF NOT EXISTS idx_hr_compliance_documents_workspace_expiry
  ON crm.hr_compliance_documents (workspace_id, expiry_date);
CREATE INDEX IF NOT EXISTS idx_hr_compliance_documents_employee
  ON crm.hr_compliance_documents (workspace_id, employee_id, created_at DESC);

-- Existing HR users already have an explicit screen list. Add the new
-- compliance workspace once without changing any non-HR user or authority.
UPDATE crm.users AS user_record
SET screen_access = (
      SELECT jsonb_agg(permission ORDER BY permission)
      FROM (
        SELECT DISTINCT permission
        FROM jsonb_array_elements_text(
          (CASE
            WHEN jsonb_typeof(user_record.screen_access) = 'array' THEN user_record.screen_access
            ELSE '[]'::jsonb
          END) || '["hr-compliance"]'::jsonb
        ) AS permissions(permission)
      ) AS normalized_permissions
    ),
    updated_at = now()
WHERE user_record.role_key = 'hr'
  AND user_record.deleted_at IS NULL
  AND (
    user_record.screen_access IS NULL
    OR jsonb_typeof(user_record.screen_access) <> 'array'
    OR NOT user_record.screen_access @> '["hr-compliance"]'::jsonb
  );
