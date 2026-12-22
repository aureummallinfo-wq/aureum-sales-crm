-- GOAL 4 PROPOSAL ONLY. Review-only SQL, NOT a migration. No application grants.
-- Requires schema 002/017 and the independently reviewed Goal 3 ledger proposal's
-- tenant-composite user/team keys. Does not use or mutate mutable CRM goals.
-- A calendar version and target approval are independent documentary records.
-- Periods are half-open Pakistan local dates; no inferred weekdays or holidays.
BEGIN;

CREATE TABLE crm.kpi_sales_target_admin_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  user_id uuid NOT NULL,
  capability text NOT NULL CHECK(capability IN ('recorder','verifier')),
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  expires_at timestamptz,
  revoked_by uuid,
  revoked_at timestamptz,
  provenance_ref text NOT NULL CHECK(length(trim(provenance_ref)) BETWEEN 1 AND 250),
  FOREIGN KEY(workspace_id,user_id) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,granted_by) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,revoked_by) REFERENCES crm.users(workspace_id,id),
  CHECK(granted_by<>user_id),
  CHECK(expires_at IS NULL OR (isfinite(expires_at) AND expires_at>granted_at)),
  CHECK((revoked_at IS NULL)=(revoked_by IS NULL)),
  CHECK(revoked_at IS NULL OR revoked_at>=granted_at)
);
CREATE INDEX kpi_sales_target_grants_lookup ON crm.kpi_sales_target_admin_grants(workspace_id,user_id,capability)
 WHERE revoked_at IS NULL;
