// Final runtime bindings for the live Goals 1–5 workflow.
// Loaded after app.js so the API-backed renderers are the active versions.

function renderCustomers() {
  const all = state.customers.items || [];
  const query = String(state.customerSearch || '').toLowerCase();
  const filter = state.customerListFilter || '';
  const items = all.filter(item => (!filter || (filter === 'Closed' ? ['Closed', 'Closed Won'].includes(item.status) : item.status === filter)) && (!state.customerStatusFilter || item.status === state.customerStatusFilter) && (!query || [item.full_name, item.phone, item.email, item.city, item.interest].some(value => String(value || '').toLowerCase().includes(query))));
  const customerContent = state.customers.loading ? '<div class="empty-state"><strong>Loading customer registry</strong>Syncing your permitted customer profiles…</div>' : state.customers.error ? `<div class="empty-state"><strong>Unable to load customers</strong>${state.customers.error}<br/><button class="btn btn-secondary btn-sm" data-reload-customers>Retry</button></div>` : customerTable(items);
  return pageHeader('Client relationships', 'Customers', 'Search, understand, and move every assigned customer relationship forward.', '<button class="btn btn-secondary">Export customer list</button><button class="btn btn-gold" data-screen="add-lead">+ Add customer</button>') + `<section class="grid grid-4">${kpi('Total customers', String(all.length), state.role === 'SALES_AGENT' ? 'Assigned to me' : 'Permitted scope')} ${kpi('Active customers', String(all.filter(item => ['New', 'Contacted', 'Qualified', 'Hot', 'Warm', 'Cold', 'Follow-up', 'Visit Scheduled', 'Visit Completed', 'Meeting Scheduled', 'Negotiation', 'Booking'].includes(item.status)).length), '+9%')} ${kpi('Hot / booking', String(all.filter(item => ['Hot', 'Booking'].includes(item.status)).length), 'High intent')} ${kpi('Follow-ups due', String(all.filter(item => item.status === 'Follow-up').length), 'Needs attention', 'down')}</section><section class="card table-card" style="margin-top:18px"><div class="tabs">${["New","Contacted","Qualified","Hot","Warm","Cold","Follow-up","Visit Scheduled","Visit Completed","Meeting Scheduled","Negotiation","Booking","Closed Won","No Response","Not Interested","Invalid"].map((tab, i) => `<button class="tab ${filter === tab ? 'active' : ''}" data-customer-tab-filter="${tab}">${tab || 'All Customers'}</button>`).join('')}</div><div class="filter-bar"><div class="search-box">${icons.search}<input data-customer-search value="${state.customerSearch || ''}" placeholder="Search by name, phone, WhatsApp, or email" /></div><select class="select" data-customer-status><option value="">All statuses</option>${["New","Contacted","Qualified","Hot","Warm","Cold","Follow-up","Visit Scheduled","Visit Completed","Meeting Scheduled","Negotiation","Booking","Closed Won","No Response","Not Interested","Invalid"].map(status => `<option ${state.customerStatusFilter === status ? 'selected' : ''}>${status}</option>`).join('')}</select><button class="btn btn-secondary btn-sm" data-reload-customers>Refresh</button></div>${customerContent}</section>`;
}

function renderFollowupUnavailable() { return '<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer" role="dialog" aria-modal="true"><div class="drawer-header"><h2>Task Centre unavailable</h2><button type="button" class="drawer-close" data-close-drawer aria-label="Close">×</button></div><div class="drawer-section">Reload the CRM to restore the Task Centre.</div></aside>'; }
function renderLeadUnavailable() { return '<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer" role="dialog" aria-modal="true"><div class="drawer-header"><h2>Lead details unavailable</h2><button type="button" class="drawer-close" data-close-drawer aria-label="Close">×</button></div><div class="drawer-section">Reload the CRM to restore lead details.</div></aside>'; }

function renderDrawer() {
  return renderProtectedDrawer(() => {
  if (state.drawer === 'customer') return window.renderCustomerDrawer ? window.renderCustomerDrawer() : renderCustomerDrawer();
  if (state.drawer === 'followup' || state.drawer === 'create-followup') return window.renderFollowupDrawer ? window.renderFollowupDrawer() : renderFollowupUnavailable();
  if (state.drawer === 'lead') return window.renderLeadDrawer ? window.renderLeadDrawer() : renderLeadUnavailable();
  return legacyRenderDrawer();
  });
}

function navigate(screen) {
  if (screen === 'reports') { navigateReportSection('activity'); return; }
  if (routePaths[screen]) window.history.pushState({}, '', routePaths[screen]);
  if (!canAccess(screen)) { state.drawer = null; state.deniedPath = screen; state.screen = 'unauthorized'; }
  else { state.drawer = null; state.screen = screen; }
  render();
  if (screen === 'dashboard') loadDashboard();
  if (screen === 'leads') loadLeads(false);
  if (screen === 'my-leads') loadLeads(true);
  if (screen === 'add-lead' || screen === 'leads') window.loadLeadAgents?.();
  if (screen === 'customers') loadCustomers();
  if (screen === 'follow-ups') loadFollowups();
  if (screen === 'lead-bank') window.loadLeadBank?.();
}

