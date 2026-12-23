-- Migration 057: attendance-accounting integrity
--
-- This migration is deliberately additive. Device punches stay immutable and
-- existing approved leave/overtime records remain usable by the legacy UI.
-- New structures make correction revisions, post-close adjustments, leave
-- charge evidence and paid overtime explicit.

-- ---------------------------------------------------------------------------
-- Corrections are append-only revisions. A field action says whether this
-- revision changes that field; the effective value is resolved by replaying
-- the ordered revision history in the application.
ALTER TABLE crm.hr_corrections
  ADD COLUMN IF NOT EXISTS revision_number integer,
  ADD COLUMN IF NOT EXISTS supersedes_correction_id uuid,
  ADD COLUMN IF NOT EXISTS check_in_action text,
  ADD COLUMN IF NOT EXISTS check_out_action text;

WITH numbered AS (
  SELECT id, row_number() OVER (
    PARTITION BY workspace_id, employee_id, work_date
    ORDER BY created_at ASC, id ASC
  ) AS revision_number
  FROM crm.hr_corrections
)
UPDATE crm.hr_corrections correction
SET revision_number = numbered.revision_number
FROM numbered
WHERE correction.id = numbered.id
  AND (correction.revision_number IS NULL OR correction.revision_number <> numbered.revision_number);

UPDATE crm.hr_corrections
SET check_in_action = CASE WHEN check_in IS NULL THEN 'unchanged' ELSE 'set' END
WHERE check_in_action IS NULL;

UPDATE crm.hr_corrections
SET check_out_action = CASE WHEN check_out IS NULL THEN 'unchanged' ELSE 'set' END
WHERE check_out_action IS NULL;

ALTER TABLE crm.hr_corrections
  ALTER COLUMN revision_number SET DEFAULT 1,
  ALTER COLUMN revision_number SET NOT NULL,
  ALTER COLUMN check_in_action SET DEFAULT 'unchanged',
  ALTER COLUMN check_in_action SET NOT NULL,
  ALTER COLUMN check_out_action SET DEFAULT 'unchanged',
  ALTER COLUMN check_out_action SET NOT NULL;

ALTER TABLE crm.hr_corrections DROP CONSTRAINT IF EXISTS hr_corrections_revision_positive;
ALTER TABLE crm.hr_corrections
  ADD CONSTRAINT hr_corrections_revision_positive CHECK (revision_number >= 1);
ALTER TABLE crm.hr_corrections DROP CONSTRAINT IF EXISTS hr_corrections_check_in_action_valid;
ALTER TABLE crm.hr_corrections
  ADD CONSTRAINT hr_corrections_check_in_action_valid CHECK (check_in_action IN ('set', 'clear', 'unchanged'));
ALTER TABLE crm.hr_corrections DROP CONSTRAINT IF EXISTS hr_corrections_check_out_action_valid;
ALTER TABLE crm.hr_corrections
  ADD CONSTRAINT hr_corrections_check_out_action_valid CHECK (check_out_action IN ('set', 'clear', 'unchanged'));
-- Migration 049 required a timestamp in at least one field. Revisions may
-- instead clear a prior override, so replace that legacy rule with the
-- field-action contract used by the append-only history.
ALTER TABLE crm.hr_corrections DROP CONSTRAINT IF EXISTS hr_corrections_check;
ALTER TABLE crm.hr_corrections DROP CONSTRAINT IF EXISTS hr_corrections_revision_action_check;
ALTER TABLE crm.hr_corrections
  ADD CONSTRAINT hr_corrections_revision_action_check CHECK (
    (check_in_action = 'set') = (check_in IS NOT NULL)
    AND (check_out_action = 'set') = (check_out IS NOT NULL)
    AND (check_in_action <> 'unchanged' OR check_out_action <> 'unchanged')
  );
ALTER TABLE crm.hr_corrections DROP CONSTRAINT IF EXISTS hr_corrections_supersedes_correction_fkey;
ALTER TABLE crm.hr_corrections
  ADD CONSTRAINT hr_corrections_supersedes_correction_fkey
  FOREIGN KEY (supersedes_correction_id) REFERENCES crm.hr_corrections(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_corrections_revision
  ON crm.hr_corrections (workspace_id, employee_id, work_date, revision_number);
CREATE INDEX IF NOT EXISTS idx_hr_corrections_supersedes
  ON crm.hr_corrections (workspace_id, supersedes_correction_id)
  WHERE supersedes_correction_id IS NOT NULL;

CREATE OR REPLACE FUNCTION crm.guard_hr_correction_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Attendance correction history cannot be deleted';
  END IF;
  RAISE EXCEPTION 'Attendance correction history is append-only; record a new revision instead';
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_hr_correction_history ON crm.hr_corrections;
CREATE TRIGGER trg_guard_hr_correction_history
  BEFORE UPDATE OR DELETE ON crm.hr_corrections
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_correction_history();

-- ---------------------------------------------------------------------------
-- Leave policy is intentionally nullable until management approves the local
-- policy. Until then application responses carry the explicit
-- `legacy_calendar` label rather than inventing working-day treatment.
CREATE TABLE IF NOT EXISTS crm.hr_leave_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  charge_basis text CHECK (charge_basis IN ('calendar', 'working')),
  weekly_off_chargeable boolean,
  holiday_chargeable boolean,
  half_day_units numeric(4,2) CHECK (half_day_units IS NULL OR (half_day_units > 0 AND half_day_units <= 1)),
  configured_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  configured_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (charge_basis IS NULL AND weekly_off_chargeable IS NULL AND holiday_chargeable IS NULL)
    OR (charge_basis IS NOT NULL AND weekly_off_chargeable IS NOT NULL AND holiday_chargeable IS NOT NULL)
  )
);