CREATE FUNCTION crm.kpi_sales_target_validate_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.granted_at:=date_trunc('milliseconds',clock_timestamp());
    IF NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'New target authority cannot be pre-revoked' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM crm.users u WHERE u.workspace_id=NEW.workspace_id AND u.id=NEW.user_id
      AND u.role_key IN ('super_admin','sales_manager') AND u.status='active' AND u.deleted_at IS NULL)
      OR NOT EXISTS(SELECT 1 FROM crm.users u WHERE u.workspace_id=NEW.workspace_id AND u.id=NEW.granted_by
      AND u.role_key='super_admin' AND u.status='active' AND u.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'Active target administration and administrator grant required' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_by IS NULL
     OR (NEW.id,NEW.workspace_id,NEW.user_id,NEW.capability,NEW.granted_by,NEW.granted_at,NEW.expires_at,NEW.provenance_ref)
        IS DISTINCT FROM (OLD.id,OLD.workspace_id,OLD.user_id,OLD.capability,OLD.granted_by,OLD.granted_at,OLD.expires_at,OLD.provenance_ref)
     OR NOT EXISTS(SELECT 1 FROM crm.users u WHERE u.workspace_id=OLD.workspace_id AND u.id=NEW.revoked_by
        AND u.role_key='super_admin' AND u.status='active' AND u.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Target authority may only be revoked, not rewritten' USING ERRCODE='42501';
  END IF;
  NEW.revoked_at:=date_trunc('milliseconds',clock_timestamp());
  RETURN NEW;
END $$;
CREATE TRIGGER kpi_sales_target_validate_grant BEFORE INSERT OR UPDATE ON crm.kpi_sales_target_admin_grants
 FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_validate_grant();

CREATE FUNCTION crm.kpi_sales_target_assert_authorized(p_workspace uuid,p_actor uuid,p_capability text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  -- Goal 3 sales-booking grants do NOT confer target authority.
  PERFORM 1 FROM crm.users u JOIN crm.kpi_sales_target_admin_grants g
   ON g.workspace_id=u.workspace_id AND g.user_id=u.id
   WHERE u.workspace_id=p_workspace AND u.id=p_actor AND u.status='active' AND u.deleted_at IS NULL
     AND u.role_key IN ('super_admin','sales_manager') AND g.capability=p_capability
     AND g.revoked_at IS NULL AND g.granted_at<=clock_timestamp()
     AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())
   ORDER BY g.id LIMIT 1 FOR SHARE OF g,u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unapproved target administration authority' USING ERRCODE='42501'; END IF;
END $$;

CREATE TABLE crm.kpi_sales_target_calendars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  start_date date NOT NULL,
  end_date_exclusive date NOT NULL,
  version integer NOT NULL CHECK(version>0),
  working_dates date[] NOT NULL,
  recorded_by uuid NOT NULL,
  verified_by uuid NOT NULL,
  verified_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  provenance_ref text NOT NULL CHECK(length(trim(provenance_ref)) BETWEEN 1 AND 250),
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,id,start_date,end_date_exclusive),
  UNIQUE(workspace_id,start_date,end_date_exclusive,version),
  FOREIGN KEY(workspace_id,recorded_by) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,verified_by) REFERENCES crm.users(workspace_id,id),
  CHECK(recorded_by<>verified_by),
  CHECK(isfinite(start_date) AND isfinite(end_date_exclusive)
    AND start_date>=DATE '0001-01-01' AND end_date_exclusive<=DATE '9999-12-31'
    AND end_date_exclusive-start_date BETWEEN 1 AND 366),
  CHECK(array_ndims(working_dates)=1 AND array_lower(working_dates,1)=1
    AND cardinality(working_dates) BETWEEN 1 AND 366),
  CHECK(isfinite(verified_at) AND isfinite(recorded_at)
    AND verified_at=date_trunc('milliseconds',verified_at)
    AND recorded_at=date_trunc('milliseconds',recorded_at)
    AND verified_at<=recorded_at)
);
CREATE FUNCTION crm.kpi_sales_target_validate_calendar() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
DECLARE d date; previous date;
BEGIN
  NEW.recorded_at:=date_trunc('milliseconds',clock_timestamp());
  PERFORM crm.kpi_sales_target_assert_authorized(NEW.workspace_id,NEW.recorded_by,'recorder');
  PERFORM crm.kpi_sales_target_assert_authorized(NEW.workspace_id,NEW.verified_by,'verifier');
  IF NEW.working_dates IS NULL OR cardinality(NEW.working_dates)=0 THEN
    RAISE EXCEPTION 'A calendar must explicitly list at least one working day' USING ERRCODE='23514';
  END IF;
  FOREACH d IN ARRAY NEW.working_dates LOOP
    IF d IS NULL OR NOT isfinite(d) OR d<NEW.start_date OR d>=NEW.end_date_exclusive OR
       (previous IS NOT NULL AND d<=previous) THEN
      RAISE EXCEPTION 'Working dates must be unique, ascending, and within the authorized period' USING ERRCODE='23514';
    END IF;
    previous:=d;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER kpi_sales_target_validate_calendar BEFORE INSERT ON crm.kpi_sales_target_calendars
 FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_validate_calendar();

CREATE TABLE crm.kpi_verified_sales_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  agent_id uuid NOT NULL,
  credited_team_id uuid NOT NULL,
  start_date date NOT NULL,
  end_date_exclusive date NOT NULL,
  calendar_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  verified_by uuid NOT NULL,
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,agent_id) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,credited_team_id) REFERENCES crm.teams(workspace_id,id),
  FOREIGN KEY(workspace_id,calendar_id,start_date,end_date_exclusive)
    REFERENCES crm.kpi_sales_target_calendars(workspace_id,id,start_date,end_date_exclusive),
  FOREIGN KEY(workspace_id,recorded_by) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,verified_by) REFERENCES crm.users(workspace_id,id),
  CHECK(recorded_by<>verified_by),
  CHECK(agent_id<>recorded_by AND agent_id<>verified_by),
  CHECK(isfinite(start_date) AND isfinite(end_date_exclusive)
    AND start_date>=DATE '0001-01-01' AND end_date_exclusive<=DATE '9999-12-31'
    AND end_date_exclusive-start_date BETWEEN 1 AND 366)
);
CREATE INDEX kpi_verified_sales_targets_agent_period ON crm.kpi_verified_sales_targets(workspace_id,agent_id,start_date,end_date_exclusive,id);

