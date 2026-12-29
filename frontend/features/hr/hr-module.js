// HR portal module. The application shell owns routing; this module registers
// protected HR renderers and data loading against the shell's route registry.
(function () {
  'use strict';
  if (typeof state === 'undefined' || window.__hrModule) return;
  window.__hrModule = true;

  // ---------------------------------------------------------------- helpers
  const FALLBACK_HR_PATHS = { 'hr-overview': '/hr', 'hr-approvals': '/hr/approvals', 'hr-onboarding': '/hr/onboarding', 'hr-offboarding': '/hr/offboarding', 'hr-audit': '/hr/audit', 'hr-compliance': '/hr/compliance', 'hr-assets': '/hr/assets', 'hr-employees': '/hr/employees', 'hr-roster': '/hr/roster', 'hr-attendance': '/hr/attendance', 'hr-corrections': '/hr/corrections', 'hr-overtime': '/hr/overtime', 'hr-shift-swaps': '/hr/shift-swaps', 'hr-leave': '/hr/leave', 'hr-leave-quotas': '/hr/leave-quotas', 'hr-payroll': '/hr/payroll', 'hr-reports': '/hr/reports', 'hr-devices': '/hr/devices' };
  const HR_PATHS = window.AureumHrRouteRegistry?.paths || FALLBACK_HR_PATHS;
  const HR_SCREENS = window.AureumHrRouteRegistry?.screens || Object.keys(HR_PATHS);
  const HR_PATH_TO_SCREEN = Object.fromEntries(Object.entries(HR_PATHS).map(([s, p]) => [p, s]));

  function renderHrPortal() {
    if (typeof window.render === 'function') {
      window.render();
      return;
    }
    // The shell always loads before this module. This branch is retained only
    // as a safe diagnostic if a future asset-order regression breaks that rule.
    console.error('HR Portal could not render because the CRM shell is unavailable.');
  }

  const e = value => window.AureumUI?.escape ? AureumUI.escape(String(value ?? '')) : String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const n = (value, def = 0) => { const v = Number(value); return Number.isFinite(v) ? v : def; };
  const fmtDate = value => value ? String(value).slice(0, 10) : '—';
  const fmtTime = value => value ? String(value).slice(11, 16) : '—';

  function kpi(title, value, subtitle = '') {
    return `<article class="kpi-card"><div class="kpi-title">${e(title)}</div><div class="kpi-value">${e(value ?? '-')}</div>${subtitle ? `<div class="kpi-sub">${e(subtitle)}</div>` : ''}</article>`;
  }
  const HR_ICON_PATHS = Object.freeze({
    workforce: '<path d="M16 19v-1.4a4.6 4.6 0 0 0-4.6-4.6H6.6A4.6 4.6 0 0 0 2 17.6V19"/><circle cx="9" cy="6.5" r="3.5"/><path d="M22 19v-1.2a4.6 4.6 0 0 0-3.4-4.45M16 3.25a3.5 3.5 0 0 1 0 6.5"/>',
    checkin: '<path d="m4 12 5 5L20 6"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h10"/>',
    alert: '<path d="M10.3 3.2 2.15 17.4A1.6 1.6 0 0 0 3.53 19.8h16.94a1.6 1.6 0 0 0 1.38-2.4L13.7 3.2a1.95 1.95 0 0 0-3.4 0Z"/><path d="M12 8v4.2M12 16h.01"/>',
    calendar: '<rect x="3" y="4.5" width="18" height="16" rx="2"/><path d="M16 2.5v4M8 2.5v4M3 10h18"/>',
    device: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 7h6M9 11h6M10.5 16h3"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.9-3M4 5v3.5h3.5M4 13a8 8 0 0 0 14.9 3M20 19v-3.5h-3.5"/>',
    pulse: '<path d="M3 12h4l2.1-5 4 10 2.25-5H21"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.25 2"/>'
  });
  function hrIcon(name, className = '') {
    return `<svg class="hr-icon ${e(className)}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${HR_ICON_PATHS[name] || HR_ICON_PATHS.pulse}</svg>`;
  }
  function statusBadge(status) {
    const map = { Present: 'completed', Late: 'follow', 'Half day': 'booking', Absent: 'overdue', 'Missing punch': 'hot', 'On duty': 'new', Leave: 'neutral', Holiday: 'neutral', Off: 'neutral', Upcoming: 'neutral', 'Not yet in': 'neutral', Active: 'completed', Inactive: 'overdue', Pending: 'hot', Disabled: 'neutral', Approved: 'completed', Paid: 'completed', Verified: 'completed', Expired: 'overdue', Rejected: 'overdue', Cancelled: 'neutral', Archived: 'neutral', Available: 'completed', Assigned: 'follow', Maintenance: 'hot', Retired: 'neutral', Returned: 'completed', Lost: 'overdue', Damaged: 'hot' };
    return `<span class="badge badge-${map[status] || 'neutral'}">${e(status)}</span>`;
  }
  function emptyState(message) { return `<div class="empty-state"><strong>${e(message)}</strong></div>`; }
  function loader() { return '<div class="empty-state"><strong>Loading…</strong></div>'; }
  function errorState(message) { return `<div class="empty-state"><strong>${e(message)}</strong><button type="button" class="btn btn-secondary btn-sm" data-hr-retry>Retry</button></div>`; }
  function today() {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const value = Object.fromEntries(parts.filter(item => item.type !== 'literal').map(item => [item.type, item.value]));
    return `${value.year}-${value.month}-${value.day}`;
  }
  function addDays(date, days) { return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10); }
  function nextPayrollMonthStart() {
    const current = today();
    const year = Number(current.slice(0, 4));
    const month = Number(current.slice(5, 7));
    return `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}-01`;
  }
  function weekdayName(date) { return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${date}T00:00:00Z`).getUTCDay()]; }
  function pakistanDateLabel(date, options = { weekday: 'long', day: 'numeric', month: 'short' }) {
    if (!date) return 'Pakistan time';
    return new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', ...options }).format(new Date(`${date}T12:00:00+05:00`));
  }
  function pakistanDateTimeLabel(value) {
    if (!value) return 'Time not recorded';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return 'Time not recorded';
    return new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).format(parsed);
  }

  // ---------------------------------------------------------------- state
  function createHrState() { return {
    overview: { loading: false, error: null, data: null, date: today() },
    approvals: { loading: false, error: null, data: null },
    onboarding: { loading: false, error: null, data: null },
    offboarding: { loading: false, error: null, data: null },
    audit: { loading: false, error: null, data: null },
    compliance: { loading: false, error: null, data: null, drawerOpen: false, editor: null },
    assets: { loading: false, error: null, data: null, assetDrawerOpen: false, assignmentDrawerOpen: false, resolutionDrawerOpen: false, selectedAsset: null, selectedAssignment: null },
    employees: { loading: false, error: null, data: null, search: '', department: '', status: 'all', drawerOpen: false, editor: null },
    employeeLifecycle: { open: false, employee: null, mode: null },
    crmDirectory: { loading: false, error: null, data: null },
    employeeProfile: { loading: false, error: null, data: null, employeeId: null, open: false },
    shifts: { loading: false, error: null, data: null },
    roster: { loading: false, error: null, data: null, from: addDays(today(), -new Date().getUTCDay()), to: addDays(today(), 6 - new Date().getUTCDay()), employeeFilter: '', departmentFilter: '', shiftFilter: '', selectedEmployeeIds: [], draft: null, preview: null, previewLoading: false, previewError: null, applying: false },
    attendance: { loading: false, error: null, data: null, from: today(), to: today(), employeeId: '', status: '', explanation: null },
    corrections: { loading: false, error: null, data: null, from: addDays(today(), -30), to: today(), drawerOpen: false, draft: null, adjustmentDrawerOpen: false, adjustmentDraft: null },
    leave: { loading: false, error: null, data: null, from: addDays(today(), -30), to: addDays(today(), 90), drawerOpen: false, override: null },
    holidays: { loading: false, error: null, data: null, drawerOpen: false },
    devices: { loading: false, error: null, data: null, drawerOpen: false },
    reports: { loading: false, error: null, data: null, month: today().slice(0, 7) },
    overtime: { loading: false, error: null, data: null, from: addDays(today(), -30), to: today(), drawerOpen: false, draft: null, candidates: null, candidatesLoading: false, candidatesError: null },
    leaveQuotas: { loading: false, error: null, data: null, year: Number(today().slice(0, 4)), drawerOpen: false, editor: null },
    shiftSwaps: { loading: false, error: null, data: null, from: addDays(today(), -30), to: today(), drawerOpen: false },
    payroll: { loading: false, error: null, data: null, detail: null, detailLoading: false, periodDrawerOpen: false, editingSlip: null, compensationLoading: false, compensationError: null, compensationQueue: null, compensationDecision: null, compensationProposal: null }
  }; }
  let hrState = createHrState();
  let hrSessionScope = null;
  let enteredHrScreen = null;
  function currentHrScope() {
    if (!state.authUser || state.role !== 'HR') return '';
    const configured = state.authUser?.screenAccess ?? state.authUser?.screen_access;
    if (!Array.isArray(configured)) return '';
    const allowed = configured.map(item => String(item || '').toLowerCase()).filter(id => HR_SCREENS.includes(id)).sort();
    if (!allowed.length) return '';
    return `${window.aureumPortalSessionKey?.() || `${state.authUser.workspace_id || ''}:${state.authUser.id || ''}:${state.role}`}|${allowed.join(',')}`;
  }
  function syncHrSession() {
    const scope = currentHrScope();
    if (scope !== hrSessionScope) { hrSessionScope = scope; hrState = createHrState(); enteredHrScreen = null; }
    return scope;
  }
  // safe week start
  const dow = new Date().getUTCDay();
  hrState.roster.from = addDays(today(), -dow);
  hrState.roster.to = addDays(today(), 6 - dow);

  // ---------------------------------------------------------------- API
  async function hrFetch(path, options = {}) {
    const scope = currentHrScope();
    if (!scope) throw new Error('HR Portal access is unavailable.');
    // apiFetch returns the parsed body and already throws on HTTP errors.
    try {
      const body = await apiFetch(`/api/hr${path}`, { cacheTtl: 0, ...options });
      if (scope !== currentHrScope()) throw new Error('HR session changed.');
      return body;
    } catch (error) {
      if (scope !== currentHrScope()) { const stale = new Error('HR session changed.'); stale.code = 'HR_STALE_SESSION'; throw stale; }
      throw error;
    }
  }

  // ---------------------------------------------------------------- route
  Object.assign(routePaths, HR_PATHS);
  Object.assign(screenForPath, HR_PATH_TO_SCREEN);

  // The application shell owns HR authorization, including early deep links.

  // ---------------------------------------------------------------- screenLabel
  const HR_LABELS = { 'hr-overview': 'HR Overview', 'hr-approvals': 'Approval Inbox', 'hr-onboarding': 'Onboarding Readiness', 'hr-offboarding': 'Offboarding Control', 'hr-audit': 'HR Audit Trail', 'hr-compliance': 'Compliance Register', 'hr-assets': 'Assets & Handover', 'hr-employees': 'Employees', 'hr-roster': 'Roster & Shifts', 'hr-attendance': 'Attendance & Leave', 'hr-corrections': 'Corrections', 'hr-leave': 'Leave', 'hr-reports': 'HR Reports', 'hr-devices': 'Devices', 'hr-overtime': 'Overtime', 'hr-leave-quotas': 'Leave Quotas', 'hr-shift-swaps': 'Shift Swaps', 'hr-payroll': 'Payroll' };
  const _origScreenLabel = window.screenLabel;
  window.screenLabel = function (id) { return HR_LABELS[id] || (_origScreenLabel ? _origScreenLabel(id) : id); };

  // ---------------------------------------------------------------- sidebar
  const HR_NAVIGATION_ITEMS = Object.freeze([
    ['hr-overview', 'HR Overview', 'home'],
    ['hr-approvals', 'Approval Inbox', 'alert'],
    ['hr-onboarding', 'Onboarding Readiness', 'workforce'],
    ['hr-offboarding', 'Offboarding Control', 'alert'],
    ['hr-audit', 'HR Audit Trail', 'chart'],
    ['hr-compliance', 'Compliance Register', 'checkin'],
    ['hr-assets', 'Assets & Handover', 'device'],
    ['hr-employees', 'Employees', 'users'],
    ['hr-roster', 'Roster & Shifts', 'calendar'],
    ['hr-shift-swaps', 'Shift Swaps', 'calendar'],
    ['hr-attendance', 'Attendance', 'chart'],
    ['hr-corrections', 'Corrections', 'chart'],
    ['hr-overtime', 'Overtime', 'chart'],
    ['hr-leave', 'Leave & Holidays', 'calendar'],
    ['hr-leave-quotas', 'Leave Quotas', 'chart'],
    ['hr-devices', 'Devices & ZKTeco', 'settings'],
    ['hr-reports', 'HR Reports', 'chart'],
    ['hr-payroll', 'Payroll', 'chart']
  ]);
  let hrNavigationOpen = null;
  let hrNavigationScope = null;
  let hrNavigationScreen = null;
  function isHrNavigationExpanded() {
    const scope = window.aureumPortalSessionKey?.() || `${state.role}:${state.authUser?.id || ''}`;
    if (scope !== hrNavigationScope) {
      hrNavigationScope = scope;
      hrNavigationOpen = null;
      hrNavigationScreen = null;
    }
    // Direct links, back/forward and new HR selections reveal the current
    // destination; an explicit collapse remains respected on that same page.
    if (hrNavigationScreen !== state.screen) {
      hrNavigationScreen = state.screen;
      if (HR_SCREENS.includes(state.screen)) hrNavigationOpen = true;
    }
    return hrNavigationOpen === null ? HR_SCREENS.includes(state.screen) : Boolean(hrNavigationOpen);
  }
  function toggleHrNavigation() {
    const fromRail = Boolean(window.isDesktopSidebarCollapsed?.());
    hrNavigationOpen = fromRail || !isHrNavigationExpanded();
    if (fromRail) {
      state.mobileSidebarOpen = true;
      window.syncSidebarCollapsedDom?.();
      if (typeof syncMobileSidebarBodyScroll9 === 'function') syncMobileSidebarBodyScroll9();
    }
    const toggle = document.querySelector('[data-hr-nav-toggle]');
    toggle?.setAttribute('aria-expanded', String(hrNavigationOpen));
    toggle?.closest('.nav-report-group')?.classList.toggle('expanded', hrNavigationOpen);
    const children = document.getElementById('hr-subnav');
    if (children) children.hidden = !hrNavigationOpen;
    toggle?.focus?.();
  }
  const _origRenderSidebarNavigation = window.renderSidebarNavigation;
  window.renderSidebarNavigation = function () {
    const main = _origRenderSidebarNavigation ? _origRenderSidebarNavigation() : '';
    if (state.role !== 'HR') return main;
    const permittedItems = HR_NAVIGATION_ITEMS.filter(([id]) => window.canAccess(id));
    if (!permittedItems.length) return main;
    const ico = id => window.AureumUI?.icon ? AureumUI.icon(id) : '';
    const active = HR_SCREENS.includes(state.screen);
    const expanded = isHrNavigationExpanded();
    const children = permittedItems.map(([id, label, iconKey]) => {
      const childActive = state.screen === id;
      return `<button type="button" class="nav-report-subitem ${childActive ? 'active' : ''}" data-screen="${id}" ${childActive ? 'aria-current="page"' : ''} title="${e(label)}"><span class="nav-report-dot" aria-hidden="true"></span><span>${e(label)}</span></button>`;
    }).join('');
    const hrGroup = `<div class="nav-report-group ${expanded ? 'expanded' : ''}"><button type="button" class="nav-item nav-report-parent ${active ? 'is-current-branch' : ''}" data-hr-nav-toggle aria-expanded="${expanded}" aria-controls="hr-subnav" aria-label="HR Portal" title="HR Portal"><span class="nav-icon" aria-hidden="true">${ico('users')}</span><span class="nav-label">HR Portal</span><span class="nav-report-chevron" aria-hidden="true"></span></button><div id="hr-subnav" class="nav-report-submenu" role="group" aria-label="HR Portal sections" ${expanded ? '' : 'hidden'}>${children}</div></div>`;
    return main + hrGroup;
  };

  // ---------------------------------------------------------------- content
  function renderHrOverview() {
    const { loading, error, data, date } = hrState.overview;
    const dateControl = `<label class="hr-date-control"><span>${hrIcon('calendar')}</span><input type="date" value="${e(date)}" data-hr-overview-date aria-label="Overview date" /></label>`;
    const heading = `<section class="hr-overview-hero"><div class="hr-hero-grid"><div class="hr-hero-copy"><div class="hr-hero-eyebrow"><span class="hr-live-dot" aria-hidden="true"></span> Workforce operations <span class="hr-hero-divider" aria-hidden="true"></span> Asia/Karachi</div><h1>Workforce command center</h1><p>Make confident decisions from the people, attendance and device signals that need attention today.</p><div class="hr-hero-meta"><span>${hrIcon('calendar')} ${e(pakistanDateLabel(date))}</span><span>${hrIcon('pulse')} Live operational snapshot</span></div></div><div class="hr-hero-actions">${dateControl}<button type="button" class="hr-quiet-button" data-hr-refresh-overview>${hrIcon('refresh')} Refresh</button><button type="button" class="btn btn-gold hr-hero-primary" data-screen="hr-employees">${hrIcon('workforce')} Add employee</button></div></div></section>`;
    if (loading) return `<div class="hr-saas">${heading}${renderOverviewLoading()}</div>`;
    if (error) return `<div class="hr-saas">${heading}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert', 'hr-message-icon')}</div><div><strong>Today's workforce snapshot could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-refresh-overview data-hr-retry>Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas">${heading}<section class="hr-overview-message"><div>${hrIcon('pulse', 'hr-message-icon')}</div><div><strong>Your HR workspace is ready.</strong><p>Choose a Pakistan date or refresh the screen to load the workforce snapshot.</p></div><button type="button" class="btn btn-gold" data-hr-refresh-overview>Load snapshot</button></section></div>`;

    const summary = data.summary || {};
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const present = n(summary.present);
    const scheduled = n(summary.scheduled_days || summary.employees);
    const late = n(summary.late);
    const absent = n(summary.absent);
    const missingPunch = n(summary.missing_punch);
    const leave = n(summary.leave);
    const attention = late + absent + missingPunch;
    const coverage = scheduled ? Math.min(100, Math.round((present / scheduled) * 100)) : 0;
    const deviceTotal = n(data.devices?.total);
    const onlineDevices = n(data.devices?.online);
    const pendingDevices = n(data.devices?.pending);
    const attentionRows = rows.filter(row => ['Absent', 'Missing punch', 'Late', 'Half day'].includes(row.status)).sort((a, b) => {
      const priority = { 'Missing punch': 0, Absent: 1, Late: 2, 'Half day': 3 };
      return (priority[a.status] ?? 9) - (priority[b.status] ?? 9) || String(a.employee_name || '').localeCompare(String(b.employee_name || ''));
    }).slice(0, 5);
    const recentPunches = (data.recent_punches || []).slice(0, 5);
    const metric = ({ icon, tone, label, value, detail, screen }) => `<button type="button" class="hr-metric-card hr-metric-${tone}" data-screen="${e(screen)}"><span class="hr-metric-icon">${hrIcon(icon)}</span><span class="hr-metric-copy"><span class="hr-metric-label">${e(label)}</span><strong>${e(value)}</strong><small>${e(detail)}</small></span><span class="hr-metric-arrow">${hrIcon('arrow')}</span></button>`;
    const priorityItem = ({ icon, tone, label, value, detail, screen }) => `<button type="button" class="hr-priority-item" data-screen="${e(screen)}"><span class="hr-priority-icon hr-priority-${tone}">${hrIcon(icon)}</span><span><strong>${e(label)}</strong><small>${e(detail)}</small></span><b>${e(value)}</b>${hrIcon('arrow', 'hr-priority-arrow')}</button>`;
    const statusCopy = row => row.status === 'Late' ? `${n(row.late_minutes)} min late` : row.status === 'Missing punch' ? 'Check in/out needs review' : row.status === 'Absent' ? 'No qualifying attendance' : 'Worked below half-day threshold';

    return `<div class="hr-saas">${heading}
      <section class="hr-metric-grid" aria-label="Workforce metrics">
        ${metric({ icon: 'workforce', tone: 'navy', label: 'Scheduled today', value: scheduled, detail: `${rows.length || scheduled} attendance records`, screen: 'hr-attendance' })}
        ${metric({ icon: 'checkin', tone: 'emerald', label: 'Checked in', value: present, detail: late ? `${late} arrived after grace` : 'On time and accounted for', screen: 'hr-attendance' })}
        ${metric({ icon: 'alert', tone: attention ? 'amber' : 'slate', label: 'Needs attention', value: attention, detail: attention ? `${absent} absent · ${missingPunch} missing punch` : 'No attendance exceptions', screen: 'hr-attendance' })}
        ${metric({ icon: 'calendar', tone: 'violet', label: 'On approved leave', value: leave, detail: `${n(data.pending_leaves)} requests awaiting review`, screen: 'hr-leave' })}
        ${metric({ icon: 'device', tone: pendingDevices ? 'amber' : 'blue', label: 'Device health', value: deviceTotal ? `${onlineDevices}/${deviceTotal}` : '—', detail: pendingDevices ? `${pendingDevices} terminal${pendingDevices === 1 ? '' : 's'} pending` : 'Terminals reporting normally', screen: 'hr-devices' })}
      </section>
      <section class="hr-overview-layout">
        <article class="hr-panel hr-readiness-panel"><div class="hr-panel-heading"><div><span class="hr-panel-kicker">Coverage</span><h2>Workforce readiness</h2><p>Attendance coverage for ${e(pakistanDateLabel(date, { day: 'numeric', month: 'long', year: 'numeric' }))}.</p></div><button type="button" class="hr-panel-link" data-screen="hr-attendance">Open attendance ${hrIcon('arrow')}</button></div><div class="hr-readiness-body"><div class="hr-coverage-ring" style="--hr-coverage:${coverage}"><div><strong>${coverage}%</strong><span>accounted for</span></div></div><div class="hr-readiness-copy"><strong>${present} of ${scheduled || rows.length || 0} scheduled colleagues are accounted for.</strong><p>${attention ? `${attention} record${attention === 1 ? '' : 's'} needs a decision before end of day.` : 'No late, absent or missing-punch items currently need attention.'}</p><div class="hr-progress"><span style="width:${coverage}%"></span></div><div class="hr-progress-labels"><span>Checked in</span><span>${present}/${scheduled || rows.length || 0}</span></div></div></div><div class="hr-readiness-breakdown"><span><i class="hr-breakdown-emerald"></i>Present <b>${present}</b></span><span><i class="hr-breakdown-amber"></i>Late <b>${late}</b></span><span><i class="hr-breakdown-red"></i>Absent <b>${absent}</b></span><span><i class="hr-breakdown-slate"></i>Missing punch <b>${missingPunch}</b></span></div></article>
        <article class="hr-panel hr-priority-panel"><div class="hr-panel-heading"><div><span class="hr-panel-kicker">Action center</span><h2>Priorities for HR</h2><p>Resolve the highest-impact records first.</p></div></div><div class="hr-priority-list">${priorityItem({ icon: 'alert', tone: 'red', label: 'Attendance exceptions', value: attention, detail: attention ? 'Late, absence and missing-punch records' : 'Everything is clear', screen: 'hr-attendance' })}${priorityItem({ icon: 'calendar', tone: 'violet', label: 'Leave approvals', value: n(data.pending_leaves), detail: n(data.pending_leaves) ? 'Requests waiting for a decision' : 'No approval queue', screen: 'hr-leave' })}${priorityItem({ icon: 'device', tone: pendingDevices ? 'amber' : 'blue', label: 'Device attention', value: pendingDevices, detail: pendingDevices ? 'Terminals waiting for approval' : 'All terminals are cleared', screen: 'hr-devices' })}</div></article>
      </section>
      <section class="hr-overview-layout hr-overview-bottom">
        <article class="hr-panel hr-attention-panel"><div class="hr-panel-heading"><div><span class="hr-panel-kicker">Exceptions</span><h2>Attendance that needs review</h2><p>Focused queue—only the records needing an HR decision.</p></div><button type="button" class="hr-panel-link" data-screen="hr-attendance">View all ${hrIcon('arrow')}</button></div>${attentionRows.length ? `<div class="hr-attention-list">${attentionRows.map(row => `<button type="button" class="hr-attention-row" data-screen="hr-attendance"><span class="hr-avatar">${e(String(row.employee_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?')}</span><span class="hr-attention-person"><strong>${e(row.employee_name || 'Unnamed employee')}</strong><small>${e(row.department || 'No department')} · ${e(row.shift_name || 'Shift not assigned')}</small></span><span class="hr-attention-status">${statusBadge(row.status)}<small>${e(statusCopy(row))}</small></span>${hrIcon('arrow', 'hr-row-arrow')}</button>`).join('')}</div>` : `<div class="hr-empty-inline"><span>${hrIcon('checkin')}</span><div><strong>No exceptions at the moment.</strong><p>Late, absent, half-day and missing-punch records will appear here.</p></div></div>`}</article>
        <article class="hr-panel hr-punches-panel"><div class="hr-panel-heading"><div><span class="hr-panel-kicker">Live activity</span><h2>Recent verified punches</h2><p>Latest device events across the organization.</p></div><button type="button" class="hr-panel-link" data-screen="hr-devices">Devices ${hrIcon('arrow')}</button></div>${recentPunches.length ? `<div class="hr-punch-timeline">${recentPunches.map((punch, index) => `<div class="hr-punch-event"><span class="hr-punch-dot ${index === 0 ? 'is-latest' : ''}"></span><time>${e(punch.local_time || '—')}</time><div><strong>${e(punch.employee_name || 'Unmatched PIN')}</strong><small>${punch.employee_name ? `PIN ${e(punch.device_pin || '—')}` : `PIN ${e(punch.device_pin || '—')} needs matching`}</small></div></div>`).join('')}</div>` : `<div class="hr-empty-inline"><span>${hrIcon('clock')}</span><div><strong>No verified punches yet.</strong><p>When the device receives a valid clock-in, it will appear here.</p></div></div>`}</article>
      </section>
    </div>`;
  }

  function renderOverviewLoading() {
    return `<section class="hr-overview-skeleton" aria-label="Loading workforce snapshot"><div class="hr-skeleton-metric-grid">${Array.from({ length: 5 }, () => '<span class="hr-skeleton hr-skeleton-metric"></span>').join('')}</div><div class="hr-skeleton-panels"><span class="hr-skeleton hr-skeleton-panel"></span><span class="hr-skeleton hr-skeleton-panel"></span></div></section>`;
  }

  function renderHrWorkspaceHeader({ eyebrow, title, description, actions = '', meta = '' }) {
    return `<section class="hr-workspace-header"><div class="hr-workspace-copy"><span class="hr-workspace-eyebrow">${e(eyebrow)}</span><h1>${e(title)}</h1><p>${e(description)}</p>${meta ? `<div class="hr-workspace-meta">${meta}</div>` : ''}</div><div class="hr-workspace-actions">${actions}</div></section>`;
  }

  function renderHrWorkspaceTabs(tabs) {
    return `<nav class="hr-workspace-tabs" aria-label="HR workspace views">${tabs.map(tab => `<button type="button" class="hr-workspace-tab ${state.screen === tab.screen ? 'active' : ''}" data-screen="${e(tab.screen)}" ${state.screen === tab.screen ? 'aria-current="page"' : ''}>${hrIcon(tab.icon || 'pulse')}<span>${e(tab.label)}</span></button>`).join('')}</nav>`;
  }
  const ATTENDANCE_WORKSPACE_TABS = Object.freeze([
    { screen: 'hr-attendance', label: 'Attendance', icon: 'checkin' },
    { screen: 'hr-corrections', label: 'Corrections', icon: 'alert' },
    { screen: 'hr-overtime', label: 'Overtime', icon: 'clock' },
    { screen: 'hr-leave', label: 'Leave & holidays', icon: 'calendar' },
    { screen: 'hr-leave-quotas', label: 'Leave quotas', icon: 'pulse' }
  ]);

  function renderHrEmployees() {
    const { loading, error, data, search, department, status, drawerOpen, editor } = hrState.employees;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'People directory',
      title: 'Employees',
      description: 'The authoritative home for employee identity, employment and attendance setup.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-clear-employee-filters>${hrIcon('refresh')} Reset filters</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-employee">${hrIcon('workforce')} Add employee</button>`,
      meta: `<span>${hrIcon('pulse')} Employee master</span><span>${hrIcon('calendar')} Pakistan-time workforce</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-directory-skeleton"><span class="hr-skeleton hr-skeleton-directory"></span><span class="hr-skeleton hr-skeleton-directory"></span><span class="hr-skeleton hr-skeleton-directory"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert', 'hr-message-icon')}</div><div><strong>The employee directory could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-reload-employees>Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('workforce', 'hr-message-icon')}</div><div><strong>Your people directory is ready.</strong><p>Load the employee records to begin managing the workforce.</p></div><button type="button" class="btn btn-gold" data-hr-reload-employees>Load employees</button></section></div>`;

    const departments = [...new Set(data.map(employee => String(employee.department || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const query = String(search || '').trim().toLocaleLowerCase();
    const employees = data.filter(employee => {
      const matchesSearch = !query || [employee.full_name, employee.employee_code, employee.department, employee.designation, employee.device_pin].some(value => String(value || '').toLocaleLowerCase().includes(query));
      const matchesDepartment = !department || employee.department === department;
      const matchesStatus = status === 'all' || String(employee.status || 'Active').toLocaleLowerCase() === status;
      return matchesSearch && matchesDepartment && matchesStatus;
    });
    const active = data.filter(employee => employee.status === 'Active').length;
    const pinLinked = data.filter(employee => employee.device_pin).length;
    const crmUnlinked = data.filter(employee => !employee.crm_user_key).length;
    const initials = employee => String(employee.full_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const stat = (value, label, tone) => `<article class="hr-mini-stat hr-mini-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span></article>`;
    const row = employee => `<article class="hr-directory-row"><button type="button" class="hr-directory-primary" data-hr-action="edit-employee" data-id="${e(employee.id)}"><span class="hr-directory-avatar">${e(initials(employee))}</span><span class="hr-directory-person"><strong>${e(employee.full_name || 'Unnamed employee')}</strong><small>${e(employee.employee_code || 'No employee code')} · ${e(employee.designation || 'Designation pending')}</small></span></button><div class="hr-directory-cell"><span>Department</span><strong>${e(employee.department || 'Unassigned')}</strong></div><div class="hr-directory-cell"><span>Attendance setup</span><strong>${employee.device_pin ? `PIN ${e(employee.device_pin)}` : 'No device PIN'}</strong></div><div class="hr-directory-cell"><span>CRM link</span><strong class="${employee.crm_user_key ? 'hr-text-positive' : 'hr-text-muted'}">${employee.crm_user_key ? 'Connected' : 'Not linked'}</strong></div><div class="hr-directory-status">${statusBadge(employee.status || 'Active')}</div><button type="button" class="hr-directory-edit" data-hr-action="edit-employee" data-id="${e(employee.id)}" aria-label="Edit ${e(employee.full_name || 'employee')}">${hrIcon('arrow')}</button></article>`;
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-directory-overview"><div class="hr-mini-stat-grid">${stat(data.length, 'Total employees', 'navy')}${stat(active, 'Active employees', 'emerald')}${stat(pinLinked, 'Device PIN linked', 'blue')}${stat(crmUnlinked, 'CRM account unlinked', 'amber')}</div><div class="hr-directory-context"><span class="hr-directory-context-dot"></span><span>${employees.length === data.length ? `${data.length} employee${data.length === 1 ? '' : 's'} in the directory` : `${employees.length} of ${data.length} employees shown`}</span></div></section><section class="hr-directory-panel"><div class="hr-directory-toolbar"><label class="hr-search-control">${hrIcon('pulse')}<input type="search" value="${e(search)}" data-hr-employee-search placeholder="Search name, code, department or PIN" aria-label="Search employees" /></label><label class="hr-select-control"><span>Department</span><select data-hr-employee-department><option value="">All departments</option>${departments.map(value => `<option value="${e(value)}" ${department === value ? 'selected' : ''}>${e(value)}</option>`).join('')}</select></label><label class="hr-select-control"><span>Status</span><select data-hr-employee-status><option value="all" ${status === 'all' ? 'selected' : ''}>All statuses</option><option value="active" ${status === 'active' ? 'selected' : ''}>Active</option><option value="inactive" ${status === 'inactive' ? 'selected' : ''}>Inactive</option></select></label></div><div class="hr-directory-heading"><div><h2>Employee directory</h2><p>Open a profile to update employment and attendance configuration.</p></div><span>${employees.length} visible</span></div>${employees.length ? `<div class="hr-directory-list">${employees.map(row).join('')}</div>` : `<div class="hr-empty-directory"><span>${hrIcon('workforce')}</span><div><strong>${data.length ? 'No employees match this view.' : 'No employees yet.'}</strong><p>${data.length ? 'Try removing a filter or add a new employee record.' : 'Create a new employee record to begin the directory.'}</p></div><button type="button" class="btn btn-secondary" data-hr-clear-employee-filters>Clear filters</button></div>`}</section>${renderEffectivePremiumEmployeeDrawer(editor, drawerOpen)}`;
  }

  function renderLegacyPremiumEmployeeDrawer(emp = null, open = false) {
    const title = emp ? 'Edit employee' : 'Add employee';
    return `<div class="drawer-backdrop" id="hr-employee-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-employee-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">${emp ? 'Employee profile' : 'New employee'}</div><h3>${title}</h3><p>${emp ? 'Update the authoritative workforce record. Changes remain visible to HR only.' : 'Create the employee record before assigning roster, attendance and leave data.'}</p></div><button data-hr-close-drawer aria-label="Close">×</button></div><form data-hr-employee-form><section class="hr-drawer-section"><h4>Identity and employment</h4><div class="form-field"><label>Full name *</label><input name="full_name" value="${e(emp?.full_name || '')}" required /></div><div class="form-grid"><div class="form-field"><label>Employee code</label><input name="employee_code" value="${e(emp?.employee_code || '')}" placeholder="e.g. AUR-104" /></div><div class="form-field"><label>Joining date</label><input name="joined_on" type="date" value="${e(emp?.joined_on || '')}" /></div></div><div class="form-grid"><div class="form-field"><label>Department</label><input name="department" value="${e(emp?.department || '')}" /></div><div class="form-field"><label>Designation</label><input name="designation" value="${e(emp?.designation || '')}" /></div></div><div class="form-field"><label>Phone</label><input name="phone" value="${e(emp?.phone || '')}" inputmode="tel" /></div></section><section class="hr-drawer-section"><h4>Attendance configuration</h4><div class="form-grid"><div class="form-field"><label>Device PIN</label><input name="device_pin" value="${e(emp?.device_pin || '')}" pattern="[0-9A-Za-z]{1,24}" placeholder="Optional biometric PIN" /></div><div class="form-field"><label>Employment status</label><select name="status"><option ${emp?.status !== 'Inactive' ? 'selected' : ''}>Active</option><option ${emp?.status === 'Inactive' ? 'selected' : ''}>Inactive</option></select></div></div><p class="hr-form-help">A device PIN links future terminal punches; it does not overwrite original device history.</p></section><input type="hidden" name="id" value="${e(emp?.id || '')}" /><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">${emp ? 'Save employee' : 'Create employee'}</button></div></form></aside></div>`;
  }

  function renderLegacyEmployeeProfileDrawer(emp = null, open = false) {
    const title = emp ? 'Edit employee' : 'Add employee';
    const crmUsers = hrState.crmDirectory.data || [];
    const crmOptions = crmUsers.map(user => {
      const unavailable = user.linked_employee_id && String(user.linked_employee_id) !== String(emp?.id || '');
      const descriptor = [String(user.role || 'user').replace(/_/g, ' '), user.team_name, user.status].filter(Boolean).join(' · ');
      return `<option value="${e(user.id)}" ${String(emp?.crm_user_key || '') === String(user.id) ? 'selected' : ''} ${unavailable ? 'disabled' : ''}>${e(user.full_name)}${descriptor ? ` — ${e(descriptor)}` : ''}${unavailable ? ` — linked to ${e(user.linked_employee_name || 'employee')}` : ''}</option>`;
    }).join('');
    const crmHelp = hrState.crmDirectory.loading ? 'Loading the live CRM user directory…' : (hrState.crmDirectory.error ? 'CRM directory is temporarily unavailable. You can save this profile without an account link.' : 'Link one CRM login to this employee. A CRM login can be linked to only one employee.');
    return `<div class="drawer-backdrop" id="hr-employee-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-employee-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">${emp ? 'Employee profile' : 'New employee'}</div><h3>${title}</h3><p>${emp ? 'Update the authoritative workforce record. Changes remain visible to HR only.' : 'Create the employee record before assigning roster, attendance and leave data.'}</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-employee-form><section class="hr-drawer-section"><h4>Identity and employment</h4><div class="form-field"><label>Full name *</label><input name="full_name" value="${e(emp?.full_name || '')}" required /></div><div class="form-grid"><div class="form-field"><label>Employee code</label><input name="employee_code" value="${e(emp?.employee_code || '')}" placeholder="e.g. AUR-104" /></div><div class="form-field"><label>Joining date</label><input name="joined_on" type="date" value="${e(emp?.joined_on || '')}" /></div></div><div class="form-grid"><div class="form-field"><label>Department</label><input name="department" value="${e(emp?.department || '')}" /></div><div class="form-field"><label>Designation</label><input name="designation" value="${e(emp?.designation || '')}" /></div></div><div class="form-field"><label>Phone</label><input name="phone" value="${e(emp?.phone || '')}" inputmode="tel" /></div></section><section class="hr-drawer-section"><h4>CRM account link</h4><div class="form-field"><label>CRM user account</label><select name="crm_user_key" ${hrState.crmDirectory.loading ? 'disabled' : ''}><option value="">No CRM user link</option>${crmOptions}</select></div><p class="hr-form-help">${e(crmHelp)}</p></section><section class="hr-drawer-section"><h4>Attendance configuration</h4><div class="form-grid"><div class="form-field"><label>Device PIN</label><input name="device_pin" value="${e(emp?.device_pin || '')}" pattern="[0-9A-Za-z]{1,24}" placeholder="Optional biometric PIN" /></div><div class="form-field"><label>Employment status</label><select name="status"><option ${emp?.status !== 'Inactive' ? 'selected' : ''}>Active</option><option ${emp?.status === 'Inactive' ? 'selected' : ''}>Inactive</option></select></div></div><p class="hr-form-help">A device PIN links future terminal punches; it does not overwrite original device history.</p></section><input type="hidden" name="id" value="${e(emp?.id || '')}" /><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">${emp ? 'Save employee' : 'Create employee'}</button></div></form></aside></div>`;
  }

  function renderObsoletePremiumEmployeeDrawer(emp = null, open = false) {
    const salary = n(emp?.basic_salary);
    const base = renderLegacyEmployeeProfileDrawer(emp, open);
    const shifts = (hrState.shifts.data || []).filter(shift => shift.status !== 'Inactive');
    const shiftSection = window.canAccess('hr-roster') ? `<section class="hr-drawer-section"><h4>Primary working shift</h4><div class="form-field"><label>Default shift</label><select name="shift_id" ${hrState.shifts.loading ? 'disabled' : ''}><option value="">No default shift</option>${shifts.map(shift => `<option value="${e(shift.id)}" ${String(emp?.shift_id || '') === String(shift.id) ? 'selected' : ''}>${e(shift.name)} (${e(shift.start_time)}–${e(shift.end_time)})</option>`).join('')}</select></div><p class="hr-form-help">This is the employee's default schedule. Daily roster changes still take priority. ${hrState.shifts.loading ? 'Loading available shifts.' : hrState.shifts.error ? 'Shift list is temporarily unavailable.' : ''}</p></section>` : '';
    const payrollSection = window.canAccess('hr-payroll') ? `<section class="hr-drawer-section"><h4>Payroll configuration</h4><div class="form-field"><label>Monthly base salary (PKR)</label><input name="basic_salary" type="number" min="0" step="0.01" inputmode="decimal" value="${e(salary)}" /></div><p class="hr-form-help">Used only when a new payroll draft is computed. HR can update it here; it is not exposed to CRM sales users.</p></section>` : '';
    return base.replace('</section><input type="hidden" name="id"', `</section>${shiftSection}${payrollSection}<input type="hidden" name="id"`) + renderEmployee360Drawer();
  }

  function renderEffectiveEmployeeProfileDrawer(emp = null, open = false) {
    const isExisting = Boolean(emp?.id);
    const crmUsers = hrState.crmDirectory.data || [];
    const crmOptions = crmUsers.map(user => {
      const unavailable = user.linked_employee_id && String(user.linked_employee_id) !== String(emp?.id || '');
      const descriptor = [String(user.role || 'user').replace(/_/g, ' '), user.team_name, user.status].filter(Boolean).join(' � ');
      return `<option value="${e(user.id)}" ${String(emp?.crm_user_key || '') === String(user.id) ? 'selected' : ''} ${unavailable ? 'disabled' : ''}>${e(user.full_name)}${descriptor ? ` - ${e(descriptor)}` : ''}${unavailable ? ` - linked to ${e(user.linked_employee_name || 'employee')}` : ''}</option>`;
    }).join('');
    const crmHelp = hrState.crmDirectory.loading ? 'Loading the live CRM user directory.' : (hrState.crmDirectory.error ? 'CRM directory is temporarily unavailable. You can save this identity record without an account link.' : 'Link one CRM login to this employee. A CRM login can be linked to only one employee.');
    const initialTerms = !isExisting ? `<section class="hr-drawer-section"><h4>First employment episode</h4><div class="form-grid"><div class="form-field"><label>Joining date *</label><input name="joined_on" type="date" value="${e(emp?.joined_on || today())}" required /></div><div class="form-field"><label>Device PIN</label><input name="device_pin" value="${e(emp?.device_pin || '')}" pattern="[0-9A-Za-z]{1,24}" placeholder="Optional biometric PIN" /></div></div><div class="form-grid"><div class="form-field"><label>Department</label><input name="department" value="${e(emp?.department || '')}" /></div><div class="form-field"><label>Designation</label><input name="designation" value="${e(emp?.designation || '')}" /></div></div><p class="hr-form-help">These are the opening terms. Later employment changes must be scheduled with an effective date so attendance and payroll history stay reliable.</p></section>` : `<section class="hr-drawer-section hr-effective-change-panel"><h4>Effective-dated workforce changes</h4><p class="hr-form-help">Employment status, role, shift, and device PIN are historical records. Schedule a dated change instead of overwriting the current record.</p><div class="hr-effective-change-actions"><button type="button" data-hr-action="schedule-job-history" data-id="${e(emp.id)}">Role or shift</button><button type="button" data-hr-action="schedule-pin-history" data-id="${e(emp.id)}">Device PIN</button>${emp.status === 'Active' ? `<button type="button" data-hr-action="separate-employee" data-id="${e(emp.id)}">End employment</button>` : `<button type="button" data-hr-action="rehire-employee" data-id="${e(emp.id)}">Start rehire</button>`}${window.canAccess('hr-payroll') ? `<button type="button" data-hr-action="propose-compensation" data-id="${e(emp.id)}">Propose salary change</button>` : ''}</div></section>`;
    return `<div class="drawer-backdrop" id="hr-employee-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-employee-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">${isExisting ? 'Employee identity' : 'New employee'}</div><h3>${isExisting ? 'Edit employee identity' : 'Add employee'}</h3><p>${isExisting ? 'Identity and CRM-link changes are saved here. Employment terms retain their own effective-dated history.' : 'Create a stable employee identity and the first dated employment episode.'}</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-employee-form><section class="hr-drawer-section"><h4>Identity</h4><div class="form-field"><label>Full name *</label><input name="full_name" value="${e(emp?.full_name || '')}" required /></div><div class="form-grid"><div class="form-field"><label>Employee code</label><input name="employee_code" value="${e(emp?.employee_code || '')}" placeholder="e.g. AUR-104" /></div><div class="form-field"><label>Phone</label><input name="phone" value="${e(emp?.phone || '')}" inputmode="tel" /></div></div></section><section class="hr-drawer-section"><h4>CRM account link</h4><div class="form-field"><label>CRM user account</label><select name="crm_user_key" ${hrState.crmDirectory.loading ? 'disabled' : ''}><option value="">No CRM user link</option>${crmOptions}</select></div><p class="hr-form-help">${e(crmHelp)}</p></section>${initialTerms}<input type="hidden" name="id" value="${e(emp?.id || '')}" /><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">${isExisting ? 'Save identity' : 'Create employee'}</button></div></form></aside></div>`;
  }

  function renderEffectivePremiumEmployeeDrawer(emp = null, open = false) {
    const base = renderEffectiveEmployeeProfileDrawer(emp, open);
    const isNew = !emp?.id;
    const shifts = (hrState.shifts.data || []).filter(shift => shift.status !== 'Inactive');
    const openingShift = isNew && window.canAccess('hr-roster') ? `<section class="hr-drawer-section"><h4>Opening shift</h4><div class="form-field"><label>Default shift</label><select name="shift_id" ${hrState.shifts.loading ? 'disabled' : ''}><option value="">No default shift</option>${shifts.map(shift => `<option value="${e(shift.id)}">${e(shift.name)} (${e(shift.start_time)}-${e(shift.end_time)})</option>`).join('')}</select></div><p class="hr-form-help">This is the default schedule for the first employment episode. Later changes use their own effective date; daily roster overrides still take priority.</p></section>` : '';
    const openingCompensation = isNew && window.canAccess('hr-payroll') ? `<section class="hr-drawer-section"><h4>Opening compensation</h4><div class="form-field"><label>Monthly base salary (PKR)</label><input name="basic_salary" type="number" min="0" step="0.01" inputmode="decimal" value="0" /></div><p class="hr-form-help">This amount is recorded for the first employment episode. A future salary change requires a separate Payroll reviewer.</p></section>` : '';
    return base.replace('<input type="hidden" name="id"', `${openingShift}${openingCompensation}<input type="hidden" name="id"`) + renderEmployeeLifecycleDrawer() + renderEffectiveEmployee360Drawer();
  }

  function renderEmployeeLifecycleDrawer() {
    const { open, employee, mode } = hrState.employeeLifecycle;
    if (!open || !employee || !mode) return '<div class="drawer-backdrop" id="hr-employee-lifecycle-drawer" hidden></div>';
    const shifts = (hrState.shifts.data || []).filter(shift => shift.status !== 'Inactive');
    const shiftOptions = `<option value="">No default shift</option>${shifts.map(shift => `<option value="${e(shift.id)}" ${String(employee.shift_id || '') === String(shift.id) ? 'selected' : ''}>${e(shift.name)} (${e(shift.start_time)}-${e(shift.end_time)})</option>`).join('')}`;
    const dateInput = (name, label, value = today()) => `<div class="form-field"><label>${e(label)} *</label><input type="date" name="${e(name)}" value="${e(value)}" required /></div>`;
    const jobFields = `<div class="form-grid"><div class="form-field"><label>Department</label><input name="department" value="${e(employee.department || '')}" /></div><div class="form-field"><label>Designation</label><input name="designation" value="${e(employee.designation || '')}" /></div></div>${window.canAccess('hr-roster') ? `<div class="form-field"><label>Default shift</label><select name="shift_id">${shiftOptions}</select></div>` : ''}`;
    const pinFields = `<div class="form-field"><label>Device PIN</label><input name="device_pin" value="${e(employee.device_pin || '')}" pattern="[0-9A-Za-z]{1,24}" placeholder="Optional biometric PIN" /></div><label class="hr-effective-checkbox"><input type="checkbox" name="clear_pin" /> Remove the current PIN from this date</label>`;
    const configuration = {
      job: { eyebrow: 'Effective employment terms', title: 'Schedule role or shift change', description: 'This creates a dated role, department, designation, and shift record while preserving previous attendance context.', body: `${dateInput('effective_from', 'Effective from')}${jobFields}`, submit: 'Schedule change' },
      pin: { eyebrow: 'Effective biometric mapping', title: 'Schedule device PIN change', description: 'Past terminal punches keep their existing mapping. The selected PIN applies only from the effective date.', body: `${dateInput('effective_from', 'Effective from')}${pinFields}`, submit: 'Schedule PIN change' },
      separate: { eyebrow: 'Employment episode', title: 'End employment episode', description: 'This ends employment without deleting identity, payroll, attendance, or audit history. Choose the first day the person is no longer active.', body: `${dateInput('effective_on', 'First inactive date')}<div class="form-field"><label>Separation reason *</label><textarea name="separation_reason" rows="3" maxlength="500" required placeholder="Record the documented HR reason"></textarea></div>`, submit: 'End employment' },
      rehire: { eyebrow: 'Employment episode', title: 'Start rehire episode', description: 'The employee keeps the same identity and employee code. A new employment episode begins on the selected date.', body: `${dateInput('started_on', 'Rehire start date')}${jobFields}${pinFields}`, submit: 'Start rehire' },
      compensation: { eyebrow: 'Controlled compensation', title: 'Propose salary change', description: 'A different Payroll reviewer must approve this proposal before it affects payroll. Salary changes only take effect on the first day of a future payroll month.', body: `${dateInput('effective_from', 'Effective from (future month start)', nextPayrollMonthStart())}<div class="form-field"><label>Monthly base salary (PKR) *</label><input name="monthly_basic_salary" type="number" min="0" step="0.01" inputmode="decimal" required /></div><div class="form-field"><label>Reason *</label><textarea name="reason" rows="3" maxlength="500" required placeholder="Why is this change required?"></textarea></div>`, submit: 'Submit for Payroll review' }
    }[mode];
    if (!configuration) return '';
    return `<div class="drawer-backdrop" id="hr-employee-lifecycle-drawer"><aside class="drawer hr-employee-drawer hr-lifecycle-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">${e(configuration.eyebrow)}</div><h3>${e(configuration.title)}</h3><p>${e(configuration.description)}</p></div><button type="button" data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-lifecycle-form data-mode="${e(mode)}"><input type="hidden" name="employee_id" value="${e(employee.id)}" /><section class="hr-drawer-section"><h4>${e(employee.full_name || 'Employee')}</h4>${configuration.body}</section><div class="hr-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Cancel</button><button type="submit" class="btn btn-gold">${e(configuration.submit)}</button></div></form></aside></div>`;
  }

  function renderEffectiveEmployee360Drawer() {
    const { open, loading, error, data } = hrState.employeeProfile;
    const base = renderEmployee360Drawer();
    if (!open || loading || error || !data) return base;
    const employee = data.employee || {};
    const history = data.employment_history || {};
    const episodes = Array.isArray(history.episodes) ? history.episodes : [];
    const jobTerms = Array.isArray(history.job_terms) ? history.job_terms : [];
    const pins = Array.isArray(history.pins) ? history.pins : [];
    const maySeeCompensation = window.canAccess('hr-payroll') && Array.isArray(history.compensation);
    const compensation = maySeeCompensation ? history.compensation : [];
    const timeline = [];
    episodes.forEach(row => {
      if (row.started_on) timeline.push({ date: row.started_on, type: 'episode', title: 'Employment episode started', detail: row.status === 'Legacy inactive' ? 'Legacy employment baseline needs verification' : 'Employment terms became active' });
      if (row.ended_on) timeline.push({ date: row.ended_on, type: 'separation', title: 'Employment episode ended', detail: row.separation_reason || 'Employment separation recorded' });
    });
    jobTerms.forEach(row => timeline.push({ date: row.effective_from, type: 'job', title: 'Role terms changed', detail: [row.department, row.designation].filter(Boolean).join(' � ') || 'Workforce terms updated' }));
    pins.forEach(row => timeline.push({ date: row.effective_from, type: 'pin', title: row.device_pin ? 'Device PIN scheduled' : 'Device PIN removed', detail: row.device_pin ? 'Future biometric punch mapping updated' : 'Future biometric punch mapping removed' }));
    compensation.forEach(row => timeline.push({ date: row.effective_from, type: 'compensation', title: row.approval_status === 'approved' ? 'Salary change approved' : row.approval_status === 'rejected' ? 'Salary change rejected' : 'Salary change awaiting review', detail: row.approval_status === 'approved' ? `Monthly base: PKR ${Math.round(n(row.monthly_basic_salary)).toLocaleString('en-PK')}` : (row.reason || 'Payroll review required') }));
    timeline.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || a.type.localeCompare(b.type));
    const timelineRows = timeline.length ? `<div class="hr-employment-timeline">${timeline.slice(0, 20).map(item => `<div class="hr-employment-timeline-item is-${e(item.type)}"><span></span><time>${e(pakistanDateLabel(item.date, { day: 'numeric', month: 'short', year: 'numeric' }))}</time><div><strong>${e(item.title)}</strong><small>${e(item.detail)}</small></div></div>`).join('')}</div>` : '<p class="hr-employee-360-empty">No verified dated changes are recorded yet. The baseline remains visible until HR verifies it.</p>';
    const actionButtons = window.canAccess('hr-employees') ? `<div class="hr-employment-actions"><button type="button" data-hr-action="schedule-job-history" data-id="${e(employee.id)}">Schedule role / shift</button><button type="button" data-hr-action="schedule-pin-history" data-id="${e(employee.id)}">Schedule PIN</button>${employee.status === 'Active' ? `<button type="button" data-hr-action="separate-employee" data-id="${e(employee.id)}">End employment</button>` : `<button type="button" data-hr-action="rehire-employee" data-id="${e(employee.id)}">Start rehire</button>`}${maySeeCompensation ? `<button type="button" data-hr-action="propose-compensation" data-id="${e(employee.id)}">Propose salary</button>` : ''}</div>` : '';
    const stateLabel = history.history_state === 'verified' ? 'Verified effective history' : 'Legacy baseline � review before relying on historical dates';
    const employmentSection = `<section class="hr-employee-360-section hr-employment-history"><div class="hr-employee-360-heading"><div><span>${e(stateLabel)}</span><h4>Employment timeline</h4></div>${maySeeCompensation ? '<button type="button" data-screen="hr-payroll">Open Payroll</button>' : ''}</div>${timelineRows}${actionButtons}</section>`;
    return base.replace('</aside></div>', `${employmentSection}</aside></div>`);
  }

  function renderEmployee360Drawer() {
    const { open, loading, error, data } = hrState.employeeProfile;
    const close = '<button type="button" data-hr-close-drawer aria-label="Close employee profile">x</button>';
    if (!open) return `<div class="drawer-backdrop" id="hr-employee-profile-drawer" hidden></div>`;
    const shell = content => `<div class="drawer-backdrop" id="hr-employee-profile-drawer"><aside class="drawer hr-employee-360-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Employee 360</div><h3>Workforce profile</h3><p>Identity, workforce signals and safe CRM context in one HR record.</p></div>${close}</div>${content}</aside></div>`;
    if (loading) return shell('<section class="hr-employee-360-skeleton"><span class="hr-skeleton"></span><span class="hr-skeleton"></span><span class="hr-skeleton"></span></section>');
    if (error) return shell(`<section class="hr-employee-360-message"><span>${hrIcon('alert')}</span><div><strong>Profile could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="load-employee-profile">Try again</button></section>`);
    if (!data) return shell(`<section class="hr-employee-360-message"><span>${hrIcon('pulse')}</span><div><strong>Loading employee profile.</strong><p>Preparing the latest HR signals for this employee.</p></div></section>`);

    const employee = data.employee || {};
    const permissions = data.permissions || {};
    const attendance = data.attendance;
    const initials = String(employee.full_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const linkStatus = data.crm_account ? `${data.crm_account.role || 'CRM user'}${data.crm_account.team_name ? ` · ${data.crm_account.team_name}` : ''}` : 'No CRM account linked';
    const metric = (value, label, tone) => `<article class="hr-employee-360-stat hr-employee-360-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span></article>`;
    const restricted = label => `<div class="hr-employee-360-restricted"><span>${hrIcon('alert')}</span><p>${e(label)} data needs its matching HR screen permission.</p></div>`;
    const recentAttendance = attendance?.recent || [];
    const attendanceContent = permissions.attendance ? (recentAttendance.length ? `<div class="hr-employee-360-timeline">${recentAttendance.map(row => `<div><span class="${e(String(row.status || '').toLowerCase().replace(/\s+/g, '-'))}"></span><time>${e(pakistanDateLabel(row.work_date, { day: 'numeric', month: 'short' }))}</time><strong>${e(row.status)}</strong><small>${e(row.shift_name || 'No shift')}</small></div>`).join('')}</div>` : '<p class="hr-employee-360-empty">No attendance days are available in this 30-day window.</p>') : restricted('Attendance');
    const balanceContent = permissions.leave_quotas ? (data.leave_balances?.length ? `<div class="hr-employee-360-balances">${data.leave_balances.map(item => `<div><span>${e(item.leave_type)}</span><strong>${e(item.available_days)} <small>days left</small></strong><small>${e(item.used_days)} used of ${e((n(item.quota_days) + n(item.carried_days)).toFixed(1))}</small></div>`).join('')}</div>` : '<p class="hr-employee-360-empty">No leave quota is allocated for this calendar year.</p>') : restricted('Leave balance');
    const scheduleContent = permissions.roster ? (data.upcoming_schedule?.length ? `<div class="hr-employee-360-schedule">${data.upcoming_schedule.map(row => `<div><time>${e(pakistanDateLabel(row.work_date, { weekday: 'short', day: 'numeric', month: 'short' }))}</time><strong>${e(row.shift_name || row.status || 'Unscheduled')}</strong><small>${e(row.schedule_source || 'Default schedule')}</small></div>`).join('')}</div>` : '<p class="hr-employee-360-empty">No scheduled work days in the coming week.</p>') : restricted('Roster');
    const requests = [...(permissions.leave ? (data.open_requests?.leaves || []).map(item => ({ type: 'Leave', detail: `${item.leave_type} · ${item.start_date} to ${item.end_date}` })) : []), ...(permissions.overtime ? (data.open_requests?.overtime || []).map(item => ({ type: 'Overtime', detail: `${Math.round(n(item.overtime_minutes) / 6) / 10}h · ${item.work_date}` })) : [])];
    const requestsContent = (permissions.leave || permissions.overtime) ? (requests.length ? `<div class="hr-employee-360-requests">${requests.map(item => `<div><span>${e(item.type)}</span><strong>${e(item.detail)}</strong>${statusBadge('Pending')}</div>`).join('')}</div>` : '<p class="hr-employee-360-empty">No leave or overtime request is waiting for review.</p>') : restricted('Request');
    return shell(`<section class="hr-employee-360-identity"><span class="hr-employee-360-avatar">${e(initials)}</span><div><h4>${e(employee.full_name || 'Unnamed employee')}</h4><p>${e(employee.employee_code || 'No employee code')} · ${e(employee.designation || 'Designation pending')}</p><div>${statusBadge(employee.status || 'Active')}<span>${e(employee.department || 'Department unassigned')}</span></div></div><button type="button" class="hr-employee-360-edit" data-hr-action="edit-employee" data-id="${e(employee.id)}">Edit record</button></section><section class="hr-employee-360-crm"><span>${hrIcon('workforce')}</span><div><small>CRM identity link</small><strong>${e(data.crm_account?.full_name || 'No CRM account linked')}</strong><p>${e(linkStatus)}</p></div></section><section class="hr-employee-360-metrics">${metric(attendance ? n(attendance.summary?.present) + n(attendance.summary?.late) : '—', 'Attended / 30d', 'emerald')}${metric(attendance ? n(attendance.summary?.late) + n(attendance.summary?.absent) + n(attendance.summary?.missing_punch) : '—', 'Exceptions / 30d', 'amber')}${metric(data.open_requests?.leaves?.length || 0, 'Pending leave', 'violet')}${metric(data.open_requests?.overtime?.length || 0, 'Pending overtime', 'navy')}</section><section class="hr-employee-360-section"><div class="hr-employee-360-heading"><div><span>Recent workforce signal</span><h4>Attendance trend</h4></div>${permissions.attendance ? '<button type="button" data-screen="hr-attendance">Open attendance</button>' : ''}</div>${attendanceContent}</section><section class="hr-employee-360-section"><div class="hr-employee-360-heading"><div><span>Current year entitlement</span><h4>Leave balance</h4></div>${permissions.leave_quotas ? '<button type="button" data-screen="hr-leave-quotas">Open balances</button>' : ''}</div>${balanceContent}</section><section class="hr-employee-360-section"><div class="hr-employee-360-heading"><div><span>Next seven days</span><h4>Upcoming roster</h4></div>${permissions.roster ? '<button type="button" data-screen="hr-roster">Open roster</button>' : ''}</div>${scheduleContent}</section><section class="hr-employee-360-section"><div class="hr-employee-360-heading"><div><span>Needs a decision</span><h4>Open requests</h4></div>${(permissions.leave || permissions.overtime) ? '<button type="button" data-screen="hr-approvals">Open inbox</button>' : ''}</div>${requestsContent}</section>`);
  }

  function renderLegacyHrEmployees() {
    const { loading, error, data } = hrState.employees;
    const hdr = `<div class="page-header"><div><h1>Employees</h1><p class="page-subtitle">Manage employees, PINs and shift assignments</p></div><div class="header-actions"><button class="btn btn-gold" data-hr-action="add-employee">+ Add Employee</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Loading employees…');
    const active = data.filter(item => item.status === 'Active').length;
    return hdr + `<section class="grid grid-4">${kpi('Total', data.length, 'registered')}${kpi('Active', active, 'working')}${kpi('Inactive', data.length - active, 'off-roll')}${kpi('Unlinked', data.filter(item => !item.crm_user_key).length, 'no CRM user')}</section><section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Code</th><th>Name</th><th>Department</th><th>Designation</th><th>Device PIN</th><th>Status</th><th></th></tr></thead><tbody>${data.length ? data.map(emp => `<tr><td>${e(emp.employee_code || '—')}</td><td>${e(emp.full_name)}</td><td>${e(emp.department || '—')}</td><td>${e(emp.designation || '—')}</td><td><code>${e(emp.device_pin || '—')}</code></td><td>${statusBadge(emp.status)}</td><td><button class="btn btn-secondary btn-sm" data-hr-action="edit-employee" data-id="${e(emp.id)}">Edit</button></td></tr>`).join('') : `<tr><td colspan="7">${emptyState('No employees yet.')}</td></tr>`}</tbody></table></div></section>${renderEmployeeDrawer()}`;
  }

  function renderEmployeeDrawer(emp = null) {
    const title = emp ? 'Edit Employee' : 'Add Employee';
    return `<div class="drawer-backdrop" id="hr-employee-drawer" hidden><aside class="drawer"><div class="drawer-header"><h3>${title}</h3><button data-hr-close-drawer aria-label="Close">✕</button></div><form data-hr-employee-form><div class="form-field"><label>Full name *</label><input name="full_name" value="${e(emp?.full_name || '')}" required /></div><div class="form-grid"><div class="form-field"><label>Employee code</label><input name="employee_code" value="${e(emp?.employee_code || '')}" /></div><div class="form-field"><label>Device PIN</label><input name="device_pin" value="${e(emp?.device_pin || '')}" pattern="[0-9A-Za-z]{1,24}" /></div></div><div class="form-grid"><div class="form-field"><label>Department</label><input name="department" value="${e(emp?.department || '')}" /></div><div class="form-field"><label>Designation</label><input name="designation" value="${e(emp?.designation || '')}" /></div></div><div class="form-field"><label>Phone</label><input name="phone" value="${e(emp?.phone || '')}" /></div><div class="form-field"><label>Status</label><select name="status"><option ${emp?.status !== 'Inactive' ? 'selected' : ''}>Active</option><option ${emp?.status === 'Inactive' ? 'selected' : ''}>Inactive</option></select></div><div class="form-field"><label>Joining date</label><input name="joined_on" type="date" value="${e(emp?.joined_on || '')}" /></div><input type="hidden" name="id" value="${e(emp?.id || '')}" /><div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Save employee</button></div></form></aside></div>`;
  }

  // Roster planning is deliberately kept separate from attendance. These helpers
  // only resolve schedule records returned by /roster; they never infer a plan
  // from present, absent, late, or other attendance outcomes.
  function rosterData(body) {
    if (body?.data && !Array.isArray(body.data) && (body.data.employees || body.data.entries || body.data.summary || body.data.updated !== undefined)) return body.data;
    return body || {};
  }
  function rosterKey(employeeId, workDate) { return `${employeeId}|${workDate}`; }
  function rosterAssignmentFor(employee, workDate, entriesByKey, daysByKey, shiftsById) {
    const planned = daysByKey.get(rosterKey(employee.id, workDate));
    const plannedState = String(planned?.planned_state || planned?.assignment || '').toLowerCase();
    if (plannedState === 'unavailable' || String(planned?.schedule_source || '').toLowerCase() === 'unavailable') {
      return { assignment: 'unavailable', label: planned?.planned_status || 'Unavailable', source: 'unavailable', note: planned?.note || '', unavailable: true };
    }
    const explicit = entriesByKey.get(rosterKey(employee.id, workDate));
    if (explicit) {
      if (explicit.is_off || explicit.assignment === 'off') return { assignment: 'off', label: 'Off', source: 'off', note: explicit.note || '' };
      const explicitShiftId = explicit.shift_id || explicit.assignment;
      const explicitShift = shiftsById.get(String(explicitShiftId));
      if (explicitShift) return { assignment: String(explicitShift.id), label: explicitShift.name || 'Assigned shift', source: 'roster', note: explicit.note || '' };
    }
    if (planned) {
      if (planned.is_off || plannedState === 'off' || planned.shift_name === 'Off' || planned.planned_shift_name === 'Off') return { assignment: 'off', label: 'Off', source: 'off', note: planned.note || '' };
      const plannedShiftId = planned.shift_id || planned.planned_shift_id || (plannedState !== 'default' ? planned.assignment : null);
      const plannedShift = shiftsById.get(String(plannedShiftId));
      if (plannedShift) return { assignment: String(plannedShift.id), label: plannedShift.name || 'Scheduled shift', source: planned.schedule_source === 'default' ? 'default' : 'roster', note: planned.note || '' };
      if (planned.shift_name || planned.planned_shift_name) return { assignment: 'default', label: planned.shift_name || planned.planned_shift_name, source: 'default', note: planned.note || '' };
    }
    const defaultShift = shiftsById.get(String(employee.shift_id));
    return { assignment: 'default', label: defaultShift?.name ? `Default · ${defaultShift.name}` : 'Default schedule', source: 'default', note: '' };
  }
  function rosterLeaveFor(leaves, employeeId, workDate) {
    return (Array.isArray(leaves) ? leaves : []).find(leave => String(leave.employee_id) === String(employeeId)
      && String(leave.status || '').toLowerCase() === 'approved'
      && String(leave.start_date || leave.from || '') <= workDate
      && String(leave.end_date || leave.to || leave.start_date || '') >= workDate);
  }
  function rosterConflictMessage(conflict) {
    if (!conflict) return '';
    return conflict.message || conflict.reason || conflict.label || String(conflict.type || conflict.code || 'Planning conflict').replace(/_/g, ' ');
  }
  function rosterConflictFor(conflictsByKey, employeeId, workDate) {
    return conflictsByKey.get(rosterKey(employeeId, workDate)) || null;
  }
  function renderRosterPlannerDrawer(data) {
    const draft = hrState.roster.draft;
    if (!draft) return '';
    const view = rosterData(data);
    const shifts = (view.shifts || []).filter(shift => String(shift.status || '').toLowerCase() !== 'archived');
    const close = `<button type="button" data-hr-close-drawer aria-label="Close">x</button>`;
    if (draft.kind === 'copy') {
      const selected = (draft.employeeIds || []).length;
      return `<div class="drawer-backdrop" id="hr-roster-planner-drawer"><aside class="drawer hr-roster-drawer"><div class="drawer-header"><div><span class="hr-drawer-kicker">Governed planning</span><h3>Copy previous week</h3></div>${close}</div><form data-hr-roster-copy-form><p class="hr-roster-drawer-intro">Preview the prior week's planned roster before applying it. ${selected ? `${selected} selected employee${selected === 1 ? '' : 's'} will be included.` : 'All employees in this week will be included.'}</p><div class="form-grid"><div class="form-field"><label>Copy from</label><input type="date" name="source_from" value="${e(draft.sourceFrom)}" readonly /></div><div class="form-field"><label>Copy to</label><input type="date" name="target_from" value="${e(draft.targetFrom)}" readonly /></div></div><div class="form-field"><label>Reason for this bulk plan *</label><textarea name="note" rows="3" minlength="8" placeholder="Why is this weekly plan being copied?" required></textarea><small>Use at least 8 characters; this note is kept with the governed roster change.</small></div><div class="hr-roster-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Cancel</button><button type="submit" class="btn btn-gold">Preview copied plan</button></div></form></aside></div>`;
    }
    const entries = draft.entries || [];
    const currentAssignment = draft.currentAssignment || 'default';
    const shiftOptions = [`<option value="default" ${currentAssignment === 'default' ? 'selected' : ''}>Default schedule</option>`, `<option value="off" ${currentAssignment === 'off' ? 'selected' : ''}>Off</option>`]
      .concat(shifts.map(shift => `<option value="${e(shift.id)}" ${String(currentAssignment) === String(shift.id) ? 'selected' : ''}>${e(shift.name || 'Unnamed shift')}${shift.start_time ? ` · ${e(shift.start_time)}–${e(shift.end_time || '')}` : ''}</option>`));
    const isBulk = draft.kind === 'bulk';
    const plannedEmployeeCount = new Set(entries.map(entry => String(entry.employee_id))).size;
    const title = isBulk ? `Plan ${plannedEmployeeCount} selected employee${plannedEmployeeCount === 1 ? '' : 's'}` : `Plan ${e(draft.employeeName || 'employee')}`;
    const scope = isBulk ? `${plannedEmployeeCount} employee${plannedEmployeeCount === 1 ? '' : 's'} across ${draft.dates?.length || 0} date${(draft.dates?.length || 0) === 1 ? '' : 's'} (${entries.length} planned change${entries.length === 1 ? '' : 's'})` : pakistanDateLabel(entries[0]?.work_date, { weekday: 'long', day: 'numeric', month: 'short' });
    const conflictHint = [
      draft.context?.length ? `<div class="hr-roster-drawer-conflict"><strong>Review context</strong><span>${e(draft.context.join(' · '))}</span></div>` : '',
      isBulk && draft.excludedDateCount ? `<div class="hr-roster-drawer-conflict"><strong>Employment-date protection</strong><span>${e(`${draft.excludedDateCount} date${draft.excludedDateCount === 1 ? '' : 's'} outside active employment ${draft.excludedDateCount === 1 ? 'was' : 'were'} excluded from this plan.`)}</span></div>` : ''
    ].join('');
    return `<div class="drawer-backdrop" id="hr-roster-planner-drawer"><aside class="drawer hr-roster-drawer"><div class="drawer-header"><div><span class="hr-drawer-kicker">Governed planning</span><h3>${title}</h3></div>${close}</div><form data-hr-roster-plan-form><p class="hr-roster-drawer-intro">${e(scope)}. This updates the planned schedule only; attendance stays in the attendance workspace.</p>${conflictHint}<div class="form-field"><label>Planned assignment</label><select name="assignment">${shiftOptions.join('')}</select></div><div class="form-field"><label>${isBulk ? 'Reason for this bulk change *' : 'Operational note'}</label><textarea name="note" rows="3" ${isBulk ? 'minlength="8" required' : ''} placeholder="${isBulk ? 'Why are these plans changing?' : 'Optional context for this schedule change'}"></textarea>${isBulk ? '<small>Use at least 8 characters before reviewing a bulk change.</small>' : '<small>Use a note when another planner needs context.</small>'}</div><div class="hr-roster-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Cancel</button><button type="submit" class="btn btn-gold">Review change</button></div></form></aside></div>`;
  }
  function renderLegacyRosterPreviewDrawer() {
    const preview = hrState.roster.preview;
    if (!preview) return '';
    const result = rosterData(preview.result);
    const entries = Array.isArray(result.entries) ? result.entries : (preview.request?.entries || []);
    const conflicts = Array.isArray(result.conflicts) ? result.conflicts : [];
    const summary = result.summary || {};
    const requiresAcknowledgement = Boolean(result.requires_acknowledgement || conflicts.length);
    const displayTotal = n(summary.total, entries.length);
    const lines = entries.slice(0, 6).map(entry => `<li><strong>${e(entry.employee_name || entry.employee_id || 'Employee')}</strong><span>${e(entry.work_date || '')} · ${e(entry.assignment || entry.shift_name || 'Default')}</span></li>`).join('');
    const remaining = entries.length > 6 ? `<p class="hr-roster-preview-more">+${entries.length - 6} more planned change${entries.length - 6 === 1 ? '' : 's'}</p>` : '';
    const conflictList = conflicts.length ? `<ul class="hr-roster-conflict-list">${conflicts.map(conflict => `<li><strong>${e(conflict.employee_name || conflict.work_date || 'Conflict')}</strong><span>${e(rosterConflictMessage(conflict))}</span></li>`).join('')}</ul>` : '<p class="hr-roster-preview-clear">No leave, holiday, or finalized-period conflicts were found.</p>';
    return `<div class="drawer-backdrop" id="hr-roster-preview-drawer"><aside class="drawer hr-roster-drawer hr-roster-preview-drawer"><div class="drawer-header"><div><span class="hr-drawer-kicker">Preview only</span><h3>Confirm roster plan</h3></div><button type="button" data-hr-close-drawer aria-label="Close">?</button></div><div class="hr-roster-preview-intro"><strong>${displayTotal} planned change${displayTotal === 1 ? '' : 's'}</strong><p>No schedule has changed yet. Review the impact before confirmation.</p></div><div class="hr-roster-preview-summary"><span><b>${n(summary.default)}</b>Default</span><span><b>${n(summary.off)}</b>Off</span><span><b>${n(summary.shift)}</b>Shift</span><span class="${conflicts.length ? 'has-conflict' : ''}"><b>${n(summary.conflicts, conflicts.length)}</b>Conflicts</span></div><section class="hr-roster-preview-section"><h4>Planned changes</h4><ul class="hr-roster-preview-list">${lines || '<li><span>No individual changes were returned.</span></li>'}</ul>${remaining}</section><section class="hr-roster-preview-section"><h4>Protected context</h4>${conflictList}</section><form data-hr-roster-confirm-form><input type="hidden" name="preview_kind" value="${e(preview.kind)}" />${requiresAcknowledgement ? '<label class="hr-roster-acknowledgement"><input type="checkbox" name="acknowledge_conflicts" value="true" required /> <span>I reviewed the leave, holiday, or finalized-period impact and have authority to continue.</span></label>' : ''}<div class="hr-roster-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Back</button><button type="submit" class="btn btn-gold" ${hrState.roster.applying ? 'disabled' : ''}>${hrState.roster.applying ? 'Applying plan…' : 'Confirm & apply plan'}</button></div></form></aside></div>`;
  }

  function renderRosterPreviewDrawer() {
    return renderLegacyRosterPreviewDrawer()
      .replace('aria-label="Close">?</button>', 'aria-label="Close">x</button>')
      .replace('class="hr-roster-acknowledgement"', 'class="hr-roster-acknowledgement" data-hr-roster-acknowledgement');
  }

  function renderSupersededHrRoster() {
    const { loading, error, data, from, to } = hrState.roster;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Work planning',
      title: 'Roster & Shifts',
      description: 'Plan the workforce before the shift begins, then use attendance to measure the actual day.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-load-roster>${hrIcon('refresh')} Refresh week</button>`,
      meta: `<span>${hrIcon('calendar')} Planned time</span><span>${hrIcon('pulse')} Attendance remains separate</span>`
    });
    const tabs = renderHrWorkspaceTabs([{ screen: 'hr-roster', label: 'Weekly roster', icon: 'calendar' }, { screen: 'hr-shift-swaps', label: 'Shift swaps', icon: 'workforce' }]);
    const weekControls = `<div class="hr-roster-controls"><label class="hr-roster-date"><span>From</span><input type="date" value="${e(from)}" data-hr-roster-from /></label><label class="hr-roster-date"><span>To</span><input type="date" value="${e(to)}" data-hr-roster-to /></label><button type="button" class="btn btn-gold hr-header-button" data-hr-load-roster>View week</button></div>`;
    if (loading) return `<div class="hr-saas hr-workspace">${header}${tabs}${weekControls}<section class="hr-roster-skeleton"><span class="hr-skeleton hr-skeleton-roster"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}${tabs}${weekControls}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>The roster could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-load-roster>Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}${tabs}${weekControls}<section class="hr-overview-message"><div>${hrIcon('calendar')}</div><div><strong>Choose a roster week.</strong><p>Weekly assignments will appear here as planned shifts, independently from attendance outcomes.</p></div><button type="button" class="btn btn-gold" data-hr-load-roster>Load roster</button></section></div>`;

    const { employees = [], shifts = [], entries = [], days: dayRows = [], holidays = [] } = data;
    const dates = [];
    for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
    const entriesByKey = new Map(entries.map(entry => [`${entry.employee_id}|${entry.work_date}`, entry]));
    const daysByKey = new Map(dayRows.map(row => [`${row.employee_id}|${row.work_date}`, row]));
    const shiftsById = new Map(shifts.map(shift => [shift.id, shift]));
    const holidaySet = new Set(holidays.map(holiday => holiday.holiday_date));
    const assignmentFor = (employee, date) => {
      const explicit = entriesByKey.get(`${employee.id}|${date}`);
      if (explicit?.is_off) return { label: 'Off', source: 'off' };
      if (explicit?.shift_id) return { label: shiftsById.get(explicit.shift_id)?.name || 'Assigned shift', source: 'roster' };
      const calculated = daysByKey.get(`${employee.id}|${date}`);
      if (calculated?.shift_name === 'Off') return { label: 'Off', source: 'off' };
      return { label: calculated?.shift_name || 'Unassigned', source: calculated?.schedule_source === 'default' ? 'default' : 'none' };
    };
    const planned = employees.length * dates.length;
    const offDays = Array.from(daysByKey.values()).filter(row => row.shift_name === 'Off').length;
    const explicitAssignments = entries.length;
    const weekLabel = `${pakistanDateLabel(from, { day: 'numeric', month: 'short' })} — ${pakistanDateLabel(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const cell = (employee, date) => { const assignment = assignmentFor(employee, date); return `<td class="hr-roster-cell ${holidaySet.has(date) ? 'hr-roster-holiday' : ''}"><span class="hr-roster-shift hr-roster-shift-${e(assignment.source)}" title="${e(assignment.label)}">${e(assignment.label)}</span></td>`; };
    return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-roster-weekbar"><div><span>Selected week</span><strong>${e(weekLabel)}</strong></div>${weekControls}</section><section class="hr-roster-summary"><article><span>Total assignments</span><strong>${planned}</strong><small>${employees.length} employees × ${dates.length} days</small></article><article><span>Explicit roster changes</span><strong>${explicitAssignments}</strong><small>Overrides to default schedules</small></article><article><span>Planned off days</span><strong>${offDays}</strong><small>Weekly or roster-defined off days</small></article><article><span>Public holidays</span><strong>${holidaySet.size}</strong><small>Shown directly in the planner</small></article></section><section class="hr-roster-panel"><div class="hr-roster-panel-heading"><div><span class="hr-panel-kicker">Weekly planner</span><h2>Planned shifts by employee</h2><p>This view shows scheduled assignments—never calculated attendance status.</p></div><div class="hr-roster-legend"><span><i class="hr-legend-roster"></i>Roster override</span><span><i class="hr-legend-default"></i>Default shift</span><span><i class="hr-legend-off"></i>Off</span></div></div><div class="hr-roster-table-wrap"><table class="hr-roster-table"><thead><tr><th class="hr-roster-employee-head">Employee</th>${dates.map(date => `<th class="${holidaySet.has(date) ? 'hr-roster-holiday' : ''}"><span>${weekdayName(date)}</span><strong>${date.slice(5).replace('-', '/')}</strong>${holidaySet.has(date) ? '<small>Holiday</small>' : ''}</th>`).join('')}</tr></thead><tbody>${employees.length ? employees.map(employee => `<tr><th scope="row"><span class="hr-roster-person"><b>${e(String(employee.full_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?')}</b><span><strong>${e(employee.full_name || 'Unnamed employee')}</strong><small>${e(employee.department || 'No department')}</small></span></span></th>${dates.map(date => cell(employee, date)).join('')}</tr>`).join('') : `<tr><td colspan="${dates.length + 1}"><div class="hr-empty-inline"><span>${hrIcon('calendar')}</span><div><strong>No employees are available for this week.</strong><p>Add an employee record to start scheduling shifts.</p></div></div></td></tr>`}</tbody></table></div></section></div>`;
  }

  function renderHrRoster() {
    const { loading, error, data, from, to, employeeFilter, departmentFilter, shiftFilter, previewLoading, previewError } = hrState.roster;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Work planning',
      title: 'Roster & Shifts',
      description: 'Plan the workforce before a shift begins; attendance remains the record of what actually happened.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-roster-copy-week>Copy previous week</button><button type="button" class="btn btn-secondary hr-header-button" data-hr-load-roster>${hrIcon('refresh')} Refresh week</button>`,
      meta: `<span>${hrIcon('calendar')} Planned time</span><span>${hrIcon('pulse')} Actual attendance stays separate</span>`
    });
    const tabs = renderHrWorkspaceTabs([{ screen: 'hr-roster', label: 'Weekly roster', icon: 'calendar' }, { screen: 'hr-shift-swaps', label: 'Shift swaps', icon: 'workforce' }]);
    const weekControls = `<div class="hr-roster-controls"><label class="hr-roster-date"><span>From</span><input type="date" value="${e(from)}" data-hr-roster-from /></label><label class="hr-roster-date"><span>To</span><input type="date" value="${e(to)}" data-hr-roster-to /></label><button type="button" class="btn btn-gold hr-header-button" data-hr-load-roster>View week</button></div>`;
    if (loading) return `<div class="hr-saas hr-workspace">${header}${tabs}${weekControls}<section class="hr-roster-skeleton"><span class="hr-skeleton hr-skeleton-roster"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}${tabs}${weekControls}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>The roster could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-load-roster>Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}${tabs}${weekControls}<section class="hr-overview-message"><div>${hrIcon('calendar')}</div><div><strong>Choose a roster week.</strong><p>Weekly assignments will appear here as planned shifts, independently from attendance outcomes.</p></div><button type="button" class="btn btn-gold" data-hr-load-roster>Load roster</button></section></div>`;

    const view = rosterData(data);
    const employees = Array.isArray(view.employees) ? view.employees : [];
    const shifts = Array.isArray(view.shifts) ? view.shifts : [];
    const entries = Array.isArray(view.entries) ? view.entries : [];
    const dayRows = Array.isArray(view.days) ? view.days : [];
    const holidays = Array.isArray(view.holidays) ? view.holidays : [];
    const leaves = Array.isArray(view.leaves) ? view.leaves : [];
    const conflicts = Array.isArray(view.conflicts) ? view.conflicts : [];
    const dates = [];
    for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
    const entriesByKey = new Map(entries.map(entry => [rosterKey(entry.employee_id, entry.work_date), entry]));
    const daysByKey = new Map(dayRows.map(row => [rosterKey(row.employee_id, row.work_date), row]));
    const shiftsById = new Map(shifts.map(shift => [String(shift.id), shift]));
    const holidaySet = new Set(holidays.map(holiday => holiday.holiday_date));
    const conflictsByKey = new Map(conflicts.filter(conflict => conflict.employee_id && conflict.work_date).map(conflict => [rosterKey(conflict.employee_id, conflict.work_date), conflict]));
    const assignmentFor = (employee, date) => rosterAssignmentFor(employee, date, entriesByKey, daysByKey, shiftsById);
    const departments = Array.from(new Set(employees.map(employee => String(employee.department || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const query = String(employeeFilter || '').trim().toLowerCase();
    const visibleEmployees = employees.filter(employee => {
      const haystack = `${employee.full_name || ''} ${employee.employee_code || ''} ${employee.department || ''}`.toLowerCase();
      if (query && !haystack.includes(query)) return false;
      if (departmentFilter && String(employee.department || '') !== departmentFilter) return false;
      if (shiftFilter && !dates.some(date => {
        const assignment = assignmentFor(employee, date);
        return String(assignment.assignment) === String(shiftFilter) || (shiftFilter === 'default' && assignment.source === 'default');
      })) return false;
      return true;
    });
    const validEmployeeIds = new Set(employees.map(employee => String(employee.id)));
    const selectedEmployeeIds = (hrState.roster.selectedEmployeeIds || []).map(String).filter(id => validEmployeeIds.has(id));
    if (selectedEmployeeIds.length !== hrState.roster.selectedEmployeeIds.length) hrState.roster.selectedEmployeeIds = selectedEmployeeIds;
    const selectedSet = new Set(selectedEmployeeIds);
    const allVisibleSelected = Boolean(visibleEmployees.length) && visibleEmployees.every(employee => selectedSet.has(String(employee.id)));
    const planned = employees.length * dates.length;
    const offDays = employees.reduce((total, employee) => total + dates.filter(date => assignmentFor(employee, date).assignment === 'off').length, 0);
    const weekLabel = `${pakistanDateLabel(from, { day: 'numeric', month: 'short' })} - ${pakistanDateLabel(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const conflictContext = (employee, date) => {
      const day = daysByKey.get(rosterKey(employee.id, date)) || {};
      const conflict = rosterConflictFor(conflictsByKey, employee.id, date);
      const leave = rosterLeaveFor(leaves, employee.id, date);
      const holiday = holidaySet.has(date);
      const raw = `${conflict?.type || ''} ${conflict?.code || ''} ${rosterConflictMessage(conflict)}`.toLowerCase();
      const finalized = Boolean(day.is_finalized || day.payroll_finalized || day.finalized || conflict?.is_finalized || /finalized|locked/.test(raw));
      const labels = [];
      if (leave) labels.push('Leave');
      if (holiday) labels.push('Holiday');
      if (finalized) labels.push('Finalized');
      else if (conflict && !leave && !holiday) labels.push(rosterConflictMessage(conflict));
      return { leave, holiday, conflict, finalized, labels };
    };
    const cell = (employee, date) => {
      const assignment = assignmentFor(employee, date);
      const context = conflictContext(employee, date);
      const classNames = ['hr-roster-cell'];
      if (context.holiday) classNames.push('hr-roster-holiday');
      if (context.leave || context.conflict) classNames.push('hr-roster-cell-conflict');
      if (context.finalized) classNames.push('hr-roster-cell-finalized');
      const contextLabels = context.labels.map(label => `<small>${e(label)}</small>`).join('');
      const title = [assignment.label, assignment.note, context.labels.join(', ')].filter(Boolean).join(' · ');
      return `<td class="${classNames.join(' ')}"><button type="button" class="hr-roster-cell-button" data-hr-roster-cell data-employee-id="${e(employee.id)}" data-date="${e(date)}" data-assignment="${e(assignment.assignment)}" title="${e(title)}" ${(context.finalized || assignment.unavailable) ? 'disabled aria-disabled="true"' : ''}><span class="hr-roster-shift hr-roster-shift-${e(assignment.source)}">${e(assignment.label)}</span>${contextLabels ? `<span class="hr-roster-cell-context">${contextLabels}</span>` : ''}</button></td>`;
    };
    const filterControls = `<section class="hr-roster-planner-tools"><div class="hr-roster-filters"><label><span>Employee</span><input type="search" value="${e(employeeFilter)}" placeholder="Name or employee code" data-hr-roster-employee-filter /></label><label><span>Department</span><select data-hr-roster-department-filter><option value="">All departments</option>${departments.map(department => `<option value="${e(department)}" ${department === departmentFilter ? 'selected' : ''}>${e(department)}</option>`).join('')}</select></label><label><span>Planned shift</span><select data-hr-roster-shift-filter><option value="">All planned shifts</option><option value="default" ${shiftFilter === 'default' ? 'selected' : ''}>Default schedule</option><option value="off" ${shiftFilter === 'off' ? 'selected' : ''}>Off</option>${shifts.filter(shift => String(shift.status || '').toLowerCase() !== 'archived').map(shift => `<option value="${e(shift.id)}" ${String(shift.id) === String(shiftFilter) ? 'selected' : ''}>${e(shift.name || 'Unnamed shift')}</option>`).join('')}</select></label><button type="button" class="hr-roster-filter-clear" data-hr-roster-clear-filters>Clear filters</button></div><div class="hr-roster-planner-actions"><span>${visibleEmployees.length} of ${employees.length} employees</span><button type="button" class="btn btn-secondary" data-hr-roster-copy-week>Copy previous week</button></div></section>`;
    const bulkBar = `<section class="hr-roster-bulkbar ${selectedEmployeeIds.length ? 'has-selection' : ''}"><div><strong>${selectedEmployeeIds.length ? `${selectedEmployeeIds.length} employee${selectedEmployeeIds.length === 1 ? '' : 's'} selected` : 'Select employees for a governed bulk plan'}</strong><span>${selectedEmployeeIds.length ? 'Choose an assignment and provide a reason before previewing the change.' : 'Select rows to assign a shift, Off, or Default across this week.'}</span></div><div><button type="button" class="btn btn-secondary" data-hr-roster-clear-selection ${selectedEmployeeIds.length ? '' : 'disabled'}>Clear selection</button><button type="button" class="btn btn-gold" data-hr-roster-open-bulk ${selectedEmployeeIds.length ? '' : 'disabled'}>Plan selected</button></div></section>`;
    const headerCheckbox = `<label class="hr-roster-select-all"><input type="checkbox" data-hr-roster-select-all data-employee-ids="${e(visibleEmployees.map(employee => employee.id).join(','))}" ${allVisibleSelected ? 'checked' : ''} ${visibleEmployees.length ? '' : 'disabled'} /><span>Select visible</span></label>`;
    const rows = visibleEmployees.map(employee => {
      const initials = String(employee.full_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
      return `<tr class="${selectedSet.has(String(employee.id)) ? 'is-selected' : ''}"><th scope="row"><label class="hr-roster-row-select"><input type="checkbox" data-hr-roster-select-row data-employee-id="${e(employee.id)}" ${selectedSet.has(String(employee.id)) ? 'checked' : ''} aria-label="Select ${e(employee.full_name || 'employee')}" /><span class="hr-roster-person"><b>${e(initials)}</b><span><strong>${e(employee.full_name || 'Unnamed employee')}</strong><small>${e(employee.department || 'No department')}</small></span></span></label></th>${dates.map(date => cell(employee, date)).join('')}</tr>`;
    }).join('');
    const drawers = `${renderRosterPlannerDrawer(view)}${renderRosterPreviewDrawer()}`;
    const previewNotice = previewLoading ? '<div class="hr-roster-preview-loading">Checking the planned impact…</div>' : (previewError ? `<div class="hr-roster-preview-error">${e(previewError)}</div>` : '');
    return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-roster-weekbar"><div><span>Selected week</span><strong>${e(weekLabel)}</strong></div>${weekControls}</section>${filterControls}${bulkBar}${previewNotice}<section class="hr-roster-summary"><article><span>Planned assignments</span><strong>${planned}</strong><small>${employees.length} employees × ${dates.length} dates</small></article><article><span>Roster overrides</span><strong>${entries.length}</strong><small>Explicit changes to default schedules</small></article><article><span>Planned off days</span><strong>${offDays}</strong><small>Schedule state, not attendance</small></article><article class="${conflicts.length ? 'has-conflicts' : ''}"><span>Protected context</span><strong>${conflicts.length}</strong><small>${conflicts.length ? 'Review leave, holiday, or finalized impact' : 'No returned planning conflicts'}</small></article></section><section class="hr-roster-panel"><div class="hr-roster-panel-heading"><div><span class="hr-panel-kicker">Weekly planner</span><h2>Planned shifts by employee</h2><p>Edit a planned schedule here. Actual check-ins, absences, and late arrivals remain in Attendance.</p></div><div class="hr-roster-legend"><span><i class="hr-legend-roster"></i>Roster override</span><span><i class="hr-legend-default"></i>Default shift</span><span><i class="hr-legend-off"></i>Off</span><span><i class="hr-legend-conflict"></i>Protected context</span></div></div><div class="hr-roster-table-wrap"><table class="hr-roster-table"><thead><tr><th class="hr-roster-employee-head">${headerCheckbox}</th>${dates.map(date => `<th class="${holidaySet.has(date) ? 'hr-roster-holiday' : ''}"><span>${weekdayName(date)}</span><strong>${date.slice(5).replace('-', '/')}</strong>${holidaySet.has(date) ? '<small>Holiday</small>' : ''}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td colspan="${dates.length + 1}"><div class="hr-empty-inline"><span>${hrIcon('calendar')}</span><div><strong>No employees match these planner filters.</strong><p>Clear a filter or add an active employee before scheduling this week.</p></div></div></td></tr>`}</tbody></table></div></section>${drawers}</div>`;
  }

  function renderLegacyHrRoster() {
    const { loading, error, data, from, to } = hrState.roster;
    const hdr = `<div class="page-header"><div><h1>Roster</h1><p class="page-subtitle">Weekly shift assignments per employee</p></div><div class="header-actions"><input type="date" value="${e(from)}" data-hr-roster-from /><span style="padding:0 6px">–</span><input type="date" value="${e(to)}" data-hr-roster-to /><button class="btn btn-secondary" data-hr-load-roster>Load</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Click Load to view the roster.');
    const { employees = [], shifts = [], days: dayRows = [], leaves = [], holidays = [] } = data;
    const dates = [];
    for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
    const statusForDay = (empId, date) => dayRows.find(row => row.employee_id === empId && row.work_date === date);
    const holidaySet = new Set((holidays || []).map(h => h.holiday_date));
    return hdr + `<section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Employee</th>${dates.map(date => `<th style="${holidaySet.has(date) ? 'background:var(--gold-soft,#fdf8ed)' : ''}">${weekdayName(date)}<br><small>${date.slice(5)}</small></th>`).join('')}</tr></thead><tbody>${employees.length ? employees.map(emp => `<tr><td>${e(emp.full_name)}<br><small style="color:var(--muted)">${e(emp.department || '')}</small></td>${dates.map(date => { const row = statusForDay(emp.id, date); return `<td style="text-align:center">${row ? statusBadge(row.status) : '—'}</td>`; }).join('')}</tr>`).join('') : `<tr><td colspan="${dates.length + 1}">${emptyState('No employees.')}</td></tr>`}</tbody></table></div></section>`;
  }

  const attendanceRowKey = row => `${row?.employee_id || ''}|${row?.work_date || ''}`;
  const attendanceHours = minutes => `${Math.round(n(minutes) / 6) / 10}h`;
  const attendanceRowForKey = key => (hrState.attendance.data?.data || []).find(row => attendanceRowKey(row) === String(key || '')) || null;
  const attendanceCalculation = row => row && typeof row.calculation === 'object' && row.calculation ? row.calculation : {};
  function attendanceMomentLabel(value) {
    if (value && typeof value === 'object') return attendanceMomentLabel(value.local_time || value.punched_at || value.timestamp || value.time);
    const raw = String(value || '').trim();
    if (!raw) return 'No device punch';
    return raw.includes('T') ? pakistanDateTimeLabel(raw) : raw;
  }
  function attendanceRawPunches(row) {
    const calculation = attendanceCalculation(row);
    const raw = calculation.raw_punches || row?.raw_punches || row?.punches || calculation.punches || [];
    return Array.isArray(raw) ? raw : [];
  }
  function attendanceClosedPeriod(row) {
    const calculation = attendanceCalculation(row);
    return Boolean(row?.payroll_closed || row?.period_closed || row?.adjustment_required || calculation.payroll_closed || calculation.period_closed || calculation.adjustment_required);
  }
  function renderAttendanceExplanationDrawer() {
    const selected = hrState.attendance.explanation;
    const row = selected?.row || attendanceRowForKey(selected?.key);
    if (!row) return '<div class="drawer-backdrop" id="hr-attendance-explanation-drawer" hidden></div>';
    const calculation = attendanceCalculation(row);
    const rawPunches = attendanceRawPunches(row);
    const correction = calculation.correction || row.correction || null;
    const correctionRevision = correction?.revision || row.correction_revision || row.revision || null;
    const scheduledMinutes = calculation.scheduled_minutes ?? row.scheduled_minutes;
    const candidateMinutes = calculation.overtime_candidate_minutes ?? row.overtime_candidate_minutes ?? row.overtime_minutes;
    const attendanceUnits = calculation.attendance_units ?? row.attendance_units;
    const policy = calculation.explanation || calculation.policy_explanation || row.status_explanation || 'The displayed status is calculated from the planned shift, immutable device evidence, approved leave or holiday context, and any recorded correction.';
    const locked = attendanceClosedPeriod(row);
    const rawEvidence = rawPunches.length
      ? `<div class="hr-attendance-evidence-list">${rawPunches.map((punch, index) => `<span><b>${e(index === 0 ? 'First' : index === rawPunches.length - 1 ? 'Last' : `Punch ${index + 1}`)}</b>${e(attendanceMomentLabel(punch))}</span>`).join('')}</div>`
      : `<p class="hr-attendance-empty-detail">${e(row.punch_count ? `${row.punch_count} device punch${n(row.punch_count) === 1 ? '' : 'es'} recorded; detailed evidence is not returned for this view.` : 'No device punches qualify for this work date.')}</p>`;
    const contextItems = [row.leave_type ? `Approved ${row.leave_type} leave` : null, row.holiday_name ? `Holiday: ${row.holiday_name}` : null, row.schedule_source ? `Schedule: ${row.schedule_source}` : null].filter(Boolean);
    return `<div class="drawer-backdrop" id="hr-attendance-explanation-drawer"><aside class="drawer hr-attendance-explanation-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Calculation evidence</div><h3>${e(row.employee_name || 'Attendance record')}</h3><p>${e(pakistanDateLabel(row.work_date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))} · The calculation is read-only evidence; raw device punches are never rewritten.</p></div><button type="button" data-hr-close-drawer aria-label="Close">x</button></div><section class="hr-attendance-explanation-status"><div>${statusBadge(row.status || 'Attendance')}</div><div><span>Daily outcome</span><strong>${e(row.status || 'Not calculated')}</strong><small>${attendanceUnits !== undefined && attendanceUnits !== null ? `${e(attendanceUnits)} attendance unit${n(attendanceUnits) === 1 ? '' : 's'} recorded` : 'One mutually exclusive daily status'}</small></div>${locked ? '<span class="hr-attendance-locked">Payroll closed</span>' : '<span class="hr-attendance-open">Open period</span>'}</section><section class="hr-drawer-section"><h4>Planned work</h4><div class="hr-attendance-explanation-grid"><article><span>Shift</span><strong>${e(row.shift_name || 'No shift')}</strong><small>${e(row.shift_start || '-')} – ${e(row.shift_end || '-')}</small></article><article><span>Scheduled time</span><strong>${scheduledMinutes !== undefined && scheduledMinutes !== null ? e(attendanceHours(scheduledMinutes)) : 'Calculated by shift'}</strong><small>${e(row.schedule_source || 'Default')} schedule</small></article><article><span>Grace & late</span><strong>${row.late_minutes ? `${e(row.late_minutes)} min late` : 'Within grace'}</strong><small>${row.early_leave_minutes ? `${e(row.early_leave_minutes)} min early leave` : 'No early-leave signal'}</small></article></div></section><section class="hr-drawer-section"><h4>Device evidence</h4>${rawEvidence}</section><section class="hr-drawer-section"><h4>Effective time</h4><div class="hr-attendance-explanation-grid"><article><span>Check-in</span><strong>${e(correction?.effective_check_in || row.effective_check_in || row.check_in_local || '-')}</strong><small>${correction?.effective_check_in || row.effective_check_in || row.corrected ? 'Correction-aware time' : 'Device-derived time'}</small></article><article><span>Check-out</span><strong>${e(correction?.effective_check_out || row.effective_check_out || row.check_out_local || '-')}</strong><small>${correction?.effective_check_out || row.effective_check_out || row.corrected ? 'Correction-aware time' : 'Device-derived time'}</small></article><article><span>Worked & candidate</span><strong>${row.worked_minutes ? e(attendanceHours(row.worked_minutes)) : '-'}</strong><small>${candidateMinutes ? `${e(candidateMinutes)} min overtime candidate` : 'No overtime candidate'}</small></article></div></section><section class="hr-drawer-section"><h4>Context and correction</h4><div class="hr-attendance-context-card"><div><span>Context</span><strong>${e(contextItems.join(' · ') || 'Normal scheduled workday')}</strong></div><div><span>Correction</span><strong>${row.corrected || correction ? `Revision ${e(correctionRevision || 'recorded')}` : 'No correction applied'}</strong><small>${e(correction?.reason || row.correction_reason || 'Original device evidence remains intact.')}</small></div></div></section><section class="hr-attendance-policy-note"><span>${hrIcon('pulse')}</span><div><strong>How this result was reached</strong><p>${e(policy)}</p></div></section><div class="hr-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Close</button>${locked ? `<button type="button" class="btn btn-gold" data-hr-action="request-attendance-adjustment" data-key="${e(attendanceRowKey(row))}">Request payroll adjustment</button>` : `<button type="button" class="btn btn-gold" data-hr-action="add-correction" data-employee-id="${e(row.employee_id)}" data-date="${e(row.work_date)}" data-key="${e(attendanceRowKey(row))}">Record correction</button>`}</div></aside></div>`;
  }

  function renderHrAttendance() {
    const { loading, error, data, from, to, status } = hrState.attendance;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Actual time',
      title: 'Attendance & Leave',
      description: 'Review actual presence, open the calculation evidence, then resolve exceptions without losing the original device trail.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-screen="hr-corrections">${hrIcon('alert')} Corrections</button><button type="button" class="btn btn-gold hr-header-button" data-screen="hr-leave">${hrIcon('calendar')} Leave & holidays</button>`,
      meta: `<span>${hrIcon('pulse')} Actual time</span><span>${hrIcon('clock')} PKT calculation window</span>`
    });
    const tabs = renderHrWorkspaceTabs(ATTENDANCE_WORKSPACE_TABS);
    const controls = `<div class="hr-attendance-controls"><label class="hr-roster-date"><span>From</span><input type="date" value="${e(from)}" data-hr-att-from /></label><label class="hr-roster-date"><span>To</span><input type="date" value="${e(to)}" data-hr-att-to /></label><label class="hr-attendance-status-control"><span>Status</span><select data-hr-att-status><option value="">All statuses</option>${['Present', 'Late', 'Half day', 'Absent', 'Missing punch', 'On duty', 'Not yet in', 'Leave', 'Holiday', 'Off'].map(item => `<option value="${e(item)}" ${status === item ? 'selected' : ''}>${e(item)}</option>`).join('')}</select></label><button type="button" class="btn btn-gold hr-header-button" data-hr-load-att>Apply</button></div>`;
    if (loading) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-roster-skeleton"><span class="hr-skeleton hr-skeleton-roster"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Attendance could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-load-att>Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-overview-message"><div>${hrIcon('checkin')}</div><div><strong>Choose the attendance window.</strong><p>Daily punches, roster context and calculated attendance will appear in one clear operational view.</p></div><button type="button" class="btn btn-gold" data-hr-load-att>Load attendance</button></section></div>`;

    const rows = Array.isArray(data.data) ? data.data : [];
    const summary = data.summary || {};
    const attended = n(summary.attended, n(summary.present));
    // Legacy responses expose only `present`; newer policy-aware responses use
    // `attended` so Late and Half day remain separate daily outcomes.
    const present = attended;
    const late = n(summary.late);
    const absent = n(summary.absent);
    const missing = n(summary.missing_punch);
    const exceptions = late + absent + missing + n(summary.half_day);
    const workedHours = Math.round(n(summary.worked_minutes) / 6) / 10;
    const total = rows.length || n(summary.scheduled_days);
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const row = item => {
      const key = attendanceRowKey(item);
      const closed = attendanceClosedPeriod(item);
      const candidate = attendanceCalculation(item).overtime_candidate_minutes ?? item.overtime_candidate_minutes ?? item.overtime_minutes;
      return `<tr><td><span class="hr-attendance-date"><strong>${e(pakistanDateLabel(item.work_date, { day: 'numeric', month: 'short' }))}</strong><small>${e(weekdayName(item.work_date))}</small></span></td><td><span class="hr-attendance-person"><b>${e(String(item.employee_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?')}</b><span><strong>${e(item.employee_name || 'Unnamed employee')}</strong><small>${e(item.department || 'No department')}</small></span></span></td><td><span class="hr-attendance-shift"><strong>${e(item.shift_name || 'No shift')}</strong><small>${e(item.schedule_source || '-')} schedule</small></span></td><td><span class="hr-attendance-time">${e(item.effective_check_in || item.check_in_local || '-')}</span></td><td><span class="hr-attendance-time">${e(item.effective_check_out || item.check_out_local || '-')}</span></td><td><span class="hr-attendance-worked"><strong>${item.worked_minutes ? attendanceHours(item.worked_minutes) : '-'}</strong><small>${item.late_minutes ? `${e(item.late_minutes)} min late` : candidate ? `${e(candidate)} min OT candidate` : 'Within grace'}</small></span></td><td>${statusBadge(item.status)}</td><td><div class="hr-attendance-row-actions"><button type="button" class="hr-attendance-explain" data-hr-action="show-attendance-explanation" data-key="${e(key)}">Explain</button><button type="button" class="hr-attendance-correct" data-hr-action="${closed ? 'request-attendance-adjustment' : 'add-correction'}" data-employee-id="${e(item.employee_id)}" data-date="${e(item.work_date)}" data-key="${e(key)}">${closed ? 'Adjust' : 'Correct'}</button></div></td></tr>`;
    };
    return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Attendance window</span><strong>${e(pakistanDateLabel(from, { day: 'numeric', month: 'short' }))} — ${e(pakistanDateLabel(to, { day: 'numeric', month: 'short', year: 'numeric' }))}</strong></div>${controls}</section><section class="hr-attendance-stats">${metric(total, 'Attendance records', 'Across the selected range', 'navy')}${metric(present, 'Accounted for', late ? `${late} arrived after grace` : 'Present and complete', 'emerald')}${metric(exceptions, 'Needs review', `${absent} absent · ${missing} missing punch`, exceptions ? 'amber' : 'slate')}${metric(`${workedHours}h`, 'Worked time', `${n(summary.overtime_minutes)} minutes overtime candidate`, 'violet')}</section><section class="hr-attendance-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Daily records</span><h2>Actual attendance</h2><p>Computed from roster, approved leave, holidays, immutable device punches and approved corrections.</p></div><span>${rows.length} records</span></div><div class="hr-attendance-table-wrap"><table class="hr-attendance-table"><thead><tr><th>Date</th><th>Employee</th><th>Planned shift</th><th>Check-in</th><th>Check-out</th><th>Worked time</th><th>Status</th><th></th></tr></thead><tbody>${rows.length ? rows.map(row).join('') : `<tr><td colspan="8"><div class="hr-empty-inline"><span>${hrIcon('checkin')}</span><div><strong>No records match this attendance view.</strong><p>Change the dates or status filter to find the relevant workday.</p></div></div></td></tr>`}</tbody></table></div></section>${renderCorrectionDrawer()}</div>`;
  }

  function renderLegacyHrAttendance() {
    const { loading, error, data, from, to, employeeId, status } = hrState.attendance;
    const hdr = `<div class="page-header"><div><h1>Attendance</h1><p class="page-subtitle">Daily punch records and computed status</p></div><div class="header-actions"><input type="date" value="${e(from)}" data-hr-att-from /><span style="padding:0 6px">–</span><input type="date" value="${e(to)}" data-hr-att-to /><select data-hr-att-status><option value="">All statuses</option>${['Present','Late','Half day','Absent','Missing punch','On duty','Not yet in','Leave','Holiday','Off'].map(s => `<option ${status === s ? 'selected' : ''}>${s}</option>`).join('')}</select><button class="btn btn-secondary" data-hr-load-att>Load</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Click Load to view attendance.');
    const rows = data.data || [];
    const s = data.summary || {};
    return hdr + `<section class="grid grid-4">${kpi('Present', n(s.present), `${n(s.late)} late`)}${kpi('Absent', n(s.absent))}${kpi('Missing punch', n(s.missing_punch))}${kpi('Late minutes', n(s.late_minutes))}</section><section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Date</th><th>Employee</th><th>Shift</th><th>Check-in</th><th>Check-out</th><th>Worked</th><th>Late min</th><th>Status</th><th></th></tr></thead><tbody>${rows.length ? rows.map(row => `<tr><td>${e(row.work_date)}</td><td>${e(row.employee_name)}</td><td>${e(row.shift_name || '—')}</td><td>${e(row.check_in_local || '—')}${row.corrected ? ' ✎' : ''}</td><td>${e(row.check_out_local || '—')}</td><td>${row.worked_minutes ? Math.round(row.worked_minutes / 6) / 10 + 'h' : '—'}</td><td>${row.late_minutes || '—'}</td><td>${statusBadge(row.status)}</td><td><button class="btn btn-secondary btn-sm" data-hr-action="add-correction" data-employee-id="${e(row.employee_id)}" data-date="${e(row.work_date)}">Correct</button></td></tr>`).join('') : `<tr><td colspan="9">${emptyState('No records for this range.')}</td></tr>`}</tbody></table></div></section>${renderCorrectionDrawer()}`;
  }

  function renderLegacyCorrectionDrawer(empId = '', date = '') {
    return `<div class="drawer-backdrop" id="hr-correction-drawer" hidden><aside class="drawer"><div class="drawer-header"><h3>Add Attendance Correction</h3><button data-hr-close-drawer>✕</button></div><form data-hr-correction-form><input type="hidden" name="employee_id" value="${e(empId)}" /><input type="hidden" name="work_date" value="${e(date)}" /><div class="form-field"><label>Date *</label><input name="work_date_display" type="date" value="${e(date)}" /></div><div class="form-grid"><div class="form-field"><label>Check-in time</label><input name="check_in" type="time" /></div><div class="form-field"><label>Check-out time</label><input name="check_out" type="time" /></div></div><div class="form-field"><label>Reason *</label><textarea name="reason" rows="3" placeholder="Min 3 characters"></textarea></div><div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Save correction</button></div></form></aside></div>`;
  }

  function renderBaseCorrectionDrawer() {
    const { drawerOpen, draft } = hrState.corrections;
    const selectedEmployee = String(draft?.employeeId || '');
    const workDate = draft?.workDate || today();
    const employees = (hrState.employees.data || []).filter(employee => employee.status !== 'Inactive');
    const employeeOptions = employees.map(employee => `<option value="${e(employee.id)}" ${String(employee.id) === selectedEmployee ? 'selected' : ''}>${e(employee.full_name)}${employee.employee_code ? ` · ${e(employee.employee_code)}` : ''}${employee.crm_user_key ? ' · CRM linked' : ''}</option>`).join('');
    const directoryHint = hrState.employees.loading ? 'Loading the employee directory…' : (employees.length ? 'Choose the employee and only adjust the missing or incorrect time. The original device punches remain unchanged.' : 'Create an employee record before recording an attendance correction.');
    return `<div class="drawer-backdrop" id="hr-correction-drawer" ${drawerOpen ? '' : 'hidden'}><aside class="drawer hr-correction-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Attendance exception</div><h3>Record a correction</h3><p>Corrections sit beside, never over, the original device history.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-correction-form><section class="hr-drawer-section"><h4>Correction detail</h4><div class="form-field"><label>Employee *</label><select name="employee_id" required ${employees.length ? '' : 'disabled'}><option value="">Select employee</option>${employeeOptions}</select></div><div class="form-field"><label>Work date *</label><input name="work_date" type="date" max="${e(today())}" value="${e(workDate)}" required /></div><div class="form-grid hr-correction-action-grid"><div class="form-field"><label>Check-in action *</label><select name="check_in_action"><option value="unchanged">Keep current effective time</option><option value="set">Set the time below</option><option value="clear">Clear prior HR override</option></select><small>Clear returns this field to device evidence.</small></div><div class="form-field"><label>Check-out action *</label><select name="check_out_action"><option value="unchanged">Keep current effective time</option><option value="set">Set the time below</option><option value="clear">Clear prior HR override</option></select><small>Clear returns this field to device evidence.</small></div></div><div class="form-grid"><div class="form-field"><label>Corrected check-in</label><input name="check_in" type="time" /><small>Required only when set is selected.</small></div><div class="form-field"><label>Corrected check-out</label><input name="check_out" type="time" /><small>Required only when set is selected.</small></div></div><div class="form-field"><label>Reason *</label><textarea name="reason" rows="3" minlength="3" placeholder="Explain what was corrected and why" required></textarea></div><p class="hr-form-help">${e(directoryHint)}</p></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit" ${employees.length ? '' : 'disabled'}>Save correction</button></div></form></aside></div>`;
  }

  function renderAttendanceAdjustmentDrawer() {
    const { adjustmentDrawerOpen, adjustmentDraft } = hrState.corrections;
    if (!adjustmentDrawerOpen || !adjustmentDraft) return '<div class="drawer-backdrop" id="hr-attendance-adjustment-drawer" hidden></div>';
    const row = adjustmentDraft.row || attendanceRowForKey(adjustmentDraft.key);
    const inputTime = value => {
      const raw = String(value || '');
      const match = /(?:T|\s)(\d{2}:\d{2})/.exec(raw);
      return /^\d{2}:\d{2}$/.test(raw) ? raw : match ? match[1] : '';
    };
    const employeeName = row?.employee_name || adjustmentDraft.employeeName || 'Employee';
    const workDate = row?.work_date || adjustmentDraft.workDate || today();
    const checkIn = inputTime(row?.effective_check_in || row?.check_in_local);
    const checkOut = inputTime(row?.effective_check_out || row?.check_out_local);
    return `<div class="drawer-backdrop" id="hr-attendance-adjustment-drawer"><aside class="drawer hr-attendance-adjustment-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Closed-period request</div><h3>Request payroll adjustment</h3><p>The original attendance and finalized payroll remain protected. HR can request a controlled adjustment for Payroll review.</p></div><button type="button" data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-attendance-adjustment-form><input type="hidden" name="employee_id" value="${e(row?.employee_id || adjustmentDraft.employeeId || '')}" /><input type="hidden" name="work_date" value="${e(workDate)}" /><section class="hr-drawer-section"><h4>${e(employeeName)} · ${e(pakistanDateLabel(workDate, { day: 'numeric', month: 'short', year: 'numeric' }))}</h4><section class="hr-attendance-adjustment-protection"><span>${hrIcon('alert')}</span><div><strong>Source attendance will not be overwritten.</strong><p>Payroll receives the requested time change and reason as a separately reviewed adjustment record.</p></div></section><div class="form-grid"><div class="form-field"><label>Requested check-in</label><input name="check_in" type="time" value="${e(checkIn)}" /></div><div class="form-field"><label>Requested check-out</label><input name="check_out" type="time" value="${e(checkOut)}" /></div></div><div class="form-field"><label>Reason and evidence reference *</label><textarea name="reason" rows="4" minlength="3" maxlength="500" required placeholder="Explain the attendance error and the approved evidence reference"></textarea></div><p class="hr-form-help">This request is not a correction approval. Payroll must review it before any financial adjustment is created.</p></section><div class="hr-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Cancel</button><button type="submit" class="btn btn-gold">Send to Payroll review</button></div></form></aside></div>`;
  }

  function renderCorrectionDrawer() {
    const draft = hrState.corrections.draft;
    const selectedEmployee = String(draft?.employeeId || '');
    const workDate = draft?.workDate || today();
    const selectedRow = attendanceRowForKey(draft?.key);
    const directHistory = selectedRow?.revision_history || selectedRow?.calculation?.revision_history || [];
    const listHistory = (hrState.corrections.data || []).filter(item => String(item.employee_id) === selectedEmployee && item.work_date === workDate);
    const revisionHistory = Array.isArray(directHistory) && directHistory.length ? directHistory : listHistory;
    const highestRevision = revisionHistory.reduce((highest, item) => Math.max(highest, n(item.revision ?? item.revision_number)), n(selectedRow?.revision ?? selectedRow?.revision_number ?? selectedRow?.correction_revision));
    const nextRevision = highestRevision ? highestRevision + 1 : 1;
    const summary = revisionHistory.length
      ? `<section class="hr-correction-revision-card"><div><span>Revision history</span><strong>Revision ${e(nextRevision)} will merge with the latest effective time.</strong><small>Set changes one field, while clear explicitly removes only a previous HR override for that field.</small></div><ol>${revisionHistory.slice().sort((a, b) => n(a.revision ?? a.revision_number) - n(b.revision ?? b.revision_number)).map(item => `<li><b>R${e(item.revision ?? item.revision_number ?? '?')}</b><span>${e(item.effective_check_in || item.check_in_local || item.check_in || '-')} / ${e(item.effective_check_out || item.check_out_local || item.check_out || '-')}</span><small>${e(item.check_in_action === 'clear' || item.check_out_action === 'clear' ? 'Explicit field clear. ' : '')}${e(item.reason || 'Reason recorded')}</small></li>`).join('')}</ol></section>`
      : `<section class="hr-correction-revision-card is-first"><div><span>Revision integrity</span><strong>This is revision 1 for the selected time fields.</strong><small>Future corrections retain this original decision and merge field-by-field instead of replacing it.</small></div></section>`;
    const timeHint = selectedRow ? `Current effective time: ${selectedRow.effective_check_in || selectedRow.check_in_local || '-'} to ${selectedRow.effective_check_out || selectedRow.check_out_local || '-'}. Choose Keep, Set, or Clear for each field explicitly.` : 'Choose Keep, Set, or Clear for each field. Set requires a time; Clear removes only an earlier HR override and never changes raw device punches.';
    const base = renderBaseCorrectionDrawer()
      .replace('<h3>Record a correction</h3>', '<h3>Record a correction revision</h3>')
      .replace('<p>Corrections sit beside, never over, the original device history.</p>', '<p>Corrections sit beside, never over, the original device history. Each revision preserves the previous effective value.</p>')
      .replace('<section class="hr-drawer-section"><h4>Correction detail</h4>', `<section class="hr-drawer-section"><h4>Correction detail</h4>${summary}`)
      .replace('<p class="hr-form-help">', `<p class="hr-form-help">${e(timeHint)} `)
      .replace('>Save correction</button>', '>Save revision</button>');
    return `${base}${renderAttendanceExplanationDrawer()}${renderAttendanceAdjustmentDrawer()}`;
  }

  function renderLegacyHrCorrections() {
    const { loading, error, data } = hrState.corrections;
    const hdr = `<div class="page-header"><div><h1>Corrections</h1><p class="page-subtitle">Manual attendance edits and their reasons</p></div><div class="header-actions"><button class="btn btn-gold" data-hr-action="add-correction" data-employee-id="" data-date="">+ Add Correction</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Loading…');
    return hdr + `<section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Date</th><th>Employee</th><th>Check-in</th><th>Check-out</th><th>Reason</th><th>By</th></tr></thead><tbody>${data.length ? data.map(row => `<tr><td>${e(row.work_date)}</td><td>${e(row.employee_name || '—')}</td><td>${e(row.check_in_local || '—')}</td><td>${e(row.check_out_local || '—')}</td><td>${e(row.reason)}</td><td>${e(row.created_by_name || '—')}</td></tr>`).join('') : `<tr><td colspan="6">${emptyState('No corrections yet.')}</td></tr>`}</tbody></table></div></section>${renderCorrectionDrawer()}`;
  }

  function renderHrCorrections() {
    const { loading, error, data, from, to } = hrState.corrections;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Attendance integrity',
      title: 'Corrections',
      description: 'Resolve genuine exceptions with a clear reason while keeping the original device trail intact.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-action="load-corrections">${hrIcon('refresh')} Refresh</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-correction">${hrIcon('alert')} Record correction</button>`,
      meta: `<span>${hrIcon('pulse')} Auditable adjustments</span><span>${hrIcon('calendar')} Pakistan-time work dates</span>`
    });
    const tabs = renderHrWorkspaceTabs(ATTENDANCE_WORKSPACE_TABS);
    const controls = `<div class="hr-attendance-controls"><label class="hr-roster-date"><span>From</span><input type="date" value="${e(from)}" data-hr-correction-from /></label><label class="hr-roster-date"><span>To</span><input type="date" value="${e(to)}" data-hr-correction-to /></label><button type="button" class="btn btn-gold hr-header-button" data-hr-action="load-corrections">Apply</button></div>`;
    if (loading) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-roster-skeleton"><span class="hr-skeleton hr-skeleton-roster"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Corrections could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="load-corrections">Try again</button></section></div>`;
    const rows = Array.isArray(data) ? data : [];
    const correctedCheckIns = rows.filter(row => row.check_in).length;
    const correctedCheckOuts = rows.filter(row => row.check_out).length;
    const createdBy = new Set(rows.map(row => row.created_by_name).filter(Boolean)).size;
    const correctionRow = row => `<tr><td><span class="hr-attendance-date"><strong>${e(pakistanDateLabel(row.work_date, { day: 'numeric', month: 'short' }))}</strong><small>${e(weekdayName(row.work_date))}</small></span></td><td><span class="hr-attendance-person"><b>${e(String(row.employee_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?')}</b><span><strong>${e(row.employee_name || 'Removed employee')}</strong><small>Employee adjustment</small></span></span></td><td><span class="hr-attendance-time">${e(row.check_in_local || '—')}</span></td><td><span class="hr-attendance-time">${e(row.check_out_local || '—')}</span></td><td><span class="hr-correction-reason">${e(row.reason || 'No reason recorded')}</span></td><td><span class="hr-correction-author">${e(row.created_by_name || 'HR team')}</span></td></tr>`;
    return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Correction window</span><strong>${e(pakistanDateLabel(from, { day: 'numeric', month: 'short' }))} - ${e(pakistanDateLabel(to, { day: 'numeric', month: 'short', year: 'numeric' }))}</strong></div>${controls}</section><section class="hr-attendance-stats">${`<article class="hr-attendance-stat hr-attendance-stat-navy"><strong>${rows.length}</strong><span>Recorded corrections</span><small>In the selected period</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-emerald"><strong>${correctedCheckIns}</strong><span>Check-ins adjusted</span><small>Time-in exceptions</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-violet"><strong>${correctedCheckOuts}</strong><span>Check-outs adjusted</span><small>Time-out exceptions</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-amber"><strong>${createdBy}</strong><span>HR reviewers</span><small>Named audit trail</small></article>`}</section><section class="hr-attendance-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Correction ledger</span><h2>Auditable attendance adjustments</h2><p>Each correction records its employee, work date, changed times and reason without editing raw punches.</p></div><span>${rows.length} records</span></div><div class="hr-attendance-table-wrap"><table class="hr-attendance-table hr-corrections-table"><thead><tr><th>Work date</th><th>Employee</th><th>Check-in</th><th>Check-out</th><th>Reason</th><th>Recorded by</th></tr></thead><tbody>${rows.length ? rows.map(correctionRow).join('') : `<tr><td colspan="6"><div class="hr-empty-inline"><span>${hrIcon('alert')}</span><div><strong>No corrections in this period.</strong><p>When a real exception occurs, record it here with the employee and a clear reason.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-correction">Record correction</button></div></td></tr>`}</tbody></table></div></section>${renderCorrectionDrawer()}</div>`;
  }

  function renderLegacyHrLeave() {
    const { loading, error, data } = hrState.leave;
    const { data: holidays, loading: hloading } = hrState.holidays;
    const hdr = `<div class="page-header"><div><h1>Leave & Holidays</h1><p class="page-subtitle">Leave requests and public holidays</p></div><div class="header-actions"><button class="btn btn-secondary" data-hr-action="add-holiday">+ Holiday</button><button class="btn btn-gold" data-hr-action="add-leave">+ Leave Request</button></div></div>`;
    if (loading || hloading) return hdr + loader();
    if (error) return hdr + errorState(error);
    const leaveRows = data || [];
    const holidayRows = holidays || [];
    return hdr + `<section class="grid grid-2" style="margin-top:16px"><div class="card card-pad"><div class="section-title"><div><h3>Leave Requests</h3></div></div><div class="table-wrap"><table><thead><tr><th>Employee</th><th>Type</th><th>From</th><th>To</th><th>Days</th><th>Status</th><th></th></tr></thead><tbody>${leaveRows.length ? leaveRows.map(row => `<tr><td>${e(row.employee_name || '—')}</td><td>${e(row.leave_type)}</td><td>${e(row.start_date)}</td><td>${e(row.end_date)}</td><td>${e(row.days)}</td><td>${statusBadge(row.status)}</td><td>${row.status === 'Pending' ? `<button class="btn btn-gold btn-sm" data-hr-approve-leave="${e(row.id)}">Approve</button> <button class="btn btn-secondary btn-sm" data-hr-reject-leave="${e(row.id)}">Reject</button>` : ''}</td></tr>`).join('') : `<tr><td colspan="7">${emptyState('No leave requests.')}</td></tr>`}</tbody></table></div></div><div class="card card-pad"><div class="section-title"><div><h3>Holidays</h3></div></div><div class="table-wrap"><table><thead><tr><th>Date</th><th>Name</th><th></th></tr></thead><tbody>${holidayRows.length ? holidayRows.map(h => `<tr><td>${e(h.holiday_date)}</td><td>${e(h.name)}</td><td><button class="btn btn-secondary btn-sm" data-hr-delete-holiday="${e(h.id)}">Remove</button></td></tr>`).join('') : `<tr><td colspan="3">${emptyState('No holidays.')}</td></tr>`}</tbody></table></div></div></section>${renderLeaveDrawer()}${renderHolidayDrawer()}`;
  }

  function renderLegacyLeaveDrawer() {
    return `<div class="drawer-backdrop" id="hr-leave-drawer" hidden><aside class="drawer"><div class="drawer-header"><h3>Add Leave Request</h3><button data-hr-close-drawer>✕</button></div><form data-hr-leave-form><div class="form-field"><label>Employee *</label><select name="employee_id" data-hr-employee-select><option value="">Select employee</option>${(hrState.employees.data || []).map(emp => `<option value="${e(emp.id)}">${e(emp.full_name)}</option>`).join('')}</select></div><div class="form-field"><label>Leave type *</label><select name="leave_type"><option>Annual</option><option>Casual</option><option>Sick</option><option>Unpaid</option><option>Other</option></select></div><div class="form-grid"><div class="form-field"><label>From *</label><input name="start_date" type="date" required /></div><div class="form-field"><label>To *</label><input name="end_date" type="date" required /></div></div><div class="form-field"><label>Reason</label><textarea name="reason" rows="3"></textarea></div><div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Submit request</button></div></form></aside></div>`;
  }

  function renderLegacyHolidayDrawer() {
    return `<div class="drawer-backdrop" id="hr-holiday-drawer" hidden><aside class="drawer"><div class="drawer-header"><h3>Add Holiday</h3><button data-hr-close-drawer>✕</button></div><form data-hr-holiday-form><div class="form-field"><label>Date *</label><input name="holiday_date" type="date" required /></div><div class="form-field"><label>Name *</label><input name="name" placeholder="e.g. Eid ul-Fitr" required /></div><div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Save holiday</button></div></form></aside></div>`;
  }

  function leaveChargeContext(item) {
    const charge = item?.chargeable_days ?? item?.charge_summary?.chargeable_days ?? item?.charge_plan?.chargeable_days;
    const numericCharge = Number(charge);
    const chargeableDays = charge === undefined || charge === null || charge === '' || !Number.isFinite(numericCharge) ? null : numericCharge;
    const calculationBasis = String(item?.calculation_basis ?? item?.charge_summary?.calculation_basis ?? item?.charge_plan?.calculation_basis ?? '').trim();
    const policyExplanation = String(item?.policy_explanation ?? item?.charge_summary?.policy_explanation ?? item?.charge_plan?.policy_explanation ?? '').trim();
    const basisLabel = calculationBasis === 'legacy_calendar'
      ? 'Legacy calendar calculation'
      : calculationBasis ? `Policy basis: ${calculationBasis.replace(/_/g, ' ')}` : '';
    return { chargeableDays, label: policyExplanation || basisLabel };
  }

  function renderHrLeave() {
    const { loading, error, data: leaveData, from, to, drawerOpen } = hrState.leave;
    const { loading: holidaysLoading, error: holidaysError, data: holidayData, drawerOpen: holidayDrawerOpen } = hrState.holidays;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Time away planning',
      title: 'Leave & Holidays',
      description: 'Review employee leave decisions alongside company holidays so coverage and attendance stay aligned.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-action="load-leave">${hrIcon('refresh')} Refresh</button><button type="button" class="btn btn-secondary hr-header-button" data-screen="hr-leave-quotas">${hrIcon('pulse')} Balances</button><button type="button" class="btn btn-secondary hr-header-button" data-hr-action="add-holiday">${hrIcon('calendar')} Add holiday</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-leave">${hrIcon('workforce')} Record leave</button>`,
      meta: `<span>${hrIcon('pulse')} Decision queue</span><span>${hrIcon('calendar')} Attendance-aware leave calendar</span><span>${hrIcon('checkin')} Entitlement guardrails</span>`
    });
    const tabs = renderHrWorkspaceTabs(ATTENDANCE_WORKSPACE_TABS);
    const controls = `<div class="hr-attendance-controls"><label class="hr-roster-date"><span>From</span><input type="date" value="${e(from)}" data-hr-leave-from /></label><label class="hr-roster-date"><span>To</span><input type="date" value="${e(to)}" data-hr-leave-to /></label><button type="button" class="btn btn-gold hr-header-button" data-hr-action="load-leave">Apply</button></div>`;
    if (loading || holidaysLoading) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-roster-skeleton"><span class="hr-skeleton hr-skeleton-roster"></span></section></div>`;
    if (error || holidaysError) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Leave planning could not load.</strong><p>${e(error || holidaysError)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="load-leave">Try again</button></section></div>`;
    const leaves = Array.isArray(leaveData) ? leaveData : [];
    const holidays = Array.isArray(holidayData) ? holidayData : [];
    const pending = leaves.filter(item => item.status === 'Pending');
    const approved = leaves.filter(item => item.status === 'Approved');
    const approvedDays = approved.reduce((total, item) => total + (leaveChargeContext(item).chargeableDays ?? n(item.days)), 0);
    const upcomingHolidays = holidays.filter(item => item.holiday_date >= today()).sort((a, b) => a.holiday_date.localeCompare(b.holiday_date));
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const leaveRow = item => {
      const context = leaveChargeContext(item);
      const status = item.status || 'Pending';
      const requestedDays = n(item.days);
      const chargedLabel = context.chargeableDays === null
        ? `${requestedDays} requested day${requestedDays === 1 ? '' : 's'}`
        : `${context.chargeableDays} chargeable day${context.chargeableDays === 1 ? '' : 's'}`;
      const canOverride = status === 'Pending' && item.policy_override_supported !== false && item.override_allowed !== false;
      const controls = status === 'Pending'
        ? `<button type="button" class="hr-overtime-approve" data-hr-approve-leave="${e(item.id)}">Approve</button><button type="button" class="hr-overtime-reject" data-hr-reject-leave="${e(item.id)}">Reject</button>${canOverride ? `<button type="button" class="hr-leave-control" data-hr-action="override-leave" data-id="${e(item.id)}">Override</button>` : ''}<button type="button" class="hr-leave-control" data-hr-action="cancel-leave" data-id="${e(item.id)}">Cancel</button>`
        : status === 'Approved'
          ? `<span class="hr-leave-resolved">${e(item.decided_by_name || 'Decision recorded')}</span><button type="button" class="hr-leave-control" data-hr-action="cancel-leave" data-id="${e(item.id)}">Cancel</button>`
          : `<span class="hr-leave-resolved">${e(item.decided_by_name || 'Decision recorded')}</span>`;
      return `<tr><td><span class="hr-attendance-person"><b>${e(initials(item.employee_name))}</b><span><strong>${e(item.employee_name || 'Removed employee')}</strong><small>${e(item.leave_type || 'Leave')} request</small></span></span></td><td><span class="hr-leave-dates"><strong>${e(pakistanDateLabel(item.start_date, { day: 'numeric', month: 'short' }))} - ${e(pakistanDateLabel(item.end_date, { day: 'numeric', month: 'short' }))}</strong><small>${e(chargedLabel)}</small></span></td><td><span class="hr-correction-reason">${e(item.reason || 'No reason recorded')}${context.label ? `<small class="hr-leave-policy-tag">${e(context.label)}</small>` : ''}</span></td><td>${statusBadge(status)}</td><td><div class="hr-leave-actions">${controls}</div></td></tr>`;
    };
    const holidayRow = item => `<li><time datetime="${e(item.holiday_date)}"><strong>${e(pakistanDateLabel(item.holiday_date, { day: 'numeric', month: 'short' }))}</strong><small>${e(weekdayName(item.holiday_date))}</small></time><span><strong>${e(item.name)}</strong><small>${item.holiday_date < today() ? 'Past holiday' : 'Company holiday'}</small></span><button type="button" data-hr-delete-holiday="${e(item.id)}" aria-label="Remove ${e(item.name)}">×</button></li>`;
    return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Planning window</span><strong>${e(pakistanDateLabel(from, { day: 'numeric', month: 'short' }))} - ${e(pakistanDateLabel(to, { day: 'numeric', month: 'short', year: 'numeric' }))}</strong></div>${controls}</section><section class="hr-attendance-stats">${metric(leaves.length, 'Leave requests', 'Across the selected period', 'navy')}${metric(pending.length, 'Awaiting decision', pending.length ? 'Requires HR review' : 'Decision queue is clear', 'amber')}${metric(`${approvedDays}d`, 'Approved leave', `${approved.length} approved request${approved.length === 1 ? '' : 's'}`, 'emerald')}${metric(upcomingHolidays.length, 'Upcoming holidays', upcomingHolidays.length ? 'Included in attendance' : 'No future holidays listed', 'violet')}</section><section class="hr-leave-policy-guide"><span>${hrIcon('checkin')}</span><div><strong>Approval respects leave entitlement.</strong><p>Annual, Casual and Sick leave need a matching yearly quota with enough remaining balance. Unpaid and Other leave stay flexible; all decisions remain permanent and auditable.</p></div><button type="button" data-screen="hr-leave-quotas">Review balances ${hrIcon('arrow')}</button></section><section class="hr-leave-layout"><section class="hr-attendance-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Decision queue</span><h2>Employee leave requests</h2><p>Approve or reject a request before it changes attendance calculation for the affected dates.</p></div><span>${pending.length} pending</span></div><div class="hr-attendance-table-wrap"><table class="hr-attendance-table hr-leave-table"><thead><tr><th>Employee</th><th>Leave period</th><th>Reason</th><th>Status</th><th></th></tr></thead><tbody>${leaves.length ? leaves.map(leaveRow).join('') : `<tr><td colspan="5"><div class="hr-empty-inline"><span>${hrIcon('calendar')}</span><div><strong>No leave requests in this period.</strong><p>Record a leave request to keep coverage, roster and attendance aligned.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-leave">Record leave</button></div></td></tr>`}</tbody></table></div></section><aside class="hr-holiday-panel"><div class="hr-holiday-panel-heading"><div><span class="hr-panel-kicker">Company calendar</span><h2>Holidays</h2><p>Applied to every employee's attendance calculation.</p></div><button type="button" data-hr-action="add-holiday">${hrIcon('calendar')} Add</button></div>${holidays.length ? `<ul class="hr-holiday-list">${holidays.sort((a, b) => a.holiday_date.localeCompare(b.holiday_date)).map(holidayRow).join('')}</ul>` : `<div class="hr-holiday-empty"><span>${hrIcon('calendar')}</span><strong>No holidays in this window.</strong><p>Add public holidays before scheduling the period.</p></div>`}</aside></section>${renderLeaveDrawer(drawerOpen)}${renderHolidayDrawer(holidayDrawerOpen)}</div>`;
  }

  function renderLeaveDrawer(open = false) {
    const employees = (hrState.employees.data || []).filter(employee => employee.status !== 'Inactive');
    const options = employees.map(employee => `<option value="${e(employee.id)}">${e(employee.full_name)}${employee.employee_code ? ` · ${e(employee.employee_code)}` : ''}${employee.crm_user_key ? ' · CRM linked' : ''}</option>`).join('');
    const help = hrState.employees.loading ? 'Loading the employee directory…' : (employees.length ? 'The selected employee’s approved leave will be reflected in attendance for these dates.' : 'Create an employee record before recording leave.');
    return `<div class="drawer-backdrop" id="hr-leave-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-leave-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Leave request</div><h3>Record leave</h3><p>Capture an employee’s requested time away for HR review and attendance calculation.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-leave-form><section class="hr-drawer-section"><h4>Leave detail</h4><div class="form-field"><label>Employee *</label><select name="employee_id" required ${employees.length ? '' : 'disabled'}><option value="">Select employee</option>${options}</select></div><div class="form-field"><label>Leave type *</label><select name="leave_type"><option>Annual</option><option>Casual</option><option>Sick</option><option>Unpaid</option><option>Other</option></select></div><div class="form-grid"><div class="form-field"><label>From *</label><input name="start_date" type="date" value="${e(today())}" required /></div><div class="form-field"><label>To *</label><input name="end_date" type="date" value="${e(today())}" required /></div></div><div class="form-field"><label>Reason / note</label><textarea name="reason" rows="3" placeholder="Reason for the requested leave"></textarea></div><p class="hr-form-help">${e(help)}</p></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit" ${employees.length ? '' : 'disabled'}>Submit for review</button></div></form></aside></div>`;
  }

  function renderLeaveControlDrawer() {
    const control = hrState.leave.override;
    const leave = control?.leave;
    if (!leave) return '<div class="drawer-backdrop" id="hr-leave-control-drawer" hidden></div>';
    const cancelling = control.mode === 'cancel';
    const charge = leaveChargeContext(leave);
    const period = `${pakistanDateLabel(leave.start_date, { day: 'numeric', month: 'short', year: 'numeric' })} to ${pakistanDateLabel(leave.end_date, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const policyDetail = charge.label ? `<small>${e(charge.label)}</small>` : '';
    return `<div class="drawer-backdrop" id="hr-leave-control-drawer"><aside class="drawer hr-leave-control-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Controlled leave decision</div><h3>${cancelling ? 'Cancel leave request' : 'Record policy override'}</h3><p>${cancelling ? 'Cancellation preserves the leave audit trail and removes its attendance effect only when the server confirms the open-period safeguard.' : 'Use this only for a documented exception. The server remains the source of truth for policy, balance and payroll-close safeguards.'}</p></div><button type="button" data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-leave-control-form data-mode="${cancelling ? 'cancel' : 'override'}"><input type="hidden" name="leave_id" value="${e(leave.id)}" /><section class="hr-drawer-section"><h4>${e(leave.employee_name || 'Employee')} - ${e(leave.leave_type || 'Leave')}</h4><div class="hr-leave-control-summary"><span>${e(period)}</span><strong>${charge.chargeableDays === null ? `${e(leave.days)} requested day${n(leave.days) === 1 ? '' : 's'}` : `${e(charge.chargeableDays)} chargeable day${charge.chargeableDays === 1 ? '' : 's'}`}</strong>${policyDetail}</div><div class="form-field"><label>${cancelling ? 'Cancellation reason *' : 'Override reason *'}</label><textarea name="reason" rows="4" minlength="3" maxlength="500" required placeholder="${cancelling ? 'Why is this leave request being cancelled?' : 'Document the approved exception and evidence reference.'}"></textarea></div><p class="hr-form-help">${cancelling ? 'A cancelled request can no longer be used for attendance. Submit a new request for any replacement dates.' : 'An override reason is recorded with the decision; it does not rewrite the original employee request.'}</p></section><div class="hr-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Back</button><button type="submit" class="btn ${cancelling ? 'btn-secondary' : 'btn-gold'}">${cancelling ? 'Cancel request' : 'Approve with override'}</button></div></form></aside></div>`;
  }

  function renderHolidayDrawer(open = false) {
    const drawer = `<div class="drawer-backdrop" id="hr-holiday-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-holiday-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Company calendar</div><h3>Add holiday</h3><p>A company holiday is applied to all employee attendance calculations for that date.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-holiday-form><section class="hr-drawer-section"><h4>Holiday detail</h4><div class="form-field"><label>Date *</label><input name="holiday_date" type="date" value="${e(today())}" required /></div><div class="form-field"><label>Holiday name *</label><input name="name" placeholder="e.g. Eid ul-Fitr" required /></div><p class="hr-form-help">This is a company-wide calendar entry, not an employee leave request.</p></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">Save holiday</button></div></form></aside></div>`;
    return `${drawer}${renderLeaveControlDrawer()}`;
  }

  function renderLegacyHrReports() {
    const { loading, error, data, month } = hrState.reports;
    const hdr = `<div class="page-header"><div><h1>HR Reports</h1><p class="page-subtitle">Monthly attendance summary per employee</p></div><div class="header-actions"><input type="month" value="${e(month)}" data-hr-report-month /><button class="btn btn-secondary" data-hr-load-report>Load</button><a class="btn btn-gold" href="/api/hr/reports/monthly?month=${e(month)}&format=csv" download>Export CSV</a></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Click Load to generate the report.');
    const rows = data.data || [];
    return hdr + `<section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Code</th><th>Employee</th><th>Department</th><th>Scheduled</th><th>Present</th><th>Late</th><th>Half day</th><th>Absent</th><th>Leave</th><th>Worked h</th><th>OT h</th></tr></thead><tbody>${rows.length ? rows.map(row => `<tr><td>${e(row.employee_code || '—')}</td><td>${e(row.employee_name)}</td><td>${e(row.department || '—')}</td><td>${row.scheduled_days}</td><td>${row.present}</td><td>${row.late}</td><td>${row.half_day}</td><td>${row.absent}</td><td>${row.leave}</td><td>${row.worked_hours}</td><td>${row.overtime_hours}</td></tr>`).join('') : `<tr><td colspan="11">${emptyState('No data for this month.')}</td></tr>`}</tbody></table></div></section>`;
  }

  function renderHrReports() {
    const { loading, error, data, month } = hrState.reports;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Workforce intelligence',
      title: 'HR Reports',
      description: 'See the monthly attendance picture, isolate exceptions and export an auditable employee-level report.',
      actions: `<label class="hr-report-month-control"><span>Report month</span><input type="month" value="${e(month)}" data-hr-report-month /></label><button type="button" class="btn btn-secondary hr-header-button" data-hr-load-report>${hrIcon('refresh')} Run report</button><a class="btn btn-gold hr-header-button" href="/api/hr/reports/monthly?month=${e(month)}&format=csv" download>${hrIcon('arrow')} Export CSV</a>`,
      meta: `<span>${hrIcon('calendar')} Pakistan-time monthly close</span><span>${hrIcon('checkin')} Attendance and work-time source</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-report-skeleton"><span class="hr-skeleton hr-skeleton-report-kpis"></span><span class="hr-skeleton hr-skeleton-report-main"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>The monthly report could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-load-report>Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('pulse')}</div><div><strong>Monthly report is ready to run.</strong><p>Select a month to calculate the workforce summary from attendance, approved leave and recorded work time.</p></div><button type="button" class="btn btn-gold" data-hr-load-report>Run monthly report</button></section></div>`;

    const rows = Array.isArray(data.data) ? data.data : [];
    const sum = key => rows.reduce((total, row) => total + n(row[key]), 0);
    const scheduled = sum('scheduled_days');
    const recorded = sum('present');
    const absent = sum('absent');
    const missing = sum('missing_punch');
    const late = sum('late');
    const halfDay = sum('half_day');
    const leave = sum('leave');
    const worked = Math.round(sum('worked_hours') * 10) / 10;
    const overtime = Math.round(sum('overtime_hours') * 10) / 10;
    const attendanceRate = scheduled ? Math.min(100, Math.round((recorded / scheduled) * 100)) : 0;
    const exceptions = absent + missing + halfDay;
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const statusParts = [
      { label: 'Recorded', value: recorded, className: 'recorded' },
      { label: 'Leave', value: leave, className: 'leave' },
      { label: 'Late', value: late, className: 'late' },
      { label: 'Exception', value: exceptions, className: 'exception' }
    ].filter(item => item.value > 0);
    const statusTotal = statusParts.reduce((total, item) => total + item.value, 0) || 1;
    const departmentMap = new Map();
    rows.forEach(row => {
      const name = row.department || 'Unassigned';
      const item = departmentMap.get(name) || { name, people: 0, scheduled: 0, recorded: 0, exceptions: 0, worked: 0 };
      item.people += 1; item.scheduled += n(row.scheduled_days); item.recorded += n(row.present); item.exceptions += n(row.absent) + n(row.missing_punch) + n(row.half_day); item.worked += n(row.worked_hours);
      departmentMap.set(name, item);
    });
    const departments = [...departmentMap.values()].sort((a, b) => b.exceptions - a.exceptions || b.recorded - a.recorded || a.name.localeCompare(b.name));
    const flagged = rows.map(row => ({ ...row, exceptions: n(row.absent) + n(row.missing_punch) + n(row.half_day) })).filter(row => row.exceptions > 0).sort((a, b) => b.exceptions - a.exceptions || b.absent - a.absent || b.missing_punch - a.missing_punch);
    const employeeRow = row => `<tr><td><span class="hr-attendance-person"><b>${e(String(row.employee_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?')}</b><span><strong>${e(row.employee_name || 'Unnamed employee')}</strong><small>${e(row.employee_code || 'No employee code')} · ${e(row.department || 'Unassigned')}</small></span></span></td><td>${e(row.scheduled_days)}</td><td><span class="hr-report-recorded"><strong>${e(row.present)}</strong><small>${n(row.scheduled_days) ? `${Math.min(100, Math.round((n(row.present) / n(row.scheduled_days)) * 100))}% recorded` : 'No scheduled days'}</small></span></td><td><span class="hr-report-exception ${n(row.absent) + n(row.missing_punch) + n(row.half_day) ? 'has-exception' : ''}">${n(row.absent) + n(row.missing_punch) + n(row.half_day) ? `${n(row.absent)} absent · ${n(row.missing_punch)} missing · ${n(row.half_day)} half` : 'Clear'}</span></td><td>${n(row.late) ? `${e(row.late)} (${e(row.late_minutes)}m)` : '-'}</td><td>${e(row.leave)}</td><td>${e(row.worked_hours)}h</td><td>${e(row.overtime_hours)}h</td></tr>`;
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-report-period"><div><span>Reporting period</span><strong>${e(pakistanDateLabel(`${month}-01`, { month: 'long', year: 'numeric' }))}</strong><small>${e(data.from || `${month}-01`)} to ${e(data.to || month)}</small></div><p>Live calculations include active employees only. Future calendar dates are excluded until they occur.</p></section><section class="hr-attendance-stats">${metric(scheduled, 'Scheduled workdays', `${rows.length} active employee${rows.length === 1 ? '' : 's'}`, 'navy')}${metric(`${attendanceRate}%`, 'Attendance recorded', `${recorded} of ${scheduled} scheduled days`, attendanceRate >= 90 ? 'emerald' : 'amber')}${metric(exceptions, 'Exceptions', `${absent} absent · ${missing} missing · ${halfDay} half-day`, exceptions ? 'amber' : 'slate')}${metric(`${worked}h`, 'Worked time', `${overtime}h recorded overtime`, 'violet')}</section><section class="hr-report-overview"><article class="hr-report-health"><div class="hr-report-panel-heading"><div><span class="hr-panel-kicker">Attendance composition</span><h2>Monthly workforce health</h2><p>Every category stays traceable to the report data rather than a generic performance score.</p></div><strong>${attendanceRate}%<small>recorded</small></strong></div><div class="hr-report-stack" role="img" aria-label="Attendance composition">${statusParts.length ? statusParts.map(item => `<span class="hr-report-stack-${item.className}" style="width:${Math.max(4, (item.value / statusTotal) * 100)}%" title="${e(item.label)}: ${e(item.value)}"></span>`).join('') : '<span class="hr-report-stack-empty"></span>'}</div><div class="hr-report-stack-legend">${statusParts.length ? statusParts.map(item => `<span><i class="hr-report-dot-${item.className}"></i>${e(item.label)} <b>${e(item.value)}</b></span>`).join('') : '<span>No monthly attendance data</span>'}</div></article><article class="hr-report-department-panel"><div class="hr-report-panel-heading"><div><span class="hr-panel-kicker">Department view</span><h2>Where attention sits</h2><p>Sorted by attendance exceptions, then recorded workdays.</p></div></div>${departments.length ? `<div class="hr-report-department-list">${departments.slice(0, 5).map(department => { const rate = department.scheduled ? Math.min(100, Math.round((department.recorded / department.scheduled) * 100)) : 0; return `<div><span><strong>${e(department.name)}</strong><small>${department.people} employee${department.people === 1 ? '' : 's'} · ${department.exceptions} exception${department.exceptions === 1 ? '' : 's'}</small></span><div class="hr-report-bar"><i style="width:${rate}%"></i></div><b>${rate}%</b></div>`; }).join('')}</div>` : `<div class="hr-empty-inline"><span>${hrIcon('pulse')}</span><div><strong>No department data yet.</strong><p>Monthly department summaries will appear after attendance is recorded.</p></div></div>`}</article></section><section class="hr-report-table-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Employee ledger</span><h2>Monthly attendance by employee</h2><p>Use this detailed view to investigate exceptions before a payroll or management decision.</p></div><span>${rows.length} employee${rows.length === 1 ? '' : 's'}</span></div><div class="hr-attendance-table-wrap"><table class="hr-attendance-table hr-report-table"><thead><tr><th>Employee</th><th>Scheduled</th><th>Recorded</th><th>Exceptions</th><th>Late</th><th>Leave</th><th>Worked</th><th>OT</th></tr></thead><tbody>${rows.length ? rows.map(employeeRow).join('') : `<tr><td colspan="8"><div class="hr-empty-inline"><span>${hrIcon('pulse')}</span><div><strong>No monthly data is available.</strong><p>Attendance will populate this report after employees are rostered and device or manual records are available.</p></div></div></td></tr>`}</tbody></table></div></section>${flagged.length ? `<section class="hr-report-exceptions"><div><span class="hr-panel-kicker">Decision queue</span><h2>Employees needing a closer look</h2><p>${flagged.length} employee${flagged.length === 1 ? '' : 's'} has an absence, missing punch or half-day this month.</p></div><div class="hr-report-flag-list">${flagged.slice(0, 5).map(row => `<button type="button" data-screen="hr-attendance"><span><strong>${e(row.employee_name)}</strong><small>${e(row.department || 'Unassigned')}</small></span><b>${e(row.exceptions)} issue${row.exceptions === 1 ? '' : 's'}</b>${hrIcon('arrow')}</button>`).join('')}</div></section>` : ''}</div>`;
  }

  function renderLegacyHrDevices() {
    const { loading, error, data } = hrState.devices;
    const hdr = `<div class="page-header"><div><h1>Devices</h1><p class="page-subtitle">ZKTeco terminals and unmatched PINs</p></div><div class="header-actions"></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Loading…');
    const { devices = [], unmatched = [] } = data;
    return hdr + `<section class="grid grid-2" style="margin-top:16px"><div class="card card-pad"><div class="section-title"><div><h3>Registered Devices</h3></div></div><div class="table-wrap"><table><thead><tr><th>Serial</th><th>Name</th><th>Location</th><th>Status</th><th>Last seen</th><th></th></tr></thead><tbody>${devices.length ? devices.map(dev => `<tr><td><code>${e(dev.serial_number)}</code></td><td>${e(dev.name || '—')}</td><td>${e(dev.location || '—')}</td><td>${statusBadge(dev.status)}${dev.online ? ' <span class="badge badge-completed" title="Online">●</span>' : ''}</td><td>${dev.last_seen_at ? fmtDate(dev.last_seen_at) : '—'}</td><td>${dev.status === 'Pending' ? `<button class="btn btn-gold btn-sm" data-hr-approve-device="${e(dev.id)}">Approve</button>` : `<button class="btn btn-secondary btn-sm" data-hr-toggle-device="${e(dev.id)}" data-status="${e(dev.status)}">${dev.status === 'Active' ? 'Disable' : 'Enable'}</button>`}</td></tr>`).join('') : `<tr><td colspan="6">${emptyState('No devices registered yet.')}</td></tr>`}</tbody></table></div></div><div class="card card-pad"><div class="section-title"><div><h3>Unmatched PINs</h3><p>Punches from PINs not linked to an employee</p></div></div><div class="table-wrap"><table><thead><tr><th>PIN</th><th>Name (from device)</th><th>Punches (30d)</th><th>Last punch</th></tr></thead><tbody>${unmatched.length ? unmatched.map(row => `<tr><td><code>${e(row.device_pin)}</code></td><td>${e(row.name || '—')}</td><td>${row.punches_30d}</td><td>${row.last_punch_at ? fmtDate(row.last_punch_at) : '—'}</td></tr>`).join('') : `<tr><td colspan="4">${emptyState('No unmatched PINs.')}</td></tr>`}</tbody></table></div></div></section>`;
  }

  function renderHrDevices() {
    const { loading, error, data, drawerOpen } = hrState.devices;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Terminal operations',
      title: 'Devices & ZKTeco',
      description: 'Keep terminal trust, live device health and biometric identity resolution in one controlled HR workspace.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-action="refresh-devices">${hrIcon('refresh')} Refresh health</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-device">${hrIcon('device')} Register terminal</button>`,
      meta: `<span>${hrIcon('device')} ZKTeco ADMS</span><span>${hrIcon('clock')} Last-seen health window</span><span>${hrIcon('alert')} Approval before ingestion</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-device-skeleton"><span class="hr-skeleton hr-skeleton-device"></span><span class="hr-skeleton hr-skeleton-device"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Device health could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="refresh-devices">Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('device')}</div><div><strong>Your device workspace is ready.</strong><p>Load terminal health and unmatched biometric PINs to begin operations.</p></div><button type="button" class="btn btn-gold" data-hr-action="refresh-devices">Load devices</button></section></div>`;

    const { devices = [], unmatched = [] } = data;
    const active = devices.filter(device => device.status === 'Active').length;
    const online = devices.filter(device => device.status === 'Active' && device.online).length;
    const pending = devices.filter(device => device.status === 'Pending').length;
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const seenCopy = device => device.last_seen_at ? `${fmtDate(device.last_seen_at)} at ${fmtTime(device.last_seen_at)}` : 'No terminal handshake yet';
    const deviceAction = device => device.status === 'Pending'
      ? `<button type="button" class="hr-device-approve" data-hr-approve-device="${e(device.id)}">Approve terminal</button>`
      : `<button type="button" class="hr-device-toggle" data-hr-toggle-device="${e(device.id)}" data-status="${e(device.status)}">${device.status === 'Active' ? 'Disable terminal' : 'Enable terminal'}</button>`;
    const deviceCard = device => `<article class="hr-device-card ${device.online && device.status === 'Active' ? 'is-online' : ''}"><div class="hr-device-card-head"><span class="hr-device-symbol">${hrIcon('device')}</span><div><div class="hr-device-title"><h3>${e(device.name || 'Unnamed terminal')}</h3><span class="hr-device-presence ${device.online && device.status === 'Active' ? 'is-online' : 'is-offline'}"><i></i>${device.online && device.status === 'Active' ? 'Online' : 'Not live'}</span></div><p>${e(device.location || 'Location not set')}</p></div>${statusBadge(device.status || 'Pending')}</div><dl class="hr-device-detail-list"><div><dt>Serial number</dt><dd><code>${e(device.serial_number)}</code></dd></div><div><dt>Last seen</dt><dd>${e(seenCopy(device))}</dd></div><div><dt>Timezone</dt><dd>${e(device.timezone_offset || 'Pakistan time')}</dd></div><div><dt>Firmware</dt><dd>${e(device.firmware || 'Not reported')}</dd></div></dl><div class="hr-device-card-footer">${device.status === 'Pending' ? `<span>Review this terminal before it can submit attendance data.</span>` : `<span>${device.status === 'Disabled' ? 'Punches are intentionally blocked.' : 'Terminal is approved for attendance data.'}</span>`}${deviceAction(device)}</div></article>`;
    const unmatchedRow = row => `<article class="hr-unmatched-row"><div class="hr-unmatched-pin"><strong>PIN ${e(row.device_pin)}</strong><span>${e(row.punches_30d)} punch${n(row.punches_30d) === 1 ? '' : 'es'} / 30d</span></div><div class="hr-unmatched-person"><strong>${e(row.name || 'No terminal name')}</strong><small>Last punch ${e(row.last_punch_at ? `${fmtDate(row.last_punch_at)} at ${fmtTime(row.last_punch_at)}` : 'not available')}</small></div><button type="button" class="hr-unmatched-link" data-hr-action="link-unmatched-pin" data-screen="hr-employees" data-pin="${e(row.device_pin)}" data-name="${e(row.name || '')}">Link employee ${hrIcon('arrow')}</button></article>`;
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-attendance-stats">${metric(devices.length, 'Registered terminals', `${active} approved for ingestion`, 'navy')}${metric(online, 'Reporting live', active ? `${online} of ${active} active terminals` : 'No approved terminal yet', online ? 'emerald' : 'slate')}${metric(pending, 'Awaiting approval', pending ? 'Terminal data remains blocked' : 'Approval queue is clear', pending ? 'amber' : 'slate')}${metric(unmatched.length, 'Unmatched biometric PINs', unmatched ? 'Resolve through employee profiles' : 'Identity resolution is clear', unmatched ? 'violet' : 'slate')}</section><section class="hr-devices-layout"><section class="hr-device-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Trusted terminal inventory</span><h2>Device health</h2><p>Only approved terminals can ingest attendance. “Online” reflects a recent ADMS handshake, not a guessed connection state.</p></div><span>${devices.length} terminal${devices.length === 1 ? '' : 's'}</span></div>${devices.length ? `<div class="hr-device-grid">${devices.map(deviceCard).join('')}</div>` : `<div class="hr-empty-inline"><span>${hrIcon('device')}</span><div><strong>No terminals are registered.</strong><p>Register a terminal manually or allow an ADMS connection to create it as pending for review.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-device">Register terminal</button></div>`}</section><aside class="hr-unmatched-panel"><div class="hr-unmatched-panel-head"><div><span class="hr-panel-kicker">Identity resolution</span><h2>Unmatched biometric PINs</h2><p>Recent terminal activity from a PIN not yet linked to an employee.</p></div><span>${unmatched.length} open</span></div>${unmatched.length ? `<div class="hr-unmatched-list">${unmatched.map(unmatchedRow).join('')}</div>` : `<div class="hr-unmatched-empty"><span>${hrIcon('checkin')}</span><strong>No unmatched PINs</strong><p>All recent biometric punches have an employee identity.</p></div>`}<div class="hr-unmatched-note"><span>${hrIcon('alert')}</span><p>Linking a PIN updates the employee’s future punch matching. Original device events stay unchanged.</p></div></aside></section>${renderDeviceDrawer(drawerOpen)}</div>`;
  }

  function renderDeviceDrawer(open = false) {
    return `<div class="drawer-backdrop" id="hr-device-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-device-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Terminal registration</div><h3>Register terminal</h3><p>Add a known ZKTeco terminal to the approval queue. It will not accept attendance data until HR approves it.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-device-form><section class="hr-drawer-section"><h4>Terminal identity</h4><div class="form-field"><label>Serial number *</label><input name="serial_number" autocomplete="off" maxlength="80" placeholder="e.g. CQZ7232460123" required /></div><div class="form-grid"><div class="form-field"><label>Terminal name</label><input name="name" maxlength="120" placeholder="e.g. Main entrance" /></div><div class="form-field"><label>Location</label><input name="location" maxlength="200" placeholder="e.g. Ground floor" /></div></div><div class="form-field"><label>Timezone offset</label><input name="timezone_offset" value="+05:00" pattern="[+-](0[0-9]|1[0-4]):[0-5][0-9]" required /></div><p class="hr-form-help">The terminal is created as <strong>Pending</strong>. Confirm its serial and physical location, then approve it from Device health after it connects.</p></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">Add to approval queue</button></div></form></aside></div>`;
  }

  function renderHrApprovals() {
    const { loading, error, data } = hrState.approvals;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Decision control', title: 'Approval Inbox',
      description: 'Review workforce decisions that need an HR response in one protected queue.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-refresh-approvals>${hrIcon('refresh')} Refresh queue</button>`,
      meta: `<span>${hrIcon('alert')} Pending decisions only</span><span>${hrIcon('pulse')} Original records stay auditable</span><span>${hrIcon('clock')} Pakistan-time operations</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-approval-skeleton"><span class="hr-skeleton hr-skeleton-approval-stats"></span><span class="hr-skeleton hr-skeleton-approval-list"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>The approval queue could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-refresh-approvals>Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('alert')}</div><div><strong>Your approval queue is ready.</strong><p>Load pending leave, overtime and terminal decisions without leaving the HR workspace.</p></div><button type="button" class="btn btn-gold" data-hr-refresh-approvals>Load approval inbox</button></section></div>`;

    const summary = data.summary || {};
    const leaves = Array.isArray(data.leaves) ? data.leaves : [];
    const overtime = Array.isArray(data.overtime) ? data.overtime : [];
    const devices = Array.isArray(data.devices) ? data.devices : [];
    const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const actions = (screen, label, markup) => window.canAccess(screen) ? markup : `<span class="hr-approval-restricted">${e(label)} permission required</span>`;
    const empty = (icon, title, copy, screen, button) => `<div class="hr-approval-empty"><span>${hrIcon(icon)}</span><div><strong>${e(title)}</strong><p>${e(copy)}</p></div>${window.canAccess(screen) ? `<button type="button" class="btn btn-secondary" data-screen="${e(screen)}">${e(button)}</button>` : ''}</div>`;
    const panel = (kicker, title, copy, count, rows) => `<section class="hr-approval-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">${e(kicker)}</span><h2>${e(title)}</h2><p>${e(copy)}</p></div><span>${e(count)} waiting</span></div><div class="hr-approval-list">${rows}</div></section>`;
    const leaveRows = leaves.map(item => `<article class="hr-approval-card"><div class="hr-approval-person"><b>${e(initials(item.employee_name))}</b><span><strong>${e(item.employee_name || 'Removed employee')}</strong><small>${e(item.leave_type || 'Leave')} &middot; ${e(n(item.days))} day${n(item.days) === 1 ? '' : 's'}</small></span></div><div class="hr-approval-detail"><span>Requested dates</span><strong>${e(pakistanDateLabel(item.start_date, { day: 'numeric', month: 'short' }))} – ${e(pakistanDateLabel(item.end_date, { day: 'numeric', month: 'short', year: 'numeric' }))}</strong><small>${e(item.reason || 'No reason recorded')}</small></div><div class="hr-approval-decision">${statusBadge('Pending')}${actions('hr-leave', 'Leave', `<div class="hr-approval-actions"><button type="button" class="hr-overtime-approve" data-hr-approve-leave="${e(item.id)}">Approve</button><button type="button" class="hr-overtime-reject" data-hr-reject-leave="${e(item.id)}">Reject</button></div>`)}</div></article>`).join('');
    const overtimeRows = overtime.map(item => `<article class="hr-approval-card"><div class="hr-approval-person"><b>${e(initials(item.employee_name))}</b><span><strong>${e(item.employee_name || 'Removed employee')}</strong><small>${e(Math.round(n(item.overtime_minutes) / 6) / 10)}h requested &middot; ${e(n(item.rate_multiplier, 1.5))}x rate</small></span></div><div class="hr-approval-detail"><span>Worked on ${e(pakistanDateLabel(item.work_date, { day: 'numeric', month: 'short', year: 'numeric' }))}</span><strong>${e(n(item.overtime_minutes))} minutes awaiting review</strong><small>${e(item.note || 'No note recorded')}</small></div><div class="hr-approval-decision">${statusBadge('Pending')}${actions('hr-overtime', 'Overtime', `<div class="hr-approval-actions"><button type="button" class="hr-overtime-approve" data-hr-approve-ot="${e(item.id)}">Approve</button><button type="button" class="hr-overtime-reject" data-hr-reject-ot="${e(item.id)}">Reject</button></div>`)}</div></article>`).join('');
    const deviceRows = devices.map(item => `<article class="hr-approval-card"><div class="hr-approval-person"><b>${hrIcon('device')}</b><span><strong>${e(item.name || 'Unnamed terminal')}</strong><small>${e(item.location || 'Location not set')}</small></span></div><div class="hr-approval-detail"><span>Terminal serial</span><strong><code>${e(item.serial_number || 'Not reported')}</code></strong><small>${e(item.timezone_offset || '+05:00')} &middot; ${item.last_seen_at ? `Last seen ${e(fmtDate(item.last_seen_at))}` : 'No handshake yet'}</small></div><div class="hr-approval-decision">${statusBadge('Pending')}${actions('hr-devices', 'Devices', `<div class="hr-approval-actions"><button type="button" class="hr-overtime-approve" data-hr-approve-device="${e(item.id)}">Approve terminal</button></div>`)}</div></article>`).join('');
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-attendance-stats hr-approval-stats">${metric(n(summary.total), 'All decisions', n(summary.total) ? 'Need an HR response' : 'Queue is clear', n(summary.total) ? 'amber' : 'slate')}${metric(n(summary.leaves), 'Leave requests', n(summary.leaves) ? 'Entitlement-aware review' : 'Nothing waiting', 'violet')}${metric(n(summary.overtime), 'Overtime requests', n(summary.overtime) ? 'Review before payroll' : 'Nothing waiting', 'navy')}${metric(n(summary.devices), 'Terminal approvals', n(summary.devices) ? 'Ingestion stays blocked' : 'All terminals cleared', 'emerald')}</section><section class="hr-approval-guidance"><span>${hrIcon('pulse')}</span><div><strong>One queue, original records.</strong><p>Approving or rejecting here updates the source record and keeps its full audit trail. Source-screen permissions still control whether you can make a decision.</p></div></section><div class="hr-approval-grid">${panel('Time away', 'Leave decisions', 'Approve only when the matching entitlement can cover the requested dates.', leaves.length, leaveRows || empty('calendar', 'No leave decisions waiting', 'New leave requests will appear here as soon as they are submitted.', 'hr-leave', 'Open leave'))}${panel('Additional work', 'Overtime decisions', 'Only approved time is eligible for the payroll calculation.', overtime.length, overtimeRows || empty('clock', 'No overtime decisions waiting', 'Pending overtime requests will appear here.', 'hr-overtime', 'Open overtime'))}${panel('Attendance hardware', 'Terminal decisions', 'Pending terminals cannot ingest attendance until HR approves them.', devices.length, deviceRows || empty('device', 'No terminal decisions waiting', 'New or discovered terminals will appear here for validation.', 'hr-devices', 'Open devices'))}</div></div>`;
  }

  function renderHrOnboarding() {
    const { loading, error, data } = hrState.onboarding;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Workforce launch control', title: 'Onboarding Readiness',
      description: 'See which active employees can work end-to-end and which setup step is still missing.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-action="refresh-onboarding">${hrIcon('refresh')} Refresh readiness</button>`,
      meta: `<span>${hrIcon('workforce')} Active employees only</span><span>${hrIcon('checkin')} Attendance-ready checks</span><span>${hrIcon('pulse')} ${e(today().slice(0, 4))} leave setup</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-onboarding-skeleton"><span class="hr-skeleton hr-skeleton-onboarding-stats"></span><span class="hr-skeleton hr-skeleton-onboarding-list"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Onboarding readiness could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="refresh-onboarding">Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('workforce')}</div><div><strong>Your onboarding control is ready.</strong><p>Load the active workforce to identify every required setup step before an employee starts work.</p></div><button type="button" class="btn btn-gold" data-hr-action="refresh-onboarding">Load readiness</button></section></div>`;

    const summary = data.summary || {};
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const checks = [
      ['crm', 'CRM identity', 'A CRM user must be linked to the employee record.'],
      ['pin', 'Biometric PIN', 'A terminal PIN connects future device punches.'],
      ['shift', 'Working shift', 'An active shift is required for schedule and attendance.'],
      ['payroll', 'Payroll salary', 'A base salary is required before a payroll draft.'],
      ['annual_quota', 'Annual leave', `A ${e(data.year || today().slice(0, 4))} annual quota must be allocated.`]
    ];
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const missingLabel = key => ({ crm: 'CRM identity', pin: 'Biometric PIN', shift: 'Working shift', payroll: 'Payroll salary', annual_quota: 'Annual leave quota' }[key] || key);
    const checkCells = row => checks.map(([key, label]) => `<span class="hr-onboarding-check ${row.checks?.[key] ? 'complete' : 'missing'}" title="${e(label)}"><i>${row.checks?.[key] ? '✓' : '!'}</i><b>${e(label)}</b></span>`).join('');
    const employeeAction = row => window.canAccess('hr-employees') ? `<button type="button" class="hr-onboarding-open" data-screen="hr-employees">Open employees</button>` : '<span class="hr-onboarding-restricted">Employee permission required</span>';
    const readinessRow = row => `<article class="hr-onboarding-row ${row.ready ? 'is-ready' : 'needs-setup'}"><div class="hr-onboarding-person"><b>${e(initials(row.full_name))}</b><span><strong>${e(row.full_name || 'Unnamed employee')}</strong><small>${e(row.employee_code || 'No employee code')} · ${e(row.department || row.designation || 'Department pending')}</small></span></div><div class="hr-onboarding-checks">${checkCells(row)}</div><div class="hr-onboarding-progress"><strong>${5 - (row.missing || []).length}/5</strong><small>${row.ready ? 'Ready to operate' : `Missing: ${(row.missing || []).map(missingLabel).join(', ')}`}</small></div><div class="hr-onboarding-action">${row.ready ? statusBadge('Approved') : statusBadge('Pending')}${employeeAction(row)}</div></article>`;
    const commonGap = [['missing_crm', 'CRM identity'], ['missing_pin', 'Biometric PIN'], ['missing_shift', 'Working shift'], ['missing_payroll', 'Payroll salary'], ['missing_annual_quota', 'Annual quota']].sort((a, b) => n(summary[b[0]]) - n(summary[a[0]]))[0];
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-attendance-stats hr-onboarding-stats">${metric(n(summary.active_employees), 'Active employees', 'Included in readiness control', 'navy')}${metric(n(summary.ready), 'Operationally ready', n(summary.ready) ? 'Core setup is complete' : 'Complete setup before work begins', n(summary.ready) ? 'emerald' : 'slate')}${metric(n(summary.needs_setup), 'Need setup', n(summary.needs_setup) ? 'Resolve the missing checks below' : 'No active setup gaps', n(summary.needs_setup) ? 'amber' : 'slate')}${metric(n(summary[commonGap?.[0]]), 'Largest gap', commonGap ? commonGap[1] : 'No gaps', n(summary[commonGap?.[0]]) ? 'Focus here first' : 'All checks are clear', n(summary[commonGap?.[0]]) ? 'violet' : 'slate')}</section><section class="hr-onboarding-guidance"><span>${hrIcon('pulse')}</span><div><strong>Readiness is a controlled signal, not a duplicate employee record.</strong><p>Each check comes from the original employee, CRM link, shift, salary, and leave-quota setup. Resolve a gap in its source workspace, then refresh this view.</p></div></section><section class="hr-onboarding-checklist"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Required before productive work</span><h2>Five operational checks</h2><p>Every active colleague is assessed against the same workforce baseline.</p></div><span>${n(summary.ready)}/${n(summary.active_employees)} ready</span></div><div class="hr-onboarding-checklist-grid">${checks.map(([key, label, description]) => `<article class="${n(summary[`missing_${key}`]) ? 'has-gap' : 'complete'}"><span>${n(summary[`missing_${key}`]) ? hrIcon('alert') : hrIcon('checkin')}</span><div><strong>${e(label)}</strong><p>${e(description)}</p></div><b>${n(summary[`missing_${key}`]) ? `${n(summary[`missing_${key}`])} missing` : 'Clear'}</b></article>`).join('')}</div></section><section class="hr-onboarding-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Employee-by-employee launch view</span><h2>Readiness register</h2><p>Employees needing setup appear first. Open the employee workspace to resolve an identity or employment record gap.</p></div><span>${rows.length} active</span></div>${rows.length ? `<div class="hr-onboarding-list">${rows.map(readinessRow).join('')}</div>` : `<div class="hr-onboarding-empty"><span>${hrIcon('workforce')}</span><div><strong>No active employees yet.</strong><p>Add an employee record first, then use this screen to complete its operating setup.</p></div>${window.canAccess('hr-employees') ? '<button type="button" class="btn btn-gold" data-screen="hr-employees">Open employees</button>' : ''}</div>`}</section></div>`;
  }

  function renderHrOffboarding() {
    const { loading, error, data } = hrState.offboarding;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Exit & access control', title: 'Offboarding Control',
      description: 'Review the operational follow-up and company property still attached to an inactive employee record before closure.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-action="refresh-offboarding">${hrIcon('refresh')} Refresh controls</button>`,
      meta: `<span>${hrIcon('workforce')} Inactive employee records only</span><span>${hrIcon('device')} Asset handover control</span><span>${hrIcon('alert')} No automatic revocation or return</span><span>${hrIcon('clock')} 90-day roster horizon</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-offboarding-skeleton"><span class="hr-skeleton hr-skeleton-onboarding-stats"></span><span class="hr-skeleton hr-skeleton-onboarding-list"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Offboarding controls could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="refresh-offboarding">Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('workforce')}</div><div><strong>Your offboarding control is ready.</strong><p>Load inactive employee records to see any remaining CRM, biometric, asset, roster, request, or draft-payroll dependencies.</p></div><button type="button" class="btn btn-gold" data-hr-action="refresh-offboarding">Load offboarding control</button></section></div>`;

    const summary = data.summary || {};
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const checks = [
      ['crm_access', 'CRM access', 'A linked active CRM account still needs a separate review.'],
      ['biometric_pin', 'Biometric identity', 'The employee PIN remains on the HR record and requires terminal review.'],
      ['assets', 'Company assets', 'An asset handover must be resolved as returned, lost, or damaged.'],
      ['future_roster', 'Future roster', 'An explicit roster assignment still exists within the next 90 days.'],
      ['open_requests', 'Open requests', 'A pending leave or overtime decision remains unresolved.'],
      ['draft_payroll', 'Draft payroll', 'The employee is represented in an open payroll draft.']
    ];
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const checkCells = row => checks.map(([key, label]) => `<span class="hr-offboarding-check ${row.checks?.[key] ? 'needs-review' : 'clear'}" title="${e(label)}"><i>${row.checks?.[key] ? '!' : '✓'}</i><b>${e(label)}</b></span>`).join('');
    const remainingLabel = key => ({ crm_access: 'CRM access', biometric_pin: 'Biometric identity', assets: 'Company assets', future_roster: 'Future roster', open_requests: 'Open requests', draft_payroll: 'Draft payroll' }[key] || key);
    const employeeAction = window.canAccess('hr-employees') ? '<button type="button" class="hr-offboarding-open" data-screen="hr-employees">Open employee records</button>' : '<span class="hr-onboarding-restricted">Employee permission required</span>';
    const row = item => `<article class="hr-offboarding-row ${item.clear ? 'is-clear' : 'needs-review'}"><div class="hr-offboarding-person"><b>${e(initials(item.full_name))}</b><span><strong>${e(item.full_name || 'Unnamed employee')}</strong><small>${e(item.employee_code || 'No employee code')} &middot; ${e(item.department || item.designation || 'Department pending')}</small></span></div><div class="hr-offboarding-checks">${checkCells(item)}</div><div class="hr-offboarding-progress"><strong>${6 - (item.remaining || []).length}/6 clear</strong><small>${item.clear ? 'No remaining operational follow-up' : `Review: ${(item.remaining || []).map(remainingLabel).join(', ')}`}</small></div><div class="hr-offboarding-action">${item.clear ? statusBadge('Approved') : statusBadge('Pending')}${employeeAction}</div></article>`;
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-attendance-stats hr-offboarding-stats">${metric(n(summary.inactive_employees), 'Inactive employees', 'Included in closure control', 'navy')}${metric(n(summary.ready_to_close), 'Ready to close', n(summary.ready_to_close) ? 'No recorded operational dependency' : 'No clear records yet', n(summary.ready_to_close) ? 'emerald' : 'slate')}${metric(n(summary.needs_review), 'Need review', n(summary.needs_review) ? 'Follow up in the source workspace' : 'No remaining controls', n(summary.needs_review) ? 'amber' : 'slate')}${metric(n(summary.assets), 'Assets to resolve', n(summary.assets) ? 'Return or resolve handovers first' : 'No active company property', n(summary.assets) ? 'violet' : 'slate')}</section><section class="hr-offboarding-guidance"><span>${hrIcon('alert')}</span><div><strong>Closure is deliberate, not destructive.</strong><p>This screen never disables a CRM login, deletes biometric history, removes a roster, changes payroll, or auto-returns company property. It shows the remaining source-record controls so HR can complete each decision with the correct authority.</p></div></section><section class="hr-offboarding-checklist"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Six exit controls</span><h2>What must be reviewed after inactivation</h2><p>Every inactive employee is evaluated from original CRM, asset, attendance, roster, request, and payroll records.</p></div><span>${n(summary.ready_to_close)}/${n(summary.inactive_employees)} clear</span></div><div class="hr-offboarding-checklist-grid">${checks.map(([key, label, description]) => `<article class="${n(summary[key]) ? 'has-review' : 'clear'}"><span>${n(summary[key]) ? hrIcon('alert') : hrIcon('checkin')}</span><div><strong>${e(label)}</strong><p>${e(description)}</p></div><b>${n(summary[key]) ? `${n(summary[key])} review` : 'Clear'}</b></article>`).join('')}</div></section><section class="hr-offboarding-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Employee-by-employee closure view</span><h2>Offboarding register</h2><p>Records that still need a source-system decision appear first. Use employee records for the HR employment status; other systems retain their own controlled action.</p></div><span>${rows.length} inactive</span></div>${rows.length ? `<div class="hr-offboarding-list">${rows.map(row).join('')}</div>` : `<div class="hr-offboarding-empty"><span>${hrIcon('checkin')}</span><div><strong>No inactive employees need review.</strong><p>When an employee record is marked inactive, any remaining operational control will appear here.</p></div>${window.canAccess('hr-employees') ? '<button type="button" class="btn btn-gold" data-screen="hr-employees">Open employees</button>' : ''}</div>`}</section></div>`;
  }

  function renderHrAudit() {
    const { loading, error, data } = hrState.audit;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Evidence & accountability', title: 'HR Audit Trail',
      description: 'A protected, read-only record of sensitive workforce decisions and changes.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-action="refresh-audit">${hrIcon('refresh')} Refresh trail</button>`,
      meta: `<span>${hrIcon('checkin')} Append-only event record</span><span>${hrIcon('alert')} Sensitive values stay redacted</span><span>${hrIcon('clock')} Pakistan time</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-audit-skeleton"><span class="hr-skeleton hr-skeleton-approval-stats"></span><span class="hr-skeleton hr-skeleton-approval-list"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>The HR audit trail could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="refresh-audit">Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('pulse')}</div><div><strong>Your protected HR record is ready.</strong><p>Load the latest workforce events without exposing underlying sensitive values.</p></div><button type="button" class="btn btn-gold" data-hr-action="refresh-audit">Load audit trail</button></section></div>`;

    const events = Array.isArray(data) ? data : [];
    const actionLabel = action => ({
      'employee.created': 'Employee created', 'employee.updated': 'Employee record updated', 'employee.compensation_updated': 'Compensation access changed',
      'leave.submitted': 'Leave submitted', 'leave.approved': 'Leave approved', 'leave.rejected': 'Leave rejected', 'leave.cancelled': 'Leave cancelled',
      'overtime.submitted': 'Overtime submitted', 'overtime.approved': 'Overtime approved', 'overtime.rejected': 'Overtime rejected', 'overtime.deleted': 'Overtime removed',
      'leave_quota.created': 'Leave entitlement allocated', 'leave_quota.updated': 'Leave entitlement updated',
      'device.registered': 'Terminal registered', 'device.approved': 'Terminal approved', 'device.status_updated': 'Terminal status changed',
      'attendance.corrected': 'Attendance corrected', 'roster.updated': 'Roster updated',
      'shift.created': 'Shift created', 'shift.updated': 'Shift updated',
      'shift_swap.submitted': 'Shift swap submitted', 'shift_swap.approved': 'Shift swap approved', 'shift_swap.rejected': 'Shift swap rejected',
      'holiday.created': 'Holiday added', 'holiday.deleted': 'Holiday removed',
      'payroll_period.created': 'Payroll draft created', 'payroll_period.finalized': 'Payroll finalized',
      'compliance.recorded': 'Compliance record added', 'compliance.updated': 'Compliance record updated',
      'asset.registered': 'Asset registered', 'asset.assigned': 'Asset handed over', 'asset.updated': 'Asset record updated',
      'asset.returned': 'Asset returned', 'asset.lost': 'Asset marked lost', 'asset.damaged': 'Asset marked damaged'
    }[action] || String(action || 'HR event').replace(/[._]/g, ' '));
    const decisions = events.filter(item => /\.(approved|rejected|finalized|cancelled)$/.test(String(item.action || ''))).length;
    const people = events.filter(item => item.employee_id || String(item.resource || '') === 'employee').length;
    const controls = events.length - decisions - people;
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const tone = action => /approved|finalized/.test(action) ? 'approved' : /rejected|deleted|cancelled/.test(action) ? 'rejected' : /created|submitted|registered/.test(action) ? 'submitted' : 'updated';
    const eventRow = item => `<article class="hr-audit-event hr-audit-event-${e(tone(String(item.action || '')))}"><div class="hr-audit-event-marker">${hrIcon(/attendance|overtime|roster|shift/.test(String(item.resource || '')) ? 'clock' : /leave|holiday/.test(String(item.resource || '')) ? 'calendar' : /device/.test(String(item.resource || '')) ? 'device' : 'workforce')}</div><div class="hr-audit-event-main"><div><span class="hr-audit-event-label">${e(actionLabel(item.action))}</span><strong>${e(item.summary || 'HR workflow event')}</strong></div><small>${e(item.employee_name || String(item.resource || 'HR record').replace(/_/g, ' '))}</small></div><div class="hr-audit-event-actor"><span>Recorded by</span><strong>${e(item.actor_name || 'System record')}</strong></div><time>${e(pakistanDateTimeLabel(item.created_at))}</time></article>`;
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-attendance-stats hr-audit-stats">${metric(events.length, 'Captured events', events.length ? 'Most recent 250 protected events' : 'No sensitive changes yet', 'navy')}${metric(decisions, 'Decisions recorded', decisions ? 'Approvals, rejections and finalization' : 'No recorded decisions yet', decisions ? 'emerald' : 'slate')}${metric(people, 'Workforce records', people ? 'Employee-linked entries in this view' : 'No employee record events yet', people ? 'violet' : 'slate')}${metric(Math.max(0, controls), 'Control changes', controls ? 'Roster, device and configuration events' : 'No control changes yet', controls ? 'amber' : 'slate')}</section><section class="hr-audit-guidance"><span>${hrIcon('checkin')}</span><div><strong>Evidence without duplication.</strong><p>Each entry keeps only the event, actor, time, and a redacted operational summary. The original HR record remains the source of truth; this trail cannot be edited or deleted here.</p></div></section><section class="hr-audit-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Latest protected events</span><h2>Decision and workforce timeline</h2><p>Showing the newest ${events.length} event${events.length === 1 ? '' : 's'} across the HR workspace.</p></div><span>Read-only</span></div>${events.length ? `<div class="hr-audit-list">${events.map(eventRow).join('')}</div>` : `<div class="hr-audit-empty"><span>${hrIcon('pulse')}</span><div><strong>No sensitive HR events have been recorded yet.</strong><p>Employee, leave, overtime, entitlement, terminal, roster, and payroll actions will appear here once they occur.</p></div></div>`}</section></div>`;
  }

  function renderHrCompliance() {
    const { loading, error, data, drawerOpen, editor } = hrState.compliance;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Employment evidence control', title: 'Compliance Register',
      description: 'Track verification and renewal dates without copying employee document files or identity numbers into the CRM.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-action="refresh-compliance">${hrIcon('refresh')} Refresh register</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-compliance">${hrIcon('checkin')} Record document</button>`,
      meta: `<span>${hrIcon('checkin')} Status and expiry control</span><span>${hrIcon('alert')} No file uploads or public links</span><span>${hrIcon('clock')} Pakistan time</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-onboarding-skeleton"><span class="hr-skeleton hr-skeleton-onboarding-stats"></span><span class="hr-skeleton hr-skeleton-onboarding-list"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>The compliance register could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="refresh-compliance">Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('checkin')}</div><div><strong>Your compliance register is ready.</strong><p>Load employee document controls, renewal dates, and verification status.</p></div><button type="button" class="btn btn-gold" data-hr-action="refresh-compliance">Load register</button></section></div>`;

    const summary = data.summary || {};
    const rows = Array.isArray(data.data) ? data.data : [];
    const employees = Array.isArray(data.employees) ? data.employees : [];
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const statusTone = status => ({ Verified: 'completed', Pending: 'hot', Rejected: 'overdue', Expired: 'overdue', Archived: 'neutral' }[status] || 'neutral');
    const documentRow = item => `<article class="hr-compliance-row ${item.effective_status === 'Expired' ? 'is-expired' : item.expiring_soon ? 'is-expiring' : ''}"><div class="hr-compliance-person"><b>${e(initials(item.employee_name))}</b><span><strong>${e(item.employee_name || 'Removed employee')}</strong><small>${e(item.employee_code || 'No employee code')} &middot; ${e(item.department || 'Department pending')}</small></span></div><div class="hr-compliance-document"><span>${e(item.document_type)}</span><strong>${e(item.title)}</strong><small>${item.storage_reference ? 'Secure reference recorded' : 'No storage reference'}</small></div><div class="hr-compliance-expiry"><span>Expiry</span><strong>${item.expiry_date ? e(pakistanDateLabel(item.expiry_date, { day: 'numeric', month: 'short', year: 'numeric' })) : 'No expiry'}</strong><small>${item.expiring_soon ? `${e(item.days_to_expiry)} day${n(item.days_to_expiry) === 1 ? '' : 's'} remaining` : item.effective_status === 'Expired' ? `${e(Math.abs(n(item.days_to_expiry)))} days overdue` : item.issued_date ? `Issued ${e(fmtDate(item.issued_date))}` : 'Date not recorded'}</small></div><div class="hr-compliance-status">${statusBadge(item.effective_status)}<small>${item.verified_at ? `Verified ${e(fmtDate(item.verified_at))}` : item.effective_status === 'Pending' ? 'Awaiting review' : item.effective_status === 'Archived' ? 'Historical record' : 'Review required'}</small></div><button type="button" class="hr-compliance-edit" data-hr-action="edit-compliance" data-id="${e(item.id)}">Review</button></article>`;
    const documentTypes = ['Employment contract', 'Offer letter', 'Identity record', 'Academic certificate', 'Professional certificate', 'Medical / fitness', 'Other'];
    const statuses = ['Pending', 'Verified', 'Rejected', 'Archived'];
    const selectOptions = (items, current, emptyLabel) => `${emptyLabel ? `<option value="">${e(emptyLabel)}</option>` : ''}${items.map(item => `<option value="${e(item.id || item)}" ${String(current || '') === String(item.id || item) ? 'selected' : ''}>${e(item.full_name || item)}</option>`).join('')}`;
    const form = drawerOpen ? `<div class="drawer-backdrop" id="hr-compliance-drawer"><aside class="drawer hr-compliance-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Private compliance register</div><h3>${editor?.id ? 'Review document record' : 'Record document control'}</h3><p>Store only document status and an approved private DMS reference. Do not enter CNIC/ID numbers, file contents, or public URLs.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-compliance-form><input type="hidden" name="id" value="${e(editor?.id || '')}" /><section class="hr-drawer-section"><h4>Record</h4><div class="form-field"><label>Employee *</label><select name="employee_id" required ${editor?.id ? 'disabled' : ''}>${selectOptions(employees, editor?.employee_id, 'Select employee')}</select>${editor?.id ? `<input type="hidden" name="employee_id" value="${e(editor.employee_id)}" />` : ''}</div><div class="form-field"><label>Document type *</label><select name="document_type" required>${selectOptions(documentTypes, editor?.document_type, 'Select type')}</select></div><div class="form-field"><label>Record title *</label><input name="title" maxlength="160" required value="${e(editor?.title || '')}" placeholder="e.g. Signed employment contract" /></div><div class="form-grid"><div class="form-field"><label>Issued date</label><input type="date" name="issued_date" value="${e(editor?.issued_date || '')}" /></div><div class="form-field"><label>Expiry / renewal date</label><input type="date" name="expiry_date" value="${e(editor?.expiry_date || '')}" /></div></div><div class="form-field"><label>Compliance status</label><select name="status">${selectOptions(statuses, editor?.status || 'Pending')}</select></div><div class="form-field"><label>Private storage reference</label><input name="storage_reference" maxlength="160" value="${e(editor?.storage_reference || '')}" placeholder="Approved DMS reference only" /><p class="hr-form-help">This is a reference for HR’s secure document system—not a public link or document number.</p></div></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">${editor?.id ? 'Save compliance record' : 'Record document'}</button></div></form></aside></div>` : '';
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-attendance-stats hr-compliance-stats">${metric(n(summary.total), 'Controlled records', 'Metadata only; source files stay in DMS', 'navy')}${metric(n(summary.verified), 'Verified', n(summary.verified) ? 'Current verified evidence' : 'No verified records yet', n(summary.verified) ? 'emerald' : 'slate')}${metric(n(summary.expiring_soon), 'Renewing in 30 days', n(summary.expiring_soon) ? 'Prioritize renewal follow-up' : 'No near-term renewals', n(summary.expiring_soon) ? 'amber' : 'slate')}${metric(n(summary.action_needed), 'Need action', n(summary.action_needed) ? `${n(summary.expired)} expired or review-needed` : 'No review queue', n(summary.action_needed) ? 'violet' : 'slate')}</section><section class="hr-compliance-guidance"><span>${hrIcon('alert')}</span><div><strong>Metadata, not a shadow file store.</strong><p>Use this register to confirm a document exists, is verified, and is still valid. Original files remain in the approved document system; never paste sensitive identity numbers or public links here.</p></div></section><section class="hr-compliance-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Employee evidence & renewal queue</span><h2>Compliance record register</h2><p>Expired and expiring records rise to the top so HR can complete renewals before a control lapses.</p></div><button type="button" class="hr-compliance-add" data-hr-action="add-compliance">${hrIcon('checkin')} Record document</button></div>${rows.length ? `<div class="hr-compliance-list">${rows.map(documentRow).join('')}</div>` : `<div class="hr-compliance-empty"><span>${hrIcon('checkin')}</span><div><strong>No compliance records yet.</strong><p>Start by recording employment agreements, identity verification, and certificates that have a renewal date.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-compliance">Record document</button></div>`}</section>${form}</div>`;
  }

  function renderHrAssets() {
    const { loading, error, data, assetDrawerOpen, assignmentDrawerOpen, resolutionDrawerOpen, selectedAsset, selectedAssignment } = hrState.assets;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Property & responsibility control', title: 'Assets & Handover',
      description: 'Register company property, keep one active handover per item, and retain its return history without storing credentials or device contents.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-action="refresh-assets">${hrIcon('refresh')} Refresh register</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-asset">${hrIcon('device')} Register asset</button>`,
      meta: `<span>${hrIcon('device')} One active handover per asset</span><span>${hrIcon('checkin')} Return history is retained</span><span>${hrIcon('alert')} No passwords, PINs, or device contents</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-onboarding-skeleton"><span class="hr-skeleton hr-skeleton-onboarding-stats"></span><span class="hr-skeleton hr-skeleton-onboarding-list"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>The asset register could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="refresh-assets">Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('device')}</div><div><strong>Your company property register is ready.</strong><p>Load the register to review available items, active handovers, and retained return history.</p></div><button type="button" class="btn btn-gold" data-hr-action="refresh-assets">Load asset register</button></section></div>`;

    const summary = data.summary || {};
    const rows = Array.isArray(data.data) ? data.data : [];
    const assignments = Array.isArray(data.assignments) ? data.assignments : [];
    const employees = Array.isArray(data.employees) ? data.employees : [];
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const activeAsset = selectedAsset ? rows.find(item => String(item.id) === String(selectedAsset.id)) || selectedAsset : null;
    const activeAssignment = selectedAssignment ? assignments.find(item => String(item.id) === String(selectedAssignment.id)) || selectedAssignment : null;
    const nameFor = employee => [employee.full_name, employee.employee_code, employee.department].filter(Boolean).join(' · ');
    const employeeOptions = (selected = '') => `<option value="">Select active employee</option>${employees.map(employee => `<option value="${e(employee.id)}" ${String(employee.id) === String(selected) ? 'selected' : ''}>${e(nameFor(employee))}</option>`).join('')}`;
    const assetRow = item => {
      const isAssigned = item.status === 'Assigned' && item.assignment_id;
      const holder = isAssigned ? `${item.assigned_employee_name || 'Employee record unavailable'}${item.assigned_employee_code ? ` · ${item.assigned_employee_code}` : ''}` : item.status === 'Available' ? 'Ready for a controlled handover' : item.status === 'Maintenance' ? 'Hold until maintenance closes' : 'Retained historical inventory record';
      const action = item.status === 'Available' ? `<button type="button" class="hr-assets-action" data-hr-action="assign-asset" data-id="${e(item.id)}">Assign</button>` : isAssigned ? `<button type="button" class="hr-assets-action hr-assets-action-resolve" data-hr-action="resolve-asset-assignment" data-id="${e(item.assignment_id)}">Resolve handover</button>` : '<span class="hr-assets-action-disabled">No active handover</span>';
      return `<article class="hr-assets-row hr-assets-row-${e(String(item.status || '').toLowerCase())}"><div class="hr-assets-item"><span>${hrIcon('device')}</span><div><strong>${e(item.name)}</strong><small>${e(item.asset_tag)} · ${e(item.category)}</small></div></div><div class="hr-assets-holder"><span>Current responsibility</span><strong>${e(holder)}</strong><small>${isAssigned && item.assigned_on ? `Handed over ${e(pakistanDateLabel(item.assigned_on, { day: 'numeric', month: 'short', year: 'numeric' }))}` : item.inventory_reference ? 'Inventory reference recorded' : 'No external reference recorded'}</small></div><div class="hr-assets-status">${statusBadge(item.status)}<small>${isAssigned ? 'Return, loss, or damage must be resolved here' : item.status === 'Available' ? 'Eligible for assignment' : 'Status is controlled by the handover record'}</small></div>${action}</article>`;
    };
    const historyRow = item => `<article class="hr-assets-history-row"><div><span>${e(item.asset_tag)}</span><strong>${e(item.asset_name)}</strong></div><div><span>Recipient</span><strong>${e(item.employee_name)}</strong></div><div><span>Handover</span><strong>${e(pakistanDateLabel(item.assigned_on, { day: 'numeric', month: 'short', year: 'numeric' }))}</strong></div><div class="hr-assets-history-status">${statusBadge(item.status)}<small>${item.returned_on ? `Resolved ${e(pakistanDateLabel(item.returned_on, { day: 'numeric', month: 'short', year: 'numeric' }))}` : 'Current handover'}</small></div></article>`;
    const assetForm = assetDrawerOpen ? `<div class="drawer-backdrop" id="hr-asset-drawer"><aside class="drawer hr-assets-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Company property register</div><h3>Register workplace asset</h3><p>Use a stable tag and operating description. Never enter passwords, PINs, personal data, SIM contents, or a public document link.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-asset-form><section class="hr-drawer-section"><h4>Asset identity</h4><div class="form-grid"><div class="form-field"><label>Asset tag *</label><input name="asset_tag" maxlength="60" required placeholder="e.g. AM-LAP-014" /></div><div class="form-field"><label>Category *</label><select name="category" required><option value="">Select category</option>${['Laptop', 'Phone', 'SIM', 'Access card', 'Keys', 'Uniform', 'Furniture', 'Other'].map(item => `<option value="${e(item)}">${e(item)}</option>`).join('')}</select></div></div><div class="form-field"><label>Asset name *</label><input name="name" maxlength="120" required placeholder="e.g. Dell Latitude 5440" /></div><div class="form-field"><label>Private inventory reference</label><input name="inventory_reference" maxlength="160" placeholder="Approved inventory or DMS reference only" /><p class="hr-form-help">This is a pointer to the authorised inventory record—not a password, serial secret, public URL, or device contents.</p></div></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">Register asset</button></div></form></aside></div>` : '';
    const assignmentForm = assignmentDrawerOpen && activeAsset ? `<div class="drawer-backdrop" id="hr-asset-assignment-drawer"><aside class="drawer hr-assets-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Controlled handover</div><h3>Assign ${e(activeAsset.name)}</h3><p>${e(activeAsset.asset_tag)} will have one active handover only. Returning, loss, or damage is resolved from the register and preserved in history.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-asset-assignment-form><input type="hidden" name="asset_id" value="${e(activeAsset.id)}" /><section class="hr-drawer-section"><h4>Recipient</h4><div class="form-field"><label>Active employee *</label><select name="employee_id" required>${employeeOptions()}</select></div><div class="form-field"><label>Handover date *</label><input type="date" name="assigned_on" value="${e(today())}" required /></div><div class="form-field"><label>Handover note</label><textarea name="note" maxlength="500" rows="4" placeholder="Optional condition or acknowledgement note"></textarea></div></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">Confirm handover</button></div></form></aside></div>` : '';
    const resolutionForm = resolutionDrawerOpen && activeAssignment ? `<div class="drawer-backdrop" id="hr-asset-resolution-drawer"><aside class="drawer hr-assets-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Handover resolution</div><h3>Resolve ${e(activeAssignment.asset_name || 'asset')} handover</h3><p>Choose the actual outcome. This will close the current handover and keep its history intact; the item will become available, maintenance-held, or retired accordingly.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-asset-resolution-form><input type="hidden" name="assignment_id" value="${e(activeAssignment.id)}" /><section class="hr-drawer-section"><h4>Resolution</h4><div class="form-grid"><div class="form-field"><label>Outcome *</label><select name="status" required><option value="Returned">Returned — make available</option><option value="Damaged">Damaged — send to maintenance</option><option value="Lost">Lost — retire from active inventory</option></select></div><div class="form-field"><label>Resolution date *</label><input type="date" name="returned_on" min="${e(activeAssignment.assigned_on || '')}" value="${e(today())}" required /></div></div><div class="form-field"><label>Resolution note</label><textarea name="note" maxlength="500" rows="4" placeholder="Optional condition, incident, or receiving note"></textarea></div></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">Resolve handover</button></div></form></aside></div>` : '';
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-attendance-stats hr-assets-stats">${metric(n(summary.total), 'Registered assets', 'All retained company-property records', 'navy')}${metric(n(summary.available), 'Available', n(summary.available) ? 'Ready for controlled handover' : 'No unassigned items', n(summary.available) ? 'emerald' : 'slate')}${metric(n(summary.assigned), 'In handover', n(summary.assigned) ? 'Each requires a later resolution' : 'No active handovers', n(summary.assigned) ? 'violet' : 'slate')}${metric(n(summary.maintenance) + n(summary.retired), 'Held or retired', n(summary.maintenance) ? `${n(summary.maintenance)} in maintenance` : `${n(summary.retired)} retired`, n(summary.maintenance) + n(summary.retired) ? 'amber' : 'slate')}</section><section class="hr-assets-guidance"><span>${hrIcon('checkin')}</span><div><strong>Handover history, not a credential store.</strong><p>Every asset has at most one active recipient. Resolving a handover changes the item’s operational status and preserves who held it and when; no passwords, PINs, personal data, or device contents belong in this workspace.</p></div></section><section class="hr-assets-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Current property register</span><h2>Available items and active responsibility</h2><p>Assigned items appear first so returns and offboarding dependencies are never hidden behind static inventory.</p></div><button type="button" class="hr-assets-add" data-hr-action="add-asset">${hrIcon('device')} Register asset</button></div>${rows.length ? `<div class="hr-assets-list">${rows.map(assetRow).join('')}</div>` : `<div class="hr-assets-empty"><span>${hrIcon('device')}</span><div><strong>No company assets are registered yet.</strong><p>Register the first laptop, phone, access card, or other workplace item to start controlled handovers.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-asset">Register asset</button></div>`}</section><section class="hr-assets-history-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Retained handover evidence</span><h2>Recent assignment history</h2><p>Resolved and current handovers remain visible to support asset recovery and employee offboarding.</p></div><span>${assignments.length} record${assignments.length === 1 ? '' : 's'}</span></div>${assignments.length ? `<div class="hr-assets-history-list">${assignments.slice(0, 12).map(historyRow).join('')}</div>` : `<div class="hr-assets-history-empty">No handovers have been recorded yet.</div>`}</section>${assetForm}${assignmentForm}${resolutionForm}</div>`;
  }

  // ---------------------------------------------------------------- renderPortalContent
  const _origRenderPortalContent = window.renderPortalContent;
  window.renderPortalContent = function () {
    if (HR_SCREENS.includes(state.screen) && !window.canAccess(state.screen)) return '<section class="card empty-state" role="alert"><h1>Access Denied</h1><p>You do not have access to this HR screen.</p></section>';
    switch (state.screen) {
      case 'hr-overview': return renderHrOverview();
      case 'hr-approvals': return renderHrApprovals();
      case 'hr-onboarding': return renderHrOnboarding();
      case 'hr-offboarding': return renderHrOffboarding();
      case 'hr-audit': return renderHrAudit();
      case 'hr-compliance': return renderHrCompliance();
      case 'hr-assets': return renderHrAssets();
      case 'hr-employees': return renderHrEmployees();
      case 'hr-roster': return renderHrRoster();
      case 'hr-attendance': return renderHrAttendance();
      case 'hr-corrections': return renderHrCorrections();
      case 'hr-leave': return renderHrLeave();
      case 'hr-reports': return renderHrReports();
      case 'hr-devices': return renderHrDevices();
      case 'hr-overtime': return renderHrOvertime();
      case 'hr-leave-quotas': return renderHrLeaveQuotas();
      case 'hr-shift-swaps': return renderHrShiftSwaps();
      case 'hr-payroll': return renderEffectiveHrPayroll();
      default: return _origRenderPortalContent ? _origRenderPortalContent() : '';
    }
  };

  // ---------------------------------------------------------------- data loading
  function loadHrScreen(screen) {
    if (!window.canAccess(screen)) return;
    if (screen === 'hr-overview') loadOverview();
    if (screen === 'hr-approvals') loadApprovals();
    if (screen === 'hr-onboarding') loadOnboarding();
    if (screen === 'hr-offboarding') loadOffboarding();
    if (screen === 'hr-audit') loadAudit();
    if (screen === 'hr-compliance') loadCompliance();
    if (screen === 'hr-assets') loadAssets();
    if (screen === 'hr-employees') loadEmployees();
    if (screen === 'hr-roster') { loadRoster(); loadShifts(); }
    if (screen === 'hr-attendance') loadAttendance();
    if (screen === 'hr-corrections') loadCorrections();
    if (screen === 'hr-leave') { loadLeave(); loadHolidays(); }
    if (screen === 'hr-reports') loadReport();
    if (screen === 'hr-devices') loadDevices();
    if (screen === 'hr-overtime') loadOvertime();
    if (screen === 'hr-overtime') loadOvertimeCandidates();
    if (screen === 'hr-leave-quotas') loadLeaveQuotas();
    if (screen === 'hr-shift-swaps') loadShiftSwaps();
    if (screen === 'hr-payroll') { loadPayrollPeriods(); loadCompensationQueue(); }
    // Employee pickers are available only with the separately granted screen.
    if (['hr-corrections', 'hr-leave', 'hr-overtime', 'hr-leave-quotas', 'hr-shift-swaps'].includes(screen) && !hrState.employees.data && window.canAccess('hr-employees')) loadEmployeesQuiet();
  }

  const RESOURCE_SCREEN = {
    overview: 'hr-overview', approvals: 'hr-approvals', onboarding: 'hr-onboarding', offboarding: 'hr-offboarding', audit: 'hr-audit', compliance: 'hr-compliance', assets: 'hr-assets',
    employees: 'hr-employees', crmDirectory: 'hr-employees', employeeProfile: 'hr-employees', shifts: 'hr-roster', roster: 'hr-roster', attendance: 'hr-attendance',
    corrections: 'hr-corrections', leave: 'hr-leave', holidays: 'hr-leave', devices: 'hr-devices', reports: 'hr-reports', overtime: 'hr-overtime', leaveQuotas: 'hr-leave-quotas', shiftSwaps: 'hr-shift-swaps', payroll: 'hr-payroll'
  };
  function runHrLoad(key, request, { extract = body => body.data, quiet = false, loadingField = 'loading', dataField = 'data', errorField = 'error', force = false } = {}) {
    const scope = syncHrSession();
    if (!scope || !window.canAccess(RESOURCE_SCREEN[key])) return;
    const owner = hrState, slot = owner[key];
    if (slot[loadingField] && !force) return;
    const tokenKey = `${loadingField}Token`;
    const token = (slot[tokenKey] || 0) + 1;
    slot[tokenKey] = token; slot[loadingField] = true; slot[errorField] = null;
    const active = () => scope === currentHrScope() && owner === hrState && slot[tokenKey] === token && window.canAccess(RESOURCE_SCREEN[key]);
    const visible = () => state.screen === RESOURCE_SCREEN[key] && window.canAccess(state.screen);
    if (!quiet && visible()) renderHrPortal();
    return Promise.resolve().then(() => active() ? request() : null).then(body => {
      if (!active() || body == null) return;
      slot[dataField] = extract(body); slot[loadingField] = false;
      if (visible()) renderHrPortal();
    }).catch(error => {
      if (!active()) return;
      slot[loadingField] = false; slot[errorField] = error?.message || 'Unable to load HR data.';
      if (visible()) renderHrPortal();
    });
  }

  function loadOverview() {
    if (hrState.overview.loading || hrState.overview.data || hrState.overview.error) return;
    const date = hrState.overview.date;
    return runHrLoad('overview', () => hrFetch(`/overview?date=${date}`));
  }
  function loadApprovals() {
    if (hrState.approvals.loading || hrState.approvals.data || hrState.approvals.error) return;
    return runHrLoad('approvals', () => hrFetch('/approvals'));
  }
  function loadOnboarding() {
    if (hrState.onboarding.loading || hrState.onboarding.data || hrState.onboarding.error) return;
    return runHrLoad('onboarding', () => hrFetch('/onboarding'));
  }
  function loadOffboarding() {
    if (hrState.offboarding.loading || hrState.offboarding.data || hrState.offboarding.error) return;
    return runHrLoad('offboarding', () => hrFetch('/offboarding'));
  }
  function loadAudit() {
    if (hrState.audit.loading || hrState.audit.data || hrState.audit.error) return;
    return runHrLoad('audit', () => hrFetch('/audit'));
  }
  function loadCompliance() {
    if (hrState.compliance.loading || hrState.compliance.data || hrState.compliance.error) return;
    return runHrLoad('compliance', () => hrFetch('/compliance'));
  }
  function loadAssets() {
    if (hrState.assets.loading || hrState.assets.data || hrState.assets.error) return;
    return runHrLoad('assets', () => hrFetch('/assets'));
  }
  function loadEmployees() {
    if (hrState.employees.loading || hrState.employees.data || hrState.employees.error) return;
    return runHrLoad('employees', () => hrFetch('/employees'));
  }
  function loadShifts() {
    if (!window.canAccess('hr-roster') || hrState.shifts.loading || hrState.shifts.data || hrState.shifts.error) return;
    return runHrLoad('shifts', () => hrFetch('/shifts'), { quiet: state.screen !== 'hr-roster' });
  }
  function loadEmployeeProfile(employeeId) {
    if (!employeeId || hrState.employeeProfile.loading) return;
    Object.assign(hrState.employeeProfile, { employeeId, error: null, data: null, open: true });
    return runHrLoad('employeeProfile', () => hrFetch(`/employees/${encodeURIComponent(employeeId)}/profile`));
  }
  function loadEmployeesQuiet() {
    if (hrState.employees.loading || hrState.employees.data) return;
    return runHrLoad('employees', () => hrFetch('/employees'), { quiet: true });
  }
  function loadCrmDirectory() {
    if (hrState.crmDirectory.loading || hrState.crmDirectory.data || hrState.crmDirectory.error) return;
    return runHrLoad('crmDirectory', () => hrFetch('/employee-directory'), { quiet: state.screen !== 'hr-employees' });
  }
  function loadRoster() {
    if (hrState.roster.loading || hrState.roster.data || hrState.roster.error) return;
    const result = runHrLoad('roster', () => hrFetch(`/roster?from=${hrState.roster.from}&to=${hrState.roster.to}`), { extract: body => body });
    loadShifts();
    return result;
  }
  function loadAttendance() {
    if (hrState.attendance.loading || hrState.attendance.data || hrState.attendance.error) return;
    const qs = `?from=${hrState.attendance.from}&to=${hrState.attendance.to}${hrState.attendance.status ? `&status=${encodeURIComponent(hrState.attendance.status)}` : ''}`;
    return runHrLoad('attendance', () => hrFetch(`/attendance${qs}`), { extract: body => body });
  }
  function loadCorrections() {
    if (hrState.corrections.loading || hrState.corrections.data || hrState.corrections.error) return;
    return runHrLoad('corrections', () => hrFetch(`/corrections?from=${hrState.corrections.from}&to=${hrState.corrections.to}`));
  }
  function loadLeave() {
    if (hrState.leave.loading || hrState.leave.data || hrState.leave.error) return;
    return runHrLoad('leave', () => hrFetch(`/leaves?from=${hrState.leave.from}&to=${hrState.leave.to}`));
  }
  function loadHolidays() {
    if (hrState.holidays.loading || hrState.holidays.data || hrState.holidays.error) return;
    return runHrLoad('holidays', () => hrFetch(`/holidays?from=${hrState.leave.from}&to=${hrState.leave.to}`), { quiet: true });
  }
  function loadDevices() {
    if (hrState.devices.loading || hrState.devices.data || hrState.devices.error) return;
    return runHrLoad('devices', () => Promise.all([hrFetch('/devices'), hrFetch('/unmatched-pins')]), { extract: ([devBody, pinBody]) => ({ devices: devBody.data, unmatched: pinBody.data }) });
  }
  function loadReport() {
    if (hrState.reports.loading || hrState.reports.data || hrState.reports.error) return;
    return runHrLoad('reports', () => hrFetch(`/reports/monthly?month=${hrState.reports.month}`), { extract: body => body });
  }

  // ---------------------------------------------------------------- overtime
  function renderLegacyHrOvertime() {
    const { loading, error, data, from, to } = hrState.overtime;
    const hdr = `<div class="page-header"><div><h1>Overtime</h1><p class="page-subtitle">Track and approve employee overtime hours</p></div><div class="header-actions"><input type="date" value="${e(from)}" data-hr-ot-from /><span style="padding:0 6px">–</span><input type="date" value="${e(to)}" data-hr-ot-to /><button class="btn btn-secondary" data-hr-load-ot>Load</button><button class="btn btn-gold" data-hr-action="add-overtime">+ Add Overtime</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Click Load to view overtime records.');
    if (!data.length) return hdr + emptyState('No overtime records for this period.');
    const pending = data.filter(r => r.status === 'pending').length;
    const approved = data.filter(r => r.status === 'approved').length;
    const totalMin = data.filter(r => r.status === 'approved').reduce((s, r) => s + Number(r.overtime_minutes), 0);
    const rows = data.map(row => `<tr><td>${e(row.employee_name)}</td><td>${fmtDate(row.work_date)}</td><td>${row.overtime_minutes} min</td><td>${row.rate_multiplier}x</td><td>${statusBadge(row.status)}</td><td>${row.note ? e(row.note) : '—'}</td><td>${row.status === 'pending' ? `<button class="btn btn-gold btn-sm" data-hr-approve-ot="${e(row.id)}">Approve</button> <button class="btn btn-secondary btn-sm" data-hr-reject-ot="${e(row.id)}">Reject</button>` : ''}</td></tr>`).join('');
    return hdr + `<section class="grid grid-4">${kpi('Total', data.length, 'records')}${kpi('Pending', pending, 'awaiting approval')}${kpi('Approved', approved, 'this period')}${kpi('Approved hours', Math.round(totalMin / 6) / 10 + 'h', 'total')}</section><section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Employee</th><th>Date</th><th>Duration</th><th>Rate</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>
      <div class="drawer-backdrop" id="hr-overtime-drawer" hidden>
        <aside class="drawer"><div class="drawer-header"><h3>Add Overtime</h3><button data-hr-close-drawer aria-label="Close">✕</button></div>
        <form data-hr-overtime-form>
          <div class="form-field"><label>Employee</label><select name="employee_id">${(hrState.employees.data || []).map(emp => `<option value="${e(emp.id)}">${e(emp.full_name)}</option>`).join('')}</select></div>
          <div class="form-field"><label>Date</label><input type="date" name="work_date" value="${today()}" max="${today()}" /></div>
          <div class="form-grid"><div class="form-field"><label>Minutes</label><input type="number" name="overtime_minutes" min="1" max="1440" value="60" /></div><div class="form-field"><label>Rate multiplier</label><input type="number" name="rate_multiplier" min="1" max="5" step="0.5" value="1.5" /></div></div>
          <div class="form-field"><label>Note</label><input type="text" name="note" /></div>
          <div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Save overtime</button></div>
        </form></aside></div>`;
  }
  function overtimePaymentContext(item) {
    const paymentStatus = String(item?.payment_status || '').toLowerCase();
    const paid = paymentStatus === 'paid' || Boolean(item?.paid_at || item?.paid_period_id);
    const paidAt = item?.paid_at ? pakistanDateTimeLabel(item.paid_at) : '';
    const period = item?.paid_period_id ? `Payroll ${item.paid_period_id}` : '';
    return { paid, label: paidAt || period || 'Included in finalized payroll' };
  }

  function renderOvertimeCandidates(candidates, loading, error) {
    if (loading) return `<section class="hr-overtime-candidate-panel is-loading"><div><span class="hr-panel-kicker">Observed time</span><h2>Overtime candidates</h2><p>Checking attendance evidence for extra worked time.</p></div></section>`;
    if (error || !Array.isArray(candidates)) return '';
    const rows = candidates.filter(item => n(item.candidate_minutes ?? item.overtime_candidate_minutes) > 0);
    if (!rows.length) return '';
    return `<section class="hr-overtime-candidate-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Observed time</span><h2>Overtime candidates</h2><p>Attendance can identify extra worked minutes, but candidates are evidence only and never payable on their own.</p></div><span>${rows.length} observed</span></div><div class="hr-overtime-candidate-grid">${rows.map(item => { const minutes = n(item.candidate_minutes ?? item.overtime_candidate_minutes); return `<article><span class="hr-attendance-person"><b>${e(String(item.employee_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?')}</b><span><strong>${e(item.employee_name || 'Removed employee')}</strong><small>${e(pakistanDateLabel(item.work_date, { day: 'numeric', month: 'short' }))}</small></span></span><div><strong>${e(Math.round(minutes / 6) / 10)}h</strong><small>${e(minutes)} candidate minutes</small></div><span class="hr-overtime-candidate-note">Not payable</span></article>`; }).join('')}</div></section>`;
  }

  function renderHrOvertime() {
    const { loading, error, data, from, to, drawerOpen, candidates, candidatesLoading, candidatesError } = hrState.overtime;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Worked-time approvals',
      title: 'Overtime',
      description: 'Review requested extra work separately from attendance, then approve only the time that should flow into payroll.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-load-ot>${hrIcon('refresh')} Refresh</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-overtime">${hrIcon('clock')} Record overtime</button>`,
      meta: `<span>${hrIcon('pulse')} Approval workflow</span><span>${hrIcon('calendar')} Payroll-ready approved time</span>`
    });
    const tabs = renderHrWorkspaceTabs(ATTENDANCE_WORKSPACE_TABS);
    const controls = `<div class="hr-attendance-controls"><label class="hr-roster-date"><span>From</span><input type="date" value="${e(from)}" data-hr-ot-from /></label><label class="hr-roster-date"><span>To</span><input type="date" value="${e(to)}" data-hr-ot-to /></label><button type="button" class="btn btn-gold hr-header-button" data-hr-load-ot>Apply</button></div>`;
    if (loading) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-roster-skeleton"><span class="hr-skeleton hr-skeleton-roster"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}${tabs}${controls}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Overtime records could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-load-ot>Try again</button></section></div>`;
    const rows = Array.isArray(data) ? data : [];
    const pending = rows.filter(row => row.status === 'pending');
    const approved = rows.filter(row => row.status === 'approved' && !overtimePaymentContext(row).paid);
    const paid = rows.filter(row => overtimePaymentContext(row).paid);
    const rejected = rows.filter(row => row.status === 'rejected');
    const approvedMinutes = approved.reduce((total, row) => total + n(row.overtime_minutes), 0);
    const paidMinutes = paid.reduce((total, row) => total + n(row.overtime_minutes), 0);
    const requestedMinutes = rows.reduce((total, row) => total + n(row.overtime_minutes), 0);
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const row = item => {
      const payment = overtimePaymentContext(item);
      const workflow = String(item.status || 'pending').toLowerCase();
      const statusLabel = payment.paid ? 'Paid' : workflow.charAt(0).toUpperCase() + workflow.slice(1);
      const substatus = payment.paid ? 'Included in finalized payroll' : workflow === 'approved' ? 'Approved for payroll' : workflow === 'pending' ? 'Awaiting HR review' : 'Not approved';
      const paymentEvidence = payment.paid ? `<small class="hr-overtime-payment">${e(payment.label)}</small>` : '';
      return `<tr><td><span class="hr-attendance-date"><strong>${e(pakistanDateLabel(item.work_date, { day: 'numeric', month: 'short' }))}</strong><small>${e(weekdayName(item.work_date))}</small></span></td><td><span class="hr-attendance-person"><b>${e(initials(item.employee_name))}</b><span><strong>${e(item.employee_name || 'Removed employee')}</strong><small>${e(substatus)}</small></span></span></td><td><span class="hr-overtime-duration"><strong>${e(Math.round(n(item.overtime_minutes) / 6) / 10)}h</strong><small>${e(item.overtime_minutes)} minutes requested</small></span></td><td><span class="hr-overtime-rate">${e(n(item.rate_multiplier, 1.5))}×</span></td><td>${statusBadge(statusLabel)}${paymentEvidence}</td><td><span class="hr-correction-reason">${e(item.note || 'No note recorded')}</span></td><td><div class="hr-overtime-actions">${workflow === 'pending' && !payment.paid ? `<button type="button" class="hr-overtime-approve" data-hr-approve-ot="${e(item.id)}">Approve</button><button type="button" class="hr-overtime-reject" data-hr-reject-ot="${e(item.id)}">Reject</button>` : `<span class="hr-overtime-resolved">${payment.paid ? 'Paid once' : 'Reviewed'}</span>`}</div></td></tr>`;
    };
    const candidatePanel = renderOvertimeCandidates(candidates, candidatesLoading, candidatesError);
    const rejectedDetail = rejected.length ? `${rejected.length} rejected record${rejected.length === 1 ? '' : 's'} kept out of payroll` : 'No rejected requests';
    return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Approval window</span><strong>${e(pakistanDateLabel(from, { day: 'numeric', month: 'short' }))} - ${e(pakistanDateLabel(to, { day: 'numeric', month: 'short', year: 'numeric' }))}</strong></div>${controls}</section><section class="hr-attendance-stats">${metric(rows.length, 'Requests recorded', `${Math.round(requestedMinutes / 6) / 10}h submitted`, 'navy')}${metric(pending.length, 'Awaiting approval', pending.length ? 'Requires an HR decision' : 'No pending requests', 'amber')}${metric(approved.length, 'Payroll-ready', `${Math.round(approvedMinutes / 6) / 10}h approved and unpaid`, 'emerald')}${metric(paid.length, 'Paid once', `${Math.round(paidMinutes / 6) / 10}h in finalized payroll`, 'violet')}</section><section class="hr-overtime-guidance"><span>${hrIcon('pulse')}</span><div><strong>Approval is separate from attendance.</strong><p>A worked-time signal can support a request, but only an approved overtime record is included in the payroll calculation. ${e(rejectedDetail)}.</p></div></section>${candidatePanel}<section class="hr-attendance-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Overtime register</span><h2>Requested and approved extra work</h2><p>Use a clear review decision before payroll is calculated. Rejected records remain in the audit trail.</p></div><span>${rows.length} records</span></div><div class="hr-attendance-table-wrap"><table class="hr-attendance-table hr-overtime-table"><thead><tr><th>Work date</th><th>Employee</th><th>Requested time</th><th>Rate</th><th>Status</th><th>Reason / note</th><th></th></tr></thead><tbody>${rows.length ? rows.map(row).join('') : `<tr><td colspan="7"><div class="hr-empty-inline"><span>${hrIcon('clock')}</span><div><strong>No overtime requests in this period.</strong><p>Record approved additional work here so it remains visible to the review and payroll workflow.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-overtime">Record overtime</button></div></td></tr>`}</tbody></table></div></section>${renderOvertimeDrawer(drawerOpen)}</div>`;
  }

  function renderOvertimeDrawer(open = false) {
    const employees = (hrState.employees.data || []).filter(employee => employee.status !== 'Inactive');
    const employeeOptions = employees.map(employee => `<option value="${e(employee.id)}">${e(employee.full_name)}${employee.employee_code ? ` · ${e(employee.employee_code)}` : ''}${employee.crm_user_key ? ' · CRM linked' : ''}</option>`).join('');
    const directoryHint = hrState.employees.loading ? 'Loading the employee directory…' : (employees.length ? 'Select the employee record that is linked to the workforce and attendance setup.' : 'Create an employee record before recording overtime.');
    return `<div class="drawer-backdrop" id="hr-overtime-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-overtime-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Approval request</div><h3>Record overtime</h3><p>Capture requested extra work first. It stays pending until HR approves or rejects it.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-overtime-form><section class="hr-drawer-section"><h4>Request detail</h4><div class="form-field"><label>Employee *</label><select name="employee_id" required ${employees.length ? '' : 'disabled'}><option value="">Select employee</option>${employeeOptions}</select></div><div class="form-field"><label>Work date *</label><input type="date" name="work_date" value="${e(today())}" max="${e(today())}" required /></div><div class="form-grid"><div class="form-field"><label>Overtime minutes *</label><input type="number" name="overtime_minutes" min="1" max="1440" value="60" required /></div><div class="form-field"><label>Rate multiplier *</label><select name="rate_multiplier"><option value="1.5">1.5× standard</option><option value="2">2× double time</option><option value="1">1× straight time</option></select></div></div><div class="form-field"><label>Reason / note</label><textarea name="note" rows="3" placeholder="What additional work was completed?"></textarea></div><p class="hr-form-help">${e(directoryHint)}</p></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit" ${employees.length ? '' : 'disabled'}>Submit for approval</button></div></form></aside></div>`;
  }

  function loadOvertime() {
    if (hrState.overtime.loading || hrState.overtime.data || hrState.overtime.error) return;
    const { from, to } = hrState.overtime;
    return runHrLoad('overtime', () => hrFetch(`/overtime?from=${from}&to=${to}`), { force: true });
  }

  function loadOvertimeCandidates() {
    if (hrState.overtime.candidatesLoading || hrState.overtime.candidates || hrState.overtime.candidatesError) return;
    return runHrLoad('overtime', () => hrFetch(`/overtime/candidates?from=${hrState.overtime.from}&to=${hrState.overtime.to}`), {
      loadingField: 'candidatesLoading',
      dataField: 'candidates',
      errorField: 'candidatesError',
      quiet: true,
      extract: body => {
        const responseData = body?.data;
        return Array.isArray(responseData) ? responseData : (Array.isArray(responseData?.items) ? responseData.items : []);
      }
    });
  }

  // ---------------------------------------------------------------- leave quotas
  function renderLegacyHrLeaveQuotas() {
    const { loading, error, data, year } = hrState.leaveQuotas;
    const hdr = `<div class="page-header"><div><h1>Leave Quotas</h1><p class="page-subtitle">Annual leave entitlements and carry-forward balances</p></div><div class="header-actions"><input type="number" value="${year}" min="2020" max="2099" style="width:90px;border:1px solid var(--line);padding:6px 12px;border-radius:6px;font:inherit" data-hr-quota-year /><button class="btn btn-secondary" data-hr-load-quotas>Load</button><button class="btn btn-gold" data-hr-action="add-quota">+ Add Quota</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Click Load to view leave quotas.');
    if (!data.length) return hdr + emptyState('No leave quotas for this year. Add quotas per employee.');
    const totalQuota = data.reduce((s, r) => s + Number(r.quota_days) + Number(r.carried_days), 0);
    const totalUsed = data.reduce((s, r) => s + Number(r.used_days), 0);
    const totalAvail = data.reduce((s, r) => s + Number(r.available_days), 0);
    const rows = data.map(row => {
      const q = JSON.stringify({ id: row.id, quota_days: row.quota_days, carried_days: row.carried_days });
      return `<tr><td>${e(row.employee_name)}</td><td>${e(row.leave_type)}</td><td>${row.year}</td><td>${row.quota_days}</td><td>${row.carried_days}</td><td>${row.used_days}</td><td><strong>${row.available_days}</strong></td><td><button class="btn btn-secondary btn-sm" data-hr-edit-quota="${e(row.id)}" data-quota="${e(q)}">Edit</button></td></tr>`;
    }).join('');
    return hdr + `<section class="grid grid-4">${kpi('Total quota', totalQuota, 'days allocated')}${kpi('Used', totalUsed, 'days taken')}${kpi('Available', totalAvail, 'days remaining')}${kpi('Employees', new Set(data.map(r => r.employee_id)).size, 'with quotas')}</section><section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Employee</th><th>Type</th><th>Year</th><th>Quota</th><th>Carried</th><th>Used</th><th>Available</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>
      <div class="drawer-backdrop" id="hr-quota-drawer" hidden>
        <aside class="drawer"><div class="drawer-header"><h3 id="hr-quota-drawer-title">Add Leave Quota</h3><button data-hr-close-drawer aria-label="Close">✕</button></div>
        <form data-hr-quota-form>
          <input type="hidden" name="id" />
          <div class="form-field"><label>Employee</label><select name="employee_id">${(hrState.employees.data || []).map(emp => `<option value="${e(emp.id)}">${e(emp.full_name)}</option>`).join('')}</select></div>
          <div class="form-field"><label>Leave type</label><select name="leave_type"><option>Annual</option><option>Casual</option><option>Sick</option><option>Unpaid</option><option>Other</option></select></div>
          <div class="form-grid"><div class="form-field"><label>Year</label><input type="number" name="year" value="${year}" min="2020" max="2099" /></div><div class="form-field"><label>Quota days</label><input type="number" name="quota_days" min="0" max="365" step="0.5" value="0" /></div></div>
          <div class="form-field"><label>Carried over</label><input type="number" name="carried_days" min="0" max="365" step="0.5" value="0" /></div>
          <div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Save quota</button></div>
        </form></aside></div>`;
  }
  function loadLeaveQuotas() {
    if (hrState.leaveQuotas.loading || hrState.leaveQuotas.data || hrState.leaveQuotas.error) return;
    const year = hrState.leaveQuotas.year;
    return runHrLoad('leaveQuotas', () => hrFetch(`/leave-quotas?year=${year}`), { force: true });
  }

  function renderHrLeaveQuotas() {
    const { loading, error, data, year, drawerOpen, editor } = hrState.leaveQuotas;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Entitlement planning',
      title: 'Leave Quotas',
      description: 'Set annual entitlements and carry-forward. Used leave is calculated only from approved leave decisions.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-load-quotas>${hrIcon('refresh')} Refresh balances</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-quota">${hrIcon('calendar')} Allocate quota</button>`,
      meta: `<span>${hrIcon('checkin')} Approved leave is counted automatically</span><span>${hrIcon('pulse')} Annual balance control</span>`
    });
    const tabs = renderHrWorkspaceTabs([{ screen: 'hr-leave', label: 'Leave & holidays', icon: 'calendar' }, { screen: 'hr-leave-quotas', label: 'Leave quotas', icon: 'pulse' }]);
    const controls = `<div class="hr-attendance-controls"><label class="hr-quota-year-control"><span>Entitlement year</span><input type="number" value="${e(year)}" min="2020" max="2099" data-hr-quota-year /></label><button type="button" class="btn btn-gold hr-header-button" data-hr-load-quotas>Apply year</button></div>`;
    const shell = content => `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Balance period</span><strong>${e(year)} leave entitlement</strong></div>${controls}</section>${content}${renderLeaveQuotaDrawer(drawerOpen, editor)}</div>`;
    if (loading) return shell('<section class="hr-quota-skeleton"><span class="hr-skeleton hr-skeleton-quota-kpis"></span><span class="hr-skeleton hr-skeleton-quota-list"></span></section>');
    if (error) return shell(`<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert', 'hr-message-icon')}</div><div><strong>Leave balances could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-load-quotas>Try again</button></section>`);
    const rows = Array.isArray(data) ? data : [];
    const totalEntitlement = rows.reduce((sum, row) => sum + n(row.quota_days), 0);
    const totalCarried = rows.reduce((sum, row) => sum + n(row.carried_days), 0);
    const totalUsed = rows.reduce((sum, row) => sum + n(row.used_days), 0);
    const totalAvailable = rows.reduce((sum, row) => sum + n(row.available_days), 0);
    const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const quotaRow = row => {
      const entitlement = n(row.quota_days) + n(row.carried_days);
      const used = n(row.used_days);
      const available = n(row.available_days);
      const usedPercent = entitlement ? Math.min(100, Math.round((used / entitlement) * 100)) : (used ? 100 : 0);
      return `<article class="hr-quota-card ${available < 0 ? 'is-overdrawn' : ''}"><div class="hr-quota-person"><b>${e(initials(row.employee_name))}</b><span><strong>${e(row.employee_name || 'Removed employee')}</strong><small>${e(row.leave_type)} leave · ${e(row.year)} entitlement</small></span></div><div class="hr-quota-allocation"><span>Annual entitlement</span><strong>${e(n(row.quota_days).toFixed(1))}<small>days</small></strong><small>${n(row.carried_days) ? `+ ${e(n(row.carried_days).toFixed(1))} carried forward` : 'No carry-forward'}</small></div><div class="hr-quota-usage"><div><span>Approved leave used</span><strong>${e(used.toFixed(1))}<small>days</small></strong></div><div class="hr-quota-progress" aria-label="${e(used.toFixed(1))} of ${e(entitlement.toFixed(1))} days used"><i style="width:${usedPercent}%"></i></div></div><div class="hr-quota-available"><span>Available</span><strong>${e(available.toFixed(1))}<small>days</small></strong><small>${available < 0 ? 'Entitlement exceeded' : available === 0 ? 'Balance fully used' : 'Ready to approve'}</small></div><button type="button" class="hr-quota-edit" data-hr-edit-quota="${e(row.id)}">Edit allocation</button></article>`;
    };
    const metrics = `<section class="hr-attendance-stats hr-quota-stats"><article class="hr-attendance-stat hr-attendance-stat-navy"><strong>${e(totalEntitlement.toFixed(1))}</strong><span>Annual entitlement</span><small>Days allocated for ${e(year)}</small></article><article class="hr-attendance-stat hr-attendance-stat-violet"><strong>${e(totalCarried.toFixed(1))}</strong><span>Carry-forward</span><small>Days brought into this year</small></article><article class="hr-attendance-stat hr-attendance-stat-amber"><strong>${e(totalUsed.toFixed(1))}</strong><span>Approved leave used</span><small>Calculated from HR decisions</small></article><article class="hr-attendance-stat hr-attendance-stat-emerald"><strong>${e(totalAvailable.toFixed(1))}</strong><span>Available balance</span><small>Across ${new Set(rows.map(row => row.employee_id)).size} employees</small></article></section>`;
    const register = `<section class="hr-quota-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Entitlement register</span><h2>Employee leave balances</h2><p>Every remaining balance is derived from entitlement, carry-forward and approved leave in the selected year.</p></div><span>${rows.length} allocation${rows.length === 1 ? '' : 's'}</span></div>${rows.length ? `<div class="hr-quota-list">${rows.map(quotaRow).join('')}</div>` : `<div class="hr-quota-empty"><span>${hrIcon('calendar')}</span><div><strong>No leave quotas have been allocated for ${e(year)}.</strong><p>Create an entitlement before HR begins approving leave for this period.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-quota">Allocate quota</button></div>`}</section>`;
    return shell(`${metrics}<section class="hr-quota-guidance"><span>${hrIcon('checkin')}</span><div><strong>Approved leave updates the balance automatically.</strong><p>HR can edit the annual entitlement and carry-forward only. The used figure remains linked to approved leave decisions, so the balance stays auditable.</p></div></section>${register}`);
  }

  function renderLeaveQuotaDrawer(open = false, editor = null) {
    const employees = (hrState.employees.data || []).filter(employee => employee.status !== 'Inactive');
    const isEdit = Boolean(editor?.id);
    const employeeOptions = employees.map(employee => `<option value="${e(employee.id)}" ${String(employee.id) === String(editor?.employee_id || '') ? 'selected' : ''}>${e(employee.full_name)}${employee.employee_code ? ` · ${e(employee.employee_code)}` : ''}</option>`).join('');
    const leaveTypes = ['Annual', 'Casual', 'Sick', 'Unpaid', 'Other'];
    const typeOptions = leaveTypes.map(type => `<option value="${e(type)}" ${type === editor?.leave_type ? 'selected' : ''}>${e(type)}</option>`).join('');
    const directoryHint = employees.length ? 'Choose the employee and leave type that this annual entitlement covers.' : 'The employee directory is still loading. Create an employee before allocating a leave quota.';
    const identity = isEdit ? `<section class="hr-quota-drawer-identity"><span>${hrIcon('workforce')}</span><div><strong>${e(editor.employee_name || 'Employee')}</strong><small>${e(editor.leave_type)} leave · ${e(editor.year)} entitlement</small></div></section>` : '';
    const editorFields = isEdit ? `<input type="hidden" name="id" value="${e(editor.id)}" /><div class="form-grid"><div class="form-field"><label>Annual entitlement *</label><input type="number" name="quota_days" min="0" max="365" step="0.5" value="${e(n(editor.quota_days).toFixed(1))}" required /></div><div class="form-field"><label>Carry-forward</label><input type="number" name="carried_days" min="0" max="365" step="0.5" value="${e(n(editor.carried_days).toFixed(1))}" /></div></div>` : `<input type="hidden" name="id" value="" /><div class="form-field"><label>Employee *</label><select name="employee_id" required ${employees.length ? '' : 'disabled'}><option value="">Select employee</option>${employeeOptions}</select></div><div class="form-grid"><div class="form-field"><label>Leave type *</label><select name="leave_type" required>${typeOptions}</select></div><div class="form-field"><label>Entitlement year *</label><input type="number" name="year" value="${e(hrState.leaveQuotas.year)}" min="2020" max="2099" required /></div></div><div class="form-grid"><div class="form-field"><label>Annual entitlement *</label><input type="number" name="quota_days" min="0" max="365" step="0.5" value="0" required /></div><div class="form-field"><label>Carry-forward</label><input type="number" name="carried_days" min="0" max="365" step="0.5" value="0" /></div></div>`;
    return `<div class="drawer-backdrop" id="hr-quota-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-quota-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Entitlement control</div><h3>${isEdit ? 'Edit leave allocation' : 'Allocate leave quota'}</h3><p>${isEdit ? 'Adjust entitlement or carry-forward. Approved leave remains read-only and recalculates the balance.' : 'Create the annual leave allocation that HR will use when reviewing requests.'}</p></div><button type="button" data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-quota-form>${identity}<section class="hr-drawer-section"><h4>${isEdit ? 'Allocation details' : 'Quota details'}</h4>${editorFields}<p class="hr-form-help">${e(directoryHint)} Used leave is calculated from approved leave requests and cannot be edited here.</p></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit" ${!isEdit && !employees.length ? 'disabled' : ''}>${isEdit ? 'Save allocation' : 'Allocate quota'}</button></div></form></aside></div>`;
  }

  // ---------------------------------------------------------------- shift swaps
  function renderLegacyHrShiftSwaps() {
    const { loading, error, data, from, to } = hrState.shiftSwaps;
    const hdr = `<div class="page-header"><div><h1>Shift Swaps</h1><p class="page-subtitle">Employee shift exchange requests and approvals</p></div><div class="header-actions"><input type="date" value="${e(from)}" data-hr-swap-from /><span style="padding:0 6px">–</span><input type="date" value="${e(to)}" data-hr-swap-to /><button class="btn btn-secondary" data-hr-load-swaps>Load</button><button class="btn btn-gold" data-hr-action="add-swap">+ Request Swap</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Click Load to view shift swap requests.');
    if (!data.length) return hdr + emptyState('No shift swap requests for this period.');
    const pending = data.filter(r => r.status === 'pending').length;
    const approved = data.filter(r => r.status === 'approved').length;
    const rows = data.map(row => `<tr><td>${e(row.requester_name)}</td><td style="text-align:center;color:var(--muted)">↔</td><td>${e(row.swap_with_name)}</td><td>${fmtDate(row.swap_date)}</td><td>${statusBadge(row.status)}</td><td>${row.note ? e(row.note) : '—'}</td><td>${row.status === 'pending' ? `<button class="btn btn-gold btn-sm" data-hr-approve-swap="${e(row.id)}">Approve</button> <button class="btn btn-secondary btn-sm" data-hr-reject-swap="${e(row.id)}">Reject</button>` : ''}</td></tr>`).join('');
    return hdr + `<section class="grid grid-4">${kpi('Total', data.length, 'requests')}${kpi('Pending', pending, 'awaiting review')}${kpi('Approved', approved, 'this period')}${kpi('Rejected', data.length - pending - approved, 'this period')}</section><section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Requester</th><th></th><th>Swap With</th><th>Date</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>
      <div class="drawer-backdrop" id="hr-swap-drawer" hidden>
        <aside class="drawer"><div class="drawer-header"><h3>Request Shift Swap</h3><button data-hr-close-drawer aria-label="Close">✕</button></div>
        <form data-hr-swap-form>
          <div class="form-field"><label>Requester</label><select name="requester_id">${(hrState.employees.data || []).map(emp => `<option value="${e(emp.id)}">${e(emp.full_name)}</option>`).join('')}</select></div>
          <div class="form-field"><label>Swap with</label><select name="swap_with_id">${(hrState.employees.data || []).map(emp => `<option value="${e(emp.id)}">${e(emp.full_name)}</option>`).join('')}</select></div>
          <div class="form-field"><label>Date</label><input type="date" name="swap_date" value="${today()}" /></div>
          <div class="form-field"><label>Note</label><input type="text" name="note" /></div>
          <div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Submit request</button></div>
        </form></aside></div>`;
  }
  function renderHrShiftSwaps() {
    const { loading, error, data, from, to, drawerOpen } = hrState.shiftSwaps;
    const header = renderHrWorkspaceHeader({
      eyebrow: 'Roster change control',
      title: 'Shift Swaps',
      description: 'Review a verified exchange between two scheduled employees, then apply it once to the roster with a permanent decision record.',
      actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-load-swaps>${hrIcon('refresh')} Refresh queue</button><button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-swap">${hrIcon('calendar')} Request swap</button>`,
      meta: `<span>${hrIcon('calendar')} Roster-backed request</span><span>${hrIcon('alert')} One decision only</span>`
    });
    const tabs = renderHrWorkspaceTabs([{ screen: 'hr-roster', label: 'Weekly roster', icon: 'calendar' }, { screen: 'hr-shift-swaps', label: 'Shift swaps', icon: 'workforce' }]);
    const controls = `<div class="hr-attendance-controls"><label class="hr-roster-date"><span>From</span><input type="date" value="${e(from)}" data-hr-swap-from /></label><label class="hr-roster-date"><span>To</span><input type="date" value="${e(to)}" data-hr-swap-to /></label><button type="button" class="btn btn-gold hr-header-button" data-hr-load-swaps>Apply window</button></div>`;
    if (loading) return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Decision window</span><strong>Loading requests</strong></div>${controls}</section><section class="hr-swap-skeleton"><span class="hr-skeleton hr-skeleton-swap"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Decision window</span><strong>Shift swap requests</strong></div>${controls}</section><section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Shift swaps could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-load-swaps>Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Decision window</span><strong>Choose dates</strong></div>${controls}</section><section class="hr-overview-message"><div>${hrIcon('calendar')}</div><div><strong>Your shift-swap queue is ready.</strong><p>Load a date range to review requests and their exact roster assignments.</p></div><button type="button" class="btn btn-gold" data-hr-load-swaps>Load shift swaps</button></section></div>`;

    const swaps = Array.isArray(data) ? data : [];
    const pending = swaps.filter(row => row.status === 'pending').length;
    const approved = swaps.filter(row => row.status === 'approved').length;
    const rejected = swaps.filter(row => row.status === 'rejected').length;
    const metric = (value, label, detail, tone) => `<article class="hr-attendance-stat hr-attendance-stat-${tone}"><strong>${e(value)}</strong><span>${e(label)}</span><small>${e(detail)}</small></article>`;
    const titleStatus = value => `${String(value || 'pending').charAt(0).toUpperCase()}${String(value || 'pending').slice(1)}`;
    const initials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
    const swapCard = row => `<article class="hr-swap-card ${row.status === 'pending' ? 'is-pending' : row.status === 'approved' ? 'is-approved' : 'is-rejected'}"><div class="hr-swap-route"><span class="hr-swap-person"><b>${e(initials(row.requester_name))}</b><span><strong>${e(row.requester_name || 'Removed employee')}</strong><small>${e(row.requester_shift_name || 'Unassigned shift')}</small></span></span><span class="hr-swap-arrow">${hrIcon('arrow')}</span><span class="hr-swap-person"><b>${e(initials(row.swap_with_name))}</b><span><strong>${e(row.swap_with_name || 'Removed employee')}</strong><small>${e(row.swap_with_shift_name || 'Unassigned shift')}</small></span></span></div><div class="hr-swap-date"><span>Swap date</span><strong>${e(pakistanDateLabel(row.swap_date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}</strong></div><div class="hr-swap-note"><span>Request note</span><p>${e(row.note || 'No reason recorded')}</p></div><div class="hr-swap-decision"><div>${statusBadge(titleStatus(row.status))}${row.reviewed_at ? `<small>Decided ${e(fmtDate(row.reviewed_at))}</small>` : '<small>Waiting for an HR decision</small>'}</div>${row.status === 'pending' ? `<div class="hr-swap-actions"><button type="button" class="hr-overtime-approve" data-hr-approve-swap="${e(row.id)}">Approve</button><button type="button" class="hr-overtime-reject" data-hr-reject-swap="${e(row.id)}">Reject</button></div>` : ''}</div></article>`;
    return `<div class="hr-saas hr-workspace">${header}${tabs}<section class="hr-attendance-filterbar"><div><span>Decision window</span><strong>${e(pakistanDateLabel(from, { day: 'numeric', month: 'short' }))} - ${e(pakistanDateLabel(to, { day: 'numeric', month: 'short', year: 'numeric' }))}</strong></div>${controls}</section><section class="hr-attendance-stats">${metric(swaps.length, 'Swap requests', 'Across the selected date window', 'navy')}${metric(pending, 'Awaiting decision', pending ? 'Roster remains unchanged' : 'Decision queue is clear', pending ? 'amber' : 'slate')}${metric(approved, 'Approved swaps', approved ? 'Applied to the roster once' : 'No approved swap in this window', 'emerald')}${metric(rejected, 'Rejected requests', rejected ? 'Preserved as decision history' : 'No rejected request in this window', 'violet')}</section><section class="hr-swap-guidance"><span>${hrIcon('alert')}</span><div><strong>Roster protection is built in.</strong><p>The system reads each employee’s scheduled shift at submission, rejects unscheduled or same-shift requests, and applies the captured exchange only when HR approves it.</p></div></section><section class="hr-swap-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Approval queue</span><h2>Scheduled shift exchanges</h2><p>Approve only when the two shown assignments are the intended exchange for that date.</p></div><span>${pending} pending</span></div>${swaps.length ? `<div class="hr-swap-list">${swaps.map(swapCard).join('')}</div>` : `<div class="hr-empty-inline"><span>${hrIcon('calendar')}</span><div><strong>No shift swaps in this window.</strong><p>Create a request after both employees have a planned, different shift on the selected day.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-swap">Request swap</button></div>`}</section>${renderShiftSwapDrawer(drawerOpen)}</div>`;
  }

  function renderShiftSwapDrawer(open = false) {
    const employees = (hrState.employees.data || []).filter(employee => employee.status === 'Active');
    const options = employees.map(employee => `<option value="${e(employee.id)}">${e(employee.full_name)}${employee.department ? ` - ${e(employee.department)}` : ''}</option>`).join('');
    const help = hrState.employees.loading ? 'Loading active employees.' : (employees.length >= 2 ? 'The system will verify both roster assignments for this date before accepting the request.' : 'Create at least two active employee records before requesting a shift swap.');
    return `<div class="drawer-backdrop" id="hr-swap-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-swap-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Roster change request</div><h3>Request shift swap</h3><p>Choose two employees and one date. Their scheduled shifts are verified by the roster—not typed manually.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-swap-form><section class="hr-drawer-section"><h4>Exchange detail</h4><div class="form-field"><label>Requester *</label><select name="requester_id" required ${employees.length >= 2 ? '' : 'disabled'}><option value="">Select requester</option>${options}</select></div><div class="form-field"><label>Swap with *</label><select name="swap_with_id" required ${employees.length >= 2 ? '' : 'disabled'}><option value="">Select colleague</option>${options}</select></div><div class="form-field"><label>Swap date *</label><input type="date" name="swap_date" value="${e(today())}" required /></div><div class="form-field"><label>Reason / note</label><textarea name="note" rows="3" maxlength="500" placeholder="Why is this roster exchange requested?"></textarea></div><p class="hr-form-help">${e(help)}</p></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit" ${employees.length >= 2 ? '' : 'disabled'}>Submit for approval</button></div></form></aside></div>`;
  }

  function loadShiftSwaps() {
    const { from, to } = hrState.shiftSwaps;
    return runHrLoad('shiftSwaps', () => hrFetch(`/shift-swaps?from=${from}&to=${to}`), { force: true });
  }

  // ---------------------------------------------------------------- payroll
  function renderLegacyHrPayroll() {
    const { loading, error, data, detail, detailLoading } = hrState.payroll;
    if (detail) {
      const slips = detail.slips || [];
      const total = slips.reduce((sum, s) => sum + Number(s.net_salary), 0);
      const totalGross = slips.reduce((sum, s) => sum + Number(s.gross_salary || s.basic_salary), 0);
      const totalDed = slips.reduce((sum, s) => sum + Number(s.absent_deduction) + Number(s.late_deduction) + Number(s.tax_deduction), 0);
      const rows = slips.map(s => `<tr><td>${e(s.employee_name)}</td><td>${Number(s.basic_salary).toLocaleString()}</td><td>${s.worked_days}</td><td>${s.absent_days}</td><td>${Number(s.late_deduction).toLocaleString()}</td><td>${Number(s.absent_deduction).toLocaleString()}</td><td>${Number(s.overtime_amount).toLocaleString()}</td><td>${Number(s.leave_encashment).toLocaleString()}</td><td>${Number(s.tax_deduction).toLocaleString()}</td><td><strong>${Number(s.net_salary).toLocaleString()}</strong></td></tr>`).join('');
      const periodLabel = `${detail.period_year}-${String(detail.period_month).padStart(2, '0')}`;
      return `<div class="page-header"><div><h1>Payroll — ${periodLabel}</h1><p class="page-subtitle">${statusBadge(detail.status)}${detail.finalized_at ? `  Finalized ${fmtDate(detail.finalized_at)}` : ''}</p></div><div class="header-actions"><button class="btn btn-secondary" data-hr-payroll-back>← All Periods</button>${detail.status === 'draft' ? `<button class="btn btn-secondary" data-hr-compute-payroll="${e(detail.id)}">Compute / Refresh</button><button class="btn btn-gold" data-hr-finalize-payroll="${e(detail.id)}">Finalize</button>` : ''}</div></div>
        ${detailLoading ? loader() : (slips.length ? `<section class="grid grid-4">${kpi('Employees', slips.length, 'payslips')}${kpi('Gross', totalGross.toLocaleString(), 'PKR total')}${kpi('Deductions', totalDed.toLocaleString(), 'PKR total')}${kpi('Net payroll', total.toLocaleString(), 'PKR total')}</section><section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Employee</th><th>Basic</th><th>Worked</th><th>Absent</th><th>Late ded.</th><th>Absent ded.</th><th>OT</th><th>Leave enc.</th><th>Tax</th><th>Net</th></tr></thead><tbody>${rows}</tbody></table></div></section>` : emptyState('No payslips yet. Click Compute to generate.'))}`;
    }
    if (loading) return loader();
    if (error) return errorState(error);
    const periods = data || [];
    const monthInput = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`;
    const drafts = periods.filter(p => p.status === 'draft').length;
    const finalized = periods.filter(p => p.status === 'finalized').length;
    return `<div class="page-header"><div><h1>Payroll</h1><p class="page-subtitle">Monthly salary computation and payslip management</p></div><div class="header-actions"><button class="btn btn-gold" data-hr-action="add-period">+ New Period</button></div></div>
      ${periods.length ? `<section class="grid grid-4">${kpi('Periods', periods.length, 'total')}${kpi('Draft', drafts, 'in progress')}${kpi('Finalized', finalized, 'completed')}${kpi('Latest', periods[0] ? `${periods[0].period_year}-${String(periods[0].period_month).padStart(2,'0')}` : '—', '')}</section>` : ''}
      <section class="card table-card" style="margin-top:16px">${!periods.length ? emptyState('No payroll periods yet. Create one to get started.') : `<div class="table-wrap"><table><thead><tr><th>Period</th><th>Status</th><th>Finalized</th><th></th></tr></thead><tbody>${periods.map(p => `<tr><td>${p.period_year}-${String(p.period_month).padStart(2, '0')}</td><td>${statusBadge(p.status)}</td><td>${p.finalized_at ? fmtDate(p.finalized_at) : '—'}</td><td><button class="btn btn-secondary btn-sm" data-hr-open-period="${e(p.id)}">Open</button></td></tr>`).join('')}</tbody></table></div>`}</section>
      <div class="drawer-backdrop" id="hr-period-drawer" hidden>
        <aside class="drawer"><div class="drawer-header"><h3>New Payroll Period</h3><button data-hr-close-drawer aria-label="Close">✕</button></div>
        <form data-hr-period-form>
          <div class="form-field"><label>Month</label><input type="month" name="period_month_year" value="${monthInput}" /></div>
          <div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Create period</button></div>
        </form></aside></div>`;
  }
  function renderHrPayroll() {
    const { loading, error, data, detail, detailLoading, periodDrawerOpen, editingSlip } = hrState.payroll;
    const money = value => `PKR ${Math.round(n(value)).toLocaleString('en-PK')}`;
    const periodLabel = period => `${new Intl.DateTimeFormat('en-PK', { month: 'long', year: 'numeric', timeZone: 'Asia/Karachi' }).format(new Date(`${period.period_year}-${String(period.period_month).padStart(2, '0')}-01T12:00:00+05:00`))}`;
    const payrollBadge = status => statusBadge(String(status || 'draft').toLowerCase() === 'finalized' ? 'Finalized' : 'Draft');

    if (detail) {
      const slips = Array.isArray(detail.slips) ? detail.slips : [];
      const finalized = String(detail.status).toLowerCase() === 'finalized';
      const gross = slips.reduce((sum, slip) => sum + n(slip.gross_salary), 0);
      const attendanceDeductions = slips.reduce((sum, slip) => sum + n(slip.absent_deduction) + n(slip.late_deduction), 0);
      const statutoryDeductions = slips.reduce((sum, slip) => sum + n(slip.tax_deduction) + n(slip.other_deductions), 0);
      const additions = slips.reduce((sum, slip) => sum + n(slip.overtime_amount) + n(slip.leave_encashment), 0);
      const net = slips.reduce((sum, slip) => sum + n(slip.net_salary), 0);
      const header = renderHrWorkspaceHeader({
        eyebrow: finalized ? 'Finalized payroll archive' : 'Draft payroll close',
        title: `Payroll · ${periodLabel(detail)}`,
        description: finalized ? 'This period is locked. Payslips and attendance-source changes for this month are protected; document any financial correction in a new draft period.' : 'Review computed pay, make documented adjustments if needed, then finalize once the period is ready to lock.',
        actions: `<button type="button" class="btn btn-secondary hr-header-button" data-hr-payroll-back>${hrIcon('arrow')} All periods</button>${finalized ? '' : `<button type="button" class="btn btn-secondary hr-header-button" data-hr-compute-payroll="${e(detail.id)}">${hrIcon('refresh')} ${slips.length ? 'Recompute draft' : 'Compute payroll'}</button><button type="button" class="btn btn-gold hr-header-button" data-hr-finalize-payroll="${e(detail.id)}">${hrIcon('checkin')} Finalize & lock</button>`}`,
        meta: `<span>${hrIcon('calendar')} ${e(`${detail.period_year}-${String(detail.period_month).padStart(2, '0')}`)}</span><span>${hrIcon('pulse')} ${finalized ? 'Locked period' : 'Changes remain available'}</span>${detail.finalized_at ? `<span>${hrIcon('checkin')} Finalized ${e(fmtDate(detail.finalized_at))}</span>` : ''}`
      });
      const slipRow = slip => `<tr><td><span class="hr-attendance-person"><b>${e(String(slip.employee_name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?')}</b><span><strong>${e(slip.employee_name || 'Removed employee')}</strong><small>${e(slip.worked_days)} worked · ${e(slip.absent_days)} absent day${n(slip.absent_days) === 1 ? '' : 's'}</small></span></span></td><td>${e(money(slip.basic_salary))}</td><td><span class="hr-payroll-adjustment">-${e(money(n(slip.absent_deduction) + n(slip.late_deduction)))}</span></td><td><span class="hr-payroll-addition">+${e(money(n(slip.overtime_amount) + n(slip.leave_encashment)))}</span></td><td><span class="hr-payroll-adjustment">-${e(money(n(slip.tax_deduction) + n(slip.other_deductions)))}</span></td><td><strong class="hr-payroll-net">${e(money(slip.net_salary))}</strong></td><td>${finalized ? `<span class="hr-payroll-locked">Locked</span>` : `<button type="button" class="hr-payroll-edit" data-hr-edit-slip="${e(slip.id)}">Adjust</button>`}</td></tr>`;
      return `<div class="hr-saas hr-workspace">${header}${detailLoading ? `<section class="hr-payroll-skeleton"><span class="hr-skeleton hr-skeleton-payroll-kpis"></span><span class="hr-skeleton hr-skeleton-payroll-main"></span></section>` : slips.length ? `<section class="hr-attendance-stats">${`<article class="hr-attendance-stat hr-attendance-stat-navy"><strong>${e(slips.length)}</strong><span>Employee payslips</span><small>${finalized ? 'Finalized employee records' : 'Draft employee records'}</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-blue"><strong>${e(money(gross))}</strong><span>Gross payroll</span><small>After attendance pay adjustments</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-amber"><strong>${e(money(attendanceDeductions + statutoryDeductions))}</strong><span>Total deductions</span><small>${e(money(attendanceDeductions))} attendance · ${e(money(statutoryDeductions))} withheld</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-emerald"><strong>${e(money(net))}</strong><span>Net payroll</span><small>${e(money(additions))} overtime and leave additions</small></article>`}</section><section class="hr-payroll-reconciliation"><span>${hrIcon('pulse')}</span><div><strong>Payroll reconciliation</strong><p>Gross payroll ${e(money(gross))} · additions ${e(money(additions))} · deductions ${e(money(attendanceDeductions + statutoryDeductions))} · net payable ${e(money(net))}.</p></div>${finalized ? `<span class="hr-payroll-locked">Finalized</span>` : `<span class="hr-payroll-draft">Draft review</span>`}</section><section class="hr-payroll-table-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Employee payroll ledger</span><h2>Payslip review</h2><p>Attendance deductions, approved additions and manual adjustments remain separated for a clear payroll review.</p></div><span>${slips.length} payslip${slips.length === 1 ? '' : 's'}</span></div><div class="hr-attendance-table-wrap"><table class="hr-attendance-table hr-payroll-table"><thead><tr><th>Employee</th><th>Basic salary</th><th>Attendance deductions</th><th>Additions</th><th>Withheld</th><th>Net payable</th><th></th></tr></thead><tbody>${slips.map(slipRow).join('')}</tbody></table></div></section>` : `<section class="hr-payroll-empty"><span>${hrIcon('pulse')}</span><div><strong>No payslips have been computed.</strong><p>Compute this draft to create a reviewable payslip for each active employee. Finalization remains unavailable until then.</p></div>${finalized ? '' : `<button type="button" class="btn btn-gold" data-hr-compute-payroll="${e(detail.id)}">Compute payroll</button>`}</section>`}${renderPayslipDrawer(detail, editingSlip)}</div>`;
    }

    const header = renderHrWorkspaceHeader({
      eyebrow: 'Monthly close',
      title: 'Payroll',
      description: 'Create a controlled salary period, review calculated pay, and finalize only when the month is ready to lock.',
      actions: `<button type="button" class="btn btn-gold hr-header-button" data-hr-action="add-period">${hrIcon('calendar')} New pay period</button>`,
      meta: `<span>${hrIcon('pulse')} Attendance-led calculation</span><span>${hrIcon('checkin')} Finalized periods cannot change</span>`
    });
    if (loading) return `<div class="hr-saas hr-workspace">${header}<section class="hr-payroll-skeleton"><span class="hr-skeleton hr-skeleton-payroll-kpis"></span><span class="hr-skeleton hr-skeleton-payroll-main"></span></section></div>`;
    if (error) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message hr-overview-error"><div>${hrIcon('alert')}</div><div><strong>Payroll periods could not load.</strong><p>${e(error)}</p></div><button type="button" class="btn btn-secondary" data-hr-action="reload-payroll">Try again</button></section></div>`;
    if (!data) return `<div class="hr-saas hr-workspace">${header}<section class="hr-overview-message"><div>${hrIcon('pulse')}</div><div><strong>Your payroll workspace is ready.</strong><p>Load existing payroll periods or start a controlled monthly close.</p></div><button type="button" class="btn btn-gold" data-hr-action="reload-payroll">Load payroll</button></section></div>`;

    const periods = Array.isArray(data) ? data : [];
    const drafts = periods.filter(period => String(period.status).toLowerCase() === 'draft').length;
    const finalized = periods.filter(period => String(period.status).toLowerCase() === 'finalized').length;
    const periodCard = period => `<button type="button" class="hr-payroll-period-card ${String(period.status).toLowerCase() === 'finalized' ? 'is-finalized' : 'is-draft'}" data-hr-open-period="${e(period.id)}"><span class="hr-payroll-period-icon">${hrIcon(String(period.status).toLowerCase() === 'finalized' ? 'checkin' : 'calendar')}</span><span class="hr-payroll-period-copy"><strong>${e(periodLabel(period))}</strong><small>${String(period.status).toLowerCase() === 'finalized' && period.finalized_at ? `Finalized ${e(fmtDate(period.finalized_at))}` : 'Draft ready for computation and review'}</small></span>${payrollBadge(period.status)}${hrIcon('arrow', 'hr-row-arrow')}</button>`;
    return `<div class="hr-saas hr-workspace">${header}<section class="hr-attendance-stats">${`<article class="hr-attendance-stat hr-attendance-stat-navy"><strong>${e(periods.length)}</strong><span>Payroll periods</span><small>All created monthly periods</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-amber"><strong>${e(drafts)}</strong><span>Drafts to review</span><small>${drafts ? 'Can be recomputed or adjusted' : 'No active payroll draft'}</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-emerald"><strong>${e(finalized)}</strong><span>Finalized periods</span><small>Locked historical payroll</small></article>`}${`<article class="hr-attendance-stat hr-attendance-stat-violet"><strong>${e(periods[0] ? periodLabel(periods[0]) : '—')}</strong><span>Latest period</span><small>${periods[0] ? 'Most recently created period' : 'Create the first pay period'}</small></article>`}</section><section class="hr-payroll-period-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Close calendar</span><h2>Payroll periods</h2><p>Open a draft to compute and review it; finalized periods remain available as a locked record.</p></div><button type="button" class="hr-payroll-new-link" data-hr-action="add-period">${hrIcon('calendar')} New period</button></div>${periods.length ? `<div class="hr-payroll-period-list">${periods.map(periodCard).join('')}</div>` : `<div class="hr-payroll-empty"><span>${hrIcon('calendar')}</span><div><strong>No payroll period created yet.</strong><p>Start with one month, compute its draft from the employee and attendance data, then finalize it only after review.</p></div><button type="button" class="btn btn-gold" data-hr-action="add-period">Create pay period</button></div>`}</section>${renderPayrollPeriodDrawer(periodDrawerOpen)}</div>`;
  }

  function renderCompensationQueuePanel() {
    if (!window.canAccess('hr-payroll')) return '';
    const { compensationLoading, compensationError, compensationQueue } = hrState.payroll;
    const queue = compensationQueue || {};
    const items = Array.isArray(queue.items) ? queue.items : [];
    const employeeNames = new Map((Array.isArray(queue.employees) ? queue.employees : []).map(employee => [String(employee.id), employee.full_name || 'Employee']));
    const money = value => `PKR ${Math.round(n(value)).toLocaleString('en-PK')}`;
    const item = change => {
      const name = change.employee_name || employeeNames.get(String(change.employee_id)) || 'Employee';
      return `<article class="hr-compensation-card"><div class="hr-compensation-card-main"><span class="hr-compensation-icon">${hrIcon('pulse')}</span><div><strong>${e(name)}</strong><small>Effective ${e(pakistanDateLabel(change.effective_from, { day: 'numeric', month: 'short', year: 'numeric' }))} � ${e(change.requested_by_name || 'HR proposal')}</small><p>${e(change.reason || 'No reason recorded')}</p></div></div><div class="hr-compensation-amount"><span>Proposed monthly base</span><strong>${e(money(change.monthly_basic_salary))}</strong></div><div class="hr-compensation-actions"><button type="button" data-hr-review-compensation="${e(change.id)}" data-decision="approved">Approve</button><button type="button" data-hr-review-compensation="${e(change.id)}" data-decision="rejected">Reject</button></div></article>`;
    };
    const body = compensationLoading ? '<div class="hr-compensation-empty">Loading compensation proposals.</div>' : compensationError ? `<div class="hr-compensation-empty is-error">${e(compensationError)}</div>` : items.length ? `<div class="hr-compensation-list">${items.map(item).join('')}</div>` : '<div class="hr-compensation-empty">No compensation proposal is awaiting a second Payroll reviewer.</div>';
    return `<section class="hr-payroll-compensation-panel"><div class="hr-attendance-panel-heading"><div><span class="hr-panel-kicker">Controlled compensation</span><h2>Compensation decisions</h2><p>Salary proposals are separated from employment edits. A different Payroll reviewer must approve or reject each one before it becomes effective.</p></div><div class="hr-compensation-heading-actions"><span>${compensationLoading ? 'Loading' : `${items.length} pending`}</span><button type="button" data-hr-action="propose-compensation-payroll">Propose salary</button></div></div>${body}</section>`;
  }

  function renderCompensationProposalDrawer() {
    const proposal = hrState.payroll.compensationProposal;
    if (!proposal) return '<div class="drawer-backdrop" id="hr-compensation-proposal-drawer" hidden></div>';
    const employees = Array.isArray(hrState.payroll.compensationQueue?.employees) ? hrState.payroll.compensationQueue.employees : [];
    const options = employees.map(employee => `<option value="${e(employee.id)}">${e(employee.full_name || 'Employee')}${employee.employee_code ? ` · ${e(employee.employee_code)}` : ''}${employee.department ? ` · ${e(employee.department)}` : ''}</option>`).join('');
    return `<div class="drawer-backdrop" id="hr-compensation-proposal-drawer"><aside class="drawer hr-payroll-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Controlled compensation</div><h3>Propose salary change</h3><p>Only an active employee can receive a proposal. A different Payroll reviewer must approve it before the next payroll month begins.</p></div><button type="button" data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-compensation-proposal-form><section class="hr-drawer-section"><h4>Proposal</h4><div class="form-field"><label>Employee *</label><select name="employee_id" required ${employees.length ? '' : 'disabled'}><option value="">Select active employee</option>${options}</select></div><div class="form-field"><label>Effective from *</label><input type="date" name="effective_from" value="${e(nextPayrollMonthStart())}" min="${e(nextPayrollMonthStart())}" required /></div><div class="form-field"><label>Monthly base salary (PKR) *</label><input name="monthly_basic_salary" type="number" min="0" step="0.01" inputmode="decimal" required /></div><div class="form-field"><label>Reason *</label><textarea name="reason" rows="3" maxlength="500" required placeholder="Why is this salary change required?"></textarea></div><p class="hr-form-help">Salary changes must start on the first day of a future payroll month.</p></section><div class="hr-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Cancel</button><button type="submit" class="btn btn-gold" ${employees.length ? '' : 'disabled'}>Submit for review</button></div></form></aside></div>`;
  }

  function renderCompensationDecisionDrawer() {
    const decision = hrState.payroll.compensationDecision;
    if (!decision) return '<div class="drawer-backdrop" id="hr-compensation-decision-drawer" hidden></div>';
    const employeeNames = new Map((Array.isArray(hrState.payroll.compensationQueue?.employees) ? hrState.payroll.compensationQueue.employees : []).map(employee => [String(employee.id), employee.full_name || 'Employee']));
    const name = decision.employee_name || employeeNames.get(String(decision.employee_id)) || 'Employee';
    const approving = decision.action === 'approved';
    return `<div class="drawer-backdrop" id="hr-compensation-decision-drawer"><aside class="drawer hr-payroll-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Compensation decision</div><h3>${approving ? 'Approve salary proposal' : 'Reject salary proposal'}</h3><p>${approving ? 'Approval applies the dated salary record. You cannot decide your own proposal.' : 'Rejection preserves the proposal and its review history without changing payroll.'}</p></div><button type="button" data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-compensation-decision-form><input type="hidden" name="change_id" value="${e(decision.id)}" /><input type="hidden" name="approval_status" value="${approving ? 'approved' : 'rejected'}" /><section class="hr-drawer-section"><h4>${e(name)}</h4><div class="hr-compensation-decision-summary"><span>Effective ${e(pakistanDateLabel(decision.effective_from, { day: 'numeric', month: 'short', year: 'numeric' }))}</span><strong>PKR ${e(Math.round(n(decision.monthly_basic_salary)).toLocaleString('en-PK'))}</strong><p>${e(decision.reason || 'No reason recorded')}</p></div><div class="form-field"><label>Review note ${approving ? '' : '*'}</label><textarea name="review_note" rows="3" maxlength="500" ${approving ? '' : 'required'} placeholder="${approving ? 'Optional approval note' : 'Why is this proposal rejected?'}"></textarea></div></section><div class="hr-drawer-actions"><button type="button" class="btn btn-secondary" data-hr-close-drawer>Cancel</button><button type="submit" class="btn ${approving ? 'btn-gold' : 'btn-secondary'}">${approving ? 'Approve proposal' : 'Reject proposal'}</button></div></form></aside></div>`;
  }

  function renderEffectiveHrPayroll() {
    const base = renderHrPayroll();
    if (!window.canAccess('hr-payroll')) return base;
    return `<div class="hr-payroll-compensation-wrapper">${base}${renderCompensationQueuePanel()}${renderCompensationProposalDrawer()}${renderCompensationDecisionDrawer()}</div>`;
  }

  function renderPayrollPeriodDrawer(open = false) {
    const monthInput = today().slice(0, 7);
    return `<div class="drawer-backdrop" id="hr-period-drawer" ${open ? '' : 'hidden'}><aside class="drawer hr-payroll-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Monthly close</div><h3>Create pay period</h3><p>Create a draft for one calendar month. It remains editable until it is finalized and locked.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-period-form><section class="hr-drawer-section"><h4>Period</h4><div class="form-field"><label>Payroll month *</label><input type="month" name="period_month_year" value="${e(monthInput)}" required /></div><p class="hr-form-help">After creation, compute the draft to generate payslips from active employees, attendance and approved overtime.</p></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">Create draft period</button></div></form></aside></div>`;
  }

  function renderPayslipDrawer(period, slip) {
    if (!slip || String(period.status).toLowerCase() === 'finalized') return '';
    const moneyInput = (label, name, value, help) => `<div class="form-field"><label>${e(label)}</label><input type="number" name="${e(name)}" value="${e(n(value))}" min="0" step="0.01" inputmode="decimal" />${help ? `<p class="hr-form-help">${e(help)}</p>` : ''}</div>`;
    return `<div class="drawer-backdrop" id="hr-payslip-drawer"><aside class="drawer hr-payroll-drawer"><div class="drawer-header hr-employee-drawer-header"><div><div class="hr-drawer-eyebrow">Draft adjustment</div><h3>${e(slip.employee_name)}</h3><p>Adjust documented payroll values only. The server recalculates gross and net pay before saving this draft.</p></div><button data-hr-close-drawer aria-label="Close">x</button></div><form data-hr-payslip-form><input type="hidden" name="period_id" value="${e(period.id)}" /><input type="hidden" name="slip_id" value="${e(slip.id)}" /><section class="hr-drawer-section"><h4>Manual adjustments</h4>${moneyInput('Tax deduction', 'tax_deduction', slip.tax_deduction, 'Applied after gross pay.')}${moneyInput('Other deductions', 'other_deductions', slip.other_deductions, 'Use a documented value only.')}${moneyInput('Leave encashment', 'leave_encashment', slip.leave_encashment, 'Adds to gross pay.')}<div class="form-field"><label>Adjustment note</label><textarea name="note" rows="3" maxlength="1000" placeholder="Reason for this adjustment">${e(slip.note || '')}</textarea></div></section><div class="hr-drawer-actions"><button class="btn btn-secondary" type="button" data-hr-close-drawer>Cancel</button><button class="btn btn-gold" type="submit">Save draft adjustment</button></div></form></aside></div>`;
  }

  function loadPayrollPeriods() {
    return runHrLoad('payroll', () => hrFetch('/payroll'));
  }
  function loadCompensationQueue() {
    if (!window.canAccess('hr-payroll') || hrState.payroll.compensationLoading || hrState.payroll.compensationQueue || hrState.payroll.compensationError) return;
    return runHrLoad('payroll', () => hrFetch('/payroll/compensation-changes'), {
      loadingField: 'compensationLoading',
      dataField: 'compensationQueue',
      errorField: 'compensationError',
      quiet: true,
      extract: body => body.data || { items: [], employees: [] }
    });
  }
  function loadPayrollDetail(periodId) {
    hrState.payroll.detailId = periodId;
    return runHrLoad('payroll', () => hrFetch(`/payroll/${periodId}`), { dataField: 'detail', loadingField: 'detailLoading', force: true });
  }

  function invalidateHrScreenEntry(screen) {
    const reset = key => Object.assign(hrState[key], { data: null, error: null, loading: false });
    const resources = {
      'hr-overview': ['overview'],
      'hr-approvals': ['approvals'],
      'hr-onboarding': ['onboarding'],
      'hr-offboarding': ['offboarding'],
      'hr-audit': ['audit'],
      'hr-compliance': ['compliance'],
      'hr-assets': ['assets'],
      'hr-employees': ['employees', 'crmDirectory'],
      'hr-roster': ['roster', 'shifts'],
      'hr-attendance': ['attendance'],
      'hr-corrections': ['corrections'],
      'hr-leave': ['leave', 'holidays'],
      'hr-devices': ['devices'],
      'hr-reports': ['reports'],
      'hr-leave-quotas': ['leaveQuotas'],
      'hr-shift-swaps': ['shiftSwaps']
    };
    (resources[screen] || []).forEach(reset);
    if (screen === 'hr-overtime') Object.assign(hrState.overtime, { data: null, error: null, loading: false, candidates: null, candidatesError: null, candidatesLoading: false });
    if (screen === 'hr-payroll') Object.assign(hrState.payroll, { data: null, error: null, loading: false, compensationQueue: null, compensationError: null, compensationLoading: false });
  }

  // ---------------------------------------------------------------- render hook
  const _origRender = window.render;
  window.render = function (...args) {
    const scope = syncHrSession();
    const screen = scope && HR_SCREENS.includes(state.screen) && window.canAccess(state.screen) ? state.screen : null;
    const entering = screen && screen !== enteredHrScreen;
    // Mark entry first; loading, success and error renders must not reload.
    if (entering) invalidateHrScreenEntry(screen);
    enteredHrScreen = screen;
    if (_origRender) _origRender(...args);
    if (entering && currentHrScope() === scope && state.screen === screen) loadHrScreen(screen);
  };

  function retryHrScreen() {
    if (!window.canAccess(state.screen)) return;
    const reset = key => Object.assign(hrState[key], { data: null, error: null, loading: false });
    const retry = {
      'hr-overview': () => { reset('overview'); loadOverview(); },
      'hr-approvals': () => { reset('approvals'); loadApprovals(); },
      'hr-onboarding': () => { reset('onboarding'); loadOnboarding(); },
      'hr-offboarding': () => { reset('offboarding'); loadOffboarding(); },
      'hr-audit': () => { reset('audit'); loadAudit(); },
      'hr-compliance': () => { reset('compliance'); loadCompliance(); },
      'hr-assets': () => { reset('assets'); loadAssets(); },
      'hr-employees': () => { reset('employees'); reset('crmDirectory'); loadEmployees(); },
      'hr-roster': () => { reset('roster'); reset('shifts'); loadRoster(); loadShifts(); },
      'hr-attendance': () => { reset('attendance'); loadAttendance(); },
      'hr-corrections': () => { reset('corrections'); loadCorrections(); },
      'hr-leave': () => { reset('leave'); reset('holidays'); loadLeave(); loadHolidays(); },
      'hr-devices': () => { reset('devices'); loadDevices(); },
      'hr-reports': () => { reset('reports'); loadReport(); },
      'hr-overtime': () => { Object.assign(hrState.overtime, { data: null, error: null, loading: false, candidates: null, candidatesError: null, candidatesLoading: false }); loadOvertime(); loadOvertimeCandidates(); },
      'hr-leave-quotas': () => { reset('leaveQuotas'); loadLeaveQuotas(); },
      'hr-shift-swaps': () => { reset('shiftSwaps'); loadShiftSwaps(); },
      'hr-payroll': () => {
        if (hrState.payroll.detailId) { Object.assign(hrState.payroll, { detail: null, error: null, detailLoading: false }); loadPayrollDetail(hrState.payroll.detailId); return; }
        Object.assign(hrState.payroll, { data: null, error: null, loading: false, compensationQueue: null, compensationError: null, compensationLoading: false });
        loadPayrollPeriods(); loadCompensationQueue();
      }
    };
    retry[state.screen]?.();
  }

  // ---------------------------------------------------------------- event delegation
  document.addEventListener('click', function (evt) {
    const target = evt.target.closest('[data-hr-nav-toggle],[data-hr-retry],[data-hr-action],[data-hr-approve-leave],[data-hr-reject-leave],[data-hr-delete-holiday],[data-hr-approve-device],[data-hr-toggle-device],[data-hr-load-roster],[data-hr-load-att],[data-hr-load-report],[data-hr-close-drawer],[data-hr-load-ot],[data-hr-load-quotas],[data-hr-load-swaps],[data-hr-approve-ot],[data-hr-reject-ot],[data-hr-approve-swap],[data-hr-reject-swap],[data-hr-open-period],[data-hr-payroll-back],[data-hr-compute-payroll],[data-hr-finalize-payroll],[data-hr-edit-slip],[data-hr-edit-quota],[data-hr-review-compensation],[data-hr-refresh-overview],[data-hr-refresh-approvals],[data-hr-reload-employees],[data-hr-clear-employee-filters],[data-hr-roster-cell],[data-hr-roster-copy-week],[data-hr-roster-open-bulk],[data-hr-roster-clear-selection],[data-hr-roster-clear-filters]');
    if (!target) return;

    if (target.dataset.hrNavToggle !== undefined) { if (currentHrScope()) toggleHrNavigation(); return; }
    if (!currentHrScope() || !HR_SCREENS.includes(state.screen) || !window.canAccess(state.screen)) return;
    if (target.dataset.hrRetry !== undefined) { retryHrScreen(); return; }
    if (target.dataset.hrRefreshOverview !== undefined) {
      hrState.overview.data = null;
      hrState.overview.error = null;
      hrState.overview.loading = false;
      loadOverview();
      return;
    }
    if (target.dataset.hrRefreshApprovals !== undefined) {
      Object.assign(hrState.approvals, { data: null, error: null, loading: false });
      loadApprovals();
      return;
    }
    if (target.dataset.hrReloadEmployees !== undefined) {
      hrState.employees.data = null;
      hrState.employees.error = null;
      hrState.employees.loading = false;
      loadEmployees();
      return;
    }
    if (target.dataset.hrClearEmployeeFilters !== undefined) {
      Object.assign(hrState.employees, { search: '', department: '', status: 'all' });
      renderHrPortal();
      return;
    }
    if (target.dataset.hrAction === 'load-corrections') {
      hrState.corrections.from = document.querySelector('[data-hr-correction-from]')?.value || hrState.corrections.from;
      hrState.corrections.to = document.querySelector('[data-hr-correction-to]')?.value || hrState.corrections.to;
      Object.assign(hrState.corrections, { data: null, error: null, loading: false });
      loadCorrections();
      return;
    }
    if (target.dataset.hrAction === 'load-leave') {
      hrState.leave.from = document.querySelector('[data-hr-leave-from]')?.value || hrState.leave.from;
      hrState.leave.to = document.querySelector('[data-hr-leave-to]')?.value || hrState.leave.to;
      Object.assign(hrState.leave, { data: null, error: null, loading: false });
      Object.assign(hrState.holidays, { data: null, error: null, loading: false });
      loadLeave(); loadHolidays();
      return;
    }
    if (target.dataset.hrAction === 'show-attendance-explanation') {
      const row = attendanceRowForKey(target.dataset.key);
      if (!row) { showToast('The selected attendance record is no longer in this view.', 'error'); return; }
      hrState.attendance.explanation = { key: target.dataset.key, row };
      renderHrPortal();
      return;
    }
    if (target.dataset.hrAction === 'request-attendance-adjustment') {
      const row = attendanceRowForKey(target.dataset.key);
      const employeeId = row?.employee_id || target.dataset.employeeId;
      const workDate = row?.work_date || target.dataset.date;
      if (!employeeId || !workDate) { showToast('Open the attendance record again before requesting an adjustment.', 'error'); return; }
      hrState.attendance.explanation = null;
      Object.assign(hrState.corrections, { adjustmentDrawerOpen: true, adjustmentDraft: { key: target.dataset.key || attendanceRowKey(row), row, employeeId, workDate, employeeName: row?.employee_name || '' } });
      renderHrPortal();
      return;
    }
    if (target.dataset.hrAction === 'cancel-leave' || target.dataset.hrAction === 'override-leave') {
      const leave = (hrState.leave.data || []).find(item => String(item.id) === String(target.dataset.id || ''));
      if (!leave) { showToast('The selected leave request is no longer in this view.', 'error'); return; }
      hrState.leave.override = { mode: target.dataset.hrAction === 'cancel-leave' ? 'cancel' : 'override', leave };
      renderHrPortal();
      return;
    }
    if (target.dataset.hrRosterClearFilters !== undefined) {
      Object.assign(hrState.roster, { employeeFilter: '', departmentFilter: '', shiftFilter: '' });
      renderHrPortal();
      return;
    }
    if (target.dataset.hrRosterClearSelection !== undefined) {
      hrState.roster.selectedEmployeeIds = [];
      renderHrPortal();
      return;
    }
    if (target.dataset.hrRosterCell !== undefined) {
      const view = rosterData(hrState.roster.data);
      const employee = (view.employees || []).find(item => String(item.id) === String(target.dataset.employeeId || ''));
      if (!employee || !target.dataset.date) { showToast('The selected planning cell is no longer available.', 'error'); return; }
      const context = Array.from(target.querySelectorAll('.hr-roster-cell-context small')).map(item => item.textContent).filter(Boolean);
      Object.assign(hrState.roster, {
        draft: { kind: 'cell', employeeName: employee.full_name || 'employee', currentAssignment: target.dataset.assignment || 'default', entries: [{ employee_id: employee.id, work_date: target.dataset.date }], context },
        preview: null,
        previewError: null
      });
      renderHrPortal();
      return;
    }
    if (target.dataset.hrRosterCopyWeek !== undefined) {
      if (!hrState.roster.data) { showToast('Load a roster week before copying it.', 'error'); return; }
      const view = rosterData(hrState.roster.data);
      const unavailableDates = new Set((view.days || [])
        .filter(day => String(day.planned_state || '').toLowerCase() === 'unavailable' || String(day.schedule_source || '').toLowerCase() === 'unavailable')
        .map(day => rosterKey(day.employee_id, day.work_date)));
      const selected = [...(hrState.roster.selectedEmployeeIds || [])];
      const eligibleEmployeeIds = selected.filter(employeeId => {
        for (let date = hrState.roster.from; date <= hrState.roster.to; date = addDays(date, 1)) {
          if (unavailableDates.has(rosterKey(employeeId, date))) return false;
        }
        return true;
      });
      if (selected.length && !eligibleEmployeeIds.length) {
        showToast('The selected employees are not active for the entire target week. Use individual scheduling for their active dates.', 'error');
        return;
      }
      Object.assign(hrState.roster, {
        draft: { kind: 'copy', sourceFrom: addDays(hrState.roster.from, -7), targetFrom: hrState.roster.from, employeeIds: eligibleEmployeeIds, excludedEmployeeCount: selected.length - eligibleEmployeeIds.length },
        preview: null,
        previewError: null
      });
      renderHrPortal();
      return;
    }
    if (target.dataset.hrRosterOpenBulk !== undefined) {
      const selected = [...(hrState.roster.selectedEmployeeIds || [])];
      const view = rosterData(hrState.roster.data);
      const unavailableDates = new Set((view.days || [])
        .filter(day => String(day.planned_state || '').toLowerCase() === 'unavailable' || String(day.schedule_source || '').toLowerCase() === 'unavailable')
        .map(day => rosterKey(day.employee_id, day.work_date)));
      const entries = [];
      let dateCount = 0;
      for (let date = hrState.roster.from; date <= hrState.roster.to; date = addDays(date, 1)) {
        dateCount += 1;
        selected.forEach(employeeId => {
          if (!unavailableDates.has(rosterKey(employeeId, date))) entries.push({ employee_id: employeeId, work_date: date });
        });
      }
      if (!entries.length) { showToast('Select at least one employee before planning in bulk.', 'error'); return; }
      if (entries.length > 500) { showToast('Select fewer employees or shorten the week; a governed bulk preview can include up to 500 assignments.', 'error'); return; }
      const plannedEmployeeIds = new Set(entries.map(entry => String(entry.employee_id)));
      Object.assign(hrState.roster, { draft: { kind: 'bulk', entries, dates: Array.from(new Set(entries.map(entry => entry.work_date))), currentAssignment: 'default', excludedEmployeeCount: selected.filter(employeeId => !plannedEmployeeIds.has(String(employeeId))).length, excludedDateCount: selected.length * dateCount - entries.length }, preview: null, previewError: null });
      renderHrPortal();
      return;
    }
    if (target.dataset.hrCloseDrawer !== undefined) {
      if (target.closest('#hr-roster-planner-drawer')) {
        Object.assign(hrState.roster, { draft: null, previewError: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-roster-preview-drawer')) {
        Object.assign(hrState.roster, { preview: null, previewError: null, applying: false });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-attendance-explanation-drawer')) {
        hrState.attendance.explanation = null;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-attendance-adjustment-drawer')) {
        Object.assign(hrState.corrections, { adjustmentDrawerOpen: false, adjustmentDraft: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-leave-control-drawer')) {
        hrState.leave.override = null;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-employee-lifecycle-drawer')) {
        Object.assign(hrState.employeeLifecycle, { open: false, employee: null, mode: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-compensation-decision-drawer')) {
        hrState.payroll.compensationDecision = null;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-compensation-proposal-drawer')) {
        hrState.payroll.compensationProposal = null;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-employee-profile-drawer')) {
        Object.assign(hrState.employeeProfile, { open: false, loading: false, error: null, data: null, employeeId: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-employee-drawer')) {
        Object.assign(hrState.employees, { drawerOpen: false, editor: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-correction-drawer')) {
        Object.assign(hrState.corrections, { drawerOpen: false, draft: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-overtime-drawer')) {
        hrState.overtime.drawerOpen = false;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-leave-drawer')) {
        hrState.leave.drawerOpen = false;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-holiday-drawer')) {
        hrState.holidays.drawerOpen = false;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-device-drawer')) {
        hrState.devices.drawerOpen = false;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-period-drawer')) {
        hrState.payroll.periodDrawerOpen = false;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-payslip-drawer')) {
        hrState.payroll.editingSlip = null;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-swap-drawer')) {
        hrState.shiftSwaps.drawerOpen = false;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-quota-drawer')) {
        Object.assign(hrState.leaveQuotas, { drawerOpen: false, editor: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-compliance-drawer')) {
        Object.assign(hrState.compliance, { drawerOpen: false, editor: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-asset-drawer')) {
        hrState.assets.assetDrawerOpen = false;
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-asset-assignment-drawer')) {
        Object.assign(hrState.assets, { assignmentDrawerOpen: false, selectedAsset: null });
        renderHrPortal();
        return;
      }
      if (target.closest('#hr-asset-resolution-drawer')) {
        Object.assign(hrState.assets, { resolutionDrawerOpen: false, selectedAssignment: null });
        renderHrPortal();
        return;
      }
      document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); return;
    }
    if (target.dataset.hrLoadRoster !== undefined) { hrState.roster.from = document.querySelector('[data-hr-roster-from]')?.value || hrState.roster.from; hrState.roster.to = document.querySelector('[data-hr-roster-to]')?.value || hrState.roster.to; Object.assign(hrState.roster, { loading: false, error: null, data: null, draft: null, preview: null, previewLoading: false, previewError: null, applying: false, selectedEmployeeIds: [] }); loadRoster(); return; }
    if (target.dataset.hrLoadAtt !== undefined) { hrState.attendance.from = document.querySelector('[data-hr-att-from]')?.value || hrState.attendance.from; hrState.attendance.to = document.querySelector('[data-hr-att-to]')?.value || hrState.attendance.to; hrState.attendance.status = document.querySelector('[data-hr-att-status]')?.value || ''; hrState.attendance.loading = false; hrState.attendance.error = null; hrState.attendance.data = null; hrState.attendance.explanation = null; loadAttendance(); return; }
    if (target.dataset.hrLoadReport !== undefined) { hrState.reports.month = document.querySelector('[data-hr-report-month]')?.value || hrState.reports.month; Object.assign(hrState.reports, { loading: false, data: null, error: null }); loadReport(); return; }

    if (target.dataset.hrLoadOt !== undefined) { hrState.overtime.from = document.querySelector('[data-hr-ot-from]')?.value || hrState.overtime.from; hrState.overtime.to = document.querySelector('[data-hr-ot-to]')?.value || hrState.overtime.to; Object.assign(hrState.overtime, { data: null, error: null, loading: false, candidates: null, candidatesError: null, candidatesLoading: false }); loadOvertime(); loadOvertimeCandidates(); return; }
    if (target.dataset.hrLoadQuotas !== undefined) { const y = document.querySelector('[data-hr-quota-year]')?.value; if (y) hrState.leaveQuotas.year = Number(y); Object.assign(hrState.leaveQuotas, { data: null, error: null, loading: false }); loadLeaveQuotas(); return; }
    if (target.dataset.hrLoadSwaps !== undefined) { hrState.shiftSwaps.from = document.querySelector('[data-hr-swap-from]')?.value || hrState.shiftSwaps.from; hrState.shiftSwaps.to = document.querySelector('[data-hr-swap-to]')?.value || hrState.shiftSwaps.to; Object.assign(hrState.shiftSwaps, { data: null, error: null, loading: false }); loadShiftSwaps(); return; }

    if (target.dataset.hrApproveOt) { hrFetch(`/overtime/${target.dataset.hrApproveOt}`, { method: 'PATCH', body: JSON.stringify({ status: 'approved' }) }).then(() => { Object.assign(hrState.overtime, { data: null, error: null, loading: false, candidates: null, candidatesError: null, candidatesLoading: false }); Object.assign(hrState.approvals, { data: null, error: null, loading: false }); loadOvertime(); loadOvertimeCandidates(); if (state.screen === 'hr-approvals') loadApprovals(); showToast('Overtime approved.'); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrRejectOt) { hrFetch(`/overtime/${target.dataset.hrRejectOt}`, { method: 'PATCH', body: JSON.stringify({ status: 'rejected' }) }).then(() => { Object.assign(hrState.overtime, { data: null, error: null, loading: false, candidates: null, candidatesError: null, candidatesLoading: false }); Object.assign(hrState.approvals, { data: null, error: null, loading: false }); loadOvertime(); loadOvertimeCandidates(); if (state.screen === 'hr-approvals') loadApprovals(); showToast('Overtime rejected.'); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrApproveSwap) { hrFetch(`/shift-swaps/${target.dataset.hrApproveSwap}`, { method: 'PATCH', body: JSON.stringify({ status: 'approved' }) }).then(() => { Object.assign(hrState.shiftSwaps, { data: null, error: null, loading: false }); Object.assign(hrState.roster, { data: null, error: null, loading: false }); loadShiftSwaps(); showToast('Shift swap approved and applied to the roster.'); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrRejectSwap) { hrFetch(`/shift-swaps/${target.dataset.hrRejectSwap}`, { method: 'PATCH', body: JSON.stringify({ status: 'rejected' }) }).then(() => { Object.assign(hrState.shiftSwaps, { data: null, error: null, loading: false }); loadShiftSwaps(); showToast('Shift swap rejected.'); }).catch(err => showToast(err.message, 'error')); return; }

    if (target.dataset.hrOpenPeriod) { hrState.payroll.editingSlip = null; loadPayrollDetail(target.dataset.hrOpenPeriod); return; }
    if (target.dataset.hrReviewCompensation) {
      const change = (hrState.payroll.compensationQueue?.items || []).find(item => String(item.id) === String(target.dataset.hrReviewCompensation));
      if (change) { hrState.payroll.compensationDecision = { ...change, action: target.dataset.decision === 'rejected' ? 'rejected' : 'approved' }; renderHrPortal(); }
      return;
    }
    if (target.dataset.hrPayrollBack !== undefined) { Object.assign(hrState.payroll, { detail: null, detailId: null, detailLoading: false, editingSlip: null }); hrState.payroll.detailLoadingToken = (hrState.payroll.detailLoadingToken || 0) + 1; renderHrPortal(); return; }
    if (target.dataset.hrComputePayroll) { hrFetch(`/payroll/${target.dataset.hrComputePayroll}/compute`, { method: 'POST' }).then(body => { hrState.payroll.editingSlip = null; loadPayrollDetail(target.dataset.hrComputePayroll); showToast(`${body.count || 0} payslip${body.count === 1 ? '' : 's'} computed for review.`); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrFinalizePayroll) { if (!confirm('Finalize this payroll period? Payslips plus attendance-source changes for this month will be protected. Later financial corrections must be documented in a new draft period.')) return; hrFetch(`/payroll/${target.dataset.hrFinalizePayroll}`, { method: 'PATCH', body: JSON.stringify({ status: 'finalized' }) }).then(() => { hrState.payroll.data = null; hrState.payroll.editingSlip = null; loadPayrollDetail(target.dataset.hrFinalizePayroll); showToast('Payroll finalized. Payslips and attendance sources for this month are now protected.'); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrEditSlip) { const slip = (hrState.payroll.detail?.slips || []).find(item => String(item.id) === String(target.dataset.hrEditSlip)); if (slip) { hrState.payroll.editingSlip = slip; renderHrPortal(); } return; }

    if (target.dataset.hrEditQuota) { const quota = (hrState.leaveQuotas.data || []).find(item => String(item.id) === String(target.dataset.hrEditQuota)); if (quota) { Object.assign(hrState.leaveQuotas, { drawerOpen: true, editor: quota }); renderHrPortal(); } return; }

    if (target.dataset.hrAction === 'load-employee-profile') {
      if (hrState.employeeProfile.employeeId) loadEmployeeProfile(hrState.employeeProfile.employeeId);
      return;
    }
    if (target.dataset.hrAction === 'refresh-onboarding') {
      Object.assign(hrState.onboarding, { data: null, error: null, loading: false });
      loadOnboarding();
      return;
    }
    if (target.dataset.hrAction === 'refresh-offboarding') {
      Object.assign(hrState.offboarding, { data: null, error: null, loading: false });
      loadOffboarding();
      return;
    }
    if (target.dataset.hrAction === 'refresh-audit') {
      Object.assign(hrState.audit, { data: null, error: null, loading: false });
      loadAudit();
      return;
    }
    if (target.dataset.hrAction === 'refresh-compliance') {
      Object.assign(hrState.compliance, { data: null, error: null, loading: false });
      loadCompliance();
      return;
    }
    if (target.dataset.hrAction === 'refresh-assets') {
      Object.assign(hrState.assets, { data: null, error: null, loading: false });
      loadAssets();
      return;
    }
    if (target.dataset.hrAction === 'add-asset') {
      Object.assign(hrState.assets, { assetDrawerOpen: true, assignmentDrawerOpen: false, resolutionDrawerOpen: false, selectedAsset: null, selectedAssignment: null });
      renderHrPortal();
      return;
    }
    if (target.dataset.hrAction === 'assign-asset') {
      const asset = (hrState.assets.data?.data || []).find(item => String(item.id) === String(target.dataset.id || ''));
      if (asset?.status === 'Available') {
        Object.assign(hrState.assets, { assignmentDrawerOpen: true, resolutionDrawerOpen: false, selectedAsset: asset, selectedAssignment: null });
        renderHrPortal();
      }
      return;
    }
    if (target.dataset.hrAction === 'resolve-asset-assignment') {
      const assignment = (hrState.assets.data?.assignments || []).find(item => String(item.id) === String(target.dataset.id || ''));
      if (assignment?.status === 'Assigned') {
        Object.assign(hrState.assets, { resolutionDrawerOpen: true, assignmentDrawerOpen: false, selectedAssignment: assignment, selectedAsset: null });
        renderHrPortal();
      }
      return;
    }
    if (target.dataset.hrAction === 'add-employee') { Object.assign(hrState.employees, { drawerOpen: true, editor: null }); loadShifts(); loadCrmDirectory(); renderHrPortal(); return; }
    if (['schedule-job-history', 'schedule-pin-history', 'separate-employee', 'rehire-employee', 'propose-compensation'].includes(target.dataset.hrAction)) {
      const employee = (hrState.employees.data || []).find(item => String(item.id) === String(target.dataset.id || '')) || (String(hrState.employeeProfile.data?.employee?.id || '') === String(target.dataset.id || '') ? hrState.employeeProfile.data.employee : null);
      const modes = { 'schedule-job-history': 'job', 'schedule-pin-history': 'pin', 'separate-employee': 'separate', 'rehire-employee': 'rehire', 'propose-compensation': 'compensation' };
      if (employee) {
        Object.assign(hrState.employeeLifecycle, { open: true, employee, mode: modes[target.dataset.hrAction] });
        Object.assign(hrState.employees, { drawerOpen: false, editor: null });
        Object.assign(hrState.employeeProfile, { open: false, loading: false, error: null, data: null, employeeId: null });
        loadShifts();
        renderHrPortal();
      }
      return;
    }
    if (target.dataset.hrAction === 'edit-employee' && target.classList.contains('hr-directory-primary')) { loadEmployeeProfile(target.dataset.id); return; }
    if (target.dataset.hrAction === 'edit-employee' && target.closest('#hr-employee-profile-drawer')) Object.assign(hrState.employeeProfile, { open: false, loading: false, error: null, data: null, employeeId: null });
    if (target.dataset.hrAction === 'edit-employee') { const employee = (hrState.employees.data || []).find(item => String(item.id) === String(target.dataset.id || '')); if (employee) { Object.assign(hrState.employees, { drawerOpen: true, editor: employee }); loadShifts(); loadCrmDirectory(); renderHrPortal(); } return; }
    if (target.dataset.hrAction === 'add-correction') {
      Object.assign(hrState.corrections, { drawerOpen: true, draft: { employeeId: target.dataset.employeeId || '', workDate: target.dataset.date || today(), key: target.dataset.key || '' } });
      if (!hrState.employees.data) loadEmployeesQuiet();
      renderHrPortal();
      return;
    }
    if (target.dataset.hrAction === 'add-leave') { hrState.leave.drawerOpen = true; if (!hrState.employees.data) loadEmployeesQuiet(); renderHrPortal(); return; }
    if (target.dataset.hrAction === 'add-holiday') { hrState.holidays.drawerOpen = true; renderHrPortal(); return; }
    if (target.dataset.hrAction === 'add-overtime') { hrState.overtime.drawerOpen = true; if (!hrState.employees.data) loadEmployeesQuiet(); renderHrPortal(); return; }
    if (target.dataset.hrAction === 'refresh-devices') { Object.assign(hrState.devices, { data: null, error: null, loading: false }); loadDevices(); return; }
    if (target.dataset.hrAction === 'add-device') { hrState.devices.drawerOpen = true; renderHrPortal(); return; }
    if (target.dataset.hrAction === 'link-unmatched-pin') {
      Object.assign(hrState.employees, { drawerOpen: true, editor: { full_name: target.dataset.name || '', device_pin: target.dataset.pin || '' } });
      if (!hrState.employees.data) loadEmployeesQuiet();
      loadCrmDirectory();
      return;
    }
    if (target.dataset.hrAction === 'reload-payroll') { Object.assign(hrState.payroll, { data: null, error: null, loading: false, compensationQueue: null, compensationError: null, compensationLoading: false }); loadPayrollPeriods(); loadCompensationQueue(); return; }
    if (target.dataset.hrAction === 'propose-compensation-payroll') {
      if (!hrState.payroll.compensationQueue) { loadCompensationQueue(); showToast('Loading the active employee directory.'); return; }
      hrState.payroll.compensationProposal = {};
      renderHrPortal();
      return;
    }
    if (target.dataset.hrAction === 'add-quota') { Object.assign(hrState.leaveQuotas, { drawerOpen: true, editor: null }); if (!hrState.employees.data) loadEmployeesQuiet(); renderHrPortal(); return; }
    if (target.dataset.hrAction === 'add-swap') { hrState.shiftSwaps.drawerOpen = true; if (!hrState.employees.data) loadEmployeesQuiet(); renderHrPortal(); return; }
    if (target.dataset.hrAction === 'add-period') { hrState.payroll.periodDrawerOpen = true; renderHrPortal(); return; }
    if (target.dataset.hrAction === 'add-compliance') { Object.assign(hrState.compliance, { drawerOpen: true, editor: null }); renderHrPortal(); return; }
    if (target.dataset.hrAction === 'edit-compliance') { const record = (hrState.compliance.data?.data || []).find(item => String(item.id) === String(target.dataset.id || '')); if (record) { Object.assign(hrState.compliance, { drawerOpen: true, editor: record }); renderHrPortal(); } return; }

    if (target.dataset.hrApproveLeave) { hrFetch(`/leaves/${target.dataset.hrApproveLeave}`, { method: 'PATCH', body: JSON.stringify({ status: 'Approved' }) }).then(() => { Object.assign(hrState.leave, { data: null, error: null, loading: false }); Object.assign(hrState.leaveQuotas, { data: null, error: null, loading: false }); Object.assign(hrState.approvals, { data: null, error: null, loading: false }); loadLeave(); if (state.screen === 'hr-approvals') loadApprovals(); showToast('Leave approved.'); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrRejectLeave) { hrFetch(`/leaves/${target.dataset.hrRejectLeave}`, { method: 'PATCH', body: JSON.stringify({ status: 'Rejected' }) }).then(() => { Object.assign(hrState.leave, { data: null, error: null, loading: false }); Object.assign(hrState.leaveQuotas, { data: null, error: null, loading: false }); Object.assign(hrState.approvals, { data: null, error: null, loading: false }); loadLeave(); if (state.screen === 'hr-approvals') loadApprovals(); showToast('Leave rejected.'); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrDeleteHoliday) { hrFetch(`/holidays/${target.dataset.hrDeleteHoliday}`, { method: 'DELETE' }).then(() => { Object.assign(hrState.holidays, { data: null, error: null, loading: false }); loadHolidays(); showToast('Holiday removed.'); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrApproveDevice) { hrFetch(`/devices/${target.dataset.hrApproveDevice}`, { method: 'PATCH', body: JSON.stringify({ status: 'Active' }) }).then(() => { Object.assign(hrState.devices, { loading: false, data: null, error: null }); Object.assign(hrState.approvals, { data: null, error: null, loading: false }); loadDevices(); if (state.screen === 'hr-approvals') loadApprovals(); showToast('Terminal approved for attendance data.'); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrToggleDevice) { const newStatus = target.dataset.status === 'Active' ? 'Disabled' : 'Active'; hrFetch(`/devices/${target.dataset.hrToggleDevice}`, { method: 'PATCH', body: JSON.stringify({ status: newStatus }) }).then(() => { Object.assign(hrState.devices, { loading: false, data: null, error: null }); loadDevices(); showToast(newStatus === 'Active' ? 'Terminal enabled.' : 'Terminal disabled.'); }).catch(err => showToast(err.message, 'error')); return; }
  }, true);

  document.addEventListener('change', function (evt) {
    if (!currentHrScope() || !HR_SCREENS.includes(state.screen) || !window.canAccess(state.screen)) return;
    if (evt.target.matches('[data-hr-overview-date]')) { hrState.overview.date = evt.target.value; hrState.overview.data = null; hrState.overview.error = null; hrState.overview.loading = false; loadOverview(); }
    if (evt.target.matches('[data-hr-att-status]')) { hrState.attendance.status = evt.target.value; }
    if (evt.target.matches('[data-hr-employee-search]')) { hrState.employees.search = evt.target.value; renderHrPortal(); }
    if (evt.target.matches('[data-hr-employee-department]')) { hrState.employees.department = evt.target.value; renderHrPortal(); }
    if (evt.target.matches('[data-hr-employee-status]')) { hrState.employees.status = evt.target.value; renderHrPortal(); }
    if (evt.target.matches('[data-hr-roster-employee-filter]')) { hrState.roster.employeeFilter = evt.target.value; renderHrPortal(); }
    if (evt.target.matches('[data-hr-roster-department-filter]')) { hrState.roster.departmentFilter = evt.target.value; renderHrPortal(); }
    if (evt.target.matches('[data-hr-roster-shift-filter]')) { hrState.roster.shiftFilter = evt.target.value; renderHrPortal(); }
    if (evt.target.matches('[data-hr-roster-select-row]')) {
      const employeeId = String(evt.target.dataset.employeeId || '');
      const selected = new Set((hrState.roster.selectedEmployeeIds || []).map(String));
      if (evt.target.checked) selected.add(employeeId); else selected.delete(employeeId);
      hrState.roster.selectedEmployeeIds = Array.from(selected);
      renderHrPortal();
    }
    if (evt.target.matches('[data-hr-roster-select-all]')) {
      const employeeIds = String(evt.target.dataset.employeeIds || '').split(',').filter(Boolean).map(String);
      const selected = new Set((hrState.roster.selectedEmployeeIds || []).map(String));
      employeeIds.forEach(employeeId => { if (evt.target.checked) selected.add(employeeId); else selected.delete(employeeId); });
      hrState.roster.selectedEmployeeIds = Array.from(selected);
      renderHrPortal();
    }
  }, true);

  document.addEventListener('input', function (evt) {
    if (evt.target.matches('[data-hr-roster-employee-filter]')) hrState.roster.employeeFilter = evt.target.value;
  }, true);

  document.addEventListener('submit', function (evt) {
    if (!currentHrScope() || !HR_SCREENS.includes(state.screen) || !window.canAccess(state.screen)) return;
    const form = evt.target;

    if (form.dataset.hrRosterPlanForm !== undefined) {
      evt.preventDefault();
      const draft = hrState.roster.draft;
      if (!draft || hrState.roster.previewLoading) return;
      const values = Object.fromEntries(new FormData(form));
      const note = String(values.note || '').trim();
      const entries = (draft.entries || []).map(entry => ({ ...entry, assignment: String(values.assignment || 'default'), note: note || null }));
      if (!entries.length) { showToast('Choose a planning cell or selected employees again before previewing.', 'error'); return; }
      if (entries.length > 1 && note.length < 8) { showToast('A bulk roster change needs a reason of at least 8 characters.', 'error'); return; }
      const request = { entries, note: note || null };
      Object.assign(hrState.roster, { previewLoading: true, previewError: null });
      renderHrPortal();
      hrFetch('/roster/preview', { method: 'POST', body: JSON.stringify(request) }).then(result => {
        Object.assign(hrState.roster, { draft: null, preview: { kind: 'entries', request, result }, previewLoading: false, previewError: null });
        renderHrPortal();
      }).catch(err => {
        Object.assign(hrState.roster, { previewLoading: false, previewError: err.message || 'The roster preview could not be created.' });
        renderHrPortal();
        showToast(hrState.roster.previewError, 'error');
      });
      return;
    }

    if (form.dataset.hrRosterCopyForm !== undefined) {
      evt.preventDefault();
      const draft = hrState.roster.draft;
      if (!draft || hrState.roster.previewLoading) return;
      const values = Object.fromEntries(new FormData(form));
      const note = String(values.note || '').trim();
      if (note.length < 8) { showToast('A copied weekly plan needs a reason of at least 8 characters.', 'error'); return; }
      const request = {
        source_from: values.source_from || draft.sourceFrom,
        target_from: values.target_from || draft.targetFrom,
        mode: 'preview',
        note,
        ...(draft.employeeIds?.length ? { employee_ids: draft.employeeIds } : {})
      };
      Object.assign(hrState.roster, { previewLoading: true, previewError: null });
      renderHrPortal();
      hrFetch('/roster/copy-week', { method: 'POST', body: JSON.stringify(request) }).then(result => {
        Object.assign(hrState.roster, { draft: null, preview: { kind: 'copy', request, result }, previewLoading: false, previewError: null });
        renderHrPortal();
      }).catch(err => {
        Object.assign(hrState.roster, { previewLoading: false, previewError: err.message || 'The copied-week preview could not be created.' });
        renderHrPortal();
        showToast(hrState.roster.previewError, 'error');
      });
      return;
    }

    if (form.dataset.hrRosterConfirmForm !== undefined) {
      evt.preventDefault();
      const preview = hrState.roster.preview;
      if (!preview || hrState.roster.applying) return;
      const values = Object.fromEntries(new FormData(form));
      const result = rosterData(preview.result);
      const conflicts = Array.isArray(result.conflicts) ? result.conflicts : [];
      const acknowledgeConflicts = values.acknowledge_conflicts === 'true';
      if ((result.requires_acknowledgement || conflicts.length) && !acknowledgeConflicts) { showToast('Acknowledge the protected planning impact before applying this roster.', 'error'); return; }
      if (preview.kind === 'copy' && !result.copy_plan_token) { showToast('This copy preview is no longer valid. Preview it again before applying.', 'error'); return; }
      const request = preview.kind === 'copy'
        ? { ...preview.request, mode: 'apply', acknowledge_conflicts: acknowledgeConflicts, copy_plan_token: result.copy_plan_token }
        : { ...preview.request, acknowledge_conflicts: acknowledgeConflicts };
      Object.assign(hrState.roster, { applying: true, previewError: null });
      renderHrPortal();
      const save = preview.kind === 'copy'
        ? hrFetch('/roster/copy-week', { method: 'POST', body: JSON.stringify(request) })
        : hrFetch('/roster', { method: 'PUT', body: JSON.stringify(request) });
      save.then(() => {
        Object.assign(hrState.roster, { data: null, error: null, loading: false, draft: null, preview: null, previewLoading: false, previewError: null, applying: false, selectedEmployeeIds: [] });
        loadRoster();
        showToast(preview.kind === 'copy' ? 'Previous week copied into the planned roster.' : 'Planned roster changes applied.');
      }).catch(err => {
        const message = err.message || 'The roster plan could not be applied.';
        if (hrState.roster.preview) hrState.roster.preview.error = message;
        Object.assign(hrState.roster, { applying: false, previewError: message });
        renderHrPortal();
        showToast(message, 'error');
      });
      return;
    }

    if (form.dataset.hrEmployeeForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const id = data.id; delete data.id;
      if (data.weekly_off_days) data.weekly_off_days = [0];
      const promise = id ? hrFetch(`/employees/${id}`, { method: 'PATCH', body: JSON.stringify(data) }) : hrFetch('/employees', { method: 'POST', body: JSON.stringify(data) });
      promise.then(() => { Object.assign(hrState.employees, { data: null, error: null, drawerOpen: false, editor: null }); Object.assign(hrState.crmDirectory, { data: null, error: null, loading: false }); Object.assign(hrState.employeeProfile, { open: false, loading: false, error: null, data: null, employeeId: null }); Object.assign(hrState.onboarding, { data: null, error: null, loading: false }); loadEmployees(); showToast('Employee saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrLifecycleForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const employeeId = data.employee_id;
      const mode = form.dataset.mode;
      delete data.employee_id;
      if (data.clear_pin) data.device_pin = null;
      delete data.clear_pin;
      let path = '';
      let payload = data;
      if (mode === 'job') path = `/employees/${encodeURIComponent(employeeId)}/job-history`;
      if (mode === 'pin') path = `/employees/${encodeURIComponent(employeeId)}/pin-history`;
      if (mode === 'separate') { path = `/employees/${encodeURIComponent(employeeId)}/employment`; payload = { action: 'separate', ...data }; }
      if (mode === 'rehire') { path = `/employees/${encodeURIComponent(employeeId)}/employment`; payload = { action: 'rehire', ...data }; }
      if (mode === 'compensation') { path = `/employees/${encodeURIComponent(employeeId)}/compensation`; payload = { ...data, monthly_basic_salary: Number(data.monthly_basic_salary) }; }
      if (!path) { showToast('This employment action is unavailable.', 'error'); return; }
      hrFetch(path, { method: 'POST', body: JSON.stringify(payload) }).then(() => {
        Object.assign(hrState.employeeLifecycle, { open: false, employee: null, mode: null });
        Object.assign(hrState.employees, { data: null, error: null, drawerOpen: false, editor: null });
        Object.assign(hrState.employeeProfile, { open: false, loading: false, error: null, data: null, employeeId: null });
        Object.assign(hrState.onboarding, { data: null, error: null, loading: false });
        Object.assign(hrState.offboarding, { data: null, error: null, loading: false });
        Object.assign(hrState.payroll, { compensationQueue: null, compensationError: null, compensationLoading: false });
        loadEmployees();
        if (state.screen === 'hr-payroll') loadCompensationQueue();
        const messages = { job: 'Dated role or shift change scheduled.', pin: 'Dated device PIN change scheduled.', separate: 'Employment episode ended.', rehire: 'New employment episode started.', compensation: 'Salary proposal sent for Payroll review.' };
        showToast(messages[mode] || 'Employment history updated.');
      }).catch(err => showToast(err.message, 'error'));
      return;
    }

    if (form.dataset.hrCompensationDecisionForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const changeId = data.change_id;
      delete data.change_id;
      hrFetch(`/payroll/compensation-changes/${encodeURIComponent(changeId)}`, { method: 'PATCH', body: JSON.stringify(data) }).then(() => {
        Object.assign(hrState.payroll, { compensationDecision: null, compensationQueue: null, compensationError: null, compensationLoading: false });
        loadCompensationQueue();
        showToast(data.approval_status === 'approved' ? 'Salary proposal approved.' : 'Salary proposal rejected.');
      }).catch(err => showToast(err.message, 'error'));
      return;
    }

    if (form.dataset.hrCompensationProposalForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const employeeId = data.employee_id;
      delete data.employee_id;
      data.monthly_basic_salary = Number(data.monthly_basic_salary);
      hrFetch(`/employees/${encodeURIComponent(employeeId)}/compensation`, { method: 'POST', body: JSON.stringify(data) }).then(() => {
        Object.assign(hrState.payroll, { compensationProposal: null, compensationQueue: null, compensationError: null, compensationLoading: false });
        loadCompensationQueue();
        showToast('Salary proposal sent for a second Payroll review.');
      }).catch(err => showToast(err.message, 'error'));
      return;
    }

    if (form.dataset.hrAttendanceAdjustmentForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (!data.check_in && !data.check_out) { showToast('Enter the requested check-in or check-out time.', 'error'); return; }
      const payload = { employee_id: data.employee_id, work_date: data.work_date, check_in: data.check_in || null, check_out: data.check_out || null, reason: data.reason };
      if (data.evidence_reference) payload.evidence_reference = data.evidence_reference;
      hrFetch('/attendance-adjustments', { method: 'POST', body: JSON.stringify(payload) }).then(() => {
        Object.assign(hrState.corrections, { adjustmentDrawerOpen: false, adjustmentDraft: null });
        hrState.attendance.explanation = null;
        showToast('Payroll adjustment request sent for review.');
        renderHrPortal();
      }).catch(err => showToast(err.message, 'error'));
      return;
    }

    if (form.dataset.hrCorrectionForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const checkInAction = data.check_in_action || (data.check_in ? 'set' : 'unchanged');
      const checkOutAction = data.check_out_action || (data.check_out ? 'set' : 'unchanged');
      if (!['set', 'unchanged', 'clear'].includes(checkInAction) || !['set', 'unchanged', 'clear'].includes(checkOutAction)) { showToast('Choose a valid action for each correction field.', 'error'); return; }
      if (checkInAction === 'set' && !data.check_in) { showToast('Enter a check-in time before setting it.', 'error'); return; }
      if (checkOutAction === 'set' && !data.check_out) { showToast('Enter a check-out time before setting it.', 'error'); return; }
      if (checkInAction === 'unchanged' && checkOutAction === 'unchanged') { showToast('Set or clear at least one attendance field.', 'error'); return; }
      const payload = { employee_id: data.employee_id, work_date: data.work_date, check_in: checkInAction === 'set' ? data.check_in : null, check_out: checkOutAction === 'set' ? data.check_out : null, check_in_action: checkInAction, check_out_action: checkOutAction, reason: data.reason };
      hrFetch('/corrections', { method: 'POST', body: JSON.stringify(payload) }).then(() => { Object.assign(hrState.corrections, { data: null, error: null, loading: false, drawerOpen: false, draft: null }); loadCorrections(); if (hrState.attendance.data) { hrState.attendance.data = null; loadAttendance(); } showToast('Correction saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrLeaveForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      hrFetch('/leaves', { method: 'POST', body: JSON.stringify(data) }).then(() => { Object.assign(hrState.leave, { data: null, error: null, loading: false, drawerOpen: false }); Object.assign(hrState.approvals, { data: null, error: null, loading: false }); loadLeave(); showToast('Leave submitted for review.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrLeaveControlForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const cancelling = form.dataset.mode === 'cancel';
      const payload = cancelling
        ? { status: 'Cancelled', cancellation_reason: data.reason }
        : { status: 'Approved', override_reason: data.reason };
      hrFetch(`/leaves/${encodeURIComponent(data.leave_id)}`, { method: 'PATCH', body: JSON.stringify(payload) }).then(() => {
        Object.assign(hrState.leave, { data: null, error: null, loading: false, override: null });
        Object.assign(hrState.leaveQuotas, { data: null, error: null, loading: false });
        Object.assign(hrState.approvals, { data: null, error: null, loading: false });
        if (hrState.attendance.data) Object.assign(hrState.attendance, { data: null, error: null, loading: false, explanation: null });
        loadLeave();
        if (hrState.attendance.data === null && state.screen === 'hr-attendance') loadAttendance();
        if (state.screen === 'hr-approvals') loadApprovals();
        showToast(cancelling ? 'Leave request cancelled.' : 'Leave override recorded.');
      }).catch(err => showToast(err.message, 'error'));
      return;
    }

    if (form.dataset.hrHolidayForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      hrFetch('/holidays', { method: 'POST', body: JSON.stringify(data) }).then(() => { Object.assign(hrState.holidays, { data: null, error: null, loading: false, drawerOpen: false }); loadHolidays(); showToast('Holiday saved to the company calendar.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrDeviceForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      data.status = 'Pending';
      hrFetch('/devices', { method: 'POST', body: JSON.stringify(data) }).then(() => { Object.assign(hrState.devices, { data: null, error: null, loading: false, drawerOpen: false }); Object.assign(hrState.approvals, { data: null, error: null, loading: false }); loadDevices(); showToast('Terminal added to the approval queue.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrOvertimeForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      data.overtime_minutes = Number(data.overtime_minutes);
      data.rate_multiplier = Number(data.rate_multiplier);
      hrFetch('/overtime', { method: 'POST', body: JSON.stringify(data) }).then(() => { Object.assign(hrState.overtime, { data: null, error: null, loading: false, drawerOpen: false }); Object.assign(hrState.approvals, { data: null, error: null, loading: false }); loadOvertime(); showToast('Overtime submitted for approval.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrQuotaForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const id = data.id; delete data.id;
      data.quota_days = Number(data.quota_days);
      data.carried_days = Number(data.carried_days || 0);
      if (!id) data.year = Number(data.year);
      if (id) { delete data.employee_id; delete data.leave_type; delete data.year; }
      const promise = id ? hrFetch(`/leave-quotas/${id}`, { method: 'PATCH', body: JSON.stringify(data) }) : hrFetch('/leave-quotas', { method: 'POST', body: JSON.stringify(data) });
      promise.then(() => { Object.assign(hrState.leaveQuotas, { data: null, error: null, loading: false, drawerOpen: false, editor: null }); Object.assign(hrState.onboarding, { data: null, error: null, loading: false }); loadLeaveQuotas(); showToast('Leave quota saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrSwapForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      hrFetch('/shift-swaps', { method: 'POST', body: JSON.stringify(data) }).then(() => { Object.assign(hrState.shiftSwaps, { data: null, error: null, loading: false, drawerOpen: false }); loadShiftSwaps(); showToast('Shift swap submitted for approval.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrPeriodForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const [year, month] = (data.period_month_year || '').split('-');
      hrFetch('/payroll', { method: 'POST', body: JSON.stringify({ period_year: Number(year), period_month: Number(month) }) }).then(body => { Object.assign(hrState.payroll, { data: null, error: null, loading: false, periodDrawerOpen: false }); loadPayrollPeriods(); showToast('Draft payroll period created.'); if (body.data?.id) loadPayrollDetail(body.data.id); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrPayslipForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const periodId = data.period_id;
      const slipId = data.slip_id;
      delete data.period_id;
      delete data.slip_id;
      data.tax_deduction = Number(data.tax_deduction || 0);
      data.other_deductions = Number(data.other_deductions || 0);
      data.leave_encashment = Number(data.leave_encashment || 0);
      hrFetch(`/payroll/${periodId}/${slipId}`, { method: 'PATCH', body: JSON.stringify(data) }).then(() => { hrState.payroll.editingSlip = null; loadPayrollDetail(periodId); showToast('Draft payslip adjustment saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrAssetForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      hrFetch('/assets', { method: 'POST', body: JSON.stringify(data) }).then(() => {
        Object.assign(hrState.assets, { data: null, error: null, loading: false, assetDrawerOpen: false });
        Object.assign(hrState.offboarding, { data: null, error: null, loading: false });
        Object.assign(hrState.audit, { data: null, error: null, loading: false });
        loadAssets();
        showToast('Company asset registered.');
      }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrAssetAssignmentForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const assetId = data.asset_id;
      delete data.asset_id;
      hrFetch(`/assets/${encodeURIComponent(assetId)}/assign`, { method: 'POST', body: JSON.stringify(data) }).then(() => {
        Object.assign(hrState.assets, { data: null, error: null, loading: false, assignmentDrawerOpen: false, selectedAsset: null });
        Object.assign(hrState.offboarding, { data: null, error: null, loading: false });
        Object.assign(hrState.audit, { data: null, error: null, loading: false });
        loadAssets();
        showToast('Asset handover recorded.');
      }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrAssetResolutionForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const assignmentId = data.assignment_id;
      delete data.assignment_id;
      hrFetch(`/asset-assignments/${encodeURIComponent(assignmentId)}`, { method: 'PATCH', body: JSON.stringify(data) }).then(() => {
        Object.assign(hrState.assets, { data: null, error: null, loading: false, resolutionDrawerOpen: false, selectedAssignment: null });
        Object.assign(hrState.offboarding, { data: null, error: null, loading: false });
        Object.assign(hrState.audit, { data: null, error: null, loading: false });
        loadAssets();
        showToast('Asset handover resolved.');
      }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrComplianceForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const id = data.id; delete data.id;
      const promise = id ? hrFetch(`/compliance/${id}`, { method: 'PATCH', body: JSON.stringify(data) }) : hrFetch('/compliance', { method: 'POST', body: JSON.stringify(data) });
      promise.then(() => { Object.assign(hrState.compliance, { data: null, error: null, loading: false, drawerOpen: false, editor: null }); Object.assign(hrState.audit, { data: null, error: null, loading: false }); loadCompliance(); showToast(id ? 'Compliance record updated.' : 'Compliance record added.'); }).catch(err => showToast(err.message, 'error')); return;
    }
  }, true);

  // Boot: if the URL is an HR path, navigate to the right screen.
  (function () {
    const screen = HR_PATH_TO_SCREEN[window.location.pathname];
    // The authenticated shell has already resolved and authorized the URL.
    // Never override its unauthorized state or an account-change redirect.
    if (screen && state.ready && state.screen === screen && window.canAccess(screen)) renderHrPortal();
  })();
})();
