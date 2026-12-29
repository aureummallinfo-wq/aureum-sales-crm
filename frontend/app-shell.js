const app = document.querySelector('#app');
const API_BASE_URL = String(window.__AUREUM_API_BASE_URL__ || '').replace(/\/+$/, '');
function apiUrl(path) { if (/^https?:\/\//i.test(path)) return path; const normalized = path.startsWith('/') ? path : `/${path}`; return `${API_BASE_URL}${normalized}`; }

const icons = {
  dashboard: window.AureumUI?.icon('home'), leads: window.AureumUI?.icon('chart'), customers: window.AureumUI?.icon('users'), followups: window.AureumUI?.icon('calendar'), reports: window.AureumUI?.icon('chart'), agents: window.AureumUI?.icon('users'), settings: window.AureumUI?.icon('settings'), search: window.AureumUI?.icon('search'), bell: window.AureumUI?.icon('bell'), plus: window.AureumUI?.icon('plus'), arrow: window.AureumUI?.icon('arrow'), close: window.AureumUI?.icon('close'), lock: window.AureumUI?.icon('shield'), eye: window.AureumUI?.icon('eye'), eyeOff: window.AureumUI?.icon('eyeOff'), key: window.AureumUI?.icon('key'), mail: window.AureumUI?.icon('mail'), calendar: window.AureumUI?.icon('calendar'), filter: '≡', phone: window.AureumUI?.icon('phone'), whatsapp: '?'
};
const navigationIconKeys = Object.freeze({
  dashboard: 'dashboard', reports: 'chart', customers: 'users', leads: 'records',
  'my-leads': 'records', 'lead-bank': 'database', 'follow-ups': 'calendar',
  'meta-inbox': 'inbox', 'add-lead': 'plus', agents: 'team', users: 'team',
  'my-account': 'user', tasks: 'tasks', 'access-control': 'shield', settings: 'settings'
});
const icon = (name) => `<span class="nav-icon" aria-hidden="true">${icons[name] || window.AureumUI?.icon(name) || ''}</span>`;
const navigationIcon = (screen, fallback) => `<span class="nav-icon" aria-hidden="true">${window.AureumUI?.icon(navigationIconKeys[screen] || fallback) || ''}</span>`;

// HR routes must be known before authentication boot resolves the current URL.
// Feature modules may render these screens, but the application shell remains the
// single owner of URL-to-screen routing and baseline authorization.
const HR_ROUTE_PATHS = Object.freeze({
  'hr-overview': '/hr',
  'hr-approvals': '/hr/approvals',
  'hr-onboarding': '/hr/onboarding',
  'hr-offboarding': '/hr/offboarding',
  'hr-audit': '/hr/audit',
  'hr-compliance': '/hr/compliance',
  'hr-assets': '/hr/assets',
  'hr-employees': '/hr/employees',
  'hr-roster': '/hr/roster',
  'hr-attendance': '/hr/attendance',
  'hr-corrections': '/hr/corrections',
  'hr-overtime': '/hr/overtime',
  'hr-shift-swaps': '/hr/shift-swaps',
  'hr-leave': '/hr/leave',
  'hr-leave-quotas': '/hr/leave-quotas',
  'hr-payroll': '/hr/payroll',
  'hr-reports': '/hr/reports',
  'hr-devices': '/hr/devices'
});
const HR_SCREEN_IDS = Object.freeze(Object.keys(HR_ROUTE_PATHS));
window.AureumHrRouteRegistry = Object.freeze({ paths: HR_ROUTE_PATHS, screens: HR_SCREEN_IDS });

const routePermissions = {
  dashboard: ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'HR', 'PROJECT_MANAGER'],
  leads: ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'],
  'my-leads': ['SALES_AGENT'],
  'lead-bank': ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'PROJECT_MANAGER'],
  'add-lead': ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'PROJECT_MANAGER'],
  customers: ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'PROJECT_MANAGER'],
  'follow-ups': ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'HR', 'PROJECT_MANAGER'],
  tasks: ['SALES_AGENT', 'HR'],
  'hr-overview': ['HR'],
  'hr-approvals': ['HR'],
  'hr-onboarding': ['HR'],
  'hr-offboarding': ['HR'],
  'hr-audit': ['HR'],
  'hr-compliance': ['HR'],
  'hr-assets': ['HR'],
  'hr-employees': ['HR'],
  'hr-roster': ['HR'],
  'hr-attendance': ['HR'],
  'hr-corrections': ['HR'],
  'hr-overtime': ['HR'],
  'hr-shift-swaps': ['HR'],
  'hr-leave': ['HR'],
  'hr-leave-quotas': ['HR'],
  'hr-payroll': ['HR'],
  'hr-reports': ['HR'],
  'hr-devices': ['HR'],
  reports: ['SUPER_ADMIN', 'SALES_MANAGER', 'HR', 'PROJECT_MANAGER'],
  'meta-inbox': ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'],
  agents: ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'],
  users: ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'],
  'access-control': ['SUPER_ADMIN'],
  'my-account': ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'HR', 'PROJECT_MANAGER'],
  'change-password': ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'HR', 'PROJECT_MANAGER'],
  'access-denied': ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'HR', 'PROJECT_MANAGER'],
  settings: ['SUPER_ADMIN']
};
const retiredScreensByRole = Object.freeze({
  SUPER_ADMIN: Object.freeze(['my-leads', 'tasks']),
  SALES_MANAGER: Object.freeze(['my-leads', 'tasks']),
  PROJECT_MANAGER: Object.freeze(['my-leads', 'tasks'])
});
const REPORT_NAV_SECTIONS = Object.freeze([
  { key: 'activity', label: 'Activity Report', path: '/reports/activity' },
  { key: 'kpi', label: 'KPI Report', path: '/reports/kpi' },
  { key: 'working', label: 'Working Report', path: '/reports/working' }
]);
const REPORT_SECTION_PATHS = Object.freeze(Object.fromEntries(REPORT_NAV_SECTIONS.map(section => [section.key, section.path])));
function reportSectionForLocation(pathname = window.location?.pathname || '', search = window.location?.search || '') {
  const matched = REPORT_NAV_SECTIONS.find(section => section.path === String(pathname || '').replace(/\/+$/, ''));
  if (matched) return matched.key;
  if (/^\/reports\/?$/.test(String(pathname || ''))) {
    const legacy = new URLSearchParams(search || '').get('report_section');
    if (REPORT_SECTION_PATHS[legacy]) return legacy;
  }
  return 'activity';
}
const routePaths = { dashboard: '/dashboard', leads: '/all-leads', 'my-leads': '/my-leads', 'lead-bank': '/lead-bank', 'meta-inbox': '/meta-inbox', 'add-lead': '/add-lead', customers: '/customers', 'follow-ups': '/follow-ups', tasks: '/tasks', reports: REPORT_SECTION_PATHS.activity, agents: '/users', 'access-control': '/access-control', 'my-account': '/my-account', 'change-password': '/change-password', 'access-denied': '/access-denied', settings: '/settings', ...(window.AureumHrRouteRegistry?.paths || {}) };
const screenForPath = Object.fromEntries(Object.entries(routePaths).map(([screen, path]) => [path, screen]));
screenForPath['/reports'] = 'reports';
REPORT_NAV_SECTIONS.forEach(section => { screenForPath[section.path] = 'reports'; });
screenForPath['/meta-intake'] = 'meta-inbox';
screenForPath['/access-denied'] = 'unauthorized';
function routeScreenForLocation(pathname = window.location?.pathname || '') {
  const normalized = String(pathname || '').replace(/\/+$/, '') || '/';
  return screenForPath[normalized] || 'dashboard';
}

const API_REQUEST_TIMEOUT_MS = 20000;
const API_CACHE = new Map();
const API_INFLIGHT = new Map();
let apiDataRevision = 0;
let portalSessionRevision = 0;
function defaultApiCacheTtl(path, method) {
  if (!['GET', 'HEAD'].includes(method)) return 0;
  const pathname = String(path || '').split('?')[0];
  if (pathname.startsWith('/api/auth/') || pathname.includes('/download')) return 0;
  if (pathname === '/api/search' || pathname.startsWith('/api/notifications')) return 5000;
  if (pathname.startsWith('/api/dashboard/')) return 30000;
  if (pathname.startsWith('/api/account/preferences/') || pathname.startsWith('/api/users') || pathname.startsWith('/api/agents')) return 60000;
  return 15000;
}
function portalUserScope(user) {
  return JSON.stringify([user?.workspace_id || user?.workspaceId || '', user?.id || user?.db_id || '', user?.role || '', user?.team_id || '']);
}
function portalAccessScope(user) { return JSON.stringify([portalUserScope(user), user?.screenAccess || user?.screen_access || []]); }
function portalSessionKey() { return `${API_BASE_URL}:${portalSessionRevision}:${portalAccessScope(state.authUser)}`; }
window.aureumPortalSessionKey = portalSessionKey;
function apiCacheKey(path, requestOptions = {}) {
  const method = String(requestOptions.method || 'GET').toUpperCase();
  return `${portalSessionKey()}:${method}:${apiUrl(path)}`;
}
function apiInvalidateCache(pathPrefix = '') {
  apiDataRevision += 1;
  const prefix = String(pathPrefix || '');
  for (const key of API_CACHE.keys()) {
    if (!prefix || key.includes(apiUrl(prefix))) API_CACHE.delete(key);
  }
}
window.apiInvalidateCache = apiInvalidateCache;
async function apiFetch(path, options = {}) {
  const sessionKey = portalSessionKey();
  const dataRevision = apiDataRevision;
  // Some POST requests (for example, the online-presence heartbeat) do not
  // change CRM business data.  They must not invalidate every list cache or
  // force in-flight screens to reload.
  const { cacheTtl: requestedCacheTtl, force = false, invalidateCache = true, timeoutMs: requestedTimeoutMs, ...requestOptions } = options;
  const timeoutMs = Number.isFinite(Number(requestedTimeoutMs)) && Number(requestedTimeoutMs) > 0 ? Number(requestedTimeoutMs) : API_REQUEST_TIMEOUT_MS;
  const method = String(requestOptions.method || 'GET').toUpperCase();
  const cacheTtl = requestedCacheTtl === undefined ? defaultApiCacheTtl(path, method) : Number(requestedCacheTtl);
  const cacheable = method === 'GET' && Number(cacheTtl) > 0;
  const mutation = !['GET', 'HEAD'].includes(method) && typeof requestOptions.body === 'string';
  const key = cacheable ? apiCacheKey(path, requestOptions) : mutation ? `${apiCacheKey(path, requestOptions)}:${requestOptions.body}` : '';
  if (mutation && API_INFLIGHT.has(key)) return API_INFLIGHT.get(key);
  if (cacheable && !force) {
    const cached = API_CACHE.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.body;
    if (cached) API_CACHE.delete(key);
    if (API_INFLIGHT.has(key)) return API_INFLIGHT.get(key);
  }
  const request = (async () => {
    const controller = requestOptions.signal ? null : new AbortController();
    const timeoutId = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
    let response, body;
    try {
      response = await fetch(apiUrl(path), {
        credentials: 'include',
        ...requestOptions,
        headers: { 'Content-Type': 'application/json', ...(requestOptions.headers || {}), ...(state.authUser ? { 'X-Aureum-Portal-Scope': portalUserScope(state.authUser) } : {}) },
        ...(controller ? { signal: controller.signal } : {})
      });
      try {
        body = await response.json();
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid response');
      }
      catch (error) {
        if (controller?.signal.aborted || error?.name === 'AbortError') throw error;
        body = {};
        if (response.ok) throw new Error('The server returned an unreadable response. Please refresh this screen.');
      }
    } catch (error) {
      if (controller?.signal.aborted || error?.name === 'AbortError') {
        const failure = new Error(mutation ? 'The save could not be confirmed. Refresh the record before trying again.' : 'The request timed out. Please try again.');
        failure.code = mutation ? 'SAVE_UNCONFIRMED' : 'REQUEST_TIMEOUT';
        throw failure;
      }
      if (mutation) { const failure = new Error('The save could not be confirmed. Refresh the record before trying again.'); failure.code = 'SAVE_UNCONFIRMED'; throw failure; }
      throw error;
    } finally { if (timeoutId) window.clearTimeout(timeoutId); }
    // A response from a previous account must never repopulate the current portal.
    if (sessionKey !== portalSessionKey()) throw new Error('The signed-in account changed. Please retry.');
    if ((response.status === 401 || body.code === 'PORTAL_SESSION_CHANGED') && state?.authUser && state.screen !== 'login') {
      window.aureumStopNotificationPolling?.();
      state.authUser = null;
      state.ready = true;
      state.screen = 'login';
      state.drawer = null;
      state.loginError = body.code === 'PORTAL_SESSION_CHANGED' ? 'The account for this tab changed. Please sign in again.' : 'Your session has expired. Please sign in again.';
      window.history.replaceState({}, '', '/');
      if (typeof render === 'function') render();
    }
    if (!response.ok) {
      const error = new Error(body.error || (response.status >= 500 ? 'The service is temporarily unavailable. Please try again.' : 'Request failed'));
      error.status = response.status;
      error.code = body.code || '';
      error.details = body;
      error.retryAfter = Number(response.headers?.get('retry-after') || body.retryAfter || 0);
      error.requestId = response.headers?.get('x-request-id') || body.requestId || '';
      throw error;
    }
    // A GET started before a successful mutation must never repaint old data.
    if (method === 'GET' && dataRevision !== apiDataRevision) return apiFetch(path,{...options,force:true});
    if (cacheable) API_CACHE.set(key, { expiresAt: Date.now() + Number(cacheTtl), body });
    if (method !== 'GET' && method !== 'HEAD' && invalidateCache) {
      apiInvalidateCache();
      window.invalidateDashboardCache?.();
      const record=body.data;
      if (record && (record.customer_status === 'Not Interested' || record.status === 'Not Interested')) {
        const customerPath=/\/customers\//.test(path);
        const leadId=customerPath ? record.lead_id : record.id;
        const customerId=customerPath ? record.id : record.customer_id;
        if(state.followups?.items) state.followups.items=state.followups.items.filter(f=>f.lead_id!==leadId && (!customerId || f.customer_id!==customerId));
        for(const item of state.leads?.items || []) if(item.id===leadId) Object.assign(item,{status:'Not Interested',next_follow_up_at:null});
        for(const item of state.customers?.items || []) if(item.id===customerId || item.lead_id===leadId) Object.assign(item,{customer_status:'Not Interested',status:'Not Interested',next_follow_up_at:null});
        window.dispatchEvent(new CustomEvent('aureum:opportunity-closed',{detail:{leadId,customerId}}));
      }
    }
    window.AureumSidebarBadges?.observeResponse(path, method, body);
    return body;
  })();
  if (cacheable || mutation) API_INFLIGHT.set(key, request);
  try { return await request; } finally { if ((cacheable || mutation) && API_INFLIGHT.get(key) === request) API_INFLIGHT.delete(key); }
}

