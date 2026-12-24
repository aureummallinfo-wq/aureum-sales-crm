'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../../..');
const appShell = fs.readFileSync(path.join(ROOT, 'frontend/app-shell.js'), 'utf8');
const hrModule = fs.readFileSync(path.join(ROOT, 'frontend/features/hr/hr-module.js'), 'utf8');
const hrPremiumCss = fs.readFileSync(path.join(ROOT, 'frontend/features/hr/hr-premium.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'frontend/index.html'), 'utf8');

test('the shell recognizes every HR route before authentication boot', () => {
  assert.match(appShell, /const HR_ROUTE_PATHS = Object\.freeze/);
  assert.match(appShell, /'hr-overview': '\/hr'/);
  assert.match(appShell, /'hr-approvals': '\/hr\/approvals'/);
  assert.match(appShell, /'hr-onboarding': '\/hr\/onboarding'/);
  assert.match(appShell, /'hr-offboarding': '\/hr\/offboarding'/);
  assert.match(appShell, /'hr-audit': '\/hr\/audit'/);
  assert.match(appShell, /'hr-compliance': '\/hr\/compliance'/);
  assert.match(appShell, /'hr-assets': '\/hr\/assets'/);
  assert.match(appShell, /'hr-employees': '\/hr\/employees'/);
  assert.match(appShell, /'hr-payroll': '\/hr\/payroll'/);
  assert.match(appShell, /'hr-devices': '\/hr\/devices'/);
  assert.match(appShell, /window\.AureumHrRouteRegistry\?\.paths \|\| \{\}/);
  assert.match(appShell, /window\.AureumHrRouteRegistry = Object\.freeze/);
});

test('an HR deep link cannot fall back to Sales Dashboard while its renderer initializes', () => {
  assert.match(appShell, /HR_SCREEN_IDS\.includes\(state\.screen\)/);
  assert.match(appShell, /Preparing HR workspace/);
  assert.match(appShell, /const contentRenderer = typeof window\.renderPortalContent === 'function'/);
});

test('the shell maps every HR URL to its HR screen before feature modules load', () => {
  const start = appShell.indexOf('// HR routes must be known');
  const end = appShell.indexOf('const API_REQUEST_TIMEOUT_MS', start);
  const contract = appShell.slice(start, end);
  const context = { window: { location: { pathname: '/dashboard', search: '' } }, URLSearchParams, Object, String };
  const routes = vm.runInNewContext(`${contract}\n({ routePaths, routeScreenForLocation, HR_SCREEN_IDS })`, context);

  assert.equal(routes.HR_SCREEN_IDS.length, 18);
  for (const screen of routes.HR_SCREEN_IDS) {
    const url = routes.routePaths[screen];
    context.window.location.pathname = url;
    assert.equal(routes.routeScreenForLocation(), screen, `${url} should open ${screen}`);
  }
});

test('the HR feature delegates rendering to the shell and never replaces navigation', () => {
  assert.match(hrModule, /function renderHrPortal\(\)/);
  assert.match(hrModule, /window\.render\(\)/);
  assert.match(hrModule, /window\.AureumHrRouteRegistry\?\.paths/);
  assert.doesNotMatch(hrModule, /\brenderApp\s*\(/);
  assert.doesNotMatch(hrModule, /window\.navigate\s*=/);
});

test('the HR Overview uses the premium workforce command-center foundation', () => {
  assert.match(indexHtml, /features\/hr\/hr-premium\.css/);
  assert.match(hrModule, /Workforce command center/);
  assert.match(hrModule, /renderOverviewLoading/);
  assert.match(hrModule, /Attendance that needs review/);
  assert.match(hrPremiumCss, /\.hr-overview-hero/);
  assert.match(hrPremiumCss, /\.hr-metric-grid/);
  assert.match(hrPremiumCss, /@media \(max-width: 620px\)/);
});

test('an HR Overview fetch is bounded until its state is explicitly invalidated', () => {
  assert.match(hrModule, /if \(hrState\.overview\.loading \|\| hrState\.overview\.data \|\| hrState\.overview\.error\) return;/);
  assert.match(hrModule, /data-hr-refresh-overview/);
  assert.match(hrModule, /hrState\.overview\.error = null;/);
});

test('Approval Inbox is a premium bounded queue with permission-safe decisions', () => {
  assert.match(hrModule, /case 'hr-approvals': return renderHrApprovals\(\);/);
  assert.match(hrModule, /if \(screen === 'hr-approvals'\) loadApprovals\(\);/);
  assert.match(hrModule, /hrFetch\('\/approvals'\)/);
  assert.match(hrModule, /if \(hrState\.approvals\.loading \|\| hrState\.approvals\.data \|\| hrState\.approvals\.error\) return;/);
  assert.match(hrModule, /data-hr-refresh-approvals/);
  assert.match(hrModule, /Source-screen permissions still control whether you can make a decision/);
  assert.match(hrModule, /actions\('hr-leave', 'Leave'/);
  assert.match(hrModule, /actions\('hr-overtime', 'Overtime'/);
  assert.match(hrModule, /actions\('hr-devices', 'Devices'/);
  assert.match(hrPremiumCss, /\.hr-approval-panel/);
  assert.match(hrPremiumCss, /\.hr-approval-card/);
});

test('Onboarding Readiness is a premium bounded employee setup workspace', () => {
  assert.match(hrModule, /case 'hr-onboarding': return renderHrOnboarding\(\);/);
  assert.match(hrModule, /if \(screen === 'hr-onboarding'\) loadOnboarding\(\);/);
  assert.match(hrModule, /hrFetch\('\/onboarding'\)/);
  assert.match(hrModule, /if \(hrState\.onboarding\.loading \|\| hrState\.onboarding\.data \|\| hrState\.onboarding\.error\) return;/);
  assert.match(hrModule, /Five operational checks/);
  assert.match(hrModule, /Primary working shift/);
  assert.match(hrPremiumCss, /\.hr-onboarding-panel/);
  assert.match(hrPremiumCss, /\.hr-onboarding-checks/);
});

test('Offboarding Control exposes a bounded, non-destructive closure review workspace', () => {
  assert.match(hrModule, /case 'hr-offboarding': return renderHrOffboarding\(\);/);
  assert.match(hrModule, /if \(screen === 'hr-offboarding'\) loadOffboarding\(\);/);
  assert.match(hrModule, /hrFetch\('\/offboarding'\)/);
  assert.match(hrModule, /if \(hrState\.offboarding\.loading \|\| hrState\.offboarding\.data \|\| hrState\.offboarding\.error\) return;/);
  assert.match(hrModule, /Closure is deliberate, not destructive/);
  assert.match(hrModule, /No automatic revocation/);
  assert.match(hrPremiumCss, /\.hr-offboarding-panel/);
  assert.match(hrPremiumCss, /\.hr-offboarding-checks/);
});

test('HR Audit Trail is a protected, read-only timeline with redacted evidence', () => {
  assert.match(hrModule, /case 'hr-audit': return renderHrAudit\(\);/);
  assert.match(hrModule, /if \(screen === 'hr-audit'\) loadAudit\(\);/);
  assert.match(hrModule, /hrFetch\('\/audit'\)/);
  assert.match(hrModule, /if \(hrState\.audit\.loading \|\| hrState\.audit\.data \|\| hrState\.audit\.error\) return;/);
  assert.match(hrModule, /Sensitive values stay redacted/);
  assert.match(hrModule, /this trail cannot be edited or deleted here/);
  assert.match(hrPremiumCss, /\.hr-audit-panel/);
  assert.match(hrPremiumCss, /\.hr-audit-event/);
});

test('Compliance Register is a premium HR-only metadata control, not a document vault', () => {
  assert.match(hrModule, /case 'hr-compliance': return renderHrCompliance\(\);/);
  assert.match(hrModule, /if \(screen === 'hr-compliance'\) loadCompliance\(\);/);
  assert.match(hrModule, /hrFetch\('\/compliance'\)/);
  assert.match(hrModule, /if \(hrState\.compliance\.loading \|\| hrState\.compliance\.data \|\| hrState\.compliance\.error\) return;/);
  assert.match(hrModule, /Metadata, not a shadow file store/);
  assert.match(hrModule, /Do not enter CNIC\/ID numbers, file contents, or public URLs/);
  assert.match(hrPremiumCss, /\.hr-compliance-panel/);
  assert.match(hrPremiumCss, /\.hr-compliance-row/);
});

test('Assets & Handover is a premium HR-only register with controlled asset lifecycle actions', () => {
  assert.match(hrModule, /case 'hr-assets': return renderHrAssets\(\);/);
  assert.match(hrModule, /if \(screen === 'hr-assets'\) loadAssets\(\);/);
  assert.match(hrModule, /hrFetch\('\/assets'\)/);
  assert.match(hrModule, /if \(hrState\.assets\.loading \|\| hrState\.assets\.data \|\| hrState\.assets\.error\) return;/);
  assert.match(hrModule, /One active handover per asset/);
  assert.match(hrModule, /No passwords, PINs, or device contents/);
  assert.match(hrModule, /data-hr-asset-assignment-form/);
  assert.match(hrModule, /data-hr-asset-resolution-form/);
  assert.match(hrPremiumCss, /\.hr-assets-panel/);
  assert.match(hrPremiumCss, /\.hr-assets-history-panel/);
});

test('the premium workforce system covers Employees, Roster, and Attendance workspaces', () => {
  assert.match(hrModule, /People directory/);
  assert.match(hrModule, /renderEffectivePremiumEmployeeDrawer/);
  assert.match(hrModule, /Planned shifts by employee/);
  assert.match(hrModule, /This view shows scheduled assignments—never calculated attendance status/);
  assert.match(hrModule, /Actual attendance/);
  assert.match(hrModule, /Attendance that needs review/);
  assert.match(hrPremiumCss, /\.hr-directory-panel/);
  assert.match(hrPremiumCss, /\.hr-roster-panel/);
  assert.match(hrPremiumCss, /\.hr-attendance-panel/);
});

test('Roster & Shifts exposes governed planner controls before any schedule is applied', () => {
  assert.match(hrModule, /function renderRosterPlannerDrawer\(data\)/);
  assert.match(hrModule, /data-hr-roster-employee-filter/);
  assert.match(hrModule, /data-hr-roster-department-filter/);
  assert.match(hrModule, /data-hr-roster-shift-filter/);
  assert.match(hrModule, /data-hr-roster-select-row/);
  assert.match(hrModule, /data-hr-roster-select-all/);
  assert.match(hrModule, /data-hr-roster-cell/);
  assert.match(hrModule, /data-hr-roster-open-bulk/);
  assert.match(hrModule, /data-hr-roster-copy-week/);
  assert.match(hrModule, /data-hr-roster-clear-filters/);
  assert.match(hrModule, /data-hr-roster-clear-selection/);
  assert.match(hrModule, /data-hr-roster-plan-form/);
  assert.match(hrModule, /data-hr-roster-copy-form/);
  assert.match(hrModule, /data-hr-roster-confirm-form/);
  assert.match(hrModule, /hr-roster-acknowledgement/);
  assert.match(hrModule, /Copy previous week/);
  assert.match(hrModule, /Plan selected/);
  assert.match(hrModule, /Preview copied plan/);
  assert.match(hrModule, /No schedule has changed yet\. Review the impact before confirmation\./);
  assert.match(hrModule, /name="acknowledge_conflicts"/);
  assert.match(hrModule, /Default schedule/);
  assert.match(hrModule, />Off</);
  assert.match(hrModule, /plannedState === 'unavailable'/);
  assert.match(hrModule, /assignment\.unavailable/);
  assert.match(hrModule, /leave, holiday, or finalized-period impact/);
  assert.match(hrModule, /hrFetch\('\/roster\/preview'/);
  assert.match(hrModule, /hrFetch\('\/roster\/copy-week'/);
  assert.match(hrModule, /copy_plan_token/);
  assert.match(hrPremiumCss, /\.hr-roster-planner-tools/);
  assert.match(hrPremiumCss, /\.hr-roster-bulkbar/);
  assert.match(hrPremiumCss, /\.hr-roster-preview-summary/);
  assert.match(hrPremiumCss, /\.hr-roster-acknowledgement/);
  assert.match(hrPremiumCss, /\.hr-roster-shift-unavailable/);
});

test('Employees use the protected CRM directory and Corrections is a premium auditable workspace', () => {
  assert.match(hrModule, /employee-directory/);
  assert.match(hrModule, /CRM account link/);
  assert.match(hrModule, /Link one CRM login to this employee/);
  assert.match(hrModule, /Auditable attendance adjustments/);
  assert.match(hrModule, /Corrections could not load/);
  assert.match(hrModule, /Corrections sit beside, never over, the original device history/);
});

test('Attendance accounting exposes evidence, append-only revisions, and a controlled closed-period intake', () => {
  assert.match(hrModule, /function renderAttendanceExplanationDrawer\(\)/);
  assert.match(hrModule, /Calculation evidence/);
  assert.match(hrModule, /data-hr-action="show-attendance-explanation"/);
  assert.match(hrModule, /target\.dataset\.hrAction === 'show-attendance-explanation'/);
  assert.match(hrModule, /data-hr-action="request-attendance-adjustment"/);
  assert.match(hrModule, /target\.dataset\.hrAction === 'request-attendance-adjustment'/);
  assert.match(hrModule, /attendance-adjustments/);
  assert.match(hrModule, /data-hr-attendance-adjustment-form/);
  assert.match(hrModule, /check_in_action/);
  assert.match(hrModule, /check_out_action/);
  assert.match(hrModule, /Revision history/);
  assert.match(hrPremiumCss, /\.hr-attendance-explanation-drawer/);
  assert.match(hrPremiumCss, /\.hr-correction-revision-card/);
});

test('Leave and overtime accounting surfaces explain chargeability and keep candidates separate from paid overtime', () => {
  assert.match(hrModule, /chargeable_days/);
  assert.match(hrModule, /legacy_calendar/);
  assert.match(hrModule, /cancellation_reason/);
  assert.match(hrModule, /overtime\/candidates/);
  assert.match(hrModule, /payment_status/);
  assert.match(hrModule, /payroll adjustments?/i);
  assert.match(hrPremiumCss, /\.hr-leave-charge/);
  assert.match(hrPremiumCss, /\.hr-overtime-candidate/);
});

test('Employee 360 is a premium profile that honors each source-screen permission', () => {
  assert.match(hrModule, /function renderEmployee360Drawer\(\)/);
  assert.match(hrModule, /Employee 360/);
  assert.match(hrModule, /safe CRM context/);
  assert.match(hrModule, /hrFetch\(`\/employees\/\$\{encodeURIComponent\(employeeId\)\}\/profile`\)/);
  assert.match(hrModule, /target\.classList\.contains\('hr-directory-primary'\)/);
  assert.match(hrModule, /const restricted = label =>/);
  assert.match(hrModule, /restricted\('Attendance'\)/);
  assert.match(hrModule, /data-hr-action="load-employee-profile"/);
  assert.match(hrPremiumCss, /\.hr-employee-360-drawer/);
  assert.match(hrPremiumCss, /\.hr-employee-360-metrics/);
  assert.match(hrPremiumCss, /\.hr-employee-360-restricted/);
});

test('Employee compensation controls are rendered only for a Payroll-permitted HR user', () => {
  assert.match(hrModule, /const payrollSection = window\.canAccess\('hr-payroll'\) \?/);
  assert.match(hrModule, /Monthly base salary \(PKR\)/);
});

test('effective-dated employment changes stay in the existing Employees and Payroll workspaces', () => {
  assert.match(hrModule, /renderEffectiveEmployeeProfileDrawer/);
  assert.match(hrModule, /Effective-dated workforce changes/);
  assert.match(hrModule, /renderEffectiveEmployee360Drawer/);
  assert.match(hrModule, /Employment timeline/);
  assert.match(hrModule, /employment_history/);
  assert.match(hrModule, /employees\/\$\{encodeURIComponent\(employeeId\)\}\/job-history/);
  assert.match(hrModule, /employees\/\$\{encodeURIComponent\(employeeId\)\}\/pin-history/);
  assert.match(hrModule, /employees\/\$\{encodeURIComponent\(employeeId\)\}\/employment/);
  assert.match(hrModule, /payroll\/compensation-changes/);
  assert.match(hrModule, /Compensation decisions/);
  assert.match(hrModule, /data-hr-action="propose-compensation-payroll"/);
  assert.match(hrModule, /First inactive date/);
  assert.match(hrModule, /nextPayrollMonthStart/);
  assert.match(hrPremiumCss, /\.hr-employment-timeline/);
  assert.match(hrPremiumCss, /\.hr-payroll-compensation-panel/);
});

test('Overtime is an automatically loaded premium approval workspace', () => {
  assert.match(hrModule, /if \(screen === 'hr-overtime'\) loadOvertime\(\);/);
  assert.match(hrModule, /Approval is separate from attendance/);
  assert.match(hrModule, /Requested and approved extra work/);
  assert.match(hrModule, /Overtime submitted for approval/);
  assert.match(hrModule, /if \(hrState\.overtime\.loading \|\| hrState\.overtime\.data \|\| hrState\.overtime\.error\) return;/);
  assert.match(hrPremiumCss, /\.hr-overtime-guidance/);
  assert.match(hrPremiumCss, /\.hr-overtime-approve/);
});

test('Leave and holidays is a premium decision and company-calendar workspace', () => {
  assert.match(hrModule, /Review employee leave decisions alongside company holidays/);
  assert.match(hrModule, /Approve or reject a request before it changes attendance calculation/);
  assert.match(hrModule, /This is a company-wide calendar entry, not an employee leave request/);
  assert.match(hrModule, /Approval respects leave entitlement/);
  assert.match(hrModule, /Annual, Casual and Sick leave need a matching yearly quota/);
  assert.match(hrModule, /Leave submitted for review/);
  assert.match(hrModule, /hrFetch\(`\/leaves\?from=\$\{hrState\.leave\.from\}/);
  assert.match(hrPremiumCss, /\.hr-leave-layout/);
  assert.match(hrPremiumCss, /\.hr-leave-policy-guide/);
  assert.match(hrPremiumCss, /\.hr-holiday-panel/);
});

test('Leave quotas is an automatic premium entitlement workspace', () => {
  assert.match(hrModule, /if \(screen === 'hr-leave-quotas'\) loadLeaveQuotas\(\);/);
  assert.match(hrModule, /Entitlement planning/);
  assert.match(hrModule, /Approved leave is counted automatically/);
  assert.match(hrModule, /Approved leave updates the balance automatically/);
  assert.match(hrModule, /Used leave is calculated from approved leave requests and cannot be edited here/);
  assert.match(hrModule, /if \(hrState\.leaveQuotas\.loading \|\| hrState\.leaveQuotas\.data \|\| hrState\.leaveQuotas\.error\) return;/);
  assert.match(hrPremiumCss, /\.hr-quota-panel/);
  assert.match(hrPremiumCss, /\.hr-quota-guidance/);
});

test('Devices is a premium ZKTeco health and biometric-resolution workspace', () => {
  assert.match(hrModule, /Devices & ZKTeco/);
  assert.match(hrModule, /Device health/);
  assert.match(hrModule, /Unmatched biometric PINs/);
  assert.match(hrModule, /Register terminal/);
  assert.match(hrModule, /data-hr-action="link-unmatched-pin"/);
  assert.match(hrModule, /data\.status = 'Pending';/);
  assert.match(hrModule, /Promise\.all\(\[hrFetch\('\/devices'\), hrFetch\('\/unmatched-pins'\)\]\)/);
  assert.match(hrPremiumCss, /\.hr-device-grid/);
  assert.match(hrPremiumCss, /\.hr-unmatched-panel/);
});

test('HR Reports loads a premium traceable monthly workforce workspace', () => {
  assert.match(hrModule, /if \(screen === 'hr-reports'\) loadReport\(\);/);
  assert.match(hrModule, /Monthly workforce health/);
  assert.match(hrModule, /Monthly attendance by employee/);
  assert.match(hrModule, /Employees needing a closer look/);
  assert.match(hrModule, /Every category stays traceable to the report data/);
  assert.match(hrPremiumCss, /\.hr-report-overview/);
  assert.match(hrPremiumCss, /\.hr-report-stack/);
  assert.match(hrPremiumCss, /\.hr-report-table-panel/);
});

test('Payroll provides a controlled monthly close with review and adjustment states', () => {
  assert.match(hrModule, /Payroll reconciliation/);
  assert.match(hrModule, /Finalize & lock/);
  assert.match(hrModule, /Employee payroll ledger/);
  assert.match(hrModule, /Manual adjustments/);
  assert.match(hrModule, /attendance-source changes for this month are protected/);
  assert.match(hrModule, /Later financial corrections must be documented in a new draft period/);
  assert.match(hrModule, /Monthly base salary \(PKR\)/);
  assert.match(hrModule, /data-hr-edit-slip/);
  assert.match(hrPremiumCss, /\.hr-payroll-period-panel/);
  assert.match(hrPremiumCss, /\.hr-payroll-reconciliation/);
  assert.match(hrPremiumCss, /\.hr-payroll-table/);
});

test('Shift swaps is a premium roster-backed approval workspace', () => {
  assert.match(hrModule, /Roster change control/);
  assert.match(hrModule, /Scheduled shift exchanges/);
  assert.match(hrModule, /Roster protection is built in/);
  assert.match(hrModule, /Their scheduled shifts are verified by the roster/);
  assert.match(hrModule, /if \(screen === 'hr-shift-swaps'\) loadShiftSwaps\(\);/);
  assert.match(hrPremiumCss, /\.hr-swap-panel/);
  assert.match(hrPremiumCss, /\.hr-swap-guidance/);
});
