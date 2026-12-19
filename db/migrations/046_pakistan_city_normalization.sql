-- Canonical Pakistan city storage for Leads, Customers, Follow-ups facets, and
-- server-side filters. The alias catalogue mirrors the shared CRM city data.
CREATE TABLE IF NOT EXISTS crm.pakistan_city_aliases (
  alias_key text PRIMARY KEY CHECK (btrim(alias_key) <> ''),
  canonical_city text NOT NULL CHECK (btrim(canonical_city) <> ''),
  province text NOT NULL CHECK (btrim(province) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pakistan_city_aliases_canonical
  ON crm.pakistan_city_aliases(canonical_city, alias_key);

CREATE OR REPLACE FUNCTION crm.normalize_city_lookup_key(input_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT btrim(
    regexp_replace(
      lower(replace(coalesce(input_value, ''), '&', ' and ')),
      '[^a-z0-9]+',
      ' ',
      'g'
    )
  )
$$;

WITH city_catalog(canonical_city, province, aliases) AS (
  VALUES
    ('Abbottabad', 'Khyber Pakhtunkhwa', ARRAY['Abbotabad']::text[]),
    ('Ahmedpur East', 'Punjab', ARRAY['Ahmadpur East', 'Ahmed Pur East', 'Ahmad Pur East']::text[]),
    ('Arifwala', 'Punjab', ARRAY['Arif Wala']::text[]),
    ('Attock', 'Punjab', ARRAY['Campbellpur']::text[]),
    ('Badin', 'Sindh', ARRAY[]::text[]),
    ('Bahawalnagar', 'Punjab', ARRAY['Bahawal Nagar']::text[]),
    ('Bahawalpur', 'Punjab', ARRAY['Bahawal Pur', 'BWP']::text[]),
    ('Bannu', 'Khyber Pakhtunkhwa', ARRAY[]::text[]),
    ('Bhakkar', 'Punjab', ARRAY[]::text[]),
    ('Bhalwal', 'Punjab', ARRAY[]::text[]),
    ('Burewala', 'Punjab', ARRAY['Bure Wala']::text[]),
    ('Chaman', 'Balochistan', ARRAY[]::text[]),
    ('Charsadda', 'Khyber Pakhtunkhwa', ARRAY['Charsada']::text[]),
    ('Chiniot', 'Punjab', ARRAY[]::text[]),
    ('Chishtian', 'Punjab', ARRAY[]::text[]),
    ('Dadu', 'Sindh', ARRAY[]::text[]),
    ('Daska', 'Punjab', ARRAY[]::text[]),
    ('Dera Ghazi Khan', 'Punjab', ARRAY['DG Khan', 'D.G. Khan', 'D G Khan']::text[]),
    ('Dera Ismail Khan', 'Khyber Pakhtunkhwa', ARRAY['DI Khan', 'D.I. Khan', 'D I Khan']::text[]),
    ('Faisalabad', 'Punjab', ARRAY['FSD', 'Lyallpur']::text[]),
    ('Ghotki', 'Sindh', ARRAY[]::text[]),
    ('Gilgit', 'Gilgit-Baltistan', ARRAY['Gilgit City']::text[]),
    ('Gojra', 'Punjab', ARRAY[]::text[]),
    ('Gujranwala', 'Punjab', ARRAY['GRW']::text[]),
    ('Gujrat', 'Punjab', ARRAY['Gujrat Pakistan']::text[]),
    ('Hafizabad', 'Punjab', ARRAY['Hafiz Abad']::text[]),
    ('Haripur', 'Khyber Pakhtunkhwa', ARRAY['Hari Pur']::text[]),
    ('Hyderabad', 'Sindh', ARRAY['Hyderabad Sindh', 'Hyderabad Pakistan']::text[]),
    ('Islamabad', 'Islamabad Capital Territory', ARRAY['ISB', 'Islamabad Capital Territory']::text[]),
    ('Jacobabad', 'Sindh', ARRAY['Jacob Abad']::text[]),
    ('Jaranwala', 'Punjab', ARRAY[]::text[]),
    ('Jhelum', 'Punjab', ARRAY[]::text[]),
    ('Jhang', 'Punjab', ARRAY[]::text[]),
    ('Karachi', 'Sindh', ARRAY['KHI', 'Karachi City']::text[]),
    ('Kasur', 'Punjab', ARRAY[]::text[]),
    ('Khairpur', 'Sindh', ARRAY['Khair Pur', 'Khairpur Mirs']::text[]),
    ('Khanewal', 'Punjab', ARRAY['Khanewal City']::text[]),
    ('Khanpur', 'Punjab', ARRAY['Khan Pur']::text[]),
    ('Khushab', 'Punjab', ARRAY[]::text[]),
    ('Kohat', 'Khyber Pakhtunkhwa', ARRAY[]::text[]),
    ('Kot Addu', 'Punjab', ARRAY['Kotaddu']::text[]),
    ('Lahore', 'Punjab', ARRAY['LHR', 'Lahore City']::text[]),
    ('Larkana', 'Sindh', ARRAY['Larkano']::text[]),
    ('Lodhran', 'Punjab', ARRAY[]::text[]),
    ('Mandi Bahauddin', 'Punjab', ARRAY['Mandi Baha ud Din', 'Mandi Baha-ud-Din', 'M B Din']::text[]),
    ('Mansehra', 'Khyber Pakhtunkhwa', ARRAY[]::text[]),
    ('Mardan', 'Khyber Pakhtunkhwa', ARRAY[]::text[]),
    ('Mianwali', 'Punjab', ARRAY['Mian Wali']::text[]),
    ('Mingora', 'Khyber Pakhtunkhwa', ARRAY['Mingawara', 'Mingora Swat']::text[]),
    ('Mirpur', 'Azad Jammu and Kashmir', ARRAY['Mirpur AJK', 'Mirpur Azad Kashmir']::text[]),
    ('Mirpur Khas', 'Sindh', ARRAY['Mirpurkhas']::text[]),
    ('Multan', 'Punjab', ARRAY['Multan City']::text[]),
    ('Muridke', 'Punjab', ARRAY[]::text[]),
    ('Muzaffarabad', 'Azad Jammu and Kashmir', ARRAY['Muzaffarabad AJK', 'Muzaffar Abad']::text[]),
    ('Muzaffargarh', 'Punjab', ARRAY['Muzaffar Garh']::text[]),
    ('Nankana Sahib', 'Punjab', ARRAY['Nankana']::text[]),
    ('Narowal', 'Punjab', ARRAY[]::text[]),
    ('Nawabshah', 'Sindh', ARRAY['Shaheed Benazirabad', 'Benazirabad']::text[]),
    ('Nowshera', 'Khyber Pakhtunkhwa', ARRAY['Naushera']::text[]),
    ('Okara', 'Punjab', ARRAY[]::text[]),
    ('Pakpattan', 'Punjab', ARRAY['Pak Pattan']::text[]),
    ('Peshawar', 'Khyber Pakhtunkhwa', ARRAY['Peshawar City']::text[]),
    ('Quetta', 'Balochistan', ARRAY['Quetta City']::text[]),
    ('Rahim Yar Khan', 'Punjab', ARRAY['Rahimyar Khan', 'RYK']::text[]),
    ('Rawalpindi', 'Punjab', ARRAY['RWP', 'Pindi']::text[]),
    ('Sadiqabad', 'Punjab', ARRAY['Sadiq Abad']::text[]),
    ('Sahiwal', 'Punjab', ARRAY['Montgomery']::text[]),
    ('Sargodha', 'Punjab', ARRAY['SGD']::text[]),
    ('Sheikhupura', 'Punjab', ARRAY['Sheikhupura City']::text[]),
    ('Shikarpur', 'Sindh', ARRAY['Shikar Pur']::text[]),
    ('Sialkot', 'Punjab', ARRAY['SKT']::text[]),
    ('Sukkur', 'Sindh', ARRAY['Sukkur City']::text[]),
    ('Swabi', 'Khyber Pakhtunkhwa', ARRAY[]::text[]),
    ('Taxila', 'Punjab', ARRAY[]::text[]),
    ('Toba Tek Singh', 'Punjab', ARRAY['TTS']::text[]),
    ('Turbat', 'Balochistan', ARRAY[]::text[]),
    ('Vehari', 'Punjab', ARRAY['Vihari']::text[]),
    ('Wah Cantonment', 'Punjab', ARRAY['Wah Cantt', 'Wah']::text[]),
    ('Wazirabad', 'Punjab', ARRAY['Wazir Abad']::text[]),
    ('Zhob', 'Balochistan', ARRAY[]::text[])
), expanded AS (
  SELECT
    crm.normalize_city_lookup_key(alias_name) AS alias_key,
    city_catalog.canonical_city,
    city_catalog.province
  FROM city_catalog
  CROSS JOIN LATERAL unnest(array_prepend(city_catalog.canonical_city, city_catalog.aliases)) AS alias_name
)
INSERT INTO crm.pakistan_city_aliases(alias_key, canonical_city, province)
SELECT DISTINCT alias_key, canonical_city, province
FROM expanded
WHERE alias_key <> ''
ON CONFLICT (alias_key) DO UPDATE
SET canonical_city = EXCLUDED.canonical_city,
    province = EXCLUDED.province,
    updated_at = CASE
      WHEN crm.pakistan_city_aliases.canonical_city IS DISTINCT FROM EXCLUDED.canonical_city
        OR crm.pakistan_city_aliases.province IS DISTINCT FROM EXCLUDED.province
      THEN now()
      ELSE crm.pakistan_city_aliases.updated_at
    END;

CREATE OR REPLACE FUNCTION crm.normalize_pakistan_city(input_value text)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN input_value IS NULL THEN NULL
    WHEN btrim(input_value) = '' THEN ''
    ELSE coalesce(
      (
        SELECT city.canonical_city
        FROM crm.pakistan_city_aliases city
        WHERE city.alias_key = crm.normalize_city_lookup_key(input_value)
      ),
      btrim(regexp_replace(input_value, '\s+', ' ', 'g'))
    )
  END
$$;

CREATE OR REPLACE FUNCTION crm.pakistan_city_metadata(input_metadata jsonb, input_value text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  city_key text := crm.normalize_city_lookup_key(input_value);
  canonical_name text;
  province_name text;
  result jsonb := coalesce(input_metadata, '{}'::jsonb);
BEGIN
  SELECT city.canonical_city, city.province
    INTO canonical_name, province_name
  FROM crm.pakistan_city_aliases city
  WHERE city.alias_key = city_key;

  IF canonical_name IS NULL THEN
    RETURN result;
  END IF;

  result := jsonb_set(result, '{city}', to_jsonb(canonical_name), true);
  result := jsonb_set(result, '{city_key}', to_jsonb(city_key), true);
  result := jsonb_set(result, '{city_province}', to_jsonb(province_name), true);
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION crm.canonicalize_lead_city()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  raw_city text := coalesce(nullif(btrim(NEW.city), ''), nullif(btrim(coalesce(NEW.metadata, '{}'::jsonb)->>'city'), ''));
  canonical_name text;
BEGIN
  IF raw_city IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT city.canonical_city
    INTO canonical_name
  FROM crm.pakistan_city_aliases city
  WHERE city.alias_key = crm.normalize_city_lookup_key(raw_city);

  IF canonical_name IS NOT NULL THEN
    NEW.city := canonical_name;
    NEW.metadata := crm.pakistan_city_metadata(NEW.metadata, raw_city);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION crm.canonicalize_customer_city()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  raw_city text := nullif(btrim(coalesce(NEW.metadata, '{}'::jsonb)->>'city'), '');
BEGIN
  IF raw_city IS NOT NULL THEN
    NEW.metadata := crm.pakistan_city_metadata(NEW.metadata, raw_city);
  END IF;
  RETURN NEW;
END;
$$;

-- Backfill only recognized aliases and keep operational activity timestamps
-- unchanged. A failed migration transaction restores trigger state atomically.
ALTER TABLE crm.leads DISABLE TRIGGER set_updated_at;
UPDATE crm.leads lead
SET city = city.canonical_city,
    metadata = crm.pakistan_city_metadata(lead.metadata, coalesce(nullif(btrim(lead.city), ''), lead.metadata->>'city'))
FROM crm.pakistan_city_aliases city
WHERE city.alias_key = crm.normalize_city_lookup_key(coalesce(nullif(btrim(lead.city), ''), lead.metadata->>'city'))
  AND (
    lead.city IS DISTINCT FROM city.canonical_city
    OR lead.metadata IS DISTINCT FROM crm.pakistan_city_metadata(lead.metadata, coalesce(nullif(btrim(lead.city), ''), lead.metadata->>'city'))
  );
ALTER TABLE crm.leads ENABLE TRIGGER set_updated_at;

ALTER TABLE crm.customers DISABLE TRIGGER set_updated_at;
UPDATE crm.customers customer
SET metadata = crm.pakistan_city_metadata(customer.metadata, customer.metadata->>'city')
FROM crm.pakistan_city_aliases city
WHERE city.alias_key = crm.normalize_city_lookup_key(customer.metadata->>'city')
  AND customer.metadata IS DISTINCT FROM crm.pakistan_city_metadata(customer.metadata, customer.metadata->>'city');
ALTER TABLE crm.customers ENABLE TRIGGER set_updated_at;

DROP TRIGGER IF EXISTS trg_canonicalize_lead_city ON crm.leads;
CREATE TRIGGER trg_canonicalize_lead_city
BEFORE INSERT OR UPDATE OF city, metadata ON crm.leads
FOR EACH ROW EXECUTE FUNCTION crm.canonicalize_lead_city();

DROP TRIGGER IF EXISTS trg_canonicalize_customer_city ON crm.customers;
CREATE TRIGGER trg_canonicalize_customer_city
BEFORE INSERT OR UPDATE OF metadata ON crm.customers
FOR EACH ROW EXECUTE FUNCTION crm.canonicalize_customer_city();

COMMENT ON TABLE crm.pakistan_city_aliases IS
  'Canonical Pakistan city names and accepted lookup aliases used by CRM filters and facets.';
COMMENT ON FUNCTION crm.normalize_pakistan_city(text) IS
  'Returns a canonical Pakistan city for a known alias and preserves unknown city values.';
