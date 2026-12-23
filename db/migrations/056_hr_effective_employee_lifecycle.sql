-- Effective-dated employment lifecycle.
--
-- hr_employees remains the stable person and CRM-link identity. The tables
-- below are the authoritative source for employment, job/shift, biometric PIN
-- and salary values on a selected date. Existing rows are retained as clearly
-- marked legacy baselines because the former schema did not record historical
-- changes or trustworthy separation dates.

ALTER TABLE crm.hr_employees
  ADD COLUMN IF NOT EXISTS lifecycle_history_state text NOT NULL DEFAULT 'legacy_inferred'
  CHECK (lifecycle_history_state IN ('verified', 'legacy_inferred'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_shifts_workspace_identity
  ON crm.hr_shifts (workspace_id, id);

-- Composite tenant identity is needed by the history tables' foreign keys.
-- `hr_employees.id` is globally unique, but PostgreSQL requires the exact
-- referenced column list to be backed by a unique key.
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_employees_workspace_identity
  ON crm.hr_employees (workspace_id, id);

CREATE TABLE IF NOT EXISTS crm.hr_employment_episodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  episode_number integer NOT NULL CHECK (episode_number > 0),
  started_on date NOT NULL,
  ended_on date,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Separated', 'Legacy inactive')),
  separation_reason text,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'legacy_inferred')),
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, employee_id, id),
  UNIQUE (workspace_id, employee_id, episode_number),
  UNIQUE (workspace_id, employee_id, started_on),
  FOREIGN KEY (workspace_id, employee_id)
    REFERENCES crm.hr_employees(workspace_id, id) ON DELETE RESTRICT,
  CHECK (ended_on IS NULL OR ended_on >= started_on),
  CHECK (
    (status = 'Active' AND ended_on IS NULL)
    OR (status = 'Separated' AND ended_on IS NOT NULL)
    OR (status = 'Legacy inactive' AND ended_on IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_hr_employment_episodes_employee_dates
  ON crm.hr_employment_episodes (workspace_id, employee_id, started_on, ended_on);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_employment_episodes_one_open
  ON crm.hr_employment_episodes (workspace_id, employee_id)
  WHERE status = 'Active';

CREATE TABLE IF NOT EXISTS crm.hr_employee_job_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  employment_episode_id uuid NOT NULL,
  effective_from date NOT NULL,
  effective_to date,
  department text,
  designation text,
  shift_id uuid,
  weekly_off_days integer[] NOT NULL DEFAULT '{0}' CHECK (weekly_off_days <@ ARRAY[0,1,2,3,4,5,6]),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'legacy_inferred')),
  change_reason text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, employee_id, employment_episode_id, effective_from),
  FOREIGN KEY (workspace_id, employee_id, employment_episode_id)
    REFERENCES crm.hr_employment_episodes(workspace_id, employee_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, shift_id)
    REFERENCES crm.hr_shifts(workspace_id, id) ON DELETE RESTRICT,
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX IF NOT EXISTS idx_hr_employee_job_history_dates
  ON crm.hr_employee_job_history (workspace_id, employee_id, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS crm.hr_employee_pin_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  employment_episode_id uuid NOT NULL,
  device_pin text CHECK (device_pin IS NULL OR device_pin ~ '^[0-9A-Za-z]{1,24}$'),
  effective_from date NOT NULL,
  effective_to date,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'legacy_inferred')),
  change_reason text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, employee_id, employment_episode_id, effective_from),
  FOREIGN KEY (workspace_id, employee_id, employment_episode_id)
    REFERENCES crm.hr_employment_episodes(workspace_id, employee_id, id) ON DELETE RESTRICT,
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX IF NOT EXISTS idx_hr_employee_pin_history_dates
  ON crm.hr_employee_pin_history (workspace_id, employee_id, effective_from, effective_to);
