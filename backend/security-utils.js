const CRM_ROLES = Object.freeze(['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']);
// These are the operational screens a Super Admin can turn on or off per
// person.  Administration screens deliberately stay outside this list: a
// screen switch must never silently grant account-management authority.
const HR_ACCESS_CONTROLLED_SCREENS = Object.freeze([
  'hr-overview', 'hr-approvals', 'hr-onboarding', 'hr-offboarding', 'hr-audit', 'hr-compliance', 'hr-assets', 'hr-employees', 'hr-roster', 'hr-attendance', 'hr-corrections',
  'hr-overtime', 'hr-shift-swaps', 'hr-leave', 'hr-leave-quotas', 'hr-payroll',
  'hr-reports', 'hr-devices'
]);
const ACCESS_CONTROLLED_SCREENS = Object.freeze([
  'dashboard', 'leads', 'my-leads', 'lead-bank', 'meta-inbox', 'add-lead', 'customers',
  'follow-ups', 'tasks', 'reports', 'goals', 'my-account', ...HR_ACCESS_CONTROLLED_SCREENS
]);
const COMPANY_DATA_ACCESS = 'company-data';
const ADMIN_ONLY_SCREENS = Object.freeze(['agents', 'users', 'settings', 'access-control']);
// These screens are intentionally not part of the management portals.  Keep
// this rule separate from the editable per-user screen configuration so an
// old saved screen_access value cannot re-enable a retired screen.
const RETIRED_SCREENS_BY_ROLE = Object.freeze({
  super_admin: Object.freeze(['my-leads', 'tasks']),
  sales_manager: Object.freeze(['my-leads', 'tasks']),
  project_manager: Object.freeze(['my-leads', 'tasks'])
});
const DEFAULT_SCREEN_ACCESS = Object.freeze({
  super_admin: ['dashboard', 'leads', 'lead-bank', 'meta-inbox', 'add-lead', 'customers', 'follow-ups', 'reports', 'goals', 'my-account', COMPANY_DATA_ACCESS],
  sales_manager: ['dashboard', 'leads', 'lead-bank', 'meta-inbox', 'add-lead', 'customers', 'follow-ups', 'reports', 'my-account'],
  sales_agent: ['dashboard', 'my-leads', 'lead-bank', 'add-lead', 'customers', 'follow-ups', 'tasks', 'reports', 'my-account'],
  hr: ['dashboard', 'follow-ups', 'tasks', 'reports', 'my-account', ...HR_ACCESS_CONTROLLED_SCREENS],
  // Project Managers operate the same sales workspace as Sales Managers.
  // Keep this role distinct for reporting/identity, but give it the same
  // operational screens and team-scoped data rules.
  project_manager: ['dashboard', 'leads', 'lead-bank', 'meta-inbox', 'add-lead', 'customers', 'follow-ups', 'reports', 'my-account']
});
const ROUTE_PERMISSIONS = Object.freeze({
  dashboard: CRM_ROLES,
  'all-leads': ['super_admin', 'sales_manager', 'project_manager'],
  'meta-inbox': ['super_admin', 'sales_manager', 'project_manager'],
  'my-leads': ['sales_agent'],
  'lead-bank': ['super_admin', 'sales_manager', 'sales_agent', 'project_manager'],
  'add-lead': ['super_admin', 'sales_manager', 'sales_agent', 'project_manager'],
  customers: ['super_admin', 'sales_manager', 'sales_agent', 'project_manager'],
  'follow-ups': ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager'],
  tasks: ['sales_agent', 'hr'],
  reports: ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager'],
  users: ['super_admin', 'sales_manager', 'project_manager'],
  settings: ['super_admin'],
  'my-account': CRM_ROLES,
  'change-password': CRM_ROLES,
  'access-denied': CRM_ROLES
});

function canAccessRoute(role, route) { return Boolean(ROUTE_PERMISSIONS[route]?.includes(role)); }
function isKnownRole(role) { return CRM_ROLES.includes(role); }

