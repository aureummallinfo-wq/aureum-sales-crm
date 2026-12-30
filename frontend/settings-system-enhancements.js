// Goals 9-10 runtime: Settings, notifications, and QA/security polish.

state.settings = state.settings || { loading: false, error: '', data: null, statuses: [], customerStatuses: [], tags: [], sources: [], notifications: [], activities: [] };
state.settingsTab = state.settingsTab || 'company';
state.notificationOpen = false;
state.notificationFilter = state.notificationFilter || 'all';
state.notificationHydrated = false;
state.notificationPollTimer = state.notificationPollTimer || null;
state.notificationLoading = null;
state.notificationDisplayLimit = 20;
let notificationFeedSession9 = null;
let notificationFeedRequest9 = 0;
let notificationFeedFailed9 = false;
let notificationPollSession9 = null;
let leadActionNotification9 = {session:null, summary:null, state:'idle', checkedAt:0, promise:null};
let leadActionMutationTimer9 = null;
state.mobileSidebarOpen = state.mobileSidebarOpen || false;
let mobileSidebarPreviousBodyOverflow9 = null;

const aureumGoals68Render = render;
const aureumGoals68Bind = bind;
const aureumGoals68Navigate = navigate;

function settingsTabButton(id, label) { return `<button class="settings-tab ${state.settingsTab === id ? 'active' : ''}" data-settings-tab="${id}">${AureumUI.escape(label)}</button>`; }
function settingsCollection(type, title, description, items, fields = {}) {
  const inputLabel = fields.inputLabel || 'Name';
  const rows = items.length ? items.map(item => `<div class="settings-list-row"><div class="settings-list-main"><span class="color-dot" style="background:${item.color || 'var(--gold)'}"></span><div><b>${AureumUI.escape(item.name)}</b><small>${item.is_active === false ? 'Inactive' : item.is_default ? 'Active · Default' : 'Active'}</small></div></div><div class="header-actions"><button class="table-action" data-setting-edit="${item.id}" data-setting-type="${type}">Edit</button><button class="table-action" data-setting-toggle="${item.id}" data-setting-type="${type}" data-setting-active="${item.is_active !== false}">${item.is_active === false ? 'Enable' : 'Disable'}</button></div></div>`).join('') : AureumUI.render.empty(`No ${title.toLowerCase()} configured`);
  return `<section class="card card-pad settings-section-card"><div class="section-title"><div><h3>${AureumUI.escape(title)}</h3><p>${AureumUI.escape(description)}</p></div><span class="badge badge-neutral">${items.length} items</span></div><form class="settings-add-form" data-settings-add="${type}"><div class="form-field"><label>${inputLabel}</label><input name="name" required placeholder="Add ${inputLabel.toLowerCase()}" /></div>${fields.color ? '<div class="form-field"><label>Color</label><input name="color" type="color" value="#8d7658" /></div>' : ''}<button class="btn btn-gold btn-sm" type="submit">Add</button></form><div class="settings-list">${rows}</div></section>`;
}

function renderCompanySettings() {
  const company = state.settings.data?.company || {}; return `<form id="company-settings-form"><div class="grid grid-2"><section class="card card-pad"><div class="section-title"><div><h3>Company identity</h3><p>Keep the workspace identity clear for the sales team.</p></div><span class="badge badge-completed">Configured</span></div><div class="form-grid"><div class="form-field"><label>Company name</label><input name="company_name" value="${AureumUI.escape(company.company_name || '')}" required /></div><div class="form-field"><label>CRM name</label><input name="crm_name" value="${AureumUI.escape(company.crm_name || '')}" required /></div><div class="form-field"><label>Business email</label><input name="email" type="email" value="${AureumUI.escape(company.email || '')}" /></div><div class="form-field"><label>Phone</label><input name="phone" value="${AureumUI.escape(company.phone || '')}" /></div><div class="form-field full"><label>Address</label><input name="address" value="${AureumUI.escape(company.address || '')}" /></div><div class="form-field full"><label>Logo URL</label><input name="logo_url" value="${AureumUI.escape(company.logo_url || '')}" placeholder="Optional hosted logo URL" /></div></div></section><section class="card card-pad"><div class="section-title"><div><h3>Regional defaults</h3><p>Use the same commercial language across dashboards and reports.</p></div></div><div class="form-field"><label>Timezone</label><select name="timezone"><option ${company.timezone === 'Asia/Karachi' ? 'selected' : ''}>Asia/Karachi</option><option ${company.timezone === 'Asia/Dubai' ? 'selected' : ''}>Asia/Dubai</option><option ${company.timezone === 'UTC' ? 'selected' : ''}>UTC</option></select></div><div class="form-field"><label>Currency</label><select name="currency"><option ${company.currency === 'PKR' ? 'selected' : ''}>PKR</option><option ${company.currency === 'USD' ? 'selected' : ''}>USD</option><option ${company.currency === 'AED' ? 'selected' : ''}>AED</option></select></div><div class="settings-note"><b>Safe configuration</b><p>These fields update workspace labels and defaults. Client and sales history remains preserved.</p></div></section></div><div class="settings-save-bar"><span>Changes are recorded in the Settings audit trail.</span><button class="btn btn-gold" type="submit">Save company settings</button></div></form>`;
}