function recoveryEscape(value) { return String(value || '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character])); }
function renderPortalStartupError() {
  return `<div class="loading-screen"><section class="card empty-state" role="alert"><h1>CRM temporarily unavailable</h1><p>${recoveryEscape(state.startupError)}</p><button type="button" class="btn btn-gold" data-retry-portal>Try again</button></section></div>`;
}
function renderPortalContent() {
  // Evaluate only the active screen. A dashboard rendering error must not
  // execute again when a user opens a healthy screen such as Customers.
  try {
    if (HR_SCREEN_IDS.includes(state.screen)) {
      return `<section class="card card-pad"><div class="eyebrow">HR Portal</div><h1>Preparing HR workspace</h1><p class="page-subtitle">Loading the protected HR screen…</p></section>`;
    }
    switch (state.screen) {
      case 'leads': return renderLeads(false);
      case 'my-leads': return renderLeads(true);
      case 'lead-bank': return window.renderLeadBank ? window.renderLeadBank() : pageHeader('Sales resource', 'Lead Bank', 'Loading protected member inventory.', '') + '<section class="card card-pad"><div class="empty-state">Loading Lead Bank…</div></section>';
      case 'meta-inbox': return window.renderMetaIntake ? window.renderMetaIntake() : renderDashboard();
      case 'add-lead': return renderAddLead();
      case 'customers': return renderCustomers();
      case 'follow-ups': return renderFollowups();
      case 'tasks': return renderTasks();
      case 'reports': return renderReports();
      case 'agents': return typeof renderUsers === 'function' ? renderUsers() : renderAgents();
      case 'access-control': return typeof renderAccessControl === 'function' ? renderAccessControl() : renderDashboard();
      case 'my-account': return renderMyAccount();
      case 'change-password': return renderChangePassword();
      case 'settings': return renderSettings();
      default: return renderDashboard();
    }
  } catch (error) {
    console.error('CRM screen rendering failed:', state.screen, error.name);
    return '<section class="card empty-state" role="alert"><h2>This screen could not be displayed</h2><p>Try refreshing its data, or open another section from the sidebar.</p><button type="button" class="btn btn-secondary" data-retry-screen>Retry this screen</button></section>';
  }
}
function renderProtectedDrawer(renderer) {
  try { return renderer(); }
  catch (error) {
    console.error('CRM drawer rendering failed:', state.drawer, error.name);
    return '<div class="drawer-backdrop" data-recovery-close-drawer></div><aside class="drawer" role="alert"><div class="drawer-header"><h2>This record could not be displayed</h2><button type="button" class="drawer-close" aria-label="Close record" data-recovery-close-drawer>x</button></div><div class="drawer-section">Close this record and try opening it again.</div></aside>';
  }
}
document.addEventListener?.('click', event => {
  const button = event.target?.closest?.('[data-retry-portal], [data-retry-screen], [data-recovery-close-drawer]');
  if (!button) return;
  event.preventDefault();
  if (button.hasAttribute('data-retry-portal')) { window.aureumRetryPortal?.(); return; }
  if (button.hasAttribute('data-recovery-close-drawer')) { state.drawer = null; render(); return; }
  navigate(state.screen);
});


const leadRows = [
  { name: 'Ahmed Khan', initials: 'AK', meta: '*** *** 9100 ? Lahore', interest: '1 Bed Apartment', budget: 'PKR 25M', source: 'Website', agent: 'Ali Raza', status: 'Hot', tag: 'High intent', next: 'Today ? 4:00 PM', contacted: 'Today' },
  { name: 'Sara Malik', initials: 'SM', meta: '*** *** 8921 ? Lahore', interest: 'Commercial Shop', budget: 'PKR 35M', source: 'WhatsApp', agent: 'Hamza Khan', status: 'New', tag: 'Commercial investor', next: 'Tomorrow ? 11:00 AM', contacted: 'Not contacted' },
  { name: 'Usman Ali', initials: 'UA', meta: '*** *** 2834 ? Islamabad', interest: 'Corporate Office', budget: 'PKR 40M', source: 'Partner', agent: 'Unassigned', status: 'Follow-up', tag: 'Office buyer', next: 'Oct 10 ? 10:30 AM', contacted: 'Yesterday' },
  { name: 'Fatima Ahmed', initials: 'FA', meta: '*** *** 1045 ? Lahore', interest: '2 Bed Apartment', budget: 'PKR 32M', source: 'Facebook', agent: 'Sara Ahmed', status: 'Visit', tag: 'VIP showing', next: 'Today ? 6:00 PM', contacted: 'Today' },
  { name: 'Bilal Hussain', initials: 'BH', meta: '*** *** 2384 ? Faisalabad', interest: 'Hotel Room', budget: 'PKR 50M', source: 'Website', agent: 'Ayesha Noor', status: 'Negotiation', tag: 'Investor', next: 'Oct 09 ? 2:00 PM', contacted: 'Yesterday' },
  { name: 'Zoya Tariq', initials: 'ZT', meta: '*** *** 4789 ? Lahore', interest: 'Food Court Space', budget: 'PKR 28M', source: 'Walk-in', agent: 'Ali Raza', status: 'Contacted', tag: 'Retail VIP', next: 'Oct 11 ? 12:00 PM', contacted: '2 days ago' }
];

const followups = [
  { time: '10:00 AM', name: 'Ahmed Khan', type: 'Phone call', agent: 'Ali Raza', status: 'Pending', priority: 'High', copy: 'Discuss Floor 4 suite booking' },
  { time: '12:30 PM', name: 'Sara Malik', type: 'WhatsApp', agent: 'Hamza Khan', status: 'Pending', priority: 'Medium', copy: 'Send commercial payment schedule' },
  { time: '03:00 PM', name: 'Usman Ali', type: 'Plan review', agent: 'Sara Ahmed', status: 'Overdue', priority: 'High', copy: 'Escrow installment milestone' },
  { time: '05:00 PM', name: 'Fatima Ahmed', type: 'Confirmation', agent: 'Ayesha Noor', status: 'Completed', priority: 'VIP', copy: 'On-site gallery booking' }
];

const state = {
  screen: 'dashboard',
  role: 'SUPER_ADMIN',
  authUser: null,
  ready: false,
  dashboard: { loading: true, error: '', data: null },
  leads: { loading: false, error: '', items: [] },
  leadFilters: { q: '', status: '', temperature: '', recentTaskType: '', recentTaskSubtype: '', source: '', origin: '', interest: '', propertyType: '', agentId: '', assignment: '', clientType: '', city: '', dateRange: 'all', startDate: '', endDate: '' },
  leadDetail: null,
  customers: { loading: false, error: '', items: [] },
  followups: { loading: false, error: '', items: [], lastSuccessfulAt: 0 },
  sidebarCounts: {},
  tasks: { loading: false, error: '', items: [], users: [], filters: { status: 'all', priority: 'all', assignedTo: 'all', search: '' }, formOpen: false, editing: null },
  followupTab: 'all',
  followupDateFilter: 'all',
  followupMode: '',
  customerTab: 'overview',
  userMenu: false,
  loginError: '',
  deniedPath: '',
  drawer: null,
  followupPrefill: null,
  reportMenuOpen: null,
  metaInbox: { loading: false, refreshing: false, checking: false, retrying: false, retryToken: 0, requestToken: 0, lastLoadedAt: 0, lastCheckedAt: 0, version: '', error: '', items: [], selected: null, selectedIds: [], summary: null, meta: { page: 1, pageSize: 25, total: 0, totalPages: 0 }, pagination: { page: 1, pageSize: 25 }, filters: { q: '', status: '', source: '', interest: '', quality: '', clientType: '', city: '', formId: '', dateFrom: '', dateTo: '' } },
  toast: ''
};

// Clear every data-bearing view whenever ownership changes. Module event flags
// and device display preferences stay available across sign-ins.
let portalAuthUser = state.authUser;
function clearPortalData() {
  const collection = () => ({ loading: false, error: '', items: [] });
  Object.assign(state, {
    dashboard: { loading: false, error: '', data: null },
    leads: collection(), customers: collection(), followups: { ...collection(), lastSuccessfulAt: 0 }, agents: collection(),
    leadBank: { query: '', society: '', loading: false, error: '', results: [], matchType: '', claimingId: '', confirmedShared: {}, importFile: null, importFileBase64: '', importLoading: false, importError: '', preview: null, batches: [] },
    leadFilters: { q: '', status: '', temperature: '', recentTaskType: '', recentTaskSubtype: '', source: '', origin: '', interest: '', propertyType: '', agentId: '', assignment: '', clientType: '', city: '', dateRange: 'all', startDate: '', endDate: '' },
    leadModule: { drawerTab: 'overview', notice: '', editing: false, agents: [], agentsLoading: false, agentsLoaded: false, agentsError: '', selectedLeadIds: [], bulkAssignment: null, importDialog: null, pagination: { page: 1, pageSize: 25 } },
    customerModule: { tab: 'overview', editing: false, filters: { search: '', status: '', temperature: '', recentTaskType: '', recentTaskSubtype: '', source: '', city: '', clientType: '', interestedIn: '', agentId: '', dateRange: 'all', startDate: '', endDate: '' }, pagination: { page: 1, pageSize: 25 } },
    followupModule: { date: 'all', customStart: '', customEnd: '', selectedDate: '', temperature: '', search: '', agentId: '', type: '', city: '', calendarMonth: new Date().toISOString().slice(0, 7), tab: 'overview', form: '', pagination: { page: 1, pageSize: 25 } },
    tasks: { ...collection(), users: [], leads: [], customers: [], followUps: [], filters: { status: 'all', priority: 'all', assignedTo: 'all', search: '', dateRange: 'all', startDate: '', endDate: '' }, pagination: { page: 1, pageSize: 25 }, formOpen: false, editing: null },
    users: { ...collection(), teams: [], detail: null, filters: { search: '', role: 'All', status: 'All', inviteStatus: 'All', teamId: 'All', activityStatus: 'All' }, drawer: '' },
    account: { loading: false, error: '', data: null },
    reports: { loading: false, error: '', data: null, detail: null, summary: null, agents: [], activeSection: 'activity', filters: { dateRange: 'this_month', teamId: 'all', agentId: 'all', leadStatus: 'all', leadSource: 'all', followUpStatus: 'all' } },
    settings: { loading: false, error: '', data: null, permissions: [], statuses: [], customerStatuses: [], tags: [], sources: [], notifications: [], activities: [] },
    webhooks: { loading: false, error: '', connections: [], logs: [], failed: [], selected: null, panel: null, oneTimeSecret: '' },
    notificationsData: [], notificationsUnread: 0, notificationOpen: false,
    sidebarCounts: {},
    leadDetail: null, customerDetail: null, customerId: null, followupDetail: null, followupPrefill: null,
    agentDetail: null, reportAgentDetail: null,
    drawer: null, drawerName: '', userMenu: false, toast: '', reportMenuOpen: null,
    customerSearch: '', customerStatusFilter: '', customerListFilter: '',
    followupSearch: '', followupTab: 'all', followupDateFilter: 'all', followupType: '', followupPriority: '',
    dashboardRecentLeadAgentId: '', dashboardAgentFilter: []
  });
}
Object.defineProperty(state, 'authUser', {
  enumerable: true,
  get() { return portalAuthUser; },
  set(user) {
    if (portalAccessScope(portalAuthUser) !== portalAccessScope(user)) {
      portalSessionRevision += 1;
      window.AureumSidebarBadges?.reset();
      API_CACHE.clear();
      API_INFLIGHT.clear();
      window.invalidateDashboardCache?.();
      clearPortalData();
    }
    portalAuthUser = user;
  }
});

/* Personal display preferences are device-scoped, while the API remains the source
   of truth after sign-in. These helpers are intentionally available to every screen
   so dates and times never drift between modules. */
const AUREUM_PREFERENCE_KEY = 'aureum.crm.preferences.v1';
const AUREUM_DEFAULT_PREFERENCES = Object.freeze({ theme: 'light', compact_mode: false, sidebar_collapsed: false, date_format: 'DD MMM YYYY', time_format: '12-hour', timezone: 'Asia/Karachi' });
function aureumReadLocalPreferences() { try { const value = JSON.parse(localStorage.getItem(AUREUM_PREFERENCE_KEY) || '{}'); return { ...AUREUM_DEFAULT_PREFERENCES, ...value }; } catch (_) { return { ...AUREUM_DEFAULT_PREFERENCES }; } }
function aureumValidPreferences(value = {}) { const next = { ...AUREUM_DEFAULT_PREFERENCES, ...value }; if (!['light', 'dark', 'system'].includes(next.theme)) next.theme = AUREUM_DEFAULT_PREFERENCES.theme; if (!['DD MMM YYYY', 'MMM DD, YYYY', 'YYYY-MM-DD'].includes(next.date_format)) next.date_format = AUREUM_DEFAULT_PREFERENCES.date_format; if (!['12-hour', '24-hour'].includes(next.time_format)) next.time_format = AUREUM_DEFAULT_PREFERENCES.time_format; next.timezone = 'Asia/Karachi'; return next; }
function aureumApplyTheme(theme) { const selected = ['light', 'dark', 'system'].includes(theme) ? theme : 'light'; const dark = selected === 'dark' || (selected === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches); document.documentElement.dataset.theme = dark ? 'dark' : 'light'; document.documentElement.style.colorScheme = dark ? 'dark' : 'light'; document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0c1424' : '#f4f5f8'); }
function aureumSetLocalPreferences(value) { const next = aureumValidPreferences(value); try { localStorage.setItem(AUREUM_PREFERENCE_KEY, JSON.stringify(next)); } catch (_) { /* private browsing can disable storage */ } aureumApplyTheme(next.theme); return next; }
function aureumAccountPreferences() { return aureumValidPreferences({ ...aureumReadLocalPreferences(), ...(state.account?.preferences?.display || {}), ...(state.account?.preferences?.appearance || {}) }); }
function aureumDateParts(value) { const date = value instanceof Date ? value : new Date(value); if (Number.isNaN(date.getTime())) return null; const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date); return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value])); }
function aureumFormatDate(value) { const parts = aureumDateParts(value); if (!parts) return 'Not available'; const pref = aureumAccountPreferences(); if (pref.date_format === 'YYYY-MM-DD') return `${parts.year}-${parts.month}-${parts.day}`; if (pref.date_format === 'MMM DD, YYYY') return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', month: 'short', day: '2-digit', year: 'numeric' }).format(new Date(value)); return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(value)); }
function aureumFormatTime(value) { const date = value instanceof Date ? value : new Date(value); if (Number.isNaN(date.getTime())) return 'Not available'; const pref = aureumAccountPreferences(); return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', hour: 'numeric', minute: '2-digit', hour12: pref.time_format === '12-hour' }).format(date); }
function aureumFormatDateTime(value) { const date = value instanceof Date ? value : new Date(value); if (Number.isNaN(date.getTime())) return 'Not available'; return `${aureumFormatDate(date)}, ${aureumFormatTime(date)}`; }
window.AureumPreferences = { key: AUREUM_PREFERENCE_KEY, defaults: AUREUM_DEFAULT_PREFERENCES, read: aureumReadLocalPreferences, applyTheme: aureumApplyTheme, saveLocal: aureumSetLocalPreferences, formatDate: aureumFormatDate, formatTime: aureumFormatTime, formatDateTime: aureumFormatDateTime };
const localAureumPreferences = aureumReadLocalPreferences();
state.sidebarCollapsed = Boolean(localAureumPreferences.sidebar_collapsed);
aureumApplyTheme(localAureumPreferences.theme);
if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { const current = aureumReadLocalPreferences(); if (current.theme === 'system') aureumApplyTheme('system'); });
async function aureumLoadDisplayPreferences() {
  if (!state.authUser) return;
  try {
    const [appearance, display] = await Promise.all([apiFetch('/api/account/preferences/appearance'), apiFetch('/api/account/preferences/display')]);
    const appearanceData = { theme: 'light', compact_mode: false, sidebar_collapsed: false, ...(appearance.data || {}) };
    const displayData = { language: 'English', timezone: 'Asia/Karachi', date_format: 'DD MMM YYYY', time_format: '12-hour', ...(display.data || {}) };
    state.account = { ...(state.account || {}), preferences: { ...(state.account?.preferences || {}), appearance: appearanceData, display: displayData } };
    state.sidebarCollapsed = Boolean(appearanceData.sidebar_collapsed);
    window.AureumPreferences.saveLocal({ ...window.AureumPreferences.read(), ...appearanceData, ...displayData });
  } catch (_) { /* the local defaults keep the first render safe when preferences are unavailable */ }
}
window.aureumLoadDisplayPreferences = aureumLoadDisplayPreferences;

// The navigation drawer is transient. Desktop starts with a narrow icon rail;
// smaller viewports start fully hidden. The existing appearance preference
// controls spacing inside the expanded menu, never access or route visibility.
function navigationDesktopRail() { return Boolean(window.matchMedia?.('(min-width: 851px)').matches); }
function renderNavigationToggle() {
  const open = Boolean(state.mobileSidebarOpen);
  return `<button type="button" class="mobile-menu-toggle" data-mobile-sidebar-toggle aria-label="${open ? 'Close navigation' : 'Open navigation'}" aria-expanded="${open}" aria-controls="aureum-navigation-drawer">${window.AureumUI?.icon('menu') || '☰'}</button>`;
}

function renderNavigationDrawer(nav) {
  const open = Boolean(state.mobileSidebarOpen);
  const rail = navigationDesktopRail() && !open;
  // Capture the preceding rendered menu's focus and scroll on a background
  // content refresh; never read or alter page form values.
  const previous = document.getElementById('aureum-navigation-drawer');
  if (open && previous?.classList.contains('mobile-sidebar-open')) {
    const focused = previous.contains(document.activeElement) ? document.activeElement : null;
    const attributes = ['data-screen', 'data-report-nav-section', 'data-report-nav-toggle', 'data-hr-nav-toggle', 'data-mobile-sidebar-close', 'data-logout'];
    const attribute = attributes.find(name => focused?.hasAttribute(name));
    state.navigationRestore = { scroll: previous.querySelector('.nav-list')?.scrollTop || 0, attribute, value: attribute ? focused.getAttribute(attribute) : '' };
  }
  return `<aside id="aureum-navigation-drawer" class="sidebar${open ? ' mobile-sidebar-open' : rail ? ' navigation-icon-rail' : ''}" role="${open ? 'dialog' : 'complementary'}" aria-label="Aureum workspace navigation" ${open ? 'aria-modal="true"' : rail ? '' : 'hidden inert'}>
    <div class="sidebar-heading"><div class="brand"><span class="sidebar-logo-frame"><img class="brand-logo" src="/assets/aureum-logo.png" alt="Aureum" /></span><div class="brand-copy"><div class="brand-title">Aureum</div><div class="brand-subtitle">Sales command center</div></div></div><button class="mobile-sidebar-close" type="button" aria-label="Close navigation" data-mobile-sidebar-close>${window.AureumUI?.icon('close') || '×'}</button></div>
    <div class="sidebar-label">Workspace</div><nav class="nav-list" aria-label="Workspace pages">${nav}</nav>
    <figure class="sidebar-architecture"><img src="/assets/aureum-sidebar-background.webp" alt="Aureum Mall architectural view" width="720" height="405" /></figure>
    <div class="sidebar-footer sidebar-signout-footer"><button type="button" class="sidebar-signout" aria-label="Sign out" title="Sign out" data-logout>${window.AureumUI?.icon('logout') || ''}<span>Sign out</span></button></div>
  </aside><div class="mobile-sidebar-backdrop" data-mobile-sidebar-close aria-hidden="true" ${open ? '' : 'hidden'}></div>`;
}

function syncSidebarCollapsedDom() {
  const shell = document.querySelector('.app-shell');
  if (!shell) return;
  const drawer = shell.querySelector('#aureum-navigation-drawer');
  if (!drawer) return;
  const open = Boolean(state.mobileSidebarOpen);
  const desktopRail = navigationDesktopRail();
  const rail = desktopRail && !open;
  shell.classList.remove('sidebar-collapsed');
  shell.classList.toggle('navigation-has-rail', desktopRail);
  shell.classList.toggle('navigation-compact', Boolean(state.sidebarCollapsed));
  shell.classList.toggle('navigation-drawer-open', open);
  drawer.hidden = !open && !rail;
  drawer.toggleAttribute('inert', !open && !rail);
  drawer.classList.toggle('mobile-sidebar-open', open);
  drawer.classList.toggle('navigation-icon-rail', rail);
  drawer.setAttribute('role', open ? 'dialog' : 'complementary');
  if (open) drawer.setAttribute('aria-modal', 'true');
  else drawer.removeAttribute('aria-modal');
  // Hidden rail submenus are not announced as expanded. Their previous
  // expansion state is restored when the full menu is opened.
  drawer.querySelectorAll('[data-report-nav-toggle], [data-hr-nav-toggle]').forEach(control => {
    const submenu = document.getElementById(control.getAttribute('aria-controls'));
    if (rail) {
      if (!control.hasAttribute('data-rail-expanded')) control.setAttribute('data-rail-expanded', control.getAttribute('aria-expanded') || 'false');
      control.setAttribute('aria-expanded', 'false');
      if (submenu) submenu.hidden = true;
    } else if (control.hasAttribute('data-rail-expanded')) {
      const expanded = control.getAttribute('data-rail-expanded') === 'true';
      control.removeAttribute('data-rail-expanded');
      control.setAttribute('aria-expanded', String(expanded));
      control.closest('.nav-report-group')?.classList.toggle('expanded', expanded);
      if (submenu) submenu.hidden = !expanded;
    }
  });
  const backdrop = shell.querySelector('.mobile-sidebar-backdrop');
  if (backdrop) backdrop.hidden = !open;
  const main = shell.querySelector('.main');
  if (main) main.toggleAttribute('inert', open);
  const toggle = shell.querySelector('[data-mobile-sidebar-toggle]');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  }
  if (open && state.navigationRestore) {
    const restore = state.navigationRestore;
    state.navigationRestore = null;
    const nav = drawer.querySelector('.nav-list');
    if (nav) nav.scrollTop = restore.scroll;
    if (restore.attribute) {
      const target = Array.from(drawer.querySelectorAll(`[${restore.attribute}]`)).find(control => control.getAttribute(restore.attribute) === restore.value && control.getClientRects().length);
      target?.focus?.({ preventScroll: true });
    }
  }
  if (open && !drawer.contains(document.activeElement)) {
    drawer.querySelector('[data-mobile-sidebar-close]')?.focus?.();
  } else if (!open && state.navigationFocusPending) {
    state.navigationFocusPending = false;
    toggle?.focus?.();
  }
}

