// Dashboard module: role-aware data contracts, API hooks, and presentation.
// The project is intentionally buildless, so charts use semantic SVG/CSS primitives
// instead of a runtime chart dependency while keeping the same API-ready boundaries.

const dashboardMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Keep the performance chart aligned with the follow-up workflow.  Contacted is
// a real outcome for a scheduled touchpoint, so it must not be dropped when the
// API returns it alongside the lifecycle statuses.
const dashboardStatuses = ['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'];
const dashboardStages = ["New","Contacted","Follow-up","Visit Scheduled","Visit Completed","Negotiation","Closed Won"];
const DASHBOARD_CACHE_TTL_MS = 30 * 1000;
const dashboardSummaryCache = new Map();
let dashboardPresenceTimer = null;
let dashboardRequestId = 0;
state.dashboardDateRange = state.dashboardDateRange || 'this_month';
state.dashboardCustomStart = state.dashboardCustomStart || '';
state.dashboardCustomEnd = state.dashboardCustomEnd || '';
state.dashboardRecentLeadAgentId = state.dashboardRecentLeadAgentId || '';
const priorAgentFilter = state.dashboardAgentFilter;
state.dashboardAgentFilter = priorAgentFilter === '*' ? ['*'] : Array.isArray(priorAgentFilter) ? priorAgentFilter : priorAgentFilter ? [priorAgentFilter] : [];

const dashboardRoleConfig = {
  SUPER_ADMIN: { role: 'super_admin', scope: 'company', scopeLabel: 'Company-wide data', welcome: 'Welcome back, Super Admin', welcomeCopy: 'Track company-wide leads, follow-ups, users, and sales performance.', quickActions: [['add-lead', 'Add New Lead'], ['leads', 'View All Leads'], ['reports', 'View Reports'], ['agents', 'Manage Users'], ['follow-ups', 'View Follow-ups']] },
  SALES_MANAGER: { role: 'sales_manager', scope: 'team', scopeLabel: 'Team data', welcome: 'Welcome back, Sales Manager', welcomeCopy: 'Monitor team leads, follow-ups, users, and sales progress.', quickActions: [['add-lead', 'Add New Lead'], ['leads', 'View All Leads'], ['follow-ups', 'View Follow-ups'], ['reports', 'View Reports'], ['agents', 'View Users']] },
  SALES_AGENT: { role: 'sales_agent', scope: 'own', scopeLabel: 'My data only', welcome: 'Welcome back, Sales Executive', welcomeCopy: 'Manage your assigned leads, clients, and follow-ups for today.', quickActions: [['add-lead', 'Add New Lead'], ['my-leads', 'View My Leads'], ['follow-ups', 'View Follow-ups'], ['customers', 'Open Clients']] },
  HR: { role: 'hr', scope: 'people', scopeLabel: 'People operations overview', welcome: 'Welcome back, HR', welcomeCopy: 'Coordinate internal tasks and staff support without accessing sales records.', quickActions: [['tasks', 'Open Tasks'], ['my-account', 'My Account']] },
  // Project Managers use the same operational dashboard scope as Sales
  // Managers. The role identity stays distinct for audit/reporting, while
  // the visible pipeline is limited to the assigned sales team.
  PROJECT_MANAGER: { role: 'project_manager', scope: 'team', scopeLabel: 'Team data', welcome: 'Welcome back, Project Manager', welcomeCopy: 'Monitor team leads, follow-ups, users, and sales progress.', quickActions: [['add-lead', 'Add New Lead'], ['leads', 'View All Leads'], ['follow-ups', 'View Follow-ups'], ['reports', 'View Reports'], ['agents', 'View Users']] }
};

function dashboardRole() { return dashboardRoleConfig[state.role] || dashboardRoleConfig.SALES_AGENT; }
function dashboardWelcomeName(role = dashboardRole()) {
  const configuredFallback = String(role.welcome || '').replace(/^Welcome back,\s*/i, '').trim();
  return dashboardSafeString(dashboardValue(state.authUser, ['full_name', 'fullName', 'name'], null), configuredFallback || 'Aureum user');
}
function dashboardChartColors() { return window.aureumDashboardChartColors || { gold: '#C6A15B', softGold: '#E2C67A', deepBrown: '#2A2118', softBeige: '#EFE4D2', success: '#2F6B4F', warning: '#C88A2D', error: '#B94A48', muted: '#7A7167' }; }
function dashboardEscape(value) { return window.AureumUI?.escape ? AureumUI.escape(String(value ?? '')) : String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }
function dashboardPrivatePhone(item, leadName) {
  const privacy = window.AureumContactPrivacy;
  if (!privacy) return '<span class="contact-private contact-private-empty">Number hidden</span>';
  return privacy.render(item?.phone, { ...privacy.permissions(item), label: `phone number for ${leadName}`, normalizedValue: item?.normalized_phone });
}
function dashboardSafeString(value, fallback = 'N/A') { if (value === null || value === undefined) return fallback; const text = String(value).trim(); return text || fallback; }
function dashboardNumber(value, fallback = 0) { const number = Number(value); return Number.isFinite(number) ? number : fallback; }
function dashboardSafeArray(value) { return Array.isArray(value) ? value : []; }
function dashboardValue(record, keys, fallback) { const source = record && typeof record === 'object' ? record : {}; for (const key of keys) { if (source[key] !== null && source[key] !== undefined && String(source[key]).trim() !== '') return source[key]; } return fallback; }
function dashboardLeadName(record) { return dashboardSafeString(dashboardValue(record, ['leadName', 'lead_name', 'name', 'customerName', 'customer_name', 'fullName', 'full_name'], null), 'Unknown Lead'); }
function dashboardCustomerName(record) { return dashboardSafeString(dashboardValue(record, ['customerName', 'customer_name', 'name', 'fullName', 'full_name'], null), 'Unknown Client'); }
function dashboardAgentName(record) { return dashboardSafeString(dashboardValue(record, ['agentName', 'agent_name', 'assignedAgent', 'assigned_agent', 'assignedTo', 'assigned_to', 'agent'], null), 'Unassigned'); }
function dashboardInitials(value, fallback = 'UL') { const name = dashboardSafeString(value, ''); if (!name) return fallback; const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join(''); return initials || fallback; }
function dashboardRecordStatus(record) { return dashboardSafeString(dashboardValue(record, ['status', 'state', 'leadStatus', 'lead_status'], null), 'Unknown'); }
function dashboardRecordDate(record) { return dashboardSafeString(dashboardValue(record, ['createdAt', 'created_at', 'created', 'date', 'occurredAt', 'occurred_at'], null), 'No date'); }
function dashboardPresenceStatus(record) {
  const explicit = String(dashboardValue(record, ['presenceStatus', 'presence_status', 'activityStatus', 'activity_status'], '') || '').trim().toLowerCase();
  if (['online', 'away', 'offline'].includes(explicit)) return explicit;
  const lastActivity = Date.parse(dashboardValue(record, ['lastActivityAt', 'last_activity_at', 'lastActivity', 'last_activity'], '') || '');
  if (!Number.isFinite(lastActivity)) return 'offline';
  const age = Math.max(0, Date.now() - lastActivity);
  return age <= 2 * 60 * 1000 ? 'online' : age <= 15 * 60 * 1000 ? 'away' : 'offline';
}
function dashboardCacheKey() { return JSON.stringify([window.aureumPortalSessionKey?.() || [state.authUser?.workspace_id || '', state.authUser?.id || '', state.authUser?.team_id || ''], dashboardRole().role, dashboardRole().scope, state.dashboardDateRange, state.dashboardCustomStart || '', state.dashboardCustomEnd || '', state.dashboardRecentLeadAgentId || '']); }
function dashboardCacheableData(data) { return { role: data.role, scope: data.scope, dateRange: data.dateRange, summary: { ...data.summary }, leadInflow: dashboardSafeArray(data.leadInflow).map(item => ({ ...item })), leadSources: dashboardSafeArray(data.leadSources).map(item => ({ ...item })), followUpPerformance: dashboardSafeArray(data.followUpPerformance).map(item => ({ ...item })), conversionOverview: dashboardSafeArray(data.conversionOverview).map(item => ({ ...item })), agentPerformance: [], recentLeads: [], recentActivities: [], todayFollowUps: [], scopeLabel: data.scopeLabel, meta: { ...data.meta } }; }
function dashboardReadCache(key = dashboardCacheKey()) { const entry = dashboardSummaryCache.get(key); if (!entry || entry.expiresAt <= Date.now()) { dashboardSummaryCache.delete(key); return null; } return normalizeDashboardData(entry.data); }
function dashboardWriteCache(data, key = dashboardCacheKey()) { dashboardSummaryCache.set(key, { expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS, data: dashboardCacheableData(data) }); }
function invalidateDashboardCache() {
  dashboardSummaryCache.clear();
  if (leadActionSession && leadActionSession.key !== leadActionSessionKey()) { leadActionSession = null; ++leadActionTaskRequest; }
  if (leadActionAnnotations && leadActionAnnotations.sessionKey !== leadActionIdentityKey()) leadActionAnnotations = null;
}
function dashboardPercent(value, total) { const amount = dashboardNumber(value); const denominator = dashboardNumber(total); return denominator ? (amount / denominator) * 100 : 0; }
function dashboardFormatNumber(value) { return dashboardNumber(value).toLocaleString(); }
function dashboardCountLabel(value, singular) { const amount = dashboardNumber(value); return `${dashboardFormatNumber(amount)} ${singular}${amount === 1 ? '' : 's'}`; }
function dashboardTooltipText(title, lines = []) { return [title, ...lines].filter(Boolean).join(' · '); }
function dashboardTooltip(title, lines = []) { return `<span class="dashboard-chart-tooltip" aria-hidden="true"><strong>${dashboardEscape(dashboardSafeString(title))}</strong>${dashboardSafeArray(lines).map(line => `<span>${dashboardEscape(dashboardSafeString(line))}</span>`).join('')}</span>`; }

function dashboardKpiTarget(id, role) {
  if (role === 'HR') return ['dashboard'];
  const agent = role === 'SALES_AGENT';
  return { 'total-leads': [agent ? 'my-leads' : 'leads'], 'new-leads': [agent ? 'my-leads' : 'leads', 'New'], 'hot-leads': [agent ? 'my-leads' : 'leads', 'Hot'], 'follow-ups-due': ['follow-ups', 'today'], 'overdue-follow-ups': ['follow-ups', 'overdue'], 'active-customers': ['customers'], 'closed-deals': [agent ? 'my-leads' : 'leads', 'Closed Won'], 'conversion-rate': ['reports'], 'my-leads': ['my-leads'], 'my-hot-leads': ['my-leads', 'Hot'], 'my-follow-ups': ['follow-ups', 'today'], 'my-overdue': ['follow-ups', 'overdue'], 'my-customers': ['customers'], 'my-closed-deals': ['my-leads', 'Closed Won'] }[id] || ['dashboard'];
}

function dashboardSummaryKpis(summary, role) {
  const isAgent = role === 'SALES_AGENT';
  const cards = isAgent ? [
    ['my-leads', 'My Leads', summary.myLeads ?? summary.totalLeads, 'Assigned pipeline', 'gold'],
    ['my-hot-leads', 'My Hot Leads', summary.myHotLeads ?? summary.hotLeads, 'High purchase intent', 'warning'],
    ['my-follow-ups', 'My Follow-ups Today', summary.myFollowUpsToday ?? summary.followUpsDue, 'Scheduled touchpoints', 'default'],
    ['my-overdue', 'My Overdue Follow-ups', summary.myOverdueFollowUps ?? summary.overdueFollowUps, 'Needs recovery', 'danger'],
    ['my-customers', 'My Clients', summary.myCustomers ?? summary.activeCustomers, 'Assigned relationships', 'success'],
    ['my-closed-deals', 'My Closed Deals', summary.myClosedDeals ?? summary.closedDeals, 'Won opportunities', 'gold']
  ] : [
    ['total-leads', ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'Team Leads' : 'Total Leads', summary.totalLeads, ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'Visible team pipeline' : 'All active CRM leads', 'gold'],
    ['new-leads', ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'New Team Leads' : 'New Leads', summary.newLeads, 'No recorded sales work', 'default'],
    ['hot-leads', ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'Hot Team Leads' : 'Hot Leads', summary.hotLeads, 'High purchase intent', 'warning'],
    ['follow-ups-due', ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'Team Follow-ups Due' : 'Follow-ups Due', summary.followUpsDue, 'Scheduled touchpoints', 'default'],
    ['overdue-follow-ups', ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'Team Overdue Follow-ups' : 'Overdue Follow-ups', summary.overdueFollowUps, 'Action required', 'danger'],
    ['active-customers', ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'Team Clients' : 'Total Clients', summary.totalCustomers ?? summary.activeCustomers, 'All client records', 'success'],
    ['closed-deals', ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'Team Closed Deals' : 'Closed Deals', summary.closedDeals, summary.bookingVolume || 'Won opportunities', 'gold'],
    ['conversion-rate', ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(role) ? 'Team Conversion Rate' : 'Conversion Rate', `${dashboardNumber(summary.conversionRate).toFixed(1)}%`, 'Pipeline efficiency', 'success']
  ];
  return cards.map(([id, title, value, subtitle, variant], index) => { const [screen, filter = ''] = dashboardKpiTarget(id, role); return `<article class="dashboard-stat-card dashboard-stat-${variant}" data-dashboard-kpi="${id}" data-dashboard-kpi-screen="${screen}" data-dashboard-kpi-filter="${filter}" role="button" tabindex="0" aria-label="Open ${dashboardEscape(title)}"><div class="dashboard-stat-icon">${['◈', '✦', '◷', '!', '♢', '✓', '◆', '%'][index % 8]}</div><div><div class="dashboard-stat-title">${title}</div><div class="dashboard-stat-value">${dashboardEscape(value ?? '—')}</div><div class="dashboard-stat-subtitle">${dashboardEscape(subtitle)}</div></div></article>`; }).join('');
}

