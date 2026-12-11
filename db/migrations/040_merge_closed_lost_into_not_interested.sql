-- Page 1: merge the retired Closed Lost outcome into Not Interested.
--
-- This migration changes only current lifecycle/status/tag references. It
-- deliberately preserves leads, customers, notes, activities, follow-up
-- history, status history, audit events, and outbox events. The old status row
-- remains as an inactive history-only row because lead_status_history.to_status_id
-- references it with ON DELETE RESTRICT.

CREATE OR REPLACE FUNCTION crm.merge_closed_lost_tags(input_value jsonb, force_not_interested boolean DEFAULT false)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  WITH raw_tags AS (
    SELECT trim(value) AS tag, ordinal::integer AS ordinal
    FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(input_value) = 'array' THEN input_value ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS items(value, ordinal)
    UNION ALL
    SELECT 'Not Interested', 2147483647
    WHERE force_not_interested
  ), canonical_tags AS (
    SELECT CASE
      WHEN lower(replace(tag, '_', ' ')) = 'closed lost' THEN 'Not Interested'
      ELSE tag
    END AS tag, ordinal
    FROM raw_tags
    WHERE tag <> ''
  ), unique_tags AS (
    SELECT min(ordinal) AS ordinal, min(tag) AS tag
    FROM canonical_tags
    GROUP BY lower(tag)
  )
  SELECT coalesce(jsonb_agg(to_jsonb(tag) ORDER BY ordinal), '[]'::jsonb)
  FROM unique_tags;
$$;

CREATE TEMP TABLE closed_lost_merge_candidates ON COMMIT DROP AS
SELECT DISTINCT
  l.id AS lead_id,
  l.workspace_id,
  l.status_id AS old_status_id,
  old_status.name AS old_status,
  c.id AS customer_id,
  c.customer_status AS old_customer_status
FROM crm.leads l
LEFT JOIN crm.lead_statuses old_status ON old_status.id = l.status_id
LEFT JOIN crm.customers c ON c.workspace_id = l.workspace_id
  AND c.lead_id = l.id
  AND c.deleted_at IS NULL
WHERE l.deleted_at IS NULL
  AND (
    old_status.name = 'Closed Lost'
    OR c.customer_status = 'Closed Lost'
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(l.metadata->'tags') = 'array' THEN l.metadata->'tags' ELSE '[]'::jsonb END
      ) tag
      WHERE lower(replace(trim(tag), '_', ' ')) = 'closed lost'
    )
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(c.metadata->'tags') = 'array' THEN c.metadata->'tags' ELSE '[]'::jsonb END
      ) tag
      WHERE lower(replace(trim(tag), '_', ' ')) = 'closed lost'
    )
  )

-- Include standalone customers and customers whose linked lead was deleted.
-- They are live customer records even when there is no live lead row to anchor
-- the first SELECT above.
UNION
SELECT DISTINCT
  NULL::uuid AS lead_id,
  c.workspace_id,
  NULL::uuid AS old_status_id,
  NULL::text AS old_status,
  c.id AS customer_id,
  c.customer_status AS old_customer_status
FROM crm.customers c
LEFT JOIN crm.leads live_lead
  ON live_lead.id = c.lead_id
  AND live_lead.deleted_at IS NULL
WHERE c.deleted_at IS NULL
  AND live_lead.id IS NULL
  AND (
    c.customer_status = 'Closed Lost'
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(c.metadata->'tags') = 'array' THEN c.metadata->'tags' ELSE '[]'::jsonb END
      ) tag
      WHERE lower(replace(trim(tag), '_', ' ')) = 'closed lost'
    )
  );

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM closed_lost_merge_candidates candidate
    LEFT JOIN crm.lead_statuses not_interested
      ON not_interested.workspace_id = candidate.workspace_id
      AND not_interested.name = 'Not Interested'
    WHERE candidate.lead_id IS NOT NULL
      AND not_interested.id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot merge Closed Lost: a workspace is missing the Not Interested status';
  END IF;
