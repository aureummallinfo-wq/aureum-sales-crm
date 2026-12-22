-- PROPOSAL ONLY. Not an automatic migration; do not apply to production.
-- Establish an independently verified accounting-event read model, not physical inventory.
-- Activation requires canonical inventory mapping, approved sales administration authority,
-- documentary reconciliation and migration/permission review against the live release.
-- No stock update, synthetic historical backfill, or financial reporting grant is performed.
BEGIN;

-- The existing CRM uses UUID PKs but lacks tenant-composite uniqueness on these
-- entities. References below must prove both workspace and identity; customers
-- must refer to the same lead. This does not change existing operational rows.
CREATE UNIQUE INDEX kpi_sales_users_workspace_identity ON crm.users(workspace_id,id);
CREATE UNIQUE INDEX kpi_sales_teams_workspace_identity ON crm.teams(workspace_id,id);
CREATE UNIQUE INDEX kpi_sales_leads_workspace_identity ON crm.leads(workspace_id,id);
CREATE UNIQUE INDEX kpi_sales_customers_workspace_lead_identity ON crm.customers(workspace_id,id,lead_id);

CREATE TABLE crm.kpi_sales_admin_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  user_id uuid NOT NULL,
  capability text NOT NULL CHECK (capability IN ('recorder','verifier')),
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  expires_at timestamptz,
  revoked_by uuid,
  revoked_at timestamptz,
  provenance_ref text NOT NULL CHECK (length(trim(provenance_ref)) BETWEEN 1 AND 250),
  FOREIGN KEY (workspace_id,user_id) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY (workspace_id,granted_by) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY (workspace_id,revoked_by) REFERENCES crm.users(workspace_id,id),
  CHECK (expires_at IS NULL OR expires_at > granted_at),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE INDEX kpi_sales_admin_grants_lookup ON crm.kpi_sales_admin_grants(workspace_id,user_id,capability)
  WHERE revoked_at IS NULL;

CREATE FUNCTION crm.kpi_sales_validate_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.granted_at:=date_trunc('milliseconds',clock_timestamp());
    IF NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'New sales authority cannot be pre-revoked' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM crm.users u WHERE u.workspace_id=NEW.workspace_id AND u.id=NEW.user_id
       AND u.role_key IN ('super_admin','sales_manager') AND u.status='active' AND u.deleted_at IS NULL)
       OR NOT EXISTS(SELECT 1 FROM crm.users u WHERE u.workspace_id=NEW.workspace_id AND u.id=NEW.granted_by
       AND u.role_key='super_admin' AND u.status='active' AND u.deleted_at IS NULL) THEN
      RAISE EXCEPTION 'Active sales administration and separate administrator approval required' USING ERRCODE='42501';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_by IS NULL
     OR (NEW.id,NEW.workspace_id,NEW.user_id,NEW.capability,NEW.granted_by,NEW.granted_at,NEW.expires_at,NEW.provenance_ref)
        IS DISTINCT FROM
        (OLD.id,OLD.workspace_id,OLD.user_id,OLD.capability,OLD.granted_by,OLD.granted_at,OLD.expires_at,OLD.provenance_ref)
     OR NOT EXISTS(SELECT 1 FROM crm.users u WHERE u.workspace_id=OLD.workspace_id AND u.id=NEW.revoked_by
       AND u.role_key='super_admin' AND u.status='active' AND u.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Sales authority history cannot be changed except approved revocation' USING ERRCODE='42501';
  END IF;
  NEW.revoked_at:=date_trunc('milliseconds',clock_timestamp());
  RETURN NEW;
END $$;
CREATE TRIGGER kpi_sales_validate_grant BEFORE INSERT OR UPDATE ON crm.kpi_sales_admin_grants
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_validate_grant();

CREATE FUNCTION crm.kpi_sales_assert_authorized(p_workspace uuid,p_actor uuid,p_capability text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  -- Serialize against a concurrent authority revocation or user deactivation.
  PERFORM 1 FROM crm.users u JOIN crm.kpi_sales_admin_grants g ON g.workspace_id=u.workspace_id AND g.user_id=u.id
   WHERE u.workspace_id=p_workspace AND u.id=p_actor AND u.status='active' AND u.deleted_at IS NULL
     AND u.role_key IN ('super_admin','sales_manager') AND g.capability=p_capability AND g.revoked_at IS NULL
     AND g.granted_at<=clock_timestamp() AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())
   ORDER BY g.id LIMIT 1 FOR SHARE OF g,u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unapproved sales administration authority' USING ERRCODE='42501'; END IF;
END $$;

-- Stable identity maps an approved canonical source's unit key to a UUID.
-- This is deliberately not a registry of price, stock, status or floor metadata.
CREATE TABLE crm.kpi_sale_unit_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  canonical_system text NOT NULL CHECK (canonical_system ~ '^[a-z][a-z0-9_.-]{0,79}$'),
  external_unit_key text NOT NULL CHECK (external_unit_key=trim(external_unit_key) AND length(external_unit_key) BETWEEN 1 AND 250),
  registered_by uuid NOT NULL,
  verified_by uuid NOT NULL,
  verified_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  provenance_ref text NOT NULL CHECK (length(trim(provenance_ref)) BETWEEN 1 AND 250),
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,canonical_system,external_unit_key),
  FOREIGN KEY(workspace_id,registered_by) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,verified_by) REFERENCES crm.users(workspace_id,id),
  CHECK(registered_by<>verified_by),
  CHECK(isfinite(verified_at) AND verified_at=date_trunc('milliseconds',verified_at) AND verified_at<=recorded_at)
);
CREATE FUNCTION crm.kpi_sales_register_unit_check() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  NEW.recorded_at:=date_trunc('milliseconds',clock_timestamp());
  PERFORM crm.kpi_sales_assert_authorized(NEW.workspace_id,NEW.registered_by,'recorder');
  PERFORM crm.kpi_sales_assert_authorized(NEW.workspace_id,NEW.verified_by,'verifier');
  RETURN NEW;
