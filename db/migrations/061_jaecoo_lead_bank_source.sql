-- Add Jaecoo as a third canonical Lead Bank source without changing any
-- existing batch, record, classification, assignment or tag ID.
-- The migration runner executes this file in a single transaction. Run during
-- Lead Bank maintenance with all database writers paused; fail safely if a
-- conflicting session prevents obtaining the necessary schema locks.
SET LOCAL lock_timeout = '10s';

-- PostgreSQL versions before 17 cannot SET EXPRESSION on a generated column.
-- Drop/recreate only its dependent foreign key and unique constraint, replace
-- the generated expression, then restore and validate the exact composite FK.
-- The other workspace, record, batch, and actor foreign keys remain in force.
ALTER TABLE crm.lead_bank_source_classifications
  DROP CONSTRAINT lead_bank_source_classificati_workspace_id_source_tag_id_d_fkey;
ALTER TABLE crm.society_source_tags
  DROP CONSTRAINT society_source_tags_dataset_identity,
  DROP CONSTRAINT society_source_tags_tag_key_check,
  DROP COLUMN dataset_key;
ALTER TABLE crm.society_source_tags
  ADD CONSTRAINT society_source_tags_tag_key_check
    CHECK (tag_key IN ('sui_gas_housing_society', 'bahria_town_lahore', 'jaecoo')),
  ADD COLUMN dataset_key text GENERATED ALWAYS AS (
    CASE tag_key WHEN 'sui_gas_housing_society' THEN 'sui_gas_register'
                 WHEN 'bahria_town_lahore' THEN 'btl_lahore_register'
                 WHEN 'jaecoo' THEN 'jaecoo_register' END
  ) STORED;
ALTER TABLE crm.society_source_tags
  ADD CONSTRAINT society_source_tags_dataset_identity UNIQUE(workspace_id, id, dataset_key);
ALTER TABLE crm.lead_bank_source_classifications
  ADD CONSTRAINT lead_bank_source_classificati_workspace_id_source_tag_id_d_fkey
    FOREIGN KEY(workspace_id, source_tag_id, dataset_key)
    REFERENCES crm.society_source_tags(workspace_id, id, dataset_key) ON DELETE RESTRICT;

ALTER TABLE crm.lead_bank_import_batches
  DROP CONSTRAINT lead_bank_import_batches_source_dataset_key_check,
  ADD CONSTRAINT lead_bank_import_batches_source_dataset_key_check
    CHECK (source_dataset_key IN ('sui_gas_register', 'btl_lahore_register', 'jaecoo_register'));
ALTER TABLE crm.lead_bank_source_classifications
  DROP CONSTRAINT lead_bank_source_classifications_dataset_key_check,
  ADD CONSTRAINT lead_bank_source_classifications_dataset_key_check
    CHECK (dataset_key IN ('sui_gas_register', 'btl_lahore_register', 'jaecoo_register'));

-- Replace only the two existing source-aware function bodies, extending
-- their explicit allowlist. No permission, team, lifecycle, locking, duplicate,
-- receipt or assignment logic changes. Source-less overloads remain fail-closed.
CREATE OR REPLACE FUNCTION crm.assign_lead_bank_record(
  input_workspace_id uuid,
  input_record_id uuid,
  input_actor_user_id uuid,
  input_target_agent_id uuid,
  input_idempotency_key text,
  input_request_hash text,
  input_expected_version integer,
  input_matched_phone_e164 text,
  input_allow_shared_phone boolean,
  input_source_tag_key text
)
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  actor crm.users;
  target_agent crm.users;
  bank_record crm.lead_bank_records;
  receipt crm.lead_bank_claim_receipts;
  request_hash_value text;
  request_payload text;
  status_uuid uuid;
  source_uuid uuid;
  classification_tag_uuid uuid;
  created_lead_id uuid;
  primary_phone text;
  phones_json jsonb := '[]'::jsonb;
  matching_active_lead uuid;
  shared_count integer := 0;