function renderPermissionSettings() {
  const rows = state.settings.permissions || []; const roles = [['super_admin', 'Super Admin'], ['sales_manager', 'Sales Manager'], ['sales_agent', 'Sales Executive'], ['hr', 'HR'], ['project_manager', 'Project Manager']]; return `<section class="card table-card"><div class="table-head"><div><h3>Role & permission matrix</h3><p class="page-subtitle">Fixed policy rules keep access predictable and secure.</p></div><span class="badge badge-hot">${roles.length} roles</span></div><div class="table-wrap"><table class="permission-table"><thead><tr><th>Permission</th>${roles.map(([, label]) => `<th>${label}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr><td><b>${AureumUI.escape(row.label)}</b><div class="person-meta">${AureumUI.escape(row.key)}</div></td>${roles.map(([role]) => `<td><span class="permission-state ${row[role] ? 'allowed' : 'blocked'}">${row[role] ? 'Allowed' : 'Restricted'}</span></td>`).join('')}</tr>`).join('')}</tbody></table></div></section><section class="card card-pad settings-note-card"><b>Why permissions are fixed</b><p>Super Admin controls configuration; Sales Managers manage team operations; Sales Executives work assigned relationships; HR supports people operations; Project Managers can view company reports. Custom permission editing can be introduced after the production data model is connected.</p></section>`;
}

function renderNotificationsSettings() {
  const entries = state.settings.notifications || []; return `<section class="card card-pad"><div class="section-title"><div><h3>CRM notification rules</h3><p>Choose which CRM events create in-app, browser, and mobile alerts for the current administrator.</p></div><span class="badge badge-completed">In-app + push</span></div><form id="notification-settings-form"><div class="settings-toggle-list">${entries.map(item => `<label class="settings-toggle-row"><span><b>${AureumUI.escape(item.event_name)}</b><small>${AureumUI.escape(item.event_key.replaceAll('_', ' '))}</small></span><input type="checkbox" name="${item.event_key}" ${item.in_app_enabled ? 'checked' : ''} /><i class="toggle-ui"></i></label>`).join('')}</div><div class="settings-save-bar"><span>Email, WhatsApp, and SMS remain future channels.</span><button class="btn btn-gold" type="submit">Save notification rules</button></div></form></section>`;
}

function renderPreferencesSettings() {
  const prefs = state.settings.data?.preferences || {}; return `<form id="preferences-settings-form"><section class="card card-pad"><div class="section-title"><div><h3>CRM preferences</h3><p>Set the defaults that keep daily work consistent.</p></div></div><div class="form-grid"><div class="form-field"><label>Default lead status</label><select name="default_lead_status">${state.settings.statuses.filter(item => item.is_active !== false).map(item => `<option ${prefs.default_lead_status === item.name ? 'selected' : ''}>${AureumUI.escape(item.name)}</option>`).join('')}</select></div><div class="form-field"><label>Default lead source</label><select name="default_lead_source">${state.settings.sources.filter(item => item.is_active !== false).map(item => `<option ${prefs.default_lead_source === item.name ? 'selected' : ''}>${AureumUI.escape(item.name)}</option>`).join('')}</select></div><div class="form-field"><label>Dashboard date range</label><select name="default_dashboard_range"><option ${prefs.default_dashboard_range === 'This month' ? 'selected' : ''}>This month</option><option ${prefs.default_dashboard_range === 'This week' ? 'selected' : ''}>This week</option><option ${prefs.default_dashboard_range === 'Today' ? 'selected' : ''}>Today</option></select></div><div class="form-field"><label>Table page size</label><select name="default_table_page_size">${[10, 25, 50, 100].map(size => `<option value="${size}" ${Number(prefs.default_table_page_size) === size ? 'selected' : ''}>${size} rows</option>`).join('')}</select></div><div class="form-field"><label>Reminder timing</label><select name="default_follow_up_reminder_minutes">${[15, 30, 60, 120].map(minutes => `<option value="${minutes}" ${Number(prefs.default_follow_up_reminder_minutes) === minutes ? 'selected' : ''}>${minutes} minutes before</option>`).join('')}</select></div><div class="form-field"><label>Default currency</label><select name="default_currency"><option ${prefs.default_currency === 'PKR' ? 'selected' : ''}>PKR</option><option ${prefs.default_currency === 'USD' ? 'selected' : ''}>USD</option><option ${prefs.default_currency === 'AED' ? 'selected' : ''}>AED</option></select></div></div><div class="settings-save-bar"><span>Defaults apply to new CRM activity.</span><button class="btn btn-gold" type="submit">Save preferences</button></div></section></form>`;
}