// Legacy accordion callers must always retain full labels and child routes.
function isDesktopSidebarCollapsed() { return navigationDesktopRail() && !state.mobileSidebarOpen; }

const roleLabels = { SUPER_ADMIN: 'Super Admin', SALES_MANAGER: 'Sales Manager', SALES_AGENT: 'Sales Executive', HR: 'HR', PROJECT_MANAGER: 'Project Manager' };
const isSalesManagerRole = role => ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(String(role || '').toUpperCase());
const navByRole = {
  SUPER_ADMIN: [['dashboard', 'Dashboard', 'dashboard'], ['customers', 'Clients', 'customers'], ['leads', 'Leads', 'leads'], ['lead-bank', 'Lead Bank', 'leads'], ['follow-ups', 'Follow-up', 'followups'], ['meta-inbox', 'Meta Intake', 'leads'], ['add-lead', 'Add New Lead', 'plus'], ['reports', 'Reports', 'reports'], ['agents', 'Users', 'agents'], ['access-control', 'Access Control', 'settings'], ['my-account', 'My Account', 'users'], ['settings', 'Settings', 'settings']],
  SALES_MANAGER: [['dashboard', 'Dashboard', 'dashboard'], ['customers', 'Clients', 'customers'], ['leads', 'Leads', 'leads'], ['lead-bank', 'Lead Bank', 'leads'], ['follow-ups', 'Follow-up', 'followups'], ['meta-inbox', 'Meta Intake', 'leads'], ['add-lead', 'Add New Lead', 'plus'], ['reports', 'Reports', 'reports'], ['agents', 'Users', 'agents'], ['my-account', 'My Account', 'users']],
  SALES_AGENT: [['dashboard', 'Dashboard', 'dashboard'], ['customers', 'Clients', 'customers'], ['my-leads', 'Leads', 'leads'], ['lead-bank', 'Lead Bank', 'leads'], ['follow-ups', 'Follow-up', 'followups'], ['add-lead', 'Add New Lead', 'plus'], ['tasks', 'Tasks', 'calendar'], ['my-account', 'My Account', 'users']],
  HR: [['dashboard', 'Dashboard', 'dashboard'], ['follow-ups', 'Follow-up', 'followups'], ['tasks', 'Tasks', 'calendar'], ['reports', 'Reports', 'reports'], ['my-account', 'My Account', 'users']],
  PROJECT_MANAGER: [['dashboard', 'Dashboard', 'dashboard'], ['customers', 'Clients', 'customers'], ['leads', 'Leads', 'leads'], ['lead-bank', 'Lead Bank', 'leads'], ['follow-ups', 'Follow-up', 'followups'], ['meta-inbox', 'Meta Intake', 'leads'], ['add-lead', 'Add New Lead', 'plus'], ['reports', 'Reports', 'reports'], ['agents', 'Users', 'agents'], ['my-account', 'My Account', 'users']]
};
const configurableNavigation = [['dashboard', 'Dashboard', 'dashboard'], ['customers', 'Clients', 'customers'], ['leads', 'Leads', 'leads'], ['my-leads', 'Leads', 'leads'], ['lead-bank', 'Lead Bank', 'leads'], ['follow-ups', 'Follow-up', 'followups'], ['meta-inbox', 'Meta Intake', 'leads'], ['add-lead', 'Add New Lead', 'plus'], ['tasks', 'Tasks', 'calendar'], ['reports', 'Reports', 'reports'], ['my-account', 'My Account', 'users']];
function badge(status) {
  if (window.AureumUI?.render?.statusBadge) return window.AureumUI.render.statusBadge(status);
  const normalized = status.toLowerCase();
  let cls = 'badge-neutral';
  if (['hot', 'booking', 'vip', 'high'].includes(normalized)) cls = 'badge-hot';
  if (['new', 'contacted', 'visit'].includes(normalized)) cls = 'badge-new';
  if (['warm', 'follow-up', 'medium'].includes(normalized)) cls = 'badge-follow';
  if (['closed', 'completed'].includes(normalized)) cls = 'badge-completed';
  if (['overdue', 'lost'].includes(normalized)) cls = 'badge-overdue';
  if (normalized === 'negotiation') cls = 'badge-booking';
  return `<span class="badge ${cls}">${status}</span>`;
}

function person(name, initials, meta = '') {
  return `<div class="person"><div class="person-avatar">${initials}</div><div><div class="person-name">${name}</div>${meta ? `<div class="person-meta">${meta}</div>` : ''}</div></div>`;
}

function protectedPhoneMarkup(value, record = {}, label = 'phone number', normalizedValue = '') {
  const privacy = window.AureumContactPrivacy;
  if (!privacy) return '<span class="contact-private contact-private-empty">Number hidden</span>';
  return privacy.render(value, { ...privacy.permissions(record), label, normalizedValue });
}

function protectedContactList(record = {}, label = '') {
  const privacy = window.AureumContactPrivacy;
  if (!privacy) return '<span class="contact-private contact-private-empty">Number hidden</span>';
  const name = label || record.full_name || record.customer || record.name || 'contact';
  return privacy.renderList([
    { label: 'Phone', value: record.phone, normalizedValue: record.normalized_phone },
    { label: 'WhatsApp', value: record.whatsapp_number }
  ], { ...privacy.permissions(record), emptyLabel: 'Not available', accessibleLabel: name });
}

function userInitials() {
  return (state.authUser?.full_name || 'Aureum').split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase();
}

function canAccess(screen) {
  if ((retiredScreensByRole[state.role] || []).includes(String(screen || '').toLowerCase())) return false;
  const configured = state.authUser?.screenAccess ?? state.authUser?.screen_access;
  const requested = String(screen || '').toLowerCase();
  // Backend returns the effective HR default template for a null saved list.
  // Never infer access from role alone before that authenticated list arrives.
  if (HR_SCREEN_IDS.includes(requested)) return state.role === 'HR' && Boolean(state.authUser) && Array.isArray(configured) && configured.map(item => String(item || '').toLowerCase()).includes(requested);
  if (Array.isArray(configured)) {
    if (requested === 'change-password' || requested === 'access-denied') return true;
    if (['settings', 'access-control'].includes(requested)) return state.role === 'SUPER_ADMIN';
    if (['agents', 'users'].includes(requested)) return (routePermissions[requested] || []).includes(state.role);
    return configured.map(item => String(item || '').toLowerCase()).includes(requested);
  }
  return (routePermissions[screen] || []).includes(state.role);
}

function openFollowupCount() {
  const items = Array.isArray(state.followups?.items) ? state.followups.items : [];
  return items.filter(isOverdueSidebarItem).length;
}