function bind() {
  baseBind();
  document.querySelectorAll('[data-reload-dashboard]').forEach(el => el.addEventListener('click', () => loadDashboard({ force: true })));
  document.querySelectorAll('[data-reload-leads]').forEach(el => el.addEventListener('click', () => loadLeads(state.screen === 'my-leads')));
  document.querySelectorAll('[data-lead-status]').forEach(el => el.addEventListener('click', () => { state.leadFilters.status = el.dataset.leadStatus; render(); }));
  document.querySelectorAll('[data-clear-lead-filters]').forEach(el => el.addEventListener('click', () => { state.leadFilters = { q: '', status: '', source: '' }; render(); }));
  const leadSearch = document.querySelector('[data-lead-search]');
  if (leadSearch) leadSearch.addEventListener('input', event => { const snapshot = AureumSearch.capture(event.target); state.leadFilters.q = event.target.value; render(); AureumSearch.restore('[data-lead-search]', snapshot); });
  const leadSource = document.querySelector('[data-lead-source]');
  if (leadSource) leadSource.addEventListener('change', event => { state.leadFilters.source = event.target.value; render(); });
  document.querySelectorAll('[data-lead-open]').forEach(el => el.addEventListener('click', () => openLead(el.dataset.leadOpen)));
  document.querySelectorAll('[data-lead-note]').forEach(el => el.addEventListener('click', () => openLead(el.dataset.leadNote)));
  document.querySelectorAll('[data-lead-toast]').forEach(el => el.addEventListener('click', () => showToast(el.dataset.leadToast)));
  document.querySelectorAll('[data-lead-customer]').forEach(el => el.addEventListener('click', () => openCustomer(el.dataset.leadCustomer)));
  const leadStatusForm = document.querySelector('#lead-status-form');
  if (leadStatusForm) leadStatusForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(leadStatusForm).entries()); try { await apiFetch(`/api/leads/${state.leadDetail.data.id}/status`, { method: 'PATCH', body: JSON.stringify(data) }); await openLead(state.leadDetail.data.id); await loadLeads(state.screen === 'my-leads'); } catch (error) { showToast(error.message); } });
  const leadNoteForm = document.querySelector('#lead-note-form');
  if (leadNoteForm) leadNoteForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(leadNoteForm).entries()); try { await apiFetch(`/api/leads/${state.leadDetail.data.id}/notes`, { method: 'POST', body: JSON.stringify(data) }); await openLead(state.leadDetail.data.id); } catch (error) { showToast(error.message); } });
  document.querySelectorAll('[data-customer-tab-filter]').forEach(el => el.addEventListener('click', () => { state.customerListFilter = el.dataset.customerTabFilter; render(); }));
  const customerSearch = document.querySelector('[data-customer-search]');
  if (customerSearch) customerSearch.addEventListener('input', event => { const snapshot = AureumSearch.capture(event.target); state.customerSearch = event.target.value; render(); AureumSearch.restore('[data-customer-search]', snapshot); });
  const customerStatus = document.querySelector('[data-customer-status]');
  if (customerStatus) customerStatus.addEventListener('change', event => { state.customerStatusFilter = event.target.value; render(); });
  const addLeadForm = document.querySelector('#add-lead-form');
  if (addLeadForm) addLeadForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(addLeadForm).entries()); data.financing_required = data.financing_required === 'true'; try { await apiFetch('/api/leads', { method: 'POST', body: JSON.stringify(data) }); showToast('Lead saved to registry'); navigate(state.role === 'SALES_AGENT' ? 'my-leads' : 'leads'); } catch (error) { showToast(error.message); } });
}

let portalBootPromise;
function boot() {
  if (!portalBootPromise) portalBootPromise = initializePortal();
  return portalBootPromise;
}

async function initializePortal() {
  const requestedScreen = routeScreenForLocation();
  try { const result = await apiFetch('/api/auth/me'); state.authUser = result.user; state.role = result.user.role.toUpperCase(); state.screen = requestedScreen; }
  catch (error) {
    if (error.status === 401) { state.authUser = null; state.screen = 'login'; }
    else { state.startupError = error.message || 'Your session could not be checked. Please try again.'; state.ready = true; render(); return; }
  }
  state.startupError = '';
  if (state.authUser && state.screen === 'reports') { state.reports.activeSection = reportSectionForLocation(); state.reportMenuOpen = true; }
  if (state.authUser) await window.aureumLoadDisplayPreferences?.();
  state.ready = true;
  if (state.authUser) window.aureumEnsurePresenceHeartbeat?.();
  render();
  if (state.authUser && state.screen === 'dashboard') loadDashboard();
  if (state.authUser && state.screen === 'leads') loadLeads(false);
  if (state.authUser && state.screen === 'my-leads') loadLeads(true);
  if (state.authUser && (state.screen === 'add-lead' || state.screen === 'leads')) window.loadLeadAgents?.();
  if (state.authUser && state.screen === 'customers') loadCustomers();
  if (state.authUser && state.screen === 'lead-bank') window.loadLeadBank?.();
  if (state.authUser) loadFollowups();
}

window.aureumRetryPortal = function retryPortal() {
  portalBootPromise = null;
  state.startupError = '';
  state.ready = false;
  render();
  return boot();
};

window.aureumFinalBind = bind;
window.aureumFinalBoot = boot;