END $$;

-- Append an explicit current-status transition. Existing history is never
-- rewritten or deleted.
INSERT INTO crm.lead_status_history (lead_id, from_status_id, to_status_id, changed_by, reason)
SELECT candidate.lead_id,
       candidate.old_status_id,
       not_interested.id,
       NULL,
       'Page 1 status merge: Closed Lost became Not Interested'
FROM closed_lost_merge_candidates candidate
JOIN crm.lead_statuses not_interested
  ON not_interested.workspace_id = candidate.workspace_id
  AND not_interested.name = 'Not Interested'
WHERE candidate.lead_id IS NOT NULL
  AND candidate.old_status_id IS DISTINCT FROM not_interested.id;

INSERT INTO crm.customer_status_history (customer_id, from_status, to_status, changed_by)
SELECT candidate.customer_id,
       candidate.old_customer_status,
       'Not Interested',
       NULL
FROM closed_lost_merge_candidates candidate
WHERE candidate.customer_id IS NOT NULL
  AND candidate.old_customer_status IS DISTINCT FROM 'Not Interested';

UPDATE crm.leads l
SET status_id = not_interested.id,
    lifecycle_version = l.lifecycle_version + 1,
    next_follow_up_at = NULL,
    metadata = jsonb_set(
      jsonb_set(
        jsonb_set(
          coalesce(l.metadata, '{}'::jsonb),
          '{followup_tags}',
          crm.merge_closed_lost_tags(l.metadata->'followup_tags', false),
          true
        ),
        '{followup_tag}',
        CASE WHEN lower(replace(trim(coalesce(l.metadata->>'followup_tag', '')), '_', ' ')) = 'closed lost'
          THEN '"Not Interested"'::jsonb
          ELSE coalesce(to_jsonb(l.metadata->>'followup_tag'), 'null'::jsonb)
        END,
        true
      ),
      '{tags}',
      crm.merge_closed_lost_tags(l.metadata->'tags', true),
      true
    ),
    updated_at = now()
FROM closed_lost_merge_candidates candidate
JOIN crm.lead_statuses not_interested
  ON not_interested.workspace_id = candidate.workspace_id
  AND not_interested.name = 'Not Interested'
WHERE l.id = candidate.lead_id;

UPDATE crm.customers c
SET customer_status = 'Not Interested',
    lifecycle_version = c.lifecycle_version + 1,
    metadata = jsonb_set(
      jsonb_set(
        jsonb_set(
          coalesce(c.metadata, '{}'::jsonb),
          '{followup_tags}',
          crm.merge_closed_lost_tags(c.metadata->'followup_tags', false),
          true
        ),
        '{followup_tag}',
        CASE WHEN lower(replace(trim(coalesce(c.metadata->>'followup_tag', '')), '_', ' ')) = 'closed lost'
          THEN '"Not Interested"'::jsonb
          ELSE coalesce(to_jsonb(c.metadata->>'followup_tag'), 'null'::jsonb)
        END,
        true
      ),
      '{tags}',
      crm.merge_closed_lost_tags(c.metadata->'tags', true),
      true
    ),
    updated_at = now()
FROM closed_lost_merge_candidates candidate
WHERE c.id = candidate.customer_id;

-- Move live tag assignments without touching any lead/customer records. When
-- the destination assignment already exists, the old assignment is removed
-- only after the canonical assignment has been confirmed.
INSERT INTO crm.lead_tag_assignments (lead_id, tag_id, assigned_by)
SELECT assignment.lead_id, not_interested.id, assignment.assigned_by
FROM crm.lead_tag_assignments assignment
JOIN crm.leads live_lead ON live_lead.id = assignment.lead_id AND live_lead.deleted_at IS NULL
JOIN crm.lead_tags closed_lost ON closed_lost.id = assignment.tag_id
JOIN crm.lead_tags not_interested
  ON not_interested.workspace_id = closed_lost.workspace_id
  AND not_interested.name = 'Not Interested'