function sidebarCalendarDate(value) {
  const text = String(value || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const mapped = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return mapped.year && mapped.month && mapped.day ? `${mapped.year}-${mapped.month}-${mapped.day}` : '';
}

function isLeadCreatedToday(item) {
  const created = item?.created_at || item?.createdAt;
  return Boolean(created && sidebarCalendarDate(created) === sidebarCalendarDate(new Date()) && String(item.status || '').trim().toLowerCase() === 'new');
}

function isOverdueSidebarItem(item) {
  const status = String(item?.status || '').trim().toLowerCase();
  const lifecycle = String(item?.lifecycle_status || '').trim().toLowerCase();
  if (status === 'overdue' || lifecycle === 'overdue') return true;
  if (status === 'completed' || status === 'cancelled' || lifecycle === 'completed' || lifecycle === 'cancelled' || item?.completed_at) return false;
  const dueDate = String(item?.due_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return false;
  const dueTime = /^\d{2}:\d{2}$/.test(String(item?.due_time || '')) ? item.due_time : '23:59';
  const due = new Date(`${dueDate}T${dueTime}:00+05:00`);
  return Number.isFinite(due.getTime()) && due.getTime() < Date.now();
}

const sidebarBadgeDescriptions = { leads: 'new leads today', 'my-leads': 'new leads today', 'meta-inbox': 'pending Meta leads', 'follow-ups': 'overdue follow-ups', tasks: 'unfinished tasks' };
const sidebarSeenLeadsStoragePrefix = 'aureum.crm.sidebar-seen-leads.v1:';
let sidebarBadgeSession = '';
let sidebarBadgeTimer = null;
let sidebarBadgeRefreshTimer = null;
let sidebarBadgeLoading = null;
let sidebarBadgeRefreshPending = false;
let sidebarSeenLeadScope = '';
let sidebarSeenLeadIds = new Set();
const sidebarLeadSnapshots = { leads: null, 'my-leads': null };

function sidebarStorage() {
  try { return window.localStorage || (typeof localStorage !== 'undefined' ? localStorage : null); }
  catch (_) { return null; }
}

function sidebarSeenLeadStorageKey() { return `${sidebarSeenLeadsStoragePrefix}${portalUserScope(state.authUser)}`; }

function loadSidebarSeenLeads() {
  const scope = sidebarSeenLeadStorageKey();
  if (sidebarSeenLeadScope === scope) return;
  sidebarSeenLeadScope = scope;
  sidebarSeenLeadIds = new Set();
  try {
    const stored = sidebarStorage()?.getItem(sidebarSeenLeadStorageKey());
    const parsed = stored ? JSON.parse(stored) : [];
    const ids = Array.isArray(parsed) ? parsed : parsed?.ids;
    if (Array.isArray(ids)) sidebarSeenLeadIds = new Set(ids.map(item => String(item || '')).filter(Boolean).slice(-500));
  } catch (_) { /* local storage can be unavailable or contain an old value */ }
}

function persistSidebarSeenLeads() {
  try { sidebarStorage()?.setItem(sidebarSeenLeadStorageKey(), JSON.stringify([...sidebarSeenLeadIds].slice(-500))); }
  catch (_) { /* read state still works for this tab when storage is blocked */ }
}

function sidebarLeadKey(item) {
  if (item && typeof item === 'object') {
    const id = item.id || item.legacy_id || item.lead_id;
    if (id) return String(id);
    const fingerprint = [item.created_at || item.createdAt, item.full_name || item.name, item.phone].map(value => String(value || '').trim().toLowerCase()).join('|');
    return fingerprint.replace(/^\|+$/, '') || '';
  }
  return String(item || '');
}

function isUnreadSidebarLead(item) {
  const key = sidebarLeadKey(item);
  return isLeadCreatedToday(item) && Boolean(key) && !sidebarSeenLeadIds.has(key);
}

function updateLeadSidebarCounts() {
  for (const id of ['leads', 'my-leads']) if (Array.isArray(sidebarLeadSnapshots[id])) state.sidebarCounts[id] = sidebarLeadSnapshots[id].filter(isUnreadSidebarLead).length;
  updateSidebarBadges();
}

function markSidebarLeadsSeen(items) {
  loadSidebarSeenLeads();
  let changed = false;
  for (const item of Array.isArray(items) ? items : [items]) {
    if (!item || !isLeadCreatedToday(item)) continue;
    const key = sidebarLeadKey(item);
    if (key && !sidebarSeenLeadIds.has(key)) { sidebarSeenLeadIds.add(key); changed = true; }
  }
  if (changed) persistSidebarSeenLeads();
  updateLeadSidebarCounts();
}

function markSidebarLeadSeen(itemOrId) {
  loadSidebarSeenLeads();
  const item = itemOrId && typeof itemOrId === 'object' ? itemOrId : (state.leads?.items || []).find(lead => String(lead.id) === String(itemOrId)) || { id: itemOrId };
  const key = sidebarLeadKey(item);
  if (key && !sidebarSeenLeadIds.has(key)) { sidebarSeenLeadIds.add(key); persistSidebarSeenLeads(); }
  updateLeadSidebarCounts();
}

function isOpenSidebarItem(item) {
  return !item.completed_at && !['completed', 'cancelled'].includes(String(item.lifecycle_status || item.status || '').trim().toLowerCase());
}

function sidebarBadgeCount(id) {
  const count = state.sidebarCounts[id] ?? (id === 'follow-ups' ? openFollowupCount() : 0);
  return Math.max(0, Math.floor(Number(count) || 0));
}

function sidebarBadgeText(count) {
  return count ? (count > 99 ? '99+' : String(count)) : '';
}

function sidebarNavigationLabel(id, label, count = sidebarBadgeCount(id)) {
  const description = count === 1 ? sidebarBadgeDescriptions[id]?.replace(/s$/, '') : sidebarBadgeDescriptions[id];
  return count ? `${label}, ${count} ${description}` : label;
}

function currentReportSection() {
  const selected = state.reports?.activeSection;
  return REPORT_SECTION_PATHS[selected] ? selected : reportSectionForLocation();
}

function isReportMenuExpanded() {
  return state.reportMenuOpen === null ? state.screen === 'reports' : Boolean(state.reportMenuOpen);
}

function toggleReportNavigation() {
  const fromRail = isDesktopSidebarCollapsed();
  state.reportMenuOpen = fromRail || !isReportMenuExpanded();
  if (fromRail) {
    state.mobileSidebarOpen = true;
    syncSidebarCollapsedDom();
    if (typeof syncMobileSidebarBodyScroll9 === 'function') syncMobileSidebarBodyScroll9();
  }
  const toggle = document.querySelector('[data-report-nav-toggle]');
  toggle?.setAttribute('aria-expanded', String(state.reportMenuOpen));
  toggle?.closest('.nav-report-group')?.classList.toggle('expanded', state.reportMenuOpen);
  const children = document.getElementById('reports-subnav');
  if (children) children.hidden = !state.reportMenuOpen;
  toggle?.focus?.();
}

function navigateReportSection(section, options = {}) {
  const selected = REPORT_SECTION_PATHS[section] ? section : 'activity';
  if (!canAccess('reports')) {
    state.drawer = null;
    state.deniedPath = 'reports';
    state.screen = 'unauthorized';
    state.mobileSidebarOpen = false;
    render();
    return;
  }
  const wasReportScreen = state.screen === 'reports';
  const currentPath = String(window.location?.pathname || '').replace(/\/+$/, '');
  if (wasReportScreen && currentPath === REPORT_SECTION_PATHS[selected] && currentReportSection() === selected) {
    state.drawer = null;
    state.mobileSidebarOpen = false;
    state.reportMenuOpen = true;
    render();
    return;
  }
  const params = new URLSearchParams(wasReportScreen ? (window.location?.search || '') : '');
  const previousSection = currentReportSection();
  const crossesKpiBoundary = wasReportScreen && previousSection !== selected && (previousSection === 'kpi' || selected === 'kpi');
  // KPI has its own filter contract. Preserve each history entry, but do not
  // carry KPI multi-select/dates into Activity/Working (or vice versa).
  if (crossesKpiBoundary) {
    for (const key of Array.from(params.keys())) {
      if (key.startsWith('report_') || key === 'agentId') params.delete(key);
    }
  }
  params.delete('report_section');
  const query = params.toString();
  const destination = `${REPORT_SECTION_PATHS[selected]}${query ? `?${query}` : ''}`;
  if (options.history !== 'replace' && window.history?.pushState) window.history.pushState({}, '', destination);
  else if (window.history?.replaceState) window.history.replaceState({}, '', destination);
  state.drawer = null;
  state.mobileSidebarOpen = false;
  state.screen = 'reports';
  state.reportMenuOpen = true;
  state.reports = { ...(state.reports || {}), activeSection: selected, reportUrlStateSource: '',
    ...(crossesKpiBoundary ? { data: null, detail: null, error: '', loading: true, apiMeta: {}, requestId: Number(state.reports?.requestId || 0) + 1 } : {}) };
  render();
  if (typeof loadReports === 'function') loadReports(true);
}

function renderSidebarNavigation() {
  ensureSidebarBadges();
  const configured = state.authUser?.screenAccess ?? state.authUser?.screen_access;
  const configuredEntries = state.role === 'SUPER_ADMIN'
    ? navByRole.SUPER_ADMIN
    : [...configurableNavigation, ...(isSalesManagerRole(state.role) ? [['agents', 'Users', 'agents']] : [])];
  const entries = Array.isArray(configured)
    ? configuredEntries
    : (navByRole[state.role] || []);
  const allowedEntries = entries.filter(([id]) => canAccess(id));
  const renderItem = ([id, label, ico]) => {
    const count = sidebarBadgeCount(id);
    const accessibleLabel = sidebarNavigationLabel(id, label);
    const badge = sidebarBadgeDescriptions[id] ? `<span class="nav-badge" aria-hidden="true"${count ? '' : ' hidden'}>${sidebarBadgeText(count)}</span>` : '';
    if (id === 'reports') {
      const activeSection = currentReportSection();
      const expanded = isReportMenuExpanded();
      const children = REPORT_NAV_SECTIONS.map(section => `<button type="button" class="nav-report-subitem ${state.screen === 'reports' && activeSection === section.key ? 'active' : ''}" data-report-nav-section="${section.key}" ${state.screen === 'reports' && activeSection === section.key ? 'aria-current="page"' : ''} title="${section.label}"><span class="nav-report-dot" aria-hidden="true"></span><span>${section.label}</span></button>`).join('');
      return `<div class="nav-report-group ${expanded ? 'expanded' : ''}"><button type="button" class="nav-item nav-report-parent ${state.screen === 'reports' ? 'is-current-branch' : ''}" data-report-nav-toggle aria-expanded="${expanded}" aria-controls="reports-subnav" aria-label="Reports" title="Reports">${navigationIcon(id, ico)}<span class="nav-label">Reports</span><span class="nav-report-chevron" aria-hidden="true"></span></button><div id="reports-subnav" class="nav-report-submenu" role="group" aria-label="Report sections" ${expanded ? '' : 'hidden'}>${children}</div></div>`;
    }
    return `<button type="button" class="nav-item ${state.screen === id ? 'active' : ''}" data-screen="${id}"${state.screen === id ? ' aria-current="page"' : ''} aria-label="${accessibleLabel}" title="${accessibleLabel}">${navigationIcon(id, ico)}<span class="nav-label">${label}</span>${badge}</button>`;
  };
  const groups = [
    { label: 'Overview', ids: new Set(['dashboard', 'reports']) },
    { label: 'Sales', ids: new Set(['leads', 'my-leads', 'lead-bank', 'meta-inbox', 'add-lead', 'customers', 'follow-ups']) },
    { label: 'Team', ids: new Set(['tasks', 'agents', 'users']) },
    { label: 'Manage', ids: new Set(['access-control', 'settings', 'my-account']) }
  ];
  const groupedEntries = groups.map(group => {
    const items = allowedEntries.filter(([id]) => group.ids.has(id));
    return items.length ? `<section class="nav-group" aria-label="${group.label}"><div class="nav-group-label">${group.label}</div><div class="nav-group-items">${items.map(renderItem).join('')}</div></section>` : '';
  }).join('');
  const groupedIds = new Set(groups.flatMap(group => [...group.ids]));
  const additional = allowedEntries.filter(([id]) => !groupedIds.has(id));
  return groupedEntries + (additional.length ? `<section class="nav-group" aria-label="More"><div class="nav-group-label">More</div><div class="nav-group-items">${additional.map(renderItem).join('')}</div></section>` : '');
}

// Background counts update only navigation, preserving focus and unsaved forms.
function updateSidebarBadges() {
  const configured = state.authUser?.screenAccess ?? state.authUser?.screen_access;
  const labels = new Map(Array.isArray(configured) && state.role !== 'SUPER_ADMIN' ? configurableNavigation : (navByRole[state.role] || []));
  document.querySelectorAll('.nav-list .nav-item[data-screen]').forEach(button => {
    const id = button.dataset.screen;
    const badge = button.querySelector('.nav-badge');
    if (!badge) return;
    const count = canAccess(id) ? sidebarBadgeCount(id) : 0;
    badge.textContent = sidebarBadgeText(count);
    badge.hidden = !count;
    const label = sidebarNavigationLabel(id, labels.get(id), count);
    button.setAttribute('aria-label', label);
    button.title = label;
  });
}

function resetSidebarBadges() {
  window.clearInterval(sidebarBadgeTimer);
  window.clearTimeout(sidebarBadgeRefreshTimer);
  sidebarBadgeSession = '';
  sidebarBadgeTimer = sidebarBadgeRefreshTimer = sidebarBadgeLoading = null;
  sidebarBadgeRefreshPending = false;
  sidebarSeenLeadScope = '';
  sidebarSeenLeadIds = new Set();
  sidebarLeadSnapshots.leads = null;
  sidebarLeadSnapshots['my-leads'] = null;
}

function ensureSidebarBadges() {
  if (!state.authUser || !state.ready || state.authUser.must_change_password || state.screen === 'login') return;
  const session = portalSessionKey();
  if (sidebarBadgeSession === session) return;
  resetSidebarBadges();
  sidebarBadgeSession = session;
  loadSidebarSeenLeads();
  queueSidebarBadgeRefresh(false);
  sidebarBadgeTimer = window.setInterval(() => {
    if (!document.hidden) refreshSidebarCounts();
  }, 30000);
}

function queueSidebarBadgeRefresh(force = true) {
  if (!state.authUser || !sidebarBadgeSession) return;
  if (sidebarBadgeLoading) { sidebarBadgeRefreshPending = true; return; }
  window.clearTimeout(sidebarBadgeRefreshTimer);
  sidebarBadgeRefreshTimer = window.setTimeout(() => refreshSidebarCounts(force), 150);
}

async function refreshSidebarCounts(force = false) {
  if (!state.authUser || sidebarBadgeSession !== portalSessionKey()) return;
  if (sidebarBadgeLoading) return sidebarBadgeLoading;
  const session = sidebarBadgeSession;
  const endpoints = [];
  if (canAccess('follow-ups')) endpoints.push(state.role === 'SALES_AGENT' ? '/api/follow-ups/my' : '/api/follow-ups');
  if (canAccess('my-leads')) endpoints.push('/api/leads/my');
  if (canAccess('tasks')) endpoints.push('/api/tasks');
  if (canAccess('meta-inbox')) endpoints.push('/api/meta/staging?status=Pending%20review&page=1&pageSize=10');
  if (canAccess('leads')) endpoints.push('/api/leads');
  const loading = Promise.allSettled(endpoints.map(endpoint => apiFetch(endpoint, { cacheTtl: 15000, force })));
  sidebarBadgeLoading = loading;
  await loading;
  if (session !== sidebarBadgeSession || loading !== sidebarBadgeLoading) return;
  sidebarBadgeLoading = null;
  if (sidebarBadgeRefreshPending) {
    sidebarBadgeRefreshPending = false;
    queueSidebarBadgeRefresh();
  }
}

function observeSidebarResponse(path, method, body) {
  if (!state.authUser) return;
  const routes = { '/api/leads': 'leads', '/api/leads/my': 'my-leads', '/api/meta/staging': 'meta-inbox', '/api/follow-ups': 'follow-ups', '/api/follow-ups/my': 'follow-ups', '/api/tasks': 'tasks' };
  const pathKey = String(path || '');
  const id = routes[pathKey] || (pathKey.startsWith('/api/meta/staging?') ? 'meta-inbox' : undefined);
  // Filtered lists must never replace the full navigation count.
  if (method === 'GET' && id && canAccess(id)) {
    if (id === 'meta-inbox') state.sidebarCounts[id] = Number(body.summary?.pendingReview ?? body.meta?.total ?? 0);
    else if (Array.isArray(body.data)) {
      if (id === 'leads' || id === 'my-leads') {
        loadSidebarSeenLeads();
        sidebarLeadSnapshots[id] = body.data;
        state.sidebarCounts[id] = body.data.filter(isUnreadSidebarLead).length;
      } else state.sidebarCounts[id] = body.data.filter(item => id === 'follow-ups' ? isOverdueSidebarItem(item) : isOpenSidebarItem(item)).length;
    }
    updateSidebarBadges();
  }
  if (method !== 'GET' && method !== 'HEAD' && /^\/api\/(?:leads|customers|follow-ups|tasks|meta\/staging)(?:\/|\?|$)/.test(path)) queueSidebarBadgeRefresh();
}

window.AureumSidebarBadges = { observeResponse: observeSidebarResponse, reset: resetSidebarBadges, markLeadSeen: markSidebarLeadSeen, markLeadsSeen: markSidebarLeadsSeen };
window.addEventListener('focus', () => { if (!document.hidden) { ensureSidebarBadges(); queueSidebarBadgeRefresh(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { ensureSidebarBadges(); queueSidebarBadgeRefresh(); } });

function layout(content) {
  const nav = renderSidebarNavigation();
  const userMenu = state.userMenu ? `<div class="user-menu"><div class="user-menu-name">${state.authUser.full_name}</div><div class="user-menu-role">${roleLabels[state.role]} ? ${state.authUser.email}</div><button class="user-menu-link" type="button" data-screen="my-account">My Account</button><button class="user-menu-link" type="button" data-screen="change-password">Change Password</button><button class="user-menu-link user-menu-signout" type="button" data-logout>Sign out</button></div>` : '';
  return `<div class="app-shell aureum-navigation-shell">${renderNavigationDrawer(nav)}<div class="main"><header class="topbar">${renderNavigationToggle()}<div class="crumbs">Aureum Sales CRM <span> / </span> <strong>${screenLabel(state.screen)}</strong></div><div class="topbar-actions"><div class="account-wrap"><button class="avatar" aria-label="Account menu" data-user-menu>${userInitials()}</button>${userMenu}</div></div></header><main class="page">${content}</main></div>${state.drawer ? renderDrawer() : ''}${state.toast ? `<div class="toast" role="status" aria-live="polite">${esc(state.toast)}</div>` : ''}</div>`;
}

function screenLabel(screen) {
  if (screen === 'reports') return REPORT_NAV_SECTIONS.find(section => section.key === currentReportSection())?.label || 'Activity Report';
  return ({dashboard: 'Dashboard', leads: 'Leads', 'my-leads': 'Leads', 'lead-bank': 'Lead Bank', 'meta-inbox': 'Meta Intake', 'add-lead': 'Add New Lead', customers: 'Clients', 'follow-ups': 'Follow-up', tasks: 'Tasks', agents: 'Users', users: 'Users', 'my-account': 'My Account', 'change-password': 'Change Password', 'access-denied': 'Access Denied', settings: 'Settings', unauthorized: 'Access Denied'})[screen] || 'Dashboard';
}

function pageHeader(_eyebrow, title, subtitle, actions = '') { return `<div class="page-header"><div><h1>${title}</h1>${subtitle ? `<p class="page-subtitle">${subtitle}</p>` : ''}</div><div class="header-actions">${actions}</div></div>`; }

function kpi(label, value, foot, tone = 'up') { return `<div class="card kpi-card"><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div><div class="kpi-foot"><span class="trend-${tone}">${foot}</span><span>vs last month</span></div></div>`; }

function leadTable(rows, full = true) {
  return `<div class="table-wrap"><table><thead><tr><th>Lead & contact</th><th>Interest & budget</th><th>Source</th><th>Advisor</th><th>Status</th>${full ? '<th>Next follow-up</th><th>Action</th>' : ''}</tr></thead><tbody>${rows.map((l) => `<tr><td>${person(l.name, l.initials, l.meta)}</td><td><b>${l.interest}</b><div class="person-meta">${l.budget}</div></td><td>${l.source}</td><td>${l.agent}</td><td>${badge(l.status)}</td>${full ? `<td>${l.next}</td><td><button class="table-action" data-drawer="lead" data-name="${l.name}">Open ${icons.arrow}</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}

function renderReports() {
  return pageHeader('Performance intelligence', 'Reports', 'Loading the live Neon-backed report for your permitted scope.', '') + '<section class="card card-pad"><div class="empty-state"><strong>Loading live report.</strong><br/>Syncing current advisor, lead, client, and follow-up data.</div></section>';
}

function renderAgents() {
  return pageHeader('People & permissions', 'Users', 'Manage the users who turn Aureum inquiries into lasting client relationships.', '<button class="btn btn-gold" data-drawer="add-agent">+ Add user</button>') + `<section class="grid grid-4">${kpi('Active users', '12', '+2 this quarter')} ${kpi('Active leads', '684', 'Across all teams')} ${kpi('Due today', '42', '14 urgent', 'down')} ${kpi('Team conversion', '18.5%', '+3.2%')}</section><section class="card table-card" style="margin-top:18px"><div class="filter-bar"><div class="search-box">${icons.search}<input placeholder="Search users" /></div><select class="select"><option>Sales Team A</option><option>Sales Team A</option></select><select class="select"><option>All statuses</option><option>Active</option><option>Away</option></select></div><div class="table-wrap"><table><thead><tr><th>User</th><th>Team</th><th>Role</th><th>Assigned leads</th><th>Closed deals</th><th>Follow-ups due</th><th>Status</th><th>Action</th></tr></thead><tbody>${[['Ali Raza','AR','Sales Team A','Senior Executive','180','12','4','Active'],['Hamza Khan','HK','Sales Team A','Luxury Consultant','160','9','6','Active'],['Sara Ahmed','SA','Sales Team A','Commercial Lead','145','8','3','On site'],['Ayesha Noor','AN','Sales Team A','Corporate Advisor','132','6','7','Away'],['Bilal Hussain','BH','Sales Team A','Suites Executive','120','5','8','Active']].map(x => `<tr><td>${person(x[0],x[1],x[3])}</td><td>${x[2]}</td><td>${x[3]}</td><td>${x[4]}</td><td>${x[5]}</td><td>${x[6]}</td><td>${badge(x[7])}</td><td><button class="table-action" data-drawer="agent" data-name="${x[0]}">Open profile ${icons.arrow}</button></td></tr>`).join('')}</tbody></table></div></section>`;
}

function renderSettings() {
  return pageHeader('Workspace control', 'Settings', 'Keep the Aureum operating system aligned with your company, permissions, and communication standards.', '<button class="btn btn-gold" data-toast="Settings saved">Save changes</button>') + `<div class="grid grid-2"><div class="card card-pad"><div class="section-title"><div><h3>Company settings</h3><p>Brand and operating identity</p></div><span class="badge badge-completed">Configured</span></div><div class="form-field"><label>Company name</label><input value="Aureum Mall & Residences" /></div><div class="form-grid"><div class="form-field"><label>Primary city</label><input value="Lahore" /></div><div class="form-field"><label>Timezone</label><select><option>Asia/Karachi</option></select></div></div><div class="form-field"><label>Workspace tagline</label><input value="More Than a Destination ? A Lifestyle of Distinction" /></div></div><div class="card card-pad"><div class="section-title"><div><h3>Roles & permissions</h3><p>Access gates for the sales team</p></div><span class="badge badge-hot">3 roles</span></div>${[['Super Admin','All workspace controls','Full access'],['Sales Manager','Team pipeline & reporting','Manager access'],['Sales Executive','Assigned relationships only','Restricted']].map(x => `<div class="source-row" style="padding:13px 0;border-bottom:1px solid var(--line)"><span><b>${x[0]}</b><small style="display:block;color:var(--muted);margin-top:3px">${x[1]}</small></span><span class="badge badge-neutral">${x[2]}</span></div>`).join('')}</div><div class="card card-pad"><div class="section-title"><div><h3>Lead statuses & tags</h3><p>Keep the pipeline language consistent</p></div><button class="section-link">Edit</button></div><div class="legend">${['New','Hot','Warm','Follow-up','Negotiation','Booking','Closed Won','Lost'].map(x => badge(x)).join('')}</div></div><div class="card card-pad"><div class="section-title"><div><h3>Notifications</h3><p>Choose the moments that need attention</p></div></div>${[['Overdue follow-up alerts',true],['Daily pipeline digest',true],['New lead assignment',true],['Weekly team report',false]].map(x => `<div class="source-row" style="padding:13px 0;border-bottom:1px solid var(--line)"><span>${x[0]}</span><input type="checkbox" ${x[1] ? 'checked' : ''} style="accent-color:var(--gold)" /></div>`).join('')}</div></div>`;
}

function renderLegacyAddAgentDrawer() {
  return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer"><div class="drawer-header"><div><div class="eyebrow">People & permissions</div><h2>Add new user</h2><p class="page-subtitle">Invite a user into the Aureum workspace.</p></div><button class="drawer-close" data-close-drawer>${icons.close}</button></div><div class="drawer-section"><div class="form-grid"><div class="form-field full"><label>Full name</label><input placeholder="e.g. Hira Malik" /></div><div class="form-field"><label>Email</label><input placeholder="advisor@aureum.com" /></div><div class="form-field"><label>Phone</label><input placeholder="+92 300 ..." /></div><div class="form-field"><label>Role</label><select><option>Sales Executive</option><option>Sales Manager</option></select></div><div class="form-field"><label>Team</label><select><option>Sales Team A</option><option>Sales Team A</option></select></div></div></div><div class="drawer-section"><button class="btn btn-gold" data-toast="User invitation prepared" data-close-drawer>Send invite</button> <button class="btn btn-secondary" data-close-drawer>Cancel</button></div></aside>`;
}

function legacyRenderDrawer() {
  if (state.drawer === 'add-agent') return renderLegacyAddAgentDrawer();
  return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer"><div class="drawer-header"><div><div class="eyebrow">CRM record</div><h2>${escapeProfileText(state.drawerName || 'Record')}</h2><p class="page-subtitle">Open the record from its current registry to view permitted details.</p></div><button class="drawer-close" data-close-drawer>${icons.close}</button></div><div class="drawer-section"><button class="btn btn-secondary" data-close-drawer>Close</button></div></aside>`;
}





// Only a 403 is a permission problem; 404, timeouts and server failures get their
// own wording so a broken API is never presented as "Access denied".
function profileLoadError(error, id) {
  return { error: error.message, status: Number(error.status || 0), code: error.code || '', requestId: error.requestId || '', id };
}

function escapeProfileText(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function profileErrorDrawer(detail, { kind, closeAttr }) {
  const record = kind === 'customer' ? 'profile' : 'lead details';
  const copy = detail.status === 403
    ? { eyebrow: 'Protected record', title: 'Access denied', message: 'This record is outside your access scope.' }
    : detail.status === 404
      ? { eyebrow: 'Record unavailable', title: 'Record not found', message: 'It may have been removed or merged.' }
      : { eyebrow: 'Connection problem', title: `Unable to load ${record}`, message: detail.code === 'REQUEST_TIMEOUT' ? 'The request timed out. Please try again.' : 'The server could not load this record. Please try again.' };
  const reference = detail.requestId ? `<p class="form-hint">Reference: ${escapeProfileText(detail.requestId)}</p>` : '';
  const retry = detail.status === 403 || detail.status === 404 || !detail.id ? '' : `<button class="btn btn-gold btn-sm" type="button" data-profile-retry="${kind}" data-profile-id="${escapeProfileText(detail.id)}">Retry</button>`;
  return `<div class="drawer-backdrop" ${closeAttr}></div><aside class="drawer" role="alert"><div class="drawer-header"><div><div class="eyebrow">${copy.eyebrow}</div><h2>${copy.title}</h2></div><button class="drawer-close" type="button" ${closeAttr} aria-label="Close">${icons.close}</button></div><div class="drawer-section"><p>${copy.message}</p>${reference}<div class="drawer-action-row">${retry}<button class="btn btn-secondary btn-sm" type="button" ${closeAttr}>Close</button></div></div></aside>`;
}

document.addEventListener('click', event => {
  const retry = event.target.closest('[data-profile-retry]');
  if (!retry) return;
  event.preventDefault();
  if (retry.dataset.profileRetry === 'customer') openCustomer(retry.dataset.profileId);
  else openLead(retry.dataset.profileId);
});

// The lead record decides whether the drawer opens; activity or notes failing
// only marks that tab, so one broken sub-request cannot block the profile.
async function openLead(id) {
  window.AureumSidebarBadges?.markLeadSeen((state.leads?.items || []).find(item => String(item.id) === String(id)) || id);
  const request = state.leadDetailRequest = (state.leadDetailRequest || 0) + 1;
  state.drawer = 'lead'; state.leadDetail = null; render();
  const [detail] = await Promise.allSettled([apiFetch(`/api/leads/${id}`)]);
  if (request !== state.leadDetailRequest) return;
  state.leadDetail = detail.status === 'rejected' ? profileLoadError(detail.reason, id) : {
    data: detail.value.data
  };
  render();
}

function bind() {
  baseBind();
  document.querySelectorAll('[data-reload-dashboard]').forEach(el => el.addEventListener('click', () => loadDashboard({ force: true })));
  document.querySelectorAll('[data-reload-leads]').forEach(el => el.addEventListener('click', () => loadLeads(state.screen === 'my-leads', true)));
  document.querySelectorAll('[data-lead-status]').forEach(el => el.addEventListener('click', () => { state.leadFilters.status = el.dataset.leadStatus; render(); }));
  document.querySelectorAll('[data-clear-lead-filters]').forEach(el => el.addEventListener('click', () => { state.leadFilters = { q: '', status: '', source: '' }; render(); }));
  const leadSearch = document.querySelector('[data-lead-search]');
  if (leadSearch) leadSearch.addEventListener('input', event => { state.leadFilters.q = event.target.value; render(); });
  const leadSource = document.querySelector('[data-lead-source]');
  if (leadSource) leadSource.addEventListener('change', event => { state.leadFilters.source = event.target.value; render(); });
  document.querySelectorAll('[data-lead-open]').forEach(el => el.addEventListener('click', () => openLead(el.dataset.leadOpen)));
  document.querySelectorAll('[data-lead-note]').forEach(el => el.addEventListener('click', () => openLead(el.dataset.leadNote)));
  document.querySelectorAll('[data-lead-toast]').forEach(el => el.addEventListener('click', () => showToast(el.dataset.leadToast)));
  document.querySelectorAll('[data-lead-customer]').forEach(el => el.addEventListener('click', () => openCustomer(el.dataset.leadCustomer)));
  const leadStatusForm = document.querySelector('#lead-status-form');
  if (leadStatusForm) leadStatusForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(leadStatusForm).entries()); try { await apiFetch(`/api/leads/${state.leadDetail.data.id}/status`, { method: 'PATCH', body: JSON.stringify(data) }); await openLead(state.leadDetail.data.id); await loadLeads(state.screen === 'my-leads'); } catch (error) { showToast(error.message); } });
  const addLeadForm = document.querySelector('#add-lead-form');
  if (addLeadForm) addLeadForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(addLeadForm).entries()); try { await apiFetch('/api/leads', { method: 'POST', body: JSON.stringify(data) }); showToast('Lead saved to registry'); navigate(state.role === 'SALES_AGENT' ? 'my-leads' : 'leads'); } catch (error) { showToast(error.message); } });
}