function dashboardDateRangeLabel() { return ({ all: 'All dates', today: 'Today', this_week: 'This Week', this_month: 'This Month', last_month: 'Last Month', custom: 'Custom Range' }[state.dashboardDateRange] || 'This Month'); }
function dashboardDateFilter() { const custom = state.dashboardDateRange === 'custom'; return `<div class="dashboard-date-filter"><label>View range <select data-dashboard-date-range aria-label="Dashboard date range"><option value="all" ${state.dashboardDateRange === 'all' ? 'selected' : ''}>All dates</option><option value="today" ${state.dashboardDateRange === 'today' ? 'selected' : ''}>Today</option><option value="this_week" ${state.dashboardDateRange === 'this_week' ? 'selected' : ''}>This Week</option><option value="this_month" ${state.dashboardDateRange === 'this_month' ? 'selected' : ''}>This Month</option><option value="last_month" ${state.dashboardDateRange === 'last_month' ? 'selected' : ''}>Last Month</option><option value="custom" ${custom ? 'selected' : ''}>Custom Range</option></select></label>${custom ? `<label>Start Date<input type="date" data-dashboard-start value="${dashboardEscape(state.dashboardCustomStart)}" /></label><label>End Date<input type="date" data-dashboard-end value="${dashboardEscape(state.dashboardCustomEnd)}" /></label><button class="btn btn-gold btn-sm" data-dashboard-apply-range>Apply</button><button class="btn btn-secondary btn-sm" data-dashboard-clear-range>Clear</button>` : ''}</div>`; }
// The API returns already-scoped and date-bounded dashboard records. Do not apply a
// second browser-local filter: dueTime is intentionally time-only and would make
// valid follow-ups disappear for non-default ranges.
function dashboardFilteredRecords(data) { return data; }

function normalizeDashboardData(raw = {}) {
  const source = raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : (raw && typeof raw === 'object' ? raw : {});
  const rawSummary = source.summary || source.stats || source.metrics || {};
  const summary = {
    totalLeads: dashboardNumber(dashboardValue(rawSummary, ['totalLeads', 'total_leads'], dashboardValue(source, ['totalLeads', 'total_leads'], 0))),
    newLeads: dashboardNumber(dashboardValue(rawSummary, ['newLeads', 'new_leads'], dashboardValue(source, ['newLeads', 'new_leads'], 0))),
    hotLeads: dashboardNumber(dashboardValue(rawSummary, ['hotLeads', 'hot_leads'], dashboardValue(source, ['hotLeads', 'hot_leads'], 0))),
    followUpsDue: dashboardNumber(dashboardValue(rawSummary, ['followUpsDue', 'follow_ups_due', 'followUps', 'follow_ups'], dashboardValue(source, ['followUpsDue', 'follow_ups_due', 'followUps', 'follow_ups'], 0))),
    overdueFollowUps: dashboardNumber(dashboardValue(rawSummary, ['overdueFollowUps', 'overdue_follow_ups'], dashboardValue(source, ['overdueFollowUps', 'overdue_follow_ups'], 0))),
    activeCustomers: dashboardNumber(dashboardValue(rawSummary, ['activeCustomers', 'active_customers', 'customers'], dashboardValue(source, ['activeCustomers', 'active_customers', 'customers'], 0))),
    totalCustomers: dashboardNumber(dashboardValue(rawSummary, ['totalCustomers', 'total_customers'], dashboardValue(source, ['totalCustomers', 'total_customers'], 0))),
    closedDeals: dashboardNumber(dashboardValue(rawSummary, ['closedDeals', 'closed_deals'], dashboardValue(source, ['closedDeals', 'closed_deals'], 0))),
    conversionRate: dashboardNumber(dashboardValue(rawSummary, ['conversionRate', 'conversion_rate'], dashboardValue(source, ['conversionRate', 'conversion_rate'], 0))),
    revenue: dashboardNumber(dashboardValue(rawSummary, ['revenue'], dashboardValue(source, ['revenue'], 0))),
    bookingVolume: dashboardSafeString(dashboardValue(rawSummary, ['bookingVolume', 'booking_volume'], dashboardValue(source, ['bookingVolume', 'booking_volume'], '')), ''),
    myLeads: dashboardNumber(dashboardValue(rawSummary, ['myLeads', 'my_leads'], 0)),
    myHotLeads: dashboardNumber(dashboardValue(rawSummary, ['myHotLeads', 'my_hot_leads'], 0)),
    myFollowUpsToday: dashboardNumber(dashboardValue(rawSummary, ['myFollowUpsToday', 'my_follow_ups_today'], 0)),
    myOverdueFollowUps: dashboardNumber(dashboardValue(rawSummary, ['myOverdueFollowUps', 'my_overdue_follow_ups'], 0)),
    myCustomers: dashboardNumber(dashboardValue(rawSummary, ['myCustomers', 'my_customers'], 0)),
    myClosedDeals: dashboardNumber(dashboardValue(rawSummary, ['myClosedDeals', 'my_closed_deals'], 0))
  };
  const leadInflow = dashboardSafeArray(source.leadInflow ?? source.lead_inflow).map((point, index) => {
    if (typeof point === 'number') return { label: dashboardMonths[index] || `M${index + 1}`, leads: dashboardNumber(point) };
    const item = point && typeof point === 'object' ? point : {};
    return { label: dashboardSafeString(dashboardValue(item, ['label', 'month', 'name'], dashboardMonths[index] || `M${index + 1}`)), leads: dashboardNumber(dashboardValue(item, ['leads', 'count', 'value'], 0)) };
  });
  const sourceTotal = dashboardNumber(summary.totalLeads, 0);
  const leadSources = dashboardSafeArray(source.leadSources ?? source.lead_sources).map(item => {
    const record = item && typeof item === 'object' ? item : {};
    const count = dashboardNumber(dashboardValue(record, ['count', 'value', 'leads'], 0));
    return { source: dashboardSafeString(dashboardValue(record, ['source', 'name', 'label'], null)), count, percentage: dashboardNumber(dashboardValue(record, ['percentage', 'percent'], sourceTotal ? dashboardPercent(count, sourceTotal) : 0)) };
  });
  const rawFollowUps = dashboardSafeArray(source.followUpPerformance ?? source.follow_up_performance);
  const followUpTotal = rawFollowUps.reduce((total, item) => total + dashboardNumber(dashboardValue(item, ['count', 'value'], 0)), 0);
  const followUpPerformance = dashboardStatuses.map(status => { const item = rawFollowUps.find(entry => dashboardSafeString(dashboardValue(entry, ['status', 'name', 'label'], ''), '').toLowerCase() === status.toLowerCase()); const count = dashboardNumber(dashboardValue(item, ['count', 'value'], 0)); return { status, count, percentage: dashboardPercent(count, followUpTotal) }; });
  const rawConversion = dashboardSafeArray(source.conversionOverview ?? source.conversion_overview);
  const conversionOverview = dashboardStages.map(stage => { const item = rawConversion.find(entry => dashboardSafeString(dashboardValue(entry, ['stage', 'name', 'label'], ''), '').toLowerCase().replace('new leads', 'new') === stage.toLowerCase()); const count = dashboardNumber(dashboardValue(item, ['count', 'value', 'leads'], 0)); return { stage, count, percentage: dashboardNumber(dashboardValue(item, ['percentage', 'percent'], dashboardPercent(count, dashboardNumber(summary.totalLeads)))) }; });
  const agentPerformance = dashboardSafeArray(source.agentPerformance ?? source.agent_performance ?? source.topAgents ?? source.top_agents ?? source.agents).map((item, index) => ({ agentId: dashboardSafeString(dashboardValue(item, ['agentId', 'agent_id', 'id'], null), `agent-${index + 1}`), agentName: dashboardAgentName(item), teamName: dashboardSafeString(dashboardValue(item, ['teamName', 'team_name', 'team'], null), 'Sales team'), assignedLeads: dashboardNumber(dashboardValue(item, ['assignedLeads', 'assigned_leads', 'assigned'], 0)), contactedLeads: dashboardNumber(dashboardValue(item, ['contactedLeads', 'contacted_leads', 'contacted'], 0)), completedFollowUps: dashboardNumber(dashboardValue(item, ['completedFollowUps', 'completed_follow_ups', 'completed'], 0)), overdueFollowUps: dashboardNumber(dashboardValue(item, ['overdueFollowUps', 'overdue_follow_ups', 'overdue'], 0)), closedDeals: dashboardNumber(dashboardValue(item, ['closedDeals', 'closed_deals', 'closed'], 0)), conversionRate: dashboardNumber(String(dashboardValue(item, ['conversionRate', 'conversion_rate', 'conversion'], 0)).replace('%', '')), presenceStatus: dashboardPresenceStatus(item), lastActivityAt: dashboardValue(item, ['lastActivityAt', 'last_activity_at', 'lastActivity', 'last_activity'], null) }));
  const recentLeads = dashboardSafeArray(source.recentLeads ?? source.recent_leads).map((item, index) => ({ id: dashboardSafeString(dashboardValue(item, ['id', 'legacy_id'], null), `recent-lead-${index + 1}`), leadName: dashboardLeadName(item), phone: dashboardSafeString(dashboardValue(item, ['phone', 'phone_number'], null), 'No phone'), source: dashboardSafeString(dashboardValue(item, ['source', 'lead_source', 'source_name'], null)), interestedIn: dashboardSafeString(dashboardValue(item, ['interestedIn', 'interested_in', 'interest'], null)), assignedAgentId: dashboardSafeString(dashboardValue(item, ['assignedAgentId', 'assigned_agent_id'], null), ''), assignedAgent: dashboardAgentName(item), status: dashboardRecordStatus(item), createdAt: dashboardRecordDate(item) }));
  const followUpRows = dashboardSafeArray(source.todayFollowUps ?? source.today_follow_ups ?? source.upcomingFollowUps ?? source.upcoming_follow_ups ?? source.followUps ?? source.follow_ups);
  const todayFollowUps = followUpRows.map((item, index) => ({ id: dashboardSafeString(dashboardValue(item, ['id', 'legacy_id'], null), `today-follow-up-${index + 1}`), customerId: dashboardValue(item, ['customerId', 'customer_id'], null), customerName: dashboardCustomerName(item), phone: dashboardSafeString(dashboardValue(item, ['phone', 'phone_number'], null), 'No phone'), followUpType: dashboardSafeString(dashboardValue(item, ['followUpType', 'follow_up_type', 'type'], null)), assignedAgent: dashboardAgentName(item), dueDate: dashboardSafeString(dashboardValue(item, ['dueDate', 'due_date'], null), 'No date'), dueTime: dashboardSafeString(dashboardValue(item, ['dueTime', 'due_time', 'time'], null), 'No time'), status: dashboardRecordStatus(item), priority: dashboardSafeString(dashboardValue(item, ['priority'], null), dashboardRecordStatus(item) === 'Overdue' ? 'High' : 'Medium') }));
  const recentActivities = dashboardSafeArray(source.recentActivities ?? source.recent_activities ?? source.activities).map((item, index) => ({ id: dashboardSafeString(dashboardValue(item, ['id', 'legacy_id'], null), `recent-activity-${index + 1}`), customerName: dashboardCustomerName(item), actorName: dashboardAgentName(item), description: dashboardSafeString(dashboardValue(item, ['description', 'activity', 'action'], null)), status: dashboardRecordStatus(item), createdAt: dashboardRecordDate(item) }));
  return { role: dashboardRole().role, scope: dashboardRole().scope, dateRange: state.dashboardDateRange, summary, leadInflow, leadSources, followUpPerformance, agentPerformance: state.role === 'SALES_AGENT' ? [] : agentPerformance, conversionOverview, recentLeads, recentActivities, todayFollowUps, scopeLabel: dashboardSafeString(source.scopeLabel ?? raw?.scopeLabel ?? dashboardRole().scopeLabel), meta: { generatedAt: dashboardSafeString(source.meta?.generatedAt ?? raw?.meta?.generatedAt, new Date().toISOString()), timezone: 'Asia/Karachi', currency: 'PKR', startDate: dashboardSafeString(source.meta?.startDate ?? raw?.meta?.startDate, ''), endDate: dashboardSafeString(source.meta?.endDate ?? raw?.meta?.endDate, '') } };
}

async function dashboardInitialEndpoint() {
  const query = new URLSearchParams({ role: dashboardRole().role, scope: dashboardRole().scope, dateRange: state.dashboardDateRange });
  if (state.dashboardCustomStart) query.set('startDate', state.dashboardCustomStart);
  if (state.dashboardCustomEnd) query.set('endDate', state.dashboardCustomEnd);
  if (state.role !== 'SALES_AGENT' && state.dashboardRecentLeadAgentId) query.set('assignedAgentId', state.dashboardRecentLeadAgentId);
  return apiFetch(`/api/dashboard/initial?${query.toString()}`);
}

