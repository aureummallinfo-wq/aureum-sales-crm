-- Lead Bank assignment pipeline: allow trusted managers to atomically route a
-- protected inventory member into a selected active sales agent's CRM queue.
--
-- This is deliberately separate from self-claim. It preserves the existing
-- agent self-claim contract and records the admin actor plus target owner.

CREATE OR REPLACE FUNCTION crm.assign_lead_bank_record(
  input_workspace_id uuid,
  input_record_id uuid,
  input_actor_user_id uuid,
  input_target_agent_id uuid,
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
  target_agent crm.users;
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

  IF input_request_hash IS NULL
     OR char_length(input_request_hash) <> 64
     OR input_request_hash ~ '[^0-9a-f]' THEN
    RAISE EXCEPTION 'LEAD_BANK_REQUEST_HASH_REQUIRED';
  END IF;
  request_hash_value := input_request_hash;

  SELECT * INTO actor FROM crm.users
  WHERE id=input_actor_user_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active';
  IF actor.id IS NULL OR actor.role_key NOT IN ('super_admin','sales_manager') THEN RAISE EXCEPTION 'LEAD_BANK_ASSIGN_FORBIDDEN'; END IF;
  SELECT * INTO target_agent FROM crm.users
  WHERE id=input_target_agent_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active'
    AND role_key IN ('sales_agent','sales_manager');
  IF target_agent.id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_TARGET_AGENT_REQUIRED'; END IF;
  IF actor.role_key='sales_manager' AND (actor.team_id IS NULL OR target_agent.team_id IS DISTINCT FROM actor.team_id) THEN
    RAISE EXCEPTION 'LEAD_BANK_TARGET_AGENT_FORBIDDEN';
  END IF;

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
    IF bank_record.claimed_by=input_target_agent_id AND bank_record.crm_lead_id IS NOT NULL THEN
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



COMMENT ON FUNCTION crm.assign_lead_bank_record(uuid,uuid,uuid,uuid,text,text,integer,text,boolean) IS
  'Atomically assigns one available Lead Bank member to a permitted sales agent without creating fake sales activity.';
