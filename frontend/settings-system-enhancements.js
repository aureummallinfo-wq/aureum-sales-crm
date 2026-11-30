// Goals 9–10 runtime: Settings, global search, notifications, and QA/security polish.

state.settings = state.settings || { loading: false, error: '', data: null, statuses: [], customerStatuses: [], tags: [], sources: [], notifications: [], activities: [] };
state.settingsTab = state.settingsTab || 'company';
state.notificationOpen = false;
state.notificationFilter = state.notificationFilter || 'all';
state.notificationHydrated = false;
state.notificationPollTimer = state.notificationPollTimer || null;
state.notificationLoading = null;
state.globalSearch = state.globalSearch || { q: '', loading: false, results: null, error: '' };
state.mobileSidebarOpen = state.mobileSidebarOpen || false;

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
  const company = state.settings.data?.company || {}; return `<form id="company-settings-form"><div class="grid grid-2"><section class="card card-pad"><div class="section-title"><div><h3>Company identity</h3><p>Keep the workspace identity clear for the sales team.</p></div><span class="badge badge-completed">Configured</span></div><div class="form-grid"><div class="form-field"><label>Company name</label><input name="company_name" value="${AureumUI.escape(company.company_name || '')}" required /></div><div class="form-field"><label>CRM name</label><input name="crm_name" value="${AureumUI.escape(company.crm_name || '')}" required /></div><div class="form-field"><label>Business email</label><input name="email" type="email" value="${AureumUI.escape(company.email || '')}" /></div><div class="form-field"><label>Phone</label><input name="phone" value="${AureumUI.escape(company.phone || '')}" /></div><div class="form-field full"><label>Address</label><input name="address" value="${AureumUI.escape(company.address || '')}" /></div><div class="form-field full"><label>Logo URL</label><input name="logo_url" value="${AureumUI.escape(company.logo_url || '')}" placeholder="Optional hosted logo URL" /></div></div></section><section class="card card-pad"><div class="section-title"><div><h3>Regional defaults</h3><p>Use the same commercial language across dashboards and reports.</p></div></div><div class="form-field"><label>Timezone</label><select name="timezone"><option ${company.timezone === 'Asia/Karachi' ? 'selected' : ''}>Asia/Karachi</option><option ${company.timezone === 'Asia/Dubai' ? 'selected' : ''}>Asia/Dubai</option><option ${company.timezone === 'UTC' ? 'selected' : ''}>UTC</option></select></div><div class="form-field"><label>Currency</label><select name="currency"><option ${company.currency === 'PKR' ? 'selected' : ''}>PKR</option><option ${company.currency === 'USD' ? 'selected' : ''}>USD</option><option ${company.currency === 'AED' ? 'selected' : ''}>AED</option></select></div><div class="settings-note"><b>Safe configuration</b><p>These fields update workspace labels and defaults. Customer and sales history remains preserved.</p></div></section></div><div class="settings-save-bar"><span>Changes are recorded in the Settings audit trail.</span><button class="btn btn-gold" type="submit">Save company settings</button></div></form>`;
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
  if (tab === 'statuses') body = `<div class="grid grid-2">${settingsCollection('lead-statuses', 'Lead statuses', 'Control the pipeline language without deleting historical values.', state.settings.statuses, { color: true })}${settingsCollection('customer-statuses', 'Customer statuses', 'Use the final relationship lifecycle for customer records; disable values instead of deleting history.', state.settings.customerStatuses, { color: true })}${settingsCollection('lead-tags', 'Lead tags', 'Keep useful client context consistent across the pipeline.', state.settings.tags, { color: true })}</div>`;
  if (tab === 'sources') body = settingsCollection('lead-sources', 'Lead sources', 'Maintain the channels used by reporting and lead quality analysis.', state.settings.sources);
  if (tab === 'notifications') body = renderNotificationsSettings();
  if (tab === 'preferences') body = renderPreferencesSettings();
  if (tab === 'audit') body = renderSettingsAudit();
  return pageHeader('Workspace control', 'Settings', 'Configure Aureum identity, fixed access policy, pipeline language, notifications, and CRM defaults.', '<button class="btn btn-secondary" data-reload-settings>Refresh</button>') + `<div class="settings-layout"><aside class="card settings-sidebar"><div class="settings-sidebar-title">Configuration</div>${settingsTabButton('company', 'Company settings')}${settingsTabButton('permissions', 'Roles & permissions')}${settingsTabButton('statuses', 'Statuses & tags')}${settingsTabButton('sources', 'Lead sources')}${settingsTabButton('notifications', 'Notifications')}${settingsTabButton('preferences', 'CRM preferences')}${settingsTabButton('audit', 'Activity audit')}</aside><div class="settings-content">${body}</div></div>`;
}

