-- Restore Lead Bank for existing Sales Agents after the access form omitted it.
-- NULL uses the role default, which already includes Lead Bank. Preserve every
-- existing entry, and leave malformed/non-array values untouched for review.
UPDATE crm.users
SET screen_access = screen_access || '["lead-bank"]'::jsonb,
    updated_at = now()
WHERE role_key = 'sales_agent'
  AND deleted_at IS NULL
  AND jsonb_typeof(screen_access) = 'array'
  AND NOT (screen_access ? 'lead-bank');