function showToast(message) {
  state.toast = message;
  render();
  window.setTimeout(() => { state.toast = ''; render(); }, 2600);
}

function customerInitials(name) { return String(name || '').split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase(); }

function renderWithSearchFocus(selector) {
  if (window.AureumSearch?.preserve) return window.AureumSearch.preserve(selector, () => render());
  return render();
}

async function loadCustomers(force = false, options = {}) {
  if (!state.authUser) return;
  const sessionKey = portalSessionKey();
  state.customerModule = state.customerModule || {};
  const paging = state.customerModule.pagination = { page: 1, pageSize: 25, ...(state.customerModule.pagination || {}) };
  const requestToken = (state.customers.requestToken || 0) + 1;
  const queryAtRequest = String(state.customerModule.filters?.search || '');
  const renderWithCustomerFilterFocus = () => {
    const restoreFocus = options.filterFocus && (document.activeElement?.matches?.(options.filterFocus) || (options.filterFocusFrom && document.activeElement?.matches?.(options.filterFocusFrom)));
    if (typeof renderWithSearchFocus === 'function') renderWithSearchFocus('[data-customer-module-search], [data-customer-search]'); else render();
    if (restoreFocus && state.screen === 'customers') document.querySelector(options.filterFocus)?.focus({ preventScroll: true });
  };
  state.customers = { ...state.customers, requestToken, loading: true, error: '', items: state.customers.items || [] };
  renderWithCustomerFilterFocus();
  try {
    const filters = state.customerModule.filters || {};
    const query = window.AureumCustomerFilters?.buildQuery(filters, paging) || new Map([['page', String(paging.page)], ['pageSize', String(paging.pageSize)]]);
    // The feature module shares this query with CSV export. Retain the original
    // compatible query behavior for the shell's fallback renderer if its script is absent.
    if (!window.AureumCustomerFilters) {
      for (const [field, key] of Object.entries({search:'q', status:'status', source:'source', city:'city', clientType:'clientType', interestedIn:'interest', agentId:'agentId'})) {
        if (filters[field] && !(field === 'agentId' && state.role === 'SALES_AGENT')) query.set(key, filters[field]);
      }
      if (['very_cold', 'cold', 'moderate', 'hot', 'very_hot'].includes(filters.temperature)) query.set('temperature', filters.temperature);
      const recentTask = window.AureumLeadTaskFilters?.selection(filters);
      if (recentTask?.recentTaskType) query.set('recentTaskType', recentTask.recentTaskType);
      if (recentTask?.recentTaskSubtype) query.set('recentTaskSubtype', recentTask.recentTaskSubtype);
      const customerDate = window.AureumDateFilter?.query(filters.dateRange || 'all', filters.startDate || '', filters.endDate || '');
      if (customerDate) { query.set('dateFrom', customerDate.start); query.set('dateTo', customerDate.end); }
    }
    const queryString = [...query].map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    const endpoint = `${state.role === 'SALES_AGENT' ? '/api/customers/my' : '/api/customers'}?${queryString}`;
    const result = await apiFetch(endpoint, { cacheTtl: 30 * 1000, force });
    if (sessionKey !== portalSessionKey() || requestToken !== state.customers.requestToken) return;
    // A newer keystroke may be waiting for the search debounce. Do not
    // repaint the previous query's results or disturb the input focus.
    if (queryAtRequest !== String(state.customerModule.filters?.search || '')) {
      state.customers = { ...state.customers, requestToken, loading: false };
      return;
    }
    state.customers = { requestToken, loading: false, error: '', items: result.data || [], meta: result.meta || null };
  } catch (error) {
    if (sessionKey !== portalSessionKey() || requestToken !== state.customers.requestToken) return;
    if (queryAtRequest !== String(state.customerModule.filters?.search || '')) {
      state.customers = { ...state.customers, requestToken, loading: false };
      return;
    }
    state.customers = { ...state.customers, requestToken, loading: false, error: error.message, items: state.customers.items || [] };
  }
  renderWithCustomerFilterFocus();
}

async function openCustomer(customerId) {
  const request = state.customerDetailRequest = (state.customerDetailRequest || 0) + 1;
  state.drawer = 'customer'; state.customerId = customerId; state.customerDetail = null; state.customerTab = 'overview'; render();
  try { const result = await apiFetch(`/api/customers/${customerId}`); if (request !== state.customerDetailRequest) return; state.customerDetail = result; render(); }
  catch (error) { if (request !== state.customerDetailRequest) return; state.customerDetail = profileLoadError(error, customerId); render(); }
}

function customerTable(items) {
  if (!items.length) return '<div class="empty-state"><strong>No clients found</strong>Try clearing filters or add a client from an approved lead.</div>';
  return `<div class="table-wrap"><table><thead><tr><th>Client</th><th>Email</th><th>City</th><th>Interested in</th><th>Advisor</th><th>Status</th><th>Last activity</th><th>Next follow-up</th><th>Action</th></tr></thead><tbody>${items.map(customer => `<tr><td>${person(customer.full_name, customerInitials(customer.full_name), protectedContactList(customer, customer.full_name))}</td><td>${customer.email || '-'}</td><td>${customer.city || '-'}</td><td><b>${customer.interest}</b><div class="person-meta">${customer.budget || 'Budget pending'}</div></td><td>${customer.agent || 'Unassigned'}</td><td>${badge(customer.status)}</td><td>${customer.last_activity || '-'}</td><td>${customer.next || 'Not scheduled'}</td><td><button class="table-action" data-customer-id="${customer.id}">Open profile ${icons.arrow}</button></td></tr>`).join('')}</tbody></table></div>`;
}