function searchResult(result, type, screen, label) { return `<button class="search-result" data-search-screen="${screen}" data-search-id="${result.id || ''}"><span class="search-result-type">${AureumUI.escape(label)}</span><span><b>${AureumUI.escape(result.full_name || result.name || result.customer || 'Untitled')}</b><small>${AureumUI.escape(result.email || result.phone || result.interest || result.type || result.status || '')}</small></span>${icons.arrow}</button>`; }
function renderGlobalSearch() {
  const search = state.globalSearch; if (!search.q || search.q.length < 2) return '';
  if (search.loading) return '<div class="global-search-popover"><div class="empty-state">Searching permitted CRM records…</div></div>';
  if (search.error) return `<div class="global-search-popover"><div class="empty-state"><strong>Search unavailable</strong>${AureumUI.escape(search.error)}</div></div>`;
  const data = search.results || {}; const items = [...(data.leads || []).map(item => searchResult(item, 'lead', 'my-leads', 'Lead')), ...(data.customers || []).map(item => searchResult(item, 'customer', 'customers', 'Customer')), ...(data.agents || []).map(item => searchResult(item, 'agent', 'agents', 'Agent')), ...(data.followUps || []).map(item => searchResult(item, 'followup', 'follow-ups', 'Follow-up'))];
  return `<div class="global-search-popover">${items.length ? items.join('') : AureumUI.render.empty('No permitted CRM records match this search')}</div>`;
}