CREATE TABLE crm.kpi_verified_sales_target_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  target_id uuid NOT NULL,
  sequence integer NOT NULL CHECK(sequence>0),
  type text NOT NULL CHECK(type IN ('approve','amend','void')),
  verified_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  actor_id uuid NOT NULL,
  verifier_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK(idempotency_key=trim(idempotency_key) AND length(idempotency_key) BETWEEN 1 AND 150),
  provenance_ref text NOT NULL CHECK(length(trim(provenance_ref)) BETWEEN 1 AND 250),
  quantity_target integer,
  value_target_pkr numeric,
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,target_id,sequence),
  UNIQUE(workspace_id,idempotency_key),
  FOREIGN KEY(workspace_id,target_id) REFERENCES crm.kpi_verified_sales_targets(workspace_id,id),
  FOREIGN KEY(workspace_id,actor_id) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,verifier_id) REFERENCES crm.users(workspace_id,id),
  CHECK(actor_id<>verifier_id),
  CHECK(isfinite(verified_at) AND isfinite(recorded_at)
    AND verified_at=date_trunc('milliseconds',verified_at)
    AND recorded_at=date_trunc('milliseconds',recorded_at)
    AND verified_at<=recorded_at),
  CHECK((sequence=1)=(type='approve')),
  CHECK((type='void' AND quantity_target IS NULL AND value_target_pkr IS NULL) OR
    (type IN ('approve','amend') AND quantity_target IS NOT NULL AND quantity_target>=0
      AND value_target_pkr IS NOT NULL AND value_target_pkr>=0
      AND value_target_pkr<=99999999999999.99 AND scale(value_target_pkr)<=2))
);
CREATE INDEX kpi_verified_sales_target_events_cutoff ON crm.kpi_verified_sales_target_events(workspace_id,target_id,verified_at,recorded_at,sequence);

-- Durable per-agent serialization prevents simultaneous overlapping approved
-- periods, including concurrent repeatable-read transactions. No public grant.
CREATE TABLE crm.kpi_sales_target_agent_states (
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  agent_id uuid NOT NULL,
  state_version bigint NOT NULL DEFAULT 0 CHECK(state_version>=0),
  PRIMARY KEY(workspace_id,agent_id),
  FOREIGN KEY(workspace_id,agent_id) REFERENCES crm.users(workspace_id,id)
);