async function sendPresenceHeartbeat() {
  try {
    // Presence is operational state, not a CRM data mutation.  Keeping it out
    // of cache invalidation prevents the 30-second page refresh/flicker.
    await apiFetch('/api/presence/heartbeat', { method: 'POST', invalidateCache: false });
  } catch (error) { /* presence is best effort */ }
}
function ensurePresenceHeartbeat() {
  if (!state.authUser || dashboardPresenceTimer) return;
  sendPresenceHeartbeat();
  dashboardPresenceTimer = window.setInterval(async () => {
    if (!state.authUser) { window.clearInterval(dashboardPresenceTimer); dashboardPresenceTimer = null; return; }
    await sendPresenceHeartbeat();
  }, 30 * 1000);
}

window.aureumEnsurePresenceHeartbeat = ensurePresenceHeartbeat;

// Assignment response accountability is a live, server-scoped queue. It is
// independent of dashboard date range, lead-list pagination and notification
// read/unread state. Never estimate response evidence from lead updates.
const leadActionFilters = Object.freeze([
  ['needs_action', 'needsAction', 'Needs action'],
  ['overdue_untouched', 'overdueUntouched', 'Overdue'],
  ['due_soon', 'dueSoon', 'Due soon'],
  ['hot_at_risk', 'hotAtRisk', 'Hot leads due / overdue'],
  ['pending', 'pending', 'Awaiting response'],
  ['timely', 'timely', 'Timely response'],
  ['worked_late', 'workedLate', 'Worked late'],
  ['unknown', 'unknown', 'Unknown'],
  ['all', 'assignedCount', 'All assigned']
]);
const leadActionRoles = new Set(['SALES_AGENT', 'SALES_MANAGER', 'SUPER_ADMIN', 'PROJECT_MANAGER']);
const leadActionStateLabels = Object.fromEntries(leadActionFilters.map(([key, , label]) => [key, label]));
let leadActionSession = null;
let leadActionTimer = null;
let leadActionRefreshTimer = null;
let leadActionTaskRequest = 0;
let leadActionAnnotations = null;
let leadActionAnnotationTimer = null;
const LEAD_ACTION_ANNOTATION_TTL_MS = 60 * 1000;
const leadActionRegistryScreens = new Set(['leads','my-leads','customers','follow-ups']);