function layout9(content) {
  const nav = renderSidebarNavigation();
  const userMenu = state.userMenu ? `<div class="user-menu"><div class="user-menu-name">${AureumUI.escape(state.authUser.full_name)}</div><div class="user-menu-role">${roleLabels[state.role]} · ${AureumUI.escape(state.authUser.email)}</div><button class="user-menu-link" type="button" data-screen="my-account">My Account</button><button class="user-menu-link" type="button" data-screen="change-password">Change Password</button><button class="user-menu-link user-menu-signout" type="button" data-logout>Sign out</button></div>` : '';
  const notifications = [...new Map((state.notificationsData || []).map(item => [item.dedupe_key || `${item.event_type}|${item.related_entity_type}|${item.related_entity_id}|${item.title}|${item.message}`, item])).values()]; const unread = notifications.filter(item => !item.is_read).length;
  const filteredNotifications = notifications.filter(item => state.notificationFilter === 'follow-ups' ? ['follow_up_due', 'follow_up_overdue', 'follow_up_completed'].includes(item.event_type) : state.notificationFilter === 'unread' ? !item.is_read : true).slice(0, 8);
  const notificationPanel = state.notificationOpen ? `<div class="notification-panel"><div class="notification-head"><div><b>Notifications</b><small>${unread ? `${unread} unread` : 'All caught up'}</small></div><div class="header-actions"><button class="table-action" data-notification-read-all>Mark all read</button>${window.AureumWebPush?.canPrompt?.() ? '<button class="table-action" data-enable-web-push>Enable desktop alerts</button>' : ''}</div></div><div class="notification-filter"><label for="notification-filter-select">Show</label><select id="notification-filter-select" aria-label="Notification filter" data-notification-filter><option value="all" ${state.notificationFilter === 'all' ? 'selected' : ''}>All notifications</option><option value="follow-ups" ${state.notificationFilter === 'follow-ups' ? 'selected' : ''}>Follow-ups</option><option value="unread" ${state.notificationFilter === 'unread' ? 'selected' : ''}>Unread</option></select></div>${filteredNotifications.map(item => `<button class="notification-item ${item.is_read ? '' : 'unread'}" data-notification-read="${item.id}" data-notification-screen="${notificationScreen9(item)}"><span class="notification-dot"></span><span><b>${AureumUI.escape(item.title)}</b><small>${AureumUI.escape(item.message)}</small><time>${AureumUI.escape(window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(item.created_at) : new Date(item.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', hour12: true }))}</time></span></button>`).join('') || '<div class="empty-state">No notifications match this filter.</div>'}</div>` : '';
  return `<div class="app-shell"><aside class="sidebar ${state.mobileSidebarOpen ? 'mobile-sidebar-open' : ''}"><button class="mobile-sidebar-close" type="button" aria-label="Close navigation" data-mobile-sidebar-close>×</button><div class="brand"><div class="brand-mark">A</div><div class="brand-copy"><div class="brand-title">Aureum</div><div class="brand-subtitle">Sales command center</div></div></div><div class="sidebar-label">Workspace</div><nav class="nav-list">${nav}</nav></aside>${state.mobileSidebarOpen ? '<div class="mobile-sidebar-backdrop" data-mobile-sidebar-close></div>' : ''}<div class="main"><header class="topbar"><button class="mobile-menu-toggle" type="button" aria-label="Open navigation" aria-expanded="${state.mobileSidebarOpen}" data-mobile-sidebar-toggle>☰</button><div class="crumbs">Aureum Sales CRM <span> / </span> <strong>${screenLabel(state.screen)}</strong></div><div class="topbar-actions"><div class="top-search">${icons.search}<input data-global-search placeholder="Search leads, customers, agents…" aria-label="Search CRM" value="${AureumUI.escape(state.globalSearch.q || '')}" /></div>${renderGlobalSearch()}<div class="notification-wrap"><button class="icon-btn notification-button" aria-label="Notifications" data-notification-toggle>${icons.bell}${unread ? `<span class="notification-count">${unread}</span>` : ''}</button>${notificationPanel}</div><div class="account-wrap"><button class="avatar" aria-label="Account menu" data-user-menu>${userInitials()}</button>${userMenu}</div></div></header><main class="page">${content}</main></div>${state.drawer ? renderDrawer() : ''}${state.toast ? `<div class="toast">${AureumUI.escape(state.toast)}</div>` : ''}</div>`;
}

function notificationScreen9(item) {
  if (item?.event_type === 'new_lead_received' && item?.related_entity_type === 'meta_lead_staging') return 'meta-inbox';
  const routes = { follow_up_due: 'follow-ups', follow_up_overdue: 'follow-ups', follow_up_completed: 'follow-ups', task_assigned: 'tasks', new_lead_assigned: 'leads', new_lead_received: 'leads', lead_status_changed: 'leads', customer_note_added: 'customers', user_added: 'agents', deal_closed_won: 'reports', deal_closed_lost: 'reports' };
  return routes[item?.event_type] || 'dashboard';
}

async function loadSettings9() {
  if (!state.authUser || state.role !== 'SUPER_ADMIN') return;
  state.settings = { ...state.settings, loading: true, error: '' }; render();
  try { const [settings, permissions, statuses, customerStatuses, tags, sources, notifications, activities] = await Promise.all([apiFetch('/api/settings'), apiFetch('/api/settings/permissions'), apiFetch('/api/settings/lead-statuses'), apiFetch('/api/settings/customer-statuses'), apiFetch('/api/settings/lead-tags'), apiFetch('/api/settings/lead-sources'), apiFetch('/api/settings/notifications'), apiFetch('/api/settings/activities')]); state.settings = { loading: false, error: '', data: settings.data, permissions: permissions.data || [], statuses: statuses.data || [], customerStatuses: customerStatuses.data || [], tags: tags.data || [], sources: sources.data || [], notifications: notifications.data || [], activities: activities.data || [] }; } catch (error) { state.settings = { ...state.settings, loading: false, error: error.message }; }
  render();
}

async function loadNotifications9({ renderOnChange = true } = {}) {
  if (!state.authUser || state.notificationLoading) return state.notificationLoading;
  const previous = new Map((state.notificationsData || []).map(item => [item.id || item.dedupe_key, item]));
  const previousUnread = Number(state.notificationsUnread || 0);
  const firstLoad = !state.notificationHydrated;
  state.notificationLoading = (async () => {
    try {
      const result = await apiFetch('/api/notifications');
      const items = result.data || [];
      const fresh = firstLoad ? [] : items.filter(item => !previous.has(item.id || item.dedupe_key));
      state.notificationsData = items;
      state.notificationsUnread = result.unread || 0;
      state.notificationHydrated = true;
      try { await window.AureumWebPush?.sync?.(); } catch { /* Browser push is optional; the in-app feed must remain available. */ }
      if (fresh.length && renderOnChange) showToast(`${fresh[0].title}: ${fresh[0].message}`);
      else if (renderOnChange && (firstLoad || fresh.length || previousUnread !== state.notificationsUnread)) render();
    } catch {
      if (firstLoad) { state.notificationsData = []; state.notificationsUnread = 0; }
    } finally { state.notificationLoading = null; }
  })();
  return state.notificationLoading;
}

function stopNotificationPolling9() {
  if (state.notificationPollTimer) window.clearInterval(state.notificationPollTimer);
  state.notificationPollTimer = null;
  state.notificationHydrated = false;
  state.notificationLoading = null;
}

function ensureNotificationPolling9() {
  if (!state.authUser || state.screen === 'login' || state.notificationPollTimer) return;
  const session = portalSessionKey();
  loadNotifications9();
  state.notificationPollTimer = window.setInterval(() => {
    if (!document.hidden && state.authUser && session === portalSessionKey()) loadNotifications9();
  }, 10000);
  if (!window.aureumNotificationEventsBound) {
    window.aureumNotificationEventsBound = true;
    window.addEventListener('focus', () => loadNotifications9());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) loadNotifications9(); });
  }
}
window.aureumEnsureNotificationPolling = ensureNotificationPolling9;
window.aureumStopNotificationPolling = stopNotificationPolling9
async function loadGlobalSearch9(query, focusSnapshot = null) { const snapshot = focusSnapshot || AureumSearch.capture('[data-global-search]'); const requestToken = (state.globalSearch.requestToken || 0) + 1; state.globalSearch.requestToken = requestToken; if (!query || query.length < 2) { state.globalSearch = { q: query, loading: false, results: null, error: '', requestToken }; render(); AureumSearch.restore('[data-global-search]', snapshot); return; } state.globalSearch = { q: query, loading: true, results: null, error: '', requestToken }; render(); AureumSearch.restore('[data-global-search]', snapshot); try { const result = await apiFetch(`/api/search?q=${encodeURIComponent(query)}`); if (requestToken !== state.globalSearch.requestToken) return; state.globalSearch = { q: query, loading: false, results: result.data, error: '', requestToken }; } catch (error) { if (requestToken !== state.globalSearch.requestToken) return; state.globalSearch = { q: query, loading: false, results: null, error: error.message, requestToken }; } render(); AureumSearch.restore('[data-global-search]', snapshot); }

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