END $$;
CREATE TRIGGER kpi_sales_register_unit_check BEFORE INSERT ON crm.kpi_sale_unit_identities
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_register_unit_check();

CREATE TABLE crm.kpi_verified_sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  unit_id uuid NOT NULL,
  lead_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  credited_agent_id uuid NOT NULL,
  credited_team_id uuid NOT NULL,
  booked_effective_at timestamptz NOT NULL CHECK(isfinite(booked_effective_at) AND booked_effective_at=date_trunc('milliseconds',booked_effective_at)),
  recorded_by uuid NOT NULL,
  verified_by uuid NOT NULL,
  credit_provenance_ref text NOT NULL CHECK (length(trim(credit_provenance_ref)) BETWEEN 1 AND 250),
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,unit_id,id),
  FOREIGN KEY(workspace_id,unit_id) REFERENCES crm.kpi_sale_unit_identities(workspace_id,id),
  FOREIGN KEY(workspace_id,lead_id) REFERENCES crm.leads(workspace_id,id),
  FOREIGN KEY(workspace_id,customer_id,lead_id) REFERENCES crm.customers(workspace_id,id,lead_id),
  FOREIGN KEY(workspace_id,credited_agent_id) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,credited_team_id) REFERENCES crm.teams(workspace_id,id),
  FOREIGN KEY(workspace_id,recorded_by) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,verified_by) REFERENCES crm.users(workspace_id,id),
  CHECK (recorded_by<>verified_by)
);
CREATE INDEX kpi_verified_sales_workspace_booking ON crm.kpi_verified_sales(workspace_id,booked_effective_at,id);
CREATE INDEX kpi_verified_sales_workspace_credit ON crm.kpi_verified_sales(workspace_id,credited_team_id,credited_agent_id,booked_effective_at,id);

