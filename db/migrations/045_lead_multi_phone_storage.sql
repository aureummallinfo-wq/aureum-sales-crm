-- Additive, lead-owned multi-phone storage.
--
-- The legacy crm.leads/crm.customers phone and whatsapp_number columns remain
-- intact for compatibility. This migration only copies their values (plus any
-- metadata.phone_numbers entries) into a canonical collection and mirrors the
-- canonical collection back into metadata for older clients.

CREATE OR REPLACE FUNCTION crm.normalize_contact_phone_e164(input_value text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  cleaned text;
  digits text;
BEGIN
  cleaned := btrim(coalesce(input_value, ''));
  cleaned := regexp_replace(cleaned, '^=', '');
  cleaned := regexp_replace(cleaned, '^p:', '', 'i');
  cleaned := regexp_replace(cleaned, '\.00$', '');
  cleaned := regexp_replace(cleaned, '\s*(x|ext\.?|extension)\s*[0-9]+\s*$', '', 'i');
  IF cleaned = '' OR cleaned ~ '[A-Za-z]' OR cleaned !~ '^[+0-9(). -]+$' THEN
    RETURN NULL;
  END IF;

  digits := regexp_replace(cleaned, '[^0-9]', '', 'g');
  IF digits LIKE '00%' THEN
    digits := substr(digits, 3);
  END IF;
  IF digits ~ '^03[0-9]{9}$' THEN
    RETURN '+92' || substr(digits, 2);
  END IF;
  IF cleaned !~ '^\s*\+' AND digits ~ '^3[0-9]{9}$' THEN
    RETURN '+92' || digits;
  END IF;
  IF digits ~ '^923[0-9]{9}$' THEN
    RETURN '+' || digits;
  END IF;
  IF digits ~ '^0[0-9]{8,10}$' THEN
    RETURN '+92' || substr(digits, 2);
  END IF;
  IF digits ~ '^[1-9][0-9]{6,14}$' THEN
    RETURN '+' || digits;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION crm.contact_phone_country_code(input_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  WITH calling_codes(prefix, iso2) AS (
    VALUES
      ('93','AF'),('355','AL'),('213','DZ'),('54','AR'),('61','AU'),('43','AT'),('994','AZ'),
      ('973','BH'),('880','BD'),('32','BE'),('55','BR'),('359','BG'),('1','CA'),('56','CL'),
      ('86','CN'),('57','CO'),('385','HR'),('357','CY'),('420','CZ'),('45','DK'),('20','EG'),
      ('251','ET'),('358','FI'),('33','FR'),('995','GE'),('49','DE'),('233','GH'),('30','GR'),
      ('852','HK'),('36','HU'),('354','IS'),('91','IN'),('62','ID'),('98','IR'),('964','IQ'),
      ('353','IE'),('972','IL'),('39','IT'),('81','JP'),('962','JO'),('7','KZ'),('254','KE'),
      ('965','KW'),('996','KG'),('961','LB'),('218','LY'),('370','LT'),('60','MY'),('960','MV'),
      ('52','MX'),('212','MA'),('977','NP'),('31','NL'),('64','NZ'),('234','NG'),('47','NO'),
      ('968','OM'),('92','PK'),('63','PH'),('48','PL'),('351','PT'),('974','QA'),('40','RO'),
      ('7','RU'),('966','SA'),('65','SG'),('27','ZA'),('82','KR'),('34','ES'),('94','LK'),
      ('46','SE'),('41','CH'),('992','TJ'),('66','TH'),('90','TR'),('971','AE'),('44','GB'),
      ('1','US'),('998','UZ'),('84','VN')
  ), normalized AS (
    SELECT regexp_replace(coalesce(input_value, ''), '[^0-9]', '', 'g') AS digits
  ), matches AS (
    SELECT calling_codes.*
    FROM calling_codes, normalized
    WHERE normalized.digits LIKE calling_codes.prefix || '%'
  ), longest AS (
    SELECT * FROM matches
    WHERE length(prefix) = (SELECT max(length(prefix)) FROM matches)
  )
  SELECT CASE WHEN count(*) = 1 THEN min(iso2) ELSE NULL END FROM longest;
$$;

CREATE TABLE IF NOT EXISTS crm.lead_phone_numbers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES crm.leads(id) ON DELETE CASCADE,
  raw_number text NOT NULL CHECK (btrim(raw_number) <> '' AND length(raw_number) <= 64),
  normalized_e164 text CHECK (normalized_e164 IS NULL OR normalized_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  identity_key text GENERATED ALWAYS AS (
    coalesce(normalized_e164, 'raw:' || lower(btrim(raw_number)))
  ) STORED,
  country_code text CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
  label text NOT NULL DEFAULT 'Phone' CHECK (btrim(label) <> '' AND length(label) <= 80),
  is_whatsapp boolean NOT NULL DEFAULT false,
  is_primary boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 999),
  source text NOT NULL DEFAULT 'manual' CHECK (length(source) <= 40),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_phone_numbers_active_identity
  ON crm.lead_phone_numbers(lead_id, identity_key)
  WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_phone_numbers_active_primary
  ON crm.lead_phone_numbers(lead_id)
  WHERE deleted_at IS NULL AND is_primary;

CREATE INDEX IF NOT EXISTS idx_lead_phone_numbers_lead_order
  ON crm.lead_phone_numbers(lead_id, is_primary DESC, sort_order, created_at, id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lead_phone_numbers_normalized
  ON crm.lead_phone_numbers(normalized_e164)
  WHERE deleted_at IS NULL AND normalized_e164 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_lead_phone_numbers_country
  ON crm.lead_phone_numbers(country_code, lead_id)
  WHERE deleted_at IS NULL AND country_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_lead_phone_numbers_whatsapp
  ON crm.lead_phone_numbers(lead_id, sort_order)
  WHERE deleted_at IS NULL AND is_whatsapp;

CREATE OR REPLACE FUNCTION crm.touch_lead_phone_number_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_touch_lead_phone_number_updated_at ON crm.lead_phone_numbers;
CREATE TRIGGER trg_touch_lead_phone_number_updated_at
BEFORE UPDATE ON crm.lead_phone_numbers
FOR EACH ROW EXECUTE FUNCTION crm.touch_lead_phone_number_updated_at();

CREATE OR REPLACE FUNCTION crm.sync_lead_phone_numbers(target_lead_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  affected integer := 0;
  previous_sync_guard text;
BEGIN
  previous_sync_guard := current_setting('crm.syncing_lead_phone_numbers', true);
  PERFORM set_config('crm.syncing_lead_phone_numbers', 'on', true);
  WITH raw_candidates AS (
    SELECT l.id AS lead_id,
      CASE WHEN jsonb_typeof(entry.item) = 'string' THEN entry.item #>> '{}'
        ELSE coalesce(entry.item->>'raw_number', entry.item->>'number', entry.item->>'phone', entry.item->>'value') END AS raw_number,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN nullif(btrim(entry.item->>'label'), '') ELSE NULL END AS requested_label,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN upper(nullif(btrim(coalesce(entry.item->>'country_code', entry.item->>'countryCode', entry.item->>'iso2')), '')) ELSE NULL END AS requested_country,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN
        lower(coalesce(entry.item->>'is_whatsapp', entry.item->>'isWhatsapp', 'false')) IN ('true','1','yes')
        OR lower(coalesce(entry.item->>'label','')) LIKE '%whatsapp%'
        ELSE false END AS is_whatsapp,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN lower(coalesce(entry.item->>'is_primary', entry.item->>'isPrimary', 'false')) IN ('true','1','yes') ELSE false END AS requested_primary,
      CASE WHEN jsonb_typeof(entry.item) = 'object' AND coalesce(entry.item->>'sort_order', entry.item->>'sortOrder', '') ~ '^[0-9]{1,3}$'
        THEN coalesce(entry.item->>'sort_order', entry.item->>'sortOrder')::integer ELSE entry.ordinality::integer - 1 END AS requested_order,
      'lead_metadata'::text AS source, 10 AS source_rank, entry.ordinality::integer AS source_order,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN entry.item ELSE jsonb_build_object('value', entry.item #>> '{}') END AS source_payload
    FROM crm.leads l
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(l.metadata->'phone_numbers') = 'array' THEN l.metadata->'phone_numbers' ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS entry(item, ordinality)
    WHERE l.deleted_at IS NULL AND (target_lead_id IS NULL OR l.id = target_lead_id)

    UNION ALL
    SELECT l.id, l.phone, 'Phone', NULL, false, true, 0, 'lead_phone', 20, 0, '{}'::jsonb
    FROM crm.leads l
    WHERE l.deleted_at IS NULL AND nullif(btrim(l.phone), '') IS NOT NULL
      AND (target_lead_id IS NULL OR l.id = target_lead_id)

    UNION ALL
    SELECT l.id, l.whatsapp_number, 'WhatsApp', NULL, true,
      nullif(btrim(l.phone), '') IS NULL, 1, 'lead_whatsapp', 30, 0, '{}'::jsonb
    FROM crm.leads l
    WHERE l.deleted_at IS NULL AND nullif(btrim(l.whatsapp_number), '') IS NOT NULL
      AND (target_lead_id IS NULL OR l.id = target_lead_id)

    UNION ALL
    SELECT c.lead_id,
      CASE WHEN jsonb_typeof(entry.item) = 'string' THEN entry.item #>> '{}'
        ELSE coalesce(entry.item->>'raw_number', entry.item->>'number', entry.item->>'phone', entry.item->>'value') END,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN nullif(btrim(entry.item->>'label'), '') ELSE NULL END,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN upper(nullif(btrim(coalesce(entry.item->>'country_code', entry.item->>'countryCode', entry.item->>'iso2')), '')) ELSE NULL END,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN
        lower(coalesce(entry.item->>'is_whatsapp', entry.item->>'isWhatsapp', 'false')) IN ('true','1','yes')
        OR lower(coalesce(entry.item->>'label','')) LIKE '%whatsapp%'
        ELSE false END,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN lower(coalesce(entry.item->>'is_primary', entry.item->>'isPrimary', 'false')) IN ('true','1','yes') ELSE false END,
      CASE WHEN jsonb_typeof(entry.item) = 'object' AND coalesce(entry.item->>'sort_order', entry.item->>'sortOrder', '') ~ '^[0-9]{1,3}$'
        THEN coalesce(entry.item->>'sort_order', entry.item->>'sortOrder')::integer ELSE entry.ordinality::integer - 1 END,
      'customer_metadata', 40, entry.ordinality::integer,
      CASE WHEN jsonb_typeof(entry.item) = 'object' THEN entry.item ELSE jsonb_build_object('value', entry.item #>> '{}') END
    FROM crm.customers c
    JOIN crm.leads l ON l.id = c.lead_id AND l.deleted_at IS NULL
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(c.metadata->'phone_numbers') = 'array' THEN c.metadata->'phone_numbers' ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS entry(item, ordinality)
    WHERE c.deleted_at IS NULL AND (target_lead_id IS NULL OR c.lead_id = target_lead_id)

    UNION ALL
    SELECT c.lead_id, c.phone, 'Phone', NULL, false, true, 0, 'customer_phone', 50, 0, '{}'::jsonb
    FROM crm.customers c
    JOIN crm.leads l ON l.id = c.lead_id AND l.deleted_at IS NULL
    WHERE c.deleted_at IS NULL AND nullif(btrim(c.phone), '') IS NOT NULL
      AND (target_lead_id IS NULL OR c.lead_id = target_lead_id)

    UNION ALL
    SELECT c.lead_id, c.whatsapp_number, 'WhatsApp', NULL, true,
      nullif(btrim(c.phone), '') IS NULL, 1, 'customer_whatsapp', 60, 0, '{}'::jsonb
    FROM crm.customers c
    JOIN crm.leads l ON l.id = c.lead_id AND l.deleted_at IS NULL
    WHERE c.deleted_at IS NULL AND nullif(btrim(c.whatsapp_number), '') IS NOT NULL
      AND (target_lead_id IS NULL OR c.lead_id = target_lead_id)
  ), prepared AS (
    SELECT *, crm.normalize_contact_phone_e164(raw_number) AS normalized_e164,
      coalesce(crm.normalize_contact_phone_e164(raw_number), 'raw:' || lower(btrim(raw_number))) AS dedupe_key
    FROM raw_candidates
    WHERE nullif(btrim(raw_number), '') IS NOT NULL
  ), merged AS (
    SELECT lead_id, dedupe_key,
      (array_agg(btrim(raw_number) ORDER BY source_rank, source_order))[1] AS raw_number,
      max(normalized_e164) AS normalized_e164,
      (array_agg(requested_label ORDER BY source_rank, source_order) FILTER (WHERE requested_label IS NOT NULL))[1] AS requested_label,
      (array_agg(requested_country ORDER BY source_rank, source_order) FILTER (WHERE requested_country ~ '^[A-Z]{2}$'))[1] AS requested_country,
      bool_or(is_whatsapp) AS is_whatsapp,
      bool_or(requested_primary) AS requested_primary,
      bool_or(requested_primary AND source = 'lead_metadata') AS lead_metadata_primary,
      bool_or(source = 'lead_phone') AS has_lead_phone,
      bool_or(requested_primary AND source = 'customer_metadata') AS customer_metadata_primary,
      min(requested_order) AS requested_order,
      (array_agg(source ORDER BY source_rank, source_order))[1] AS source,
      min(source_rank) AS source_rank,
      (jsonb_agg(source_payload ORDER BY source_rank, source_order)->0) AS source_payload
    FROM prepared
    GROUP BY lead_id, dedupe_key
  ), ranked AS (
    SELECT merged.*,
      row_number() OVER (
        PARTITION BY lead_id
        ORDER BY lead_metadata_primary DESC, has_lead_phone DESC,
          customer_metadata_primary DESC, requested_primary DESC,
          source_rank, requested_order, dedupe_key
      ) AS primary_rank
    FROM merged
  ), upserted AS (
    INSERT INTO crm.lead_phone_numbers
      (lead_id, raw_number, normalized_e164, country_code, label, is_whatsapp, is_primary, sort_order, source, metadata)
    SELECT lead_id, raw_number, normalized_e164,
      coalesce(requested_country, crm.contact_phone_country_code(normalized_e164)),
      CASE
        WHEN requested_label IS NULL THEN CASE WHEN is_whatsapp THEN 'Phone / WhatsApp' ELSE 'Phone' END
        WHEN is_whatsapp AND requested_label = 'Phone' THEN 'Phone / WhatsApp'
        ELSE requested_label END,
      is_whatsapp, false,
      greatest(0, least(999, requested_order)), source,
      jsonb_build_object(
        'requested_primary', requested_primary,
        'primary_rank', primary_rank,
        'lead_metadata_primary', lead_metadata_primary,
        'has_lead_phone', has_lead_phone,
        'customer_metadata_primary', customer_metadata_primary,
        'source_payload', coalesce(source_payload, '{}'::jsonb)
      )
    FROM ranked
    ON CONFLICT (lead_id, identity_key) WHERE deleted_at IS NULL
    DO UPDATE SET
      raw_number = EXCLUDED.raw_number,
      normalized_e164 = EXCLUDED.normalized_e164,
      country_code = EXCLUDED.country_code,
      label = EXCLUDED.label,
      is_whatsapp = EXCLUDED.is_whatsapp,
      is_primary = false,
      sort_order = EXCLUDED.sort_order,
      source = EXCLUDED.source,
      metadata = EXCLUDED.metadata
    RETURNING id
  )
  SELECT count(*)::integer INTO affected FROM upserted;

  -- Runtime synchronization treats the current Lead/Customer contact fields
  -- as the authoritative active set. Keep removed numbers as soft-deleted
  -- history instead of leaving them active beside their replacements. The
  -- initial all-Lead backfill (target_lead_id IS NULL) remains non-destructive
  -- so a rerun cannot retire rows that were intentionally written directly to
  -- the canonical table by a later integration.
  IF target_lead_id IS NOT NULL THEN
    WITH desired_raw AS (
      SELECT CASE WHEN jsonb_typeof(entry.item) = 'string' THEN entry.item #>> '{}'
          ELSE coalesce(entry.item->>'raw_number', entry.item->>'number', entry.item->>'phone', entry.item->>'value') END AS raw_number
      FROM crm.leads l
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(l.metadata->'phone_numbers') = 'array' THEN l.metadata->'phone_numbers' ELSE '[]'::jsonb END
      ) AS entry(item)
      WHERE l.id = target_lead_id AND l.deleted_at IS NULL

      UNION ALL
      SELECT l.phone FROM crm.leads l
      WHERE l.id = target_lead_id AND l.deleted_at IS NULL AND nullif(btrim(l.phone), '') IS NOT NULL

      UNION ALL
      SELECT l.whatsapp_number FROM crm.leads l
      WHERE l.id = target_lead_id AND l.deleted_at IS NULL AND nullif(btrim(l.whatsapp_number), '') IS NOT NULL

      UNION ALL
      SELECT CASE WHEN jsonb_typeof(entry.item) = 'string' THEN entry.item #>> '{}'
          ELSE coalesce(entry.item->>'raw_number', entry.item->>'number', entry.item->>'phone', entry.item->>'value') END
      FROM crm.customers c
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(c.metadata->'phone_numbers') = 'array' THEN c.metadata->'phone_numbers' ELSE '[]'::jsonb END
      ) AS entry(item)
      WHERE c.lead_id = target_lead_id AND c.deleted_at IS NULL

      UNION ALL
      SELECT c.phone FROM crm.customers c
      WHERE c.lead_id = target_lead_id AND c.deleted_at IS NULL AND nullif(btrim(c.phone), '') IS NOT NULL

      UNION ALL
      SELECT c.whatsapp_number FROM crm.customers c
      WHERE c.lead_id = target_lead_id AND c.deleted_at IS NULL AND nullif(btrim(c.whatsapp_number), '') IS NOT NULL
    ), desired AS (
      SELECT DISTINCT coalesce(
        crm.normalize_contact_phone_e164(raw_number),
        'raw:' || lower(btrim(raw_number))
      ) AS identity_key
      FROM desired_raw
      WHERE nullif(btrim(raw_number), '') IS NOT NULL
    )
    UPDATE crm.lead_phone_numbers phones
    SET deleted_at = now(), updated_at = now()
    WHERE phones.lead_id = target_lead_id
      AND phones.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM desired WHERE desired.identity_key = phones.identity_key
      );
  END IF;

  -- Reconcile roles authoritatively. The guard suppresses the statement-level
  -- fallback trigger while the old primary is cleared, preventing a transient
  -- re-election from blocking promotion of the newly requested primary.
  UPDATE crm.lead_phone_numbers
  SET is_primary = false
  WHERE deleted_at IS NULL
    AND is_primary
    AND (target_lead_id IS NULL OR lead_id = target_lead_id);

  WITH selected AS (
    SELECT DISTINCT ON (phones.lead_id) phones.id
    FROM crm.lead_phone_numbers phones
    WHERE phones.deleted_at IS NULL
      AND (target_lead_id IS NULL OR phones.lead_id = target_lead_id)
    ORDER BY phones.lead_id,
      CASE WHEN coalesce(phones.metadata->>'primary_rank','') ~ '^[0-9]+$'
        THEN (phones.metadata->>'primary_rank')::integer ELSE 2147483647 END,
      CASE phones.source WHEN 'lead_metadata' THEN 0 WHEN 'lead_phone' THEN 1 WHEN 'lead_whatsapp' THEN 2
        WHEN 'customer_metadata' THEN 3 WHEN 'customer_phone' THEN 4 ELSE 5 END,
      phones.sort_order, phones.created_at, phones.id
  )
  UPDATE crm.lead_phone_numbers phones SET is_primary = true
  WHERE phones.id IN (SELECT id FROM selected);

  PERFORM set_config('crm.syncing_lead_phone_numbers', coalesce(previous_sync_guard, 'off'), true);
  RETURN affected;
END;
$$;

-- The unique partial index enforces "at most one" primary. These statement
-- triggers complete the invariant by electing a deterministic primary whenever
-- an active collection would otherwise have none (including soft deletion).
CREATE OR REPLACE FUNCTION crm.ensure_lead_phone_number_primaries()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF pg_trigger_depth() > 1 OR current_setting('crm.syncing_lead_phone_numbers', true) = 'on' THEN
    RETURN NULL;
  END IF;
  WITH selected AS (
    SELECT DISTINCT ON (phones.lead_id) phones.id
    FROM crm.lead_phone_numbers phones
    WHERE phones.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM crm.lead_phone_numbers primary_phone
        WHERE primary_phone.lead_id = phones.lead_id
          AND primary_phone.deleted_at IS NULL AND primary_phone.is_primary
      )
    ORDER BY phones.lead_id, phones.sort_order, phones.created_at, phones.id
  )
  UPDATE crm.lead_phone_numbers phones SET is_primary = true
  WHERE phones.id IN (SELECT id FROM selected);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_ensure_lead_phone_primary_after_insert ON crm.lead_phone_numbers;
CREATE TRIGGER trg_ensure_lead_phone_primary_after_insert
AFTER INSERT ON crm.lead_phone_numbers
FOR EACH STATEMENT EXECUTE FUNCTION crm.ensure_lead_phone_number_primaries();

DROP TRIGGER IF EXISTS trg_ensure_lead_phone_primary_after_delete ON crm.lead_phone_numbers;
CREATE TRIGGER trg_ensure_lead_phone_primary_after_delete
AFTER DELETE ON crm.lead_phone_numbers
FOR EACH STATEMENT EXECUTE FUNCTION crm.ensure_lead_phone_number_primaries();

DROP TRIGGER IF EXISTS trg_ensure_lead_phone_primary_after_update ON crm.lead_phone_numbers;
CREATE TRIGGER trg_ensure_lead_phone_primary_after_update
AFTER UPDATE OF is_primary, deleted_at ON crm.lead_phone_numbers
FOR EACH STATEMENT EXECUTE FUNCTION crm.ensure_lead_phone_number_primaries();

-- Initial convergence from both relational legacy columns and any prior
-- metadata arrays. Re-running the migration is safe because identity_key is
-- unique only within a Lead and the synchronization function upserts by it.
SELECT crm.sync_lead_phone_numbers(NULL);

WITH phone_sets AS (
  SELECT phones.lead_id,
    jsonb_agg(
      coalesce(
        CASE WHEN jsonb_typeof(phones.metadata->'source_payload') = 'object'
          THEN phones.metadata->'source_payload' ELSE '{}'::jsonb END,
        '{}'::jsonb
      ) || jsonb_strip_nulls(jsonb_build_object(
        'id', phones.id::text,
        'raw_number', phones.raw_number,
        'number', phones.raw_number,
        'normalized_e164', phones.normalized_e164,
        'country_code', phones.country_code,
        'label', phones.label,
        'is_whatsapp', phones.is_whatsapp,
        'is_primary', phones.is_primary,
        'sort_order', phones.sort_order,
        'source', phones.source
      ))
      ORDER BY phones.is_primary DESC, phones.sort_order, phones.created_at, phones.id
    ) AS phone_numbers
  FROM crm.lead_phone_numbers phones
  WHERE phones.deleted_at IS NULL
  GROUP BY phones.lead_id
)
UPDATE crm.leads leads
SET metadata = jsonb_set(coalesce(leads.metadata, '{}'::jsonb), '{phone_numbers}', phone_sets.phone_numbers, true)
FROM phone_sets
WHERE leads.id = phone_sets.lead_id
  AND coalesce(leads.metadata->'phone_numbers', '[]'::jsonb) IS DISTINCT FROM phone_sets.phone_numbers;

WITH phone_sets AS (
  SELECT phones.lead_id,
    jsonb_agg(
      coalesce(
        CASE WHEN jsonb_typeof(phones.metadata->'source_payload') = 'object'
          THEN phones.metadata->'source_payload' ELSE '{}'::jsonb END,
        '{}'::jsonb
      ) || jsonb_strip_nulls(jsonb_build_object(
        'id', phones.id::text,
        'raw_number', phones.raw_number,
        'number', phones.raw_number,
        'normalized_e164', phones.normalized_e164,
        'country_code', phones.country_code,
        'label', phones.label,
        'is_whatsapp', phones.is_whatsapp,
        'is_primary', phones.is_primary,
        'sort_order', phones.sort_order,
        'source', phones.source
      ))
      ORDER BY phones.is_primary DESC, phones.sort_order, phones.created_at, phones.id
    ) AS phone_numbers
  FROM crm.lead_phone_numbers phones
  WHERE phones.deleted_at IS NULL
  GROUP BY phones.lead_id
)
UPDATE crm.customers customers
SET metadata = jsonb_set(coalesce(customers.metadata, '{}'::jsonb), '{phone_numbers}', phone_sets.phone_numbers, true)
FROM phone_sets
WHERE customers.lead_id = phone_sets.lead_id
  AND customers.deleted_at IS NULL
  AND coalesce(customers.metadata->'phone_numbers', '[]'::jsonb) IS DISTINCT FROM phone_sets.phone_numbers;

CREATE OR REPLACE FUNCTION crm.sync_lead_phone_numbers_from_lead()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT'
    OR NEW.phone IS DISTINCT FROM OLD.phone
    OR NEW.whatsapp_number IS DISTINCT FROM OLD.whatsapp_number
    OR NEW.metadata->'phone_numbers' IS DISTINCT FROM OLD.metadata->'phone_numbers' THEN
    PERFORM crm.sync_lead_phone_numbers(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_lead_phone_numbers_from_lead ON crm.leads;
CREATE TRIGGER trg_sync_lead_phone_numbers_from_lead
AFTER INSERT OR UPDATE OF phone, whatsapp_number, metadata ON crm.leads
FOR EACH ROW EXECUTE FUNCTION crm.sync_lead_phone_numbers_from_lead();

CREATE OR REPLACE FUNCTION crm.sync_lead_phone_numbers_from_customer()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT'
    OR NEW.phone IS DISTINCT FROM OLD.phone
    OR NEW.whatsapp_number IS DISTINCT FROM OLD.whatsapp_number
    OR NEW.metadata->'phone_numbers' IS DISTINCT FROM OLD.metadata->'phone_numbers' THEN
    PERFORM crm.sync_lead_phone_numbers(NEW.lead_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_lead_phone_numbers_from_customer ON crm.customers;
CREATE TRIGGER trg_sync_lead_phone_numbers_from_customer
AFTER INSERT OR UPDATE OF phone, whatsapp_number, metadata ON crm.customers
FOR EACH ROW EXECUTE FUNCTION crm.sync_lead_phone_numbers_from_customer();
