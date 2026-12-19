-- HR roster and attendance portal.
--
-- Employees are HR records, not CRM logins: guards, office staff and sales
-- people all clock in on the ZKTeco terminal by their device PIN. An employee
-- may optionally be linked to a CRM user through crm_user_key.
--
-- Punches arrive from ZKTeco terminals over the ADMS push protocol
-- (/iclock/cdata). A terminal is accepted only after HR approves its serial
-- number on the Devices screen. Daily attendance is derived from punches,
-- the roster, approved leave, holidays and HR corrections; it is not stored.
--
-- Times of day (shift start/end) are stored as 'HH:MM' text in the CRM
-- timezone (Asia/Karachi). Calendar dates are plain dates in that timezone.

CREATE TABLE IF NOT EXISTS crm.hr_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  start_time text NOT NULL CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time text NOT NULL CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  grace_minutes integer NOT NULL DEFAULT 15 CHECK (grace_minutes BETWEEN 0 AND 240),
  break_minutes integer NOT NULL DEFAULT 60 CHECK (break_minutes BETWEEN 0 AND 480),
  color text NOT NULL DEFAULT '#c9a227' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Archived')),
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_shifts_workspace_name ON crm.hr_shifts (workspace_id, lower(name));

CREATE TABLE IF NOT EXISTS crm.hr_employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_code text CHECK (employee_code IS NULL OR char_length(employee_code) <= 40),
  device_pin text CHECK (device_pin IS NULL OR device_pin ~ '^[0-9A-Za-z]{1,24}$'),
  full_name text NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 160),
  crm_user_key text,
  department text,
  designation text,
  phone text,
  shift_id uuid REFERENCES crm.hr_shifts(id) ON DELETE SET NULL,
  weekly_off_days integer[] NOT NULL DEFAULT '{0}' CHECK (weekly_off_days <@ ARRAY[0,1,2,3,4,5,6]),
  joined_on date,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_employees_workspace_pin ON crm.hr_employees (workspace_id, device_pin) WHERE device_pin IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_employees_workspace_code ON crm.hr_employees (workspace_id, lower(employee_code)) WHERE employee_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS crm.hr_roster (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  shift_id uuid REFERENCES crm.hr_shifts(id) ON DELETE CASCADE,
  is_off boolean NOT NULL DEFAULT false,
  note text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (is_off OR shift_id IS NOT NULL),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_hr_roster_workspace_date ON crm.hr_roster (workspace_id, work_date);

CREATE TABLE IF NOT EXISTS crm.hr_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  serial_number text NOT NULL CHECK (serial_number ~ '^[0-9A-Za-z_-]{3,64}$'),
  name text,
  location text,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Active', 'Disabled')),
  timezone_offset text NOT NULL DEFAULT '+05:00' CHECK (timezone_offset ~ '^[+-](0[0-9]|1[0-4]):[0-5][0-9]$'),
  last_seen_at timestamptz,
  last_ip text,
  firmware text,
  att_stamp text,
  op_stamp text,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_devices_serial ON crm.hr_devices (workspace_id, serial_number);

CREATE TABLE IF NOT EXISTS crm.hr_punches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  device_id uuid REFERENCES crm.hr_devices(id) ON DELETE SET NULL,
  device_pin text NOT NULL,
  punched_at timestamptz NOT NULL,
  local_date date NOT NULL,
  status_code text,
  verify_mode text,
  source text NOT NULL DEFAULT 'device' CHECK (source IN ('device', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, device_pin, punched_at)
);
CREATE INDEX IF NOT EXISTS idx_hr_punches_workspace_date ON crm.hr_punches (workspace_id, local_date);

-- Names the terminal reports for its enrolled PINs (OPERLOG "USER" lines), so
-- HR can create employees for PINs that are not linked yet.
CREATE TABLE IF NOT EXISTS crm.hr_device_users (
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  device_pin text NOT NULL,
  name text,
  device_id uuid REFERENCES crm.hr_devices(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, device_pin)
);

-- Every HR correction is kept; the newest row for an employee/day wins.
CREATE TABLE IF NOT EXISTS crm.hr_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  check_in timestamptz,
  check_out timestamptz,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (check_in IS NOT NULL OR check_out IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_hr_corrections_lookup ON crm.hr_corrections (workspace_id, work_date, employee_id, created_at DESC);

CREATE TABLE IF NOT EXISTS crm.hr_leaves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  leave_type text NOT NULL DEFAULT 'Casual' CHECK (leave_type IN ('Annual', 'Casual', 'Sick', 'Unpaid', 'Other')),
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled')),
  reason text,
  decided_by_name text,
  decided_at timestamptz,
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_hr_leaves_workspace_dates ON crm.hr_leaves (workspace_id, start_date, end_date);

CREATE TABLE IF NOT EXISTS crm.hr_holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  holiday_date date NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  created_by uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, holiday_date)
);

-- A default day shift so the roster works from the first day.
INSERT INTO crm.hr_shifts (workspace_id, name, start_time, end_time, grace_minutes, break_minutes)
SELECT id, 'Day shift', '09:00', '18:00', 15, 60 FROM crm.workspaces
ON CONFLICT DO NOTHING;