ALTER TABLE crm.hr_leaves
  ADD COLUMN IF NOT EXISTS override_reason text,
  ADD COLUMN IF NOT EXISTS override_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS override_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancellation_reason text,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

CREATE TABLE IF NOT EXISTS crm.hr_leave_day_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  leave_id uuid NOT NULL REFERENCES crm.hr_leaves(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE RESTRICT,
  charge_date date NOT NULL,
  charge_units numeric(4,2) NOT NULL CHECK (charge_units > 0 AND charge_units <= 1),
  calculation_basis text NOT NULL CHECK (calculation_basis IN ('legacy_calendar', 'calendar', 'working')),
  policy_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  voided_at timestamptz,
  void_reason text,
  UNIQUE (workspace_id, leave_id, charge_date)
);
CREATE INDEX IF NOT EXISTS idx_hr_leave_day_charges_employee_date
  ON crm.hr_leave_day_charges (workspace_id, employee_id, charge_date)
  WHERE voided_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_hr_leave_day_charges_leave
  ON crm.hr_leave_day_charges (workspace_id, leave_id, charge_date);

CREATE OR REPLACE FUNCTION crm.guard_hr_leave_day_charge()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Leave charge evidence cannot be deleted';
  END IF;
  IF OLD.voided_at IS NOT NULL
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.leave_id IS DISTINCT FROM OLD.leave_id
    OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
    OR NEW.charge_date IS DISTINCT FROM OLD.charge_date
    OR NEW.charge_units IS DISTINCT FROM OLD.charge_units
    OR NEW.calculation_basis IS DISTINCT FROM OLD.calculation_basis
    OR NEW.policy_snapshot IS DISTINCT FROM OLD.policy_snapshot
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.voided_at IS NULL
    OR NEW.voided_by IS NULL
    OR COALESCE(btrim(NEW.void_reason), '') = '' THEN
    RAISE EXCEPTION 'Leave charge evidence may only be voided with an accountable reason';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_hr_leave_day_charge ON crm.hr_leave_day_charges;
CREATE TRIGGER trg_guard_hr_leave_day_charge
  BEFORE UPDATE OR DELETE ON crm.hr_leave_day_charges
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_leave_day_charge();

-- ---------------------------------------------------------------------------
-- A finalized period is never rewritten. A late attendance/leave/overtime
-- finding becomes an immutable request that Payroll can approve, reject and
-- later apply to an explicitly selected draft period.
CREATE TABLE IF NOT EXISTS crm.hr_payroll_adjustment_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE RESTRICT,
  work_date date NOT NULL,
  adjustment_type text NOT NULL CHECK (adjustment_type IN ('attendance_correction', 'leave_change', 'overtime_change')),
  request_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
  source_payroll_period_id uuid REFERENCES crm.hr_payroll_periods(id) ON DELETE RESTRICT,
  source_correction_id uuid REFERENCES crm.hr_corrections(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'applied', 'cancelled')),
  requested_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note text,
  applied_payroll_period_id uuid REFERENCES crm.hr_payroll_periods(id) ON DELETE RESTRICT,
  applied_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hr_payroll_adjustment_requests_queue
  ON crm.hr_payroll_adjustment_requests (workspace_id, status, requested_at);
CREATE INDEX IF NOT EXISTS idx_hr_payroll_adjustment_requests_employee_date
  ON crm.hr_payroll_adjustment_requests (workspace_id, employee_id, work_date);

CREATE OR REPLACE FUNCTION crm.guard_hr_payroll_adjustment_request()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Payroll adjustment requests cannot be deleted';
  END IF;
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
    OR NEW.work_date IS DISTINCT FROM OLD.work_date
    OR NEW.adjustment_type IS DISTINCT FROM OLD.adjustment_type
    OR NEW.request_payload IS DISTINCT FROM OLD.request_payload
    OR NEW.reason IS DISTINCT FROM OLD.reason
    OR NEW.source_payroll_period_id IS DISTINCT FROM OLD.source_payroll_period_id
    OR NEW.source_correction_id IS DISTINCT FROM OLD.source_correction_id
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Payroll adjustment request facts are immutable';
  END IF;
  IF OLD.status = 'pending' THEN
    IF NEW.status NOT IN ('approved', 'rejected', 'cancelled') OR NEW.reviewed_at IS NULL THEN
      RAISE EXCEPTION 'A pending payroll adjustment request requires one final review decision';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'approved' THEN
    IF NEW.status <> 'applied' OR NEW.applied_at IS NULL OR NEW.applied_by IS NULL OR NEW.applied_payroll_period_id IS NULL THEN
      RAISE EXCEPTION 'An approved payroll adjustment request may only be applied to a documented payroll period';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A decided payroll adjustment request is immutable';
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_hr_payroll_adjustment_request ON crm.hr_payroll_adjustment_requests;
CREATE TRIGGER trg_guard_hr_payroll_adjustment_request
  BEFORE UPDATE OR DELETE ON crm.hr_payroll_adjustment_requests
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_payroll_adjustment_request();

