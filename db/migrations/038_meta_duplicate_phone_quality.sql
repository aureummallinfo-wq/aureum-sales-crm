-- Surface phone quality and likely duplicates in Meta Intake before promotion.
-- Raw phone values remain untouched; normalized_phone is comparison-only.
CREATE OR REPLACE FUNCTION crm.normalize_phone_for_match(input_value text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  cleaned text;
  digits text;
BEGIN
  cleaned := btrim(coalesce(input_value, ''));
  IF cleaned = '' OR cleaned ~ '[A-Za-z]' THEN
    RETURN NULL;
  END IF;
  digits := regexp_replace(cleaned, '[^0-9]', '', 'g');
  IF digits LIKE '00%' THEN
    digits := substr(digits, 3);
  END IF;
  IF digits ~ '^03[0-9]{9}$' THEN
    RETURN '92' || substr(digits, 2);
  END IF;
  IF cleaned !~ '^\s*\+' AND digits ~ '^3[0-9]{9}$' THEN
    RETURN '92' || digits;
  END IF;
  IF digits ~ '^923[0-9]{9}$' THEN
    RETURN digits;
  END IF;
  IF digits ~ '^0[0-9]{8,10}$' THEN
    RETURN '92' || substr(digits, 2);
  END IF;
  IF digits ~ '^[1-9][0-9]{6,14}$' THEN
    RETURN digits;
  END IF;
  RETURN NULL;
END;
$$;

ALTER TABLE crm.meta_lead_staging
  ADD COLUMN IF NOT EXISTS normalized_phone text,
  ADD COLUMN IF NOT EXISTS phone_validation_status text NOT NULL DEFAULT 'missing'
    CHECK (phone_validation_status IN ('valid', 'missing', 'incomplete', 'too_long', 'invalid_format')),
  ADD COLUMN IF NOT EXISTS phone_validation_reason text,
  ADD COLUMN IF NOT EXISTS is_duplicate boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS duplicate_status text NOT NULL DEFAULT 'Unique'
    CHECK (duplicate_status IN ('Unique', 'Possible duplicate', 'Duplicate')),
  ADD COLUMN IF NOT EXISTS duplicate_review_status text NOT NULL DEFAULT 'Not required'
    CHECK (duplicate_review_status IN ('Not required', 'Pending review', 'Confirmed duplicate', 'Not a duplicate', 'Merged')),
  ADD COLUMN IF NOT EXISTS duplicate_of_lead_id uuid REFERENCES crm.leads(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS duplicate_of_staging_id uuid REFERENCES crm.meta_lead_staging(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS duplicate_reason text,
  ADD COLUMN IF NOT EXISTS duplicate_detected_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_meta_staging_normalized_phone
  ON crm.meta_lead_staging(workspace_id, normalized_phone)
  WHERE normalized_phone IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_meta_staging_duplicate_status
  ON crm.meta_lead_staging(workspace_id, duplicate_status, duplicate_review_status, created_at DESC);

WITH source_values AS (
  SELECT id,
         coalesce(nullif(btrim(phone), ''), nullif(btrim(whatsapp_number), '')) AS source_value
  FROM crm.meta_lead_staging
), quality AS (
  SELECT id,
         source_value,
         regexp_replace(coalesce(source_value, ''), '[^0-9]', '', 'g') AS digits,
         crm.normalize_phone_for_match(source_value) AS normalized
  FROM source_values
)
UPDATE crm.meta_lead_staging AS staging
SET normalized_phone = CASE WHEN quality.normalized IS NULL THEN NULL ELSE '+' || quality.normalized END,
    phone_validation_status = CASE
      WHEN quality.source_value IS NULL THEN 'missing'
      WHEN quality.source_value ~ '[A-Za-z]' THEN 'invalid_format'
      WHEN length(quality.digits) > 15
        OR (quality.digits LIKE '03%' AND length(quality.digits) > 11)
        OR (quality.digits LIKE '923%' AND length(quality.digits) > 12) THEN 'too_long'
      WHEN length(quality.digits) < 7
        OR (quality.digits LIKE '03%' AND length(quality.digits) < 11)
        OR (quality.digits LIKE '923%' AND length(quality.digits) < 12) THEN 'incomplete'
      WHEN quality.normalized IS NULL THEN 'invalid_format'
      ELSE 'valid'
    END,
    phone_validation_reason = CASE
      WHEN quality.source_value IS NULL THEN 'Phone number was not provided.'
      WHEN quality.source_value ~ '[A-Za-z]' THEN 'Phone number contains unsupported characters.'
      WHEN length(quality.digits) > 15
        OR (quality.digits LIKE '03%' AND length(quality.digits) > 11)
        OR (quality.digits LIKE '923%' AND length(quality.digits) > 12) THEN 'Phone number contains more digits than the supported format.'
      WHEN length(quality.digits) < 7
        OR (quality.digits LIKE '03%' AND length(quality.digits) < 11)
        OR (quality.digits LIKE '923%' AND length(quality.digits) < 12) THEN 'Phone number is incomplete.'
      WHEN quality.normalized IS NULL THEN 'Phone number does not match a supported local or international format.'
      ELSE 'Valid phone number.'
    END
FROM quality
WHERE staging.id = quality.id;

-- Link staged rows to an older CRM lead when the normalized phone plus name or
-- email agree. Exclude the CRM row created by this staging record itself.
WITH lead_matches AS (
  SELECT DISTINCT ON (m.id)
         m.id AS staging_id,
         l.id AS lead_id
  FROM crm.meta_lead_staging m
  JOIN crm.leads l
    ON l.workspace_id = m.workspace_id
   AND l.deleted_at IS NULL
   AND l.id IS DISTINCT FROM m.crm_lead_id
   AND m.phone_validation_status = 'valid'
   AND crm.normalize_phone_for_match(l.phone) = replace(m.normalized_phone, '+', '')
   AND (
     (nullif(lower(btrim(m.full_name)), '') IS NOT NULL AND lower(btrim(l.full_name)) = lower(btrim(m.full_name)))
     OR (nullif(lower(btrim(m.email)), '') IS NOT NULL AND lower(btrim(l.email)) = lower(btrim(m.email)))
   )
  ORDER BY m.id, l.created_at ASC, l.id ASC
)
UPDATE crm.meta_lead_staging m
SET is_duplicate = true,
    duplicate_status = 'Duplicate',
    duplicate_review_status = CASE WHEN m.duplicate_review_status = 'Not a duplicate' THEN m.duplicate_review_status ELSE 'Pending review' END,
    duplicate_of_lead_id = lead_matches.lead_id,
    duplicate_reason = 'Phone matches an existing CRM lead and the name or email also matches.',
    duplicate_detected_at = coalesce(m.duplicate_detected_at, now())
FROM lead_matches
WHERE m.id = lead_matches.staging_id;

-- When no CRM lead exists yet, compare with the earliest older Meta submission.
WITH staging_matches AS (
  SELECT DISTINCT ON (newer.id)
         newer.id AS staging_id,
         older.id AS older_staging_id
  FROM crm.meta_lead_staging newer
  JOIN crm.meta_lead_staging older
    ON older.workspace_id = newer.workspace_id
   AND older.id <> newer.id
   AND older.created_at < newer.created_at
   AND older.normalized_phone = newer.normalized_phone
   AND newer.phone_validation_status = 'valid'
   AND (
     (nullif(lower(btrim(newer.full_name)), '') IS NOT NULL AND lower(btrim(older.full_name)) = lower(btrim(newer.full_name)))
     OR (nullif(lower(btrim(newer.email)), '') IS NOT NULL AND lower(btrim(older.email)) = lower(btrim(newer.email)))
   )
  WHERE newer.duplicate_of_lead_id IS NULL
  ORDER BY newer.id, older.created_at ASC, older.id ASC
)
UPDATE crm.meta_lead_staging m
SET is_duplicate = true,
    duplicate_status = 'Duplicate',
    duplicate_review_status = CASE WHEN m.duplicate_review_status = 'Not a duplicate' THEN m.duplicate_review_status ELSE 'Pending review' END,
    duplicate_of_staging_id = staging_matches.older_staging_id,
    duplicate_reason = 'Phone matches an earlier Meta submission and the name or email also matches.',
    duplicate_detected_at = coalesce(m.duplicate_detected_at, now())
FROM staging_matches
WHERE m.id = staging_matches.staging_id;

-- Same phone without matching supporting identity remains a manager-reviewable
-- possible duplicate; it is never auto-merged.
WITH possible_matches AS (
  SELECT DISTINCT ON (m.id)
         m.id AS staging_id,
         l.id AS lead_id
  FROM crm.meta_lead_staging m
  JOIN crm.leads l
    ON l.workspace_id = m.workspace_id
   AND l.deleted_at IS NULL
   AND l.id IS DISTINCT FROM m.crm_lead_id
   AND m.phone_validation_status = 'valid'
   AND crm.normalize_phone_for_match(l.phone) = replace(m.normalized_phone, '+', '')
  WHERE m.duplicate_status = 'Unique'
  ORDER BY m.id, l.created_at ASC, l.id ASC
)
UPDATE crm.meta_lead_staging m
SET duplicate_status = 'Possible duplicate',
    duplicate_review_status = 'Pending review',
    duplicate_of_lead_id = possible_matches.lead_id,
    duplicate_reason = 'Phone matches an existing CRM lead, but the name and email need manager review.',
    duplicate_detected_at = coalesce(m.duplicate_detected_at, now())
FROM possible_matches
WHERE m.id = possible_matches.staging_id;