CREATE INDEX IF NOT EXISTS idx_hr_employee_pin_history_pin_dates
  ON crm.hr_employee_pin_history (workspace_id, device_pin, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS crm.hr_employee_compensation_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  employment_episode_id uuid NOT NULL,
  monthly_basic_salary numeric(12,2) NOT NULL CHECK (monthly_basic_salary >= 0),
  effective_from date NOT NULL,
  effective_to date,
  approval_status text NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'legacy_inferred')),
  requested_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_note text,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, employee_id, employment_episode_id, effective_from, approval_status),
  FOREIGN KEY (workspace_id, employee_id, employment_episode_id)
    REFERENCES crm.hr_employment_episodes(workspace_id, employee_id, id) ON DELETE RESTRICT,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (
    (approval_status = 'pending' AND reviewed_at IS NULL)
    OR (approval_status IN ('approved', 'rejected', 'cancelled') AND reviewed_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_employee_compensation_open_effective
  ON crm.hr_employee_compensation_history (workspace_id, employee_id, effective_from)
  WHERE approval_status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS idx_hr_employee_compensation_dates
  ON crm.hr_employee_compensation_history (workspace_id, employee_id, effective_from, effective_to)
  WHERE approval_status = 'approved';
CREATE INDEX IF NOT EXISTS idx_hr_employee_compensation_pending
  ON crm.hr_employee_compensation_history (workspace_id, requested_at)
  WHERE approval_status = 'pending';

-- Backfill before enabling guards. An old inactive record remains explicitly
-- unverified rather than receiving a fabricated separation date.
INSERT INTO crm.hr_employment_episodes (
  workspace_id, employee_id, episode_number, started_on, ended_on, status,
  source, created_by, created_at, updated_at
)
SELECT
  employee.workspace_id,
  employee.id,
  1,
  COALESCE(employee.joined_on, employee.created_at::date, CURRENT_DATE),
  NULL,
  CASE WHEN employee.status = 'Inactive' THEN 'Legacy inactive' ELSE 'Active' END,
  'legacy_inferred',
  employee.created_by,
  employee.created_at,
  employee.updated_at
FROM crm.hr_employees employee
WHERE NOT EXISTS (
  SELECT 1
  FROM crm.hr_employment_episodes existing_episode
  WHERE existing_episode.workspace_id = employee.workspace_id
    AND existing_episode.employee_id = employee.id
    AND existing_episode.episode_number = 1
)
ON CONFLICT (workspace_id, employee_id, episode_number) DO NOTHING;

INSERT INTO crm.hr_employee_job_history (
  workspace_id, employee_id, employment_episode_id, effective_from,
  effective_to, department, designation, shift_id, weekly_off_days,
  source, change_reason, created_by, created_at
)
SELECT
  employee.workspace_id,
  employee.id,
  episode.id,
  episode.started_on,
  NULL,
  employee.department,
  employee.designation,
  employee.shift_id,
  employee.weekly_off_days,
  'legacy_inferred',
  'Baseline inferred from the pre-effective-history employee record.',
  employee.created_by,
  employee.created_at
FROM crm.hr_employees employee
JOIN crm.hr_employment_episodes episode
  ON episode.workspace_id = employee.workspace_id
  AND episode.employee_id = employee.id
  AND episode.episode_number = 1
WHERE NOT EXISTS (
  SELECT 1
  FROM crm.hr_employee_job_history existing_history
  WHERE existing_history.workspace_id = employee.workspace_id
    AND existing_history.employee_id = employee.id
    AND existing_history.employment_episode_id = episode.id
    AND existing_history.effective_from = episode.started_on
)
ON CONFLICT (workspace_id, employee_id, employment_episode_id, effective_from) DO NOTHING;

INSERT INTO crm.hr_employee_pin_history (
  workspace_id, employee_id, employment_episode_id, device_pin,
  effective_from, effective_to, source, change_reason, created_by, created_at
)
SELECT
  employee.workspace_id,
  employee.id,
  episode.id,
  employee.device_pin,
  episode.started_on,
  NULL,
  'legacy_inferred',
  'Baseline inferred from the pre-effective-history employee record.',
  employee.created_by,
  employee.created_at
FROM crm.hr_employees employee
JOIN crm.hr_employment_episodes episode
  ON episode.workspace_id = employee.workspace_id
  AND episode.employee_id = employee.id
  AND episode.episode_number = 1
WHERE NOT EXISTS (
  SELECT 1
  FROM crm.hr_employee_pin_history existing_history
  WHERE existing_history.workspace_id = employee.workspace_id
    AND existing_history.employee_id = employee.id
    AND existing_history.employment_episode_id = episode.id
    AND existing_history.effective_from = episode.started_on
)
ON CONFLICT (workspace_id, employee_id, employment_episode_id, effective_from) DO NOTHING;

INSERT INTO crm.hr_employee_compensation_history (
  workspace_id, employee_id, employment_episode_id, monthly_basic_salary,
  effective_from, effective_to, approval_status, reason, source,
  requested_by, requested_at, reviewed_by, reviewed_at, review_note
)
SELECT
  employee.workspace_id,
  employee.id,
  episode.id,
  COALESCE(employee.basic_salary, 0),
  episode.started_on,
  NULL,
  'approved',
  'Baseline inferred from the pre-effective-history employee record.',
  'legacy_inferred',
  employee.created_by,
  employee.created_at,
  employee.created_by,
  employee.created_at,
  'Legacy baseline accepted for migration.'
FROM crm.hr_employees employee
JOIN crm.hr_employment_episodes episode
  ON episode.workspace_id = employee.workspace_id
  AND episode.employee_id = employee.id
  AND episode.episode_number = 1
WHERE NOT EXISTS (
  SELECT 1
  FROM crm.hr_employee_compensation_history existing_history
  WHERE existing_history.workspace_id = employee.workspace_id
    AND existing_history.employee_id = employee.id
    AND existing_history.employment_episode_id = episode.id
    AND existing_history.effective_from = episode.started_on
    AND existing_history.approval_status = 'approved'
)
ON CONFLICT DO NOTHING;

-- The old unique index forbids valid sequential reuse after a documented
-- change. It is replaced with range-aware guards below plus a lookup index.
DROP INDEX IF EXISTS crm.idx_hr_employees_workspace_pin;
CREATE INDEX IF NOT EXISTS idx_hr_employees_workspace_pin_lookup
  ON crm.hr_employees (workspace_id, device_pin)
  WHERE device_pin IS NOT NULL;

CREATE OR REPLACE FUNCTION crm.validate_hr_employment_episode_range()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status <> 'Legacy inactive' AND EXISTS (
    SELECT 1
    FROM crm.hr_employment_episodes other_episode
    WHERE other_episode.workspace_id = NEW.workspace_id
      AND other_episode.employee_id = NEW.employee_id
      AND other_episode.id IS DISTINCT FROM NEW.id
      AND other_episode.status <> 'Legacy inactive'
      AND other_episode.started_on <= COALESCE(NEW.ended_on, DATE '9999-12-31')
      AND NEW.started_on <= COALESCE(other_episode.ended_on, DATE '9999-12-31')
  ) THEN
    RAISE EXCEPTION 'Employment episodes cannot overlap';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'Separated' THEN
    RAISE EXCEPTION 'A separated employment episode cannot be changed or reopened';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_hr_employment_episode_range ON crm.hr_employment_episodes;
CREATE TRIGGER trg_validate_hr_employment_episode_range
  BEFORE INSERT OR UPDATE ON crm.hr_employment_episodes
  FOR EACH ROW EXECUTE FUNCTION crm.validate_hr_employment_episode_range();

CREATE OR REPLACE FUNCTION crm.validate_hr_employee_job_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  episode_row crm.hr_employment_episodes%ROWTYPE;
BEGIN
  SELECT * INTO episode_row
  FROM crm.hr_employment_episodes
  WHERE workspace_id = NEW.workspace_id AND id = NEW.employment_episode_id;
  IF NOT FOUND OR episode_row.employee_id <> NEW.employee_id THEN
    RAISE EXCEPTION 'Job history must belong to the selected employee employment episode';
  END IF;
  IF episode_row.status <> 'Legacy inactive' AND (
    NEW.effective_from < episode_row.started_on
    OR (episode_row.ended_on IS NOT NULL AND COALESCE(NEW.effective_to, DATE '9999-12-31') > episode_row.ended_on)
  ) THEN
    RAISE EXCEPTION 'Job history must stay within its employment episode';
  END IF;
  IF episode_row.status <> 'Legacy inactive' AND EXISTS (
    SELECT 1
    FROM crm.hr_employee_job_history other_row
    JOIN crm.hr_employment_episodes other_episode ON other_episode.id = other_row.employment_episode_id
    WHERE other_row.workspace_id = NEW.workspace_id
      AND other_row.employee_id = NEW.employee_id
      AND other_row.id IS DISTINCT FROM NEW.id
      AND other_episode.status <> 'Legacy inactive'
      AND other_row.effective_from <= COALESCE(NEW.effective_to, DATE '9999-12-31')
      AND NEW.effective_from <= COALESCE(other_row.effective_to, DATE '9999-12-31')
  ) THEN
    RAISE EXCEPTION 'Effective job records cannot overlap';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_hr_employee_job_history ON crm.hr_employee_job_history;
CREATE TRIGGER trg_validate_hr_employee_job_history
  BEFORE INSERT OR UPDATE ON crm.hr_employee_job_history
  FOR EACH ROW EXECUTE FUNCTION crm.validate_hr_employee_job_history();

CREATE OR REPLACE FUNCTION crm.validate_hr_employee_pin_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  episode_row crm.hr_employment_episodes%ROWTYPE;
BEGIN
  SELECT * INTO episode_row
  FROM crm.hr_employment_episodes
  WHERE workspace_id = NEW.workspace_id AND id = NEW.employment_episode_id;
  IF NOT FOUND OR episode_row.employee_id <> NEW.employee_id THEN
    RAISE EXCEPTION 'PIN history must belong to the selected employee employment episode';
  END IF;
  IF episode_row.status <> 'Legacy inactive' AND (
    NEW.effective_from < episode_row.started_on
    OR (episode_row.ended_on IS NOT NULL AND COALESCE(NEW.effective_to, DATE '9999-12-31') > episode_row.ended_on)
  ) THEN
    RAISE EXCEPTION 'PIN history must stay within its employment episode';
  END IF;
  IF episode_row.status <> 'Legacy inactive' AND EXISTS (
    SELECT 1
    FROM crm.hr_employee_pin_history other_row
    JOIN crm.hr_employment_episodes other_episode ON other_episode.id = other_row.employment_episode_id
    WHERE other_row.workspace_id = NEW.workspace_id
      AND other_row.employee_id = NEW.employee_id
      AND other_row.id IS DISTINCT FROM NEW.id
      AND other_episode.status <> 'Legacy inactive'
      AND other_row.effective_from <= COALESCE(NEW.effective_to, DATE '9999-12-31')
      AND NEW.effective_from <= COALESCE(other_row.effective_to, DATE '9999-12-31')
  ) THEN
    RAISE EXCEPTION 'Effective PIN records cannot overlap for one employee';
  END IF;
  IF NEW.device_pin IS NOT NULL AND episode_row.status <> 'Legacy inactive' AND EXISTS (
    SELECT 1
    FROM crm.hr_employee_pin_history other_row
    JOIN crm.hr_employment_episodes other_episode ON other_episode.id = other_row.employment_episode_id
    WHERE other_row.workspace_id = NEW.workspace_id
      AND other_row.employee_id <> NEW.employee_id
      AND other_row.device_pin = NEW.device_pin
      AND other_episode.status <> 'Legacy inactive'
      AND other_row.effective_from <= COALESCE(NEW.effective_to, DATE '9999-12-31')
      AND NEW.effective_from <= COALESCE(other_row.effective_to, DATE '9999-12-31')
  ) THEN
    RAISE EXCEPTION 'This biometric PIN is already effective for another employee on the selected date';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_hr_employee_pin_history ON crm.hr_employee_pin_history;
CREATE TRIGGER trg_validate_hr_employee_pin_history
  BEFORE INSERT OR UPDATE ON crm.hr_employee_pin_history
  FOR EACH ROW EXECUTE FUNCTION crm.validate_hr_employee_pin_history();

CREATE OR REPLACE FUNCTION crm.validate_hr_employee_compensation_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  episode_row crm.hr_employment_episodes%ROWTYPE;
BEGIN
  SELECT * INTO episode_row
  FROM crm.hr_employment_episodes
  WHERE workspace_id = NEW.workspace_id AND id = NEW.employment_episode_id;
  IF NOT FOUND OR episode_row.employee_id <> NEW.employee_id THEN
    RAISE EXCEPTION 'Compensation history must belong to the selected employee employment episode';
  END IF;
  IF episode_row.status <> 'Legacy inactive' AND (
    NEW.effective_from < episode_row.started_on
    OR (episode_row.ended_on IS NOT NULL AND COALESCE(NEW.effective_to, DATE '9999-12-31') > episode_row.ended_on)
  ) THEN
    RAISE EXCEPTION 'Compensation effective date must stay within its employment episode';
  END IF;
  IF NEW.approval_status = 'approved' AND episode_row.status <> 'Legacy inactive' AND EXISTS (
    SELECT 1
    FROM crm.hr_employee_compensation_history other_row
    JOIN crm.hr_employment_episodes other_episode ON other_episode.id = other_row.employment_episode_id
    WHERE other_row.workspace_id = NEW.workspace_id
      AND other_row.employee_id = NEW.employee_id
      AND other_row.id IS DISTINCT FROM NEW.id
      AND other_row.approval_status = 'approved'
      AND other_episode.status <> 'Legacy inactive'
      AND other_row.effective_from <= COALESCE(NEW.effective_to, DATE '9999-12-31')
      AND NEW.effective_from <= COALESCE(other_row.effective_to, DATE '9999-12-31')
  ) THEN
    RAISE EXCEPTION 'Approved compensation records cannot overlap';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_hr_employee_compensation_history ON crm.hr_employee_compensation_history;
CREATE TRIGGER trg_validate_hr_employee_compensation_history
  BEFORE INSERT OR UPDATE ON crm.hr_employee_compensation_history
  FOR EACH ROW EXECUTE FUNCTION crm.validate_hr_employee_compensation_history();

CREATE OR REPLACE FUNCTION crm.guard_hr_employee_job_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Job history cannot be deleted'; END IF;
  IF OLD.effective_to IS NOT NULL OR NEW.effective_to IS NULL
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
    OR NEW.employment_episode_id IS DISTINCT FROM OLD.employment_episode_id
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.department IS DISTINCT FROM OLD.department
    OR NEW.designation IS DISTINCT FROM OLD.designation
    OR NEW.shift_id IS DISTINCT FROM OLD.shift_id
    OR NEW.weekly_off_days IS DISTINCT FROM OLD.weekly_off_days
    OR NEW.source IS DISTINCT FROM OLD.source
    OR NEW.change_reason IS DISTINCT FROM OLD.change_reason
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Job history is immutable once recorded';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_hr_employee_job_history ON crm.hr_employee_job_history;
CREATE TRIGGER trg_guard_hr_employee_job_history
  BEFORE UPDATE OR DELETE ON crm.hr_employee_job_history
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_employee_job_history();

CREATE OR REPLACE FUNCTION crm.guard_hr_employee_pin_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'PIN history cannot be deleted'; END IF;
  IF OLD.effective_to IS NOT NULL OR NEW.effective_to IS NULL
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
    OR NEW.employment_episode_id IS DISTINCT FROM OLD.employment_episode_id
    OR NEW.device_pin IS DISTINCT FROM OLD.device_pin
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.source IS DISTINCT FROM OLD.source
    OR NEW.change_reason IS DISTINCT FROM OLD.change_reason
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'PIN history is immutable once recorded';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_hr_employee_pin_history ON crm.hr_employee_pin_history;
CREATE TRIGGER trg_guard_hr_employee_pin_history
  BEFORE UPDATE OR DELETE ON crm.hr_employee_pin_history
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_employee_pin_history();

CREATE OR REPLACE FUNCTION crm.guard_hr_employee_compensation_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Compensation history cannot be deleted'; END IF;
  IF OLD.approval_status = 'approved' THEN
    IF OLD.effective_to IS NOT NULL OR NEW.effective_to IS NULL
      OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
      OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
      OR NEW.employment_episode_id IS DISTINCT FROM OLD.employment_episode_id
      OR NEW.monthly_basic_salary IS DISTINCT FROM OLD.monthly_basic_salary
      OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
      OR NEW.approval_status IS DISTINCT FROM OLD.approval_status
      OR NEW.reason IS DISTINCT FROM OLD.reason
      OR NEW.source IS DISTINCT FROM OLD.source
      OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
      OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
      OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
      OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
      OR NEW.review_note IS DISTINCT FROM OLD.review_note THEN
      RAISE EXCEPTION 'Approved compensation history is immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.approval_status <> 'pending'
    OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
    OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
    OR NEW.employment_episode_id IS DISTINCT FROM OLD.employment_episode_id
    OR NEW.monthly_basic_salary IS DISTINCT FROM OLD.monthly_basic_salary
    OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.effective_to IS DISTINCT FROM OLD.effective_to
    OR NEW.reason IS DISTINCT FROM OLD.reason
    OR NEW.source IS DISTINCT FROM OLD.source
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.approval_status NOT IN ('approved', 'rejected', 'cancelled')
    OR NEW.reviewed_at IS NULL THEN
    RAISE EXCEPTION 'A compensation proposal may only receive one final decision';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_hr_employee_compensation_history ON crm.hr_employee_compensation_history;
CREATE TRIGGER trg_guard_hr_employee_compensation_history
  BEFORE UPDATE OR DELETE ON crm.hr_employee_compensation_history
  FOR EACH ROW EXECUTE FUNCTION crm.guard_hr_employee_compensation_history();