CREATE TABLE crm.kpi_verified_sale_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  sale_id uuid NOT NULL,
  sequence integer NOT NULL CHECK(sequence>0),
  type text NOT NULL CHECK(type IN ('booking','amend','void')),
  effective_at timestamptz NOT NULL,
  verified_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  actor_id uuid NOT NULL,
  verifier_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK(idempotency_key=trim(idempotency_key) AND length(idempotency_key) BETWEEN 1 AND 150),
  provenance_ref text NOT NULL CHECK(length(trim(provenance_ref)) BETWEEN 1 AND 250),
  -- Unconstrained numeric + explicit scale guard rejects >2 fractional digits;
  -- numeric(16,2) would silently round them at the DB boundary.
  amount_pkr numeric,
  UNIQUE(workspace_id,id),
  UNIQUE(workspace_id,sale_id,sequence),
  UNIQUE(workspace_id,idempotency_key),
  FOREIGN KEY(workspace_id,sale_id) REFERENCES crm.kpi_verified_sales(workspace_id,id),
  FOREIGN KEY(workspace_id,actor_id) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,verifier_id) REFERENCES crm.users(workspace_id,id),
  CHECK(actor_id<>verifier_id),
  CHECK(isfinite(effective_at) AND isfinite(verified_at) AND isfinite(recorded_at)),
  CHECK(effective_at=date_trunc('milliseconds',effective_at) AND verified_at=date_trunc('milliseconds',verified_at) AND recorded_at=date_trunc('milliseconds',recorded_at)),
  CHECK(effective_at<=verified_at AND verified_at<=recorded_at),
  CHECK ((sequence=1)=(type='booking')),
  CHECK ((type='void' AND amount_pkr IS NULL) OR
         (type IN ('booking','amend') AND amount_pkr IS NOT NULL AND amount_pkr>0
          AND amount_pkr<=99999999999999.99 AND scale(amount_pkr)<=2))
);
CREATE INDEX kpi_verified_sale_events_cutoff ON crm.kpi_verified_sale_events(workspace_id,sale_id,effective_at,recorded_at,sequence);

-- Internal concurrency guard only, NOT inventory stock. A persistent per-unit
-- state row is serially updated on every event so repeatable-read transactions
-- cannot both claim or rebook a unit based on stale state. No public grants.
CREATE TABLE crm.kpi_sale_unit_states (
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  unit_id uuid NOT NULL,
  active_sale_id uuid,
  last_effective_at timestamptz,
  state_version bigint NOT NULL DEFAULT 0 CHECK(state_version>=0),
  PRIMARY KEY(workspace_id,unit_id),
  UNIQUE(workspace_id,active_sale_id),
  FOREIGN KEY(workspace_id,unit_id) REFERENCES crm.kpi_sale_unit_identities(workspace_id,id),
  FOREIGN KEY(workspace_id,unit_id,active_sale_id) REFERENCES crm.kpi_verified_sales(workspace_id,unit_id,id)
);
CREATE FUNCTION crm.kpi_sales_init_unit_state() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  INSERT INTO crm.kpi_sale_unit_states(workspace_id,unit_id) VALUES(NEW.workspace_id,NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER kpi_sales_init_unit_state AFTER INSERT ON crm.kpi_sale_unit_identities
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_init_unit_state();

CREATE FUNCTION crm.kpi_sales_validate_event() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
DECLARE
  sale crm.kpi_verified_sales%ROWTYPE;
  prior crm.kpi_verified_sale_events%ROWTYPE;
  state crm.kpi_sale_unit_states%ROWTYPE;
BEGIN
  NEW.recorded_at:=date_trunc('milliseconds',clock_timestamp());
  PERFORM crm.kpi_sales_assert_authorized(NEW.workspace_id,NEW.actor_id,'recorder');
  PERFORM crm.kpi_sales_assert_authorized(NEW.workspace_id,NEW.verifier_id,'verifier');
  SELECT * INTO STRICT sale FROM crm.kpi_verified_sales
    WHERE workspace_id=NEW.workspace_id AND id=NEW.sale_id;
  SELECT * INTO STRICT state FROM crm.kpi_sale_unit_states
    WHERE workspace_id=NEW.workspace_id AND unit_id=sale.unit_id FOR UPDATE;
  SELECT * INTO prior FROM crm.kpi_verified_sale_events
    WHERE workspace_id=NEW.workspace_id AND sale_id=NEW.sale_id ORDER BY sequence DESC LIMIT 1;
  IF NEW.type='booking' THEN
    IF NEW.sequence<>1 OR prior.id IS NOT NULL OR state.active_sale_id IS NOT NULL
       OR (state.last_effective_at IS NOT NULL AND NEW.effective_at<state.last_effective_at)
       OR NEW.effective_at IS DISTINCT FROM sale.booked_effective_at
       OR NEW.actor_id IS DISTINCT FROM sale.recorded_by OR NEW.verifier_id IS DISTINCT FROM sale.verified_by THEN
      RAISE EXCEPTION 'Booking already exists, unit is active, chronology invalid, or header disagrees' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM crm.users u WHERE u.workspace_id=sale.workspace_id AND u.id=sale.credited_agent_id
      AND u.role_key IN ('sales_agent','sales_manager','project_manager')) THEN
      RAISE EXCEPTION 'Credit must be explicit verified sales personnel' USING ERRCODE='23514';
    END IF;
  ELSE
    IF prior.id IS NULL OR prior.type='void' OR NEW.sequence<>prior.sequence+1
       OR state.active_sale_id IS DISTINCT FROM sale.id
       OR NEW.effective_at<prior.effective_at OR NEW.verified_at<prior.verified_at OR NEW.recorded_at<prior.recorded_at THEN
      RAISE EXCEPTION 'Sale is inactive or event sequence/chronology is invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  UPDATE crm.kpi_sale_unit_states SET
    active_sale_id=CASE WHEN NEW.type='void' THEN NULL ELSE sale.id END,
    last_effective_at=NEW.effective_at,state_version=state_version+1
    WHERE workspace_id=sale.workspace_id AND unit_id=sale.unit_id;
  RETURN NEW;