CREATE FUNCTION crm.kpi_sales_target_lock_agent(p_workspace uuid,p_agent uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  INSERT INTO crm.kpi_sales_target_agent_states(workspace_id,agent_id) VALUES(p_workspace,p_agent)
    ON CONFLICT(workspace_id,agent_id) DO NOTHING;
  PERFORM 1 FROM crm.kpi_sales_target_agent_states
    WHERE workspace_id=p_workspace AND agent_id=p_agent FOR UPDATE;
END $$;

CREATE FUNCTION crm.kpi_sales_target_validate_event() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
DECLARE
  t crm.kpi_verified_sales_targets%ROWTYPE;
  prior crm.kpi_verified_sales_target_events%ROWTYPE;
  c crm.kpi_sales_target_calendars%ROWTYPE;
BEGIN
  NEW.recorded_at:=date_trunc('milliseconds',clock_timestamp());
  PERFORM crm.kpi_sales_target_assert_authorized(NEW.workspace_id,NEW.actor_id,'recorder');
  PERFORM crm.kpi_sales_target_assert_authorized(NEW.workspace_id,NEW.verifier_id,'verifier');
  SELECT * INTO STRICT t FROM crm.kpi_verified_sales_targets
    WHERE workspace_id=NEW.workspace_id AND id=NEW.target_id;
  IF NEW.actor_id=t.agent_id OR NEW.verifier_id=t.agent_id THEN
    RAISE EXCEPTION 'Target beneficiary cannot record or approve own target' USING ERRCODE='42501';
  END IF;
  PERFORM crm.kpi_sales_target_lock_agent(t.workspace_id,t.agent_id);
  UPDATE crm.kpi_sales_target_agent_states SET state_version=state_version+1
    WHERE workspace_id=t.workspace_id AND agent_id=t.agent_id;
  SELECT * INTO prior FROM crm.kpi_verified_sales_target_events
    WHERE workspace_id=NEW.workspace_id AND target_id=NEW.target_id ORDER BY sequence DESC LIMIT 1;
  SELECT * INTO STRICT c FROM crm.kpi_sales_target_calendars
    WHERE workspace_id=t.workspace_id AND id=t.calendar_id;
  IF c.verified_at>NEW.verified_at OR c.recorded_at>NEW.recorded_at THEN
    RAISE EXCEPTION 'Calendar approval must precede target approval' USING ERRCODE='23514';
  END IF;
  IF NEW.type='approve' THEN
    IF NEW.sequence<>1 OR prior.id IS NOT NULL OR NEW.actor_id IS DISTINCT FROM t.recorded_by
       OR NEW.verifier_id IS DISTINCT FROM t.verified_by THEN
      RAISE EXCEPTION 'Initial target approval does not match header' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM crm.users u WHERE u.workspace_id=t.workspace_id AND u.id=t.agent_id
        AND u.team_id=t.credited_team_id AND u.deleted_at IS NULL AND u.status='active'
        AND u.role_key IN ('sales_agent','sales_manager','project_manager')) THEN
      RAISE EXCEPTION 'Explicit active sales personnel and matching team required' USING ERRCODE='23514';
    END IF;
    -- Latest event of each overlapping header. Historical void remains durable.
    -- Do not permit a replacement target to be backdated before the prior void
    -- approval, even if the present state indicates no active overlap.
    IF EXISTS(SELECT 1 FROM crm.kpi_verified_sales_targets x
      JOIN LATERAL(SELECT e.type,e.verified_at FROM crm.kpi_verified_sales_target_events e
        WHERE e.workspace_id=x.workspace_id AND e.target_id=x.id ORDER BY e.sequence DESC LIMIT 1) last ON true
      WHERE x.workspace_id=t.workspace_id AND x.agent_id=t.agent_id AND x.id<>t.id
        AND x.start_date<t.end_date_exclusive AND t.start_date<x.end_date_exclusive
        AND (last.type<>'void' OR last.verified_at>=NEW.verified_at)) THEN
      RAISE EXCEPTION 'Overlapping approved target period or replacement approval not after prior void' USING ERRCODE='23514';
    END IF;
  ELSE
    IF prior.id IS NULL OR prior.type='void' OR NEW.sequence<>prior.sequence+1
       OR NEW.verified_at<prior.verified_at OR NEW.recorded_at<prior.recorded_at THEN
      RAISE EXCEPTION 'Inactive target or invalid event chronology/sequence' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kpi_sales_target_validate_event BEFORE INSERT ON crm.kpi_verified_sales_target_events
 FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_validate_event();

CREATE FUNCTION crm.kpi_sales_target_require_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM crm.kpi_verified_sales_target_events e
    WHERE e.workspace_id=NEW.workspace_id AND e.target_id=NEW.id AND e.sequence=1 AND e.type='approve') THEN
    RAISE EXCEPTION 'Cannot commit target without verified first approval' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER kpi_sales_target_require_approval AFTER INSERT ON crm.kpi_verified_sales_targets
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_require_approval();