function leadActionIdentityKey() {
  if (!state.authUser || !leadActionRoles.has(state.role)) return null;
  return window.aureumPortalSessionKey?.() || JSON.stringify([state.role, state.authUser.id, state.authUser.workspace_id, state.authUser.team_id, state.authUser.screenAccess]);
}
function leadActionSessionKey() {
  const identity = leadActionIdentityKey();
  if (!identity || (typeof canAccess === 'function' && !canAccess('dashboard'))) return null;
  return identity;
}
function leadActionContext() {
  const key = leadActionSessionKey();
  if (!key) { leadActionSession = null; return null; }
  if (leadActionSession?.key !== key) {
    leadActionSession = {
      key, filters: { state: 'needs_action', page: 1, pageSize: 25, teamId: '', agentId: '' },
      loading: false, error: '', data: null, loadedKey: '', loadedAt: 0, pending: null, requestId: 0, dirty: true
    };
  }
  return leadActionSession;
}
function leadActionQuery(filters) {
  const query = new URLSearchParams({ state: filters.state, page: String(filters.page), pageSize: String(filters.pageSize) });
  if (filters.teamId) query.set('teamId', filters.teamId);
  if (filters.agentId) query.set('agentId', filters.agentId);
  return query.toString();
}
function leadActionCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function leadActionSnapshot(raw) {
  const data = raw?.data || raw;
  if (!data || !data.summary || !Array.isArray(data.items) || !Array.isArray(data.agentBreakdown)
    || !Array.isArray(data.teamBreakdown) || !data.pagination || !Number.isFinite(Date.parse(data.asOf))
    || leadActionFilters.some(([, key]) => key !== 'hotAtRisk' && leadActionCount(data.summary[key]) === null)
    || ['page','pageSize','total','pages'].some(key => leadActionCount(data.pagination[key]) === null)
    || data.pagination.page < 1 || data.pagination.pageSize < 1
    || data.items.some(item => !item || typeof item.leadId !== 'string' || !item.leadId || !['pending','due_soon','overdue_untouched','timely','worked_late','unknown'].includes(item.state))) {
    throw new Error('The action queue returned an incomplete snapshot.');
  }
  return data;
}
function leadActionDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) return 'Unknown';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(value));
}
function leadActionAge(value) {
  if (!Number.isFinite(value) || value < 0) return 'Unknown';
  const minutes = Math.floor(value);
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), remainder = minutes % 60;
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${remainder}m` : `${remainder}m`;
}
function leadActionResponseDuration(item) {
  if (item.state === 'unknown' || leadActionDate(item.assignedAt) === 'Unknown' || leadActionDate(item.firstResponseAt) === 'Unknown') return null;
  const elapsed = (Date.parse(item.firstResponseAt) - Date.parse(item.assignedAt)) / 60000;
  return Number.isFinite(elapsed) && elapsed >= 0 ? leadActionAge(elapsed) : null;
}
function leadActionCanUseRecord(task = false) {
  if (!leadActionSessionKey()) return false;
  const leadScreen = state.role === 'SALES_AGENT' ? 'my-leads' : 'leads';
  return typeof canAccess !== 'function' || (canAccess(leadScreen) && (!task || canAccess('follow-ups')));
}
function leadActionClosed(status) {
  return ['closed won', 'not interested', 'closed lost', 'invalid'].includes(String(status || '').trim().toLowerCase());
}
// A single bounded request per rendered registry page. These annotations
// never borrow incomplete queue pages or derive a response from CRM statuses.
function leadActionAnnotationScope(screen) {
  const identity = leadActionIdentityKey();
  if (!identity || screen !== state.screen || !leadActionRegistryScreens.has(screen)) return null;
  const leadScreen = state.role === 'SALES_AGENT' ? 'my-leads' : 'leads';
  if (typeof canAccess === 'function' && (!canAccess(leadScreen) || !canAccess(screen))) return null;
  return identity;
}
function leadActionAnnotationMarkup(item) {
  if (!item || !['pending','due_soon','overdue_untouched','timely','worked_late','unknown'].includes(item.state)) return '';
  const due = item.state !== 'unknown' && item.dueAt ? leadActionDate(item.dueAt) : 'Unknown';
  const label = item.state === 'pending' ? 'Pending' : item.state === 'timely' ? 'Timely' : leadActionStateLabels[item.state];
  return `<span class="lead-action-state is-${item.state}">Response: ${dashboardEscape(label)}</span>${due !== 'Unknown' ? `<small>Due: ${dashboardEscape(due)} PKT</small>` : ''}`;
}
function leadActionAnnotation(leadId) {
  if (typeof leadId !== 'string' || !leadId || !leadActionAnnotationScope(state.screen)) return '';
  const entry = leadActionAnnotations;
  const item = entry?.sessionKey === leadActionIdentityKey() && entry.screen === state.screen && entry.expiresAt > Date.now() ? entry.items.get(leadId) : null;
  return `<span class="lead-action-annotation" data-lead-action-annotation="${dashboardEscape(leadId)}">${leadActionAnnotationMarkup(item)}</span>`;
}
function paintLeadActionAnnotations(entry) {
  if (entry !== leadActionAnnotations || entry.sessionKey !== leadActionAnnotationScope(entry.screen)) return;
  document.querySelectorAll?.('[data-lead-action-annotation]').forEach(element => {
    const html = leadActionAnnotationMarkup(entry.items.get(element.getAttribute('data-lead-action-annotation')));
    if (element.innerHTML !== html) element.innerHTML = html;
  });
}
async function requestLeadActionAnnotations(entry) {
  if (!entry || entry !== leadActionAnnotations || entry.sessionKey !== leadActionAnnotationScope(entry.screen) || state.drawer || document.hidden) return false;
  if (entry.pending) return entry.pending;
  if (entry.expiresAt > Date.now()) return true;
  entry.items = new Map();
  paintLeadActionAnnotations(entry);
  const requestId = ++entry.requestId;
  const promise = (async () => {
    const verified = new Map(), duplicate = new Set();
    try {
      // Normal registry page sizes are <=100; chunk even if that contract
      // changes, so the endpoint never receives an unbounded ID list.
      for (let start = 0; start < entry.ids.length; start += 100) {
        const query = new URLSearchParams();
        const requested = new Set(entry.ids.slice(start, start + 100));
        for (const id of requested) query.append('leadIds', id);
        const response = await apiFetch(`/api/leads/action-states?${query.toString()}`, { cacheTtl: 0, force: true });
        if (entry !== leadActionAnnotations || requestId !== entry.requestId || entry.sessionKey !== leadActionAnnotationScope(entry.screen)) return false;
        if (!Array.isArray(response?.items) || !Number.isFinite(Date.parse(response?.asOf))) throw new Error('Incomplete response states');
        for (const item of response.items) {
          if (!item || !requested.has(item.leadId) || !['pending','due_soon','overdue_untouched','timely','worked_late','unknown'].includes(item.state)) continue;
          if (verified.has(item.leadId)) { verified.delete(item.leadId); duplicate.add(item.leadId); continue; }
          if (!duplicate.has(item.leadId)) verified.set(item.leadId, item);
        }
      }
      entry.items = verified;
      return true;
    } catch (_) {
      // If this optional evidence source is unavailable, show no annotation;
      // a missing row is neither "untouched" nor "timely".
      return false;
    } finally {
      if (entry === leadActionAnnotations && requestId === entry.requestId) {
        entry.pending = null;
        if (entry.sessionKey === leadActionAnnotationScope(entry.screen)) {
          entry.expiresAt = Date.now() + LEAD_ACTION_ANNOTATION_TTL_MS;
          paintLeadActionAnnotations(entry);
        }
      }
    }
  })();
  entry.pending = promise;
  return promise;
}
function prepareLeadActionAnnotations(screen, ids) {
  const sessionKey = leadActionAnnotationScope(screen);
  if (!sessionKey) return;
  const visibleIds = [...new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && id.trim()))].sort();
  const key = JSON.stringify([sessionKey, screen, visibleIds]);
  if (!visibleIds.length) { leadActionAnnotations = null; return; }
  if (leadActionAnnotations?.key !== key) leadActionAnnotations = { key, sessionKey, screen, ids: visibleIds, items: new Map(), pending: null, expiresAt: 0, requestId: 0 };
  ensureLeadActionRefresh();
  if (!state.drawer && leadActionAnnotations.expiresAt <= Date.now()) void requestLeadActionAnnotations(leadActionAnnotations);
}
function invalidateLeadActionAnnotations() {
  const entry = leadActionAnnotations;
  if (!entry || entry.sessionKey !== leadActionIdentityKey()) { leadActionAnnotations = null; return; }
  ++entry.requestId; entry.pending = null; entry.expiresAt = 0; entry.items = new Map();
  paintLeadActionAnnotations(entry);
  if (leadActionAnnotationTimer || typeof window.setTimeout !== 'function') return;
  leadActionAnnotationTimer = window.setTimeout(() => {
    leadActionAnnotationTimer = null;
    if (leadActionAnnotations?.screen === state.screen && !state.drawer) void requestLeadActionAnnotations(leadActionAnnotations);
  }, 250);
}
function leadActionBreakdown(title, rows, key, field, selected) {
  if (!rows.length) return '';
  const hasHot = rows.some(row => leadActionCount(row?.hotAtRisk) !== null);
  return `<details class="lead-action-breakdown" open><summary>${dashboardEscape(title)}</summary><div class="lead-action-breakdown-scroll"><table><thead><tr><th scope="col">${key === 'teamId' ? 'Team' : 'Agent'}</th><th scope="col">Assigned</th><th scope="col">Needs action</th><th scope="col">Overdue</th>${hasHot ? '<th scope="col">Hot at risk</th>' : ''}<th scope="col">Timely</th><th scope="col">Late</th><th scope="col">Unknown</th></tr></thead><tbody>${rows.map(row => {
    const id = String(row?.[key] || '');
    const name = dashboardEscape(row?.[field] || 'Unknown');
    const count = field => leadActionCount(row?.[field]) === null ? '—' : dashboardFormatNumber(row[field]);
    return `<tr><th scope="row">${id ? `<button type="button" class="lead-action-scope-link" data-action-queue-scope="${key}" data-action-queue-value="${dashboardEscape(id)}" aria-pressed="${String(selected === id)}">${name}</button>` : name}</th><td>${count('assignedCount')}</td><td>${count('needsAction')}</td><td class="lead-action-overdue-cell">${count('overdueUntouched')}</td>${hasHot ? `<td class="lead-action-overdue-cell">${count('hotAtRisk')}</td>` : ''}<td>${count('timely')}</td><td>${count('workedLate')}</td><td>${count('unknown')}</td></tr>`;
  }).join('')}</tbody></table></div></details>`;
}
function leadActionRow(item) {
  const id = dashboardEscape(item.leadId), name = dashboardEscape(item.leadName || 'Unknown lead');
  const unknown = item.state === 'unknown';
  const owner = state.role !== 'SALES_AGENT' ? `<small>${dashboardEscape(item.agentName || 'Unknown agent')}${item.teamName ? ` · ${dashboardEscape(item.teamName)}` : ''}</small>` : '';
  const status = dashboardEscape(item.status || 'Unknown status');
  const review = leadActionClosed(item.status) && !['timely','worked_late'].includes(item.state);
  const unknownReason = dashboardEscape(item.reason || 'Assignment history not verified');
  const response = unknown ? 'Unknown' : item.firstResponseAt ? leadActionDate(item.firstResponseAt) : 'Not recorded';
  const duration = leadActionResponseDuration(item);
  const recordButtons = `${leadActionCanUseRecord() ? `<button class="btn btn-secondary btn-sm" type="button" data-action-queue-lead="${id}" aria-label="Open lead ${name}">Open lead</button>` : ''}${leadActionCanUseRecord(true) && !leadActionClosed(item.status) ? `<button class="btn btn-gold btn-sm" type="button" data-action-queue-task="${id}" aria-label="Add task for ${name}">Add task</button>` : ''}`;
  return `<tr><th scope="row"><strong>${name}</strong>${owner}<small>${status}</small>${item.receivedAt ? `<small>Received: ${dashboardEscape(leadActionDate(item.receivedAt))}</small>` : ''}</th><td><span class="lead-action-state is-${item.state}">${dashboardEscape(leadActionStateLabels[item.state])}</span>${unknown ? `<small>${unknownReason}</small>` : ''}${review ? '<small>Closed — manager review</small>' : ''}</td><td>${dashboardEscape(unknown ? 'Unknown' : leadActionDate(item.assignedAt))}<small>Age: ${dashboardEscape(unknown ? 'Unknown' : leadActionAge(item.ageMinutes))}</small></td><td>${dashboardEscape(unknown ? 'Unknown' : leadActionDate(item.dueAt))}</td><td>${dashboardEscape(response)}${duration !== null ? `<small>Response time: ${dashboardEscape(duration)}</small>` : ''}${item.nextFollowUpAt ? `<small>Next follow-up: ${dashboardEscape(leadActionDate(item.nextFollowUpAt))}</small>` : ''}</td><td><div class="lead-action-row-buttons">${recordButtons || '-'}</div></td></tr>`;
}
function leadActionMarkup(context) {
  const data = context.data;
  const heading = `<header class="lead-action-header"><div><h3 id="lead-action-title">Lead action centre</h3><p>${state.role === 'SALES_AGENT' ? 'My assigned leads' : state.role === 'SUPER_ADMIN' ? 'Company response accountability' : 'Team response accountability'} · Current assignments, all dates</p></div><button type="button" class="btn btn-secondary btn-sm" data-action-queue-refresh ${context.loading ? 'disabled' : ''}>Refresh</button></header>`;
  if (!data) return `${heading}<div class="lead-action-message" role="status">${context.error ? 'Unable to load the lead action queue. Please refresh.' : 'Loading verified response data…'}</div>`;
  const stats = leadActionFilters.filter(([, field]) => leadActionCount(data.summary[field]) !== null).map(([key, field, label]) => `<button type="button" class="lead-action-count is-${key}" data-action-queue-state="${key}" aria-pressed="${String(context.filters.state === key)}"><span>${dashboardEscape(label)}</span><strong>${dashboardFormatNumber(data.summary[field])}</strong></button>`).join('');
  const pagination = data.pagination;
  const filterLabel = leadActionStateLabels[context.filters.state] || 'All assigned';
  const scopeFilter = context.filters.agentId || context.filters.teamId ? '<button type="button" class="btn btn-secondary btn-sm" data-action-queue-clear-scope>Clear team / agent filter</button>' : '';
  const ownerScopeDrift = state.role !== 'SALES_AGENT' && leadActionCount(data.summary.ownerScopeDrift) > 0
    ? `<p class="lead-action-quality-note" role="status">${dashboardFormatNumber(data.summary.ownerScopeDrift)} assigned record(s) have a team ownership mismatch and are excluded from these totals.</p>` : '';
  const breakdowns = state.role === 'SALES_AGENT' ? '' : `<div class="lead-action-breakdowns">${leadActionBreakdown('Team breakdown', data.teamBreakdown, 'teamId', 'teamName', context.filters.teamId)}${leadActionBreakdown('Agent breakdown', data.agentBreakdown, 'agentId', 'agentName', context.filters.agentId)}</div>`;
  return `${heading}<p class="lead-action-asof" role="status">${context.loading ? 'Refreshing · ' : ''}Updated ${dashboardEscape(leadActionDate(data.asOf))} PKT${data.policy?.slaHours === 24 ? ' · 24-hour response target' : ''}${data.policy?.dueSoonHours === 4 ? ' · Due soon within 4 hours' : ''}</p><div class="lead-action-counts" role="group" aria-label="Filter leads by response status">${stats}</div>${ownerScopeDrift}${breakdowns}<div class="lead-action-list-heading"><div><h4>${dashboardEscape(filterLabel)}</h4><span>${dashboardFormatNumber(pagination.total)} leads</span></div>${scopeFilter}</div>${data.items.length ? `<div class="lead-action-table-scroll"><table class="lead-action-table"><thead><tr><th scope="col">Lead</th><th scope="col">Response state</th><th scope="col">Assigned / age</th><th scope="col">Response due</th><th scope="col">First response</th><th scope="col">Action</th></tr></thead><tbody>${data.items.map(leadActionRow).join('')}</tbody></table></div>` : '<p class="lead-action-message">No leads in this response state.</p>'}<div class="lead-action-pagination"><span>Page ${dashboardFormatNumber(pagination.page)} of ${dashboardFormatNumber(Math.max(1,pagination.pages))}</span><button class="btn btn-secondary btn-sm" type="button" data-action-queue-page="prev" ${pagination.page <= 1 || context.loading ? 'disabled' : ''}>Previous</button><button class="btn btn-secondary btn-sm" type="button" data-action-queue-page="next" ${pagination.page >= pagination.pages || context.loading ? 'disabled' : ''}>Next</button></div>`;
}
function renderLeadActionCenter() {
  const context = leadActionContext();
  if (!context) return '';
  if (context.dirty && !context.pending && !state.drawer) scheduleLeadActionRefresh();
  return `<section class="card lead-action-center" data-lead-action-center aria-labelledby="lead-action-title" aria-busy="${String(context.loading)}">${leadActionMarkup(context)}</section>${renderFollowUpWorkload()}`;
}
function paintLeadActionCenter(context) {
  if (context !== leadActionContext() || state.screen !== 'dashboard' || state.drawer) return;
  const panel = document.querySelector?.('[data-lead-action-center]');
  if (!panel) return;
  panel.setAttribute('aria-busy', String(context.loading));
  // Keep the rest of the portal and any open drawer untouched.
  const previous = document.activeElement;
  const attributes = ['data-action-queue-state','data-action-queue-refresh','data-action-queue-page','data-action-queue-clear-scope','data-action-queue-scope'];
  const focus = previous && panel.contains?.(previous) ? attributes.find(attr => previous.hasAttribute?.(attr)) : null;
  const focusValue = focus ? previous.getAttribute(focus) : null;
  const scopeValue = previous?.getAttribute?.('data-action-queue-value');
  panel.innerHTML = leadActionMarkup(context);
  if (focus) [...panel.querySelectorAll(`[${focus}]`)].find(el => el.getAttribute(focus) === focusValue && (!scopeValue || el.getAttribute('data-action-queue-value') === scopeValue))?.focus?.({ preventScroll: true });
}
async function loadLeadActionQueue({ force = false } = {}) {
  const context = leadActionContext();
  if (!context || state.screen !== 'dashboard') return false;
  const query = leadActionQuery(context.filters);
  if (context.pending?.query === query && !force) return context.pending.promise;
  const requestId = ++context.requestId;
  context.loading = true; context.error = ''; context.dirty = false;
  if (context.loadedKey !== query) context.data = null;
  paintLeadActionCenter(context);
  const promise = (async () => {
    try {
      const result = leadActionSnapshot(await apiFetch(`/api/leads/action-queue?${query}`, { cacheTtl: 0, force: true }));
      if (context !== leadActionContext() || requestId !== context.requestId) return false;
      context.data = result; context.loadedKey = query; context.loadedAt = Date.now(); context.filters.page = result.pagination.page;
      return true;
    } catch (error) {
      if (context !== leadActionContext() || requestId !== context.requestId) return false;
      context.data = null; context.loadedKey = ''; context.error = 'Unable to load action queue.';
      return false;
    } finally {
      if (context === leadActionContext() && requestId === context.requestId) {
        context.loading = false; context.pending = null;
        paintLeadActionCenter(context);
        if (context.dirty) scheduleLeadActionRefresh();
      }
    }
  })();
  context.pending = { query, promise };
  return promise;
}
function scheduleLeadActionRefresh() {
  if (leadActionRefreshTimer || typeof window.setTimeout !== 'function') return;
  leadActionRefreshTimer = window.setTimeout(() => {
    leadActionRefreshTimer = null;
    const context = leadActionContext();
    if (context?.dirty && state.screen === 'dashboard' && !state.drawer && !document.hidden) void loadLeadActionQueue();
  }, 250);
}
function refreshLeadActionAfterMutation() {
  invalidateLeadActionAnnotations();
  invalidateFollowUpWorkload();
  const context = leadActionContext();
  if (!context) return;
  // A committed mutation can change ownership or clear a backlog item. Hide
  // the now-obsolete snapshot immediately, then coalesce a fresh request.
  ++context.requestId; context.pending = null;
  context.data = null; context.loadedKey = ''; context.error = '';
  context.loading = false; context.dirty = true;
  paintLeadActionCenter(context);
  scheduleLeadActionRefresh();
}
function ensureLeadActionRefresh() {
  if (leadActionTimer || typeof window.setInterval !== 'function') return;
  leadActionTimer = window.setInterval(() => {
    if (!leadActionIdentityKey()) { leadActionSession = null; leadActionAnnotations = null; window.clearInterval(leadActionTimer); leadActionTimer = null; return; }
    if (!state.drawer && !document.hidden) {
      if (state.screen === 'dashboard') { void loadLeadActionQueue(); void loadFollowUpWorkload(); }
      else if (leadActionAnnotations?.screen === state.screen) void requestLeadActionAnnotations(leadActionAnnotations);
    }
  }, 60 * 1000);
}
async function openLeadActionRecord(leadId, task) {
  const key = leadActionSessionKey();
  if (!key || !leadActionCanUseRecord(task) || typeof leadId !== 'string' || !leadId || state.screen !== 'dashboard') return false;
  if (state.drawer) { showToast('Close the current record before opening another lead.'); return false; }
  const request = ++leadActionTaskRequest;
  try {
    // Authorize and retrieve the exact current record again; queue data or
    // a previously visible notification is not an authorization credential.
    const response = await apiFetch(`/api/leads/${encodeURIComponent(leadId)}`, { cacheTtl: 0, force: true });
    if (leadActionSessionKey() !== key || request !== leadActionTaskRequest || state.screen !== 'dashboard' || state.drawer) return false;
    const lead = response?.data;
    if (!lead || String(lead.id) !== leadId || !leadActionCanUseRecord(task)) throw new Error('Lead is no longer accessible.');
    if (task) {
      if (leadActionClosed(lead.status)) throw new Error('This lead is closed. Open its details to review the record.');
      if (typeof window.AureumTaskNavigation?.openForRecord !== 'function') throw new Error('Task Centre is temporarily unavailable.');
      return await window.AureumTaskNavigation.openForRecord({ leadId, customerId: typeof lead.customer_id === 'string' ? lead.customer_id : '', leadName: lead.full_name || '', leadStatus: lead.status || '', view: 'add' });
    }
    if (typeof openLead === 'function') { await openLead(leadId); return true; }
    return false;
  } catch (error) {
    if (leadActionSessionKey() === key && request === leadActionTaskRequest && state.screen === 'dashboard') showToast('Unable to open this lead. Refresh the action queue and try again.');
    return false;
  }
}
async function openLeadActionCenter({ state: requestedState = 'needs_action', leadId } = {}) {
  const context = leadActionContext();
  if (!context || !leadActionFilters.some(([key]) => key === requestedState)) return false;
  if (leadId && state.drawer) { showToast('Close the current record before opening another lead.'); return false; }
  context.filters = { ...context.filters, state: requestedState, page: 1, teamId: '', agentId: '' };
  context.dirty = true;
  if (state.screen !== 'dashboard') navigate('dashboard');
  if (state.screen !== 'dashboard' || context !== leadActionContext()) return false;
  const loading = loadLeadActionQueue();
  const panel = document.querySelector?.('[data-lead-action-center]');
  panel?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  if (leadId) return openLeadActionRecord(String(leadId), true);
  return loading;
}
function bindLeadActionCenter() {
  document.addEventListener('click', event => {
    if (state.screen !== 'dashboard') return;
    const button = event.target.closest?.('[data-action-queue-state],[data-action-queue-refresh],[data-action-queue-page],[data-action-queue-scope],[data-action-queue-clear-scope],[data-action-queue-task],[data-action-queue-lead]');
    const context = button && leadActionContext();
    if (!context || button.disabled) return;
    if (button.hasAttribute('data-action-queue-task')) { void openLeadActionRecord(button.dataset.actionQueueTask, true); return; }
    if (button.hasAttribute('data-action-queue-lead')) { void openLeadActionRecord(button.dataset.actionQueueLead, false); return; }
    if (button.hasAttribute('data-action-queue-refresh')) { void loadLeadActionQueue({ force: true }); return; }
    if (button.hasAttribute('data-action-queue-state')) {
      if (!leadActionFilters.some(([key]) => key === button.dataset.actionQueueState)) return;
      context.filters.state = button.dataset.actionQueueState; context.filters.page = 1;
    } else if (button.hasAttribute('data-action-queue-page')) {
      const page = context.data?.pagination;
      if (!page) return;
      context.filters.page = Math.max(1, Math.min(page.pages, page.page + (button.dataset.actionQueuePage === 'next' ? 1 : -1)));
    } else if (button.hasAttribute('data-action-queue-clear-scope') && state.role !== 'SALES_AGENT') {
      context.filters.teamId = ''; context.filters.agentId = ''; context.filters.page = 1;
    } else if (button.hasAttribute('data-action-queue-scope') && state.role !== 'SALES_AGENT') {
      const key = button.dataset.actionQueueScope, id = button.dataset.actionQueueValue;
      if (!['teamId','agentId'].includes(key) || !id) return;
      const rows = key === 'teamId' ? context.data?.teamBreakdown : context.data?.agentBreakdown;
      if (!rows?.some(item => item[key] === id)) return;
      context.filters[key] = context.filters[key] === id ? '' : id;
      if (key === 'teamId') context.filters.agentId = '';
      context.filters.page = 1;
    } else return;
    void loadLeadActionQueue();
  });
  window.addEventListener?.('aureum:lead-action-changed', refreshLeadActionAfterMutation);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.screen === 'dashboard' && !state.drawer) void loadLeadActionQueue();
    else if (!document.hidden && !state.drawer && leadActionAnnotations?.screen === state.screen) void requestLeadActionAnnotations(leadActionAnnotations);
  });
}
bindLeadActionCenter();
window.AureumLeadActionCenter = Object.freeze({ open: openLeadActionCenter, refresh: refreshLeadActionAfterMutation, prepareAnnotations: prepareLeadActionAnnotations, annotation: leadActionAnnotation });

// Scheduled reminders and next-action coverage are independent of first-response
// ART/SLA. Only the server-projected current reminder is measured. No client
// inference from notes, last activity, lead status, or lead summary dates.
const workloadFilters = Object.freeze([
  ['all','exceptions','Due / recorded missed'],
  ['overdue_open','overdueOpen','Open overdue'],
  ['recorded_missed','recordedMissed','Recorded missed'],
  ['worked_with_next_action','workedWithNextAction','Worked: verified next action'],
  ['worked_next_action_unknown','workedNextActionUnknown','Worked: next action unverified']
]);
const workloadCountFields = ['assignedLeads','scheduledUpcoming','overdueOpen','recordedMissed','exceptions','unknownScheduleRecords','workedActiveLeads','workedWithNextAction','workedNextActionUnknown','unverifiedNextAction'];
const workloadStates = new Set(workloadFilters.slice(1).map(([key]) => key));
let workloadSession = null, workloadTimer = null, workloadRecordRequest = 0;
function workloadContext() {
  const key = leadActionSessionKey();
  const leadScreen = state.role === 'SALES_AGENT' ? 'my-leads' : 'leads';
  if (!key || !['SALES_AGENT','SALES_MANAGER','SUPER_ADMIN'].includes(state.role)
    || (typeof canAccess === 'function' && (!canAccess(leadScreen) || !canAccess('follow-ups')))) {
    workloadSession = null;
    return null;
  }
  if (workloadSession?.key !== key) workloadSession = {key,filters:{state:'all',page:1,pageSize:15,teamId:'',agentId:''},loading:false,data:null,error:false,dirty:true,pending:null,requestId:0,loadedKey:'',loadedAt:0};
  return workloadSession;
}
function workloadQuery(filters) {
  const p=new URLSearchParams({state:filters.state,page:String(filters.page),pageSize:String(filters.pageSize)});
  if(filters.teamId)p.set('teamId',filters.teamId);
  if(filters.agentId)p.set('agentId',filters.agentId);
  return p.toString();
}
function workloadSnapshot(data) {
  const validCounts=row=>row && workloadCountFields.every(key=>leadActionCount(row[key])!==null)
    && row.exceptions===row.overdueOpen+row.recordedMissed && row.workedActiveLeads===row.workedWithNextAction+row.workedNextActionUnknown;
  if(!data || !validCounts(data.summary) || !Array.isArray(data.roster) || !Array.isArray(data.items)
    || !data.pagination || !Number.isFinite(Date.parse(data.asOf))
    || ['activeStaff','zeroAssignedStaff','leadScopeDrift','scheduleScopeDrift'].some(key=>leadActionCount(data.summary[key])===null)
    || ['page','pageSize','total','pages'].some(key=>leadActionCount(data.pagination[key])===null)
    || data.pagination.page<1 || data.pagination.pageSize<1
    || data.roster.length!==data.summary.activeStaff || data.roster.some(row=>!validCounts(row)||typeof row.agentId!=='string'||!row.agentId)
    || data.roster.filter(row=>row.assignedLeads===0).length!==data.summary.zeroAssignedStaff
    || workloadCountFields.some(k=>data.roster.reduce((sum,row)=>sum+row[k],0)!==data.summary[k])
    || data.items.some(item=>!item || typeof item.leadId!=='string' || !item.leadId || !workloadStates.has(item.state)
      || (item.state==='worked_next_action_unknown' ? Boolean(item.followUpId) : typeof item.followUpId!=='string'||!item.followUpId||leadActionDate(item.dueAt)==='Unknown'))) {
    throw new Error('The scheduled workload snapshot is incomplete.');
  }
  return data;
}
function workloadStateLabel(item) {
  if(item.state==='recorded_missed')return 'Recorded missed';
  if(item.state==='overdue_open')return 'Open overdue';
  if(item.state==='worked_next_action_unknown')return 'Next action unverified';
  return item.nextScheduleState==='overdue_open'?'Verified next action · overdue':item.nextScheduleState==='recorded_missed'?'Verified next action · recorded missed':'Verified next action · upcoming';
}
function workloadMarkup(context) {
  const heading='<header class="lead-action-header"><div><h3 id="follow-up-workload-title">Scheduled follow-up workload</h3><p>Current scheduled reminders and verified next-action coverage — separate from response SLA.</p></div><button type="button" class="btn btn-secondary btn-sm" data-workload-refresh>Refresh</button></header>';
  const data=context.data;
  if(!data)return `${heading}<p class="lead-action-message" role="status">${context.error?'Unable to load scheduled workload. Please refresh.':'Loading verified scheduled workload.'}</p>`;
  const stats=workloadFilters.map(([key,field,label])=>`<button type="button" class="lead-action-count" data-workload-state="${key}" aria-pressed="${String(context.filters.state===key)}"><span>${dashboardEscape(label)}</span><strong>${dashboardFormatNumber(data.summary[field])}</strong></button>`).join('');
  const s=data.summary,p=data.pagination;
  const quality=[];
  if(s.unknownScheduleRecords)quality.push(`${dashboardFormatNumber(s.unknownScheduleRecords)} open reminder record(s) have unverified schedule or relationship data.`);
  if(s.unverifiedNextAction)quality.push(`${dashboardFormatNumber(s.unverifiedNextAction)} active lead summary next-action date(s) lack a verified current reminder.`);
  if(s.leadScopeDrift||s.scheduleScopeDrift)quality.push(`${dashboardFormatNumber(s.leadScopeDrift)} assigned lead record(s) and ${dashboardFormatNumber(s.scheduleScopeDrift)} open reminder record(s) have team ownership mismatch and are excluded from management totals.`);
  if(s.workedNextActionUnknown)quality.push('A missing verified next action is a data-quality exception, not proof of missed work.');
  const scoped=context.filters.agentId||context.filters.teamId;
  const roster=state.role==='SALES_AGENT'?'':`<div class="lead-action-list-heading"><h4>Active sales staff</h4><span>${dashboardFormatNumber(s.activeStaff)} staff · ${dashboardFormatNumber(s.zeroAssignedStaff)} with zero assigned leads</span></div><div class="lead-action-table-scroll"><table class="lead-action-table"><thead><tr><th>Sales staff</th><th>Assigned leads</th><th>Upcoming</th><th>Open overdue</th><th>Recorded missed</th><th>Worked: verified next</th><th>Worked: next unverified</th></tr></thead><tbody>${data.roster.map(row=>`<tr><td><button type="button" class="btn btn-secondary btn-sm" data-workload-agent="${dashboardEscape(row.agentId)}">${dashboardEscape(row.agentName||'Sales staff')}</button><small>${dashboardEscape(row.role==='sales_manager'?'Sales Manager':'Sales Agent')} · ${dashboardEscape(row.teamName||'No team')}</small>${row.teamId&&state.role==='SUPER_ADMIN'?`<button type="button" class="btn btn-secondary btn-sm" data-workload-team="${dashboardEscape(row.teamId)}">Team</button>`:''}</td><td>${dashboardFormatNumber(row.assignedLeads)}</td><td>${dashboardFormatNumber(row.scheduledUpcoming)}</td><td>${dashboardFormatNumber(row.overdueOpen)}</td><td>${dashboardFormatNumber(row.recordedMissed)}</td><td>${dashboardFormatNumber(row.workedWithNextAction)}</td><td>${dashboardFormatNumber(row.workedNextActionUnknown)}</td></tr>`).join('')}</tbody></table></div>`;
  const rows=data.items.map(item=>`<tr><td>${dashboardEscape(item.leadName||'Lead')}${state.role!=='SALES_AGENT'?`<small>${dashboardEscape(item.agentName||'Assigned staff')} · ${dashboardEscape(item.teamName||'No team')}</small>`:''}</td><td>${dashboardEscape(workloadStateLabel(item))}</td><td>${dashboardEscape(item.taskType||'Unverified')}</td><td>${item.dueAt?dashboardEscape(leadActionDate(item.dueAt))+' PKT':'Unknown'}</td><td>${item.followUpId?`<button type="button" class="btn btn-secondary btn-sm" data-workload-task="${dashboardEscape(item.followUpId)}" data-workload-lead-id="${dashboardEscape(item.leadId)}">Open follow-up</button>`:`<button type="button" class="btn btn-secondary btn-sm" data-workload-lead="${dashboardEscape(item.leadId)}">Review lead</button>`}</td></tr>`).join('');
  return `${heading}<p class="lead-action-asof">${context.loading?'Refreshing · ':''}Updated ${dashboardEscape(leadActionDate(data.asOf))} PKT · ${dashboardFormatNumber(s.scheduledUpcoming)} upcoming reminders</p><div class="lead-action-counts" role="group" aria-label="Scheduled workload filter">${stats}</div>${quality.map(text=>`<p class="lead-action-quality-note" role="status">${dashboardEscape(text)}</p>`).join('')}${roster}<div class="lead-action-list-heading"><span>${dashboardFormatNumber(p.total)} matching records</span>${scoped?'<button type="button" class="btn btn-secondary btn-sm" data-workload-clear>Clear staff / team filter</button>':''}</div>${rows?`<div class="lead-action-table-scroll"><table class="lead-action-table"><thead><tr><th>Lead</th><th>Schedule state</th><th>Task</th><th>Scheduled due</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p class="lead-action-message">No matching workload records.</p>'}<div class="lead-action-pagination"><span>Page ${dashboardFormatNumber(p.page)} of ${dashboardFormatNumber(Math.max(1,p.pages))}</span><button type="button" class="btn btn-secondary btn-sm" data-workload-page="prev" ${p.page<=1||context.loading?'disabled':''}>Previous</button><button type="button" class="btn btn-secondary btn-sm" data-workload-page="next" ${p.page>=p.pages||context.loading?'disabled':''}>Next</button></div>`;
}
function renderFollowUpWorkload() {
  const context=workloadContext();
  if(!context)return '';
  if(context.dirty&&!context.pending&&!state.drawer)scheduleFollowUpWorkload();
  return `<section class="card lead-action-center" data-follow-up-workload aria-labelledby="follow-up-workload-title" aria-busy="${String(context.loading)}">${workloadMarkup(context)}</section>`;
}
function paintFollowUpWorkload(context) {
  if(context!==workloadContext()||state.screen!=='dashboard'||state.drawer)return;
  const panel=document.querySelector?.('[data-follow-up-workload]');
  if(!panel)return;
  panel.setAttribute('aria-busy',String(context.loading));
  panel.innerHTML=workloadMarkup(context);
}
async function loadFollowUpWorkload({force=false}={}) {
  const context=workloadContext();
  if(!context||state.screen!=='dashboard'||state.drawer)return false;
  const query=workloadQuery(context.filters);
  if(context.pending?.query===query&&!force)return context.pending.promise;
  const id=++context.requestId;
  context.loading=true;context.dirty=false;context.error=false;
  if(context.loadedKey!==query)context.data=null;
  paintFollowUpWorkload(context);
  const promise=(async()=>{
    try{
      const result=workloadSnapshot(await apiFetch(`/api/follow-ups/workload-exceptions?${query}`,{cacheTtl:0,force:true}));
      if(context!==workloadContext()||id!==context.requestId)return false;
      context.data=result;context.loadedKey=query;context.loadedAt=Date.now();context.filters.page=result.pagination.page;return true;
    }catch(_){if(context!==workloadContext()||id!==context.requestId)return false;context.data=null;context.loadedKey='';context.error=true;return false;}
    finally{if(context===workloadContext()&&id===context.requestId){context.loading=false;context.pending=null;paintFollowUpWorkload(context);}}
  })();
  context.pending={query,promise};return promise;
}
function scheduleFollowUpWorkload() {
  if(workloadTimer||typeof window.setTimeout!=='function')return;
  workloadTimer=window.setTimeout(()=>{workloadTimer=null;const context=workloadContext();if(context?.dirty&&state.screen==='dashboard'&&!state.drawer&&!document.hidden)void loadFollowUpWorkload();},250);
}
function invalidateFollowUpWorkload() {
  const context=workloadContext();if(!context)return;
  ++context.requestId;context.pending=null;context.data=null;context.loadedKey='';context.loading=false;context.error=false;context.dirty=true;
  paintFollowUpWorkload(context);scheduleFollowUpWorkload();
}
async function openWorkloadFollowUp(id,leadId) {
  const context=workloadContext();if(!context||!id||!leadId||state.screen!=='dashboard'||state.drawer)return false;
  const request=++workloadRecordRequest;
  try{
    const response=await apiFetch(`/api/follow-ups/${encodeURIComponent(id)}`,{cacheTtl:0,force:true});
    if(context!==workloadContext()||request!==workloadRecordRequest||state.screen!=='dashboard'||state.drawer)return false;
    if(String(response?.data?.id)!==id||String(response?.data?.lead_id)!==leadId||typeof window.openFollowup!=='function')throw new Error('Follow-up no longer accessible');
    await window.openFollowup(id);return true;
  }catch(_){if(context===workloadContext()&&request===workloadRecordRequest)showToast('Unable to open this follow-up. Refresh scheduled workload.');return false;}
}
document.addEventListener('click',event=>{
  if(state.screen!=='dashboard')return;
  const button=event.target.closest?.('[data-workload-state],[data-workload-refresh],[data-workload-page],[data-workload-agent],[data-workload-team],[data-workload-clear],[data-workload-task],[data-workload-lead]');
  const context=button&&workloadContext();if(!context||button.disabled)return;
  if(button.hasAttribute('data-workload-refresh')){void loadFollowUpWorkload({force:true});return;}
  if(button.hasAttribute('data-workload-task')){if(context.data?.items.some(i=>i.followUpId===button.dataset.workloadTask&&i.leadId===button.dataset.workloadLeadId))void openWorkloadFollowUp(button.dataset.workloadTask,button.dataset.workloadLeadId);return;}
  if(button.hasAttribute('data-workload-lead')){if(context.data?.items.some(i=>i.leadId===button.dataset.workloadLead))void openLeadActionRecord(button.dataset.workloadLead,false);return;}
  if(button.hasAttribute('data-workload-state')){if(!workloadFilters.some(([key])=>key===button.dataset.workloadState))return;context.filters.state=button.dataset.workloadState;context.filters.page=1;}
  else if(button.hasAttribute('data-workload-agent')&&state.role!=='SALES_AGENT'){const id=button.dataset.workloadAgent;if(!context.data?.roster.some(r=>r.agentId===id))return;context.filters.agentId=id;context.filters.page=1;}
  else if(button.hasAttribute('data-workload-team')&&state.role==='SUPER_ADMIN'){const id=button.dataset.workloadTeam;if(!context.data?.roster.some(r=>r.teamId===id))return;context.filters.teamId=id;context.filters.agentId='';context.filters.page=1;}
  else if(button.hasAttribute('data-workload-clear')&&state.role!=='SALES_AGENT'){context.filters.teamId='';context.filters.agentId='';context.filters.page=1;}
  else if(button.hasAttribute('data-workload-page')){const page=context.data?.pagination;if(!page)return;context.filters.page=Math.max(1,Math.min(page.pages,page.page+(button.dataset.workloadPage==='next'?1:-1)));}
  else return;
  void loadFollowUpWorkload();
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&state.screen==='dashboard'&&!state.drawer)void loadFollowUpWorkload();});