function renderCustomers() {
  const items = state.customers.items || [];
  const hotCount = items.filter(item => ['Hot', 'Interested'].includes(item.status)).length;
  const followCount = items.filter(item => item.status === 'Follow-up').length;
  const closedCount = items.filter(item => ['Closed Won', 'Closed'].includes(item.status)).length;
  const customerContent = state.customers.loading ? '<div class="empty-state"><strong>Loading client registry</strong>Syncing your permitted client profiles.</div>' : state.customers.error ? `<div class="empty-state"><strong>Unable to load clients</strong>${state.customers.error}<br/><button class="btn btn-secondary btn-sm" data-reload-customers>Retry</button></div>` : customerTable(items);
  return pageHeader('Client relationships', 'Clients', 'Search, understand, and move every assigned client relationship forward.', '<button class="btn btn-secondary">Export client list</button><button class="btn btn-gold" data-screen="add-lead">+ Add client</button>') + `<section class="grid grid-4">${kpi('Total clients', String(items.length || (state.role === 'SALES_AGENT' ? 26 : 684)), state.role === 'SALES_AGENT' ? 'Assigned to me' : 'Permitted scope')} ${kpi('Active clients', String(items.filter(item => ['New', 'Contacted', 'Qualified', 'Hot', 'Warm', 'Cold', 'Follow-up', 'Visit Scheduled', 'Visit Completed', 'Meeting Scheduled', 'Negotiation', 'Booking'].includes(item.status)).length || 12), '+9%')} ${kpi('Hot / booking', String(hotCount || 3), 'High intent')} ${kpi('Follow-ups due', String(followCount || 4), 'Needs attention', 'down')}</section><section class="card table-card" style="margin-top:18px"><div class="tabs">${["New","Contacted","Qualified","Hot","Warm","Cold","Follow-up","Visit Scheduled","Visit Completed","Meeting Scheduled","Negotiation","Booking","Closed Won","No Response","Not Interested","Invalid"].map((tab, i) => `<button class="tab ${i === 0 ? 'active' : ''}" data-customer-tab-filter="${tab}">${tab}</button>`).join('')}</div><div class="filter-bar"><div class="search-box">${icons.search}<input data-customer-search placeholder="Search by name, phone, WhatsApp, or email" /></div><select class="select" data-customer-status><option value="">All statuses</option><option>New</option><option>Contacted</option><option>Qualified</option><option>Hot</option><option>Warm</option><option>Cold</option><option>Follow-up</option><option>Visit Scheduled</option><option>Visit Completed</option><option>Meeting Scheduled</option><option>Negotiation</option><option>Booking</option><option>Closed Won</option><option>No Response</option><option>Not Interested</option><option>Invalid</option></select><select class="select"><option>All interests</option><option>1 Bed Apartment</option><option>Commercial Shop</option><option>Corporate Office</option></select>${state.role !== 'SALES_AGENT' ? '<select class="select"><option>All advisors</option><option>Ali Raza</option><option>Sales Manager</option></select>' : ''}<button class="btn btn-secondary btn-sm" data-reload-customers>Reset filters</button></div>${customerContent}</section>`;
}

function renderCustomerDrawer() {
  const detail = state.customerDetail;
  if (!detail) return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer"><div class="drawer-header"><div><div class="eyebrow">Client relationship</div><h2>Loading profile.</h2></div><button class="drawer-close" data-close-drawer>${icons.close}</button></div><div class="empty-state">Loading permitted client details.</div></aside>`;
  if (detail.error) return profileErrorDrawer(detail, { kind: 'customer', closeAttr: 'data-close-drawer' });
  const c = detail.data;
  let body = `<div class="detail-grid"><div><div class="detail-label">Phone / WhatsApp</div><div class="detail-value">${protectedContactList(c, c.full_name)}</div></div><div><div class="detail-label">Email</div><div class="detail-value">${c.email || '-'}</div></div><div><div class="detail-label">City / area</div><div class="detail-value">${c.city} ? ${c.area}</div></div><div><div class="detail-label">Interested in</div><div class="detail-value">${c.interest}</div></div><div><div class="detail-label">Budget</div><div class="detail-value">${c.budget || '-'}</div></div><div><div class="detail-label">Lead source</div><div class="detail-value">${c.source}</div></div><div><div class="detail-label">Next follow-up</div><div class="detail-value">${c.next}</div></div></div><div class="legend" style="margin-top:16px">${(c.tags || []).map(tag => badge(tag)).join(' ')}</div>`;
  if (state.customerTab === 'timeline') body = `<div class="timeline">${(detail.timeline || []).map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><div class="timeline-title">${item.activity_type}</div><div class="timeline-copy">${item.description}</div><div class="timeline-time">${window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(item.created_at) : item.created_at}</div></div></div>`).join('') || '<div class="empty-state">No activity recorded yet.</div>'}</div>`;
  if (state.customerTab === 'notes') body = `<div class="timeline">${(detail.notes || []).map(note => `<div class="timeline-item"><div class="timeline-dot"></div><div><div class="timeline-title">Note</div><div class="timeline-copy">${note.note}</div><div class="timeline-time">${window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(note.created_at) : note.created_at}</div></div></div>`).join('') || '<div class="empty-state">No notes yet.</div>'}</div><form id="customer-note-form" class="drawer-section"><div class="form-field"><label>Add a note</label><textarea name="note" rows="3" placeholder="Capture the next useful detail." required></textarea></div><button class="btn btn-gold" type="submit">Save note</button></form>`;
  if (state.customerTab === 'follow-ups') body = `<div class="timeline">${(detail.followUps || []).map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><div class="timeline-title">${item.type} ? ${item.status}</div><div class="timeline-copy">${item.note || 'No note added.'}</div><div class="timeline-time">${item.due_date} ? ${item.agent}</div></div></div>`).join('') || '<div class="empty-state">No follow-ups yet.</div>'}</div><form id="customer-followup-form" class="drawer-section"><div class="form-grid"><div class="form-field"><label>Type</label><select name="type"><option>Phone call</option><option>WhatsApp</option><option>Plan review</option></select></div><div class="form-field"><label>Due date / time</label><input name="due_date" value="Tomorrow ? 10:00 AM" required /></div><div class="form-field full"><label>Note</label><input name="note" placeholder="What should happen next?" /></div></div><button class="btn btn-gold" type="submit">Schedule follow-up</button></form>`;
  return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer"><div class="drawer-header"><div><div class="eyebrow">Client relationship</div><h2>${c.full_name}</h2><p class="page-subtitle">${badge(c.status)} ? ${c.agent} ? ${c.source}</p></div><button class="drawer-close" data-close-drawer>${icons.close}</button></div><div class="drawer-section"><div class="header-actions"><button class="btn btn-gold btn-sm" data-customer-toast="Call opened">${icons.phone} Call</button><button class="btn btn-secondary btn-sm" data-customer-toast="WhatsApp opened">${icons.whatsapp} WhatsApp</button><button class="btn btn-secondary btn-sm" data-customer-tab="notes">+ Add note</button></div></div><div class="tabs" style="padding:0"><button class="tab ${state.customerTab === 'overview' ? 'active' : ''}" data-customer-tab="overview">Overview</button><button class="tab ${state.customerTab === 'timeline' ? 'active' : ''}" data-customer-tab="timeline">Timeline</button><button class="tab ${state.customerTab === 'notes' ? 'active' : ''}" data-customer-tab="notes">Notes</button><button class="tab ${state.customerTab === 'follow-ups' ? 'active' : ''}" data-customer-tab="follow-ups">Follow-ups</button></div><div class="drawer-section">${body}</div></aside>`;
}

function renderAccessDenied() {
  return `<div class="access-denied"><div class="access-mark">${icons.lock}</div><div class="eyebrow">Protected route</div><h1>Access Denied</h1><p>You do not have permission to view this page.</p><div class="access-path">Requested screen: <strong>${screenLabel(state.deniedPath)}</strong></div><button class="btn btn-primary" data-screen="dashboard">Return to dashboard</button></div>`;
}

// The login attempt belongs to the current portal-session revision. Keep only
// its identifier for a possible form redraw, never the submitted password.
let loginAttempt = null;
function currentLoginAttempt() {
  return loginAttempt && !state.authUser && loginAttempt.sessionKey === portalSessionKey() ? loginAttempt : null;
}

function setLoginBusy(form, busy) {
  if (!form) return;
  form.setAttribute('aria-busy', String(busy));
  const submit = form.querySelector('.login-submit');
  submit.disabled = busy;
  submit.setAttribute('aria-busy', String(busy));
  submit.querySelector('.login-submit-label').hidden = busy;
  submit.querySelector('.login-submit-loading').hidden = !busy;
  form.querySelector('#userIdentifier').readOnly = busy;
  form.querySelector('#userPassword').readOnly = busy;
  form.querySelector('[data-toggle-password]').disabled = busy;
  const progress = document.querySelector('#login-progress-msg');
  if (progress) progress.textContent = busy ? 'Signing in\u2026' : '';
}

async function submitLogin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (state.authUser || currentLoginAttempt() || !form.reportValidity()) return;
  const identifier = form.querySelector('#userIdentifier');
  const password = form.querySelector('#userPassword');
  const attempt = { sessionKey: portalSessionKey(), identifier: identifier.value };
  loginAttempt = attempt;
  state.loginError = '';
  const errorRegion = form.querySelector('#login-error-msg');
  if (errorRegion) errorRegion.textContent = '';
  setLoginBusy(form, true);
  let result;
  try {
    result = await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ identifier: attempt.identifier, password: password.value }) });
    if (typeof result?.user?.role !== 'string' || !result.user.role) throw new Error('The sign-in response was incomplete. Please try again.');
  } catch (error) {
    // Do not overwrite an authenticated or replacement session with a stale
    // failure. A rejected attempt always returns an empty, masked password.
    password.value = '';
    if (currentLoginAttempt() !== attempt) {
      if (loginAttempt === attempt) loginAttempt = null;
      return;
    }
    loginAttempt = null;
    state.loginError = error.code === 'SAVE_UNCONFIRMED' ? 'Unable to confirm sign-in. Please try again.' : error.message;
    const currentForm = document.querySelector('#login-form');
    if (!currentForm) return;
    setLoginBusy(currentForm, false);
    currentForm.querySelector('#userIdentifier').value = attempt.identifier;
    const retryPassword = currentForm.querySelector('#userPassword');
    retryPassword.value = '';
    retryPassword.type = 'password';
    const toggle = currentForm.querySelector('[data-toggle-password]');
    toggle.innerHTML = icons.eye;
    toggle.setAttribute('aria-label', 'Show password');
    toggle.setAttribute('aria-pressed', 'false');
    const region = currentForm.querySelector('#login-error-msg');
    const alert = document.createElement('div');
    alert.className = 'login-error';
    alert.textContent = state.loginError;
    region.replaceChildren(alert);
    retryPassword.focus();
    return;
  }
  password.value = '';
  if (currentLoginAttempt() !== attempt) {
    if (loginAttempt === attempt) loginAttempt = null;
    return;
  }
  loginAttempt = null;
  state.authUser = result.user;
  state.role = result.user.role.toUpperCase();
  state.screen = 'dashboard';
  state.ready = true;
  window.aureumEnsurePresenceHeartbeat?.();
  window.aureumEnsureNotificationPolling?.();
  render();
  if (typeof loadDashboard === 'function') loadDashboard();
  loadFollowups();
  showToast('Welcome to the Aureum workspace');
}

function renderLogin() {
  return `<div class="login-page"><section class="login-brand" aria-label="Aureum branding"><div class="login-brand-visual" aria-hidden="true"></div><div class="login-brand-content"><div class="brand"><img class="brand-logo" src="/assets/aureum-logo.png" alt="Aureum Sales CRM" /><div class="brand-copy"><div class="brand-title">Aureum Mall & Residences</div><div class="brand-subtitle">Sales operations platform</div></div></div><div class="login-location">Lahore &middot; Pakistan</div><div class="login-copy"><h1>Your sales.<br/>One workspace.</h1><p>Pipeline, clients, follow-ups, and team performance &mdash; everything your sales floor needs, nothing it doesn&rsquo;t.</p></div><div class="login-feature-row"><div class="login-feature"><div class="login-feature-num">01</div><strong>Pipeline</strong><span>Capture and qualify every inbound lead</span></div><div class="login-feature"><div class="login-feature-num">02</div><strong>Clients</strong><span>Full history, notes, and status at a glance</span></div><div class="login-feature"><div class="login-feature-num">03</div><strong>Follow-ups</strong><span>Scheduled actions so nothing slips</span></div></div></div></section><section class="login-form-wrap" aria-label="Sign in form"><form class="login-form" id="login-form" aria-busy="false"><div class="login-form-brand"><img class="brand-logo" src="/assets/aureum-logo.png" alt="Aureum" /><div><div class="brand-title">Aureum Sales CRM</div><div class="brand-subtitle">Sales operations platform</div></div></div><div class="eyebrow">Sign in to continue</div><h2>Welcome back</h2><p class="page-subtitle" style="margin-bottom:24px">Use your company credentials to access your assigned workspace.</p><div class="form-field"><label for="userIdentifier">${icons.mail} Work email or phone</label><input id="userIdentifier" name="identifier" required value="${escapeProfileText(currentLoginAttempt()?.identifier || '')}" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" placeholder="name@company.com or phone" aria-describedby="login-error-msg" /></div><div class="form-field"><label for="userPassword">${icons.key} Password</label><div class="password-field"><input id="userPassword" name="password" required value="" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" placeholder="Enter your password" aria-describedby="login-error-msg" /><button class="password-toggle" type="button" aria-label="Show password" aria-pressed="false" data-toggle-password>${icons.eye}</button></div></div><div class="form-help-row"><label class="checkbox"><input type="checkbox" name="remember" /> Keep me signed in for 30 days</label></div><div id="login-error-msg" role="alert" aria-live="polite" aria-atomic="true">${state.loginError ? `<div class="login-error">${escapeProfileText(state.loginError)}</div>` : ''}</div><button class="btn btn-primary login-submit" type="submit" aria-busy="false"><span class="login-submit-label">${icons.lock} Sign in</span><span class="login-submit-loading" hidden>${icons.lock} Signing in&hellip;</span></button><p class="login-note-min">Need help? Contact your administrator.</p><div class="login-footer-links"><a href="https://aureummall.info/terms" target="_blank" rel="noopener">Terms of Service</a><span aria-hidden="true">&middot;</span><a href="https://aureummall.info/privacy" target="_blank" rel="noopener">Privacy Policy</a></div></form><div id="login-progress-msg" class="login-progress-status" role="status" aria-live="polite" aria-atomic="true"></div></section></div>`;
}

function render() {
  if (!state.ready) { app.innerHTML = '<div class="loading-screen"><img class="brand-logo" src="/assets/aureum-logo.png" alt="Aureum" /><div>Loading Aureum CRM.</div></div>'; return; }
  if (state.startupError) { app.innerHTML = renderPortalStartupError(); return; }
  if (!state.authUser || state.screen === 'login') { app.innerHTML = renderLogin(); bind(); return; }
  if (state.screen !== 'unauthorized' && !canAccess(state.screen)) { state.deniedPath = state.screen; state.screen = 'unauthorized'; }
  if (state.screen === 'unauthorized') { app.innerHTML = layout(renderAccessDenied()); syncSidebarCollapsedDom(); bind(); return; }
  // Feature modules can register a page renderer, while the shell retains
  // lifecycle, layout, access-denied, and event-binding responsibility.
  const contentRenderer = typeof window.renderPortalContent === 'function' ? window.renderPortalContent : renderPortalContent;
  const content = contentRenderer();
  app.innerHTML = layout(content);
  syncSidebarCollapsedDom();
  bind();
  window.AureumCustomerFilterEnhancer?.();
}

async function logout() {
  await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  window.aureumStopNotificationPolling?.();
  state.mobileSidebarOpen = false; state.navigationRestore = null; state.authUser = null; state.userMenu = false; state.screen = 'login'; state.ready = true; render();
}

window.addEventListener('popstate', () => {
  state.mobileSidebarOpen = false;
  if (!state.authUser) { state.screen = 'login'; render(); return; }
  const previousSection = state.screen === 'reports' ? currentReportSection() : null;
  state.screen = routeScreenForLocation();
  if (state.screen === 'reports') {
    const activeSection = reportSectionForLocation();
    const touchesKpi = previousSection === 'kpi' || activeSection === 'kpi';
    if (touchesKpi) state.drawer = null;
    state.reports = { ...(state.reports || {}), activeSection, reportUrlStateSource: '',
      ...(touchesKpi ? { data: null, detail: null, error: '', loading: true, apiMeta: {}, requestId: Number(state.reports?.requestId || 0) + 1 } : {}) };
    state.reportMenuOpen = true;
  }
  render();
  if (state.screen === 'leads') loadLeads(false);
  if (state.screen === 'my-leads') loadLeads(true);
  if (state.screen === 'lead-bank') window.loadLeadBank?.();
  if (state.screen === 'meta-inbox') window.loadMetaIntake?.();
  if (state.screen === 'customers') loadCustomers();
  if (state.screen === 'follow-ups') loadFollowups();
  if (state.screen === 'tasks' && typeof loadTasks === 'function') loadTasks();
  if (state.screen === 'reports' && typeof loadReports === 'function') loadReports(true);
});