CREATE FUNCTION crm.kpi_sales_target_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  RAISE EXCEPTION 'Verified target/calendar/authority history is append-only' USING ERRCODE='42501';
END $$;
CREATE TRIGGER kpi_sales_target_calendar_immutable BEFORE UPDATE OR DELETE ON crm.kpi_sales_target_calendars
 FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_header_immutable BEFORE UPDATE OR DELETE ON crm.kpi_verified_sales_targets
 FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_event_immutable BEFORE UPDATE OR DELETE ON crm.kpi_verified_sales_target_events
 FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_grant_no_delete BEFORE DELETE ON crm.kpi_sales_target_admin_grants
 FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_calendar_no_truncate BEFORE TRUNCATE ON crm.kpi_sales_target_calendars
 FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_header_no_truncate BEFORE TRUNCATE ON crm.kpi_verified_sales_targets
 FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_event_no_truncate BEFORE TRUNCATE ON crm.kpi_verified_sales_target_events
 FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_grant_no_truncate BEFORE TRUNCATE ON crm.kpi_sales_target_admin_grants
 FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_state_no_delete BEFORE DELETE ON crm.kpi_sales_target_agent_states
 FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_target_immutable();
CREATE TRIGGER kpi_sales_target_state_no_truncate BEFORE TRUNCATE ON crm.kpi_sales_target_agent_states
 FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_target_immutable();