async function loadDashboard(options = {}) {
  if (!state.authUser) return;
  if (state.role === 'SALES_AGENT') { state.dashboardRecentLeadAgentId = ''; state.dashboardAgentFilter = []; }
  ensurePresenceHeartbeat();
  const actionContext = leadActionContext();
  if (actionContext) {
    ensureLeadActionRefresh();
    if (actionContext.dirty || !actionContext.data || options?.force || Date.now() - actionContext.loadedAt >= 60 * 1000) void loadLeadActionQueue();
  }
  const scheduleContext=workloadContext();
  if(scheduleContext&&(scheduleContext.dirty||!scheduleContext.data||options?.force||Date.now()-scheduleContext.loadedAt>=60*1000))void loadFollowUpWorkload();
  const cacheKey = dashboardCacheKey();
  const requestId = ++dashboardRequestId;
  const forceRefresh = Boolean(options?.force);
  if (forceRefresh) dashboardSummaryCache.delete(cacheKey);
  const cachedData = forceRefresh ? null : dashboardReadCache(cacheKey);
  const previousData = state.dashboard?.cacheKey === cacheKey ? state.dashboard.data : null;
  state.dashboard = { loading: true, error: '', data: cachedData || previousData || null, cacheKey, cacheHit: Boolean(cachedData), backgroundRefreshing: Boolean(cachedData) };
  render();
  try {
    const response = await dashboardInitialEndpoint();
    if (requestId !== dashboardRequestId || cacheKey !== dashboardCacheKey()) return;
    const normalized = normalizeDashboardData(response);
    dashboardWriteCache(normalized, cacheKey);
    state.dashboard = { loading: false, error: '', data: normalized, cacheKey, cacheHit: Boolean(cachedData), backgroundRefreshing: false };
  } catch (error) {
    if (requestId !== dashboardRequestId || cacheKey !== dashboardCacheKey()) return;
    state.dashboard = cachedData ? { loading: false, error: '', data: cachedData, cacheKey, cacheHit: true, backgroundRefreshing: false, backgroundError: error.message } : { loading: false, error: error.message, data: null, cacheKey };
  }
  render();
}

