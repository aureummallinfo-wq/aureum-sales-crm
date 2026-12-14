-- Normalized Follow-up Task Centre v2 support.
--
-- This migration is intentionally additive: existing task/history metadata is
-- preserved, existing leads keep a NULL temperature, and evidence rows are
-- introduced only by the new private upload workflow.

ALTER TABLE crm.leads
  ADD COLUMN IF NOT EXISTS lead_temperature text;

-- Rank is derived, never independently mutable. This keeps reporting and
-- ordering deterministic while the canonical value remains the text scale.
ALTER TABLE crm.leads
  ADD COLUMN IF NOT EXISTS lead_temperature_rank smallint
  GENERATED ALWAYS AS (
    CASE lead_temperature
      WHEN 'very_cold' THEN 1
      WHEN 'cold' THEN 2
      WHEN 'moderate' THEN 3
      WHEN 'hot' THEN 4
      WHEN 'very_hot' THEN 5
      ELSE NULL
    END
  ) STORED;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'crm.leads'::regclass
      AND conname = 'leads_lead_temperature_check'
  ) THEN
    ALTER TABLE crm.leads
      ADD CONSTRAINT leads_lead_temperature_check
      CHECK (
        lead_temperature IS NULL
        OR lead_temperature IN ('very_cold', 'cold', 'moderate', 'hot', 'very_hot')
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_leads_temperature_priority
  ON crm.leads (workspace_id, lead_temperature_rank DESC, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS crm.lead_temperature_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES crm.leads(id) ON DELETE CASCADE,
  from_temperature text,
  to_temperature text NOT NULL,
  changed_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  source_follow_up_id uuid REFERENCES crm.follow_ups(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lead_temperature_history_from_check CHECK (
    from_temperature IS NULL
    OR from_temperature IN ('very_cold', 'cold', 'moderate', 'hot', 'very_hot')
  ),
  CONSTRAINT lead_temperature_history_to_check CHECK (
    to_temperature IN ('very_cold', 'cold', 'moderate', 'hot', 'very_hot')
  )
);

CREATE INDEX IF NOT EXISTS idx_lead_temperature_history_lead_created
  ON crm.lead_temperature_history (workspace_id, lead_id, created_at DESC);

CREATE TABLE IF NOT EXISTS crm.follow_up_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  follow_up_id uuid NOT NULL REFERENCES crm.follow_ups(id) ON DELETE CASCADE,
  follow_up_activity_id uuid REFERENCES crm.follow_up_activities(id) ON DELETE RESTRICT,
  uploaded_by uuid NOT NULL REFERENCES crm.users(id) ON DELETE RESTRICT,
  storage_key text NOT NULL UNIQUE,
  original_file_name text NOT NULL,
  mime_type text NOT NULL,
  byte_size bigint NOT NULL,
  sha256 text NOT NULL,
  state text NOT NULL DEFAULT 'staged',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  attached_at timestamptz,
  deleted_at timestamptz,
  CONSTRAINT follow_up_evidence_storage_key_check CHECK (
    char_length(storage_key) BETWEEN 1 AND 180
    AND storage_key ~ '^[A-Za-z0-9._-]+$'
    AND storage_key NOT LIKE '%..%'
  ),
  CONSTRAINT follow_up_evidence_file_name_check CHECK (
    char_length(btrim(original_file_name)) BETWEEN 1 AND 180
  ),
  CONSTRAINT follow_up_evidence_mime_type_check CHECK (
    mime_type IN ('image/jpeg', 'image/png', 'image/webp')
  ),
  CONSTRAINT follow_up_evidence_byte_size_check CHECK (
    byte_size BETWEEN 1 AND 5242880
  ),
  CONSTRAINT follow_up_evidence_sha256_check CHECK (
    sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT follow_up_evidence_state_check CHECK (
    state IN ('staged', 'attached', 'deleted')
  ),
  CONSTRAINT follow_up_evidence_lifecycle_check CHECK (
    (
      state = 'staged'
      AND follow_up_activity_id IS NULL
      AND attached_at IS NULL
      AND deleted_at IS NULL
      AND expires_at IS NOT NULL
    )
    OR (
      state = 'attached'
      AND follow_up_activity_id IS NOT NULL
      AND attached_at IS NOT NULL
      AND deleted_at IS NULL
    )
    OR (
      state = 'deleted'
      AND deleted_at IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_follow_up_evidence_follow_up_created
  ON crm.follow_up_evidence (workspace_id, follow_up_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_follow_up_evidence_activity
  ON crm.follow_up_evidence (follow_up_activity_id)
  WHERE state = 'attached';

CREATE INDEX IF NOT EXISTS idx_follow_up_evidence_staged_expiry
  ON crm.follow_up_evidence (expires_at)
  WHERE state = 'staged';

CREATE INDEX IF NOT EXISTS idx_follow_up_activities_task_history
  ON crm.follow_up_activities (
    follow_up_id,
    (metadata->>'task_type'),
    (metadata->>'task_action'),
    (metadata->>'task_subtype'),
    (metadata->>'task_outcome'),
    created_at DESC
  );

-- Migration 040 retired Closed Lost, but its opportunity transition still
-- treated only Not Interested as terminal. Task Centre v2 also closes an
-- opportunity as Closed Won, so both terminal states must share the same
-- lifecycle, audit, and pending-follow-up cancellation guarantees.
CREATE OR REPLACE FUNCTION crm.transition_opportunity(
  w uuid,
  l uuid,
  actor uuid,
  target text,
  reason text,
  details jsonb DEFAULT '{}'::jsonb,
  origin text DEFAULT 'lead'
)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  old crm.leads;
  who crm.users;
  sid uuid;
  closing boolean;
  was_closed boolean;
  new_version integer;
  closure_reason text;
  customer_old_status text;
  customer_old_version integer;
BEGIN
  SELECT * INTO old
  FROM crm.leads
  WHERE id = l AND workspace_id = w AND deleted_at IS NULL
  FOR UPDATE;

  SELECT * INTO who
  FROM crm.users
  WHERE id = actor AND workspace_id = w AND deleted_at IS NULL AND status = 'active';

  IF old.id IS NULL OR who.id IS NULL OR NOT coalesce((
    who.role_key = 'super_admin'
    OR (who.role_key IN ('sales_manager', 'project_manager') AND who.team_id = old.assigned_team_id)
    OR (who.role_key = 'sales_agent' AND who.id = old.assigned_agent_id)
  ), false) THEN
    RAISE EXCEPTION 'Opportunity is outside your ownership scope';
  END IF;

  IF lower(replace(trim(coalesce(target, '')), '_', ' ')) = 'closed lost' THEN
    target := 'Not Interested';
  END IF;

  was_closed := EXISTS (
    SELECT 1
    FROM crm.lead_statuses
    WHERE id = old.status_id AND name IN ('Not Interested', 'Closed Lost', 'Closed Won')
  );
  closing := target IN ('Not Interested', 'Closed Won');
  closure_reason := CASE WHEN closing
    THEN coalesce(nullif(trim(reason), ''), target)
    ELSE NULL
  END;
  new_version := old.lifecycle_version + CASE WHEN closing OR was_closed THEN 1 ELSE 0 END;

  SELECT id INTO sid
  FROM crm.lead_statuses
  WHERE workspace_id = w AND name = target;
  IF sid IS NULL THEN RAISE EXCEPTION 'Unknown opportunity status'; END IF;

  -- Apply accompanying form edits inside the lifecycle transaction.
  IF origin = 'lead' THEN
    UPDATE crm.leads SET
      full_name = CASE WHEN details ? 'full_name' THEN details->>'full_name' ELSE full_name END,
      phone = CASE WHEN details ? 'phone' THEN details->>'phone' ELSE phone END,
      whatsapp_number = CASE WHEN details ? 'whatsapp_number' THEN details->>'whatsapp_number' ELSE whatsapp_number END,
      email = CASE WHEN details ? 'email' THEN details->>'email' ELSE email END,
      city = CASE WHEN details ? 'city' THEN details->>'city' ELSE city END,
      area = CASE WHEN details ? 'area' THEN details->>'area' ELSE area END,
      interested_in = CASE WHEN details ? 'interested_in' THEN details->>'interested_in' ELSE interested_in END,
      property_type = CASE WHEN details ? 'property_type' THEN details->>'property_type' ELSE property_type END,
      budget = CASE WHEN details ? 'budget' THEN details->>'budget' ELSE budget END,
      preferred_location = CASE WHEN details ? 'preferred_location' THEN details->>'preferred_location' ELSE preferred_location END,
      purpose = CASE WHEN details ? 'purpose' THEN details->>'purpose' ELSE purpose END,
      buying_timeline = CASE WHEN details ? 'buying_timeline' THEN details->>'buying_timeline' ELSE buying_timeline END,
      priority = CASE WHEN details ? 'priority' THEN details->>'priority' ELSE priority END,
      source_id = CASE WHEN details ? 'lead_source' THEN coalesce((
        SELECT id FROM crm.lead_sources
        WHERE workspace_id = w AND name = details->>'lead_source'
        LIMIT 1
      ), source_id) ELSE source_id END,
      financing_required = CASE WHEN details ? 'financing_required'
        THEN (details->>'financing_required')::boolean ELSE financing_required END,
      metadata = metadata || CASE WHEN details ? 'tags' AND NOT closing
        THEN jsonb_build_object('tags', details->'tags') ELSE '{}'::jsonb END
    WHERE id = l;
  ELSE
    UPDATE crm.customers SET
      full_name = CASE WHEN details ? 'full_name' THEN details->>'full_name' ELSE full_name END,
      phone = CASE WHEN details ? 'phone' THEN details->>'phone' ELSE phone END,
      whatsapp_number = CASE WHEN details ? 'whatsapp_number' THEN details->>'whatsapp_number' ELSE whatsapp_number END,
      email = CASE WHEN details ? 'email' THEN details->>'email' ELSE email END,
      metadata = metadata || coalesce((
        SELECT jsonb_object_agg(key, value)
        FROM jsonb_each(details)
        WHERE key = ANY(ARRAY[
          'city', 'area', 'preferred_contact_method', 'interested_in', 'property_type',
          'budget', 'preferred_location', 'purpose', 'buying_timeline',
          'financing_required', 'lead_source', 'priority'
        ])
      ), '{}'::jsonb) || CASE WHEN details ? 'tags' AND NOT closing
        THEN jsonb_build_object('tags', details->'tags') ELSE '{}'::jsonb END
    WHERE workspace_id = w AND lead_id = l AND deleted_at IS NULL;
  END IF;

  IF old.status_id = sid AND old.lifecycle_version > 0 THEN RETURN false; END IF;

  -- Capture the customer before the Closed Won compatibility triggers from
  -- migration 016 run, otherwise history can become Closed Won -> Closed Won
  -- and the customer lifecycle can be counted twice.
  SELECT customer_status, lifecycle_version
  INTO customer_old_status, customer_old_version
  FROM crm.customers
  WHERE workspace_id = w AND lead_id = l AND deleted_at IS NULL
  FOR UPDATE;

  -- Cancel before changing the lead status. The migration-016 trigger then
  -- observes no active reminders and cannot consume the history rows first.
  IF closing THEN
    INSERT INTO crm.follow_up_status_history(follow_up_id, from_status, to_status, changed_by)
      SELECT id, status, 'Cancelled', actor
      FROM crm.follow_ups
      WHERE workspace_id = w
        AND (lead_id = l OR customer_id IN (
          SELECT id FROM crm.customers WHERE lead_id = l AND workspace_id = w
        ))
        AND deleted_at IS NULL
        AND status NOT IN ('Completed', 'Cancelled');

    INSERT INTO crm.follow_up_activities(follow_up_id, actor_user_id, activity_type, description)
      SELECT id, actor, 'Follow-up cancelled', 'Opportunity ' || target
      FROM crm.follow_ups
      WHERE workspace_id = w
        AND (lead_id = l OR customer_id IN (
          SELECT id FROM crm.customers WHERE lead_id = l AND workspace_id = w
        ))
        AND deleted_at IS NULL
        AND status NOT IN ('Completed', 'Cancelled');

    UPDATE crm.follow_ups SET
      status = 'Cancelled',
      cancelled_by_closure = true,
      metadata = metadata || jsonb_build_object(
        'cancellation_reason', 'Opportunity ' || target,
        'cancelled_at', now()
      ),
      updated_at = now()
    WHERE workspace_id = w
      AND (lead_id = l OR customer_id IN (
        SELECT id FROM crm.customers WHERE lead_id = l AND workspace_id = w
      ))
      AND deleted_at IS NULL
      AND status NOT IN ('Completed', 'Cancelled');

    UPDATE crm.outbox_events SET cancelled_at = now()
    WHERE workspace_id = w
      AND aggregate_type = 'follow_up'
      AND aggregate_id IN (
        SELECT id FROM crm.follow_ups
        WHERE workspace_id = w
          AND cancelled_by_closure
          AND (lead_id = l OR customer_id IN (
            SELECT id FROM crm.customers WHERE lead_id = l AND workspace_id = w
          ))
      )
      AND status IN ('pending', 'failed', 'processing');

    UPDATE crm.notifications SET is_read = true, read_at = coalesce(read_at, now())
    WHERE related_entity_type = 'follow_up'
      AND event_key IN ('follow_up_due', 'follow_up_overdue')
      AND related_entity_id IN (
        SELECT id FROM crm.follow_ups
        WHERE workspace_id = w
          AND cancelled_by_closure
          AND (lead_id = l OR customer_id IN (
            SELECT id FROM crm.customers WHERE lead_id = l AND workspace_id = w
          ))
      );
  END IF;

  UPDATE crm.leads SET
    status_id = sid,
    lifecycle_version = new_version,
    next_follow_up_at = CASE
      WHEN closing OR was_closed THEN NULL
      WHEN details ? 'next_follow_up_at' THEN nullif(details->>'next_follow_up_at', '')::timestamptz
      ELSE next_follow_up_at
    END,
    metadata = metadata || jsonb_build_object(
      'closure_reason', closure_reason,
      'closed_at', CASE WHEN closing THEN now() ELSE NULL END,
      'lifecycle_changed_by', actor,
      'next_follow_up_at', CASE WHEN closing THEN NULL ELSE metadata->'next_follow_up_at' END,
      'tags', CASE WHEN closing OR was_closed THEN
        coalesce((
          SELECT jsonb_agg(value)
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(details->'tags') = 'array' THEN details->'tags'
              WHEN jsonb_typeof(metadata->'tags') = 'array' THEN metadata->'tags'
              ELSE '[]'::jsonb
            END
          ) value
          WHERE lower(replace(value #>> '{}', '_', ' ')) NOT IN (
            'follow-up', 'follow up', 'follow-up needed', 'follow up needed',
            'not interested', 'closed lost', 'closed won'
          )
        ), '[]'::jsonb) || jsonb_build_array(target)
        ELSE coalesce(details->'tags', metadata->'tags', '[]'::jsonb)
      END
    ),
    updated_at = now()
  WHERE id = l;

  INSERT INTO crm.lead_status_history(lead_id, from_status_id, to_status_id, changed_by)
  VALUES(l, old.status_id, sid, actor);

  INSERT INTO crm.customer_status_history(customer_id, from_status, to_status, changed_by)
    SELECT id, customer_old_status, target, actor
    FROM crm.customers
    WHERE workspace_id = w AND lead_id = l AND deleted_at IS NULL;

  UPDATE crm.customers SET
    customer_status = target,
    lifecycle_version = coalesce(customer_old_version, lifecycle_version) + 1,
    metadata = metadata || jsonb_build_object(
      'closure_reason', closure_reason,
      'closed_at', CASE WHEN closing THEN now() ELSE NULL END,
      'lifecycle_changed_by', actor,
      'next_follow_up_at', CASE WHEN closing THEN NULL ELSE metadata->'next_follow_up_at' END,
      'tags', CASE WHEN closing OR was_closed THEN
        coalesce((
          SELECT jsonb_agg(value)
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(details->'tags') = 'array' THEN details->'tags'
              WHEN jsonb_typeof(metadata->'tags') = 'array' THEN metadata->'tags'
              ELSE '[]'::jsonb
            END
          ) value
          WHERE lower(replace(value #>> '{}', '_', ' ')) NOT IN (
            'follow-up', 'follow up', 'follow-up needed', 'follow up needed',
            'not interested', 'closed lost', 'closed won'
          )
        ), '[]'::jsonb) || jsonb_build_array(target)
        ELSE coalesce(details->'tags', metadata->'tags', '[]'::jsonb)
      END
    ),
    updated_at = now()
  WHERE workspace_id = w AND lead_id = l AND deleted_at IS NULL;

  INSERT INTO crm.lead_activities(lead_id, actor_user_id, activity_type, description)
  VALUES(
    l,
    actor,
    'Status changed',
    target || CASE
      WHEN closing THEN ': ' || closure_reason
      WHEN was_closed THEN ' (reactivated)'
      ELSE ''
    END
  );

  INSERT INTO crm.customer_activities(customer_id, actor_user_id, activity_type, description)
    SELECT id, actor, 'Status changed', target
    FROM crm.customers
    WHERE workspace_id = w AND lead_id = l AND deleted_at IS NULL;

  INSERT INTO crm.audit_events(workspace_id, actor_user_id, action, entity_type, entity_id, after_data)
  VALUES(
    w,
    actor,
    CASE
      WHEN target = 'Closed Won' AND closing THEN 'opportunity_closed_won'
      WHEN target = 'Not Interested' AND closing THEN 'opportunity_not_interested'
      WHEN was_closed THEN 'opportunity_reactivated'
      ELSE 'lead_status_changed'
    END,
    'lead',
    l,
    jsonb_build_object(
      'status', target,
      'reason', closure_reason,
      'version', new_version
    )
  );

  INSERT INTO crm.outbox_events(workspace_id, event_type, aggregate_type, aggregate_id, payload, idempotency_key)
  VALUES(
    w,
    'lead_status_changed',
    'lead',
    l,
    jsonb_build_object('status', target, 'reason', closure_reason),
    CASE WHEN closing OR was_closed
      THEN 'opportunity:' || l::text || ':' || new_version::text
      ELSE 'lead_status_changed:' || gen_random_uuid()::text
    END
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN true;
END
$$;