BEGIN
  IF input_source_tag_key IS NULL OR input_source_tag_key NOT IN ('sui_gas_housing_society','bahria_town_lahore','jaecoo') THEN
    RAISE EXCEPTION 'LEAD_BANK_SOURCE_REQUIRED';
  END IF;
  IF input_idempotency_key IS NULL OR char_length(btrim(input_idempotency_key)) NOT BETWEEN 8 AND 128 THEN
    RAISE EXCEPTION 'LEAD_BANK_IDEMPOTENCY_REQUIRED';
  END IF;

  IF input_request_hash IS NULL
     OR char_length(input_request_hash) <> 64
     OR input_request_hash ~ '[^0-9a-f]' THEN
    RAISE EXCEPTION 'LEAD_BANK_REQUEST_HASH_REQUIRED';
  END IF;
  request_payload := jsonb_build_array(input_workspace_id,input_record_id,input_actor_user_id,input_target_agent_id,
    input_request_hash,input_expected_version,input_matched_phone_e164,input_allow_shared_phone,input_source_tag_key)::text;
  request_hash_value := md5(request_payload) || md5('lead-bank-source:' || request_payload);

  SELECT * INTO actor FROM crm.users
  WHERE id=input_actor_user_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active' FOR SHARE;
  IF actor.id IS NULL OR actor.role_key NOT IN ('super_admin','sales_manager') THEN
    RAISE EXCEPTION 'LEAD_BANK_ASSIGN_FORBIDDEN';
  END IF;
  SELECT * INTO target_agent FROM crm.users
  WHERE id=input_target_agent_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active'
    AND role_key='sales_agent' FOR SHARE;
  IF target_agent.id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_TARGET_AGENT_REQUIRED'; END IF;
  IF target_agent.team_id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_AGENT_TEAM_REQUIRED'; END IF;
  IF actor.role_key='sales_manager' AND (actor.team_id IS NULL OR actor.team_id IS DISTINCT FROM target_agent.team_id) THEN
    RAISE EXCEPTION 'LEAD_BANK_ASSIGN_FORBIDDEN';
  END IF;

  -- Match source correction's lock order: bank record before classification
  -- and tag. This also applies to replays, before returning a saved receipt.
  SELECT * INTO bank_record FROM crm.lead_bank_records
  WHERE id=input_record_id AND workspace_id=input_workspace_id
  FOR UPDATE;
  IF bank_record.id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_RECORD_NOT_FOUND'; END IF;

  -- Check and lock the classification even for a replay, so a direct call cannot
  -- assign or replay a record under a different or missing source.
  SELECT sc.source_tag_id INTO classification_tag_uuid
  FROM crm.lead_bank_source_classifications sc
  WHERE sc.workspace_id=input_workspace_id AND sc.lead_bank_record_id=input_record_id
  FOR SHARE OF sc;
  IF NOT FOUND THEN RAISE EXCEPTION 'LEAD_BANK_SOURCE_MISMATCH'; END IF;
  PERFORM 1 FROM crm.society_source_tags st
  WHERE st.workspace_id=input_workspace_id AND st.id=classification_tag_uuid
    AND st.tag_key=input_source_tag_key AND st.active
  FOR SHARE OF st;
  IF NOT FOUND THEN RAISE EXCEPTION 'LEAD_BANK_SOURCE_MISMATCH'; END IF;

  INSERT INTO crm.lead_bank_claim_receipts(workspace_id,lead_bank_record_id,actor_user_id,idempotency_key,request_hash)
  VALUES(input_workspace_id,input_record_id,input_actor_user_id,btrim(input_idempotency_key),request_hash_value)
  ON CONFLICT (workspace_id,actor_user_id,idempotency_key) DO NOTHING;

  SELECT * INTO receipt FROM crm.lead_bank_claim_receipts
  WHERE workspace_id=input_workspace_id AND actor_user_id=input_actor_user_id
    AND idempotency_key=btrim(input_idempotency_key)
  FOR UPDATE;

  IF receipt.request_hash IS DISTINCT FROM request_hash_value THEN RAISE EXCEPTION 'LEAD_BANK_IDEMPOTENCY_CONFLICT'; END IF;
  IF receipt.status='completed' THEN RETURN receipt.resulting_lead_id; END IF;

  IF bank_record.state='claimed' THEN RAISE EXCEPTION 'LEAD_BANK_ALREADY_CLAIMED'; END IF;

  IF bank_record.state <> 'available' OR bank_record.qa_status <> 'ready' THEN
    RAISE EXCEPTION 'LEAD_BANK_RECORD_NOT_AVAILABLE';
  END IF;
  IF input_expected_version IS NOT NULL AND bank_record.version <> input_expected_version THEN
    RAISE EXCEPTION 'LEAD_BANK_STALE_VERSION';
  END IF;

  -- A member can be found by membership number or by phone. In either case,
  -- every searchable phone on the record must be considered before claiming.
  IF NOT input_allow_shared_phone THEN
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
      AND selected.searchable;
    IF shared_count > 1 THEN RAISE EXCEPTION 'LEAD_BANK_SHARED_PHONE_CONFIRMATION_REQUIRED'; END IF;
  END IF;

  SELECT lead.id INTO matching_active_lead
  FROM crm.leads lead
  WHERE lead.workspace_id=input_workspace_id AND lead.deleted_at IS NULL
    AND (
      (lead.external_source='lead-bank' AND lead.external_lead_id=bank_record.membership_no)
      OR EXISTS (
        SELECT 1
        FROM crm.lead_phone_numbers existing_phone
        JOIN crm.lead_bank_phones bank_phone
          ON bank_phone.workspace_id=input_workspace_id
         AND bank_phone.lead_bank_record_id=input_record_id
         AND bank_phone.searchable
         AND bank_phone.normalized_e164=existing_phone.normalized_e164
        WHERE existing_phone.lead_id=lead.id
          AND existing_phone.deleted_at IS NULL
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
    status_uuid,source_uuid,'Medium',target_agent.id,target_agent.team_id,input_actor_user_id,
    'lead-bank',bank_record.membership_no,'lead-bank:'||bank_record.id::text,
    jsonb_strip_nulls(jsonb_build_object(
      'lead_bank_record_id',bank_record.id,'lead_bank_membership_no',bank_record.membership_no,
      'lead_bank_import_batch_id',bank_record.import_batch_id,
      'address',nullif(bank_record.address,''),'society_area',bank_record.society_area,
      'plot_no',bank_record.plot_no,'source_page',bank_record.source_page,
      'phone_numbers',phones_json,'needs_action',true,'assignment_source','lead_bank_admin_assignment','assigned_by',input_actor_user_id,'assigned_to',target_agent.id
    )),
    now(),'very_cold'
  ) RETURNING id INTO created_lead_id;

  INSERT INTO crm.lead_assignment_history(
    lead_id,from_agent_id,to_agent_id,from_team_id,to_team_id,changed_by,
    event_type,reassignment_reason,requires_action,assignment_source
  ) VALUES (
    created_lead_id,NULL,target_agent.id,NULL,target_agent.team_id,input_actor_user_id,
    'assigned','Assigned from Lead Bank',true,'lead_bank_admin_assignment'
  );

  UPDATE crm.lead_bank_records
  SET state='claimed',claimed_by=target_agent.id,claimed_team_id=target_agent.team_id,
      claimed_at=now(),crm_lead_id=created_lead_id,version=version+1
  WHERE id=input_record_id;

  INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
  VALUES(input_workspace_id,input_actor_user_id,'lead_bank_assigned','lead_bank_record',input_record_id,
    jsonb_build_object('membership_no',bank_record.membership_no,'lead_id',created_lead_id,'assignment_source','lead_bank_admin_assignment','assigned_by',input_actor_user_id,'assigned_to',target_agent.id));

  UPDATE crm.lead_bank_claim_receipts
  SET status='completed',resulting_lead_id=created_lead_id,
      response=jsonb_build_object('lead_id',created_lead_id,'replayed',false),completed_at=now()
  WHERE id=receipt.id;

  RETURN created_lead_id;
END
$$;

CREATE OR REPLACE FUNCTION crm.assign_lead_bank_count(
  input_workspace_id uuid,
  input_actor_user_id uuid,
  input_target_agent_id uuid,
  input_count integer,
  input_idempotency_key text,
  input_source_tag_key text
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  actor crm.users;
  target_agent crm.users;
  assignment_receipt crm.lead_bank_assignment_batches;
  candidate record;
  safe_count integer := 0;
  assigned_count integer := 0;
  lead_id uuid;
  assigned_ids uuid[] := ARRAY[]::uuid[];
  request_hash text;
BEGIN
  IF input_source_tag_key IS NULL OR input_source_tag_key NOT IN ('sui_gas_housing_society','bahria_town_lahore','jaecoo') THEN
    RAISE EXCEPTION 'LEAD_BANK_SOURCE_REQUIRED';
  END IF;
  IF input_count IS NULL OR input_count < 1 OR input_count > 500 THEN
    RAISE EXCEPTION 'LEAD_BANK_ASSIGNMENT_COUNT_INVALID';
  END IF;
  IF input_idempotency_key IS NULL OR char_length(btrim(input_idempotency_key)) NOT BETWEEN 8 AND 128 THEN
    RAISE EXCEPTION 'LEAD_BANK_IDEMPOTENCY_REQUIRED';
  END IF;

  SELECT * INTO actor FROM crm.users
  WHERE id=input_actor_user_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active' FOR SHARE;
  IF actor.id IS NULL OR actor.role_key NOT IN ('super_admin','sales_manager') THEN
    RAISE EXCEPTION 'LEAD_BANK_ASSIGN_FORBIDDEN';
  END IF;

  SELECT * INTO target_agent FROM crm.users
  WHERE id=input_target_agent_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active'
    AND role_key='sales_agent' FOR SHARE;
  IF target_agent.id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_TARGET_AGENT_REQUIRED'; END IF;
  IF target_agent.team_id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_AGENT_TEAM_REQUIRED'; END IF;
  IF actor.role_key='sales_manager' AND (actor.team_id IS NULL OR actor.team_id IS DISTINCT FROM target_agent.team_id) THEN
    RAISE EXCEPTION 'LEAD_BANK_ASSIGN_FORBIDDEN';
  END IF;

  INSERT INTO crm.lead_bank_assignment_batches(
    workspace_id,actor_user_id,target_agent_id,idempotency_key,requested_count,source_tag_key
  ) VALUES (
    input_workspace_id,input_actor_user_id,input_target_agent_id,btrim(input_idempotency_key),input_count,input_source_tag_key
  )
  ON CONFLICT (workspace_id,actor_user_id,idempotency_key) DO NOTHING;

  SELECT * INTO assignment_receipt
  FROM crm.lead_bank_assignment_batches
  WHERE workspace_id=input_workspace_id
    AND actor_user_id=input_actor_user_id
    AND idempotency_key=btrim(input_idempotency_key)
  FOR UPDATE;

  IF assignment_receipt.source_tag_key IS DISTINCT FROM input_source_tag_key
     OR assignment_receipt.requested_count <> input_count
     OR assignment_receipt.target_agent_id <> input_target_agent_id THEN
    RAISE EXCEPTION 'LEAD_BANK_IDEMPOTENCY_CONFLICT';
  END IF;
  IF assignment_receipt.status='completed' THEN RETURN assignment_receipt.response; END IF;

  -- Only allocate records that are safe to assign without an interactive
  -- shared-phone confirmation or an active CRM duplicate.
  SELECT count(*)::integer INTO safe_count
  FROM crm.lead_bank_records r
  WHERE r.workspace_id=input_workspace_id
    AND r.state='available'
    AND r.qa_status='ready'
    AND EXISTS (SELECT 1 FROM crm.lead_bank_source_classifications sc JOIN crm.society_source_tags st ON st.workspace_id=sc.workspace_id AND st.id=sc.source_tag_id WHERE sc.workspace_id=r.workspace_id AND sc.lead_bank_record_id=r.id AND st.tag_key=input_source_tag_key AND st.active)
    AND EXISTS (
      SELECT 1 FROM crm.lead_bank_phones safe_phone
      WHERE safe_phone.workspace_id=input_workspace_id
        AND safe_phone.lead_bank_record_id=r.id
        AND safe_phone.searchable
    )
    AND NOT EXISTS (
      SELECT 1
      FROM crm.leads existing_lead
      WHERE existing_lead.workspace_id=input_workspace_id
        AND existing_lead.deleted_at IS NULL
        AND existing_lead.external_source='lead-bank'
        AND existing_lead.external_lead_id=r.membership_no
    )
    AND NOT EXISTS (
      SELECT 1
      FROM crm.lead_bank_phones selected_phone
      JOIN crm.lead_bank_phones shared_phone
        ON shared_phone.workspace_id=selected_phone.workspace_id
       AND shared_phone.searchable
       AND shared_phone.normalized_e164=selected_phone.normalized_e164
       AND shared_phone.lead_bank_record_id<>selected_phone.lead_bank_record_id
      JOIN crm.lead_bank_records shared_record
        ON shared_record.id=shared_phone.lead_bank_record_id
       AND shared_record.workspace_id=input_workspace_id
       AND shared_record.state='available'
       AND shared_record.qa_status='ready'
      WHERE selected_phone.workspace_id=input_workspace_id
        AND selected_phone.lead_bank_record_id=r.id
        AND selected_phone.searchable
    )
    AND NOT EXISTS (
      SELECT 1
      FROM crm.lead_bank_phones bank_phone
      JOIN crm.lead_phone_numbers active_phone
        ON active_phone.normalized_e164=bank_phone.normalized_e164
       AND active_phone.deleted_at IS NULL
      JOIN crm.leads active_lead
        ON active_lead.id=active_phone.lead_id
       AND active_lead.workspace_id=input_workspace_id
       AND active_lead.deleted_at IS NULL
      WHERE bank_phone.workspace_id=input_workspace_id
        AND bank_phone.lead_bank_record_id=r.id
        AND bank_phone.searchable
    );

  IF safe_count < input_count THEN
    RAISE EXCEPTION 'LEAD_BANK_INSUFFICIENT_SAFE_INVENTORY';
  END IF;

  FOR candidate IN
    SELECT r.id,r.version
    FROM crm.lead_bank_records r
    WHERE r.workspace_id=input_workspace_id
      AND r.state='available'
      AND r.qa_status='ready'
    AND EXISTS (SELECT 1 FROM crm.lead_bank_source_classifications sc JOIN crm.society_source_tags st ON st.workspace_id=sc.workspace_id AND st.id=sc.source_tag_id WHERE sc.workspace_id=r.workspace_id AND sc.lead_bank_record_id=r.id AND st.tag_key=input_source_tag_key AND st.active)
      AND EXISTS (
        SELECT 1 FROM crm.lead_bank_phones safe_phone
        WHERE safe_phone.workspace_id=input_workspace_id
          AND safe_phone.lead_bank_record_id=r.id
          AND safe_phone.searchable
      )
      AND NOT EXISTS (
        SELECT 1
        FROM crm.leads existing_lead
        WHERE existing_lead.workspace_id=input_workspace_id
          AND existing_lead.deleted_at IS NULL
          AND existing_lead.external_source='lead-bank'
          AND existing_lead.external_lead_id=r.membership_no
      )
      AND NOT EXISTS (
        SELECT 1
        FROM crm.lead_bank_phones selected_phone
        JOIN crm.lead_bank_phones shared_phone
          ON shared_phone.workspace_id=selected_phone.workspace_id
         AND shared_phone.searchable
         AND shared_phone.normalized_e164=selected_phone.normalized_e164
         AND shared_phone.lead_bank_record_id<>selected_phone.lead_bank_record_id
        JOIN crm.lead_bank_records shared_record
          ON shared_record.id=shared_phone.lead_bank_record_id
         AND shared_record.workspace_id=input_workspace_id
         AND shared_record.state='available'
         AND shared_record.qa_status='ready'
        WHERE selected_phone.workspace_id=input_workspace_id
          AND selected_phone.lead_bank_record_id=r.id
          AND selected_phone.searchable
      )
      AND NOT EXISTS (
        SELECT 1
        FROM crm.lead_bank_phones bank_phone
        JOIN crm.lead_phone_numbers active_phone
          ON active_phone.normalized_e164=bank_phone.normalized_e164
         AND active_phone.deleted_at IS NULL
        JOIN crm.leads active_lead
          ON active_lead.id=active_phone.lead_id
         AND active_lead.workspace_id=input_workspace_id
         AND active_lead.deleted_at IS NULL
        WHERE bank_phone.workspace_id=input_workspace_id
          AND bank_phone.lead_bank_record_id=r.id
          AND bank_phone.searchable
      )
    ORDER BY r.created_at,r.id
    LIMIT input_count
    FOR UPDATE SKIP LOCKED
  LOOP
    request_hash := md5(input_workspace_id::text || ':' || candidate.id::text || ':' || input_target_agent_id::text)
      || md5('lead-bank-assignment:' || candidate.id::text);
    lead_id := crm.assign_lead_bank_record(
      input_workspace_id,candidate.id,input_actor_user_id,input_target_agent_id,
      left(btrim(input_idempotency_key),80) || ':' || candidate.id::text,
      request_hash,candidate.version,NULL,false,input_source_tag_key
    );
    assigned_ids := array_append(assigned_ids,lead_id);
    assigned_count := assigned_count + 1;
  END LOOP;

  IF assigned_count <> input_count THEN
    RAISE EXCEPTION 'LEAD_BANK_ASSIGNMENT_LOCK_CONFLICT';
  END IF;

  UPDATE crm.lead_bank_assignment_batches
  SET status='completed',
      response=jsonb_build_object(
        'requestedCount',input_count,
        'assignedCount',assigned_count,
        'targetAgentId',input_target_agent_id,
        'sourceTagKey',input_source_tag_key,
        'leadIds',to_jsonb(assigned_ids)
      ),
      completed_at=now()
  WHERE id=assignment_receipt.id;

  RETURN (SELECT response FROM crm.lead_bank_assignment_batches WHERE id=assignment_receipt.id);
END
$$;