function useDashboardData(params = {}) { return { data: state.dashboard.data, isLoading: state.dashboard.loading, isError: Boolean(state.dashboard.error), error: state.dashboard.error ? new Error(state.dashboard.error) : undefined, refetch: loadDashboard, params }; }
function useDashboardSummary(params = {}) { return { ...useDashboardData(params), data: state.dashboard.data?.summary }; }
function useLeadInflow(params = {}) { return { ...useDashboardData(params), data: state.dashboard.data?.leadInflow || [] }; }
function useLeadSources(params = {}) { return { ...useDashboardData(params), data: state.dashboard.data?.leadSources || [] }; }
function useFollowUpPerformance(params = {}) { return { ...useDashboardData(params), data: state.dashboard.data?.followUpPerformance || [] }; }
function useAgentPerformance(params = {}) { return { ...useDashboardData(params), data: state.dashboard.data?.agentPerformance || [] }; }
function useConversionOverview(params = {}) { return { ...useDashboardData(params), data: state.dashboard.data?.conversionOverview || [] }; }
function useRecentLeads(params = {}) { return { ...useDashboardData(params), data: state.dashboard.data?.recentLeads || [] }; }
function useTodayFollowUps(params = {}) { return { ...useDashboardData(params), data: state.dashboard.data?.todayFollowUps || [] }; }

function dashboardCard(title, subtitle, content, className = '', headingExtra = '') { return `<article class="card dashboard-chart-card ${className}"><div class="dashboard-card-heading"><div><h3>${title}</h3><p>${subtitle}</p></div>${headingExtra}</div>${content}</article>`; }

function dashboardChartMax(values) {
  const numericValues = dashboardSafeArray(values).map(Number).filter(Number.isFinite).map(value => Math.max(0, value));
  const rawMax = Math.max(...numericValues, 0);
  if (rawMax <= 0) return 1;
  if (rawMax <= 2) return 2;
  if (rawMax <= 5) return 5;
  if (rawMax <= 10) return 10;
  if (rawMax <= 25) return 25;
  if (rawMax <= 50) return 50;
  if (rawMax <= 60) return 60;
  return Math.ceil(rawMax / 10) * 10;
}

function dashboardChartLabel(value) {
  const label = dashboardSafeString(value, '');
  const dateMatch = label.match(/^(\d{4})-(\d{2})(?:-(\d{2})(?:T(\d{2}):\d{2})?)?$/);
  if (!dateMatch) return label;
  const [, year, month, day, hour] = dateMatch;
  const monthLabel = dashboardMonths[Number(month) - 1] || month;
  if (!day) return `${monthLabel} ${year}`;
  if (!hour) return `${monthLabel} ${Number(day)}`;
  const hourNumber = Number(hour);
  const meridiem = hourNumber >= 12 ? 'PM' : 'AM';
  const displayHour = hourNumber % 12 || 12;
  return `${monthLabel} ${Number(day)} ${displayHour}:00 ${meridiem}`;
}

