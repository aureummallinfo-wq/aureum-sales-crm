-- Migration 046: HR payroll, overtime approvals, leave quotas, shift swap requests

-- Add basic_salary to employees (for payroll computation)
ALTER TABLE crm.hr_employees ADD COLUMN IF NOT EXISTS basic_salary numeric(12,2) NOT NULL DEFAULT 0;


-- Leave quotas: annual entitlement per employee per year
CREATE TABLE IF NOT EXISTS crm.hr_leave_quotas (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id     uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  year            int  NOT NULL,
  leave_type      text NOT NULL,  -- annual, sick, casual
  quota_days      numeric(5,1) NOT NULL DEFAULT 0,
  used_days       numeric(5,1) NOT NULL DEFAULT 0,
  carried_days    numeric(5,1) NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, employee_id, year, leave_type)
);

-- Overtime requests: flagged/manual entries, manager approval
CREATE TABLE IF NOT EXISTS crm.hr_overtime (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  employee_id     uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  work_date       date NOT NULL,
  overtime_minutes int NOT NULL DEFAULT 0,
  rate_multiplier numeric(4,2) NOT NULL DEFAULT 1.5,
  status          text NOT NULL DEFAULT 'pending',  -- pending, approved, rejected
  note            text,
  reviewed_by     uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  reviewed_at     timestamptz,
  created_by      uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, employee_id, work_date)
);

-- Shift swap requests
CREATE TABLE IF NOT EXISTS crm.hr_shift_swaps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  requester_id    uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  swap_with_id    uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  swap_date       date NOT NULL,
  requester_shift_id uuid REFERENCES crm.hr_shifts(id) ON DELETE SET NULL,
  swap_with_shift_id uuid REFERENCES crm.hr_shifts(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'pending',  -- pending, approved, rejected
  note            text,
  reviewed_by     uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  reviewed_at     timestamptz,
  created_by      uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Payroll periods
CREATE TABLE IF NOT EXISTS crm.hr_payroll_periods (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  period_month    int  NOT NULL,  -- 1-12
  period_year     int  NOT NULL,
  status          text NOT NULL DEFAULT 'draft',  -- draft, finalized
  finalized_by    uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  finalized_at    timestamptz,
  created_by      uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, period_year, period_month)
);

-- Payroll slips per employee per period
CREATE TABLE IF NOT EXISTS crm.hr_payslips (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  period_id           uuid NOT NULL REFERENCES crm.hr_payroll_periods(id) ON DELETE CASCADE,
  employee_id         uuid NOT NULL REFERENCES crm.hr_employees(id) ON DELETE CASCADE,
  basic_salary        numeric(12,2) NOT NULL DEFAULT 0,
  worked_days         numeric(5,1) NOT NULL DEFAULT 0,
  absent_days         numeric(5,1) NOT NULL DEFAULT 0,
  late_deduction      numeric(12,2) NOT NULL DEFAULT 0,
  absent_deduction    numeric(12,2) NOT NULL DEFAULT 0,
  overtime_amount     numeric(12,2) NOT NULL DEFAULT 0,
  leave_encashment    numeric(12,2) NOT NULL DEFAULT 0,
  gross_salary        numeric(12,2) NOT NULL DEFAULT 0,
  tax_deduction       numeric(12,2) NOT NULL DEFAULT 0,
  other_deductions    numeric(12,2) NOT NULL DEFAULT 0,
  net_salary          numeric(12,2) NOT NULL DEFAULT 0,
  note                text,
  created_by          uuid REFERENCES crm.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, period_id, employee_id)
);