WHERE closed_lost.name = 'Closed Lost'
  AND NOT EXISTS (
    SELECT 1
    FROM crm.lead_tag_assignments existing
    WHERE existing.lead_id = assignment.lead_id
      AND existing.tag_id = not_interested.id
  );

DELETE FROM crm.lead_tag_assignments assignment
USING crm.lead_tags closed_lost, crm.leads live_lead
WHERE assignment.tag_id = closed_lost.id
  AND live_lead.id = assignment.lead_id
  AND live_lead.deleted_at IS NULL
  AND closed_lost.name = 'Closed Lost';

-- Terminal records must not retain active reminders. No reminder, note, or
-- activity record is deleted; a cancellation history/activity is appended only
-- for rows that violate the terminal follow-up invariant.
INSERT INTO crm.follow_up_status_history (follow_up_id, from_status, to_status, changed_by)
SELECT f.id, f.status, 'Cancelled', NULL
FROM crm.follow_ups f
JOIN closed_lost_merge_candidates candidate
  ON candidate.lead_id = f.lead_id OR candidate.customer_id = f.customer_id
WHERE f.deleted_at IS NULL
  AND f.status NOT IN ('Completed', 'Cancelled');

INSERT INTO crm.follow_up_activities (follow_up_id, actor_user_id, activity_type, description, metadata)
SELECT f.id, NULL, 'Follow-up cancelled', 'Follow-up cancelled during Closed Lost to Not Interested merge',
       jsonb_build_object('migration', '040_merge_closed_lost_into_not_interested')
FROM crm.follow_ups f
JOIN closed_lost_merge_candidates candidate
  ON candidate.lead_id = f.lead_id OR candidate.customer_id = f.customer_id
WHERE f.deleted_at IS NULL
  AND f.status NOT IN ('Completed', 'Cancelled');

UPDATE crm.follow_ups f
SET status = 'Cancelled',
    cancelled_by_closure = true,
    metadata = coalesce(f.metadata, '{}'::jsonb) || jsonb_build_object(
      'cancellation_reason', 'Opportunity Not Interested',
      'cancelled_at', now()
    ),
    updated_at = now()
FROM closed_lost_merge_candidates candidate
WHERE (candidate.lead_id = f.lead_id OR candidate.customer_id = f.customer_id)
  AND f.deleted_at IS NULL
  AND f.status NOT IN ('Completed', 'Cancelled');

UPDATE crm.lead_statuses
SET is_active = false
WHERE name = 'Closed Lost';

UPDATE crm.lead_tags
SET is_active = false
WHERE name = 'Closed Lost';

DO $$
BEGIN
  IF to_regclass('crm.customer_statuses') IS NOT NULL THEN
    UPDATE crm.customer_statuses
    SET is_active = false,
        is_default = false
    WHERE name = 'Closed Lost';
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM crm.leads l
    JOIN crm.lead_statuses s ON s.id = l.status_id
    WHERE l.deleted_at IS NULL AND s.name = 'Closed Lost'
  ) THEN
    RAISE EXCEPTION 'Page 1 failed: live lead records still use Closed Lost';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM crm.customers
    WHERE deleted_at IS NULL AND customer_status = 'Closed Lost'
  ) THEN
    RAISE EXCEPTION 'Page 1 failed: live customer records still use Closed Lost';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM crm.leads l
    WHERE l.deleted_at IS NULL
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(l.metadata->'tags') = 'array' THEN l.metadata->'tags' ELSE '[]'::jsonb END
        ) tag
        WHERE lower(replace(trim(tag), '_', ' ')) = 'closed lost'
      )
  ) THEN
    RAISE EXCEPTION 'Page 1 failed: live lead metadata still contains Closed Lost';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM crm.customers c
    WHERE c.deleted_at IS NULL
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(c.metadata->'tags') = 'array' THEN c.metadata->'tags' ELSE '[]'::jsonb END
        ) tag
        WHERE lower(replace(trim(tag), '_', ' ')) = 'closed lost'
      )
  ) THEN
    RAISE EXCEPTION 'Page 1 failed: live customer metadata still contains Closed Lost';
  END IF;