function normalizedRole(role) { return String(role || '').trim().toLowerCase(); }
function isSalesManagerScopeRole(role) { return ['sales_manager', 'project_manager'].includes(normalizedRole(role)); }
function normalizeScreenAccess(value) {
  if (value === undefined || value === null || value === '') return null;
  let source = value;
  if (typeof source === 'string') {
    try { source = JSON.parse(source); }
    catch { source = source.split(','); }
  }
  if (!Array.isArray(source)) return [];
  const allowed = new Set([...ACCESS_CONTROLLED_SCREENS, COMPANY_DATA_ACCESS]);
  return [...new Set(source.map(item => String(item || '').trim().toLowerCase()).filter(item => allowed.has(item)))];
}
function normalizeScreenAccessForRole(value, role) {
  const normalized = normalizeScreenAccess(value);
  if (normalized === null) return null;
  const roleKey = normalizedRole(role);
  if (roleKey === 'hr') return normalized;
  const hrScreens = new Set(HR_ACCESS_CONTROLLED_SCREENS);
  return normalized.filter(screen => !hrScreens.has(screen));
}
function defaultScreenAccess(role) {
  const screens = DEFAULT_SCREEN_ACCESS[normalizedRole(role)] || [];
  const retired = new Set(RETIRED_SCREENS_BY_ROLE[normalizedRole(role)] || []);
  return screens.filter(screen => !retired.has(screen));
}
function effectiveScreenAccess(user) {
  const role = normalizedRole(user?.role);
  if (!isKnownRole(role)) return [];
  const custom = normalizeScreenAccessForRole(user?.screen_access ?? user?.screenAccess, role);
  const retired = new Set(RETIRED_SCREENS_BY_ROLE[role] || []);
  const selected = custom === null ? defaultScreenAccess(role) : custom;
  // Personal reports are intrinsic to the sales-agent portal, including
  // existing accounts whose saved screen list predates report access.
  const screens = role === 'sales_agent' ? [...new Set([...selected, 'reports'])] : selected;
  return screens.filter(screen => screen !== COMPANY_DATA_ACCESS && !retired.has(screen));
}
function hasCustomScreenAccess(user) { return normalizeScreenAccessForRole(user?.screen_access ?? user?.screenAccess, user?.role) !== null; }
function canAccessScreen(user, screen) {
  const role = normalizedRole(user?.role);
  const requested = String(screen || '').trim().toLowerCase();
  if (!isKnownRole(role)) return false;
  if (requested === 'change-password' || requested === 'access-denied') return true;
  if (ADMIN_ONLY_SCREENS.includes(requested)) return role === 'super_admin';
  if (!ACCESS_CONTROLLED_SCREENS.includes(requested)) return false;
  if (HR_ACCESS_CONTROLLED_SCREENS.includes(requested) && role !== 'hr') return false;
  return effectiveScreenAccess(user).includes(requested);
}
function operationalScreensForPath(pathname, method = 'GET') {
  const path = String(pathname || '').split('?')[0];
  const verb = String(method || 'GET').toUpperCase();
  const hrScreen = hrScreenForApiPath(path);
  if (hrScreen) return [hrScreen];
  if (path.startsWith('/api/dashboard')) return ['dashboard'];
  if (path.startsWith('/api/goals')) return ['goals'];
  if (path.startsWith('/api/meta/')) return ['meta-inbox'];
  if (path.startsWith('/api/lead-bank')) return ['lead-bank'];
  if (path.startsWith('/api/reports')) return ['reports'];
  if (path === '/api/leads/my') return ['my-leads'];
  if (path === '/api/leads') return verb === 'POST' ? ['add-lead'] : ['leads'];
  if (path.startsWith('/api/leads/')) return ['leads', 'my-leads'];
  if (path.startsWith('/api/customers')) return ['customers'];
  if (path.startsWith('/api/follow-ups')) return ['follow-ups'];
  if (path.startsWith('/api/tasks')) return ['tasks'];
  return [];
}
function hrScreenForApiPath(pathname) {
  const path = String(pathname || '').split('?')[0];
  if (path !== '/api/hr' && !path.startsWith('/api/hr/')) return null;
  // Decode exactly as the HR handler does; an encoded resource must not
  // bypass its screen check. Unknown or malformed paths fail closed.
  // Compensation proposals are initiated and reviewed within Payroll.  Keep
  // this narrow employee subresource behind Payroll even though its URL also
  // carries an employee identifier.
  // Decode exactly as the HR handler does; malformed or encoded paths must
  // not bypass the explicit screen check.
  const rawSegments = path.split('/').filter(Boolean);
  let resource;
  let employeeAction;
  try {
    resource = decodeURIComponent(rawSegments[2] || 'overview');
    employeeAction = decodeURIComponent(rawSegments[4] || '');
  } catch { return null; }
  if (resource === 'employees' && rawSegments.length === 5 && employeeAction === 'compensation') return 'hr-payroll';
  const map = {
    overview: 'hr-overview',
    approvals: 'hr-approvals',
    onboarding: 'hr-onboarding',
    offboarding: 'hr-offboarding',
    audit: 'hr-audit',
    compliance: 'hr-compliance',
    assets: 'hr-assets',
    'asset-assignments': 'hr-assets',
    employees: 'hr-employees',
    'employee-directory': 'hr-employees',
    shifts: 'hr-roster',
    roster: 'hr-roster',
    attendance: 'hr-attendance',
    punches: 'hr-attendance',
    corrections: 'hr-corrections',
    'attendance-adjustments': 'hr-corrections',
    overtime: 'hr-overtime',
    'shift-swaps': 'hr-shift-swaps',
    leaves: 'hr-leave',
    'leave-policy': 'hr-leave',
    holidays: 'hr-leave',
    'leave-quotas': 'hr-leave-quotas',
    payroll: 'hr-payroll',
    'payroll-adjustments': 'hr-payroll',
    reports: 'hr-reports',
    devices: 'hr-devices',
    'unmatched-pins': 'hr-devices'
  };
  return Object.prototype.hasOwnProperty.call(map, resource) ? map[resource] : null;
}
function canAccessOperationalRequest(user, pathname, method) {
  const path = String(pathname || '').split('?')[0];
  if (path === '/api/hr' || path.startsWith('/api/hr/')) {
    const screen = hrScreenForApiPath(path);
    return Boolean(screen && canAccessScreen(user, screen));
  }
  // Existing CRM accounts created before per-user screen selection do not
  // have a screen_access value.  Preserve their established operational
  // access and leave endpoint-specific role/scope checks in charge until a
  // selection is explicitly saved for that account.
  if (normalizeScreenAccess(user?.screen_access ?? user?.screenAccess) === null) return true;
  const screens = operationalScreensForPath(pathname, method);
  return !screens.length || screens.some(screen => canAccessScreen(user, screen));
}
function hasCompanyDataAccess(user) {
  return normalizedRole(user?.role) === 'super_admin';
}
function canViewOwnedRecord(user, record, ownerField = 'assigned_agent_id', teamField = 'assigned_team_id') {
  const role = normalizedRole(user?.role);
  if (!user || !record || !isKnownRole(role)) return false;
  if (user.workspace_id && record.workspace_id && user.workspace_id !== record.workspace_id) return false;
  if (hasCompanyDataAccess(user)) return true;
  if (isSalesManagerScopeRole(role)) return Boolean(user.team_id && record[teamField] === user.team_id);
  return Boolean(user.id && record[ownerField] === user.id);
}
function validatePasswordPolicy(password, minimumLength = 8) {
  const value = String(password || '');
  return value.length >= Math.max(8, Number(minimumLength) || 8) && /[A-Z]/.test(value) && /[a-z]/.test(value) && /[0-9]/.test(value) && /[^A-Za-z0-9]/.test(value);
}
function validateEmail(value) { return /^\S+@\S+\.\S+$/.test(String(value || '').trim()); }
function validatePhone(value) {
  const text = String(value || '').trim();
  if (!text) return true;

  // Accept common international formats (E.164, spaced or punctuated national
  // formats, and optional extensions) while rejecting letters and malformed
  // values. The base number follows the ITU-T E.164 limit of 15 digits.
  if (text.length > 40 || !/^[+0-9().\-\s]+(?:\s*(?:x|ext\.?|extension)\s*\d+)?$/i.test(text)) {
    return false;
  }

  const baseNumber = text.replace(/\s*(?:x|ext\.?|extension)\s*\d+$/i, '');
  const digitCount = (baseNumber.match(/\d/g) || []).length;
  return digitCount >= 7 && digitCount <= 15;
}
function validateIsoDate(value) {
  const text = String(value || '');
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime())
    && date.getUTCFullYear() === Number(match[1])
    && date.getUTCMonth() + 1 === Number(match[2])
    && date.getUTCDate() === Number(match[3]);
}
function safeText(value, maxLength = 5000) { return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLength); }

module.exports = { CRM_ROLES, ROUTE_PERMISSIONS, ACCESS_CONTROLLED_SCREENS, HR_ACCESS_CONTROLLED_SCREENS, COMPANY_DATA_ACCESS, ADMIN_ONLY_SCREENS, RETIRED_SCREENS_BY_ROLE, DEFAULT_SCREEN_ACCESS, canAccessRoute, isKnownRole, normalizeScreenAccess, normalizeScreenAccessForRole, defaultScreenAccess, effectiveScreenAccess, hasCustomScreenAccess, canAccessScreen, hrScreenForApiPath, operationalScreensForPath, canAccessOperationalRequest, hasCompanyDataAccess, isSalesManagerScopeRole, canViewOwnedRecord, validatePasswordPolicy, validateEmail, validatePhone, validateIsoDate, safeText };

