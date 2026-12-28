-- Require a source for count allocation; no historic rows are reclassified.
ALTER TABLE crm.lead_bank_assignment_batches ADD COLUMN IF NOT EXISTS source_tag_key text;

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
  IF input_source_tag_key IS NULL OR input_source_tag_key NOT IN ('sui_gas_housing_society','bahria_town_lahore') THEN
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
    AND deleted_at IS NULL AND status='active';
  IF actor.id IS NULL OR actor.role_key <> 'super_admin' THEN
    RAISE EXCEPTION 'LEAD_BANK_ASSIGN_FORBIDDEN';
  END IF;

  SELECT * INTO target_agent FROM crm.users
  WHERE id=input_target_agent_id AND workspace_id=input_workspace_id
    AND deleted_at IS NULL AND status='active'
    AND role_key='sales_agent';
  IF target_agent.id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_TARGET_AGENT_REQUIRED'; END IF;
  IF target_agent.team_id IS NULL THEN RAISE EXCEPTION 'LEAD_BANK_AGENT_TEAM_REQUIRED'; END IF;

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
      request_hash,candidate.version,NULL,false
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


-- Fail closed for older clients which do not select a source.
CREATE OR REPLACE FUNCTION crm.assign_lead_bank_count(input_workspace_id uuid,input_actor_user_id uuid,input_target_agent_id uuid,input_count integer,input_idempotency_key text) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'LEAD_BANK_SOURCE_REQUIRED'; END $$;
