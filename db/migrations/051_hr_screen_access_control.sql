-- Migration 051: Register HR Portal screens in per-user access control.
--
-- Existing HR users keep every CRM permission already assigned to them and
-- receive the complete HR Portal once. Super Admin remains intrinsically
-- authorized by the application and therefore needs no row mutation.

UPDATE crm.users AS user_record
SET screen_access = (
      SELECT jsonb_agg(permission ORDER BY permission)
      FROM (
        SELECT DISTINCT permission
        FROM jsonb_array_elements_text(
          (CASE
            WHEN jsonb_typeof(user_record.screen_access) = 'array' THEN user_record.screen_access
            ELSE '[]'::jsonb
          END) || '[
            "hr-overview",
            "hr-employees",
            "hr-roster",
            "hr-attendance",
            "hr-corrections",
            "hr-overtime",
            "hr-shift-swaps",
            "hr-leave",
            "hr-leave-quotas",
            "hr-payroll",
            "hr-reports",
            "hr-devices"
          ]'::jsonb
        ) AS permissions(permission)
      ) AS normalized_permissions
    ),
    updated_at = now()
WHERE user_record.role_key = 'hr'
  AND user_record.deleted_at IS NULL
  AND (
    user_record.screen_access IS NULL
    OR jsonb_typeof(user_record.screen_access) <> 'array'
    OR NOT user_record.screen_access @> '[
      "hr-overview",
      "hr-employees",
      "hr-roster",
      "hr-attendance",
      "hr-corrections",
      "hr-overtime",
      "hr-shift-swaps",
      "hr-leave",
      "hr-leave-quotas",
      "hr-payroll",
      "hr-reports",
      "hr-devices"
    ]'::jsonb
  );

