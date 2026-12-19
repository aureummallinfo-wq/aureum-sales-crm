-- Lead Bank: staged member inventory, deterministic phone search, and atomic self-claim.
--
-- Lead Bank inventory stays outside crm.leads until an explicit claim. Importing
-- or publishing must not change active Lead, Client, Follow-up, or activity totals.

CREATE TABLE IF NOT EXISTS crm.lead_bank_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  source_name text NOT NULL CHECK (char_length(btrim(source_name)) BETWEEN 1 AND 180),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'staged' CHECK (status IN ('staged','published','archived')),
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  ready_rows integer NOT NULL DEFAULT 0 CHECK (ready_rows >= 0),
  review_rows integer NOT NULL DEFAULT 0 CHECK (review_rows >= 0),
  duplicate_rows integer NOT NULL DEFAULT 0 CHECK (duplicate_rows >= 0),
  rejected_rows integer NOT NULL DEFAULT 0 CHECK (rejected_rows >= 0),
  created_by uuid NOT NULL REFERENCES crm.users(id) ON DELETE RESTRICT,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  archived_at timestamptz,
  CONSTRAINT lead_bank_import_batch_lifecycle_check CHECK (
    (status='staged' AND published_at IS NULL AND archived_at IS NULL)
    OR (status='published' AND published_at IS NOT NULL AND archived_at IS NULL)
    OR (status='archived' AND archived_at IS NOT NULL)
  ),
  CONSTRAINT lead_bank_import_batch_source_unique UNIQUE (workspace_id, source_sha256)
);