END $$;
CREATE TRIGGER kpi_sales_validate_event BEFORE INSERT ON crm.kpi_verified_sale_events
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_validate_event();

-- A header cannot survive commit without exactly one first booking event.
CREATE FUNCTION crm.kpi_sales_require_booking() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM crm.kpi_verified_sale_events e WHERE e.workspace_id=NEW.workspace_id AND e.sale_id=NEW.id AND e.sequence=1 AND e.type='booking') THEN
    RAISE EXCEPTION 'Cannot commit sale without verified booking event' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER kpi_sales_require_booking AFTER INSERT ON crm.kpi_verified_sales
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_require_booking();

-- Coverage certificates represent completion of source reconciliation, not
-- a declaration inferred from an empty table. Incomplete certificates are
-- explicit negative attestations; reader must fail closed on overlapping gaps.
CREATE TABLE crm.kpi_sales_coverage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  start_utc timestamptz NOT NULL,
  end_utc_exclusive timestamptz NOT NULL,
  complete boolean NOT NULL,
  recorded_by uuid NOT NULL,
  verified_by uuid NOT NULL,
  verified_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  provenance_ref text NOT NULL CHECK(length(trim(provenance_ref)) BETWEEN 1 AND 250),
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,recorded_by) REFERENCES crm.users(workspace_id,id),
  FOREIGN KEY(workspace_id,verified_by) REFERENCES crm.users(workspace_id,id),
  CHECK(recorded_by<>verified_by),
  CHECK(isfinite(start_utc) AND isfinite(end_utc_exclusive) AND isfinite(verified_at) AND isfinite(recorded_at)),
  CHECK(start_utc=date_trunc('milliseconds',start_utc) AND end_utc_exclusive=date_trunc('milliseconds',end_utc_exclusive) AND verified_at=date_trunc('milliseconds',verified_at) AND recorded_at=date_trunc('milliseconds',recorded_at)),
  CHECK(start_utc<end_utc_exclusive AND end_utc_exclusive<=verified_at AND verified_at<=recorded_at)
);
CREATE INDEX kpi_sales_coverage_period ON crm.kpi_sales_coverage(workspace_id,start_utc,end_utc_exclusive,recorded_at);
CREATE FUNCTION crm.kpi_sales_validate_coverage() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  NEW.recorded_at:=date_trunc('milliseconds',clock_timestamp());
  PERFORM crm.kpi_sales_assert_authorized(NEW.workspace_id,NEW.recorded_by,'recorder');
  PERFORM crm.kpi_sales_assert_authorized(NEW.workspace_id,NEW.verified_by,'verifier');
  RETURN NEW;
END $$;
CREATE TRIGGER kpi_sales_validate_coverage BEFORE INSERT ON crm.kpi_sales_coverage
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_validate_coverage();

