// HR portal module. The application shell owns routing; this module registers
// protected HR renderers and data loading against the shell's route registry.
(function () {
  'use strict';
  if (typeof state === 'undefined' || window.__hrModule) return;
  window.__hrModule = true;

  // ---------------------------------------------------------------- helpers
  const FALLBACK_HR_PATHS = { 'hr-overview': '/hr', 'hr-employees': '/hr/employees', 'hr-roster': '/hr/roster', 'hr-attendance': '/hr/attendance', 'hr-corrections': '/hr/corrections', 'hr-overtime': '/hr/overtime', 'hr-shift-swaps': '/hr/shift-swaps', 'hr-leave': '/hr/leave', 'hr-leave-quotas': '/hr/leave-quotas', 'hr-payroll': '/hr/payroll', 'hr-reports': '/hr/reports', 'hr-devices': '/hr/devices' };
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
    return `<article class="kpi-card"><div class="kpi-title">${e(title)}</div><div class="kpi-value">${e(value ?? '—')}</div>${subtitle ? `<div class="kpi-sub">${e(subtitle)}</div>` : ''}</article>`;
  }
  function statusBadge(status) {
    const map = { Present: 'completed', Late: 'follow', 'Half day': 'booking', Absent: 'overdue', 'Missing punch': 'hot', 'On duty': 'new', Leave: 'neutral', Holiday: 'neutral', Off: 'neutral', Upcoming: 'neutral', 'Not yet in': 'neutral', Active: 'completed', Inactive: 'overdue', Pending: 'hot', Disabled: 'neutral', Approved: 'completed', Rejected: 'overdue', Cancelled: 'neutral', Archived: 'neutral' };
    return `<span class="badge badge-${map[status] || 'neutral'}">${e(status)}</span>`;
  }
  function emptyState(message) { return `<div class="empty-state"><strong>${e(message)}</strong></div>`; }
  function loader() { return '<div class="empty-state"><strong>Loading…</strong></div>'; }
  function errorState(message) { return `<div class="empty-state"><strong>${e(message)}</strong><button type="button" class="btn btn-secondary btn-sm" data-hr-retry>Retry</button></div>`; }
  function today() { return new Date().toISOString().slice(0, 10); }
  function addDays(date, days) { return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10); }
  function weekdayName(date) { return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${date}T00:00:00Z`).getUTCDay()]; }

  // ---------------------------------------------------------------- state
  function createHrState() { return {
    overview: { loading: false, error: null, data: null, date: today() },
    employees: { loading: false, error: null, data: null },
    shifts: { loading: false, error: null, data: null },
    roster: { loading: false, error: null, data: null, from: addDays(today(), -new Date().getUTCDay()), to: addDays(today(), 6 - new Date().getUTCDay()) },
    attendance: { loading: false, error: null, data: null, from: today(), to: today(), employeeId: '', status: '' },
    corrections: { loading: false, error: null, data: null },
    leave: { loading: false, error: null, data: null },
    holidays: { loading: false, error: null, data: null },
    devices: { loading: false, error: null, data: null },
    reports: { loading: false, error: null, data: null, month: today().slice(0, 7) },
    overtime: { loading: false, error: null, data: null, from: addDays(today(), -30), to: today() },
    leaveQuotas: { loading: false, error: null, data: null, year: new Date().getUTCFullYear() },
    shiftSwaps: { loading: false, error: null, data: null, from: addDays(today(), -30), to: today() },
    payroll: { loading: false, error: null, data: null, detail: null, detailLoading: false }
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
  const HR_LABELS = { 'hr-overview': 'HR Overview', 'hr-employees': 'Employees', 'hr-roster': 'Roster', 'hr-attendance': 'Attendance', 'hr-corrections': 'Corrections', 'hr-leave': 'Leave', 'hr-reports': 'HR Reports', 'hr-devices': 'Devices', 'hr-overtime': 'Overtime', 'hr-leave-quotas': 'Leave Quotas', 'hr-shift-swaps': 'Shift Swaps', 'hr-payroll': 'Payroll' };
  const _origScreenLabel = window.screenLabel;
  window.screenLabel = function (id) { return HR_LABELS[id] || (_origScreenLabel ? _origScreenLabel(id) : id); };

  // ---------------------------------------------------------------- sidebar
  const HR_NAVIGATION_ITEMS = Object.freeze([
    ['hr-overview', 'HR Overview', 'home'],
    ['hr-employees', 'Employees', 'users'],
    ['hr-roster', 'Roster', 'calendar'],
    ['hr-attendance', 'Attendance', 'chart'],
    ['hr-corrections', 'Corrections', 'settings'],
    ['hr-overtime', 'Overtime', 'chart'],
    ['hr-shift-swaps', 'Shift Swaps', 'users'],
    ['hr-leave', 'Leave', 'calendar'],
    ['hr-leave-quotas', 'Leave Quotas', 'calendar'],
    ['hr-payroll', 'Payroll', 'chart'],
    ['hr-reports', 'HR Reports', 'chart'],
    ['hr-devices', 'Devices', 'settings']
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
    if (window.isDesktopSidebarCollapsed?.() && typeof window.setSidebarCollapsed === 'function') {
      isHrNavigationExpanded();
      hrNavigationOpen = true;
      window.setSidebarCollapsed(false);
    } else {
      hrNavigationOpen = !isHrNavigationExpanded();
      renderHrPortal();
    }
    document.querySelector('[data-hr-nav-toggle]')?.focus?.();
  }
  const _origRenderSidebarNavigation = window.renderSidebarNavigation;
  window.renderSidebarNavigation = function () {
    const main = _origRenderSidebarNavigation ? _origRenderSidebarNavigation() : '';
    if (state.role !== 'HR') return main;
    const permittedItems = HR_NAVIGATION_ITEMS.filter(([id]) => window.canAccess(id));
    if (!permittedItems.length) return main;
    const ico = id => window.AureumUI?.icon ? AureumUI.icon(id) : '';
    const active = permittedItems.some(([id]) => id === state.screen);
    const expanded = isHrNavigationExpanded() && !window.isDesktopSidebarCollapsed?.();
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
    const hdr = `<div class="page-header"><div><h1>HR Overview</h1><p class="page-subtitle">Today's attendance summary and device status</p></div><div class="header-actions"><input type="date" value="${e(date)}" data-hr-overview-date style="border:1px solid var(--line);padding:6px 12px;border-radius:6px;font:inherit" /></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Select a date to view the overview.');
    const s = data.summary || {};
    const present = n(s.present); const late = n(s.late); const absent = n(s.absent); const leave = n(s.leave);
    const rows = data.rows || [];
    return hdr + `<section class="grid grid-4">${kpi('Present', present, `${late} late`)}${kpi('Absent', absent, 'today')}${kpi('On Leave', leave, 'approved')}${kpi('Devices', (data.devices?.online || 0) + ' online', (data.devices?.pending || 0) + ' pending')}</section><section class="grid grid-2" style="margin-top:16px"><div class="card card-pad"><div class="section-title"><div><h3>Today's Punches</h3><p>${(data.recent_punches || []).length} recent</p></div></div>${(data.recent_punches || []).length ? `<div class="table-wrap"><table><thead><tr><th>Time</th><th>Employee</th><th>PIN</th></tr></thead><tbody>${(data.recent_punches || []).slice(0, 10).map(punch => `<tr><td>${e(punch.local_time || '')}</td><td>${e(punch.employee_name || punch.device_pin)}</td><td>${e(punch.device_pin)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('No punches yet today.')}</div><div class="card card-pad"><div class="section-title"><div><h3>Attendance</h3><p>${rows.length} records</p></div><button class="section-link" data-screen="hr-attendance">View all</button></div>${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Employee</th><th>In</th><th>Out</th><th>Status</th></tr></thead><tbody>${rows.slice(0, 8).map(row => `<tr><td>${e(row.employee_name)}</td><td>${e(row.check_in_local || '—')}</td><td>${e(row.check_out_local || '—')}</td><td>${statusBadge(row.status)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('No attendance records.')}</div></section>`;
  }

  function renderHrEmployees() {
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

  function renderHrRoster() {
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

  function renderHrAttendance() {
    const { loading, error, data, from, to, employeeId, status } = hrState.attendance;
    const hdr = `<div class="page-header"><div><h1>Attendance</h1><p class="page-subtitle">Daily punch records and computed status</p></div><div class="header-actions"><input type="date" value="${e(from)}" data-hr-att-from /><span style="padding:0 6px">–</span><input type="date" value="${e(to)}" data-hr-att-to /><select data-hr-att-status><option value="">All statuses</option>${['Present','Late','Half day','Absent','Missing punch','On duty','Not yet in','Leave','Holiday','Off'].map(s => `<option ${status === s ? 'selected' : ''}>${s}</option>`).join('')}</select><button class="btn btn-secondary" data-hr-load-att>Load</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Click Load to view attendance.');
    const rows = data.data || [];
    const s = data.summary || {};
    return hdr + `<section class="grid grid-4">${kpi('Present', n(s.present), `${n(s.late)} late`)}${kpi('Absent', n(s.absent))}${kpi('Missing punch', n(s.missing_punch))}${kpi('Late minutes', n(s.late_minutes))}</section><section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Date</th><th>Employee</th><th>Shift</th><th>Check-in</th><th>Check-out</th><th>Worked</th><th>Late min</th><th>Status</th><th></th></tr></thead><tbody>${rows.length ? rows.map(row => `<tr><td>${e(row.work_date)}</td><td>${e(row.employee_name)}</td><td>${e(row.shift_name || '—')}</td><td>${e(row.check_in_local || '—')}${row.corrected ? ' ✎' : ''}</td><td>${e(row.check_out_local || '—')}</td><td>${row.worked_minutes ? Math.round(row.worked_minutes / 6) / 10 + 'h' : '—'}</td><td>${row.late_minutes || '—'}</td><td>${statusBadge(row.status)}</td><td><button class="btn btn-secondary btn-sm" data-hr-action="add-correction" data-employee-id="${e(row.employee_id)}" data-date="${e(row.work_date)}">Correct</button></td></tr>`).join('') : `<tr><td colspan="9">${emptyState('No records for this range.')}</td></tr>`}</tbody></table></div></section>${renderCorrectionDrawer()}`;
  }

  function renderCorrectionDrawer(empId = '', date = '') {
    return `<div class="drawer-backdrop" id="hr-correction-drawer" hidden><aside class="drawer"><div class="drawer-header"><h3>Add Attendance Correction</h3><button data-hr-close-drawer>✕</button></div><form data-hr-correction-form><input type="hidden" name="employee_id" value="${e(empId)}" /><input type="hidden" name="work_date" value="${e(date)}" /><div class="form-field"><label>Date *</label><input name="work_date_display" type="date" value="${e(date)}" /></div><div class="form-grid"><div class="form-field"><label>Check-in time</label><input name="check_in" type="time" /></div><div class="form-field"><label>Check-out time</label><input name="check_out" type="time" /></div></div><div class="form-field"><label>Reason *</label><textarea name="reason" rows="3" placeholder="Min 3 characters"></textarea></div><div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Save correction</button></div></form></aside></div>`;
  }

  function renderHrCorrections() {
    const { loading, error, data } = hrState.corrections;
    const hdr = `<div class="page-header"><div><h1>Corrections</h1><p class="page-subtitle">Manual attendance edits and their reasons</p></div><div class="header-actions"><button class="btn btn-gold" data-hr-action="add-correction" data-employee-id="" data-date="">+ Add Correction</button></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Loading…');
    return hdr + `<section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Date</th><th>Employee</th><th>Check-in</th><th>Check-out</th><th>Reason</th><th>By</th></tr></thead><tbody>${data.length ? data.map(row => `<tr><td>${e(row.work_date)}</td><td>${e(row.employee_name || '—')}</td><td>${e(row.check_in_local || '—')}</td><td>${e(row.check_out_local || '—')}</td><td>${e(row.reason)}</td><td>${e(row.created_by_name || '—')}</td></tr>`).join('') : `<tr><td colspan="6">${emptyState('No corrections yet.')}</td></tr>`}</tbody></table></div></section>${renderCorrectionDrawer()}`;
  }

  function renderHrLeave() {
    const { loading, error, data } = hrState.leave;
    const { data: holidays, loading: hloading } = hrState.holidays;
    const hdr = `<div class="page-header"><div><h1>Leave & Holidays</h1><p class="page-subtitle">Leave requests and public holidays</p></div><div class="header-actions"><button class="btn btn-secondary" data-hr-action="add-holiday">+ Holiday</button><button class="btn btn-gold" data-hr-action="add-leave">+ Leave Request</button></div></div>`;
    if (loading || hloading) return hdr + loader();
    if (error) return hdr + errorState(error);
    const leaveRows = data || [];
    const holidayRows = holidays || [];
    return hdr + `<section class="grid grid-2" style="margin-top:16px"><div class="card card-pad"><div class="section-title"><div><h3>Leave Requests</h3></div></div><div class="table-wrap"><table><thead><tr><th>Employee</th><th>Type</th><th>From</th><th>To</th><th>Days</th><th>Status</th><th></th></tr></thead><tbody>${leaveRows.length ? leaveRows.map(row => `<tr><td>${e(row.employee_name || '—')}</td><td>${e(row.leave_type)}</td><td>${e(row.start_date)}</td><td>${e(row.end_date)}</td><td>${e(row.days)}</td><td>${statusBadge(row.status)}</td><td>${row.status === 'Pending' ? `<button class="btn btn-gold btn-sm" data-hr-approve-leave="${e(row.id)}">Approve</button> <button class="btn btn-secondary btn-sm" data-hr-reject-leave="${e(row.id)}">Reject</button>` : ''}</td></tr>`).join('') : `<tr><td colspan="7">${emptyState('No leave requests.')}</td></tr>`}</tbody></table></div></div><div class="card card-pad"><div class="section-title"><div><h3>Holidays</h3></div></div><div class="table-wrap"><table><thead><tr><th>Date</th><th>Name</th><th></th></tr></thead><tbody>${holidayRows.length ? holidayRows.map(h => `<tr><td>${e(h.holiday_date)}</td><td>${e(h.name)}</td><td><button class="btn btn-secondary btn-sm" data-hr-delete-holiday="${e(h.id)}">Remove</button></td></tr>`).join('') : `<tr><td colspan="3">${emptyState('No holidays.')}</td></tr>`}</tbody></table></div></div></section>${renderLeaveDrawer()}${renderHolidayDrawer()}`;
  }

  function renderLeaveDrawer() {
    return `<div class="drawer-backdrop" id="hr-leave-drawer" hidden><aside class="drawer"><div class="drawer-header"><h3>Add Leave Request</h3><button data-hr-close-drawer>✕</button></div><form data-hr-leave-form><div class="form-field"><label>Employee *</label><select name="employee_id" data-hr-employee-select><option value="">Select employee</option>${(hrState.employees.data || []).map(emp => `<option value="${e(emp.id)}">${e(emp.full_name)}</option>`).join('')}</select></div><div class="form-field"><label>Leave type *</label><select name="leave_type"><option>Annual</option><option>Casual</option><option>Sick</option><option>Unpaid</option><option>Other</option></select></div><div class="form-grid"><div class="form-field"><label>From *</label><input name="start_date" type="date" required /></div><div class="form-field"><label>To *</label><input name="end_date" type="date" required /></div></div><div class="form-field"><label>Reason</label><textarea name="reason" rows="3"></textarea></div><div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Submit request</button></div></form></aside></div>`;
  }

  function renderHolidayDrawer() {
    return `<div class="drawer-backdrop" id="hr-holiday-drawer" hidden><aside class="drawer"><div class="drawer-header"><h3>Add Holiday</h3><button data-hr-close-drawer>✕</button></div><form data-hr-holiday-form><div class="form-field"><label>Date *</label><input name="holiday_date" type="date" required /></div><div class="form-field"><label>Name *</label><input name="name" placeholder="e.g. Eid ul-Fitr" required /></div><div class="form-field" style="margin-top:16px"><button class="btn btn-gold" type="submit">Save holiday</button></div></form></aside></div>`;
  }

  function renderHrReports() {
    const { loading, error, data, month } = hrState.reports;
    const hdr = `<div class="page-header"><div><h1>HR Reports</h1><p class="page-subtitle">Monthly attendance summary per employee</p></div><div class="header-actions"><input type="month" value="${e(month)}" data-hr-report-month /><button class="btn btn-secondary" data-hr-load-report>Load</button><a class="btn btn-gold" href="/api/hr/reports/monthly?month=${e(month)}&format=csv" download>Export CSV</a></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Click Load to generate the report.');
    const rows = data.data || [];
    return hdr + `<section class="card table-card" style="margin-top:16px"><div class="table-wrap"><table><thead><tr><th>Code</th><th>Employee</th><th>Department</th><th>Scheduled</th><th>Present</th><th>Late</th><th>Half day</th><th>Absent</th><th>Leave</th><th>Worked h</th><th>OT h</th></tr></thead><tbody>${rows.length ? rows.map(row => `<tr><td>${e(row.employee_code || '—')}</td><td>${e(row.employee_name)}</td><td>${e(row.department || '—')}</td><td>${row.scheduled_days}</td><td>${row.present}</td><td>${row.late}</td><td>${row.half_day}</td><td>${row.absent}</td><td>${row.leave}</td><td>${row.worked_hours}</td><td>${row.overtime_hours}</td></tr>`).join('') : `<tr><td colspan="11">${emptyState('No data for this month.')}</td></tr>`}</tbody></table></div></section>`;
  }

  function renderHrDevices() {
    const { loading, error, data } = hrState.devices;
    const hdr = `<div class="page-header"><div><h1>Devices</h1><p class="page-subtitle">ZKTeco terminals and unmatched PINs</p></div><div class="header-actions"></div></div>`;
    if (loading) return hdr + loader();
    if (error) return hdr + errorState(error);
    if (!data) return hdr + emptyState('Loading…');
    const { devices = [], unmatched = [] } = data;
    return hdr + `<section class="grid grid-2" style="margin-top:16px"><div class="card card-pad"><div class="section-title"><div><h3>Registered Devices</h3></div></div><div class="table-wrap"><table><thead><tr><th>Serial</th><th>Name</th><th>Location</th><th>Status</th><th>Last seen</th><th></th></tr></thead><tbody>${devices.length ? devices.map(dev => `<tr><td><code>${e(dev.serial_number)}</code></td><td>${e(dev.name || '—')}</td><td>${e(dev.location || '—')}</td><td>${statusBadge(dev.status)}${dev.online ? ' <span class="badge badge-completed" title="Online">●</span>' : ''}</td><td>${dev.last_seen_at ? fmtDate(dev.last_seen_at) : '—'}</td><td>${dev.status === 'Pending' ? `<button class="btn btn-gold btn-sm" data-hr-approve-device="${e(dev.id)}">Approve</button>` : `<button class="btn btn-secondary btn-sm" data-hr-toggle-device="${e(dev.id)}" data-status="${e(dev.status)}">${dev.status === 'Active' ? 'Disable' : 'Enable'}</button>`}</td></tr>`).join('') : `<tr><td colspan="6">${emptyState('No devices registered yet.')}</td></tr>`}</tbody></table></div></div><div class="card card-pad"><div class="section-title"><div><h3>Unmatched PINs</h3><p>Punches from PINs not linked to an employee</p></div></div><div class="table-wrap"><table><thead><tr><th>PIN</th><th>Name (from device)</th><th>Punches (30d)</th><th>Last punch</th></tr></thead><tbody>${unmatched.length ? unmatched.map(row => `<tr><td><code>${e(row.device_pin)}</code></td><td>${e(row.name || '—')}</td><td>${row.punches_30d}</td><td>${row.last_punch_at ? fmtDate(row.last_punch_at) : '—'}</td></tr>`).join('') : `<tr><td colspan="4">${emptyState('No unmatched PINs.')}</td></tr>`}</tbody></table></div></div></section>`;
  }

  // ---------------------------------------------------------------- renderPortalContent
  const _origRenderPortalContent = window.renderPortalContent;
  window.renderPortalContent = function () {
    if (HR_SCREENS.includes(state.screen) && !window.canAccess(state.screen)) return '<section class="card empty-state" role="alert"><h1>Access Denied</h1><p>You do not have access to this HR screen.</p></section>';
    switch (state.screen) {
      case 'hr-overview': return renderHrOverview();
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
      case 'hr-payroll': return renderHrPayroll();
      default: return _origRenderPortalContent ? _origRenderPortalContent() : '';
    }
  };

  // ---------------------------------------------------------------- data loading
  function loadHrScreen(screen) {
    if (!window.canAccess(screen)) return;
    if (screen === 'hr-overview') loadOverview();
    if (screen === 'hr-employees') loadEmployees();
    if (screen === 'hr-roster') { /* loaded on demand */ }
    if (screen === 'hr-attendance') { /* loaded on demand */ }
    if (screen === 'hr-corrections') loadCorrections();
    if (screen === 'hr-leave') { loadLeave(); loadHolidays(); }
    if (screen === 'hr-reports') { /* loaded on demand */ }
    if (screen === 'hr-devices') loadDevices();
    if (screen === 'hr-overtime') { /* loaded on demand */ }
    if (screen === 'hr-leave-quotas') { /* loaded on demand */ }
    if (screen === 'hr-shift-swaps') { /* loaded on demand */ }
    if (screen === 'hr-payroll') loadPayrollPeriods();
    // Employee pickers are available only with the separately granted screen.
    if (['hr-leave', 'hr-overtime', 'hr-leave-quotas', 'hr-shift-swaps'].includes(screen) && window.canAccess('hr-employees') && !hrState.employees.data) loadEmployeesQuiet();
  }

  const RESOURCE_SCREEN = { overview: 'hr-overview', employees: 'hr-employees', roster: 'hr-roster', attendance: 'hr-attendance', corrections: 'hr-corrections', leave: 'hr-leave', holidays: 'hr-leave', devices: 'hr-devices', reports: 'hr-reports', overtime: 'hr-overtime', leaveQuotas: 'hr-leave-quotas', shiftSwaps: 'hr-shift-swaps', payroll: 'hr-payroll' };
  function runHrLoad(key, request, { extract = body => body.data, quiet = false, loadingField = 'loading', dataField = 'data', force = false } = {}) {
    const scope = syncHrSession();
    if (!scope || !window.canAccess(RESOURCE_SCREEN[key])) return;
    const owner = hrState, slot = owner[key];
    if (slot[loadingField] && !force) return;
    const tokenKey = `${loadingField}Token`;
    const token = (slot[tokenKey] || 0) + 1;
    slot[tokenKey] = token; slot[loadingField] = true; slot.error = null;
    const active = () => scope === currentHrScope() && owner === hrState && slot[tokenKey] === token && window.canAccess(RESOURCE_SCREEN[key]);
    const visible = () => state.screen === RESOURCE_SCREEN[key] && window.canAccess(state.screen);
    if (!quiet && visible()) renderHrPortal();
    return Promise.resolve().then(() => active() ? request() : null).then(body => {
      if (!active() || body == null) return;
      slot[dataField] = extract(body); slot[loadingField] = false;
      if (visible()) renderHrPortal();
    }).catch(error => {
      if (!active()) return;
      slot[loadingField] = false; slot.error = error?.message || 'Unable to load HR data.';
      if (visible()) renderHrPortal();
    });
  }

  function loadOverview() {
    const date = hrState.overview.date;
    return runHrLoad('overview', () => hrFetch(`/overview?date=${date}`));
  }
  function loadEmployees() {
    return runHrLoad('employees', () => hrFetch('/employees'));
  }
  function loadEmployeesQuiet() {
    if (hrState.employees.loading || hrState.employees.data) return;
    return runHrLoad('employees', () => hrFetch('/employees'), { quiet: true });
  }
  function loadRoster() {
    const { from, to } = hrState.roster;
    return runHrLoad('roster', () => hrFetch(`/roster?from=${from}&to=${to}`), { extract: body => body });
  }
  function loadAttendance() {
    const qs = `?from=${hrState.attendance.from}&to=${hrState.attendance.to}${hrState.attendance.status ? `&status=${encodeURIComponent(hrState.attendance.status)}` : ''}`;
    return runHrLoad('attendance', () => hrFetch(`/attendance${qs}`), { extract: body => body });
  }
  function loadCorrections() {
    return runHrLoad('corrections', () => hrFetch('/corrections'));
  }
  function loadLeave() {
    return runHrLoad('leave', () => hrFetch('/leaves'));
  }
  function loadHolidays() {
    return runHrLoad('holidays', () => hrFetch('/holidays'), { quiet: true });
  }
  function loadDevices() {
    return runHrLoad('devices', () => Promise.all([hrFetch('/devices'), hrFetch('/unmatched-pins')]), { extract: ([devBody, pinBody]) => ({ devices: devBody.data, unmatched: pinBody.data }) });
  }
  function loadReport() {
    const month = hrState.reports.month;
    return runHrLoad('reports', () => hrFetch(`/reports/monthly?month=${month}`), { extract: body => body });
  }

  // ---------------------------------------------------------------- overtime
  function renderHrOvertime() {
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
  function loadOvertime() {
    const { from, to } = hrState.overtime;
    return runHrLoad('overtime', () => hrFetch(`/overtime?from=${from}&to=${to}`), { force: true });
  }

  // ---------------------------------------------------------------- leave quotas
  function renderHrLeaveQuotas() {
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
    const year = hrState.leaveQuotas.year;
    return runHrLoad('leaveQuotas', () => hrFetch(`/leave-quotas?year=${year}`), { force: true });
  }

  // ---------------------------------------------------------------- shift swaps
  function renderHrShiftSwaps() {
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
  function loadShiftSwaps() {
    const { from, to } = hrState.shiftSwaps;
    return runHrLoad('shiftSwaps', () => hrFetch(`/shift-swaps?from=${from}&to=${to}`), { force: true });
  }

  // ---------------------------------------------------------------- payroll
  function renderHrPayroll() {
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
  function loadPayrollPeriods() {
    return runHrLoad('payroll', () => hrFetch('/payroll'));
  }
  function loadPayrollDetail(periodId) {
    hrState.payroll.detailId = periodId;
    return runHrLoad('payroll', () => hrFetch(`/payroll/${periodId}`), { dataField: 'detail', loadingField: 'detailLoading', force: true });
  }

  // ---------------------------------------------------------------- render hook
  const _origRender = window.render;
  window.render = function (...args) {
    const scope = syncHrSession();
    const screen = scope && HR_SCREENS.includes(state.screen) && window.canAccess(state.screen) ? state.screen : null;
    const entering = screen && screen !== enteredHrScreen;
    // Mark entry first; loading, success and error renders must not reload.
    enteredHrScreen = screen;
    if (_origRender) _origRender(...args);
    if (entering && currentHrScope() === scope && state.screen === screen) loadHrScreen(screen);
  };

  function retryHrScreen() {
    if (!window.canAccess(state.screen)) return;
    const retry = { 'hr-overview': loadOverview, 'hr-employees': loadEmployees, 'hr-roster': loadRoster, 'hr-attendance': loadAttendance, 'hr-corrections': loadCorrections, 'hr-leave': () => { loadLeave(); loadHolidays(); }, 'hr-devices': loadDevices, 'hr-reports': loadReport, 'hr-overtime': loadOvertime, 'hr-leave-quotas': loadLeaveQuotas, 'hr-shift-swaps': loadShiftSwaps, 'hr-payroll': () => hrState.payroll.detailId ? loadPayrollDetail(hrState.payroll.detailId) : loadPayrollPeriods() };
    retry[state.screen]?.();
  }

  // ---------------------------------------------------------------- event delegation
  document.addEventListener('click', function (evt) {
    const target = evt.target.closest('[data-hr-nav-toggle],[data-hr-retry],[data-hr-action],[data-hr-approve-leave],[data-hr-reject-leave],[data-hr-delete-holiday],[data-hr-approve-device],[data-hr-toggle-device],[data-hr-load-roster],[data-hr-load-att],[data-hr-load-report],[data-hr-close-drawer],[data-hr-load-ot],[data-hr-load-quotas],[data-hr-load-swaps],[data-hr-approve-ot],[data-hr-reject-ot],[data-hr-approve-swap],[data-hr-reject-swap],[data-hr-open-period],[data-hr-payroll-back],[data-hr-compute-payroll],[data-hr-finalize-payroll],[data-hr-edit-quota]');
    if (!target) return;

    if (target.dataset.hrNavToggle !== undefined) { if (currentHrScope()) toggleHrNavigation(); return; }
    if (!currentHrScope() || !HR_SCREENS.includes(state.screen) || !window.canAccess(state.screen)) return;
    if (target.dataset.hrRetry !== undefined) { retryHrScreen(); return; }
    if (target.dataset.hrCloseDrawer !== undefined) {
      document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); return;
    }
    if (target.dataset.hrLoadRoster !== undefined) { hrState.roster.from = document.querySelector('[data-hr-roster-from]')?.value || hrState.roster.from; hrState.roster.to = document.querySelector('[data-hr-roster-to]')?.value || hrState.roster.to; hrState.roster.loading = false; hrState.roster.data = null; loadRoster(); return; }
    if (target.dataset.hrLoadAtt !== undefined) { hrState.attendance.from = document.querySelector('[data-hr-att-from]')?.value || hrState.attendance.from; hrState.attendance.to = document.querySelector('[data-hr-att-to]')?.value || hrState.attendance.to; hrState.attendance.status = document.querySelector('[data-hr-att-status]')?.value || ''; hrState.attendance.loading = false; hrState.attendance.data = null; loadAttendance(); return; }
    if (target.dataset.hrLoadReport !== undefined) { hrState.reports.month = document.querySelector('[data-hr-report-month]')?.value || hrState.reports.month; hrState.reports.loading = false; hrState.reports.data = null; loadReport(); return; }

    if (target.dataset.hrLoadOt !== undefined) { hrState.overtime.from = document.querySelector('[data-hr-ot-from]')?.value || hrState.overtime.from; hrState.overtime.to = document.querySelector('[data-hr-ot-to]')?.value || hrState.overtime.to; hrState.overtime.data = null; loadOvertime(); return; }
    if (target.dataset.hrLoadQuotas !== undefined) { const y = document.querySelector('[data-hr-quota-year]')?.value; if (y) hrState.leaveQuotas.year = Number(y); hrState.leaveQuotas.data = null; loadLeaveQuotas(); return; }
    if (target.dataset.hrLoadSwaps !== undefined) { hrState.shiftSwaps.from = document.querySelector('[data-hr-swap-from]')?.value || hrState.shiftSwaps.from; hrState.shiftSwaps.to = document.querySelector('[data-hr-swap-to]')?.value || hrState.shiftSwaps.to; hrState.shiftSwaps.data = null; loadShiftSwaps(); return; }

    if (target.dataset.hrApproveOt) { hrFetch(`/overtime/${target.dataset.hrApproveOt}`, { method: 'PATCH', body: JSON.stringify({ status: 'approved' }) }).then(() => { hrState.overtime.data = null; loadOvertime(); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrRejectOt) { hrFetch(`/overtime/${target.dataset.hrRejectOt}`, { method: 'PATCH', body: JSON.stringify({ status: 'rejected' }) }).then(() => { hrState.overtime.data = null; loadOvertime(); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrApproveSwap) { hrFetch(`/shift-swaps/${target.dataset.hrApproveSwap}`, { method: 'PATCH', body: JSON.stringify({ status: 'approved' }) }).then(() => { hrState.shiftSwaps.data = null; loadShiftSwaps(); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrRejectSwap) { hrFetch(`/shift-swaps/${target.dataset.hrRejectSwap}`, { method: 'PATCH', body: JSON.stringify({ status: 'rejected' }) }).then(() => { hrState.shiftSwaps.data = null; loadShiftSwaps(); }).catch(err => showToast(err.message, 'error')); return; }

    if (target.dataset.hrOpenPeriod) { loadPayrollDetail(target.dataset.hrOpenPeriod); return; }
    if (target.dataset.hrPayrollBack !== undefined) { hrState.payroll.detail = null; hrState.payroll.detailId = null; hrState.payroll.detailLoading = false; hrState.payroll.detailLoadingToken = (hrState.payroll.detailLoadingToken || 0) + 1; renderHrPortal(); return; }
    if (target.dataset.hrComputePayroll) { hrFetch(`/payroll/${target.dataset.hrComputePayroll}/compute`, { method: 'POST' }).then(() => loadPayrollDetail(target.dataset.hrComputePayroll)).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrFinalizePayroll) { if (!confirm('Finalize this payroll period? This cannot be undone.')) return; hrFetch(`/payroll/${target.dataset.hrFinalizePayroll}`, { method: 'PATCH', body: JSON.stringify({ status: 'finalized' }) }).then(() => loadPayrollDetail(target.dataset.hrFinalizePayroll)).catch(err => showToast(err.message, 'error')); return; }

    if (target.dataset.hrEditQuota) { const drawer = document.getElementById('hr-quota-drawer'); if (drawer) { try { const q = JSON.parse(target.dataset.quota || '{}'); document.querySelector('[data-hr-quota-form] [name="id"]').value = q.id || ''; document.querySelector('[data-hr-quota-form] [name="quota_days"]').value = q.quota_days || 0; document.querySelector('[data-hr-quota-form] [name="carried_days"]').value = q.carried_days || 0; document.getElementById('hr-quota-drawer-title').textContent = 'Edit Leave Quota'; } catch (_) {} drawer.hidden = false; } return; }

    if (target.dataset.hrAction === 'add-employee') { const drawer = document.getElementById('hr-employee-drawer'); if (drawer) drawer.hidden = false; return; }
    if (target.dataset.hrAction === 'edit-employee') { const drawer = document.getElementById('hr-employee-drawer'); if (drawer) drawer.hidden = false; return; }
    if (target.dataset.hrAction === 'add-correction') {
      hrState.correctionEmployeeId = target.dataset.employeeId || '';
      hrState.correctionDate = target.dataset.date || '';
      const drawer = document.getElementById('hr-correction-drawer'); if (drawer) drawer.hidden = false; return;
    }
    if (target.dataset.hrAction === 'add-leave') { const drawer = document.getElementById('hr-leave-drawer'); if (drawer) drawer.hidden = false; return; }
    if (target.dataset.hrAction === 'add-holiday') { const drawer = document.getElementById('hr-holiday-drawer'); if (drawer) drawer.hidden = false; return; }
    if (target.dataset.hrAction === 'add-overtime') { const drawer = document.getElementById('hr-overtime-drawer'); if (drawer) drawer.hidden = false; return; }
    if (target.dataset.hrAction === 'add-quota') { const drawer = document.getElementById('hr-quota-drawer'); if (drawer) { document.querySelector('[data-hr-quota-form] [name="id"]').value = ''; document.getElementById('hr-quota-drawer-title').textContent = 'Add Leave Quota'; drawer.hidden = false; } return; }
    if (target.dataset.hrAction === 'add-swap') { const drawer = document.getElementById('hr-swap-drawer'); if (drawer) drawer.hidden = false; return; }
    if (target.dataset.hrAction === 'add-period') { const drawer = document.getElementById('hr-period-drawer'); if (drawer) drawer.hidden = false; return; }

    if (target.dataset.hrApproveLeave) { hrFetch(`/leaves/${target.dataset.hrApproveLeave}`, { method: 'PATCH', body: JSON.stringify({ status: 'Approved' }) }).then(() => { hrState.leave.data = null; loadLeave(); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrRejectLeave) { hrFetch(`/leaves/${target.dataset.hrRejectLeave}`, { method: 'PATCH', body: JSON.stringify({ status: 'Rejected' }) }).then(() => { hrState.leave.data = null; loadLeave(); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrDeleteHoliday) { hrFetch(`/holidays/${target.dataset.hrDeleteHoliday}`, { method: 'DELETE' }).then(() => { hrState.holidays.data = null; loadHolidays(); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrApproveDevice) { hrFetch(`/devices/${target.dataset.hrApproveDevice}`, { method: 'PATCH', body: JSON.stringify({ status: 'Active' }) }).then(() => { hrState.devices.loading = false; hrState.devices.data = null; loadDevices(); }).catch(err => showToast(err.message, 'error')); return; }
    if (target.dataset.hrToggleDevice) { const newStatus = target.dataset.status === 'Active' ? 'Disabled' : 'Active'; hrFetch(`/devices/${target.dataset.hrToggleDevice}`, { method: 'PATCH', body: JSON.stringify({ status: newStatus }) }).then(() => { hrState.devices.loading = false; hrState.devices.data = null; loadDevices(); }).catch(err => showToast(err.message, 'error')); return; }
  }, true);

  document.addEventListener('change', function (evt) {
    if (!currentHrScope() || !HR_SCREENS.includes(state.screen) || !window.canAccess(state.screen)) return;
    if (evt.target.matches('[data-hr-overview-date]')) { hrState.overview.date = evt.target.value; hrState.overview.data = null; hrState.overview.loading = false; loadOverview(); }
    if (evt.target.matches('[data-hr-att-status]')) { hrState.attendance.status = evt.target.value; }
  }, true);

  document.addEventListener('submit', function (evt) {
    if (!currentHrScope() || !HR_SCREENS.includes(state.screen) || !window.canAccess(state.screen)) return;
    const form = evt.target;

    if (form.dataset.hrEmployeeForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const id = data.id; delete data.id;
      if (data.weekly_off_days) data.weekly_off_days = [0];
      const promise = id ? hrFetch(`/employees/${id}`, { method: 'PATCH', body: JSON.stringify(data) }) : hrFetch('/employees', { method: 'POST', body: JSON.stringify(data) });
      promise.then(() => { hrState.employees.data = null; loadEmployees(); document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); showToast('Employee saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrCorrectionForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const payload = { employee_id: data.employee_id || hrState.correctionEmployeeId, work_date: data.work_date_display, check_in: data.check_in || null, check_out: data.check_out || null, reason: data.reason };
      hrFetch('/corrections', { method: 'POST', body: JSON.stringify(payload) }).then(() => { hrState.corrections.data = null; loadCorrections(); if (hrState.attendance.data) { hrState.attendance.data = null; loadAttendance(); } document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); showToast('Correction saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrLeaveForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      hrFetch('/leaves', { method: 'POST', body: JSON.stringify(data) }).then(() => { hrState.leave.data = null; loadLeave(); document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); showToast('Leave request submitted.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrHolidayForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      hrFetch('/holidays', { method: 'POST', body: JSON.stringify(data) }).then(() => { hrState.holidays.data = null; loadHolidays(); document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); showToast('Holiday saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrOvertimeForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      data.overtime_minutes = Number(data.overtime_minutes);
      data.rate_multiplier = Number(data.rate_multiplier);
      hrFetch('/overtime', { method: 'POST', body: JSON.stringify(data) }).then(() => { hrState.overtime.data = null; loadOvertime(); document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); showToast('Overtime saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrQuotaForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const id = data.id; delete data.id;
      data.quota_days = Number(data.quota_days);
      data.carried_days = Number(data.carried_days);
      data.year = Number(data.year);
      const promise = id ? hrFetch(`/leave-quotas/${id}`, { method: 'PATCH', body: JSON.stringify(data) }) : hrFetch('/leave-quotas', { method: 'POST', body: JSON.stringify(data) });
      promise.then(() => { hrState.leaveQuotas.data = null; loadLeaveQuotas(); document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); showToast('Leave quota saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrSwapForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      hrFetch('/shift-swaps', { method: 'POST', body: JSON.stringify(data) }).then(() => { hrState.shiftSwaps.data = null; loadShiftSwaps(); document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); showToast('Shift swap request saved.'); }).catch(err => showToast(err.message, 'error')); return;
    }

    if (form.dataset.hrPeriodForm !== undefined) {
      evt.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const [year, month] = (data.period_month_year || '').split('-');
      hrFetch('/payroll', { method: 'POST', body: JSON.stringify({ period_year: Number(year), period_month: Number(month) }) }).then(() => { hrState.payroll.data = null; loadPayrollPeriods(); document.querySelectorAll('.drawer-backdrop').forEach(el => el.hidden = true); showToast('Payroll period created.'); }).catch(err => showToast(err.message, 'error')); return;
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