function bindNotifications9() {
  document.querySelectorAll('[data-notification-toggle]').forEach(el => el.addEventListener('click', () => { state.notificationOpen = !state.notificationOpen; render(); }));
  document.querySelectorAll('[data-notification-filter]').forEach(el => el.addEventListener('change', event => { state.notificationFilter = event.target.value; render(); }));
  document.querySelectorAll('[data-notification-read]').forEach(el => el.addEventListener('click', async event => { event.stopPropagation(); await apiFetch(`/api/notifications/${el.dataset.notificationRead}/read`, { method: 'PATCH' }).catch(() => {}); state.notificationOpen = false; await loadNotifications9(); navigate(el.dataset.notificationScreen || 'dashboard'); }));
  document.querySelectorAll('[data-notification-read-all]').forEach(el => el.addEventListener('click', async event => { event.stopPropagation(); await apiFetch('/api/notifications/read-all', { method: 'PATCH' }).catch(() => {}); await loadNotifications9(); render(); }));
  document.querySelectorAll('[data-enable-web-push]').forEach(el => el.addEventListener('click', async event => { event.stopPropagation(); try { await window.AureumWebPush.requestAndSync(); showToast('Desktop notifications enabled'); render(); } catch (error) { showToast(error.message); } }));
  const search = document.querySelector('[data-global-search]'); if (search) search.addEventListener('input', AureumUI.debounce(event => loadGlobalSearch9(event.target.value.trim(), AureumSearch.capture(event.target)), 220));
  document.querySelectorAll('[data-search-screen]').forEach(el => el.addEventListener('click', () => { state.globalSearch = { q: '', loading: false, results: null, error: '' }; navigate(el.dataset.searchScreen); }));
}

function closeMobileSidebar9(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  state.mobileSidebarOpen = false;
  state.chatRightInfoOpen = false;
  render();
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
    return;
  }

  const target = closest('[data-mobile-sidebar-toggle]');
  if (!target) return;

  event.preventDefault();
  event.stopPropagation();

  const opening = !state.mobileSidebarOpen;
  state.mobileSidebarOpen = !state.mobileSidebarOpen;

  // The CRM drawer and Team Chat inbox are both mobile overlays. Never leave
  // them open together or their headers can visually stack/splice.
  if (opening) {
    state.chatSidebarOpen = false;
    state.chatRightInfoOpen = false;
  }
  render();
}

// Register before the first asynchronous boot/render so the close control works on every screen.
bindMobileSidebar9();

layout = layout9;
renderSettings = renderSettings9;
navigate = function navigateGoals9(screen) { state.mobileSidebarOpen = false; if (screen === 'settings' && !canAccess(screen)) { state.deniedPath = screen; state.screen = 'unauthorized'; state.drawer = null; render(); return; } aureumGoals68Navigate(screen); if (screen === 'settings') loadSettings9(); };
bind = function bindGoals9() { aureumGoals68Bind(); bindSettings9(); bindNotifications9(); bindMobileSidebar9(); };
render = function renderGoals9() { aureumGoals68Render(); };
boot = async function bootGoals9() { await window.aureumFinalBoot(); await loadNotifications9(); ensureNotificationPolling9(); if (state.authUser && state.screen === 'settings') await loadSettings9(); };
boot();