CREATE FUNCTION crm.kpi_sales_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  RAISE EXCEPTION 'Verified sales identity/header/history is append-only' USING ERRCODE='42501';
END $$;
CREATE TRIGGER kpi_sales_mapping_immutable BEFORE UPDATE OR DELETE ON crm.kpi_sale_unit_identities
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_header_immutable BEFORE UPDATE OR DELETE ON crm.kpi_verified_sales
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_event_immutable BEFORE UPDATE OR DELETE ON crm.kpi_verified_sale_events
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_coverage_immutable BEFORE UPDATE OR DELETE ON crm.kpi_sales_coverage
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_grant_no_delete BEFORE DELETE ON crm.kpi_sales_admin_grants
  FOR EACH ROW EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_mapping_no_truncate BEFORE TRUNCATE ON crm.kpi_sale_unit_identities
  FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_header_no_truncate BEFORE TRUNCATE ON crm.kpi_verified_sales
  FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_event_no_truncate BEFORE TRUNCATE ON crm.kpi_verified_sale_events
  FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_coverage_no_truncate BEFORE TRUNCATE ON crm.kpi_sales_coverage
  FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_grant_no_truncate BEFORE TRUNCATE ON crm.kpi_sales_admin_grants
  FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_immutable();
CREATE TRIGGER kpi_sales_state_no_truncate BEFORE TRUNCATE ON crm.kpi_sale_unit_states
  FOR EACH STATEMENT EXECUTE FUNCTION crm.kpi_sales_immutable();