// Follow-up and customer interaction layer for the local CRM prototype.
const followupTypes = ['Call', 'WhatsApp', 'Email', 'Payment Plan Follow-up', 'Booking Follow-up', 'Site Visit Reminder', 'General Follow-up'];
const followupStatuses = ['All', 'Pending', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'];

function followupDateLabel(date, time) {
  if (!date) return 'Not scheduled';
  const parsed = new Date(`${date}T${time || '00:00'}:00+05:00`);
  if (Number.isNaN(parsed.getTime())) return `${date} ? ${time || ''}`;
  return window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(parsed) : parsed.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

async function loadFollowups(force = false) {
  if (!state.authUser) return;
  const sessionKey = portalSessionKey();
  state.followupModule = state.followupModule || {};
  const moduleState = state.followupModule;
  const paging = moduleState.pagination = { page: 1, pageSize: 25, ...(moduleState.pagination || {}) };
  const requestToken = (state.followups.requestToken || 0) + 1;
  state.followups = { ...state.followups, requestToken, loading: true, error: '', items: state.followups.items || [] };
  if (typeof renderWithSearchFocus === 'function') renderWithSearchFocus('[data-followup-module-search], [data-followup-search]'); else render();
  try {
    const query = new Map([['page', String(paging.page)], ['pageSize', String(paging.pageSize)]]);
    query.set('activeList', '1');
    const search = String(moduleState.search || '').trim().replace(/\s+/g, ' ');
    if (search) query.set('q', search);
    const effectiveDateFilter = moduleState.date;
    if (moduleState.temperature) query.set('temperature', moduleState.temperature);
    if (effectiveDateFilter && effectiveDateFilter !== 'all') query.set('date', effectiveDateFilter);
    if (moduleState.customStart) query.set('customStart', moduleState.customStart);
    if (moduleState.customEnd) query.set('customEnd', moduleState.customEnd);
    if (moduleState.selectedDate) query.set('selectedDate', moduleState.selectedDate);
    if (moduleState.agentId) query.set('agentId', moduleState.agentId);
    if (moduleState.type) query.set('type', moduleState.type);
    if (moduleState.taskType) query.set('taskType', moduleState.taskType);
    if (moduleState.taskGroup) query.set('taskGroup', moduleState.taskGroup);
    if (moduleState.recentTaskType) query.set('recentTaskType', moduleState.recentTaskType);
    if (moduleState.nextTaskType) query.set('nextTaskType', moduleState.nextTaskType);
    if (moduleState.overdueType) query.set('overdueTask', moduleState.overdueType);
    if (moduleState.city) query.set('city', moduleState.city);
    if (moduleState.sortKey) query.set('sortKey', moduleState.sortKey);
    if (moduleState.sortDirection) query.set('sortDirection', moduleState.sortDirection);
    const queryString = [...query].map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
    const endpoint = `${state.role === 'SALES_AGENT' ? '/api/follow-ups/my' : '/api/follow-ups'}?${queryString}`;
    const result = await apiFetch(endpoint, { cacheTtl: 15 * 1000, force });
    if (sessionKey !== portalSessionKey() || requestToken !== state.followups.requestToken) return;
    const terminal = item => window.AureumCRMStatusTags?.isTerminal(item.lead_status || item.customer_status, item.followup_tags) || item.cancelled_by_closure;
    state.followups = { requestToken, loading: false, error: '', items: (result.data || []).filter(item => !terminal(item)), meta: result.meta || null, appliedTemperature: query.get('temperature') || '', appliedSearch: (query.get('q') || '').toLowerCase(), lastSuccessfulAt: Date.now() };
  } catch (error) { if (sessionKey !== portalSessionKey() || requestToken !== state.followups.requestToken) return; state.followups = { ...state.followups, requestToken, loading: false, error: error.message, items: state.followups.items || [] }; }
  if (typeof renderWithSearchFocus === 'function') renderWithSearchFocus('[data-followup-module-search], [data-followup-search]'); else render();
}

function renderFollowups() {
  return pageHeader('Daily rhythm', 'Follow-ups', 'The Task Centre could not load.') + '<section class="card empty-state" role="alert"><h2>Follow-ups unavailable</h2><p>Reload the CRM to restore the current Follow-ups screen.</p></section>';
}

function openFollowup(id) {
  state.drawer = 'followup'; state.followupDetail = null; state.followupMode = ''; render();
  apiFetch(`/api/follow-ups/${id}`).then(result => { state.followupDetail = result; render(); }).catch(error => { state.followupDetail = { error: error.message }; render(); });
}

async function refreshFollowupDetail() {
  if (state.followupDetail?.data?.id) state.followupDetail = await apiFetch(`/api/follow-ups/${state.followupDetail.data.id}`).catch(error => ({ error: error.message }));
  await loadFollowups();
}

function renderDrawer() {
  if (state.drawer === 'meta-staging' && window.renderMetaStagingDrawer) return window.renderMetaStagingDrawer();
  if (state.drawer === 'customer') return renderCustomerDrawer();
  if (state.drawer === 'followup' || state.drawer === 'create-followup') return window.renderFollowupDrawer ? window.renderFollowupDrawer() : legacyRenderDrawer();
  if (state.drawer === 'lead') return window.renderLeadDrawer ? window.renderLeadDrawer() : legacyRenderDrawer();
  return legacyRenderDrawer();
}

function navigate(screen) {
  if (screen === 'reports') { navigateReportSection('activity'); return; }
  if (routePaths[screen]) window.history.pushState({}, '', routePaths[screen]);
  if (!canAccess(screen)) { state.drawer = null; state.deniedPath = screen; state.screen = 'unauthorized'; }
  else { state.drawer = null; state.screen = screen; }
  render();
  if (screen === 'leads') loadLeads(false);
  if (screen === 'my-leads') loadLeads(true);
  if (screen === 'lead-bank') window.loadLeadBank?.();
  if (screen === 'meta-inbox') window.loadMetaIntake?.();
  if (screen === 'customers') loadCustomers();
  if (screen === 'follow-ups') loadFollowups();
  if (screen === 'tasks' && typeof loadTasks === 'function') loadTasks();
}

function baseBind() {
  document.querySelectorAll('[data-report-nav-toggle]').forEach(el => el.addEventListener('click', toggleReportNavigation));
  document.querySelectorAll('[data-report-nav-section]').forEach(el => el.addEventListener('click', () => navigateReportSection(el.dataset.reportNavSection)));
  document.querySelectorAll('[data-screen]').forEach(el => el.addEventListener('click', () => navigate(el.dataset.screen)));
  document.querySelectorAll('[data-drawer]').forEach(el => el.addEventListener('click', () => { state.drawer = el.dataset.drawer; state.drawerName = el.dataset.name || ''; render(); }));
  document.querySelectorAll('[data-close-drawer]').forEach(el => el.addEventListener('click', () => { state.drawer = null; state.followupMode = ''; render(); }));
  document.querySelectorAll('[data-toast]').forEach(el => el.addEventListener('click', () => showToast(el.dataset.toast)));
  document.querySelectorAll('[data-user-menu]').forEach(el => el.addEventListener('click', () => { state.userMenu = !state.userMenu; render(); }));
  document.querySelectorAll('[data-logout]').forEach(el => el.addEventListener('click', logout));
  document.querySelectorAll('[data-customer-id]').forEach(el => el.addEventListener('click', () => openCustomer(el.dataset.customerId)));
  document.querySelectorAll('[data-reload-customers]').forEach(el => el.addEventListener('click', () => loadCustomers(true)));
  document.querySelectorAll('[data-customer-tab]').forEach(el => el.addEventListener('click', () => { state.customerTab = el.dataset.customerTab; render(); }));
  document.querySelectorAll('[data-customer-toast]').forEach(el => el.addEventListener('click', () => showToast(el.dataset.customerToast)));
  document.querySelectorAll('[data-followup-date]').forEach(el => el.addEventListener('click', () => { state.followupDateFilter = el.dataset.followupDate; render(); }));
  document.querySelectorAll('[data-followup-status]').forEach(el => el.addEventListener('click', () => { state.followupTab = el.dataset.followupStatus; render(); }));
  document.querySelectorAll('[data-reload-followups]').forEach(el => el.addEventListener('click', () => loadFollowups(true)));
  document.querySelectorAll('[data-create-followup]').forEach(el => el.addEventListener('click', () => { state.drawer = 'create-followup'; render(); }));
  document.querySelectorAll('[data-followup-open]').forEach(el => el.addEventListener('click', () => openFollowup(el.dataset.followupOpen)));
  document.querySelectorAll('[data-followup-customer]').forEach(el => el.addEventListener('click', () => openCustomer(el.dataset.followupCustomer)));
  document.querySelectorAll('[data-followup-reschedule]').forEach(el => el.addEventListener('click', () => { state.followupMode = 'reschedule'; render(); }));
  document.querySelectorAll('[data-followup-missed]').forEach(el => el.addEventListener('click', async () => { await apiFetch(`/api/follow-ups/${el.dataset.followupMissed}/missed`, { method: 'PATCH', body: JSON.stringify({ reason: 'Marked missed from workspace' }) }); state.followupMode = ''; await refreshFollowupDetail(); }));
  document.querySelectorAll('[data-followup-complete]').forEach(el => el.addEventListener('click', async () => { if (state.drawer === 'followup') { state.followupMode = 'complete'; render(); return; } await apiFetch(`/api/follow-ups/${el.dataset.followupComplete}/complete`, { method: 'PATCH', body: JSON.stringify({ completion_note: 'Completed from follow-up list' }) }); await loadFollowups(); }));
  const createForm = document.querySelector('#create-followup-form');
  if (createForm) createForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(createForm).entries()); try { await apiFetch('/api/follow-ups', { method: 'POST', body: JSON.stringify(data) }); state.drawer = null; state.followupMode = ''; state.followupPrefill = null; await loadFollowups(); showToast('Follow-up scheduled'); } catch (error) { showToast(error.message); } });
  const rescheduleForm = document.querySelector('#reschedule-followup-form');
  if (rescheduleForm) rescheduleForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(rescheduleForm).entries()); try { await apiFetch(`/api/follow-ups/${state.followupDetail.data.id}/reschedule`, { method: 'PATCH', body: JSON.stringify(data) }); state.followupMode = ''; await refreshFollowupDetail(); } catch (error) { showToast(error.message); } });
  const completeForm = document.querySelector('#complete-followup-form');
  if (completeForm) completeForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(completeForm).entries()); try { await apiFetch(`/api/follow-ups/${state.followupDetail.data.id}/complete`, { method: 'PATCH', body: JSON.stringify(data) }); state.followupMode = ''; await refreshFollowupDetail(); } catch (error) { showToast(error.message); } });
  const noteForm = document.querySelector('#customer-note-form');
  if (noteForm) noteForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(noteForm).entries()); try { await apiFetch(`/api/customers/${state.customerId}/notes`, { method: 'POST', body: JSON.stringify(data) }); const result = await apiFetch(`/api/customers/${state.customerId}`); state.customerDetail = result; showToast('Client note saved'); } catch (error) { showToast(error.message); } render(); });
  const customerFollowupForm = document.querySelector('#customer-followup-form');
  if (customerFollowupForm) customerFollowupForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(customerFollowupForm).entries()); try { await apiFetch(`/api/customers/${state.customerId}/follow-ups`, { method: 'POST', body: JSON.stringify(data) }); const result = await apiFetch(`/api/customers/${state.customerId}`); state.customerDetail = result; await loadFollowups(true); showToast('Client follow-up scheduled'); } catch (error) { showToast(error.message); } render(); });
  const login = document.querySelector('#login-form');
  if (login) {
    login.addEventListener('submit', submitLogin);
    setLoginBusy(login, Boolean(currentLoginAttempt()));
  }
  const passwordToggle = document.querySelector('[data-toggle-password]');
  if (passwordToggle) passwordToggle.addEventListener('click', () => { const password = document.querySelector('#userPassword'); if (!password) return; const willShow = password.type === 'password'; password.type = willShow ? 'text' : 'password'; passwordToggle.innerHTML = willShow ? icons.eyeOff : icons.eye; passwordToggle.setAttribute('aria-label', willShow ? 'Hide password' : 'Show password'); passwordToggle.setAttribute('aria-pressed', String(willShow)); });
}

async function boot() {
  const requestedScreen = routeScreenForLocation();
  try { const result = await apiFetch('/api/auth/me'); state.authUser = result.user; state.role = result.user.role.toUpperCase(); state.screen = requestedScreen; }
  catch { state.authUser = null; state.screen = 'login'; }
  state.ready = true;
  if (state.authUser && state.screen === 'reports') { state.reports.activeSection = reportSectionForLocation(); state.reportMenuOpen = true; }
  render();
  if (state.authUser && state.screen === 'leads') loadLeads(false);
  if (state.authUser && state.screen === 'my-leads') loadLeads(true);
  if (state.authUser && state.screen === 'meta-inbox') window.loadMetaIntake?.();
  if (state.authUser && state.screen === 'customers') loadCustomers();
  if (state.authUser && state.screen === 'follow-ups') loadFollowups();
  if (state.authUser && state.screen === 'tasks' && typeof loadTasks === 'function') loadTasks();
  if (state.authUser && state.screen === 'reports' && typeof loadReports === 'function') loadReports();
}