END $$;

DROP FUNCTION crm.merge_closed_lost_tags(jsonb, boolean);

-- Replace the old lifecycle function from migration 012. That function
-- historically forced every lost outcome back to Closed Lost; keeping it
-- unchanged would recreate the retired value on the next status update.
CREATE OR REPLACE FUNCTION crm.transition_opportunity(w uuid, l uuid, actor uuid, target text, reason text, details jsonb DEFAULT '{}'::jsonb, origin text DEFAULT 'lead')
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE old crm.leads; who crm.users; sid uuid; closing boolean; was_closed boolean;
BEGIN
  SELECT * INTO old FROM crm.leads WHERE id=l AND workspace_id=w AND deleted_at IS NULL FOR UPDATE;
  SELECT * INTO who FROM crm.users WHERE id=actor AND workspace_id=w AND deleted_at IS NULL AND status='active';
  IF old.id IS NULL OR who.id IS NULL OR NOT coalesce((who.role_key='super_admin'
    OR (who.role_key IN ('sales_manager','project_manager') AND who.team_id=old.assigned_team_id)
    OR (who.role_key='sales_agent' AND who.id=old.assigned_agent_id)),false) THEN
    RAISE EXCEPTION 'Opportunity is outside your ownership scope';
  END IF;
  IF lower(replace(trim(coalesce(target, '')),'_',' ')) = 'closed lost' THEN target := 'Not Interested'; END IF;
  was_closed := EXISTS(SELECT 1 FROM crm.lead_statuses WHERE id=old.status_id AND name IN ('Not Interested','Closed Lost'));
  closing := target = 'Not Interested';
  IF closing THEN target := 'Not Interested'; END IF;
  SELECT id INTO sid FROM crm.lead_statuses WHERE workspace_id=w AND name=target;
  IF sid IS NULL THEN RAISE EXCEPTION 'Unknown opportunity status'; END IF;

  IF origin='lead' THEN
    UPDATE crm.leads SET full_name=CASE WHEN details ? 'full_name' THEN details->>'full_name' ELSE full_name END,
      phone=CASE WHEN details ? 'phone' THEN details->>'phone' ELSE phone END,
      whatsapp_number=CASE WHEN details ? 'whatsapp_number' THEN details->>'whatsapp_number' ELSE whatsapp_number END,
      email=CASE WHEN details ? 'email' THEN details->>'email' ELSE email END,
      city=CASE WHEN details ? 'city' THEN details->>'city' ELSE city END,
      area=CASE WHEN details ? 'area' THEN details->>'area' ELSE area END,
      interested_in=CASE WHEN details ? 'interested_in' THEN details->>'interested_in' ELSE interested_in END,
      property_type=CASE WHEN details ? 'property_type' THEN details->>'property_type' ELSE property_type END,
      budget=CASE WHEN details ? 'budget' THEN details->>'budget' ELSE budget END,
      preferred_location=CASE WHEN details ? 'preferred_location' THEN details->>'preferred_location' ELSE preferred_location END,
      purpose=CASE WHEN details ? 'purpose' THEN details->>'purpose' ELSE purpose END,
      buying_timeline=CASE WHEN details ? 'buying_timeline' THEN details->>'buying_timeline' ELSE buying_timeline END,
      priority=CASE WHEN details ? 'priority' THEN details->>'priority' ELSE priority END,
      source_id=CASE WHEN details ? 'lead_source' THEN coalesce((SELECT id FROM crm.lead_sources WHERE workspace_id=w AND name=details->>'lead_source' LIMIT 1),source_id) ELSE source_id END,
      financing_required=CASE WHEN details ? 'financing_required' THEN (details->>'financing_required')::boolean ELSE financing_required END,
      metadata=metadata || CASE WHEN details ? 'tags' AND NOT closing THEN jsonb_build_object('tags',details->'tags') ELSE '{}'::jsonb END WHERE id=l;
  ELSE
    UPDATE crm.customers SET full_name=CASE WHEN details ? 'full_name' THEN details->>'full_name' ELSE full_name END,
      phone=CASE WHEN details ? 'phone' THEN details->>'phone' ELSE phone END,
      whatsapp_number=CASE WHEN details ? 'whatsapp_number' THEN details->>'whatsapp_number' ELSE whatsapp_number END,
      email=CASE WHEN details ? 'email' THEN details->>'email' ELSE email END,
      metadata=metadata || coalesce((SELECT jsonb_object_agg(key,value) FROM jsonb_each(details) WHERE key=ANY(ARRAY['city','area','preferred_contact_method','interested_in','property_type','budget','preferred_location','purpose','buying_timeline','financing_required','lead_source','priority'])),'{}'::jsonb) || CASE WHEN details ? 'tags' AND NOT closing THEN jsonb_build_object('tags',details->'tags') ELSE '{}'::jsonb END WHERE workspace_id=w AND lead_id=l AND deleted_at IS NULL;
  END IF;
  IF old.status_id=sid AND old.lifecycle_version>0 THEN RETURN false; END IF;
  UPDATE crm.leads SET status_id=sid, lifecycle_version=lifecycle_version+CASE WHEN closing OR was_closed THEN 1 ELSE 0 END,
    next_follow_up_at=CASE WHEN closing OR was_closed THEN NULL WHEN details ? 'next_follow_up_at' THEN nullif(details->>'next_follow_up_at','')::timestamptz ELSE next_follow_up_at END,
    metadata=metadata || jsonb_build_object('closure_reason',CASE WHEN closing THEN coalesce(nullif(trim(reason),''),'Not Interested') ELSE NULL END,
      'closed_at',CASE WHEN closing THEN now() ELSE NULL END,'lifecycle_changed_by',actor,
      'tags',CASE WHEN closing OR was_closed THEN coalesce((SELECT jsonb_agg(value) FROM jsonb_array_elements(coalesce(details->'tags',metadata->'tags','[]'::jsonb)) WHERE lower(replace(value #>> '{}','_',' ')) NOT IN ('follow-up','follow-up needed','not interested','closed lost')),'[]'::jsonb) || jsonb_build_array(target) ELSE coalesce(details->'tags',metadata->'tags','[]'::jsonb) END),updated_at=now() WHERE id=l;
  INSERT INTO crm.lead_status_history(lead_id,from_status_id,to_status_id,changed_by) VALUES(l,old.status_id,sid,actor);
  INSERT INTO crm.customer_status_history(customer_id,from_status,to_status,changed_by)
    SELECT id,customer_status,target,actor FROM crm.customers WHERE workspace_id=w AND lead_id=l AND deleted_at IS NULL;
  UPDATE crm.customers SET customer_status=target,lifecycle_version=lifecycle_version+1,
    metadata=metadata || jsonb_build_object('closure_reason',CASE WHEN closing THEN coalesce(nullif(trim(reason),''),'Not Interested') ELSE NULL END,
      'next_follow_up_at',CASE WHEN closing THEN NULL ELSE metadata->>'next_follow_up_at' END,
      'tags',CASE WHEN closing OR was_closed THEN coalesce((SELECT jsonb_agg(value) FROM jsonb_array_elements(coalesce(details->'tags',metadata->'tags','[]'::jsonb)) WHERE lower(replace(value #>> '{}','_',' ')) NOT IN ('follow-up','follow-up needed','not interested','closed lost')),'[]'::jsonb) || jsonb_build_array(target) ELSE coalesce(details->'tags',metadata->'tags','[]'::jsonb) END),updated_at=now()
    WHERE workspace_id=w AND lead_id=l AND deleted_at IS NULL;
  IF closing THEN
    INSERT INTO crm.follow_up_status_history(follow_up_id,from_status,to_status,changed_by)
      SELECT id,status,'Cancelled',actor FROM crm.follow_ups WHERE workspace_id=w AND
      (lead_id=l OR customer_id IN (SELECT id FROM crm.customers WHERE lead_id=l AND workspace_id=w))
      AND deleted_at IS NULL AND status NOT IN ('Completed','Cancelled');
    INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description)
      SELECT id,actor,'Follow-up cancelled','Opportunity Not Interested' FROM crm.follow_ups WHERE workspace_id=w AND
      (lead_id=l OR customer_id IN (SELECT id FROM crm.customers WHERE lead_id=l AND workspace_id=w))
      AND deleted_at IS NULL AND status NOT IN ('Completed','Cancelled');
    UPDATE crm.follow_ups SET status='Cancelled',cancelled_by_closure=true,
      metadata=metadata || jsonb_build_object('cancellation_reason','Opportunity Not Interested','cancelled_at',now()),updated_at=now()
      WHERE workspace_id=w AND (lead_id=l OR customer_id IN (SELECT id FROM crm.customers WHERE lead_id=l AND workspace_id=w))
      AND deleted_at IS NULL AND status NOT IN ('Completed','Cancelled');
    UPDATE crm.outbox_events SET cancelled_at=now() WHERE workspace_id=w AND aggregate_type='follow_up'
      AND aggregate_id IN (SELECT id FROM crm.follow_ups WHERE cancelled_by_closure AND
        (lead_id=l OR customer_id IN (SELECT id FROM crm.customers WHERE lead_id=l AND workspace_id=w)))
      AND status IN ('pending','failed','processing');
    UPDATE crm.notifications SET is_read=true,read_at=now() WHERE related_entity_type='follow_up'
      AND event_key IN ('follow_up_due','follow_up_overdue') AND related_entity_id IN
      (SELECT id FROM crm.follow_ups WHERE workspace_id=w AND cancelled_by_closure AND
        (lead_id=l OR customer_id IN (SELECT id FROM crm.customers WHERE lead_id=l AND workspace_id=w)));
  END IF;
  INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description)
    VALUES(l,actor,'Status changed',target || CASE WHEN closing THEN ': ' || coalesce(nullif(trim(reason),''),'Not Interested') WHEN was_closed THEN ' (reactivated)' ELSE '' END);
  INSERT INTO crm.customer_activities(customer_id,actor_user_id,activity_type,description)
    SELECT id,actor,'Status changed',target FROM crm.customers WHERE workspace_id=w AND lead_id=l AND deleted_at IS NULL;
  INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
    VALUES(w,actor,CASE WHEN closing THEN 'opportunity_not_interested' WHEN was_closed THEN 'opportunity_reactivated' ELSE 'lead_status_changed' END,'lead',l,
      jsonb_build_object('status',target,'reason',reason,'version',old.lifecycle_version+1));
  INSERT INTO crm.outbox_events(workspace_id,event_type,aggregate_type,aggregate_id,payload,idempotency_key)
    VALUES(w,'lead_status_changed','lead',l,jsonb_build_object('status',target,'reason',CASE WHEN closing THEN coalesce(nullif(trim(reason),''),'Not Interested') ELSE NULL END),
      CASE WHEN closing OR was_closed THEN 'opportunity:' || l::text || ':' || (old.lifecycle_version+1)::text
        ELSE 'lead_status_changed:' || gen_random_uuid()::text END)
    ON CONFLICT (idempotency_key) DO NOTHING;
  RETURN true;
END $$;