function renderSettingsAudit() { const items = state.settings.activities || []; return `<section class="card card-pad"><div class="section-title"><div><h3>Settings activity</h3><p>Recent configuration changes and review events.</p></div><span class="badge badge-neutral">Audit trail</span></div><div class="timeline">${items.map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><div class="timeline-title">${AureumUI.escape(item.action_type)}</div><div class="timeline-copy">${AureumUI.escape(item.description)}</div><div class="timeline-time">${AureumUI.escape(window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(item.created_at) : new Date(item.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', hour12: true }))}</div></div></div>`).join('') || AureumUI.render.empty('No settings activity yet')}</div></section>`; }

function renderSettings9() {
  if (state.role !== 'SUPER_ADMIN') return renderAccessDenied();
  if (state.settings.loading && !state.settings.data) return pageHeader('Workspace control', 'Settings', 'Loading protected configuration…') + AureumUI.render.loading('Loading settings');
  if (state.settings.error) return pageHeader('Workspace control', 'Settings', 'The configuration workspace could not load.') + AureumUI.render.error('Settings unavailable', state.settings.error, '<button class="btn btn-secondary btn-sm" data-reload-settings>Retry</button>');
  const tab = state.settingsTab; let body = renderCompanySettings();
  if (tab === 'permissions') body = renderPermissionSettings();
  if (tab === 'statuses') body = `<div class="grid grid-2">${settingsCollection('lead-statuses', 'Lead statuses', 'Control the pipeline language without deleting historical values.', state.settings.statuses, { color: true })}${settingsCollection('customer-statuses', 'Client statuses', 'Use the final relationship lifecycle for client records; disable values instead of deleting history.', state.settings.customerStatuses, { color: true })}${settingsCollection('lead-tags', 'Lead tags', 'Keep useful client context consistent across the pipeline.', state.settings.tags, { color: true })}</div>`;
  if (tab === 'sources') body = settingsCollection('lead-sources', 'Lead sources', 'Maintain the channels used by reporting and lead quality analysis.', state.settings.sources);
  if (tab === 'notifications') body = renderNotificationsSettings();
  if (tab === 'preferences') body = renderPreferencesSettings();
  if (tab === 'audit') body = renderSettingsAudit();
  return pageHeader('Workspace control', 'Settings', 'Configure Aureum identity, fixed access policy, pipeline language, notifications, and CRM defaults.', '<button class="btn btn-secondary" data-reload-settings>Refresh</button>') + `<div class="settings-layout"><aside class="card settings-sidebar"><div class="settings-sidebar-title">Configuration</div>${settingsTabButton('company', 'Company settings')}${settingsTabButton('permissions', 'Roles & permissions')}${settingsTabButton('statuses', 'Statuses & tags')}${settingsTabButton('sources', 'Lead sources')}${settingsTabButton('notifications', 'Notifications')}${settingsTabButton('preferences', 'CRM preferences')}${settingsTabButton('audit', 'Activity audit')}</aside><div class="settings-content">${body}</div></div>`;
}

function layout9(content) {
  const nav = renderSidebarNavigation();
  const userMenu = state.userMenu ? `<div class="user-menu"><div class="user-menu-name">${AureumUI.escape(state.authUser.full_name)}</div><div class="user-menu-role">${roleLabels[state.role]} · ${AureumUI.escape(state.authUser.email)}</div><button class="user-menu-link" type="button" data-screen="my-account">My Account</button><button class="user-menu-link" type="button" data-screen="change-password">Change Password</button><button class="user-menu-link user-menu-signout" type="button" data-logout>Sign out</button></div>` : '';
  return `<div class="app-shell"><aside class="sidebar ${state.mobileSidebarOpen ? 'mobile-sidebar-open' : ''}"><button class="mobile-sidebar-close" type="button" aria-label="Close navigation" data-mobile-sidebar-close>×</button><div class="brand"><div class="brand-mark">A</div><div class="brand-copy"><div class="brand-title">Aureum</div><div class="brand-subtitle">Sales command center</div></div></div><div class="sidebar-label">Workspace</div><nav class="nav-list">${nav}</nav></aside>${state.mobileSidebarOpen ? '<div class="mobile-sidebar-backdrop" data-mobile-sidebar-close></div>' : ''}<div class="main"><header class="topbar"><button class="mobile-menu-toggle" type="button" aria-label="Open navigation" aria-expanded="${state.mobileSidebarOpen}" data-mobile-sidebar-toggle>☰</button><div class="crumbs">Aureum Sales CRM <span> / </span> <strong>${screenLabel(state.screen)}</strong></div><div class="topbar-actions">${renderNotificationControl9()}<div class="account-wrap"><button class="avatar" aria-label="Account menu" data-user-menu>${userInitials()}</button>${userMenu}</div></div></header><main class="page">${content}</main></div>${state.drawer ? renderDrawer() : ''}${state.toast ? `<div class="toast">${AureumUI.escape(state.toast)}</div>` : ''}</div>`;
}

function notificationCount9(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }
function leadActionNotificationAllowed9() {
  return Boolean(state.authUser && ['SALES_AGENT','SALES_MANAGER','SUPER_ADMIN'].includes(state.role) && canAccess('dashboard'));
}
function currentLeadActionNotification9() {
  return leadActionNotificationAllowed9() && leadActionNotification9.session === portalSessionKey() ? leadActionNotification9 : null;
}
function currentNotificationFeed9() {
  if (!state.authUser || notificationFeedSession9 !== portalSessionKey() || !state.notificationHydrated) return [];
  return Array.isArray(state.notificationsData) ? state.notificationsData : [];
}
function notificationAccountabilityCounts9(result) {
  const summary = result?.data?.summary || result?.summary;
  if (!summary) return null;
  const counts = Object.fromEntries(['assignedCount','pending','dueSoon','overdueUntouched','unknown','needsAction'].map(key => [key,notificationCount9(summary[key])]));
  if (Object.values(counts).some(value => value === null) || counts.pending + counts.dueSoon + counts.overdueUntouched !== counts.needsAction || counts.needsAction + counts.unknown > counts.assignedCount) return null;
  const alertCount=counts.dueSoon+counts.overdueUntouched;
  const hotAtRisk=notificationCount9(summary.hotAtRisk);
  return {...counts,alertCount,hotAtRisk:hotAtRisk!==null&&hotAtRisk<=alertCount?hotAtRisk:null};
}
function isLeadResponseAlert9(item) {
  return ['lead_response_due_soon','lead_response_overdue'].includes(item?.event_type) && item.action_required === true && typeof item.lead_id === 'string' && item.lead_id.length > 0;
}
function renderNotificationControl9() {
  const escape = AureumUI.escape;
  const feed = currentNotificationFeed9();
  const feedReady = state.notificationHydrated && notificationFeedSession9 === portalSessionKey() && !notificationFeedFailed9;
  const unread = feedReady ? notificationCount9(state.notificationsUnread) : null;
  const openWork = currentLeadActionNotification9();
  const counts = openWork?.state === 'ready' ? openWork.summary : null;
  const display = [...new Map(feed.filter(item=>item && item.id != null).map(item=>[item.dedupe_key || item.id,item])).values()];
  const filtered = display.filter(item => state.notificationFilter === 'follow-ups' ? ['follow_up_due','follow_up_overdue','follow_up_completed'].includes(item.event_type) : state.notificationFilter === 'lead-response' ? ['lead_response_due_soon','lead_response_overdue'].includes(item.event_type) : state.notificationFilter === 'unread' ? !item.is_read : true);
  const limit = Math.max(20,notificationCount9(state.notificationDisplayLimit)||20);
  const rows = filtered.slice(0,limit);
  const leadAction = leadActionNotificationAllowed9() ? `<section class="notification-action-center" aria-label="Outstanding lead work"><div class="notification-action-title"><b>Lead action required</b><button class="table-action" type="button" data-open-lead-action="needs_action">Open queue</button></div>${counts ? `<div class="notification-action-grid"><button type="button" class="notification-action-stat overdue" data-open-lead-action="overdue_untouched"><strong>${counts.overdueUntouched}</strong><span>Overdue</span></button><button type="button" class="notification-action-stat due-soon" data-open-lead-action="due_soon"><strong>${counts.dueSoon}</strong><span>Due soon</span></button><button type="button" class="notification-action-stat" data-open-lead-action="pending"><strong>${counts.pending}</strong><span>Pending</span></button></div>${counts.hotAtRisk ? `<button type="button" class="table-action notification-history-unknown" data-open-lead-action="hot_at_risk">${counts.hotAtRisk} Hot/Very Hot leads due or overdue</button>`:''}${counts.unknown ? `<button type="button" class="table-action notification-history-unknown" data-open-lead-action="unknown">${counts.unknown} unknown assignment histories</button>`:''}` : `<p class="notification-action-status" role="status">${openWork?.state==='unavailable'?'Lead action count unavailable.':'Checking assigned leads…'}${openWork?.state==='unavailable'?' <button type="button" class="table-action" data-notification-action-retry>Retry</button>':''}</p>`}</section>`:'';
  const panel = state.notificationOpen ? `<div class="notification-panel" id="topbar-notifications" aria-label="Notifications"><div class="notification-head"><div><b>Notifications</b><small>${unread===null?(notificationFeedFailed9?'Notifications unavailable':'Loading notifications'):unread?`${unread} unread`:'No unread notifications'}</small></div><div class="header-actions"><button type="button" class="table-action" data-notification-read-all ${unread===null||unread===0?'disabled':''}>Mark all read</button>${window.AureumWebPush?.canPrompt?.()?'<button type="button" class="table-action" data-enable-web-push>Enable desktop alerts</button>':''}</div></div>${leadAction}<div class="notification-filter"><label for="notification-filter-select">Show</label><select id="notification-filter-select" aria-label="Notification filter" data-notification-filter>${[['all','All notifications'],['follow-ups','Follow-ups'],['lead-response','Lead response'],['unread','Unread']].map(([value,label])=>`<option value="${value}" ${state.notificationFilter===value?'selected':''}>${label}</option>`).join('')}</select></div>${rows.map(item=>`<button type="button" class="notification-item ${item.is_read?'':'unread'}" data-notification-read="${escape(item.id)}"><span class="notification-dot" aria-hidden="true"></span><span><b>${escape(item.title)}</b><small>${escape(item.message)}</small><time>${escape(window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(item.created_at) : new Date(item.created_at).toLocaleString('en-US',{dateStyle:'medium',timeStyle:'short',hour12:true}))}</time>${isLeadResponseAlert9(item)?'<small class="notification-active-work">Open response action</small>':''}</span></button>`).join('') || `<div class="empty-state">${feedReady?'No notifications match this filter.':notificationFeedFailed9?'Notification feed is unavailable.':'Loading notifications…'}</div>`}${filtered.length>rows.length?'<button type="button" class="notification-more table-action" data-notification-more>Show more</button>':''}</div>`:'';
  const label = `Notifications${unread===null?'':`, ${unread} unread`}${counts?`, ${counts.alertCount} lead alerts`:''}`;
  return `<div class="notification-wrap"><button type="button" class="icon-btn notification-button" aria-label="${escape(label)}" aria-expanded="${Boolean(state.notificationOpen)}" ${state.notificationOpen?'aria-controls="topbar-notifications"':''} data-notification-toggle>${icons.bell}${unread?`<span class="notification-count" aria-hidden="true">${unread>99?'99+':unread}</span>`:''}${counts?.alertCount?`<span class="notification-work-count" aria-hidden="true">${counts.alertCount} due</span>`:''}</button>${panel}</div>`;
}

function notificationScreen9(item) {
  if (item?.event_type === 'new_lead_received' && item?.related_entity_type === 'meta_lead_staging') return 'meta-inbox';
  const routes = { follow_up_due: 'follow-ups', follow_up_overdue: 'follow-ups', follow_up_completed: 'follow-ups', task_assigned: 'tasks', new_lead_assigned: 'leads', lead_reassigned: 'leads', new_lead_received: 'leads', lead_status_changed: 'leads', opportunity_not_interested: 'leads', customer_note_added: 'customers', user_added: 'agents', deal_closed_won: 'reports', deal_closed_lost: 'leads', opportunity_closed_lost: 'leads' };
  const screen = routes[item?.event_type] || 'dashboard';
  return state.role === 'SALES_AGENT' && screen === 'leads' ? 'my-leads' : screen;
}

async function loadSettings9() {
  if (!state.authUser || state.role !== 'SUPER_ADMIN') return;
  state.settings = { ...state.settings, loading: true, error: '' }; render();
  try { const [settings, permissions, statuses, customerStatuses, tags, sources, notifications, activities] = await Promise.all([apiFetch('/api/settings'), apiFetch('/api/settings/permissions'), apiFetch('/api/settings/lead-statuses'), apiFetch('/api/settings/customer-statuses'), apiFetch('/api/settings/lead-tags'), apiFetch('/api/settings/lead-sources'), apiFetch('/api/settings/notifications'), apiFetch('/api/settings/activities')]); state.settings = { loading: false, error: '', data: settings.data, permissions: permissions.data || [], statuses: statuses.data || [], customerStatuses: customerStatuses.data || [], tags: tags.data || [], sources: sources.data || [], notifications: notifications.data || [], activities: activities.data || [] }; } catch (error) { state.settings = { ...state.settings, loading: false, error: error.message }; }
  render();
}

async function loadNotifications9({ renderOnChange = true } = {}) {
  if (!state.authUser) return null;
  const session = portalSessionKey();
  if (notificationFeedSession9 !== session) {
    notificationFeedSession9 = session;
    state.notificationsData = []; state.notificationsUnread = 0; state.notificationHydrated = false; state.notificationLoading = null; notificationFeedFailed9 = false;
  }
  if (state.notificationLoading) return state.notificationLoading;
  const request = ++notificationFeedRequest9;
  const previous = new Map((state.notificationsData || []).map(item => [item.id || item.dedupe_key, item]));
  const previousUnread = Number(state.notificationsUnread || 0);
  const firstLoad = !state.notificationHydrated;
  state.notificationLoading = (async () => {
    try {
      const result = await apiFetch('/api/notifications',{cacheTtl:0,force:true});
      if (session !== portalSessionKey() || request !== notificationFeedRequest9 || !state.authUser) return;
      const items = Array.isArray(result.data) ? result.data.filter(item=>item && typeof item === 'object') : [];
      const previousSignature = JSON.stringify([...previous.values()].map(item=>[item.id,item.is_read,item.action_required,item.title,item.message]));
      const nextSignature = JSON.stringify(items.map(item=>[item.id,item.is_read,item.action_required,item.title,item.message]));
      const fresh = firstLoad ? [] : items.filter(item => !previous.has(item.id || item.dedupe_key));
      state.notificationsData = items;
      state.notificationsUnread = notificationCount9(result.unread);
      state.notificationHydrated = true;
      notificationFeedFailed9 = false;
      try { await window.AureumWebPush?.sync?.(); } catch { /* Browser push is optional; the in-app feed must remain available. */ }
      if (session !== portalSessionKey() || request !== notificationFeedRequest9 || !state.authUser) return;
      if (renderOnChange && (firstLoad || previousSignature!==nextSignature || previousUnread !== state.notificationsUnread)) refreshNotificationControl9();
      // Avoid a full portal render while an advisor is editing a task. The bell
      // and action count are persistent, including when no toast is shown.
      if (fresh.length && renderOnChange && !state.drawer && !state.notificationOpen && !fresh.every(isLeadResponseAlert9)) showToast(`${fresh[0].title}: ${fresh[0].message}`);
    } catch {
      if (session === portalSessionKey() && request === notificationFeedRequest9) {
        state.notificationsData = []; state.notificationsUnread = null; state.notificationHydrated = false; notificationFeedFailed9 = true;
        if (renderOnChange) refreshNotificationControl9();
      }
    } finally { if (request === notificationFeedRequest9) state.notificationLoading = null; }
  })();
  return state.notificationLoading;
}

async function loadLeadActionNotification9({force=false}={}) {
  if (!leadActionNotificationAllowed9()) return null;
  const session = portalSessionKey();
  if (leadActionNotification9.session !== session) leadActionNotification9={session,summary:null,state:'idle',checkedAt:0,promise:null};
  const active=leadActionNotification9;
  if (active.promise) return active.promise;
  if (!force && active.state!=='idle' && Date.now()-active.checkedAt<60000) return active.summary;
  const before=JSON.stringify([active.state,active.summary]);
  active.checkedAt=Date.now();
  if (active.state!=='ready') active.state='loading';
  active.promise=(async()=>{
    try {
      const result=await apiFetch('/api/leads/action-queue?page=1&pageSize=1&state=needs_action',{cacheTtl:0,force:true});
      if (leadActionNotification9!==active || session!==portalSessionKey() || !leadActionNotificationAllowed9()) return null;
      active.summary=notificationAccountabilityCounts9(result);
      active.state=active.summary?'ready':'unavailable';
    } catch {
      if (leadActionNotification9===active && session===portalSessionKey()) {active.summary=null;active.state='unavailable';}
    } finally {
      active.promise=null;
      if (leadActionNotification9===active && session===portalSessionKey() && before!==JSON.stringify([active.state,active.summary])) refreshNotificationControl9();
    }
    return active.summary;
  })();
  return active.promise;
}
function leadActionChanged9() {
  if (!leadActionNotificationAllowed9()) return;
  const session=portalSessionKey();
  if (leadActionMutationTimer9) window.clearTimeout(leadActionMutationTimer9);
  leadActionMutationTimer9=window.setTimeout(async()=>{
    leadActionMutationTimer9=null;
    if (session!==portalSessionKey() || !leadActionNotificationAllowed9()) return;
    await leadActionNotification9.promise;
    if (session===portalSessionKey()) await loadLeadActionNotification9({force:true});
  },250);
}

function stopNotificationPolling9() {
  if (state.notificationPollTimer) window.clearInterval(state.notificationPollTimer);
  if (leadActionMutationTimer9) window.clearTimeout(leadActionMutationTimer9);
  leadActionMutationTimer9=null;
  notificationPollSession9=null;
  state.notificationPollTimer = null;
  state.notificationHydrated = false;
  state.notificationLoading = null;
  notificationFeedRequest9++;
  notificationFeedSession9=null;notificationFeedFailed9=false;
  state.notificationsData=[];state.notificationsUnread=null;state.notificationOpen=false;
  leadActionNotification9={session:null,summary:null,state:'idle',checkedAt:0,promise:null};
}

function ensureNotificationPolling9() {
  if (!state.authUser || state.screen === 'login') return;
  const session = portalSessionKey();
  if (state.notificationPollTimer && notificationPollSession9===session) return;
  if (state.notificationPollTimer) stopNotificationPolling9();
  notificationPollSession9=session;
  loadNotifications9();
  loadLeadActionNotification9();
  state.notificationPollTimer = window.setInterval(() => {
    if (!document.hidden && state.authUser && session === portalSessionKey()) {loadNotifications9();loadLeadActionNotification9();}
  }, 10000);
  if (!window.aureumNotificationEventsBound) {
    window.aureumNotificationEventsBound = true;
    window.addEventListener('focus', () => {loadNotifications9();loadLeadActionNotification9();});
    document.addEventListener('visibilitychange', () => { if (!document.hidden) {loadNotifications9();loadLeadActionNotification9();} });
    window.addEventListener('aureum:lead-action-changed',leadActionChanged9);
  }
}
window.aureumEnsureNotificationPolling = ensureNotificationPolling9;
window.aureumStopNotificationPolling = stopNotificationPolling9
async function saveSettingsForm(form, endpoint, message) { try { const data = Object.fromEntries(new FormData(form).entries()); await apiFetch(endpoint, { method: 'PATCH', body: JSON.stringify(data) }); await loadSettings9(); showToast(message); } catch (error) { showToast(error.message); } }

async function bindSettings9() {
  document.querySelectorAll('[data-settings-tab]').forEach(el => el.addEventListener('click', () => { state.settingsTab = el.dataset.settingsTab; render(); }));
  document.querySelectorAll('[data-reload-settings]').forEach(el => el.addEventListener('click', loadSettings9));
  const company = document.querySelector('#company-settings-form'); if (company) company.addEventListener('submit', event => { event.preventDefault(); saveSettingsForm(company, '/api/settings/company', 'Company settings saved'); });
  const prefs = document.querySelector('#preferences-settings-form'); if (prefs) prefs.addEventListener('submit', event => { event.preventDefault(); saveSettingsForm(prefs, '/api/settings/preferences', 'CRM preferences saved'); });
  const notifications = document.querySelector('#notification-settings-form'); if (notifications) notifications.addEventListener('submit', async event => { event.preventDefault(); const updates = Object.keys(state.settings.notifications || []).map((key, index) => { const item = state.settings.notifications[index]; return { event_key: item.event_key, in_app_enabled: Boolean(notifications.elements[item.event_key]?.checked) }; }); try { await apiFetch('/api/settings/notifications', { method: 'PATCH', body: JSON.stringify({ notifications: updates }) }); await loadSettings9(); showToast('Notification rules saved'); } catch (error) { showToast(error.message); } });
  document.querySelectorAll('[data-settings-add]').forEach(form => form.addEventListener('submit', async event => { event.preventDefault(); const type = form.dataset.settingsAdd; const data = Object.fromEntries(new FormData(form).entries()); try { await apiFetch(`/api/settings/${type}`, { method: 'POST', body: JSON.stringify(data) }); await loadSettings9(); showToast('Configuration item added'); } catch (error) { showToast(error.message); } }));
  document.querySelectorAll('[data-setting-toggle]').forEach(el => el.addEventListener('click', async () => { const action = el.dataset.settingActive === 'true' ? 'disable' : 'enable'; if (!window.confirm(`Confirm ${action} this configuration item?`)) return; try { await apiFetch(`/api/settings/${el.dataset.settingType}/${el.dataset.settingToggle}/status`, { method: 'PATCH', body: JSON.stringify({ is_active: action === 'enable' }) }); await loadSettings9(); showToast(`Configuration item ${action}d`); } catch (error) { showToast(error.message); } }));
  document.querySelectorAll('[data-setting-edit]').forEach(el => el.addEventListener('click', async () => { const item = (state.settings[el.dataset.settingType === 'lead-statuses' ? 'statuses' : el.dataset.settingType === 'customer-statuses' ? 'customerStatuses' : el.dataset.settingType === 'lead-tags' ? 'tags' : 'sources'] || []).find(entry => entry.id === el.dataset.settingEdit); const nextName = window.prompt('Rename configuration item', item?.name || ''); if (!nextName || nextName === item?.name) return; try { await apiFetch(`/api/settings/${el.dataset.settingType}/${el.dataset.settingEdit}`, { method: 'PATCH', body: JSON.stringify({ name: nextName }) }); await loadSettings9(); showToast('Configuration item renamed'); } catch (error) { showToast(error.message); } }));
}

function refreshNotificationControl9() {
  const control=document.querySelector('.topbar .notification-wrap');
  if (!control) return;
  const focus=document.activeElement;
  const keys=['notificationToggle','notificationFilter','notificationRead','notificationReadAll','notificationMore','openLeadAction','notificationActionRetry','enableWebPush'];
  const focusKey=control.contains(focus)?keys.find(key=>focus.dataset && Object.hasOwn(focus.dataset,key)):null;
  const focusValue=focusKey?focus.dataset[focusKey]:null;
  const scroll=control.querySelector('.notification-panel')?.scrollTop||0;
  control.outerHTML=renderNotificationControl9();
  const next=document.querySelector('.topbar .notification-wrap');
  if (!next) return;
  const panel=next.querySelector('.notification-panel');if(panel)panel.scrollTop=scroll;
  bindNotifications9(next);
  if(focusKey){const target=[...next.querySelectorAll('button,select')].find(el=>el.dataset && Object.hasOwn(el.dataset,focusKey) && el.dataset[focusKey]===focusValue);target?.focus?.({preventScroll:true});}
}
async function openLeadActionFromNotification9(options) {
  if (!leadActionNotificationAllowed9() || !window.AureumLeadActionCenter?.open) return false;
  const session=portalSessionKey();
  try {const opened=await window.AureumLeadActionCenter.open(options);return session===portalSessionKey() && opened!==false;}
  catch {if(session===portalSessionKey()&&!state.drawer)showToast('Unable to open this lead action. Please refresh.');return false;}
}
function bindNotifications9(root = document) {
  const bindOne=(selector,type,callback)=>root.querySelectorAll(selector).forEach(el=>{if(el.dataset.notificationBound==='true')return;el.dataset.notificationBound='true';el.addEventListener(type,event=>callback(event,el));});
  bindOne('[data-notification-toggle]','click',()=>{state.notificationOpen=!state.notificationOpen;state.notificationDisplayLimit=20;refreshNotificationControl9();if(state.notificationOpen){loadNotifications9();loadLeadActionNotification9();}});
  bindOne('[data-notification-filter]','change',(event)=>{state.notificationFilter=['all','follow-ups','lead-response','unread'].includes(event.target.value)?event.target.value:'all';state.notificationDisplayLimit=20;refreshNotificationControl9();});
  bindOne('[data-notification-more]','click',()=>{state.notificationDisplayLimit=(notificationCount9(state.notificationDisplayLimit)||20)+20;refreshNotificationControl9();});
  bindOne('[data-notification-action-retry]','click',()=>loadLeadActionNotification9({force:true}));
  bindOne('[data-open-lead-action]','click',async(event,el)=>{event.stopPropagation();const requested=el.dataset.openLeadAction;if(!['needs_action','overdue_untouched','due_soon','pending','unknown','hot_at_risk'].includes(requested))return;if(await openLeadActionFromNotification9({state:requested})){state.notificationOpen=false;refreshNotificationControl9();}});
  bindOne('[data-notification-read]','click',async(event,el)=>{
    event.stopPropagation();const session=portalSessionKey();const item=currentNotificationFeed9().find(entry=>String(entry.id)===el.dataset.notificationRead);if(!item)return;
    el.disabled=true;
    try {
      await apiFetch(`/api/notifications/${encodeURIComponent(String(item.id))}/read`,{method:'PATCH',invalidateCache:false});
      if(session!==portalSessionKey() || !state.authUser)return;
      if(isLeadResponseAlert9(item)) {
        const actionState=item.event_type==='lead_response_overdue'?'overdue_untouched':'due_soon';
        if(!await openLeadActionFromNotification9({state:actionState,leadId:item.lead_id,assignmentId:item.assignment_id})) return;
      } else {
        // A resolved or superseded assignment notification is not a live lead link.
        if (['lead_response_due_soon','lead_response_overdue'].includes(item.event_type)) return;
        const screen=notificationScreen9(item);if(canAccess(screen))navigate(screen);
      }
      if(session!==portalSessionKey())return;state.notificationOpen=false;
    } catch {if(session===portalSessionKey()&&!state.drawer)showToast('Notification unavailable. It may have changed.');}
    finally {if(session===portalSessionKey()){el.disabled=false;await loadNotifications9();loadLeadActionNotification9({force:true});refreshNotificationControl9();}}
  });
  bindOne('[data-notification-read-all]','click',async(event,el)=>{event.stopPropagation();const session=portalSessionKey();el.disabled=true;try{await apiFetch('/api/notifications/read-all',{method:'PATCH',invalidateCache:false});}catch{if(session===portalSessionKey()&&!state.drawer)showToast('Unable to mark notifications as read.');}finally{if(session===portalSessionKey()){await loadNotifications9();refreshNotificationControl9();}}});
  bindOne('[data-enable-web-push]','click',async(event)=>{event.stopPropagation();try{await window.AureumWebPush.requestAndSync();showToast('Desktop notifications enabled');refreshNotificationControl9();}catch(error){showToast(error.message);}});
}

function closeMobileSidebar9(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  state.mobileSidebarOpen = false;
  state.chatRightInfoOpen = false;
  render();
  focusMobileSidebarControl9('[data-mobile-sidebar-toggle]');
}

function syncMobileSidebarBodyScroll9() {
  const bodyStyle = document.body?.style;
  if (!bodyStyle) return;
  if (!state.authUser) state.mobileSidebarOpen = false;
  if (state.mobileSidebarOpen) {
    if (mobileSidebarPreviousBodyOverflow9 === null) mobileSidebarPreviousBodyOverflow9 = bodyStyle.overflow || '';
    bodyStyle.overflow = 'hidden';
    return;
  }
  if (mobileSidebarPreviousBodyOverflow9 === null) return;
  bodyStyle.overflow = mobileSidebarPreviousBodyOverflow9;
  mobileSidebarPreviousBodyOverflow9 = null;
}

function focusMobileSidebarControl9(selector) {
  const control = document.querySelector(selector);
  if (control && typeof control.focus === 'function') control.focus();
}

function handleMobileSidebarKeydown9(event) {
  if (event.key !== 'Escape' || !state.mobileSidebarOpen) return;
  closeMobileSidebar9(event);
}

function bindMobileSidebarControls9() {
  document.querySelectorAll('[data-mobile-sidebar-close]').forEach(control => {
    if (control.dataset.mobileSidebarCloseBound === 'true') return;
    control.dataset.mobileSidebarCloseBound = 'true';
    control.addEventListener('click', closeMobileSidebar9);
  });
}

function bindMobileSidebar9() {
  bindMobileSidebarControls9();
  if (state.mobileSidebarEventsBound) return;
  state.mobileSidebarEventsBound = true;
  document.addEventListener('click', handleMobileSidebarClick9, true);
  document.addEventListener('keydown', handleMobileSidebarKeydown9);
}

function handleMobileSidebarClick9(event) {
  const origin = event.target;
  const closest = origin && typeof origin.closest === 'function' ? origin.closest.bind(origin) : null;
  if (!closest) return;

  // A navigation click must collapse the global mobile drawer before the route
  // renders. Let the existing data-screen handler continue the navigation.
  const navigationTarget = closest('.sidebar [data-screen]');
  if (navigationTarget) {
    state.mobileSidebarOpen = false;
    syncMobileSidebarBodyScroll9();
    return;
  }

  const target = closest('[data-mobile-sidebar-toggle]');
  if (!target) return;

  event.preventDefault();
  event.stopPropagation();

  const opening = !state.mobileSidebarOpen;
  state.mobileSidebarOpen = !state.mobileSidebarOpen;

  render();
  if (opening) focusMobileSidebarControl9('[data-mobile-sidebar-close]');
}

// Register before the first asynchronous boot/render so the close control works on every screen.
bindMobileSidebar9();

layout = layout9;
renderSettings = renderSettings9;
navigate = function navigateGoals9(screen) { state.mobileSidebarOpen = false; if (screen === 'settings' && !canAccess(screen)) { state.deniedPath = screen; state.screen = 'unauthorized'; state.drawer = null; render(); return; } aureumGoals68Navigate(screen); if (screen === 'settings') loadSettings9(); };
bind = function bindGoals9() { aureumGoals68Bind(); bindSettings9(); bindNotifications9(); bindMobileSidebar9(); };
render = function renderGoals9() { aureumGoals68Render(); syncMobileSidebarBodyScroll9(); };
boot = async function bootGoals9() { await window.aureumFinalBoot(); await loadNotifications9(); ensureNotificationPolling9(); if (state.authUser && state.screen === 'settings') await loadSettings9(); };
boot();