async function loadDashboard() {
  if (!state.authUser) return;
  state.dashboard = { loading: true, error: '', data: state.dashboard.data };
  render();
  try {
    const names = ['summary', 'lead-inflow', 'lead-sources', 'follow-up-performance', 'conversion-overview', 'recent-leads', 'today-follow-ups'];
    const entries = await Promise.all(names.map(name => apiFetch(`/api/dashboard/${name}`)));
    const data = Object.fromEntries(names.map((name, index) => [name === 'lead-inflow' ? 'leadInflow' : name === 'lead-sources' ? 'leadSources' : name === 'follow-up-performance' ? 'followUpPerformance' : name === 'conversion-overview' ? 'conversionOverview' : name === 'recent-leads' ? 'recentLeads' : name === 'today-follow-ups' ? 'todayFollowUps' : 'summary', entries[index].data]));
    if (['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role)) data.agentPerformance = (await apiFetch('/api/dashboard/agent-performance')).data;
    state.dashboard = { loading: false, error: '', data };
  } catch (error) { state.dashboard = { loading: false, error: error.message, data: null }; }
  render();
}

function dashboardSourceRows(items) {
  return (items || []).map((item, index) => `<div class="source-row"><span class="source-name"><i style="background:${['#b6904f', '#e4c782', '#765c3a', '#d8cbb7', '#a98654'][index % 5]}"></i>${item.name}</span><b>${item.value}%</b></div>`).join('');
}

function renderDashboard() {
  const data = state.dashboard.data;
  if (state.dashboard.loading && !data) return pageHeader('Aureum Mall & Residences', 'Loading command center', 'Syncing the dashboard for your permitted scope.') + '<div class="card empty-state"><strong>Loading dashboard data</strong>Preparing your role-aware sales view.</div>';
  if (state.dashboard.error && !data) return pageHeader('Aureum Mall & Residences', 'Dashboard unavailable', 'The workspace could not load the latest metrics.') + `<div class="card empty-state"><strong>${state.dashboard.error}</strong><button class="btn btn-secondary" data-reload-dashboard>Retry</button></div>`;
  const summary = data?.summary || {};
  const isAgent = state.role === 'SALES_AGENT';
  const actions = isAgent ? '<button class="btn btn-secondary" data-screen="my-leads">My leads &rarr;</button><button class="btn btn-gold" data-screen="follow-ups">View follow-ups</button>' : `<button class="btn btn-secondary" data-screen="reports">View reports ${icons.arrow}</button><button class="btn btn-gold" data-screen="${isSalesManagerRole(state.role) ? 'add-lead' : 'leads'}">${isSalesManagerRole(state.role) ? '+ Add new lead' : 'View all leads'}</button>`;
  const inflow = data?.leadInflow || [];
  const maxInflow = Math.max(...inflow, 1);
  const recent = (data?.recentLeads || []).map(item => ({ name: item.name, initials: item.initials, meta: `${item.source} ? ${item.created}`, interest: item.interest, budget: '', source: item.source, agent: item.agent, status: item.status, next: item.created, contacted: item.created }));
  const welcomeName = state.authUser?.full_name || state.authUser?.fullName || roleLabels[state.role];
  const safeWelcomeName = window.AureumUI?.escape ? window.AureumUI.escape(welcomeName) : String(welcomeName);
  return pageHeader(data?.scopeLabel || (isAgent ? 'My workspace ? Personal overview' : 'Aureum Mall & Residences ? Executive view'), `Welcome back, ${safeWelcomeName}`, isAgent ? 'Your assigned pipeline, client relationships, and next actions in one focused view.' : 'Track permitted leads, follow-ups, clients, and sales performance from one calm command center.', actions) + `<section class="grid grid-4">${kpi(isAgent ? 'My leads' : 'Total leads', summary.totalLeads ?? '-', isAgent ? 'Assigned scope' : 'Permitted scope')} ${kpi(isAgent ? 'My new leads' : 'New leads', summary.newLeads ?? '-', 'Current pipeline')} ${kpi(isAgent ? 'My hot leads' : 'Hot leads', summary.hotLeads ?? '-', 'High intent')} ${kpi(isAgent ? 'Follow-ups today' : 'Follow-ups due', summary.followUpsDue ?? '-', `${summary.overdueFollowUps ?? 0} overdue`, 'down')}</section><section class="grid grid-2" style="margin-top:18px"><div class="card chart-card"><div class="section-title"><div><h3>Lead inflow trend</h3><p>Role-filtered inquiry velocity</p></div><span class="section-link">Last 12 months</span></div><div class="bar-chart">${inflow.map((value, index) => `<div class="bar-group"><div class="bar alt" style="height:${Math.max(18, (value / maxInflow) * 75)}%"></div><div class="bar" style="height:${Math.max(24, (value / maxInflow) * 100)}%"></div></div>`).join('')}</div><div class="bar-labels"><span>Jan</span><span>Feb</span><span>Mar</span><span>Apr</span><span>May</span><span>Jun</span><span>Jul</span><span>Aug</span><span>Sep</span><span>Oct</span><span>Nov</span><span>Dec</span></div></div><div class="card chart-card"><div class="section-title"><div><h3>Lead sources</h3><p>Visible acquisition channels</p></div></div><div class="donut-wrap"><div style="position:relative"><div class="donut"></div><div class="donut-label"><strong>${summary.totalLeads ?? '-'}</strong><span>${isAgent ? 'My leads' : 'Visible leads'}</span></div></div><div class="source-list">${dashboardSourceRows(data?.leadSources)}</div></div></div></section><section class="grid grid-2" style="margin-top:18px"><div class="card chart-card"><div class="section-title"><div><h3>Follow-up performance</h3><p>Current workload and outcomes</p></div></div>${(data?.followUpPerformance || []).map(item => `<div class="progress-row"><span>${item.name}</span><div class="progress-track"><div class="progress-value" style="width:${Math.min(100, item.value * 4)}%;background:${item.name === 'Overdue' || item.name === 'Missed' ? 'var(--red)' : item.name === 'Completed' ? 'var(--green)' : 'var(--gold)'}"></div></div><b>${item.value}</b></div>`).join('')}</div>${!isAgent ? `<div class="card chart-card"><div class="section-title"><div><h3>Agent performance</h3><p>${state.role === 'SALES_MANAGER' ? 'Team advisor benchmark' : 'Company advisor benchmark'}</p></div><span class="section-link" data-screen="reports">Leaderboard ${icons.arrow}</span></div>${(data?.agentPerformance || []).map(item => `<div class="progress-row"><span>${item.name}</span><div class="progress-track"><div class="progress-value" style="width:${parseFloat(item.conversion) * 4}%"></div></div><b>${item.conversion}</b></div>`).join('')}</div>` : `<div class="card chart-card"><div class="section-title"><div><h3>Conversion overview</h3><p>Your lead movement</p></div></div>${(data?.conversionOverview || []).slice(-5).map(item => `<div class="progress-row"><span>${item.name}</span><div class="progress-track"><div class="progress-value" style="width:${Math.min(100, item.value)}%"></div></div><b>${item.value}</b></div>`).join('')}</div>`}</section><section class="two-col" style="margin-top:18px"><div class="card table-card"><div class="table-head"><div><h3>Recent leads</h3><p class="page-subtitle">Latest permitted inquiries</p></div><button class="section-link" data-screen="${isAgent ? 'my-leads' : 'leads'}">View all ${icons.arrow}</button></div>${recent.length ? leadTable(recent, false) : '<div class="empty-state">No recent leads in your scope.</div>'}</div><div class="card card-pad"><div class="section-title"><div><h3>Today's follow-ups</h3><p>${isAgent ? 'Your scheduled touchpoints' : 'Scheduled team touchpoints'}</p></div><button class="section-link" data-screen="follow-ups">View all</button></div><div class="timeline">${(data?.todayFollowUps || []).map(item => `<div class="timeline-item"><div class="timeline-dot" style="background:${item.status === 'Overdue' ? 'var(--red)' : item.status === 'Completed' ? 'var(--green)' : 'var(--gold)'}"></div><div><div class="timeline-title">${item.time} ? ${item.customer}</div><div class="timeline-copy">${item.type} ? ${item.agent}</div><div class="timeline-time">${badge(item.status)}</div></div></div>`).join('') || '<div class="empty-state">No follow-ups for today.</div>'}</div></div></section>`;
}

async function loadLeads(my = false, force = false, options = {}) {
  if (!state.authUser) return;
  const sessionKey = portalSessionKey();
  state.leadModule = state.leadModule || {};
  const paging = state.leadModule.pagination = { page: 1, pageSize: 25, ...(state.leadModule.pagination || {}) };
  const requestToken = (state.leads.requestToken || 0) + 1;
  const searchOnly = Boolean(options.searchOnly);
  const queryAtRequest = String(state.leadFilters?.q || '');
  const searchFocus = options.searchFocus || null;
  const badgeScope = my ? 'my-leads' : 'leads';
  const renderWithFilterFocus = () => {
    const active = document.activeElement;
    const checkbox = active?.matches?.('[data-leads-filter-check]') ? { key: active.dataset.filterKey, value: active.value } : null;
    const restoreFocus = options.filterFocus && active?.matches?.(options.filterFocus);
    const scroll = document.querySelector('[data-leads-filter-scroll]')?.scrollTop;
    render();
    const pane = document.querySelector('[data-leads-filter-scroll]');
    if (pane && scroll != null) pane.scrollTop = scroll;
    if (state.screen === badgeScope && checkbox) [...document.querySelectorAll('[data-leads-filter-check]')].find(input => input.dataset.filterKey === checkbox.key && input.value === checkbox.value)?.focus({ preventScroll: true });
    else if (restoreFocus && state.screen === badgeScope) document.querySelector(options.filterFocus)?.focus({ preventScroll: true });
  };
  if (state.screen === badgeScope) {
    window.AureumSidebarBadges?.markLeadsSeen(sidebarLeadSnapshots[badgeScope] || state.leads.items || []);
  }
  // Search refreshes run in the background. Do not render a loading state while
  // the user is typing because replacing the input element drops keyboard focus.
  if (!searchOnly) {
    state.leads = { ...state.leads, requestToken, loading: true, error: '', items: state.leads.items || [] };
    renderWithFilterFocus();
  } else {
    state.leads = { ...state.leads, requestToken, error: '', items: state.leads.items || [] };
  }
  const query = new URLSearchParams({ page: String(paging.page), pageSize: String(paging.pageSize) });
  const filters = state.leadFilters || {};
  // No lifecycle-status control remains in the Leads registry. Discard any
  // stale in-memory selection so it cannot silently hide matching records.
  delete filters.status;
  if (filters.q) query.set('q', filters.q);
  const values = value => Array.isArray(value) ? value : value ? [value] : [];
  const appendValues = (key, value, allowed = null) => {
    [...new Set(values(value).map(item => String(item).trim()).filter(Boolean))].filter(item => !allowed || allowed.includes(item)).forEach(item => query.append(key, item));
  };
  ['statusTag', 'source', 'origin', 'clientType', 'city'].forEach(key => appendValues(key, filters[key]));
  appendValues('temperature', filters.temperature, ['very_cold', 'cold', 'moderate', 'hot', 'very_hot']);
  const recentTasks = window.AureumLeadTaskFilters?.selections?.(filters) || { recentTaskType: [], recentTaskSubtype: [] };
  appendValues('recentTaskType', recentTasks.recentTaskType);
  appendValues('recentTaskSubtype', recentTasks.recentTaskSubtype);
  appendValues('interest', filters.interest && values(filters.interest).length ? filters.interest : filters.propertyType);
  const leadDate = window.AureumDateFilter?.query(filters.dateRange || 'all', filters.startDate || '', filters.endDate || '');
  if (leadDate) { query.set('dateFrom', leadDate.start); query.set('dateTo', leadDate.end); }
  const canFilterAgent = !my && ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role);
  const allowedAssignments = my ? ['needs-action', 'reassigned'] : canFilterAgent ? ['needs-action', 'assigned', 'reassigned', 'unassigned'] : [];
  appendValues('assignment', filters.assignment, allowedAssignments);
  if (canFilterAgent) appendValues('agentId', filters.agentId);
  const endpoint = `${my ? '/api/leads/my' : '/api/leads'}?${query}`;
  try {
    const result = await apiFetch(endpoint, { cacheTtl: 30 * 1000, force });
    // A newer keystroke may have changed the query while this request was in
    // flight. Its response is stale and must not replace the current results
    // or re-render the search field.
    if (sessionKey !== portalSessionKey() || requestToken !== state.leads.requestToken) return;
    if (queryAtRequest !== String(state.leadFilters?.q || '')) {
      state.leads = { ...state.leads, requestToken, loading: false };
      return;
    }
    state.leads = { requestToken, loading: false, error: '', items: result.data || [], meta: result.meta || null };
    if (state.screen === (my ? 'my-leads' : 'leads')) window.AureumSidebarBadges?.markLeadsSeen(state.leads.items);
  }
  catch (error) {
    if (sessionKey !== portalSessionKey() || requestToken !== state.leads.requestToken) return;
    if (queryAtRequest !== String(state.leadFilters?.q || '')) {
      state.leads = { ...state.leads, requestToken, loading: false };
      return;
    }
    state.leads = { ...state.leads, requestToken, loading: false, error: error.message, items: state.leads.items || [] };
  }
  renderWithFilterFocus();
  if (searchFocus) AureumSearch.restore('[data-leads-search]', searchFocus);
}

function liveLeadTable(items, my) {
  if (!items.length) return '<div class="empty-state"><strong>No leads found</strong>Try another status, source, or search term.</div>';
  return `<div class="table-wrap"><table><thead><tr><th>Lead & contact</th><th>Interest & budget</th><th>Source</th><th>Advisor</th><th>Status</th><th>Next follow-up</th><th>Action</th></tr></thead><tbody>${items.map(item => `<tr><td>${person(item.full_name, customerInitials(item.full_name), protectedContactList(item, item.full_name))}</td><td><b>${item.interest}</b><div class="person-meta">${item.budget || 'Budget pending'}</div></td><td>${item.source}</td><td>${item.agent}</td><td>${badge(item.status)}</td><td>${item.next || 'Not scheduled'}</td><td><button class="table-action" data-lead-open="${item.id}">Open ${icons.arrow}</button>${my ? ` <button class="table-action" data-lead-note="${item.id}">Note</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}

function renderLeads(my = false) {
  const all = state.leads.items || [];
  const q = state.leadFilters.q.toLowerCase();
  const items = all.filter(item => (!state.leadFilters.status || item.status === state.leadFilters.status) && (!state.leadFilters.source || item.source === state.leadFilters.source) && (!q || [item.full_name, item.phone, item.email, item.city].some(value => String(value || '').toLowerCase().includes(q))));
  const title = my ? 'My leads' : 'All leads';
  const statusTabs = ['All', ...["New","Contacted","Qualified","Hot","Warm","Cold","Follow-up","Visit Scheduled","Visit Completed","Meeting Scheduled","Negotiation","Booking","Closed Won","No Response","Not Interested","Invalid"]];
  const action = !my && state.role !== 'SALES_AGENT' ? '<button class="btn btn-gold" data-screen="add-lead">+ Add new lead</button>' : '';
  const content = state.leads.loading ? '<div class="empty-state"><strong>Loading lead registry</strong>Syncing permitted leads.</div>' : state.leads.error ? `<div class="empty-state"><strong>Unable to load leads</strong>${state.leads.error}<button class="btn btn-secondary btn-sm" data-reload-leads>Retry</button></div>` : liveLeadTable(items, my);
  return pageHeader(my ? 'Assigned pipeline' : 'Aureum private registry', title, my ? 'Keep every assigned relationship moving with clear next actions.' : 'Manage inquiries, ownership, lead status, and next actions.', `<button class="btn btn-secondary" data-reload-leads>Refresh</button>${action}`) + `<section class="grid grid-4">${kpi('Visible leads', String(all.length), my ? 'Assigned scope' : 'Permitted scope')} ${kpi('Hot leads', String(all.filter(item => item.status === 'Hot').length), 'High intent')} ${kpi('Follow-up', String(all.filter(item => item.status === 'Follow-up').length), 'Needs action', 'down')} ${kpi('Closed won', String(all.filter(item => item.status === 'Closed Won').length), 'Conversion')}</section><section class="card table-card" style="margin-top:18px"><div class="tabs">${statusTabs.map(status => `<button class="tab ${state.leadFilters.status === (status === 'All' ? '' : status) ? 'active' : ''}" data-lead-status="${status === 'All' ? '' : status}">${status}</button>`).join('')}</div><div class="filter-bar"><div class="search-box">${icons.search}<input data-lead-search value="${state.leadFilters.q}" placeholder="Search name, phone, email, or city" /></div><select class="select" data-lead-source><option value="">All sources</option>${['Website', 'WhatsApp', 'Facebook', 'Sales Partner', 'Walk-in', 'Referral', 'Manual Entry'].map(source => `<option ${state.leadFilters.source === source ? 'selected' : ''}>${source}</option>`).join('')}</select><button class="btn btn-secondary btn-sm" data-clear-lead-filters>Reset filters</button></div>${content}</section>`;
}

function renderAddLead() {
  return pageHeader('Pipeline intake', 'Add new lead', 'Capture a complete inquiry and route it to the right advisor.', '<button class="btn btn-secondary" data-screen="' + (state.role === 'SALES_AGENT' ? 'my-leads' : 'leads') + '">Cancel</button>') + `<form id="add-lead-form"><section class="grid grid-2"><div class="card card-pad"><div class="section-title"><div><h3>Client information</h3><p>How should the team reach them?</p></div></div><div class="form-grid"><div class="form-field full"><label>Full name</label><input name="full_name" required placeholder="e.g. Ahmed Khan" /></div><div class="form-field"><label>Phone number</label><input name="phone" required placeholder="0321-..." /></div><div class="form-field"><label>WhatsApp number</label><input name="whatsapp_number" placeholder="Same as phone" /></div><div class="form-field"><label>Email</label><input name="email" type="email" placeholder="client@example.com" /></div><div class="form-field"><label>City</label><input name="city" value="Lahore" /></div><div class="form-field"><label>Area</label><input name="area" placeholder="Bahria Town" /></div><div class="form-field full"><label>Preferred contact method</label><select name="preferred_contact_method"><option>WhatsApp</option><option>Phone call</option><option>Email</option></select></div></div></div><div class="card card-pad"><div class="section-title"><div><h3>Requirement information</h3><p>Shape the opportunity clearly.</p></div></div><div class="form-grid"><div class="form-field"><label>Interested in</label><select name="interested_in" required>${['Studio', '1 Bed Apartment', '2 Bed Apartment', 'Commercial Shop', 'Corporate Office', 'Food Court Space'].map(item => `<option>${item}</option>`).join('')}</select></div><div class="form-field"><label>Budget</label><input name="budget" placeholder="PKR 25M" /></div><div class="form-field"><label>Property type</label><select name="property_type"><option>Studio</option><option>1 Bed Apartment</option><option>2 Bed Apartment</option><option>Commercial</option><option>Office</option><option>Food Court Space</option><option>Other</option></select></div><div class="form-field"><label>Purpose</label><select name="purpose"><option>Investment</option><option>End use</option><option>Business</option><option>Ready to move</option></select></div><div class="form-field"><label>Buying timeline</label><select name="buying_timeline"><option>Within 30 days</option><option>1-3 months</option><option>Exploring</option></select></div><div class="form-field full"><label>Preferred location</label><input name="preferred_location" placeholder="Sector C" /></div></div></div><div class="card card-pad"><div class="section-title"><div><h3>CRM routing</h3><p>Make the next step visible to the team.</p></div></div><div class="form-grid"><div class="form-field"><label>Lead source</label><select name="lead_source">${['Website', 'WhatsApp', 'Facebook', 'Sales Partner', 'Walk-in', 'Referral', 'Manual Entry'].map(item => `<option>${item}</option>`).join('')}</select></div><div class="form-field"><label>Assigned advisor</label><select name="assigned_agent_id"><option value="usr_003">Ali Raza</option><option value="usr_002">Sales Manager</option></select></div><div class="form-field"><label>Status</label><select name="status"><option>New</option><option>Contacted</option><option>Hot</option><option>Follow-up</option></select></div><div class="form-field"><label>Next follow-up date</label><input name="next_follow_up_at" type="date" /></div><div class="form-field full"><label>Notes</label><textarea name="notes" rows="5" placeholder="Add context for the advisor."></textarea></div></div><button class="btn btn-gold" type="submit">Save lead</button></div><div class="card card-pad"><div class="section-title"><div><h3>Intake guidance</h3><p>Make every handoff useful.</p></div></div><div class="timeline-copy">Capture the client's primary motivation, who is involved in the decision, and the next promised action. High-value inquiries should leave intake with a named advisor and a dated follow-up.</div></div></section></form>`;
}