-- Future reviewed command contracts; no HTTP/app integration or grants here.
-- A concurrent same-key collision fails atomically. Subsequent exact replay is
-- idempotent; differing payload is rejected. Revisions never rewrite originals.
CREATE FUNCTION crm.kpi_approve_sales_target(
  p_workspace uuid,p_agent uuid,p_team uuid,p_start date,p_end_exclusive date,p_calendar uuid,
  p_actor uuid,p_verifier uuid,p_verified_at timestamptz,p_quantity integer,p_value_pkr numeric,
  p_provenance text,p_idempotency_key text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
DECLARE e crm.kpi_verified_sales_target_events%ROWTYPE; t crm.kpi_verified_sales_targets%ROWTYPE; new_id uuid;
BEGIN
  PERFORM crm.kpi_sales_target_assert_authorized(p_workspace,p_actor,'recorder');
  PERFORM crm.kpi_sales_target_assert_authorized(p_workspace,p_verifier,'verifier');
  IF p_quantity IS NULL OR p_quantity<0 OR p_value_pkr IS NULL OR p_value_pkr<0
     OR p_value_pkr>99999999999999.99 OR scale(p_value_pkr)>2 THEN
    RAISE EXCEPTION 'Explicit nonnegative exact quantity and PKR targets required' USING ERRCODE='23514';
  END IF;
  PERFORM crm.kpi_sales_target_lock_agent(p_workspace,p_agent);
  SELECT * INTO e FROM crm.kpi_verified_sales_target_events WHERE workspace_id=p_workspace AND idempotency_key=p_idempotency_key;
  IF FOUND THEN
    SELECT * INTO STRICT t FROM crm.kpi_verified_sales_targets WHERE workspace_id=p_workspace AND id=e.target_id;
    IF (e.sequence,e.type,e.verified_at,e.actor_id,e.verifier_id,e.quantity_target,e.value_target_pkr,e.provenance_ref,
      t.agent_id,t.credited_team_id,t.start_date,t.end_date_exclusive,t.calendar_id)
      IS DISTINCT FROM (1,'approve',p_verified_at,p_actor,p_verifier,p_quantity,p_value_pkr,p_provenance,
        p_agent,p_team,p_start,p_end_exclusive,p_calendar) THEN
      RAISE EXCEPTION 'Target idempotency key reused with changed payload' USING ERRCODE='23505';
    END IF;
    RETURN e.target_id;
  END IF;
  INSERT INTO crm.kpi_verified_sales_targets(workspace_id,agent_id,credited_team_id,start_date,end_date_exclusive,calendar_id,recorded_by,verified_by)
    VALUES(p_workspace,p_agent,p_team,p_start,p_end_exclusive,p_calendar,p_actor,p_verifier) RETURNING id INTO new_id;
  INSERT INTO crm.kpi_verified_sales_target_events(workspace_id,target_id,sequence,type,verified_at,actor_id,verifier_id,
      quantity_target,value_target_pkr,provenance_ref,idempotency_key)
    VALUES(p_workspace,new_id,1,'approve',p_verified_at,p_actor,p_verifier,p_quantity,p_value_pkr,p_provenance,p_idempotency_key);
  RETURN new_id;
END $$;

CREATE FUNCTION crm.kpi_record_sales_target_event(
  p_workspace uuid,p_target uuid,p_type text,p_verified_at timestamptz,p_actor uuid,p_verifier uuid,
  p_quantity integer,p_value_pkr numeric,p_provenance text,p_idempotency_key text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
DECLARE e crm.kpi_verified_sales_target_events%ROWTYPE; t crm.kpi_verified_sales_targets%ROWTYPE; seq integer; new_id uuid;
BEGIN
  IF p_type IS NULL OR p_type NOT IN ('amend','void') THEN
    RAISE EXCEPTION 'Only amend and void are accepted' USING ERRCODE='23514';
  END IF;
  PERFORM crm.kpi_sales_target_assert_authorized(p_workspace,p_actor,'recorder');
  PERFORM crm.kpi_sales_target_assert_authorized(p_workspace,p_verifier,'verifier');
  IF (p_type='void' AND (p_quantity IS NOT NULL OR p_value_pkr IS NOT NULL)) OR
    (p_type='amend' AND (p_quantity IS NULL OR p_quantity<0 OR p_value_pkr IS NULL OR p_value_pkr<0
      OR p_value_pkr>99999999999999.99 OR scale(p_value_pkr)>2)) THEN
    RAISE EXCEPTION 'Explicit nonnegative exact quantity/PKR targets or null for void required' USING ERRCODE='23514';
  END IF;
  SELECT * INTO STRICT t FROM crm.kpi_verified_sales_targets WHERE workspace_id=p_workspace AND id=p_target;
  PERFORM crm.kpi_sales_target_lock_agent(t.workspace_id,t.agent_id);
  SELECT * INTO e FROM crm.kpi_verified_sales_target_events WHERE workspace_id=p_workspace AND idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF (e.target_id,e.type,e.verified_at,e.actor_id,e.verifier_id,e.quantity_target,e.value_target_pkr,e.provenance_ref)
      IS DISTINCT FROM (p_target,p_type,p_verified_at,p_actor,p_verifier,p_quantity,p_value_pkr,p_provenance) THEN
      RAISE EXCEPTION 'Target idempotency key reused with changed payload' USING ERRCODE='23505';
    END IF;
    RETURN e.id;
  END IF;
  SELECT max(sequence)+1 INTO seq FROM crm.kpi_verified_sales_target_events WHERE workspace_id=p_workspace AND target_id=p_target;
  INSERT INTO crm.kpi_verified_sales_target_events(workspace_id,target_id,sequence,type,verified_at,actor_id,verifier_id,
      quantity_target,value_target_pkr,provenance_ref,idempotency_key)
    VALUES(p_workspace,p_target,seq,p_type,p_verified_at,p_actor,p_verifier,p_quantity,p_value_pkr,p_provenance,p_idempotency_key)
    RETURNING id INTO new_id;
  RETURN new_id;
END $$;

REVOKE ALL ON TABLE crm.kpi_sales_target_admin_grants,crm.kpi_sales_target_calendars,
 crm.kpi_verified_sales_targets,crm.kpi_verified_sales_target_events,crm.kpi_sales_target_agent_states FROM PUBLIC;
REVOKE ALL ON FUNCTION crm.kpi_sales_target_validate_grant(),crm.kpi_sales_target_assert_authorized(uuid,uuid,text),
 crm.kpi_sales_target_validate_calendar(),crm.kpi_sales_target_lock_agent(uuid,uuid),crm.kpi_sales_target_validate_event(),
 crm.kpi_sales_target_require_approval(),crm.kpi_sales_target_immutable(),
 crm.kpi_approve_sales_target(uuid,uuid,uuid,date,date,uuid,uuid,uuid,timestamptz,integer,numeric,text,text),
 crm.kpi_record_sales_target_event(uuid,uuid,text,timestamptz,uuid,uuid,integer,numeric,text,text) FROM PUBLIC;
COMMIT;