function dashboardLineChart(points, totalLeads = state.dashboard.data?.summary?.totalLeads ?? null) {
  points = dashboardSafeArray(points);
  const colors = dashboardChartColors();
  let values = points.map(point => dashboardNumber(point.leads));
  const total = totalLeads === null || totalLeads === undefined ? values.reduce((sum, value) => sum + Math.max(0, value), 0) : Math.max(0, dashboardNumber(totalLeads));
  if (!points.length && total > 0) { points = [{ label: 'Selected range', leads: total }]; values = [total]; }
  if (!points.length || (!values.some(value => value > 0) && total <= 0)) return '<div class="dashboard-empty dashboard-line-empty" role="status">No leads were created in this date range.</div>';
  const chartValues = points.map(point => dashboardNumber(point.leads));
  const width = 700;
  const height = 280;
  const plot = { left: 54, right: 18, top: 18, bottom: 48 };
  const plotWidth = width - plot.left - plot.right;
  const plotHeight = height - plot.top - plot.bottom;
  // Keep a stable reference axis for small ranges so Today/This Week do not
  // turn into a misleading 1–2 scale. The plotted point remains visible, and
  // larger datasets still expand beyond the reference range when necessary.
  const chartMax = Math.max(dashboardChartMax(chartValues), 60);
  const tickValues = chartMax <= 60
    ? [0, 5, 10, 20, 30, 40, 50, 60]
    : Array.from({ length: Math.round(chartMax / 10) + 1 }, (_, index) => index * 10);
  const formatTick = value => Number.isInteger(value) ? dashboardFormatNumber(value) : value.toFixed(1);
  const xFor = index => plot.left + index * (plotWidth / Math.max(chartValues.length - 1, 1));
  const yFor = value => plot.top + plotHeight - ((value / chartMax) * plotHeight);
  const coords = chartValues.map((value, index) => ({ x: xFor(index), y: yFor(value) }));
  const line = coords.map((point, index) => `${index ? 'L' : 'M'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');
  const area = `${line} L ${coords.at(-1)?.x || plot.left + plotWidth} ${plot.top + plotHeight} L ${coords[0]?.x || plot.left} ${plot.top + plotHeight} Z`;
  const grid = tickValues.map(value => { const y = yFor(value).toFixed(1); return `<line class="chart-gridline" x1="${plot.left}" x2="${plot.left + plotWidth}" y1="${y}" y2="${y}"/><text class="chart-axis-number" x="${plot.left - 10}" y="${Number(y) + 3.5}" text-anchor="end">${dashboardEscape(formatTick(value))}</text>`; }).join('');
  const labelStep = Math.max(1, Math.ceil((points.length - 1) / 6));
  const labelIndexes = points.map((_, index) => index).filter(index => index === 0 || index === points.length - 1 || index % labelStep === 0);
  const xLabels = labelIndexes.map(index => { const label = dashboardChartLabel(points[index]?.label || dashboardMonths[index] || `Point ${index + 1}`); return `<text class="chart-axis-label" x="${xFor(index)}" y="${height - 23}" text-anchor="middle">${dashboardEscape(label)}</text>`; }).join('');
  const pointCircles = coords.map((point, index) => { const label = dashboardChartLabel(points[index]?.label || dashboardMonths[index] || `Point ${index + 1}`); const value = dashboardCountLabel(chartValues[index], 'lead'); return `<circle cx="${point.x}" cy="${point.y}" r="4" style="stroke:${colors.gold}"><title>${dashboardEscape(dashboardTooltipText(label, [value]))}</title></circle>`; }).join('');
  const hotspots = coords.map((point, index) => { const label = dashboardChartLabel(points[index]?.label || dashboardMonths[index] || `Point ${index + 1}`); const value = dashboardCountLabel(chartValues[index], 'lead'); const text = dashboardTooltipText(label, [value]); const edgeClass = index === 0 ? ' is-first' : index === coords.length - 1 ? ' is-last' : ''; return `<span class="dashboard-line-hotspot dashboard-tooltip-anchor${edgeClass}" style="left:${((point.x / width) * 100).toFixed(2)}%;top:${((point.y / height) * 100).toFixed(2)}%" tabindex="0" aria-label="${dashboardEscape(text)}">${dashboardTooltip(label, [value])}</span>`; }).join('');
  return `<div class="dashboard-line-chart"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Lead inflow trend chart. Dates are shown horizontally and lead count is shown vertically."><defs><linearGradient id="lead-inflow-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="${colors.gold}" stop-opacity=".34"/><stop offset="100%" stop-color="${colors.gold}" stop-opacity=".02"/></linearGradient></defs>${grid}<line class="chart-axis" x1="${plot.left}" x2="${plot.left}" y1="${plot.top}" y2="${plot.top + plotHeight}"/><line class="chart-axis" x1="${plot.left}" x2="${plot.left + plotWidth}" y1="${plot.top + plotHeight}" y2="${plot.top + plotHeight}"/><path class="chart-area" d="${area}"/><path class="chart-line" d="${line}" style="stroke:${colors.gold}"/>${pointCircles}${xLabels}<text class="chart-axis-title chart-axis-title-y" x="14" y="${plot.top + plotHeight / 2}" text-anchor="middle" transform="rotate(-90 14 ${plot.top + plotHeight / 2})">Leads</text><text class="chart-axis-title" x="${plot.left + plotWidth / 2}" y="${height - 3}" text-anchor="middle">Date</text></svg><div class="dashboard-line-hotspots">${hotspots}</div></div>`;
}

function dashboardSourceChart(items) { items = dashboardSafeArray(items); const palette = dashboardChartColors(); const colors = [palette.gold, palette.softGold, palette.deepBrown, palette.success, palette.softBeige, palette.warning, palette.error]; const total = items.reduce((sum, item) => sum + dashboardNumber(item.percentage), 0) || 100; const visibleTotal = items.reduce((sum, item) => sum + dashboardNumber(item.count), 0); let offset = 0; const stops = items.map((item, index) => { const start = offset; offset += (dashboardNumber(item.percentage) / total) * 100; return `${colors[index % colors.length]} ${start}% ${offset}%`; }).join(', '); return `<div class="dashboard-source-layout"><div class="dashboard-donut dashboard-tooltip-anchor" style="background:conic-gradient(${stops})" tabindex="0" aria-label="${dashboardEscape(dashboardTooltipText('Visible leads', [`${dashboardFormatNumber(visibleTotal)} total`]))}"><div><strong>${dashboardEscape(dashboardFormatNumber(visibleTotal))}</strong><span>Visible leads</span></div>${dashboardTooltip('Visible leads', [`${dashboardFormatNumber(visibleTotal)} total`])}</div><div class="dashboard-source-list">${items.map((item, index) => { const percentage = dashboardNumber(item.percentage); const count = dashboardCountLabel(item.count, 'lead'); const text = dashboardTooltipText(item.source, [`${percentage}% of visible leads`, count]); return `<div class="dashboard-source-row dashboard-tooltip-anchor" tabindex="0" aria-label="${dashboardEscape(text)}"><span><i style="background:${colors[index % colors.length]}"></i>${dashboardEscape(item.source)}</span><b>${percentage}%</b>${dashboardTooltip(item.source, [`${percentage}% of visible leads`, count])}</div>`; }).join('')}</div></div>`; }

function dashboardFollowUpChart(items) { items = dashboardSafeArray(items); const max = Math.max(...items.map(item => dashboardNumber(item.count)), 1); return `<div class="dashboard-performance-list">${items.map(item => { const status = dashboardSafeString(item?.status, 'Unknown'); const count = dashboardNumber(item?.count); const percentage = dashboardNumber(item?.percentage).toFixed(0); const countLabel = dashboardCountLabel(count, 'follow-up'); const text = dashboardTooltipText(status, [countLabel, `${percentage}% of activity`]); return `<div class="dashboard-performance-row dashboard-tooltip-anchor" tabindex="0" aria-label="${dashboardEscape(text)}"><div><span>${dashboardEscape(status)}</span><small>${percentage}% of activity</small></div><div class="dashboard-performance-track"><i class="dashboard-${dashboardEscape(status.toLowerCase())}" style="width:${Math.max(3, dashboardPercent(count, max))}%"></i></div><b>${count}</b>${dashboardTooltip(status, [countLabel, `${percentage}% of activity`])}</div>`; }).join('')}</div>`; }

function dashboardAgentFilterOptions(items) { const records = dashboardSafeArray(items); const selected = dashboardSafeArray(state.dashboardAgentFilter); const allSelected = selected.includes('*') || !selected.length; const summary = allSelected ? `All users (${records.length})` : `${selected.length} selected`; return `<details class="dashboard-agent-filter"><summary>Show ${dashboardEscape(summary)} <span aria-hidden="true">⌄</span></summary><div class="dashboard-agent-filter-menu"><label><input type="checkbox" data-dashboard-agent-filter-all ${allSelected ? 'checked' : ''} /> All users</label>${records.map(item => { const id = dashboardSafeString(item.agentId, ''); const name = dashboardAgentName(item); return `<label><input type="checkbox" value="${dashboardEscape(id)}" data-dashboard-agent-filter-option ${selected.includes(id) ? 'checked' : ''} /> ${dashboardEscape(name)}</label>`; }).join('')}<div class="dashboard-agent-filter-actions"><button type="button" class="btn btn-gold btn-sm" data-dashboard-agent-filter-apply>Apply</button><button type="button" class="btn btn-secondary btn-sm" data-dashboard-agent-filter-clear>Clear</button></div></div></details>`; }
function dashboardRecentLeadAgentFilterOptions(items) { if (state.role === 'SALES_AGENT') return '<label class="dashboard-recent-agent-filter-label"><span>Assigned Agent</span><select class="select dashboard-recent-agent-filter" aria-label="Filter recent leads by assigned agent" disabled><option>My assigned leads</option></select></label>'; const records = dashboardSafeArray(items); const selected = dashboardSafeString(state.dashboardRecentLeadAgentId, ''); return `<label class="dashboard-recent-agent-filter-label"><span>Assigned Agent</span><select class="select dashboard-recent-agent-filter" data-dashboard-recent-agent-filter aria-label="Filter recent leads by assigned agent"><option value="">All agents</option>${records.map(item => { const id = dashboardSafeString(item.agentId, ''); return `<option value="${dashboardEscape(id)}" ${selected === id ? 'selected' : ''}>${dashboardEscape(dashboardAgentName(item))}</option>`; }).join('')}</select></label>`; }
function dashboardRecentLeadDateFilterOptions() { return '<span class="dashboard-filter-note">Uses the dashboard View range</span>'; }
function dashboardAgentChart(items) { items = dashboardSafeArray(items); if (!items.length) return '<div class="dashboard-empty">No users match this filter.</div>'; return `<div class="dashboard-agent-list">${items.map(item => { const agentName = dashboardAgentName(item); const agentId = dashboardSafeString(item.agentId, ''); const conversion = dashboardNumber(item.conversionRate).toFixed(1); const presence = dashboardPresenceStatus(item); const presenceLabel = presence === 'online' ? 'Online' : presence === 'away' ? 'Away' : 'Offline'; const lines = [`${presenceLabel}`, `${conversion}% conversion`, dashboardCountLabel(item.assignedLeads, 'assigned lead'), dashboardCountLabel(item.closedDeals, 'closed deal'), dashboardCountLabel(item.overdueFollowUps, 'overdue follow-up')]; const text = dashboardTooltipText(agentName, lines); return `<div class="dashboard-agent-row dashboard-tooltip-anchor" data-dashboard-agent-open="${dashboardEscape(agentId)}" role="button" tabindex="0" aria-label="Open ${dashboardEscape(agentName)} profile. ${dashboardEscape(text)}"><div class="dashboard-agent-avatar">${dashboardEscape(dashboardInitials(agentName))}</div><div class="dashboard-agent-main"><strong>${dashboardEscape(agentName)}</strong><span>${dashboardEscape(dashboardSafeString(item.teamName, 'Sales team'))} · ${dashboardCountLabel(item.assignedLeads, 'assigned lead')} · <span class="dashboard-agent-presence"><i class="presence-dot ${presence}"></i>${dashboardEscape(presenceLabel)}</span></span><div class="dashboard-agent-track"><i style="width:${Math.min(100, dashboardNumber(item.conversionRate) * 4)}%"></i></div></div>${dashboardTooltip(agentName, lines)}</div>`; }).join('')}</div>`; }

function dashboardConversionChart(items) { items = dashboardSafeArray(items); const max = Math.max(...items.map(item => dashboardNumber(item.count)), 1); return `<div class="dashboard-conversion-list">${items.map(item => { const stage = dashboardSafeString(item?.stage, 'Unknown'); const count = dashboardNumber(item?.count); const percentage = dashboardNumber(item?.percentage).toFixed(0); const countLabel = dashboardCountLabel(count, 'lead'); const text = dashboardTooltipText(stage, [countLabel, `${percentage}% of total pipeline`]); return `<div class="dashboard-conversion-row dashboard-tooltip-anchor" tabindex="0" aria-label="${dashboardEscape(text)}"><span>${dashboardEscape(stage)}</span><div><i style="width:${Math.max(2, dashboardPercent(count, max))}%"></i></div><b>${dashboardFormatNumber(count)}</b>${dashboardTooltip(stage, [countLabel, `${percentage}% of total pipeline`])}</div>`; }).join('')}</div>`; }

function dashboardRecentLeads(items) {
  items = dashboardSafeArray(items);
  if (!items.length) return '<div class="dashboard-empty">No recent leads found.</div>';
  return `<div class="table-wrap dashboard-table-wrap"><table class="dashboard-data-table"><thead><tr><th>Lead Name</th><th>Source</th><th>Interested In</th><th>Assigned Agent</th><th>Status</th><th>Created Date</th></tr></thead><tbody>${items.slice(0, 6).map(item => {
    const leadName = dashboardLeadName(item);
    const status = dashboardRecordStatus(item);
    const leadId = dashboardSafeString(dashboardValue(item, ['id', 'leadId', 'lead_id'], ''), '');
    return `<tr>
      <td data-label="Lead Name"><button class="profile-link-button" data-lead-open="${dashboardEscape(leadId)}" aria-label="Open ${dashboardEscape(leadName)} lead profile">${person(dashboardEscape(leadName), dashboardEscape(dashboardInitials(leadName)))}</button><div class="dashboard-private-phone">${dashboardPrivatePhone(item, leadName)}</div></td>
      <td data-label="Source">${dashboardEscape(dashboardSafeString(item?.source))}</td>
      <td data-label="Interested In">${dashboardEscape(dashboardSafeString(item?.interestedIn))}</td>
      <td data-label="Assigned Agent">${dashboardEscape(dashboardAgentName(item))}</td>
      <td data-label="Status">${badge(status)}</td>
      <td data-label="Created Date">${dashboardEscape(dashboardSafeString(item?.createdAt, 'No date'))}</td>
    </tr>`;
  }).join('')}</tbody></table></div>`;
}

function dashboardFollowUpDateLabel(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dashboardSafeString(value, 'No date');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return dashboardSafeString(value, 'No date');
  return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(date);
}
function dashboardFollowUpDueLabel(item) {
  const dueDate = dashboardSafeString(item?.dueDate, 'No date');
  const dueTime = dashboardSafeString(item?.dueTime, 'No time');
  return dueDate === 'No date' ? dueTime : `${dashboardFollowUpDateLabel(dueDate)} · ${dueTime}`;
}
function dashboardTodayFollowUps(items) { items = dashboardSafeArray(items); if (!items.length) { const range = dashboardDateRangeLabel(); return `<div class="dashboard-empty">${range === 'Today' ? 'No follow-ups due today.' : `No follow-ups found for ${range.toLowerCase()}.`}</div>`; } return `<div class="dashboard-followup-list">${items.slice(0, 6).map(item => { const status = dashboardRecordStatus(item); const id = dashboardSafeString(item?.id, ''); const customer = dashboardCustomerName(item); const due = dashboardFollowUpDueLabel(item); return `<div class="dashboard-followup-row ${status === 'Overdue' ? 'is-overdue' : ''}" ${id ? `data-dashboard-followup-open="${dashboardEscape(id)}" role="button" tabindex="0" aria-label="Open follow-up for ${dashboardEscape(customer)} due ${dashboardEscape(due)}"` : ''}><div class="dashboard-followup-time">${dashboardEscape(due)}</div><div class="dashboard-followup-main"><strong>${dashboardEscape(customer)}</strong><span>${dashboardEscape(dashboardSafeString(item?.followUpType))} · ${dashboardEscape(dashboardAgentName(item))}</span></div><div>${badge(status)}</div></div>`; }).join('')}</div>`; }

function dashboardQuickActions(actions) {
  return `<div class="dashboard-quick-actions" data-dashboard-action-count="${actions.length}" role="group" aria-label="Quick actions">${actions.map(([screen, label], index) => `<button type="button" class="btn ${index === 0 ? 'btn-gold' : 'btn-secondary'}" data-screen="${screen}"><span class="dashboard-action-label">${dashboardEscape(label)}</span><span class="dashboard-action-arrow" aria-hidden="true">${icons.arrow}</span></button>`).join('')}</div>`;
}

function dashboardNewLeadDateFilter() {
  // When the user opens a custom range editor but has not applied it, the
  // card still describes the last successfully loaded dashboard range. Use
  // its request key instead of the uncommitted editor selection.
  let range = state.dashboardDateRange || 'this_month';
  let start = state.dashboardCustomStart || '';
  let end = state.dashboardCustomEnd || '';
  if (state.dashboard?.data && state.dashboard.cacheKey) {
    try {
      const key = JSON.parse(state.dashboard.cacheKey);
      if (Array.isArray(key)) [range, start, end] = key.slice(3, 6);
    } catch { /* fall back to the dashboard view */ }
  }
  if (!['all', 'today', 'this_week', 'this_month', 'last_month', 'custom'].includes(range)) range = 'this_month';
  if (range !== 'custom') return { dateRange: range, startDate: '', endDate: '' };
  // Match the dashboard API custom-range rules, including one-sided, blank,
  // and reversed dates, rather than silently widening the registry to all dates.
  const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(part => [part.type, part.value]));
  const today = window.AureumDateFilter?.today?.() || `${parts.year}-${parts.month}-${parts.day}`;
  start = valid(state.dashboard?.data?.meta?.startDate) ? state.dashboard.data.meta.startDate : valid(start) ? start : today;
  end = valid(state.dashboard?.data?.meta?.endDate) ? state.dashboard.data.meta.endDate : valid(end) ? end : start;
  if (end < start) [start, end] = [end, start];
  return { dateRange: 'custom', startDate: start, endDate: end };
}

function dashboardNavigateFromKpi(element) {
  const screen = element.dataset.dashboardKpiScreen; const filter = element.dataset.dashboardKpiFilter || '';
  const newLeadDrilldown = (screen === 'leads' || screen === 'my-leads') && filter === 'New';
  if (newLeadDrilldown) {
    state.leadFilters = { q: '', status: '', statusTag: ['New'], temperature: '', recentTaskType: '', recentTaskSubtype: '', source: '', origin: '', societySource: '', interest: '', propertyType: '', agentId: '', assignment: '', clientType: '', city: '', ...dashboardNewLeadDateFilter() };
    state.leadModule ||= {};
    state.leadModule.pagination = { ...(state.leadModule.pagination || {}), page: 1 };
    state.leadModule.dateFilterDraft = null;
    if (state.leads) state.leads = { ...state.leads, loading: true, error: '', items: [], meta: null };
  } else if (screen === 'leads' || screen === 'my-leads') state.leadFilters = { ...(state.leadFilters || {}), status: ['today', 'overdue'].includes(filter) ? '' : filter, statusTag: '' };
  if (screen === 'follow-ups') { state.followupDateFilter = filter || 'all'; state.followupTab = 'all'; }
  navigate(screen);
  const queryKey = screen === 'follow-ups' ? 'filter' : filter === 'New' ? 'statusTag' : filter ? 'status' : '';
  if (newLeadDrilldown) {
    const query = new URLSearchParams({ statusTag: 'New', dateRange: state.leadFilters.dateRange });
    if (state.leadFilters.dateRange === 'custom') { query.set('startDate', state.leadFilters.startDate); query.set('endDate', state.leadFilters.endDate); }
    window.history.replaceState({}, '', `${routePaths[screen]}?${query.toString()}`);
  } else if (queryKey) window.history.replaceState({}, '', `${routePaths[screen]}?${queryKey}=${encodeURIComponent(filter)}`);
}

function bindDashboardModuleEvents() {
  if (window.aureumDashboardEventsBound) return;
  window.aureumDashboardEventsBound = true;
  document.addEventListener('click', event => {
    const agent = event.target.closest?.('[data-dashboard-agent-open]');
    if (agent) { window.aureumOpenReportAgent?.(agent.dataset.dashboardAgentOpen); return; }
    const followUp = event.target.closest?.('[data-dashboard-followup-open]');
    if (followUp) { window.openFollowup?.(followUp.dataset.dashboardFollowupOpen); return; }
    const kpi = event.target.closest?.('[data-dashboard-kpi]');
    if (kpi) { dashboardNavigateFromKpi(kpi); return; }
    const apply = event.target.closest?.('[data-dashboard-apply-range]');
    if (apply) { state.dashboardCustomStart = document.querySelector('[data-dashboard-start]')?.value || ''; state.dashboardCustomEnd = document.querySelector('[data-dashboard-end]')?.value || ''; loadDashboard(); return; }
    const clear = event.target.closest?.('[data-dashboard-clear-range]');
    if (clear) { state.dashboardDateRange = 'this_month'; state.dashboardCustomStart = ''; state.dashboardCustomEnd = ''; loadDashboard(); }
    const applyAgentFilter = event.target.closest?.('[data-dashboard-agent-filter-apply]');
    if (applyAgentFilter) { const all = document.querySelector('[data-dashboard-agent-filter-all]'); state.dashboardAgentFilter = all?.checked ? ['*'] : [...document.querySelectorAll('[data-dashboard-agent-filter-option]:checked')].map(input => input.value).filter(Boolean); render(); return; }
    const clearAgentFilter = event.target.closest?.('[data-dashboard-agent-filter-clear]');
    if (clearAgentFilter) { state.dashboardAgentFilter = []; render(); return; }
  });
  document.addEventListener('change', event => { if (event.target.matches?.('[data-dashboard-date-range]')) { state.dashboardDateRange = event.target.value; if (state.dashboardDateRange === 'custom') render(); else loadDashboard(); } if (state.role !== 'SALES_AGENT' && event.target.matches?.('[data-dashboard-recent-agent-filter]')) { state.dashboardRecentLeadAgentId = event.target.value || ''; loadDashboard({ force: true }); } if (event.target.matches?.('[data-dashboard-agent-filter-all]') && event.target.checked) document.querySelectorAll('[data-dashboard-agent-filter-option]').forEach(input => { input.checked = false; }); if (event.target.matches?.('[data-dashboard-agent-filter-option]') && event.target.checked) { const all = document.querySelector('[data-dashboard-agent-filter-all]'); if (all) all.checked = false; } });
  document.addEventListener('keydown', event => { if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-dashboard-kpi]')) { event.preventDefault(); dashboardNavigateFromKpi(event.target); } });
  document.addEventListener('keydown', event => { if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-dashboard-followup-open]')) { event.preventDefault(); window.openFollowup?.(event.target.dataset.dashboardFollowupOpen); } });
}

function renderDashboard() {
  const role = dashboardRole(); const data = state.dashboard.data ? normalizeDashboardData(state.dashboard.data) : null;
  if (state.dashboard.loading && !data) return `${renderLeadActionCenter()}<section class="dashboard-loading-grid"><div class="dashboard-skeleton dashboard-skeleton-banner"></div><div class="dashboard-skeleton dashboard-skeleton-kpis"></div><div class="dashboard-skeleton dashboard-skeleton-charts"></div></section>`;
  if (state.dashboard.error && !data) return `${renderLeadActionCenter()}<section class="dashboard-error card"><div class="dashboard-error-mark">!</div><h2>Unable to load dashboard data</h2><p>${dashboardEscape(state.dashboard.error)} Please try again.</p><button class="btn btn-gold" data-reload-dashboard>Try again</button></section>`;
  const baseData = data || normalizeDashboardData({}); const dashboardData = dashboardFilteredRecords(baseData); const isAgent = state.role === 'SALES_AGENT'; const actions = dashboardQuickActions(role.quickActions); const refresh = '<button class="btn btn-secondary btn-sm" data-reload-dashboard>Refresh dashboard</button>'; const allAgentPerformance = dashboardSafeArray(dashboardData.agentPerformance); const availableAgentIds = new Set(allAgentPerformance.map(item => dashboardSafeString(item.agentId, ''))); if (state.dashboardRecentLeadAgentId && !availableAgentIds.has(state.dashboardRecentLeadAgentId)) state.dashboardRecentLeadAgentId = ''; const selectedAgents = dashboardSafeArray(state.dashboardAgentFilter).filter(id => id === '*' || availableAgentIds.has(id)); if (selectedAgents.length !== dashboardSafeArray(state.dashboardAgentFilter).length) state.dashboardAgentFilter = selectedAgents; const agentPerformance = selectedAgents.includes('*') || !selectedAgents.length ? allAgentPerformance : allAgentPerformance.filter(item => selectedAgents.includes(dashboardSafeString(item.agentId, ''))); const selectedRecentAgent = allAgentPerformance.find(item => dashboardSafeString(item.agentId, '') === state.dashboardRecentLeadAgentId); const recentLeads = state.dashboardRecentLeadAgentId ? dashboardData.recentLeads.filter(item => dashboardSafeString(item.assignedAgentId, '') === state.dashboardRecentLeadAgentId || (selectedRecentAgent && dashboardSafeString(item.assignedAgent, '') === dashboardAgentName(selectedRecentAgent))) : dashboardData.recentLeads;
  return `<section class="dashboard-welcome"><div><div class="eyebrow">✦ The Perfect Blend of Serenity and Luxury</div><h2>Welcome back, ${dashboardEscape(dashboardWelcomeName(role))}</h2></div><div class="dashboard-welcome-side"><div class="dashboard-welcome-actions">${refresh}${dashboardDateFilter()}</div><div class="dashboard-welcome-mark">A</div></div></section>${renderLeadActionCenter()}<section class="dashboard-kpi-grid">${dashboardSummaryKpis(dashboardData.summary, state.role)}</section><section class="dashboard-chart-grid">${dashboardCard('Lead Inflow Trend', `${dashboardDateRangeLabel()} inquiry velocity across the permitted scope`, dashboardLineChart(dashboardData.leadInflow), 'dashboard-chart-wide')}${dashboardCard('Lead Sources', 'Acquisition channels distribution', dashboardSourceChart(dashboardData.leadSources))}</section><section class="dashboard-chart-grid">${dashboardCard('Follow-up Performance', 'Scheduled advisor client resolution', dashboardFollowUpChart(dashboardData.followUpPerformance))}${!isAgent ? dashboardCard('Agent Performance', 'Live CRM presence and conversion across permitted advisors', dashboardAgentChart(agentPerformance), '', dashboardAgentFilterOptions(allAgentPerformance)) : dashboardCard('Conversion Overview', 'Funnel progression from inquiry to booking', dashboardConversionChart(dashboardData.conversionOverview))}</section>${!isAgent ? `<section class="dashboard-chart-grid">${dashboardCard('Conversion Overview', 'Funnel progression from inquiry to booking', dashboardConversionChart(dashboardData.conversionOverview))}<div class="card dashboard-actions-card"><div class="dashboard-card-heading"><div><h3>Quick Actions</h3><p>Move from insight to the next best action.</p></div></div>${actions}</div></section>` : `<section class="card dashboard-actions-card" style="margin-top:18px"><div class="dashboard-card-heading"><div><h3>Quick Actions</h3><p>Keep today’s assigned relationships moving.</p></div></div>${actions}</section>`}<section class="dashboard-content-grid"><div class="card dashboard-table-card"><div class="dashboard-card-heading"><div><h3>Recent Leads</h3><p>Latest permitted investor inquiries.</p></div><div class="dashboard-card-heading-actions">${dashboardRecentLeadAgentFilterOptions(allAgentPerformance)}${dashboardRecentLeadDateFilterOptions()}<button class="section-link" data-screen="${isAgent ? 'my-leads' : 'leads'}">View all ${icons.arrow}</button></div></div>${dashboardRecentLeads(recentLeads)}</div><div class="card dashboard-followup-card"><div class="dashboard-card-heading"><div><h3>${dashboardDateRangeLabel()} Follow-ups</h3><p>${isAgent ? 'Your scheduled client touchpoints.' : 'Scheduled team touchpoints.'}</p></div><select class="select dashboard-followup-range-select" data-dashboard-date-range aria-label="Follow-up period"><option value="all" ${state.dashboardDateRange === 'all' ? 'selected' : ''}>All dates</option><option value="today" ${state.dashboardDateRange === 'today' ? 'selected' : ''}>Today</option><option value="this_week" ${state.dashboardDateRange === 'this_week' ? 'selected' : ''}>This Week</option><option value="this_month" ${state.dashboardDateRange === 'this_month' ? 'selected' : ''}>This Month</option><option value="last_month" ${state.dashboardDateRange === 'last_month' ? 'selected' : ''}>Last Month</option><option value="custom" ${state.dashboardDateRange === 'custom' ? 'selected' : ''}>Custom Range</option></select></div>${dashboardTodayFollowUps(dashboardData.todayFollowUps)}</div></section>`;
}

bindDashboardModuleEvents();
window.invalidateDashboardCache = invalidateDashboardCache;
window.dashboardContracts = { dashboardRoleConfig, DASHBOARD_CACHE_TTL_MS, dashboardSafeString, dashboardSafeArray, dashboardLeadName, dashboardCustomerName, dashboardAgentName, dashboardInitials, dashboardWelcomeName, dashboardChartMax, dashboardChartLabel, dashboardLineChart, dashboardCacheKey, dashboardReadCache, dashboardWriteCache, invalidateDashboardCache, normalizeDashboardData, dashboardFollowUpDateLabel, dashboardFollowUpDueLabel, dashboardTodayFollowUps, useDashboardData, useDashboardSummary, useLeadInflow, useLeadSources, useFollowUpPerformance, useAgentPerformance, useConversionOverview, useRecentLeads, useTodayFollowUps };
