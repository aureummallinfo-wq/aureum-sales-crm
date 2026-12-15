// Affiliate (sales partner) portal and admin partner registry.
//
// Loaded after every other runtime script. It adds its screens by wrapping the
// shared render / navigation hooks instead of editing each runtime layer:
//   * Aureum staff (super admin, sales/project managers) get a collapsible
//     "Partners" sidebar group: the registry plus every partner screen, viewed
//     for a partner they pick.
//   * Partner accounts (affiliate_manager / affiliate_associate) only ever see
//     the partner screens for their own company.
(function affiliatePortalModule() {
  if (typeof state === 'undefined' || window.__aureumAffiliatesLoaded) return;
  window.__aureumAffiliatesLoaded = true;

  const PARTNER_ROLES = ['AFFILIATE_MANAGER', 'AFFILIATE_ASSOCIATE'];
  const ADMIN_ROLES = ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'];
  const DEAL_STAGES = ['Referred', 'Site visit', 'Negotiation', 'Booking', 'Documentation', 'Won', 'Lost'];
  const LEAD_STATUSES = ['New', 'Contacted', 'Visit scheduled', 'Negotiation', 'Converted', 'Not interested'];
  const VISIT_STATUSES = ['Scheduled', 'Completed', 'Cancelled', 'No-show'];
  const VISIT_TYPES = ['Site visit', 'Office meeting', 'Virtual tour'];
  const DOCUMENT_CATEGORIES = ['Agreement', 'MoU', 'Commission letter', 'ID document', 'Other'];
  const CATEGORIES = ['Top seller', 'Active partner', 'Inactive'];
  const BUDGET_STATUSES = ['Allocated', 'Non allocated', 'Required'];

  if (window.AureumUI?.icon) Object.assign(icons, { affUser: window.AureumUI.icon('user'), affMail: window.AureumUI.icon('mail'), affKey: window.AureumUI.icon('key'), affShield: window.AureumUI.icon('shield') });
  // [screen id, sidebar label, page title, icon, url path]
  const PARTNER_SCREENS = [
    ['partner-dashboard', 'Dashboard', 'Partner dashboard', 'dashboard', '/partner-dashboard'],
    ['partner-pipeline', 'Pipeline', 'Deal pipeline', 'leads', '/partner-pipeline'],
    ['partner-leads', 'Leads', 'Shared leads', 'customers', '/partner-leads'],
    ['partner-visits', 'Visits', 'Site visits', 'calendar', '/partner-visits'],
    ['partner-rebates', 'Rebates', 'Rebates & payments', 'affKey', '/partner-rebates'],
    ['partner-team', 'Team', 'Partner team', 'affUser', '/partner-team'],
    ['partner-documents', 'Documents', 'Documents', 'affMail', '/partner-documents'],
    ['partner-profile', 'Company profile', 'Company profile', 'affShield', '/partner-profile']
  ];
  const REGISTRY = ['affiliates', 'Partner registry', 'Partner registry', 'customers', '/affiliates'];
  const ALL_SCREENS = [REGISTRY, ...PARTNER_SCREENS];
  const PARTNER_IDS = new Set(PARTNER_SCREENS.map(([id]) => id));
  const SCREEN_IDS = new Set(ALL_SCREENS.map(([id]) => id));
  const screenMeta = id => ALL_SCREENS.find(([screen]) => screen === id);

  ALL_SCREENS.forEach(([id, label, , , path]) => {
    routePaths[id] = path;
    screenForPath[path] = id;
    routePermissions[id] = id === 'affiliates' ? ADMIN_ROLES.slice() : [...ADMIN_ROLES, ...PARTNER_ROLES];
  });
  Object.assign(roleLabels, { AFFILIATE_MANAGER: 'Partner Manager', AFFILIATE_ASSOCIATE: 'Partner Associate' });

  const isPartner = () => PARTNER_ROLES.includes(state.role);
  const isAdmin = () => ADMIN_ROLES.includes(state.role);
  const isSuperAdmin = () => state.role === 'SUPER_ADMIN';
  const isPartnerManager = () => state.role === 'AFFILIATE_MANAGER';

  const aff = state.affiliates = state.affiliates || {
    list: null, summary: null, listError: '', listLoading: false, filter: '', query: '',
    selectedId: sessionStorage.getItem('aureum.affiliate.selected') || '',
    detail: null, records: {}, loading: false, error: '', form: null, formError: '', saving: false, loadedFor: ''
  };

  // ------------------------------------------------------------- helpers
  const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  const money = value => {
    const amount = Number(value || 0);
    if (Math.abs(amount) >= 1e6) return `PKR ${(amount / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
    return `PKR ${amount.toLocaleString('en-PK', { maximumFractionDigits: 0 })}`;
  };
  const date = value => value ? new Date(value).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const dateTime = value => value ? new Date(value).toLocaleString('en-PK', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
  const toLocalInput = value => { if (!value) return ''; const d = new Date(value); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
  const tone = value => ({ Won: 'completed', Cleared: 'completed', Completed: 'completed', Converted: 'completed', 'Top seller': 'hot', Lost: 'overdue', Cancelled: 'overdue', 'No-show': 'overdue', 'Not interested': 'overdue', Inactive: 'neutral', Negotiation: 'booking', Booking: 'booking', Documentation: 'booking', Pending: 'follow', Scheduled: 'new', New: 'new', Referred: 'new', 'Site visit': 'new', 'Visit scheduled': 'new', Contacted: 'follow', 'Active partner': 'new' }[value] || 'neutral');
  const pill = value => `<span class="badge badge-${tone(value)}">${esc(value)}</span>`;
  const options = (list, selected) => list.map(item => `<option value="${esc(item)}"${item === selected ? ' selected' : ''}>${esc(item)}</option>`).join('');
  const kpiTile = (label, value, foot = '') => `<div class="card kpi-card aff-kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div>${foot ? `<div class="aff-kpi-foot">${foot}</div>` : ''}</div>`;
  const empty = (title, body = '') => `<div class="empty-state aff-empty"><strong>${esc(title)}</strong>${body ? `<br/>${esc(body)}` : ''}</div>`;
  const field = (label, control, wide = false) => `<div class="form-field${wide ? ' aff-wide' : ''}"><label>${esc(label)}</label>${control}</div>`;
  const input = (name, { type = 'text', value = '', required = false, placeholder = '', extra = '' } = {}) => `<input name="${name}" type="${type}" value="${esc(value)}"${required ? ' required' : ''}${placeholder ? ` placeholder="${esc(placeholder)}"` : ''} ${extra} />`;
  const select = (name, list, selected, blank = '') => `<select name="${name}">${blank ? `<option value="">${esc(blank)}</option>` : ''}${options(list, selected)}</select>`;
  const textarea = (name, value = '') => `<textarea name="${name}" rows="3">${esc(value)}</textarea>`;

  function apiBase() { return isPartner() ? '/api/my-affiliate' : `/api/affiliates/${encodeURIComponent(aff.selectedId)}`; }
  function selectPartner(id) {
    aff.selectedId = id || '';
    sessionStorage.setItem('aureum.affiliate.selected', aff.selectedId);
    aff.detail = null; aff.records = {}; aff.loadedFor = '';
  }

  // ------------------------------------------------------------- data
  async function loadList(force = false) {
    if (!isAdmin() || aff.listLoading || (!force && (aff.list || aff.listError))) return;
    aff.listLoading = true; aff.listError = '';
    try {
      const result = await apiFetch('/api/affiliates', { force: true, cacheTtl: 0 });
      aff.list = result.data || []; aff.summary = result.summary || null;
      if (!aff.selectedId || !aff.list.some(item => item.id === aff.selectedId)) selectPartner(aff.list[0]?.id || '');
    } catch (error) { aff.listError = error.message || 'Partners could not be loaded.'; }
    finally { aff.listLoading = false; }
    rerender();
  }

  const RECORDS_FOR = { 'partner-dashboard': ['deals', 'leads', 'visits'], 'partner-pipeline': ['deals'], 'partner-leads': ['leads'], 'partner-visits': ['visits'], 'partner-rebates': ['deals'], 'partner-team': [], 'partner-documents': ['documents'], 'partner-profile': [] };
  async function loadPartner(screen, force = false) {
    if (isAdmin() && !aff.selectedId) { await loadList(); if (!aff.selectedId) return; }
    const key = `${isPartner() ? 'me' : aff.selectedId}:${screen}`;
    if (!force && aff.loadedFor === key) return;
    aff.loadedFor = key; aff.loading = true; aff.error = '';
    rerender();
    try {
      const base = apiBase();
      const kinds = RECORDS_FOR[screen] || [];
      const [detail, ...rows] = await Promise.all([apiFetch(base, { force: true, cacheTtl: 0 }), ...kinds.map(kind => apiFetch(`${base}/${kind}`, { force: true, cacheTtl: 0 }))]);
      if (aff.loadedFor !== key) return;
      aff.detail = detail.data;
      kinds.forEach((kind, index) => { aff.records[kind] = rows[index].data || []; });
    } catch (error) { aff.error = error.message || 'Partner data could not be loaded.'; }
    finally { if (aff.loadedFor === key) aff.loading = false; }
    rerender();
  }
  function loadForScreen(screen, force = false) {
    if (screen === 'affiliates') return loadList(force);
    if (PARTNER_IDS.has(screen)) { if (isAdmin()) loadList(); return loadPartner(screen, force); }
  }
  function rerender() { if (SCREEN_IDS.has(state.screen)) render(); }

  // ------------------------------------------------------------- layout
  function partnerBar() {
    if (!isAdmin()) return '';
    const list = aff.list || [];
    return `<div class="aff-viewing card"><div><div class="eyebrow">Viewing partner portal</div><strong>${esc(aff.detail?.name || list.find(item => item.id === aff.selectedId)?.name || 'Choose a partner')}</strong></div><label class="aff-picker"><span>Switch partner</span><select data-aff-select-partner>${list.map(item => `<option value="${esc(item.id)}"${item.id === aff.selectedId ? ' selected' : ''}>${esc(item.name)}</option>`).join('')}</select></label><button class="btn btn-secondary btn-sm" data-screen="affiliates">All partners</button></div>`;
  }
  function header(screen, subtitle, actions = '') {
    const [, , title] = screenMeta(screen);
    const company = isPartner() && aff.detail ? `${aff.detail.name} · ` : '';
    return partnerBar() + pageHeader('Sales partners', esc(title), esc(company + subtitle), actions);
  }
  function guard(screen) {
    if (aff.error) return `<section class="card empty-state" role="alert"><h2>Partner data unavailable</h2><p>${esc(aff.error)}</p><button class="btn btn-secondary" data-aff-reload>Try again</button></section>`;
    if (!aff.detail || aff.loading) return `<section class="card card-pad">${empty('Loading partner data…')}</section>`;
    return '';
  }

  // ------------------------------------------------------------- screens
  function renderRegistry() {
    const actions = `${isSuperAdmin() ? '<button class="btn btn-gold" data-aff-form="affiliate">+ Onboard partner</button>' : ''}<button class="btn btn-secondary" data-aff-reload>Refresh</button>`;
    const page = pageHeader('Sales partners', 'Partner registry', 'Every Aureum sales partner with revenue, sales and rebate standing.', actions);
    if (aff.listError) return page + `<section class="card empty-state" role="alert"><p>${esc(aff.listError)}</p></section>`;
    if (!aff.list) return page + `<section class="card card-pad">${empty('Loading partners…')}</section>`;
    const s = aff.summary || {};
    const tiles = `<section class="grid grid-4 aff-kpis">${kpiTile('Partners', s.total || 0, `${s.by_category?.['Top seller'] || 0} top sellers · ${s.by_category?.['Inactive'] || 0} inactive`)}${kpiTile('Partner revenue', money(s.revenue), `${s.sales_count || 0} sales closed`)}${kpiTile('Active deals', s.active_deals || 0, 'Across all partners')}${kpiTile('Rebate pending', money(s.rebate_pending), `${money(s.rebate_cleared)} cleared`)}</section>`;
    const query = aff.query.toLowerCase();
    const rows = aff.list.filter(item => (!aff.filter || item.category === aff.filter) && (!query || `${item.name} ${item.office_location || ''} ${item.contact_name || ''}`.toLowerCase().includes(query)));
    const tabs = ['', ...CATEGORIES].map(category => { const count = category ? (s.by_category?.[category] || 0) : (s.total || 0); return `<button class="aff-tab${aff.filter === category ? ' active' : ''}" data-aff-filter="${esc(category)}">${esc(category || 'All partners')} <span>${count}</span></button>`; }).join('');
    const table = rows.length ? `<div class="table-wrap"><table class="aff-table"><thead><tr><th>Partner</th><th>Category</th><th>Office</th><th>Team</th><th>Rebate %</th><th>Revenue</th><th>Sales</th><th>Active deals</th><th>Rebate cleared</th><th>Rebate pending</th><th></th></tr></thead><tbody>${rows.map(item => `<tr><td><button class="aff-link" data-aff-open="${esc(item.id)}">${esc(item.name)}</button>${item.contact_name ? `<div class="person-meta">${esc(item.contact_name)}</div>` : ''}</td><td>${pill(item.category)}</td><td>${esc(item.office_location || '—')}</td><td>${item.team_size ?? '—'}</td><td>${Number(item.rebate_percent || 0)}%</td><td>${money(item.kpis.revenue)}</td><td>${item.kpis.sales_count}</td><td>${item.kpis.active_deals}</td><td>${money(item.kpis.rebate_cleared)}</td><td>${money(item.kpis.rebate_pending)}</td><td><button class="btn btn-secondary btn-sm" data-aff-open="${esc(item.id)}">Open portal</button></td></tr>`).join('')}</tbody></table></div>` : empty('No partners match', 'Change the category or search.');
    return page + tiles + `<section class="card card-pad"><div class="aff-toolbar"><div class="aff-tabs">${tabs}</div><input class="aff-search" type="search" placeholder="Search partner, office or contact" value="${esc(aff.query)}" data-aff-search /></div>${table}</section>`;
  }

  function renderDashboard() {
    const screen = 'partner-dashboard';
    const blocked = guard(screen); if (blocked) return header(screen, 'Performance overview') + blocked;
    const k = aff.detail.kpis;
    const maxStage = Math.max(1, ...Object.values(k.pipeline_by_stage || {}));
    const stages = DEAL_STAGES.map(stage => `<div class="aff-bar"><span>${esc(stage)}</span><div class="aff-bar-track"><div style="width:${Math.round((k.pipeline_by_stage[stage] || 0) / maxStage * 100)}%"></div></div><b>${k.pipeline_by_stage[stage] || 0}</b></div>`).join('');
    const upcoming = (aff.records.visits || []).filter(visit => visit.status === 'Scheduled').slice(0, 5);
    const recentLeads = (aff.records.leads || []).slice(0, 5);
    return header(screen, 'Performance overview')
      + `<section class="grid grid-4 aff-kpis">${kpiTile('Revenue', money(k.revenue), `${k.sales_count} sales closed`)}${kpiTile('Active deals', k.active_deals, `${money(k.pipeline_value)} in pipeline`)}${kpiTile('Rebate cleared', money(k.rebate_cleared), `${Number(aff.detail.rebate_percent || 0)}% agreed rebate`)}${kpiTile('Rebate pending', money(k.rebate_pending), `${k.leads_count} leads shared · ${k.upcoming_visits} upcoming visits`)}</section>`
      + `<div class="grid grid-2"><section class="card card-pad"><div class="section-title"><div><h3>Pipeline by stage</h3><p>Deals referred by ${esc(aff.detail.name)}</p></div></div>${stages}<div class="aff-types"><span class="person-meta">Types sold:</span> ${k.types_sold.length ? k.types_sold.map(type => `<span class="badge badge-neutral">${esc(type)}</span>`).join(' ') : '<span class="person-meta">None yet</span>'}</div></section>`
      + `<section class="card card-pad"><div class="section-title"><div><h3>Upcoming visits</h3><p>Scheduled client visits</p></div><button class="btn btn-secondary btn-sm" data-screen="partner-visits">View all</button></div>${upcoming.length ? `<ul class="aff-list">${upcoming.map(visit => `<li><div><b>${esc(visit.client_name)}</b><div class="person-meta">${esc(visit.visit_type)}</div></div><span>${dateTime(visit.visit_at)}</span></li>`).join('')}</ul>` : empty('No visits scheduled')}<div class="section-title aff-gap"><div><h3>Recent leads</h3><p>Latest clients shared</p></div><button class="btn btn-secondary btn-sm" data-screen="partner-leads">View all</button></div>${recentLeads.length ? `<ul class="aff-list">${recentLeads.map(lead => `<li><div><b>${esc(lead.full_name)}</b><div class="person-meta">${esc(lead.phone || 'No phone')}</div></div>${pill(lead.status)}</li>`).join('')}</ul>` : empty('No leads shared yet')}</section></div>`;
  }

  function renderPipeline() {
    const screen = 'partner-pipeline';
    const canAdd = isAdmin() || isPartnerManager();
    const actions = canAdd ? '<button class="btn btn-gold" data-aff-form="deal">+ New deal</button>' : '';
    const blocked = guard(screen); if (blocked) return header(screen, 'Deals by stage', actions) + blocked;
    const deals = aff.records.deals || [];
    const columns = DEAL_STAGES.map(stage => {
      const items = deals.filter(deal => deal.stage === stage);
      const total = items.reduce((sum, deal) => sum + Number(deal.amount || 0), 0);
      return `<div class="aff-column" data-aff-drop="${esc(stage)}"><div class="aff-column-head"><b>${esc(stage)}</b><span>${items.length}</span></div><div class="aff-column-total">${money(total)}</div>${items.map(deal => `<article class="aff-deal"${isAdmin() ? ` draggable="true" data-aff-drag="${esc(deal.id)}"` : ''}><b>${esc(deal.client_name)}</b><div class="person-meta">${esc(deal.property_type || 'Property not set')}${deal.unit_ref ? ` · ${esc(deal.unit_ref)}` : ''}</div><div class="aff-deal-amount">${money(deal.amount)}</div>${deal.client_phone ? `<div class="person-meta">${esc(deal.client_phone)}</div>` : ''}${isAdmin() ? `<select class="aff-stage" data-aff-stage="${esc(deal.id)}" aria-label="Move ${esc(deal.client_name)} to stage">${options(DEAL_STAGES, deal.stage)}</select>` : ''}</article>`).join('') || '<div class="aff-column-empty">No deals</div>'}</div>`;
    }).join('');
    const hint = isAdmin() ? 'Drag a card or use its stage menu to move a deal.' : 'Aureum updates the stage as each deal progresses.';
    return header(screen, hint, actions) + `<section class="aff-board">${columns}</section>`;
  }

  function renderLeads() {
    const screen = 'partner-leads';
    const actions = '<button class="btn btn-gold" data-aff-form="lead">+ Share lead</button>';
    const blocked = guard(screen); if (blocked) return header(screen, 'Clients shared with Aureum', actions) + blocked;
    const leads = aff.records.leads || [];
    const subtitle = isPartner() ? 'Clients shared with Aureum. Phone numbers show the last 5 digits only.' : 'Clients this partner shared with Aureum.';
    const body = leads.length ? `<div class="table-wrap"><table class="aff-table"><thead><tr><th>Client full name</th><th>Phone</th><th>Client</th><th>Interest</th><th>Status</th><th>Shared</th><th>Notes</th></tr></thead><tbody>${leads.map(lead => `<tr><td><b>${esc(lead.full_name)}</b></td><td>${esc(lead.phone || '—')}</td><td>${esc(lead.client_type || 'New client')}</td><td>${esc(lead.interest || '—')}</td><td>${isAdmin() ? `<select class="aff-inline" data-aff-lead-status="${esc(lead.id)}">${options(LEAD_STATUSES, lead.status)}</select>` : pill(lead.status)}</td><td>${date(lead.created_at)}</td><td class="aff-notes">${esc(lead.notes || '')}</td></tr>`).join('')}</tbody></table></div>` : empty('No leads shared yet', 'Use “Share lead” to send a client to Aureum.');
    return header(screen, subtitle, actions) + `<section class="card card-pad">${body}</section>`;
  }

  function renderVisits() {
    const screen = 'partner-visits';
    const actions = '<button class="btn btn-gold" data-aff-form="visit">+ Schedule visit</button>';
    const blocked = guard(screen); if (blocked) return header(screen, 'Client visits and notes', actions) + blocked;
    const visits = aff.records.visits || [];
    const body = visits.length ? `<div class="table-wrap"><table class="aff-table"><thead><tr><th>Client</th><th>Date & time</th><th>Type</th><th>Status</th><th>Notes</th></tr></thead><tbody>${visits.map(visit => `<tr><td><b>${esc(visit.client_name)}</b></td><td>${dateTime(visit.visit_at)}</td><td>${esc(visit.visit_type)}</td><td><select class="aff-inline" data-aff-visit-status="${esc(visit.id)}">${options(VISIT_STATUSES, visit.status)}</select></td><td class="aff-notes">${esc(visit.notes || '')}</td></tr>`).join('')}</tbody></table></div>` : empty('No visits yet', 'Schedule a site visit for a client.');
    return header(screen, 'Client visits and notes', actions) + `<section class="card card-pad">${body}</section>`;
  }

  function renderRebates() {
    const screen = 'partner-rebates';
    const blocked = guard(screen); if (blocked) return header(screen, 'Commission earned on closed deals') + blocked;
    const k = aff.detail.kpis;
    const won = (aff.records.deals || []).filter(deal => deal.stage === 'Won');
    const total = k.rebate_cleared + k.rebate_pending;
    const percent = total ? Math.round(k.rebate_cleared / total * 100) : 0;
    const body = won.length ? `<div class="table-wrap"><table class="aff-table"><thead><tr><th>Client</th><th>Property</th><th>Deal value</th><th>Rebate %</th><th>Rebate</th><th>Status</th><th>Cleared on</th>${isSuperAdmin() ? '<th></th>' : ''}</tr></thead><tbody>${won.map(deal => `<tr><td><b>${esc(deal.client_name)}</b></td><td>${esc(deal.property_type || '—')}${deal.unit_ref ? ` · ${esc(deal.unit_ref)}` : ''}</td><td>${money(deal.amount)}</td><td>${deal.effective_rebate_percent}%</td><td><b>${money(deal.rebate_amount)}</b></td><td>${pill(deal.rebate_status)}</td><td>${date(deal.rebate_cleared_at)}</td>${isSuperAdmin() ? `<td><button class="btn btn-secondary btn-sm" data-aff-rebate="${esc(deal.id)}" data-aff-rebate-to="${deal.rebate_status === 'Cleared' ? 'Pending' : 'Cleared'}">${deal.rebate_status === 'Cleared' ? 'Mark pending' : 'Mark cleared'}</button></td>` : ''}</tr>`).join('')}</tbody></table></div>` : empty('No closed deals yet', 'Rebates appear here once a deal is won.');
    return header(screen, 'Commission earned on closed deals')
      + `<section class="grid grid-4 aff-kpis">${kpiTile('Agreed rebate', `${Number(aff.detail.rebate_percent || 0)}%`, 'Of each closed deal')}${kpiTile('Total earned', money(total), `${won.length} closed deals`)}${kpiTile('Cleared', money(k.rebate_cleared), 'Paid to partner')}${kpiTile('Pending', money(k.rebate_pending), 'Awaiting payment')}</section>`
      + `<section class="card card-pad"><div class="section-title"><div><h3>Payment progress</h3><p>${percent}% of earned rebate has been cleared</p></div></div><div class="aff-progress"><div style="width:${percent}%"></div></div></section>`
      + `<section class="card card-pad"><div class="section-title"><div><h3>Deal-by-deal rebate</h3><p>Every won deal and its payment status</p></div></div>${body}</section>`;
  }

  function renderTeam() {
    const screen = 'partner-team';
    const canAdd = isSuperAdmin() || isPartnerManager();
    const actions = canAdd ? '<button class="btn btn-gold" data-aff-form="member">+ Add team member</button>' : '';
    const blocked = guard(screen); if (blocked) return header(screen, 'People with portal access', actions) + blocked;
    const members = aff.detail.members || [];
    const d = aff.detail;
    const body = members.length ? `<div class="table-wrap"><table class="aff-table"><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Role</th><th>Status</th><th>Last sign-in</th></tr></thead><tbody>${members.map(member => `<tr><td><b>${esc(member.full_name)}</b></td><td>${esc(member.email)}</td><td>${esc(member.phone || '—')}</td><td>${member.member_role === 'manager' ? 'Partner Manager' : 'Partner Associate'}</td><td>${member.status === 'active' ? '<span class="badge badge-completed">Active</span>' : pill('Inactive')}</td><td>${date(member.last_login_at)}</td></tr>`).join('')}</tbody></table></div>` : empty('No portal users yet', canAdd ? 'Add a team member to give them a portal login.' : '');
    return header(screen, 'People with portal access', actions)
      + `<section class="grid grid-4 aff-kpis">${kpiTile('Team size (in house)', d.team_size ?? '—')}${kpiTile('Active sellers', d.active_sellers ?? '—')}${kpiTile('Portal users', members.length)}${kpiTile('Office', esc(d.office_location || '—'))}</section>`
      + `<section class="card card-pad">${body}</section>`;
  }

  function renderDocuments() {
    const screen = 'partner-documents';
    const canAdd = isAdmin() || isPartnerManager();
    const actions = canAdd ? '<button class="btn btn-gold" data-aff-form="document">+ Add document</button>' : '';
    const blocked = guard(screen); if (blocked) return header(screen, 'Agreements, MoUs and commission letters', actions) + blocked;
    const docs = aff.records.documents || [];
    const body = docs.length ? `<div class="aff-docs">${docs.map(doc => `<article class="card aff-doc"><span class="badge badge-neutral">${esc(doc.category)}</span><h3>${esc(doc.title)}</h3><p class="person-meta">${esc(doc.notes || '')}</p><div class="aff-doc-foot"><span class="person-meta">Added ${date(doc.created_at)}</span>${doc.url ? `<a class="btn btn-secondary btn-sm" href="${esc(doc.url)}" target="_blank" rel="noopener noreferrer">Open</a>` : '<span class="person-meta">No link</span>'}</div></article>`).join('')}</div>` : empty('No documents yet', 'Add the partner agreement, MoU or commission letters.');
    return header(screen, 'Agreements, MoUs and commission letters', actions) + `<section class="card card-pad">${body}</section>`;
  }

  function renderProfile() {
    const screen = 'partner-profile';
    const canEdit = isSuperAdmin() || isPartnerManager();
    const actions = canEdit ? '<button class="btn btn-gold" data-aff-form="profile">Edit profile</button>' : '';
    const blocked = guard(screen); if (blocked) return header(screen, 'Company details', actions) + blocked;
    const d = aff.detail;
    const row = (label, value) => `<div class="aff-detail"><span>${esc(label)}</span><b>${value}</b></div>`;
    return header(screen, 'Company details', actions)
      + `<div class="grid grid-2"><section class="card card-pad"><div class="section-title"><div><h3>${esc(d.name)}</h3><p>${d.is_existing_partner ? 'Existing partner' : 'New partner'}</p></div>${pill(d.category)}</div>${row('Office location', esc(d.office_location || '—'))}${row('Team size (in house)', d.team_size ?? '—')}${row('Active sellers', d.active_sellers ?? '—')}${row('Partner since', date(d.created_at))}</section>`
      + `<section class="card card-pad"><div class="section-title"><div><h3>Commercial terms</h3><p>Agreed with Aureum</p></div></div>${row('Rebate agreed', `${Number(d.rebate_percent || 0)}%`)}${row('Budget', esc(d.budget_status))}${row('Budget amount', d.budget_amount ? money(d.budget_amount) : '—')}${row('Contact person', esc(d.contact_name || '—'))}${row('Contact phone', esc(d.contact_phone || '—'))}${row('Contact email', esc(d.contact_email || '—'))}${d.notes && isAdmin() ? row('Internal notes', esc(d.notes)) : ''}</section></div>`;
  }

  // ------------------------------------------------------------- forms
  function renderForm() {
    if (!aff.form || !SCREEN_IDS.has(state.screen)) return '';
    const d = aff.detail || {};
    const forms = {
      affiliate: ['Onboard partner', 'Register a new or existing sales partner.', field('Partner company name', input('name', { required: true })) + field('Partner type', select('is_existing_partner', ['existing', 'new'], 'existing').replace('>existing<', '>Existing partner<').replace('>new<', '>New partner<')) + field('Category', select('category', CATEGORIES, 'Active partner')) + field('Office location', input('office_location')) + field('Team size (in house)', input('team_size', { type: 'number', extra: 'min="0"' })) + field('Active sellers', input('active_sellers', { type: 'number', extra: 'min="0"' })) + field('Rebate agreed %', input('rebate_percent', { type: 'number', extra: 'min="0" max="100" step="0.1"' })) + field('Budget', select('budget_status', BUDGET_STATUSES, 'Non allocated')) + field('Budget amount (PKR)', input('budget_amount', { type: 'number', extra: 'min="0"' })) + field('Contact person', input('contact_name')) + field('Contact phone', input('contact_phone', { type: 'tel' })) + field('Contact email', input('contact_email', { type: 'email' })) + field('Notes', textarea('notes'), true)],
      profile: ['Edit company profile', d.name || '', (isSuperAdmin() ? field('Partner company name', input('name', { value: d.name, required: true })) + field('Category', select('category', CATEGORIES, d.category)) + field('Rebate agreed %', input('rebate_percent', { type: 'number', value: d.rebate_percent, extra: 'min="0" max="100" step="0.1"' })) + field('Budget', select('budget_status', BUDGET_STATUSES, d.budget_status)) + field('Budget amount (PKR)', input('budget_amount', { type: 'number', value: d.budget_amount ?? '', extra: 'min="0"' })) : '') + field('Office location', input('office_location', { value: d.office_location || '' })) + field('Team size (in house)', input('team_size', { type: 'number', value: d.team_size ?? '', extra: 'min="0"' })) + field('Active sellers', input('active_sellers', { type: 'number', value: d.active_sellers ?? '', extra: 'min="0"' })) + field('Contact person', input('contact_name', { value: d.contact_name || '' })) + field('Contact phone', input('contact_phone', { type: 'tel', value: d.contact_phone || '' })) + field('Contact email', input('contact_email', { type: 'email', value: d.contact_email || '' })) + (isSuperAdmin() ? field('Internal notes', textarea('notes', d.notes || ''), true) : '')],
      deal: ['New deal', isPartner() ? 'Refer a client deal to Aureum.' : `Add a deal for ${d.name || 'this partner'}.`, field('Client name', input('client_name', { required: true })) + field('Client phone', input('client_phone', { type: 'tel' })) + field('Property type', input('property_type', { placeholder: 'e.g. 2 Bed Apartment' })) + field('Unit reference', input('unit_ref')) + field('Deal value (PKR)', input('amount', { type: 'number', extra: 'min="0"' })) + (isAdmin() ? field('Stage', select('stage', DEAL_STAGES, 'Referred')) + field('Rebate % (blank = partner default)', input('rebate_percent', { type: 'number', extra: 'min="0" max="100" step="0.1"' })) : '') + field('Notes', textarea('notes'), true)],
      lead: ['Share lead', 'Send a client to the Aureum sales team.', field('Client full name', input('full_name', { required: true })) + field('Phone', input('phone', { type: 'tel', required: true })) + field('Client', select('client_type', ['New client', 'Existing client'], 'New client')) + field('Interest', input('interest', { placeholder: 'e.g. Commercial shop' })) + (isAdmin() ? field('Status', select('status', LEAD_STATUSES, 'New')) : '') + field('Notes', textarea('notes'), true)],
      visit: ['Schedule visit', 'Book a site visit or meeting for a client.', field('Client name', input('client_name', { required: true })) + field('Date & time', input('visit_at', { type: 'datetime-local', required: true, value: toLocalInput(Date.now() + 86400000) })) + field('Visit type', select('visit_type', VISIT_TYPES, 'Site visit')) + field('Notes', textarea('notes'), true)],
      document: ['Add document', 'Store a partner document link.', field('Title', input('title', { required: true })) + field('Category', select('category', DOCUMENT_CATEGORIES, 'Agreement')) + field('Link (https://)', input('url', { type: 'url', placeholder: 'https://drive.google.com/…' })) + field('Notes', textarea('notes'), true)],
      member: ['Add team member', 'Creates a portal login. They will be asked to change the password at first sign-in.', field('Full name', input('full_name', { required: true })) + field('Email', input('email', { type: 'email', required: true })) + field('Phone', input('phone', { type: 'tel' })) + (isSuperAdmin() ? field('Portal role', '<select name="role"><option value="affiliate_manager">Partner Manager</option><option value="affiliate_associate">Partner Associate</option></select>') : '') + field('Temporary password', input('password', { type: 'text', required: true, placeholder: 'Min 8 chars, Aa1!' }))]
    };
    const [title, subtitle, fields] = forms[aff.form] || forms.lead;
    return `<div class="drawer-backdrop" data-aff-close></div><aside class="drawer aff-drawer" role="dialog" aria-label="${esc(title)}"><div class="drawer-header"><div><div class="eyebrow">Sales partners</div><h2>${esc(title)}</h2><p class="page-subtitle">${esc(subtitle)}</p></div><button class="drawer-close" type="button" data-aff-close aria-label="Close">${icons.close || '×'}</button></div><form class="drawer-section" data-aff-submit="${esc(aff.form)}"><div class="form-grid aff-form-grid">${fields}</div>${aff.formError ? `<p class="aff-error" role="alert">${esc(aff.formError)}</p>` : ''}<div class="header-actions"><button type="button" class="btn btn-secondary" data-aff-close>Cancel</button><button type="submit" class="btn btn-gold"${aff.saving ? ' disabled' : ''}>${aff.saving ? 'Saving…' : 'Save'}</button></div></form></aside>`;
  }

  async function submitForm(kind, form) {
    const data = Object.fromEntries(new FormData(form).entries());
    Object.keys(data).forEach(key => { if (data[key] === '' && !['notes', 'office_location', 'contact_name', 'contact_phone', 'contact_email', 'unit_ref'].includes(key)) delete data[key]; });
    if (data.visit_at) data.visit_at = new Date(data.visit_at).toISOString();
    if (kind === 'affiliate') data.is_existing_partner = data.is_existing_partner !== 'new';
    const base = apiBase();
    const routes = {
      affiliate: ['/api/affiliates', 'POST', 'Partner onboarded'], profile: [base, 'PATCH', 'Profile saved'],
      deal: [`${base}/deals`, 'POST', 'Deal added'], lead: [`${base}/leads`, 'POST', 'Lead shared with Aureum'], visit: [`${base}/visits`, 'POST', 'Visit scheduled'],
      document: [`${base}/documents`, 'POST', 'Document added'], member: [`${base}/members`, 'POST', 'Team member added']
    };
    const [path, method, message] = routes[kind];
    aff.saving = true; aff.formError = ''; render();
    try {
      const result = await apiFetch(path, { method, body: JSON.stringify(data) });
      aff.form = null; showToast(message);
      if (kind === 'affiliate') { aff.list = null; await loadList(true); selectPartner(result.data.id); navigate('partner-profile'); return; }
      if (kind === 'profile' && isAdmin()) aff.list = null;
      await loadPartner(state.screen, true);
    } catch (error) { aff.formError = error.message || 'Could not save.'; }
    finally { aff.saving = false; render(); }
  }

  async function patchRecord(kind, id, patch, message) {
    try {
      await apiFetch(`${apiBase()}/${kind}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
      showToast(message);
      if (isAdmin()) aff.list = null;
    } catch (error) { showToast(error.message || 'Could not update.'); }
    await loadPartner(state.screen, true);
  }

  // ------------------------------------------------------------- sidebar
  const collapsed = new Set(JSON.parse(localStorage.getItem('aureum.nav.collapsed') || '[]'));
  const adminLabel = (id, label) => id === 'affiliates' ? label : id === 'partner-profile' ? 'Partner profile' : `Partner ${label.toLowerCase()}`;
  const navItem = ([id, partnerLabel, , ico]) => { const label = isAdmin() ? adminLabel(id, partnerLabel) : partnerLabel; return `<button class="nav-item ${state.screen === id ? 'active' : ''}" data-screen="${id}" aria-label="${esc(label)}" title="${esc(label)}"${state.screen === id ? ' aria-current="page"' : ''}>${icon(ico)}<span class="nav-label">${esc(label)}</span></button>`; };
  function collapsibleGroup(label, itemsHtml, containsActive) {
    const open = containsActive || !collapsed.has(label);
    const slug = label.toLowerCase().replace(/[^a-z]+/g, '-');
    return `<section class="nav-group aff-nav-group${open ? '' : ' is-collapsed'}" aria-label="${esc(label)}"><button type="button" class="nav-group-label nav-group-toggle" data-nav-group="${esc(label)}" aria-expanded="${open}" aria-controls="nav-group-${slug}"><span>${esc(label)}</span><span class="nav-group-chevron" aria-hidden="true">▾</span></button><div class="nav-group-items" id="nav-group-${slug}"${open ? '' : ' hidden'}>${itemsHtml}</div></section>`;
  }
  const baseSidebar = window.renderSidebarNavigation || renderSidebarNavigation;
  window.renderSidebarNavigation = renderSidebarNavigation = function renderAffiliateSidebar() {
    if (isPartner()) return `<section class="nav-group" aria-label="Partner portal"><div class="nav-group-label">Partner portal</div><div class="nav-group-items">${PARTNER_SCREENS.map(navItem).join('')}</div></section>`;
    let html = baseSidebar();
    // Make every existing group collapsible; a group holding the open screen stays open.
    html = html.replace(/<section class="nav-group" aria-label="([^"]+)"><div class="nav-group-label">[^<]*<\/div><div class="nav-group-items">([\s\S]*?)<\/div><\/section>/g, (match, label, items) => collapsibleGroup(label, items, /class="nav-item active"/.test(items)));
    if (isAdmin()) html += collapsibleGroup('Partners', ALL_SCREENS.map(navItem).join(''), SCREEN_IDS.has(state.screen));
    return html;
  };

  // ------------------------------------------------------------- hooks
  const baseCanAccess = canAccess;
  window.canAccess = canAccess = function canAccessAffiliates(screen) {
    const id = String(screen || '').toLowerCase();
    if (SCREEN_IDS.has(id)) return id === 'affiliates' ? isAdmin() : (isAdmin() || isPartner());
    if (isPartner()) return ['change-password', 'access-denied'].includes(id);
    return baseCanAccess(screen);
  };

  const baseContent = renderPortalContent;
  const renderers = { affiliates: renderRegistry, 'partner-dashboard': renderDashboard, 'partner-pipeline': renderPipeline, 'partner-leads': renderLeads, 'partner-visits': renderVisits, 'partner-rebates': renderRebates, 'partner-team': renderTeam, 'partner-documents': renderDocuments, 'partner-profile': renderProfile };
  window.renderPortalContent = renderPortalContent = function renderAffiliateContent() {
    const renderer = renderers[state.screen];
    if (!renderer) return baseContent();
    try { return renderer() + renderForm(); }
    catch (error) { console.error('Partner screen rendering failed:', state.screen, error); return '<section class="card empty-state" role="alert"><h2>This screen could not be displayed</h2><button class="btn btn-secondary" data-aff-reload>Try again</button></section>'; }
  };

  const baseRender = render;
  window.render = render = function renderWithAffiliates() {
    if (state.authUser && state.ready && state.screen !== 'login') {
      const pathScreen = screenForPath[window.location.pathname];
      if (SCREEN_IDS.has(pathScreen) && state.screen === 'dashboard' && !aff.bootRouted) state.screen = pathScreen;
      aff.bootRouted = true;
      if (isPartner() && !SCREEN_IDS.has(state.screen) && !['change-password', 'unauthorized'].includes(state.screen) && !state.authUser.must_change_password) {
        state.screen = 'partner-dashboard';
        window.history.replaceState({}, '', routePaths['partner-dashboard']);
      }
      if (SCREEN_IDS.has(state.screen)) window.setTimeout(() => loadForScreen(state.screen), 0);
    }
    const result = baseRender();
    // Keep the open screen visible in a long sidebar.
    const active = document.querySelector('.sidebar .nav-item.active');
    if (active && SCREEN_IDS.has(state.screen)) active.scrollIntoView({ block: 'nearest' });
    return result;
  };

  if (typeof screenLabel === 'function') {
    const baseScreenLabel = screenLabel;
    window.screenLabel = screenLabel = function screenLabelWithAffiliates(screen) { const meta = screenMeta(screen); return meta ? meta[2] : baseScreenLabel(screen); };
  }

  // Partner accounts never load CRM sales data (dashboard, follow-ups, ...);
  // the API would refuse it anyway.
  ['loadDashboard', 'loadFollowups', 'loadLeads', 'loadCustomers', 'loadTasks', 'loadReports', 'loadUsers', 'loadGoals'].forEach(name => {
    const original = window[name];
    if (typeof original !== 'function') return;
    window[name] = function partnerSafeLoader(...args) { return isPartner() ? Promise.resolve() : original.apply(this, args); };
  });

  // Partner accounts have no CRM sidebar counters.
  const baseRefreshCounts = refreshSidebarCounts;
  window.refreshSidebarCounts = refreshSidebarCounts = function refreshCountsUnlessPartner(...args) { return isPartner() ? Promise.resolve() : baseRefreshCounts(...args); };

  function goTo(screen) {
    state.mobileSidebarOpen = false; state.drawer = null; aff.form = null; aff.formError = '';
    if (routePaths[screen]) window.history.pushState({}, '', routePaths[screen]);
    state.screen = canAccess(screen) ? screen : 'unauthorized';
    render();
  }
  const baseNavigate = navigate;
  window.navigate = navigate = function navigateWithAffiliates(screen) { return SCREEN_IDS.has(screen) ? goTo(screen) : baseNavigate(screen); };
  window.addEventListener('popstate', () => { const screen = screenForPath[window.location.pathname]; if (SCREEN_IDS.has(screen) && state.authUser) { state.screen = screen; render(); } });

  // ------------------------------------------------------------- events
  document.addEventListener('click', event => {
    const target = event.target.closest?.('[data-screen],[data-nav-group],[data-aff-open],[data-aff-form],[data-aff-close],[data-aff-reload],[data-aff-filter],[data-aff-rebate]');
    if (!target) return;
    if (target.dataset.navGroup) {
      event.preventDefault(); event.stopImmediatePropagation();
      const label = target.dataset.navGroup;
      const section = target.closest('.nav-group');
      const opening = section.classList.contains('is-collapsed');
      section.classList.toggle('is-collapsed', !opening);
      target.setAttribute('aria-expanded', String(opening));
      section.querySelector('.nav-group-items').hidden = !opening;
      if (opening) collapsed.delete(label); else collapsed.add(label);
      localStorage.setItem('aureum.nav.collapsed', JSON.stringify([...collapsed]));
      return;
    }
    if (target.dataset.screen !== undefined) {
      if (!SCREEN_IDS.has(target.dataset.screen)) return;
      event.preventDefault(); event.stopImmediatePropagation(); goTo(target.dataset.screen); return;
    }
    event.preventDefault();
    if (target.dataset.affOpen) { selectPartner(target.dataset.affOpen); goTo('partner-dashboard'); return; }
    if (target.dataset.affForm) { aff.form = target.dataset.affForm; aff.formError = ''; render(); window.setTimeout(() => document.querySelector('.aff-drawer input, .aff-drawer select')?.focus(), 0); return; }
    if (target.dataset.affClose !== undefined) { aff.form = null; aff.formError = ''; render(); return; }
    if (target.dataset.affReload !== undefined) { aff.error = ''; loadForScreen(state.screen, true); return; }
    if (target.dataset.affFilter !== undefined) { aff.filter = target.dataset.affFilter; render(); return; }
    if (target.dataset.affRebate) { patchRecord('deals', target.dataset.affRebate, { rebate_status: target.dataset.affRebateTo }, `Rebate marked ${target.dataset.affRebateTo.toLowerCase()}`); }
  }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && aff.form && SCREEN_IDS.has(state.screen)) { aff.form = null; render(); } });
  document.addEventListener('submit', event => {
    const form = event.target.closest?.('[data-aff-submit]');
    if (!form) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!aff.saving) submitForm(form.dataset.affSubmit, form);
  }, true);
  document.addEventListener('change', event => {
    const el = event.target;
    if (el.matches?.('[data-aff-select-partner]')) { selectPartner(el.value); render(); return; }
    if (el.matches?.('[data-aff-stage]')) { patchRecord('deals', el.dataset.affStage, { stage: el.value }, `Deal moved to ${el.value}`); return; }
    if (el.matches?.('[data-aff-lead-status]')) { patchRecord('leads', el.dataset.affLeadStatus, { status: el.value }, 'Lead status updated'); return; }
    if (el.matches?.('[data-aff-visit-status]')) { patchRecord('visits', el.dataset.affVisitStatus, { status: el.value }, 'Visit updated'); }
  }, true);
  let searchTimer = null;
  document.addEventListener('input', event => {
    if (!event.target.matches?.('[data-aff-search]')) return;
    aff.query = event.target.value;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { const position = event.target.selectionStart; render(); const field = document.querySelector('[data-aff-search]'); if (field) { field.focus(); field.setSelectionRange(position, position); } }, 200);
  }, true);
  // Kanban drag & drop (Aureum staff only; partners see a read-only board).
  document.addEventListener('dragstart', event => { const card = event.target.closest?.('[data-aff-drag]'); if (card) { event.dataTransfer.setData('text/plain', card.dataset.affDrag); card.classList.add('is-dragging'); } });
  document.addEventListener('dragover', event => { const column = event.target.closest?.('[data-aff-drop]'); if (column && isAdmin()) { event.preventDefault(); column.classList.add('is-over'); } });
  document.addEventListener('dragleave', event => { event.target.closest?.('[data-aff-drop]')?.classList.remove('is-over'); });
  document.addEventListener('drop', event => {
    const column = event.target.closest?.('[data-aff-drop]');
    if (!column || !isAdmin()) return;
    event.preventDefault();
    const id = event.dataTransfer.getData('text/plain');
    const deal = (aff.records.deals || []).find(item => item.id === id);
    if (deal && deal.stage !== column.dataset.affDrop) patchRecord('deals', id, { stage: column.dataset.affDrop }, `Deal moved to ${column.dataset.affDrop}`);
    else column.classList.remove('is-over');
  });

  if (state.authUser && state.ready) render();
})();