-- Atomic writer contracts for future reviewed sales-administration integration.
-- INVOKER security; no app/service role grant at this stage. Idempotency keys
-- are unique per tenant; a concurrent same-key collision fails atomically,
-- then a subsequent exact replay returns the existing ID. Key/payload changes
-- are rejected. No inventory state is touched.
CREATE FUNCTION crm.kpi_record_verified_sale(
  p_workspace uuid,p_unit uuid,p_lead uuid,p_customer uuid,p_credited_agent uuid,p_credited_team uuid,
  p_recorded_by uuid,p_verified_by uuid,p_booked_effective_at timestamptz,p_verified_at timestamptz,p_amount_pkr numeric,
  p_credit_provenance_ref text,p_provenance_ref text,p_idempotency_key text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
DECLARE
  e crm.kpi_verified_sale_events%ROWTYPE;
  s crm.kpi_verified_sales%ROWTYPE;
  sale_id_new uuid;
BEGIN
  PERFORM crm.kpi_sales_assert_authorized(p_workspace,p_recorded_by,'recorder');
  PERFORM crm.kpi_sales_assert_authorized(p_workspace,p_verified_by,'verifier');
  IF p_amount_pkr IS NULL OR p_amount_pkr<=0 OR p_amount_pkr>99999999999999.99 OR scale(p_amount_pkr)>2 THEN
    RAISE EXCEPTION 'Exact positive agreed PKR amount required' USING ERRCODE='23514';
  END IF;
  -- Lock the dedicated unit guard before reserving/looking up the event key.
  PERFORM 1 FROM crm.kpi_sale_unit_states WHERE workspace_id=p_workspace AND unit_id=p_unit FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No verified unit mapping' USING ERRCODE='23503'; END IF;
  SELECT * INTO e FROM crm.kpi_verified_sale_events WHERE workspace_id=p_workspace AND idempotency_key=p_idempotency_key;
  IF FOUND THEN
    SELECT * INTO STRICT s FROM crm.kpi_verified_sales WHERE workspace_id=p_workspace AND id=e.sale_id;
    IF (e.sequence,e.type,e.effective_at,e.verified_at,e.actor_id,e.verifier_id,e.amount_pkr,e.provenance_ref,
          s.unit_id,s.lead_id,s.customer_id,s.credited_agent_id,s.credited_team_id,s.credit_provenance_ref)
       IS DISTINCT FROM
       (1,'booking',p_booked_effective_at,p_verified_at,p_recorded_by,p_verified_by,p_amount_pkr,p_provenance_ref,
         p_unit,p_lead,p_customer,p_credited_agent,p_credited_team,p_credit_provenance_ref) THEN
      RAISE EXCEPTION 'Sales idempotency key reused with changed payload' USING ERRCODE='23505';
    END IF;
    RETURN e.sale_id;
  END IF;
  INSERT INTO crm.kpi_verified_sales(workspace_id,unit_id,lead_id,customer_id,credited_agent_id,credited_team_id,
    booked_effective_at,recorded_by,verified_by,credit_provenance_ref)
  VALUES(p_workspace,p_unit,p_lead,p_customer,p_credited_agent,p_credited_team,p_booked_effective_at,
    p_recorded_by,p_verified_by,p_credit_provenance_ref) RETURNING id INTO sale_id_new;
  INSERT INTO crm.kpi_verified_sale_events(workspace_id,sale_id,sequence,type,effective_at,verified_at,
    actor_id,verifier_id,amount_pkr,provenance_ref,idempotency_key)
  VALUES(p_workspace,sale_id_new,1,'booking',p_booked_effective_at,p_verified_at,
    p_recorded_by,p_verified_by,p_amount_pkr,p_provenance_ref,p_idempotency_key);
  RETURN sale_id_new;
END $$;

CREATE FUNCTION crm.kpi_record_verified_sale_event(
  p_workspace uuid,p_sale uuid,p_type text,p_effective_at timestamptz,p_verified_at timestamptz,
  p_actor uuid,p_verifier uuid,p_amount_pkr numeric,p_provenance_ref text,p_idempotency_key text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
DECLARE
  e crm.kpi_verified_sale_events%ROWTYPE;
  s crm.kpi_verified_sales%ROWTYPE;
  seq integer;
  event_id_new uuid;
BEGIN
  IF p_type NOT IN ('amend','void') OR p_type IS NULL THEN
    RAISE EXCEPTION 'Only amend or void are accepted' USING ERRCODE='23514';
  END IF;
  PERFORM crm.kpi_sales_assert_authorized(p_workspace,p_actor,'recorder');
  PERFORM crm.kpi_sales_assert_authorized(p_workspace,p_verifier,'verifier');
  IF (p_type='void' AND p_amount_pkr IS NOT NULL) OR
      (p_type='amend' AND (p_amount_pkr IS NULL OR p_amount_pkr<=0 OR p_amount_pkr>99999999999999.99 OR scale(p_amount_pkr)>2)) THEN
    RAISE EXCEPTION 'Exact positive agreed PKR or null for void required' USING ERRCODE='23514';
  END IF;
  SELECT * INTO STRICT s FROM crm.kpi_verified_sales WHERE workspace_id=p_workspace AND id=p_sale;
  PERFORM 1 FROM crm.kpi_sale_unit_states WHERE workspace_id=p_workspace AND unit_id=s.unit_id FOR UPDATE;
  SELECT * INTO e FROM crm.kpi_verified_sale_events WHERE workspace_id=p_workspace AND idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF (e.sale_id,e.type,e.effective_at,e.verified_at,e.actor_id,e.verifier_id,e.amount_pkr,e.provenance_ref)
       IS DISTINCT FROM (p_sale,p_type,p_effective_at,p_verified_at,p_actor,p_verifier,p_amount_pkr,p_provenance_ref) THEN
      RAISE EXCEPTION 'Sales idempotency key reused with changed payload' USING ERRCODE='23505';
    END IF;
    RETURN e.id;
  END IF;
  SELECT max(sequence)+1 INTO seq FROM crm.kpi_verified_sale_events WHERE workspace_id=p_workspace AND sale_id=p_sale;
  INSERT INTO crm.kpi_verified_sale_events(workspace_id,sale_id,sequence,type,effective_at,verified_at,
    actor_id,verifier_id,amount_pkr,provenance_ref,idempotency_key)
  VALUES(p_workspace,p_sale,seq,p_type,p_effective_at,p_verified_at,p_actor,p_verifier,
    p_amount_pkr,p_provenance_ref,p_idempotency_key) RETURNING id INTO event_id_new;
  RETURN event_id_new;
END $$;

REVOKE ALL ON TABLE crm.kpi_sales_admin_grants,crm.kpi_sale_unit_identities,crm.kpi_verified_sales,
  crm.kpi_verified_sale_events,crm.kpi_sale_unit_states,crm.kpi_sales_coverage FROM PUBLIC;
REVOKE ALL ON FUNCTION crm.kpi_sales_validate_grant(),crm.kpi_sales_assert_authorized(uuid,uuid,text),
  crm.kpi_sales_register_unit_check(),crm.kpi_sales_init_unit_state(),crm.kpi_sales_validate_event(),
  crm.kpi_sales_require_booking(),crm.kpi_sales_validate_coverage(),crm.kpi_sales_immutable(),
  crm.kpi_record_verified_sale(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,text),
  crm.kpi_record_verified_sale_event(uuid,uuid,text,timestamptz,timestamptz,uuid,uuid,numeric,text,text)
  FROM PUBLIC;
COMMIT;