-- ---------------------------------------------------------------------------
-- Overtime stays an attendance candidate/request until Payroll finalizes one
-- allocation. The unique overtime reference makes a second payment path
-- impossible even if a later draft is recomputed.
ALTER TABLE crm.hr_overtime
  ADD COLUMN IF NOT EXISTS candidate_minutes integer,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz;

CREATE TABLE IF NOT EXISTS crm.hr_overtime_payroll_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  overtime_id uuid NOT NULL REFERENCES crm.hr_overtime(id) ON DELETE RESTRICT,
  payroll_period_id uuid NOT NULL REFERENCES crm.hr_payroll_periods(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE RESTRICT,
  allocated_minutes integer NOT NULL CHECK (allocated_minutes > 0 AND allocated_minutes <= 1440),
  allocated_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (allocated_amount >= 0),
  allocated_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  allocated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (overtime_id)
);
CREATE INDEX IF NOT EXISTS idx_hr_overtime_payroll_allocations_period
  ON crm.hr_overtime_payroll_allocations (workspace_id, payroll_period_id, employee_id);

CREATE OR REPLACE FUNCTION crm.guard_hr_overtime_payroll_allocation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  linkage record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Overtime payroll allocations are immutable';
  END IF;
  SELECT
    overtime.workspace_id AS overtime_workspace_id,
    overtime.employee_id AS overtime_employee_id,
    overtime.work_date AS overtime_work_date,
    overtime.status AS overtime_status,
    period.workspace_id AS period_workspace_id,
    period.period_year,
    period.period_month,
    period.status AS period_status
  INTO linkage
  FROM crm.hr_overtime overtime
  JOIN crm.hr_payroll_periods period ON period.id = NEW.payroll_period_id
  WHERE overtime.id = NEW.overtime_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Overtime allocation must match its workspace, employee, and finalized payroll month';
  END IF;
  IF linkage.overtime_workspace_id IS DISTINCT FROM NEW.workspace_id
    OR linkage.overtime_employee_id IS DISTINCT FROM NEW.employee_id
    OR linkage.overtime_status <> 'approved'
    OR linkage.period_workspace_id IS DISTINCT FROM NEW.workspace_id
    OR linkage.period_status <> 'finalized'
    OR linkage.period_year <> EXTRACT(YEAR FROM linkage.overtime_work_date)::integer
    OR linkage.period_month <> EXTRACT(MONTH FROM linkage.overtime_work_date)::integer THEN
    RAISE EXCEPTION 'Overtime allocation must match its workspace, employee, and finalized payroll month';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_hr_overtime_payroll_allocation ON crm.hr_overtime_payroll_allocations;
CREATE TRIGGER trg_guard_hr_overtime_payroll_allocation
  BEFORE INSERT OR UPDATE OR DELETE ON crm.hr_overtime_payroll_allocations
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_overtime_payroll_allocation();

CREATE OR REPLACE FUNCTION crm.guard_hr_overtime_paid_state()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'paid' THEN
    RAISE EXCEPTION 'Paid overtime cannot be changed';
  END IF;
  IF NEW.status <> 'paid' AND EXISTS (
    SELECT 1
    FROM crm.hr_payroll_periods period
    WHERE period.workspace_id = NEW.workspace_id
      AND period.status = 'finalized'
      AND period.period_year = EXTRACT(YEAR FROM NEW.work_date)::integer
      AND period.period_month = EXTRACT(MONTH FROM NEW.work_date)::integer
  ) THEN
    RAISE EXCEPTION 'Overtime source cannot be created or changed after its payroll period is finalized';
  END IF;
  IF NEW.status = 'paid' AND NOT EXISTS (
    SELECT 1
    FROM crm.hr_overtime_payroll_allocations allocation
    JOIN crm.hr_payroll_periods period ON period.id = allocation.payroll_period_id
    WHERE allocation.overtime_id = NEW.id
      AND allocation.workspace_id = NEW.workspace_id
      AND allocation.employee_id = NEW.employee_id
      AND period.workspace_id = NEW.workspace_id
      AND period.status = 'finalized'
      AND period.period_year = EXTRACT(YEAR FROM NEW.work_date)::integer
      AND period.period_month = EXTRACT(MONTH FROM NEW.work_date)::integer
  ) THEN
    RAISE EXCEPTION 'Paid overtime requires one matching finalized payroll allocation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_hr_overtime_paid_state ON crm.hr_overtime;
CREATE TRIGGER trg_guard_hr_overtime_paid_state
  BEFORE INSERT OR UPDATE ON crm.hr_overtime
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_overtime_paid_state();