CREATE TABLE IF NOT EXISTS crm.lead_bank_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  import_batch_id uuid NOT NULL REFERENCES crm.lead_bank_import_batches(id) ON DELETE RESTRICT,
  membership_no text NOT NULL CHECK (char_length(btrim(membership_no)) BETWEEN 1 AND 64),
  full_name text NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 240),
  address text NOT NULL DEFAULT '',
  society_area text,
  plot_no text,
  source_page integer CHECK (source_page IS NULL OR source_page > 0),
  source_row_number integer CHECK (source_row_number IS NULL OR source_row_number > 0),
  source_row_hash text NOT NULL CHECK (source_row_hash ~ '^[0-9a-f]{64}$'),
  qa_status text NOT NULL DEFAULT 'review' CHECK (qa_status IN ('ready','review','duplicate','rejected')),
  qa_notes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(qa_notes)='array'),
  state text NOT NULL DEFAULT 'staged' CHECK (state IN ('staged','available','quarantined','claimed','archived')),
  claimed_by uuid REFERENCES crm.users(id) ON DELETE RESTRICT,
  claimed_team_id uuid REFERENCES crm.teams(id) ON DELETE SET NULL,
  claimed_at timestamptz,
  crm_lead_id uuid UNIQUE REFERENCES crm.leads(id) ON DELETE RESTRICT,
  raw_row jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(raw_row)='object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT lead_bank_record_publish_check CHECK (state <> 'available' OR qa_status='ready'),
  CONSTRAINT lead_bank_record_quarantine_check CHECK (state <> 'quarantined' OR qa_status <> 'ready'),
  CONSTRAINT lead_bank_record_claim_check CHECK (
    (state='claimed' AND qa_status='ready' AND claimed_by IS NOT NULL AND claimed_at IS NOT NULL AND crm_lead_id IS NOT NULL)
    OR
    (state <> 'claimed' AND claimed_by IS NULL AND claimed_team_id IS NULL AND claimed_at IS NULL AND crm_lead_id IS NULL)
  ),
  CONSTRAINT lead_bank_record_archive_check CHECK (
    (state='archived' AND archived_at IS NOT NULL) OR (state <> 'archived' AND archived_at IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_bank_membership_active
  ON crm.lead_bank_records(workspace_id, membership_no)
  WHERE state <> 'archived';
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_bank_source_row_hash
  ON crm.lead_bank_records(workspace_id, source_row_hash);
CREATE INDEX IF NOT EXISTS idx_lead_bank_available_society
  ON crm.lead_bank_records(workspace_id, society_area, membership_no)
  WHERE state='available' AND qa_status='ready';
CREATE INDEX IF NOT EXISTS idx_lead_bank_batch_state
  ON crm.lead_bank_records(import_batch_id, state, qa_status);

CREATE TABLE IF NOT EXISTS crm.lead_bank_phones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  lead_bank_record_id uuid NOT NULL REFERENCES crm.lead_bank_records(id) ON DELETE CASCADE,
  source_field text NOT NULL CHECK (source_field IN ('phone','phone_office','mobile','other')),
  raw_number text NOT NULL CHECK (char_length(raw_number) <= 80),
  normalized_e164 text CHECK (normalized_e164 IS NULL OR normalized_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  validation_status text NOT NULL CHECK (validation_status IN ('valid','ambiguous','scientific','missing','invalid')),
  searchable boolean NOT NULL DEFAULT false,
  is_primary boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lead_bank_phone_searchable_check CHECK (
    NOT searchable OR (validation_status='valid' AND normalized_e164 IS NOT NULL)
  ),
  CONSTRAINT lead_bank_phone_primary_check CHECK (NOT is_primary OR searchable),
  CONSTRAINT lead_bank_phone_source_unique UNIQUE (lead_bank_record_id, source_field, raw_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_bank_phone_primary
  ON crm.lead_bank_phones(lead_bank_record_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS idx_lead_bank_phone_search
  ON crm.lead_bank_phones(workspace_id, normalized_e164, lead_bank_record_id)
  WHERE searchable AND normalized_e164 IS NOT NULL;

CREATE TABLE IF NOT EXISTS crm.lead_bank_claim_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  lead_bank_record_id uuid NOT NULL REFERENCES crm.lead_bank_records(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES crm.users(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed')),
  resulting_lead_id uuid REFERENCES crm.leads(id) ON DELETE RESTRICT,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT lead_bank_claim_receipt_completion_check CHECK (
    (status='pending' AND resulting_lead_id IS NULL AND completed_at IS NULL)
    OR (status='completed' AND resulting_lead_id IS NOT NULL AND completed_at IS NOT NULL)
  ),
  CONSTRAINT lead_bank_claim_receipt_unique UNIQUE (workspace_id, actor_user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_lead_bank_claim_receipts_record
  ON crm.lead_bank_claim_receipts(workspace_id, lead_bank_record_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_lead_bank_batch_updated_at ON crm.lead_bank_import_batches;
CREATE TRIGGER trg_lead_bank_batch_updated_at
BEFORE UPDATE ON crm.lead_bank_import_batches
FOR EACH ROW EXECUTE FUNCTION crm.set_updated_at();

DROP TRIGGER IF EXISTS trg_lead_bank_record_updated_at ON crm.lead_bank_records;
CREATE TRIGGER trg_lead_bank_record_updated_at
BEFORE UPDATE ON crm.lead_bank_records
FOR EACH ROW EXECUTE FUNCTION crm.set_updated_at();

INSERT INTO crm.lead_sources(workspace_id,name,slug,is_default,is_active)
SELECT id,'Lead Bank','lead-bank',false,true FROM crm.workspaces
ON CONFLICT (workspace_id,slug) DO UPDATE SET name=EXCLUDED.name,is_active=true;

CREATE OR REPLACE FUNCTION crm.publish_lead_bank_batch(
  input_workspace_id uuid,
  input_batch_id uuid,
  input_actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  actor crm.users;
  batch crm.lead_bank_import_batches;
  available_count integer := 0;
  quarantine_count integer := 0;
BEGIN
  SELECT * INTO actor FROM crm.users
  WHERE id=input_actor_user_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active';
  IF actor.id IS NULL OR actor.role_key <> 'super_admin' THEN
    RAISE EXCEPTION 'LEAD_BANK_PUBLISH_FORBIDDEN';
  END IF;

  SELECT * INTO batch FROM crm.lead_bank_import_batches
  WHERE id=input_batch_id AND workspace_id=input_workspace_id
  FOR UPDATE;
  IF batch.id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_BATCH_NOT_FOUND'; END IF;
  IF batch.status='archived' THEN RAISE EXCEPTION 'LEAD_BANK_BATCH_ARCHIVED'; END IF;

  UPDATE crm.lead_bank_records SET state='available'
  WHERE workspace_id=input_workspace_id AND import_batch_id=input_batch_id
    AND state='staged' AND qa_status='ready';
  GET DIAGNOSTICS available_count = ROW_COUNT;

  UPDATE crm.lead_bank_records SET state='quarantined'
  WHERE workspace_id=input_workspace_id AND import_batch_id=input_batch_id
    AND state='staged' AND qa_status <> 'ready';
  GET DIAGNOSTICS quarantine_count = ROW_COUNT;

  UPDATE crm.lead_bank_import_batches
  SET status='published', published_at=coalesce(published_at,now())
  WHERE id=input_batch_id;

  INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
  VALUES(input_workspace_id,input_actor_user_id,'lead_bank_batch_published','lead_bank_import_batch',input_batch_id,
    jsonb_build_object('available',available_count,'quarantined',quarantine_count));

  RETURN jsonb_build_object('available',available_count,'quarantined',quarantine_count);
END
$$;

CREATE OR REPLACE FUNCTION crm.claim_lead_bank_record(
  input_workspace_id uuid,
  input_record_id uuid,
  input_actor_user_id uuid,
  input_idempotency_key text,
  input_request_hash text,
  input_expected_version integer DEFAULT NULL,
  input_matched_phone_e164 text DEFAULT NULL,
  input_allow_shared_phone boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  actor crm.users;
  bank_record crm.lead_bank_records;
  receipt crm.lead_bank_claim_receipts;
  request_hash_value text;
  status_uuid uuid;
  source_uuid uuid;
  created_lead_id uuid;
  primary_phone text;
  phones_json jsonb := '[]'::jsonb;
  matching_active_lead uuid;
  shared_count integer := 0;
BEGIN
  IF input_idempotency_key IS NULL OR char_length(btrim(input_idempotency_key)) NOT BETWEEN 8 AND 128 THEN
    RAISE EXCEPTION 'LEAD_BANK_IDEMPOTENCY_REQUIRED';
  END IF;

  IF input_request_hash IS NULL OR input_request_hash !~ '^[0-9a-f]{64}

  SELECT * INTO actor FROM crm.users
  WHERE id=input_actor_user_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active';
  IF actor.id IS NULL OR actor.role_key <> 'sales_agent' THEN RAISE EXCEPTION 'LEAD_BANK_CLAIM_FORBIDDEN'; END IF;
  IF actor.team_id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_AGENT_TEAM_REQUIRED'; END IF;

  INSERT INTO crm.lead_bank_claim_receipts(workspace_id,lead_bank_record_id,actor_user_id,idempotency_key,request_hash)
  VALUES(input_workspace_id,input_record_id,input_actor_user_id,btrim(input_idempotency_key),request_hash_value)
  ON CONFLICT (workspace_id,actor_user_id,idempotency_key) DO NOTHING;

  SELECT * INTO receipt FROM crm.lead_bank_claim_receipts
  WHERE workspace_id=input_workspace_id AND actor_user_id=input_actor_user_id
    AND idempotency_key=btrim(input_idempotency_key)
  FOR UPDATE;

  IF receipt.request_hash IS DISTINCT FROM request_hash_value THEN RAISE EXCEPTION 'LEAD_BANK_IDEMPOTENCY_CONFLICT'; END IF;
  IF receipt.status='completed' THEN RETURN receipt.resulting_lead_id; END IF;

  SELECT * INTO bank_record FROM crm.lead_bank_records
  WHERE id=input_record_id AND workspace_id=input_workspace_id
  FOR UPDATE;
  IF bank_record.id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_RECORD_NOT_FOUND'; END IF;

  IF bank_record.state='claimed' THEN
    IF bank_record.claimed_by=input_actor_user_id AND bank_record.crm_lead_id IS NOT NULL THEN
      UPDATE crm.lead_bank_claim_receipts
      SET status='completed',resulting_lead_id=bank_record.crm_lead_id,
          response=jsonb_build_object('lead_id',bank_record.crm_lead_id,'replayed',true),completed_at=now()
      WHERE id=receipt.id;
      RETURN bank_record.crm_lead_id;
    END IF;
    RAISE EXCEPTION 'LEAD_BANK_ALREADY_CLAIMED';
  END IF;

  IF bank_record.state <> 'available' OR bank_record.qa_status <> 'ready' THEN
    RAISE EXCEPTION 'LEAD_BANK_RECORD_NOT_AVAILABLE';
  END IF;
  IF input_expected_version IS NOT NULL AND bank_record.version <> input_expected_version THEN
    RAISE EXCEPTION 'LEAD_BANK_STALE_VERSION';
  END IF;

  IF input_matched_phone_e164 IS NOT NULL AND NOT input_allow_shared_phone THEN
    SELECT count(DISTINCT other.lead_bank_record_id)::integer INTO shared_count
    FROM crm.lead_bank_phones selected
    JOIN crm.lead_bank_phones other
      ON other.workspace_id=selected.workspace_id
     AND other.normalized_e164=selected.normalized_e164
     AND other.searchable
    JOIN crm.lead_bank_records candidate
      ON candidate.id=other.lead_bank_record_id
     AND candidate.workspace_id=input_workspace_id
     AND candidate.state='available'
     AND candidate.qa_status='ready'
    WHERE selected.workspace_id=input_workspace_id
      AND selected.lead_bank_record_id=input_record_id
      AND selected.searchable
      AND selected.normalized_e164=input_matched_phone_e164;
    IF shared_count > 1 THEN RAISE EXCEPTION 'LEAD_BANK_SHARED_PHONE_CONFIRMATION_REQUIRED'; END IF;
  END IF;

  SELECT lead.id INTO matching_active_lead
  FROM crm.leads lead
  WHERE lead.workspace_id=input_workspace_id AND lead.deleted_at IS NULL
    AND (
      (lead.external_source='lead-bank' AND lead.external_lead_id=bank_record.membership_no)
      OR (
        lower(regexp_replace(btrim(lead.full_name),'\s+',' ','g'))
          = lower(regexp_replace(btrim(bank_record.full_name),'\s+',' ','g'))
        AND EXISTS (
          SELECT 1
          FROM crm.lead_phone_numbers existing_phone
          JOIN crm.lead_bank_phones bank_phone
            ON bank_phone.workspace_id=input_workspace_id
           AND bank_phone.lead_bank_record_id=input_record_id
           AND bank_phone.searchable
           AND bank_phone.normalized_e164=existing_phone.normalized_e164
          WHERE existing_phone.lead_id=lead.id AND existing_phone.deleted_at IS NULL
        )
      )
    )
  LIMIT 1;
  IF matching_active_lead IS NOT NULL THEN RAISE EXCEPTION 'LEAD_BANK_EXISTING_CRM_LEAD'; END IF;

  SELECT id INTO status_uuid FROM crm.lead_statuses
  WHERE workspace_id=input_workspace_id AND is_active
    AND (slug='new' OR lower(name)='new')
  ORDER BY CASE WHEN slug='new' THEN 0 ELSE 1 END,sort_order,id LIMIT 1;
  IF status_uuid IS NULL THEN
    SELECT id INTO status_uuid FROM crm.lead_statuses
    WHERE workspace_id=input_workspace_id AND is_active AND is_default
    ORDER BY sort_order,id LIMIT 1;
  END IF;
  IF status_uuid IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_NEW_STATUS_REQUIRED'; END IF;

  INSERT INTO crm.lead_sources(workspace_id,name,slug,is_default,is_active)
  VALUES(input_workspace_id,'Lead Bank','lead-bank',false,true)
  ON CONFLICT (workspace_id,slug) DO UPDATE SET name=EXCLUDED.name,is_active=true
  RETURNING id INTO source_uuid;

  SELECT raw_number INTO primary_phone
  FROM crm.lead_bank_phones
  WHERE workspace_id=input_workspace_id AND lead_bank_record_id=input_record_id AND searchable
  ORDER BY is_primary DESC,
    CASE source_field WHEN 'mobile' THEN 0 WHEN 'phone' THEN 1 WHEN 'phone_office' THEN 2 ELSE 3 END,
    created_at,id
  LIMIT 1;

  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'raw_number',raw_number,'number',raw_number,'normalized_e164',normalized_e164,
      'label',CASE source_field WHEN 'phone_office' THEN 'Office' WHEN 'mobile' THEN 'Mobile' ELSE 'Phone' END,
      'is_primary',is_primary,'is_whatsapp',false,'source','lead_bank'
    )) ORDER BY is_primary DESC,
      CASE source_field WHEN 'mobile' THEN 0 WHEN 'phone' THEN 1 WHEN 'phone_office' THEN 2 ELSE 3 END,
      created_at,id), '[]'::jsonb)
  INTO phones_json
  FROM crm.lead_bank_phones
  WHERE workspace_id=input_workspace_id AND lead_bank_record_id=input_record_id AND searchable;

  INSERT INTO crm.leads(
    workspace_id,full_name,phone,area,status_id,source_id,priority,
    assigned_agent_id,assigned_team_id,created_by,external_source,external_lead_id,
    idempotency_key,metadata,received_at,lead_temperature
  ) VALUES (
    input_workspace_id,bank_record.full_name,primary_phone,bank_record.society_area,
    status_uuid,source_uuid,'Medium',input_actor_user_id,actor.team_id,input_actor_user_id,
    'lead-bank',bank_record.membership_no,'lead-bank:'||bank_record.id::text,
    jsonb_strip_nulls(jsonb_build_object(
      'lead_bank_record_id',bank_record.id,'lead_bank_membership_no',bank_record.membership_no,
      'lead_bank_import_batch_id',bank_record.import_batch_id,
      'address',nullif(bank_record.address,''),'society_area',bank_record.society_area,
      'plot_no',bank_record.plot_no,'source_page',bank_record.source_page,
      'phone_numbers',phones_json,'needs_action',true
    )),
    now(),'very_cold'
  ) RETURNING id INTO created_lead_id;

  INSERT INTO crm.lead_assignment_history(
    lead_id,from_agent_id,to_agent_id,from_team_id,to_team_id,changed_by,
    event_type,reassignment_reason,requires_action,assignment_source
  ) VALUES (
    created_lead_id,NULL,input_actor_user_id,NULL,actor.team_id,input_actor_user_id,
    'assigned','Claimed from Lead Bank',true,'lead_bank_claim'
  );

  UPDATE crm.lead_bank_records
  SET state='claimed',claimed_by=input_actor_user_id,claimed_team_id=actor.team_id,
      claimed_at=now(),crm_lead_id=created_lead_id,version=version+1
  WHERE id=input_record_id;

  INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
  VALUES(input_workspace_id,input_actor_user_id,'lead_bank_claimed','lead_bank_record',input_record_id,
    jsonb_build_object('membership_no',bank_record.membership_no,'lead_id',created_lead_id,'assignment_source','lead_bank_claim'));

  UPDATE crm.lead_bank_claim_receipts
  SET status='completed',resulting_lead_id=created_lead_id,
      response=jsonb_build_object('lead_id',created_lead_id,'replayed',false),completed_at=now()
  WHERE id=receipt.id;

  RETURN created_lead_id;
END
$$;

-- Existing users with explicit per-screen access must receive the new screen
-- deliberately; otherwise custom access arrays would hide Lead Bank forever.
UPDATE crm.users
SET screen_access = screen_access || '"lead-bank"'::jsonb,
    updated_at = now()
WHERE role_key IN ('super_admin','sales_manager','sales_agent','project_manager')
  AND screen_access IS NOT NULL
  AND jsonb_typeof(screen_access) = 'array'
  AND NOT (screen_access ? 'lead-bank');

COMMENT ON TABLE crm.lead_bank_import_batches IS
  'Immutable-source Lead Bank import batches; publishing does not create active CRM leads.';
COMMENT ON TABLE crm.lead_bank_records IS
  'Searchable member inventory that becomes a CRM lead only after an explicit atomic claim.';
COMMENT ON TABLE crm.lead_bank_phones IS
  'Raw and normalized Lead Bank phone values; ambiguous/scientific values are preserved but never searchable.';
COMMENT ON FUNCTION crm.claim_lead_bank_record(uuid,uuid,uuid,text,text,integer,text,boolean) IS
  'Atomically self-assigns one available Lead Bank member without creating fake sales activity.';
 THEN
    RAISE EXCEPTION 'LEAD_BANK_REQUEST_HASH_REQUIRED';
  END IF;
  request_hash_value := input_request_hash;

  SELECT * INTO actor FROM crm.users
  WHERE id=input_actor_user_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active';
  IF actor.id IS NULL OR actor.role_key <> 'sales_agent' THEN RAISE EXCEPTION 'LEAD_BANK_CLAIM_FORBIDDEN'; END IF;
  IF actor.team_id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_AGENT_TEAM_REQUIRED'; END IF;

  INSERT INTO crm.lead_bank_claim_receipts(workspace_id,lead_bank_record_id,actor_user_id,idempotency_key,request_hash)
  VALUES(input_workspace_id,input_record_id,input_actor_user_id,btrim(input_idempotency_key),request_hash_value)
  ON CONFLICT (workspace_id,actor_user_id,idempotency_key) DO NOTHING;

  SELECT * INTO receipt FROM crm.lead_bank_claim_receipts
  WHERE workspace_id=input_workspace_id AND actor_user_id=input_actor_user_id
    AND idempotency_key=btrim(input_idempotency_key)
  FOR UPDATE;

  IF receipt.request_hash IS DISTINCT FROM request_hash_value THEN RAISE EXCEPTION 'LEAD_BANK_IDEMPOTENCY_CONFLICT'; END IF;
  IF receipt.status='completed' THEN RETURN receipt.resulting_lead_id; END IF;

  SELECT * INTO bank_record FROM crm.lead_bank_records
  WHERE id=input_record_id AND workspace_id=input_workspace_id
  FOR UPDATE;
  IF bank_record.id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_RECORD_NOT_FOUND'; END IF;

  IF bank_record.state='claimed' THEN
    IF bank_record.claimed_by=input_actor_user_id AND bank_record.crm_lead_id IS NOT NULL THEN
      UPDATE crm.lead_bank_claim_receipts
      SET status='completed',resulting_lead_id=bank_record.crm_lead_id,
          response=jsonb_build_object('lead_id',bank_record.crm_lead_id,'replayed',true),completed_at=now()
      WHERE id=receipt.id;
      RETURN bank_record.crm_lead_id;
    END IF;
    RAISE EXCEPTION 'LEAD_BANK_ALREADY_CLAIMED';
  END IF;

  IF bank_record.state <> 'available' OR bank_record.qa_status <> 'ready' THEN
    RAISE EXCEPTION 'LEAD_BANK_RECORD_NOT_AVAILABLE';
  END IF;
  IF input_expected_version IS NOT NULL AND bank_record.version <> input_expected_version THEN
    RAISE EXCEPTION 'LEAD_BANK_STALE_VERSION';
  END IF;

  IF input_matched_phone_e164 IS NOT NULL AND NOT input_allow_shared_phone THEN
    SELECT count(DISTINCT other.lead_bank_record_id)::integer INTO shared_count
    FROM crm.lead_bank_phones selected
    JOIN crm.lead_bank_phones other
      ON other.workspace_id=selected.workspace_id
     AND other.normalized_e164=selected.normalized_e164
     AND other.searchable
    JOIN crm.lead_bank_records candidate
      ON candidate.id=other.lead_bank_record_id
     AND candidate.workspace_id=input_workspace_id
     AND candidate.state='available'
     AND candidate.qa_status='ready'
    WHERE selected.workspace_id=input_workspace_id
      AND selected.lead_bank_record_id=input_record_id
      AND selected.searchable
      AND selected.normalized_e164=input_matched_phone_e164;
    IF shared_count > 1 THEN RAISE EXCEPTION 'LEAD_BANK_SHARED_PHONE_CONFIRMATION_REQUIRED'; END IF;
  END IF;

  SELECT lead.id INTO matching_active_lead
  FROM crm.leads lead
  WHERE lead.workspace_id=input_workspace_id AND lead.deleted_at IS NULL
    AND (
      (lead.external_source='lead-bank' AND lead.external_lead_id=bank_record.membership_no)
      OR (
        lower(regexp_replace(btrim(lead.full_name),'\s+',' ','g'))
          = lower(regexp_replace(btrim(bank_record.full_name),'\s+',' ','g'))
        AND EXISTS (
          SELECT 1
          FROM crm.lead_phone_numbers existing_phone
          JOIN crm.lead_bank_phones bank_phone
            ON bank_phone.workspace_id=input_workspace_id
           AND bank_phone.lead_bank_record_id=input_record_id
           AND bank_phone.searchable
           AND bank_phone.normalized_e164=existing_phone.normalized_e164
          WHERE existing_phone.lead_id=lead.id AND existing_phone.deleted_at IS NULL
        )
      )
    )
  LIMIT 1;
  IF matching_active_lead IS NOT NULL THEN RAISE EXCEPTION 'LEAD_BANK_EXISTING_CRM_LEAD'; END IF;

  SELECT id INTO status_uuid FROM crm.lead_statuses
  WHERE workspace_id=input_workspace_id AND is_active
    AND (slug='new' OR lower(name)='new')
  ORDER BY CASE WHEN slug='new' THEN 0 ELSE 1 END,sort_order,id LIMIT 1;
  IF status_uuid IS NULL THEN
    SELECT id INTO status_uuid FROM crm.lead_statuses
    WHERE workspace_id=input_workspace_id AND is_active AND is_default
    ORDER BY sort_order,id LIMIT 1;
  END IF;
  IF status_uuid IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_NEW_STATUS_REQUIRED'; END IF;

  INSERT INTO crm.lead_sources(workspace_id,name,slug,is_default,is_active)
  VALUES(input_workspace_id,'Lead Bank','lead-bank',false,true)
  ON CONFLICT (workspace_id,slug) DO UPDATE SET name=EXCLUDED.name,is_active=true
  RETURNING id INTO source_uuid;

  SELECT raw_number INTO primary_phone
  FROM crm.lead_bank_phones
  WHERE workspace_id=input_workspace_id AND lead_bank_record_id=input_record_id AND searchable
  ORDER BY is_primary DESC,
    CASE source_field WHEN 'mobile' THEN 0 WHEN 'phone' THEN 1 WHEN 'phone_office' THEN 2 ELSE 3 END,
    created_at,id
  LIMIT 1;

  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'raw_number',raw_number,'number',raw_number,'normalized_e164',normalized_e164,
      'label',CASE source_field WHEN 'phone_office' THEN 'Office' WHEN 'mobile' THEN 'Mobile' ELSE 'Phone' END,
      'is_primary',is_primary,'is_whatsapp',false,'source','lead_bank'
    )) ORDER BY is_primary DESC,
      CASE source_field WHEN 'mobile' THEN 0 WHEN 'phone' THEN 1 WHEN 'phone_office' THEN 2 ELSE 3 END,
      created_at,id), '[]'::jsonb)
  INTO phones_json
  FROM crm.lead_bank_phones
  WHERE workspace_id=input_workspace_id AND lead_bank_record_id=input_record_id AND searchable;

  INSERT INTO crm.leads(
    workspace_id,full_name,phone,area,status_id,source_id,priority,
    assigned_agent_id,assigned_team_id,created_by,external_source,external_lead_id,
    idempotency_key,metadata,received_at,lead_temperature
  ) VALUES (
    input_workspace_id,bank_record.full_name,primary_phone,bank_record.society_area,
    status_uuid,source_uuid,'Medium',input_actor_user_id,actor.team_id,input_actor_user_id,
    'lead-bank',bank_record.membership_no,'lead-bank:'||bank_record.id::text,
    jsonb_strip_nulls(jsonb_build_object(
      'lead_bank_record_id',bank_record.id,'lead_bank_membership_no',bank_record.membership_no,
      'lead_bank_import_batch_id',bank_record.import_batch_id,
      'address',nullif(bank_record.address,''),'society_area',bank_record.society_area,
      'plot_no',bank_record.plot_no,'source_page',bank_record.source_page,
      'phone_numbers',phones_json,'needs_action',true
    )),
    now(),'very_cold'
  ) RETURNING id INTO created_lead_id;

  INSERT INTO crm.lead_assignment_history(
    lead_id,from_agent_id,to_agent_id,from_team_id,to_team_id,changed_by,
    event_type,reassignment_reason,requires_action,assignment_source
  ) VALUES (
    created_lead_id,NULL,input_actor_user_id,NULL,actor.team_id,input_actor_user_id,
    'assigned','Claimed from Lead Bank',true,'lead_bank_claim'
  );

  UPDATE crm.lead_bank_records
  SET state='claimed',claimed_by=input_actor_user_id,claimed_team_id=actor.team_id,
      claimed_at=now(),crm_lead_id=created_lead_id,version=version+1
  WHERE id=input_record_id;

  INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
  VALUES(input_workspace_id,input_actor_user_id,'lead_bank_claimed','lead_bank_record',input_record_id,
    jsonb_build_object('membership_no',bank_record.membership_no,'lead_id',created_lead_id,'assignment_source','lead_bank_claim'));

  UPDATE crm.lead_bank_claim_receipts
  SET status='completed',resulting_lead_id=created_lead_id,
      response=jsonb_build_object('lead_id',created_lead_id,'replayed',false),completed_at=now()
  WHERE id=receipt.id;

  RETURN created_lead_id;
END
$$;

-- Existing users with explicit per-screen access must receive the new screen
-- deliberately; otherwise custom access arrays would hide Lead Bank forever.
UPDATE crm.users
SET screen_access = screen_access || '"lead-bank"'::jsonb,
    updated_at = now()
WHERE role_key IN ('super_admin','sales_manager','sales_agent','project_manager')
  AND screen_access IS NOT NULL
  AND jsonb_typeof(screen_access) = 'array'
  AND NOT (screen_access ? 'lead-bank');

COMMENT ON TABLE crm.lead_bank_import_batches IS
  'Immutable-source Lead Bank import batches; publishing does not create active CRM leads.';
COMMENT ON TABLE crm.lead_bank_records IS
  'Searchable member inventory that becomes a CRM lead only after an explicit atomic claim.';
COMMENT ON TABLE crm.lead_bank_phones IS
  'Raw and normalized Lead Bank phone values; ambiguous/scientific values are preserved but never searchable.';
COMMENT ON FUNCTION crm.claim_lead_bank_record(uuid,uuid,uuid,text,integer,text,boolean) IS
  'Atomically self-assigns one available Lead Bank member without creating fake sales activity.';
