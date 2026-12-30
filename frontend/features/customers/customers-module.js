(function initializeAureumCustomersModule() {
  const options = window.AureumCustomerConstants || {};
  const defaultStatuses = options.statuses || ["New","Contacted","Qualified","Hot","Warm","Cold","Follow-up","Visit Scheduled","Visit Completed","Meeting Scheduled","Negotiation","Booking","Closed Won","No Response","Not Interested","Invalid"];
  const sources = options.sources || ['Website', 'WhatsApp', 'Facebook', 'Sales Partner', 'Walk-in', 'Referral', 'Manual Entry'];
  const interests = options.interests || ['1 Bed Apartment', '2 Bed Apartment', 'Commercial Shop', 'Corporate Office', 'Food Court Space'];
  const propertyTypes = options.propertyTypes || ['Studio', '1 Bed Apartment', '2 Bed Apartment', 'Commercial', 'Office', 'Food Court Space', 'Other'];
  const tagOptions = options.tags || ["New","Contacted","Qualified","Hot","Warm","Cold","Follow-up","Visit Scheduled","Visit Completed","Meeting Scheduled","Negotiation","Booking","Closed Won","No Response","Not Interested","Invalid"];
  const temperatures = [['very_hot', 'Very Hot'], ['hot', 'Hot'], ['moderate', 'Moderate'], ['cold', 'Cold'], ['very_cold', 'Very Cold']];
  // Share the Task Centre's recorded task vocabulary with the lead registry.
  const recentTaskGroups = (window.AureumFollowUpNoteUI?.workflowGroups?.('recent') || []).map(group => ({
    type: group.key, label: group.label,
    subtypes: group.key === 'Closed Won' ? [] : group.choices.map(choice => choice.subtype).filter(Boolean)
  }));
  function recentTaskSelection(filters = {}) {
    const group = recentTaskGroups.find(item => item.type === filters.recentTaskType);
    return {
      recentTaskType: group?.type || '',
      recentTaskSubtype: group?.subtypes.includes(filters.recentTaskSubtype) ? filters.recentTaskSubtype : ''
    };
  }
  const userNames = { usr_001: 'Mian Waqas Ashraf', usr_002: 'Sales Manager', usr_003: 'Ali Raza' };
  const defaultCustomerFilters = () => ({ search: '', status: '', quickFilter: '', temperature: '', recentTaskType: '', recentTaskSubtype: '', source: '', city: '', clientType: '', interestedIn: '', agentId: '', dateRange: 'all', startDate: '', endDate: '' });
  state.customerModule = state.customerModule || { tab: 'overview', editing: false, filters: defaultCustomerFilters() };
  state.customerModule.filters = { ...defaultCustomerFilters(), ...(state.customerModule.filters || {}) };
  delete state.customerModule.filters.priority; // The stored record field remains; the retired registry filter does not.
  Object.assign(state.customerModule.filters, recentTaskSelection(state.customerModule.filters));
  state.customerModule.editing = Boolean(state.customerModule.editing);
  state.customerModule.pagination = { page: 1, pageSize: 25, ...(state.customerModule.pagination || {}) };
  const statuses = Array.isArray(state.customerModule.statuses) && state.customerModule.statuses.length ? state.customerModule.statuses : defaultStatuses;
  if (!state.customerModule.statusesLoaded && typeof apiFetch === 'function') {
    state.customerModule.statusesLoaded = true;
    apiFetch('/api/settings/customer-statuses').then(result => {
      const configured = (result.data || []).filter(item => item.is_active !== false).map(item => String(item.name || '').trim()).filter(name => defaultStatuses.includes(name));
      // Keep the shared CRM vocabulary atomic. An older database may still
      // return a partial/retired configuration while migration 011 is pending;
      // that must not shrink the customer portal's status list.
      if (configured.length === defaultStatuses.length && new Set(configured).size === defaultStatuses.length) { state.customerModule.statuses = defaultStatuses; render(); }
    }).catch(() => { /* static defaults keep customer status editing available if settings are unavailable */ });
  }

  const escape = value => window.AureumUI?.escape ? window.AureumUI.escape(String(value ?? '')) : String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

  // One query contract for paginated registry and existing full scoped export.
  function buildCustomerFilterQuery(filters = {}, paging = null) {
    syncCustomerAgentFilterScope();
    const query = new URLSearchParams();
    const fields = { search: 'q', status: 'status', temperature: 'temperature', source: 'source', city: 'city', clientType: 'clientType', interestedIn: 'interest', agentId: 'agentId' };
    for (const [fieldName, queryKey] of Object.entries(fields)) {
      if (fieldName === 'agentId' && state.role === 'SALES_AGENT') continue;
      if (fieldName === 'temperature' && !temperatures.some(([value]) => value === filters.temperature)) continue;
      if (filters[fieldName]) query.set(queryKey, String(filters[fieldName]));
    }
    if (['needsAction', 'active', 'followUps'].includes(filters.quickFilter)) query.set('quickFilter', filters.quickFilter);
    const task = recentTaskSelection(filters);
    if (task.recentTaskType) query.set('recentTaskType', task.recentTaskType);
    if (task.recentTaskSubtype) query.set('recentTaskSubtype', task.recentTaskSubtype);
    const date = window.AureumDateFilter?.query(filters.dateRange || 'all', filters.startDate || '', filters.endDate || '');
    if (date) { query.set('dateFrom', date.start); query.set('dateTo', date.end); }
    if (paging) { query.set('page', String(paging.page)); query.set('pageSize', String(paging.pageSize)); }
    return query;
  }
  window.AureumCustomerFilters = { buildQuery: buildCustomerFilterQuery };

  // Store only the boolean disclosure preference, never contact data or filters.
  function customerPreferenceScope() {
    const user = state.authUser;
    const id = user?.id || user?.db_id;
    return id ? JSON.stringify([user.workspace_id || user.workspaceId || '', id, user.role || state.role || '']) : '';
  }
  function customerAdvancedOpen() {
    const scope = customerPreferenceScope();
    if (state.customerModule.advancedScope !== scope) {
      const key = scope ? `aureum.registry.clients.advanced:${scope}` : '';
      state.customerModule.advancedScope = scope;
      state.customerModule.advancedOpen = false;
      try { if (key) state.customerModule.advancedOpen = window.sessionStorage?.getItem(key) === 'true'; } catch { /* storage may be unavailable */ }
    }
    return Boolean(state.customerModule.advancedOpen);
  }
  function toggleCustomerAdvanced(trigger) {
    const open = !customerAdvancedOpen();
    state.customerModule.advancedOpen = open;
    const scope = customerPreferenceScope();
    try { if (scope) window.sessionStorage?.setItem(`aureum.registry.clients.advanced:${scope}`, String(open)); } catch { /* preference remains in memory */ }
    trigger.setAttribute('aria-expanded', String(open));
    const panel = document.getElementById?.('customer-advanced-filters');
    if (panel) panel.hidden = !open;
  }
  function currentCustomerDateDraft() {
    const draft = state.customerModule.dateDraft;
    return draft?.scope === customerPreferenceScope() ? draft : null;
  }
  function ensureCustomerDateDraft() {
    const existing = currentCustomerDateDraft();
    if (existing) return existing;
    const filters = state.customerModule.filters;
    const committed = filters.dateRange === 'custom';
    return (state.customerModule.dateDraft = { scope: customerPreferenceScope(), dateRange: 'custom', startDate: committed ? filters.startDate || '' : '', endDate: committed ? filters.endDate || '' : '' });
  }
  const field = (item, key, fallback = '—') => item && item[key] !== undefined && item[key] !== null && item[key] !== '' ? item[key] : fallback;
  const title = value => String(value || '').replace(/_/g, ' ').replace(/\b\w/g, char => char.toUpperCase());
  const canonicalInterest = value => ({ 'Commercial Shop': 'Commercial', 'Corporate Office': 'Office' }[String(value || '').trim()] || String(value || '').trim());
  const customerName = customer => field(customer, 'full_name', field(customer, 'fullName', 'Client'));
  const customerStatus = customer => field(customer, 'customer_status', field(customer, 'status', 'New'));
  const customerSource = customer => field(customer, 'lead_source', field(customer, 'source', 'Manual Entry'));
  const customerInterest = customer => field(customer, 'interested_in', field(customer, 'interest'));
  const customerAgentId = customer => String(customer?.assigned_agent_id || customer?.assignedAgentId || customer?.agent_id || customer?.agentId || '');
  const customerAgent = customer => field(customer, 'assigned_agent', field(customer, 'agent', 'Unassigned'));
  const customerClientType = customer => String(customer?.client_type || window.AureumClientType?.clientTypeForPhone?.(customer?.phone || customer?.whatsapp_number) || 'unknown').toLowerCase();
  const hasScheduledFollowUp = customer => { const value = customer?.next_follow_up_at ?? customer?.next; return Boolean(value && !['Not scheduled', '—'].includes(String(value))); };
  const initials = customer => field(customer, 'initials', String(customerName(customer)).split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase());
  const currentCustomer = () => state.customerDetail?.data || null;
  const statusBadge = status => typeof badge === 'function' ? badge(status) : `<span class="badge badge-neutral">${escape(status)}</span>`;
  const customerContactMarkup = customer => {
    const privacy = window.AureumContactPrivacy;
    if (!privacy) return '<span class="contact-private contact-private-empty">Number hidden</span>';
    return privacy.renderList([
      { label: 'Phone', value: customer?.phone },
      { label: 'WhatsApp', value: customer?.whatsapp_number }
    ], { ...privacy.permissions(customer), emptyLabel: 'Not available' });
  };
  const selectOptions = (items, selected = '', placeholder = '') => {
    if (selected === '—') selected = '';
    const choices = selected && !items.some(item => String(item) === String(selected)) ? [...items, selected] : items;
    return `${placeholder ? `<option value="">${escape(placeholder)}</option>` : ''}${choices.map(item => `<option value="${escape(item)}" ${String(item) === String(selected) ? 'selected' : ''}>${escape(item)}</option>`).join('')}`;
  };
  const normalizeTags = value => [...new Set((Array.isArray(value) ? value : value ? String(value).split(/[|;]/) : []).map(tag => { const text = String(tag || '').trim(); const canonical = window.AureumCRMStatusTags?.legacy?.[text] || text; return tagOptions.includes(canonical) ? canonical : ''; }).filter(Boolean))];
  // System-managed New remains a visible tag, not an editable Client tag.
  const isNewTag = tag => ['new', 'active'].includes(String(tag || '').trim().toLowerCase());
  const editableTagOptions = tagOptions.filter(tag => !isNewTag(tag));
  const normalizeEditableTags = value => normalizeTags(value).filter(tag => !isNewTag(tag));
  const editableCurrentStatus = customer => customer?.is_new === false && isNewTag(customerStatus(customer)) ? 'Contacted' : customerStatus(customer);
  const editableStatuses = customer => statuses.filter(status => !isNewTag(status) || isNewTag(editableCurrentStatus(customer)));
  const multiTagOptions = selected => editableTagOptions.map(tag => `<option value="${escape(tag)}" ${normalizeTags(selected).some(item => item.toLowerCase() === String(tag).toLowerCase()) ? 'selected' : ''}>${escape(tag)}</option>`).join('');
  const multiTagField = (selected = '') => `<select name="tags" class="tag-multi-select" multiple size="4" aria-describedby="customer-tags-help">${multiTagOptions(selected)}</select><small id="customer-tags-help" class="form-hint">Select one or more tags. New is managed automatically.</small>`;
  const tags = customer => { const saved = Array.isArray(customer?.tags) ? customer.tags : []; const visible = typeof customer?.is_new === 'boolean' ? [...(customer.is_new ? ['New'] : []), ...saved.filter(tag => !isNewTag(tag))] : saved; return visible.filter(tag => tagOptions.includes(tag)).map(tag => `<span class="customer-tag">${escape(tag)}</span>`).join('') || '<span class="person-meta">No tags</span>'; };

  function normalizeCustomer(customer) {
    if (!customer) return customer;
    return { ...customer, status: customer.status || customer.customer_status, source: customer.source || customer.lead_source, interest: customer.interest || customer.interested_in, agent: customer.agent || customer.assigned_agent, next: customer.next || customer.next_follow_up_at, last_activity: customer.last_activity_description || customer.last_activity || '', last_activity_at:customer.last_activity_at };
  }

  function customerMetaAttribution(customer) {
    return customer?.meta_attribution && typeof customer.meta_attribution === 'object' ? customer.meta_attribution : null;
  }

  function customerAttributionValue(customer, meta, ...keys) {
    for (const source of [customer, meta]) {
      for (const key of keys) {
        const value = source?.[key];
        if (value !== undefined && value !== null && String(value).trim() !== '') return value;
      }
    }
    return '';
  }

  function formatCustomerAttributionDate(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return raw;
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).formatToParts(date);
    const part = type => parts.find(item => item.type === type)?.value || '';
    return `${part('day')} ${part('month')} ${part('year')}, ${part('hour')}:${part('minute')} ${part('dayPeriod').toUpperCase()} PKT`;
  }

  function customerMetaAttributionView(customer) {
    const meta = customerMetaAttribution(customer);
    if (!meta) return '';
    const raw = customer?.meta_raw_payload && typeof customer.meta_raw_payload === 'object' ? customer.meta_raw_payload : null;
    const item = (label, value) => value !== undefined && value !== null && String(value).trim() !== '' ? detailItem(label, value) : '';
    const mainItems = [
      item('Lead source', customerAttributionValue(customer, meta, 'lead_source', 'source_label', 'source', 'platform')),
      item('Lead origin', customer.lead_origin_label || (customer.lead_origin === 'meta' || meta.source || meta.platform ? 'Meta Lead Ads' : 'Manual / CRM')),
      item('Source channel', customerAttributionValue(customer, meta, 'source_channel', 'sourceChannel')),
      item('Campaign', customerAttributionValue(customer, meta, 'campaign_name', 'campaignName')),
      item('Campaign ID', customerAttributionValue(customer, meta, 'campaign_id', 'campaignId')),
      item('Ad set', customerAttributionValue(customer, meta, 'adset_name', 'ad_set_name', 'adsetName')),
      item('Ad set ID', customerAttributionValue(customer, meta, 'adset_id', 'ad_set_id', 'adsetId')),
      item('Form', customerAttributionValue(customer, meta, 'form_name', 'formName')),
      item('Ad', customerAttributionValue(customer, meta, 'ad_name', 'adName')),
      item('Meta Lead ID', customerAttributionValue(customer, meta, 'external_lead_id', 'meta_lead_id', 'metaLeadId')),
      item('Submitted at', formatCustomerAttributionDate(customerAttributionValue(customer, meta, 'submitted_at', 'submittedAt', 'received_at', 'receivedAt', 'lead_received_at', 'created_time', 'created_at')))
    ].join('');
    const technicalItems = [
      item('Form ID', customerAttributionValue(customer, meta, 'form_id', 'formId')),
      item('Ad ID', customerAttributionValue(customer, meta, 'ad_id', 'adId')),
      item('Platform', customerAttributionValue(customer, meta, 'platform')),
      item('Page ID', customerAttributionValue(customer, meta, 'page_id', 'pageId')),
      item('Received via', customerAttributionValue(customer, meta, 'ingested_via', 'received_via')),
      item('Match method', customerAttributionValue(customer, meta, 'match_method', 'matchMethod')),
      item('Reconciliation', customerAttributionValue(customer, meta, 'reconciliation_status', 'reconciliationStatus'))
    ].join('');
    const hasRawPayload = Boolean(raw && Object.keys(raw).length);
    const technicalDetails = technicalItems || hasRawPayload ? `<details class="meta-technical-details"><summary>Technical details</summary>${technicalItems ? `<div class="detail-grid">${technicalItems}</div>` : ''}${hasRawPayload ? `<details class="meta-raw-payload"><summary>View original Meta payload</summary><pre>${escape(JSON.stringify(raw, null, 2))}</pre></details>` : ''}</details>` : '';
    return `<div class="drawer-section meta-attribution-section"><div class="drawer-section-label">Attribution</div><div class="detail-grid">${mainItems}</div>${technicalDetails}</div>`;
  }

  function visibleCustomers() {
    // Server-filtered pages also match stored notes, activity and extra numbers;
    // a second page-local filter would lose valid matches and contradict totals.
    return (state.customers?.items || []).map(normalizeCustomer);
  }

  function summaryCard(label, value, detail, tone = '', filter = '') {
    const selected = (state.customerModule.filters.quickFilter || '') === filter;
    const busy = Boolean(state.customers?.loading || state.customerModule.searchPending);
    return `<button type="button" class="card customer-summary-card customer-quick-card ${selected ? 'is-selected' : ''}" data-customer-quick-filter="${filter}" aria-pressed="${selected}" ${busy ? 'disabled' : ''}><span class="kpi-label">${escape(label)}</span><span class="kpi-value">${escape(busy ? '—' : value ?? '—')}</span><span class="customer-summary-detail ${tone ? `is-${tone}` : ''}">${escape(detail)}</span></button>`;
  }

  function customerStatusTabs() {
    const active = state.customerModule.filters?.status || '';
    const tabs = [['All Clients', ''], ...statuses.map(status => [status, status])];
    return `<div class="customer-status-tabs-wrap"><button type="button" class="customer-status-scroll" data-customer-status-scroll="left" aria-label="Scroll statuses left">‹</button><div class="customer-status-tabs" role="tablist" aria-label="Filter Clients by lifecycle status">${tabs.map(([label, value]) => `<button type="button" class="customer-status-tab ${active === value ? 'active' : ''}" data-customer-module-tab="${escape(value)}" role="tab" aria-selected="${active === value}" aria-controls="customer-registry-results" tabindex="${active === value ? '0' : '-1'}">${escape(label)}</button>`).join('')}</div><button type="button" class="customer-status-scroll" data-customer-status-scroll="right" aria-label="Scroll statuses right">›</button></div>`;
  }

  function syncCustomerStatusScroll(tabs) {
    if (!tabs) return;
    const wrapper = tabs.closest('.customer-status-tabs-wrap');
    const max = Math.max(0, tabs.scrollWidth - tabs.clientWidth);
    const left = wrapper?.querySelector('[data-customer-status-scroll="left"]');
    const right = wrapper?.querySelector('[data-customer-status-scroll="right"]');
    if (left) left.disabled = tabs.scrollLeft <= 1;
    if (right) right.disabled = tabs.scrollLeft >= max - 1;
  }
  function keepCustomerTabVisible(tabs, tab) {
    if (!tab || !tabs) return;
    const bounds = tabs.getBoundingClientRect(), item = tab.getBoundingClientRect();
    if (item.left < bounds.left) tabs.scrollLeft -= bounds.left - item.left;
    if (item.right > bounds.right) tabs.scrollLeft += item.right - bounds.right;
    syncCustomerStatusScroll(tabs);
  }
  function restoreCustomerStatusTabView() {
    window.requestAnimationFrame?.(() => {
      const tabs = document.querySelector('.customer-status-tabs');
      if (!tabs) return;
      tabs.scrollLeft = state.customerModule.statusTabsScrollLeft || 0;
      keepCustomerTabVisible(tabs, tabs.querySelector('[aria-selected="true"]'));
    });
  }
  function activateCustomerStatus(tab) {
    const selected = tab.dataset.customerModuleTab || '';
    if (selected && !statuses.includes(selected)) return;
    if (state.customerModule.filters.status === selected) return;
    state.customerModule.filters.status = selected;
    state.customerModule.pagination.page = 1;
    refreshCustomers().then(() => {
      if (state.customerModule.filters.status !== selected) return;
      const focused = document.activeElement;
      // A user who moved to another live control during a request keeps focus.
      if (!focused || focused === document.body || focused.matches?.('[data-customer-module-tab]')) document.querySelector('.customer-status-tabs [aria-selected="true"]')?.focus({ preventScroll: true });
    });
  }

  function syncCustomerAgentFilterScope() {
    const scope = JSON.stringify([customerPreferenceScope(), state.role || '']);
    if (state.customerModule.agentOptionsScope !== scope) {
      // A selection or cached owner label from another account/role must not
      // become part of the new account's filter or option list.
      if (state.customerModule.agentOptionsScope !== undefined) state.customerModule.filters.agentId = '';
      state.customerModule.agentOptionsScope = scope;
      state.customerModule.agentOptions = new Map();
    }
    if (state.role === 'SALES_AGENT') {
      state.customerModule.filters.agentId = '';
      state.customerModule.agentOptions.clear();
    }
  }

  function customerAgentFilterOptions(all) {
    syncCustomerAgentFilterScope();
    // The personal portal has the same filter position, but ownership is fixed by
    // the authenticated account. Never render other owners or send an agent ID.
    if (state.role === 'SALES_AGENT') return '<select class="select" data-customer-module-agent aria-label="Filter by assigned agent" disabled><option value="">My assigned records</option></select>';
    const selected = String(state.customerModule.filters?.agentId || '');
    let map = state.customerModule.agentOptions || (state.customerModule.agentOptions = new Map());
    const previousSelectedName = map.get(selected);
    const facets = state.customers?.meta?.facets?.agents;
    if (Array.isArray(facets)) {
      // The server facet covers all authorized Client owners, independently
      // of page and selected filters; an empty facet is authoritative too.
      map = new Map(facets.filter(agent => agent?.id).map(agent => [String(agent.id), String(agent.name || 'Assigned agent')]));
      state.customerModule.agentOptions = map;
    } else {
      // Older servers expose only the page; keep useful owners seen so far.
      for (const customer of all) {
        const id = customerAgentId(customer);
        map.set(id || '__unassigned__', id ? customerAgent(customer) : 'Unassigned');
      }
    }
    if (selected && !map.has(selected)) map.set(selected, previousSelectedName || (selected === '__unassigned__' ? 'Unassigned' : 'Selected agent'));
    const records = [...map.entries()].sort((left, right) => String(left[1]).localeCompare(String(right[1])));
    return `<select class="select" data-customer-module-agent aria-label="Filter by assigned agent"><option value="">All agents</option>${records.map(([id, name]) => `<option value="${escape(id)}" ${selected === id ? 'selected' : ''}>${escape(name)}</option>`).join('')}</select>`;
  }

  function customerFilterChips() {
    const filters = state.customerModule.filters || {};
    const values = [];
    const add = (name, label, display = filters[name], advanced = false) => {
      if (filters[name]) values.push({ name, label: `${label}: ${display}`, advanced });
    };
    if (filters.quickFilter) add('quickFilter', 'Quick filter', ({ needsAction: 'Needs First Action', active: 'Active Clients', followUps: 'Scheduled Follow-ups' })[filters.quickFilter]);
    add('search', 'Search');
    add('status', 'Status');
    const temperatureLabel = temperatures.find(([value]) => value === filters.temperature)?.[1];
    if (temperatureLabel) add('temperature', 'Temperature', temperatureLabel);
    const task = recentTaskSelection(filters);
    if (task.recentTaskType) add('recentTaskType', 'Main task', recentTaskGroups.find(group => group.type === task.recentTaskType)?.label || task.recentTaskType);
    if (task.recentTaskSubtype) add('recentTaskSubtype', 'Sub-task', task.recentTaskSubtype);
    if (state.role !== 'SALES_AGENT') add('agentId', 'Agent', state.customerModule.agentOptions?.get(filters.agentId) || 'Selected agent');
    add('source', 'Source', filters.source, true);
    add('city', 'City', filters.city, true);
    add('clientType', 'Client type', ({ local: 'Local', international: 'International', unknown: 'Unknown' })[filters.clientType] || filters.clientType, true);
    add('interestedIn', 'Interest', filters.interestedIn, true);
    const dates = window.AureumDateFilter?.query(filters.dateRange || 'all', filters.startDate || '', filters.endDate || '');
    if (dates) {
      const dateLabel = filters.dateRange === 'custom' ? `${dates.start} – ${dates.end}` : window.AureumDateFilter?.options?.find(([value]) => value === filters.dateRange)?.[1] || `${dates.start} – ${dates.end}`;
      values.push({ name: 'dateRange', label: `Date: ${dateLabel}`, advanced: true });
    }
    return values;
  }

  function customerFilterPanel(cityOptions, clientTypeOptions, agentFilter, dateFilter) {
    const filters = state.customerModule.filters || {};
    const expanded = customerAdvancedOpen();
    const chips = customerFilterChips();
    const advancedCount = chips.filter(chip => chip.advanced).length;
    const temperature = temperatures.some(([value]) => value === filters.temperature) ? filters.temperature : '';
    const temperatureChips = [['', 'All temperatures'], ...temperatures].map(([value, label]) =>
      `<button type="button" class="followup-choice-chip${value ? ` temperature-${value.replace(/_/g, '-')}` : ''}${temperature === value ? ' is-selected' : ''}" data-customer-module-temperature-chip="${value}" aria-pressed="${temperature === value}">${label}</button>`
    ).join('');
    const task = recentTaskSelection(filters);
    const taskSubtypes = recentTaskGroups.find(group => group.type === task.recentTaskType)?.subtypes || [];
    const pairedOptions = (choices, selected, placeholder) => `<option value="">${escape(placeholder)}</option>${choices.map(([value, label]) => `<option value="${escape(value)}" ${selected === value ? 'selected' : ''}>${escape(label)}</option>`).join('')}`;
    const taskFilters = `<div class="lead-workflow-filters">
      <div class="lead-temperature-filter"><span class="lead-workflow-label">Lead temperature</span><div class="followup-choice-chips" role="group" aria-label="Filter by lead temperature">${temperatureChips}</div></div>
      <label class="lead-task-filter"><span class="lead-workflow-label">Main task (recent)</span><select class="select" data-customer-module-recent-task-type aria-label="Filter by recent main task">${pairedOptions(recentTaskGroups.map(group => [group.type, group.label]), task.recentTaskType, 'All tasks')}</select></label>
      <label class="lead-task-filter"><span class="lead-workflow-label">Sub-task</span><select class="select" data-customer-module-recent-task-subtype aria-label="Filter by recent sub-task" ${taskSubtypes.length ? '' : 'disabled'}>${pairedOptions(taskSubtypes.map(subtype => [subtype, subtype]), task.recentTaskSubtype, taskSubtypes.length ? 'All sub-tasks' : task.recentTaskType ? 'No sub-task' : 'Choose main task first')}</select></label>
    </div>`;
    return `<div class="customer-filter-bar registry-filter-panel"><div class="registry-filter-primary"><label class="customer-search-field"><span aria-hidden="true">⌕</span><input data-customer-module-search value="${escape(filters.search || '')}" placeholder="Search name, phone, WhatsApp, email." aria-label="Search clients" /></label>${agentFilter}<div class="registry-filter-actions"><button type="button" class="btn btn-secondary btn-sm registry-filter-toggle" data-customer-module-advanced-toggle aria-expanded="${expanded}" aria-controls="customer-advanced-filters">Advanced filters${advancedCount ? ` <span class="registry-filter-count">${advancedCount}</span>` : ''}</button><button type="button" class="btn btn-secondary btn-sm registry-filter-clear" data-customer-module-reset>Clear filters</button></div></div>${taskFilters}<div id="customer-advanced-filters" class="registry-filter-advanced" ${expanded ? '' : 'hidden'}><select class="select" data-customer-module-source aria-label="Filter by source">${selectOptions(sources, filters.source || '', 'All sources')}</select><select class="select" data-customer-module-city aria-label="Filter by city">${selectOptions(cityOptions, filters.city || '', 'All cities')}</select><select class="select" data-customer-module-client-type aria-label="Filter by client type">${clientTypeOptions}</select><select class="select" data-customer-module-interest aria-label="Filter by interest">${selectOptions(interests, filters.interestedIn || '', 'All interests')}</select>${dateFilter}</div><div class="registry-filter-active" ${chips.length ? '' : 'hidden'}><span class="registry-filter-active-label" aria-live="polite">${chips.length} active filter${chips.length === 1 ? '' : 's'}</span>${chips.map(chip => `<button type="button" class="registry-filter-chip" data-customer-module-remove-filter="${chip.name}" aria-label="Remove ${escape(chip.label)} filter">${escape(chip.label)} <span aria-hidden="true">×</span></button>`).join('')}</div></div>`;
  }

  function actionMenu(customer) {
    const id = escape(customer.id);
    return `<details class="customer-action-menu"><summary class="table-action customer-action-trigger" aria-label="Actions for ${escape(customerName(customer))}"><span class="customer-action-label">Actions</span><svg class="customer-action-chevron" aria-hidden="true" focusable="false" width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></summary><div class="customer-action-options"><button type="button" data-customer-module-open="${id}">Open profile</button><button type="button" data-customer-module-action="edit" data-customer-id="${id}">Edit client</button><button type="button" data-customer-module-action="call" data-customer-id="${id}">Call</button><button type="button" data-customer-module-action="whatsapp" data-customer-id="${id}">WhatsApp</button><button type="button" data-customer-module-action="note" data-customer-id="${id}">Add note</button><button type="button" data-customer-module-action="add-task" data-customer-id="${id}">Add task</button><button type="button" data-customer-module-action="task-history" data-customer-id="${id}">Task history</button><button type="button" data-customer-module-action="status" data-customer-id="${id}">Change status</button>${customer.lead_id || customer.leadId ? `<button type="button" data-customer-module-action="lead" data-customer-id="${id}">Open linked lead</button>` : ''}</div></details>`;
  }

  // Native details/summary is usable without the Popover API. Where supported,
  // move only the open options into the browser's top layer so their visibility
  // is not constrained by the scrolling/fixed-width client table.
  function clearCustomerActionPopover(menu) {
    const options = menu.querySelector('.customer-action-options');
    if (!options?.hasAttribute('popover')) return;
    if (options.matches(':popover-open')) options.hidePopover();
    options.removeAttribute('popover');
    for (const prop of ['--customer-actions-x', '--customer-actions-y', '--customer-actions-max-height']) options.style.removeProperty(prop);
  }

  function closeCustomerActionMenu(menu, restoreFocus = false) {
    if (!menu?.open) return;
    clearCustomerActionPopover(menu);
    menu.open = false;
    if (restoreFocus) menu.querySelector('summary')?.focus({ preventScroll: true });
  }

  function closeOtherCustomerActionMenus(currentMenu) {
    document.querySelectorAll?.('.customer-action-menu[open]').forEach(menu => {
      if (menu !== currentMenu) closeCustomerActionMenu(menu);
    });
  }

  function positionCustomerActionPopover(menu) {
    const options = menu.querySelector('.customer-action-options');
    const trigger = menu.querySelector('summary');
    if (!menu.open || !trigger || !options?.hasAttribute('popover') || !options.matches(':popover-open')) return;
    const anchor = trigger.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const inset = 8, gap = 4;
    if (anchor.bottom <= inset || anchor.top >= vh - inset || anchor.right <= inset || anchor.left >= vw - inset) { closeCustomerActionMenu(menu); return; }
    const below = Math.max(0, vh - inset - anchor.bottom - gap);
    const above = Math.max(0, anchor.top - inset - gap);
    const desiredHeight = options.scrollHeight + Math.max(0, options.offsetHeight - options.clientHeight);
    const opensAbove = desiredHeight > below && above > below;
    const room = opensAbove ? above : below;
    options.style.setProperty('--customer-actions-max-height', `${room}px`);
    const width = options.offsetWidth;
    const left = Math.max(inset, Math.min(anchor.right - width, vw - width - inset));
    const top = opensAbove ? anchor.top - gap - options.offsetHeight : anchor.bottom + gap;
    options.style.setProperty('--customer-actions-x', `${left}px`);
    options.style.setProperty('--customer-actions-y', `${Math.max(inset, top)}px`);
  }

  document.addEventListener('toggle', event => {
    const menu = event.target;
    if (!menu.matches?.('.customer-action-menu')) return;
    if (!menu.open) { clearCustomerActionPopover(menu); return; }
    closeOtherCustomerActionMenus(menu);
    const options = menu.querySelector('.customer-action-options');
    if (typeof options?.showPopover !== 'function') return;
    options.setAttribute('popover', 'manual');
    try {
      options.showPopover();
      positionCustomerActionPopover(menu);
    } catch {
      // If unsupported or disconnected during a render, keep native disclosure.
      clearCustomerActionPopover(menu);
    }
  }, true);

  function repositionCustomerActionPopovers() {
    document.querySelectorAll?.('.customer-action-menu[open]').forEach(positionCustomerActionPopover);
  }
  document.addEventListener('scroll', event => {
    if (event.target.matches?.('.customer-status-tabs')) {
      state.customerModule.statusTabsScrollLeft = event.target.scrollLeft;
      syncCustomerStatusScroll(event.target);
    }
    if (!event.target.closest?.('.customer-action-options')) repositionCustomerActionPopovers();
  }, true);
  window.addEventListener?.('resize', repositionCustomerActionPopovers);

  function tableRows(items) {
    if (!state.customers?.loading && !state.customerModule?.searchPending && !state.customers?.error) window.AureumLeadActionCenter?.prepareAnnotations?.('customers', items.map(customer => customer.lead_id || customer.leadId));
    if (!items.length) return `<tr><td colspan="11"><div class="customer-empty-inline"><strong>No clients found.</strong><span>Try clearing a filter or searching another client.</span><button class="btn btn-secondary btn-sm" data-customer-module-reset>Reset filters</button></div></td></tr>`;
    return items.map(customer => `<tr data-customer-module-row="${escape(customer.id)}" tabindex="0" aria-label="Open ${escape(customerName(customer))} profile">
      <td data-label="Client name"><button class="customer-name-button" data-customer-module-open="${escape(customer.id)}">${person(escape(customerName(customer)), escape(initials(customer)))}</button></td>
      <td class="crm-contact-cell" data-label="Phone / WhatsApp">${customerContactMarkup(customer)}</td>
      <td data-label="Email">${escape(field(customer, 'email'))}</td>
      <td data-label="City">${escape(field(customer, 'city'))}</td>
      <td data-label="Interested in">${escape(customerInterest(customer))}</td>
      <td data-label="Budget"><b>${escape(field(customer, 'budget'))}</b></td>
      <td data-label="Assigned agent">${escape(customerAgent(customer))}</td>
      <td data-label="Status / tags">${statusBadge(customerStatus(customer))}<div class="customer-tags">${tags(customer)}</div>${!state.customers?.loading && !state.customerModule?.searchPending && !state.customers?.error ? window.AureumLeadActionCenter?.annotation?.(customer.lead_id || customer.leadId) || '' : ''}</td>
      <td data-label="Last activity">${window.AureumFollowUpNoteUI.activity(customer)}</td>
      <td data-label="Next follow-up">${escape(field(customer, 'next'))}</td>
      <td data-label="Actions">${actionMenu(customer)}</td>
    </tr>`).join('');
  }

  function renderCustomerLoading() { return pageHeader('Client relationships', 'Clients', 'Loading the permitted client registry…') + '<div class="customer-loading-grid"><div class="customer-skeleton"></div><div class="customer-skeleton customer-skeleton-tall"></div></div>'; }
  function renderCustomerError() { return pageHeader('Client relationships', 'Clients', 'The client registry could not load.') + `<div class="card customer-error-state"><div class="access-mark">!</div><h2>Unable to load clients</h2><p>${escape(state.customers?.error || 'Client data is unavailable.')}</p><button class="btn btn-secondary" data-customer-module-reload>Retry</button></div>`; }

  function renderCustomersModule() {
    if (state.customers?.loading && !state.customers.items?.length && !state.customers?.meta) return renderCustomerLoading();
    if (state.customers?.error && !state.customers.items?.length && !state.customers?.meta) return renderCustomerError();
    const all = (state.customers?.items || []).map(normalizeCustomer);
    const items = visibleCustomers();
    const matchingTotal = Number(state.customers?.meta?.total ?? items.length);
    const pending = Boolean(state.customers?.loading || state.customerModule.searchPending);
    const counts = state.customers?.meta?.quickCounts || {};
    const scopeDetail = state.role === 'SALES_AGENT' ? 'Matching assigned records' : ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role) ? 'Matching team records' : 'Matching company records';
    const cityOptions = [...new Set([...(state.customers?.meta?.filters?.cities || []), ...all.map(customer => customer.city), state.customerModule.filters?.city].filter(Boolean))].sort();
    const clientTypeOptions = `<option value="">All client types</option><option value="local" ${state.customerModule.filters?.clientType === 'local' ? 'selected' : ''}>Local</option><option value="international" ${state.customerModule.filters?.clientType === 'international' ? 'selected' : ''}>International</option><option value="unknown" ${state.customerModule.filters?.clientType === 'unknown' ? 'selected' : ''}>Unknown</option>`;
    const agentFilter = customerAgentFilterOptions(all);
    const draft = currentCustomerDateDraft();
    const dateSelection = draft || state.customerModule.filters || {};
    const dateFilter = (window.AureumDateFilter?.render('customers', dateSelection.dateRange || 'all', dateSelection.startDate || '', dateSelection.endDate || '') || '') + (draft ? '<span class="person-meta">Apply the custom dates to update results.</span>' : '');
    const pager = window.AureumPagination?.render(state.customers?.meta || { page: state.customerModule.pagination.page, pageSize: state.customerModule.pagination.pageSize, total: matchingTotal }, 'customers', { busy: pending }) || '';
    restoreCustomerStatusTabView();
    const reconcileAction = state.role === 'SUPER_ADMIN' ? '<button class="btn btn-gold" data-customer-module-reconcile>Reconcile client profiles</button><button class="btn btn-secondary" data-customer-module-cleanup title="Preview eligible unused leads. Target: 912 active leads remaining. Changes require confirmation.">Preview lead cleanup (target: 912)</button>' : '';
    const header = pageHeader('Client relationships', 'Clients', state.role === 'SALES_AGENT' ? 'Work only the client relationships assigned to your advisor account.' : state.role === 'SALES_MANAGER' ? 'Review the team client book, activity, and next commercial action.' : 'Review the complete Aureum client book, activity, and next commercial action.', `${reconcileAction}<button class="btn btn-secondary" data-customer-module-export>Export Clients CSV</button><button class="btn btn-secondary" data-customer-module-reload>Refresh</button><button class="btn btn-secondary" data-screen="${state.role === 'SALES_AGENT' ? 'my-leads' : 'leads'}">Open leads</button>`);
    // Keep the filter bar available while an empty previous page is being replaced. Do not announce stale zero totals.
    const fetchError = pending ? '' : state.customers?.error;
    const scopeBadge = `<span class="badge badge-neutral">${state.role === 'SUPER_ADMIN' ? 'Company scope' : state.role === 'SALES_MANAGER' ? 'Team scope' : 'Assigned only'}</span>`;
    const pendingStatus = pending ? '<div data-customer-filter-loading role="status">Updating client results…</div>' : '';
    const errorStatus = fetchError ? `<div class="customer-error-state" data-customer-filter-error role="status"><p>Could not update results. ${escape(fetchError)}</p><button type="button" class="btn btn-secondary" data-customer-module-reload>Retry</button></div>` : '';
    if (!items.length && (pending || fetchError)) {
      return header + `<section class="card table-card customer-registry-card"><div class="customer-registry-head"><h2>Client registry</h2>${scopeBadge}</div>${customerStatusTabs()}${customerFilterPanel(cityOptions, clientTypeOptions, agentFilter, dateFilter)}${pendingStatus}<div id="customer-registry-results" role="tabpanel" aria-label="Total Clients" aria-busy="${pending}">${pending ? '<div class="customer-loading-grid" aria-hidden="true"><div class="customer-skeleton"></div></div>' : errorStatus}</div></section>`;
    }
    return header + `<section class="grid grid-4 customer-summary-grid" aria-label="Quick client filters">${summaryCard('Needs First Action', counts.needsAction, 'Awaiting activity after assignment', 'warning', 'needsAction')}${summaryCard('Total Clients', counts.all ?? matchingTotal, scopeDetail, '', '')}${summaryCard('Active Clients', counts.active, 'Open client relationships', 'green', 'active')}${summaryCard('Scheduled Follow-ups', counts.followUps, 'With a pending follow-up', 'warm', 'followUps')}</section><section class="card table-card customer-registry-card"><div class="customer-registry-head"><div><h2>Client registry</h2><p>${items.length} records on this page · ${matchingTotal} matching records.</p></div><span class="badge badge-neutral">${state.role === 'SUPER_ADMIN' ? 'Company scope' : state.role === 'SALES_MANAGER' ? 'Team scope' : 'Assigned only'}</span></div>${customerStatusTabs()}${customerFilterPanel(cityOptions, clientTypeOptions, agentFilter, dateFilter)}${pendingStatus}${errorStatus}<div id="customer-registry-results" class="table-wrap customer-table-wrap" role="tabpanel" aria-label="Total Clients" aria-busy="${pending}"><table class="customer-data-table"><thead><tr><th>Client name</th><th>Phone / WhatsApp</th><th>Email</th><th>City</th><th>Interested in</th><th>Budget</th><th>Assigned agent</th><th>Status / tags</th><th>Last activity</th><th>Next follow-up</th><th>Actions</th></tr></thead><tbody>${tableRows(items)}</tbody></table></div>${pager}</section>`;
  }

  function detailItem(label, value) { const normalized = ['Last contacted', 'Next follow-up', 'Created date'].includes(label) ? formatCustomerAttributionDate(value) : value; return `<div><div class="detail-label">${escape(label)}</div><div class="detail-value">${escape(normalized ?? '-')}</div></div>`; }
  function contactDetailItem(customer) { return `<div><div class="detail-label">Phone / WhatsApp</div><div class="detail-value">${customerContactMarkup(customer)}</div></div>`; }
  function editValue(customer, key) { return escape(customer?.[key] ?? ''); }
  function renderCustomerEditForm(customer) {
    const selectedTags = normalizeTags(customer.tags || customer.tag);
    const property = customer.property_type || '';
    const customProperty = property && !propertyTypes.includes(property) ? property : '';
    const otherProperty = property === 'Other' || Boolean(customProperty);
    return `<form id="customer-module-edit-form" class="drawer-section"><div class="drawer-section-label">Edit client profile</div><div class="form-grid"><div class="form-field"><label for="customer-edit-name">Full name *</label><input id="customer-edit-name" name="full_name" required value="${editValue(customer, 'full_name')}" /></div><div class="form-field"><label for="customer-edit-phone">Phone *</label><input id="customer-edit-phone" name="phone" required value="${editValue(customer, 'phone')}" /></div><div class="form-field"><label for="customer-edit-whatsapp">WhatsApp</label><input id="customer-edit-whatsapp" name="whatsapp_number" value="${editValue(customer, 'whatsapp_number')}" /></div><div class="form-field"><label for="customer-edit-email">Email</label><input id="customer-edit-email" name="email" type="email" value="${editValue(customer, 'email')}" /></div><div class="form-field"><label for="customer-edit-city">City</label><input id="customer-edit-city" name="city" value="${editValue(customer, 'city')}" /></div><div class="form-field"><label for="customer-edit-area">Area / locality</label><input id="customer-edit-area" name="area" value="${editValue(customer, 'area')}" /></div><div class="form-field"><label>Preferred contact</label><select name="preferred_contact_method">${selectOptions(['Phone call', 'WhatsApp', 'Email'], customer.preferred_contact_method || 'Phone call')}</select></div><div class="form-field"><label>Interested in</label><select name="interested_in">${selectOptions(interests, customerInterest(customer), 'Choose an interest')}</select></div><div class="form-field"><label>Property type</label><select name="property_type">${selectOptions(propertyTypes, otherProperty ? 'Other' : property, 'Choose a property type')}</select></div><div class="form-field" data-customer-other-property ${otherProperty ? '' : 'hidden'}><label for="customer-property-other">Specify property type *</label><input id="customer-property-other" name="property_type_other" value="${escape(customProperty)}" placeholder="e.g. Penthouse or Warehouse" maxlength="240" ${otherProperty ? 'required' : 'disabled'} /></div><div class="form-field"><label>Budget</label><input name="budget" value="${editValue(customer, 'budget')}" /></div><div class="form-field"><label>Preferred location</label><input name="preferred_location" value="${editValue(customer, 'preferred_location')}" /></div><div class="form-field"><label>Purpose</label><input name="purpose" value="${editValue(customer, 'purpose')}" /></div><div class="form-field"><label>Buying timeline</label><input name="buying_timeline" value="${editValue(customer, 'buying_timeline')}" /></div><div class="form-field"><label>Status tags</label>${multiTagField(selectedTags)}</div></div><div class="drawer-action-row"><button type="button" class="btn btn-secondary" data-customer-module-action="cancel-edit" data-customer-id="${escape(customer.id)}">Cancel</button><button type="submit" class="btn btn-gold">Save client</button></div></form>`;
  }
  function activityList(items) { return items?.length ? items.map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><div class="timeline-title">${escape(title(item.activity_type || item.activityType || 'Activity'))}</div><div class="timeline-copy">${escape(item.description || '')}</div>${item.metadata?.note_edited_at ? `<small>Edited by ${escape(item.metadata.note_edited_by)} · ${escape(window.AureumSavedNotes.time(item.metadata.note_edited_at))}</small>` : ''}<div class="timeline-time">${escape(window.AureumSavedNotes.time(item.created_at || item.createdAt))}</div></div></div>`).join('') : '<div class="empty-state">No activity recorded yet.</div>'; }
  function noteList(items) { return items?.length ? items.map(note=>window.AureumSavedNotes.card(note,'customers',currentCustomer().id)).join('') : '<div class="empty-state">No notes added yet.</div>'; }
  function followUpList(items) { return items?.length ? items.map(item => `<div class="customer-followup-preview"><div><strong>${escape(item.type || item.follow_up_type || item.followUpType || 'Follow-up')}</strong><span>${escape(item.due_date || item.dueDate || 'Not scheduled')}${item.due_time || item.dueTime ? ` · ${escape(item.due_time || item.dueTime)}` : ''}</span></div><div>${statusBadge(item.status || 'Pending')}</div><p>${escape(item.note || item.notes || 'No note added.')}</p></div>`).join('') : '<div class="empty-state">No follow-ups found.</div>'; }

  function renderCustomerDrawerModule() {
    const detail = state.customerDetail;
    if (!detail) return `<div class="drawer-backdrop" data-customer-module-close></div><aside class="drawer customer-detail-drawer"><div class="drawer-header"><div><div class="eyebrow">Client relationship</div><h2>Loading profile…</h2></div><button class="drawer-close" data-customer-module-close aria-label="Close client profile">×</button></div><div class="empty-state">Loading permitted client details…</div></aside>`;
    if (detail.error) return profileErrorDrawer(detail, { kind: 'customer', closeAttr: 'data-customer-module-close' });
    const customer = normalizeCustomer(detail.data);
    const tab = state.customerModule.tab || 'overview';
    const timeline = detail.timeline || detail.activity || [];
    const notes = detail.notes || [];
    const followUps = detail.followUps || detail.follow_ups || [];
    const statusEditor = ['SUPER_ADMIN', 'SALES_MANAGER'].includes(state.role) ? `<form id="customer-module-status-form" class="customer-status-editor"><label for="customer-module-status">Change client status</label><div><select id="customer-module-status" name="status">${selectOptions(editableStatuses(customer), editableCurrentStatus(customer))}</select>${window.AureumFollowUpNoteUI.closureReasonField(customerStatus(customer))}<button class="btn btn-gold btn-sm" type="submit">Save status</button></div>${window.AureumFollowUpNoteUI.closureReasonHintField(customerStatus(customer))}</form>` : '';
    const overview = `<div class="drawer-section"><div class="drawer-section-label">Contact information</div><div class="detail-grid">${detailItem('Full name', customerName(customer))}${contactDetailItem(customer)}${detailItem('Email', customer.email)}${detailItem('City / area', `${field(customer, 'city')} · ${field(customer, 'area')}`)}${detailItem('Preferred contact', customer.preferred_contact_method || 'Phone')}</div></div><div class="drawer-section"><div class="drawer-section-label">Interest information</div><div class="detail-grid">${detailItem('Interested in', customerInterest(customer))}${detailItem('Property type', customer.property_type)}${detailItem('Budget', customer.budget)}${detailItem('Preferred location', customer.preferred_location)}${detailItem('Purpose', customer.purpose)}${detailItem('Buying timeline', customer.buying_timeline)}</div></div>${customerMetaAttributionView(customer)}<div class="drawer-section"><div class="drawer-section-label">CRM information</div><div class="detail-grid">${detailItem('Client status', customerStatus(customer))}${customer.closure_reason ? detailItem('Closure reason',customer.closure_reason) : ''}${detailItem('Lead source', customerSource(customer))}${detailItem('Assigned agent', customerAgent(customer))}${detailItem('Last contacted', customer.last_contacted_at)}${detailItem('Last activity', customer.last_activity_description || customer.last_activity || 'No activity yet')}${detailItem('Next follow-up', customer.next_follow_up_at)}${detailItem('Created date', customer.created_at)} </div><div class="customer-drawer-tags">${tags(customer)}</div>${statusEditor}</div>`;
    const notesView = `<div class="drawer-section"><form id="customer-module-note-form">${window.AureumFollowUpNoteUI.fields({closed:customerStatus(customer) === 'Not Interested'})}<button class="btn btn-gold btn-sm" type="submit">Save note</button></form></div><div class="customer-note-list">${noteList(notes)}</div>`;
    const followupsView = `<div class="drawer-section"><div class="customer-placeholder"><strong>Follow-up history</strong><p>Review completed and upcoming touchpoints, or schedule the next client commitment.</p><button class="btn btn-gold btn-sm" data-customer-module-action="follow-up" data-customer-id="${escape(customer.id)}">Add task</button></div></div><div class="customer-followup-list">${followUpList(followUps)}</div>`;
    const body = state.customerModule.editing ? renderCustomerEditForm(customer) : tab === 'timeline' ? `<div class="drawer-section customer-activity-timeline">${activityList(timeline)}</div>` : tab === 'notes' ? notesView : tab === 'follow-ups' ? followupsView : overview;
    return `<div class="drawer-backdrop" data-customer-module-close></div><aside class="drawer customer-detail-drawer"><div class="drawer-header"><div><div class="eyebrow">Client relationship</div><h2>${escape(customerName(customer))}</h2><p class="page-subtitle">${statusBadge(customerStatus(customer))} · ${escape(customerAgent(customer))} · ${escape(customerSource(customer))}</p></div><button class="drawer-close" data-customer-module-close aria-label="Close client profile">×</button></div>${state.customerModule.editing ? '' : `<div class="drawer-section customer-quick-actions"><button class="btn btn-gold btn-sm" data-customer-module-action="call" data-customer-id="${escape(customer.id)}">Call</button><button class="btn btn-secondary btn-sm" data-customer-module-action="whatsapp" data-customer-id="${escape(customer.id)}">WhatsApp</button><button class="btn btn-secondary btn-sm" data-customer-module-action="note" data-customer-id="${escape(customer.id)}">Add note</button><button class="btn btn-secondary btn-sm" data-customer-module-action="follow-up" data-customer-id="${escape(customer.id)}">Schedule follow-up</button><button class="btn btn-secondary btn-sm" data-customer-module-action="edit" data-customer-id="${escape(customer.id)}">Edit</button></div><div class="customer-drawer-tabs"><button class="${tab === 'overview' ? 'active' : ''}" data-customer-module-drawer-tab="overview">Overview</button><button class="${tab === 'timeline' ? 'active' : ''}" data-customer-module-drawer-tab="timeline">Timeline <span>${timeline.length}</span></button><button class="${tab === 'notes' ? 'active' : ''}" data-customer-module-drawer-tab="notes">Notes <span>${notes.length}</span></button><button class="${tab === 'follow-ups' ? 'active' : ''}" data-customer-module-drawer-tab="follow-ups">Follow-ups <span>${followUps.length}</span></button></div>`}${body}</aside>`;
  }

  async function refreshCustomers(options = {}) {
    window.clearTimeout?.(window.__aureumCustomerSearchTimer);
    state.customerModule.searchPending = false;
    try { await loadCustomers(true, options); } catch { /* loadCustomers renders its own state */ }
  }
  function reloadFilteredCustomerPage(filterFocus = '', filterFocusFrom = '') {
    state.customerModule.pagination.page = 1;
    return refreshCustomers({ filterFocus, filterFocusFrom });
  }
  async function exportCustomers() {
    try {
      const filters = state.customerModule.filters || {};
      const query = buildCustomerFilterQuery(filters);
      const endpoint = `${state.role === 'SALES_AGENT' ? '/api/customers/my' : '/api/customers'}${query.toString() ? `?${query}` : ''}`;
      const result = await apiFetch(endpoint, { force: true });
      const rows = (result.data || []).map(normalizeCustomer).map(customer => [customerName(customer), customer.phone, customer.whatsapp_number, customer.email, customer.city, customerInterest(customer), customer.budget, customerAgent(customer), customerStatus(customer)]);
      const csv = [['Name', 'Phone', 'WhatsApp', 'Email', 'City', 'Interested In', 'Budget', 'Assigned Agent', 'Status'], ...rows].map(row => row.map(value => { const text = String(value ?? ''); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; }).join(',')).join('\n');
      const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); link.download = 'aureum-clients.csv'; link.click(); URL.revokeObjectURL(link.href); showToast('Client CSV downloaded');
    } catch (error) { showToast(`Unable to export clients: ${error.message}`); }
  }
  async function reconcileCustomerProfiles() {
    try {
      // Saif ur Rahman's account is inactive in production. Do not reactivate
      // an account as a side effect of reconciliation; route only through the
      // currently active approved portals until an administrator reactivates it.
      const agentIdentifiers = ['rana@aureum.com', 'tayyab@aureum.com', 'muhammad.saad@aureum.com'];
      const agentNames = 'Rana Areeb, Tayyab Rubbani, Muhammad Saad';
      const preview = await apiFetch('/api/leads/reconcile-customers', { method: 'POST', body: JSON.stringify({ mode: 'all', dryRun: true, agentIdentifiers }) });
      const data = preview.data || {};
      const eligible = Number(data.eligible || 0);
      const assignmentCount = Array.isArray(data.wouldAssign) ? data.wouldAssign.length : 0;
      if (Array.isArray(data.missingAgents) && data.missingAgents.length) { showToast(`These requested Sales Agent accounts are unavailable: ${data.missingAgents.join(', ')}`); return; }
      if (!eligible) { showToast('No eligible Leads need Client profiles.'); return; }
      if (!window.confirm(`Create or match ${eligible} Client profile${eligible === 1 ? '' : 's'} to the existing Leads? Only ${assignmentCount} currently unassigned Lead${assignmentCount === 1 ? '' : 's'} will be distributed round-robin across these three portals: ${agentNames}. Existing Lead ownership will not change.`)) return;
      const result = await apiFetch('/api/leads/reconcile-customers', { method: 'POST', body: JSON.stringify({ mode: 'all', agentIdentifiers }) });
      const createdCount = Number(result.data?.createdCount || 0);
      const matchedCount = Number(result.data?.matchedCount || 0);
      const assignedCount = Number(result.data?.assigned?.length || 0);
      const alignedCount = Number(result.data?.alignedCount || 0);
      showToast(`${createdCount + matchedCount} Client profile${createdCount + matchedCount === 1 ? '' : 's'} matched to Leads; ${assignedCount} unassigned Lead${assignedCount === 1 ? '' : 's'} routed and ${alignedCount} existing owner link${alignedCount === 1 ? '' : 's'} aligned.`);
      await refreshCustomers();
    } catch (error) { showToast(`Unable to reconcile Client profiles: ${error.message}`); }
  }
  async function cleanupUnusedLeads() {
    try {
      const targetCount = 912;
      const preview = await apiFetch('/api/leads/cleanup-unused', { method: 'POST', body: JSON.stringify({ dryRun: true, targetCount }) });
      const data = preview.data || {};
      const activeCount = Number(data.activeCount || 0);
      const excess = Number(data.excess || 0);
      const count = Number(data.selectedCount || 0);
      if (!excess) { showToast(`The active Lead count is already ${activeCount}, at or below the target of ${targetCount}.`); return; }
      if (!data.canReachTarget || count !== excess) { showToast(`Cleanup stopped: only ${data.eligibleCount || 0} strictly eligible non-Meta Leads were found, but ${excess} are required to reach ${targetCount}.`); return; }
      const sample = (data.candidates || []).slice(0, 8).map(item => item.full_name || item.id).join(', ');
      const approved = window.confirm(`Current active Leads: ${activeCount}. Target: ${targetCount}. Archive exactly ${count} verified duplicate non-Meta Leads? Each selected record is an unassigned New Lead with no Client profile, notes/activity, or follow-up, and matches an older Lead by a strong identity key. All Meta-source, Meta-tagged, and Meta-attributed Leads are protected. Sample: ${sample}.`);
      if (!approved) return;
      const result = await apiFetch('/api/leads/cleanup-unused', { method: 'POST', body: JSON.stringify({ dryRun: false, targetCount, candidateIds: data.selectedCandidateIds || [], expectedActiveCount: activeCount }) });
      if (result.data?.partial || result.data?.targetReached === false) { showToast(`Cleanup stopped after ${result.data?.deletedCount || 0} archive${result.data?.deletedCount === 1 ? '' : 's'}; the target was not reached. Please preview again.`); return; }
      showToast(`${result.data?.deletedCount || 0} unused non-Meta Lead${result.data?.deletedCount === 1 ? '' : 's'} archived. ${result.data?.finalActiveCount || targetCount} active Leads remain; Meta Leads were preserved.`);
      await refreshCustomers();
    } catch (error) { showToast(`Unable to clean unused Leads: ${error.message}`); }
  }
  async function customerAction(action, id) {
    const detailCustomer = currentCustomer();
    const customer = String(detailCustomer?.id || '') === String(id) ? detailCustomer
      : (state.customers?.items || []).find(item => String(item.id) === String(id));
    if (!customer) return;
    if (action === 'call') { window.location.href = `tel:${String(customer.phone || '').replace(/[^+\d]/g, '')}`; return; }
    if (action === 'whatsapp') { const phone = String(customer.whatsapp_number || customer.phone || '').replace(/\D/g, ''); window.open(`https://wa.me/${phone}`, '_blank', 'noopener'); return; }
    if (['follow-up', 'add-task', 'task-history'].includes(action)) {
      await window.AureumTaskNavigation?.openForRecord?.({
        customerId: id,
        leadId: customer.lead_id || customer.leadId || '',
        leadName: customerName(customer),
        leadStatus: customerStatus(customer),
        view: action === 'task-history' ? 'history' : 'add'
      });
      return;
    }
    if (action === 'edit') {
      if (currentCustomer()?.id !== id) await openCustomer(id);
      if (currentCustomer()?.id === id) { state.customerModule.editing = true; render(); }
      return;
    }
    if (action === 'cancel-edit') { state.customerModule.editing = false; render(); return; }
    if (action === 'note') { state.customerModule.tab = 'notes'; await openCustomer(id); return; }
    if (action === 'status') { state.customerModule.tab = 'overview'; await openCustomer(id); return; }
    if (action === 'lead') { const linkedLead = customer.lead_id || customer.leadId; if (linkedLead) await openLead(linkedLead); else showToast('No linked lead is available for this client.'); }
  }

  document.addEventListener('click', event => {
    const menu = event.target.closest('.customer-action-menu');
    closeOtherCustomerActionMenus(menu);
    const advancedToggle = event.target.closest('[data-customer-module-advanced-toggle]');
    if (advancedToggle) { event.preventDefault(); toggleCustomerAdvanced(advancedToggle); return; }
    const tabScroll = event.target.closest('[data-customer-status-scroll]');
    if (tabScroll) {
      event.preventDefault();
      const tabs = tabScroll.closest('.customer-status-tabs-wrap')?.querySelector('.customer-status-tabs');
      if (tabs) tabs.scrollBy({ left: (tabScroll.dataset.customerStatusScroll === 'left' ? -1 : 1) * Math.max(120, tabs.clientWidth * .65), behavior: 'smooth' });
      return;
    }
    const quickCard = event.target.closest('[data-customer-quick-filter]');
    if (quickCard) {
      event.preventDefault();
      const value = quickCard.dataset.customerQuickFilter || '';
      if (!['', 'needsAction', 'active', 'followUps'].includes(value)) return;
      state.customerModule.filters.quickFilter = value;
      reloadFilteredCustomerPage(`[data-customer-quick-filter="${value}"]`);
      return;
    }
    const temperatureChip = event.target.closest('[data-customer-module-temperature-chip]');
    if (temperatureChip) {
      event.preventDefault();
      const value = temperatureChip.dataset.customerModuleTemperatureChip;
      if (value !== '' && !temperatures.some(([temperature]) => temperature === value)) return;
      if ((state.customerModule.filters.temperature || '') === value) return;
      state.customerModule.filters.temperature = value;
      reloadFilteredCustomerPage(`[data-customer-module-temperature-chip="${value}"]`);
      return;
    }
    const removeFilter = event.target.closest('[data-customer-module-remove-filter]');
    if (removeFilter) {
      event.preventDefault();
      const key = removeFilter.dataset.customerModuleRemoveFilter;
      const defaults = defaultCustomerFilters();
      if (!Object.prototype.hasOwnProperty.call(defaults, key)) return;
      state.customerModule.filters[key] = defaults[key];
      if (key === 'dateRange') { state.customerModule.filters.startDate = ''; state.customerModule.filters.endDate = ''; state.customerModule.dateDraft = null; }
      if (key === 'recentTaskType') state.customerModule.filters.recentTaskSubtype = '';
      const filterFocus = key === 'temperature' ? '[data-customer-module-temperature-chip=""]' : key === 'recentTaskType' ? '[data-customer-module-recent-task-type]' : key === 'recentTaskSubtype' ? '[data-customer-module-recent-task-subtype]' : '[data-customer-module-reset]';
      reloadFilteredCustomerPage(filterFocus, `[data-customer-module-remove-filter="${key}"]`); return;
    }
    const cleanup = event.target.closest('[data-customer-module-cleanup]'); if (cleanup) { event.preventDefault(); cleanupUnusedLeads(); return; }
    const row = event.target.closest('[data-customer-module-row]');
    if (row && !event.target.closest('button, a, input, select, textarea, summary, details')) { openCustomer(row.dataset.customerModuleRow); return; }
    const close = event.target.closest('[data-customer-module-close]'); if (close) { state.drawer = null; state.customerDetail = null; render(); return; }
    const open = event.target.closest('[data-customer-module-open]'); if (open) { event.preventDefault(); closeCustomerActionMenu(menu, true); openCustomer(open.dataset.customerModuleOpen); return; }
    const tab = event.target.closest('[data-customer-module-tab]');
    if (tab) {
      event.preventDefault();
      activateCustomerStatus(tab);
      return;
    }
    const drawerTab = event.target.closest('[data-customer-module-drawer-tab]'); if (drawerTab) { state.customerModule.tab = drawerTab.dataset.customerModuleDrawerTab; render(); return; }
    const reset = event.target.closest('[data-customer-module-reset]');
    if (reset) { event.preventDefault(); state.customerModule.filters = defaultCustomerFilters(); state.customerModule.dateDraft = null; reloadFilteredCustomerPage('[data-customer-module-reset]'); return; }
    const dateApply = event.target.closest('[data-date-apply="customers"]');
    if (dateApply) {
      event.preventDefault();
      const draft = ensureCustomerDateDraft();
      const dates = window.AureumDateFilter?.query('custom', draft.startDate || '', draft.endDate || '');
      if (!dates) { showToast('Choose both start and end dates.'); return; }
      Object.assign(state.customerModule.filters, { dateRange: 'custom', startDate: dates.start, endDate: dates.end });
      state.customerModule.dateDraft = null;
      state.customerModule.pagination.page = 1; refreshCustomers(); return;
    }
    const reload = event.target.closest('[data-customer-module-reload]'); if (reload) refreshCustomers();
    const exportButton = event.target.closest('[data-customer-module-export]'); if (exportButton) exportCustomers();
    const reconcile = event.target.closest('[data-customer-module-reconcile]'); if (reconcile) reconcileCustomerProfiles();
    const action = event.target.closest('[data-customer-module-action]'); if (action) { event.preventDefault(); closeCustomerActionMenu(menu, true); customerAction(action.dataset.customerModuleAction, action.dataset.customerId); }
  });
  document.addEventListener('keydown', event => {
    const statusTab = event.target.closest('[data-customer-module-tab]');
    if (statusTab && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (!event.repeat) activateCustomerStatus(statusTab);
      return;
    }
    if (statusTab && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      const tabs = statusTab.closest('.customer-status-tabs');
      const buttons = tabs ? [...tabs.querySelectorAll('[data-customer-module-tab]')] : [];
      if (!buttons.length) return;
      event.preventDefault();
      const current = buttons.indexOf(statusTab);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
      buttons.forEach(button => { button.tabIndex = -1; });
      buttons[index].tabIndex = 0;
      buttons[index].focus({ preventScroll: true });
      keepCustomerTabVisible(tabs, buttons[index]);
      return;
    }
    const menu = event.target.closest('.customer-action-menu');
    if (event.key === 'Escape' && menu?.open) { event.preventDefault(); closeCustomerActionMenu(menu, true); return; }
    const trigger = event.target.closest('summary.customer-action-trigger');
    const activatesTrigger = event.key === 'Enter' || event.key === ' ';
    if (menu && trigger && activatesTrigger) {
      // Activate the disclosure once for either keyboard key. Cancel the native
      // default so it cannot toggle again in browsers which synthesize a click.
      event.preventDefault();
      if (!event.repeat) {
        if (menu.open) closeCustomerActionMenu(menu, true);
        else { closeOtherCustomerActionMenus(menu); menu.open = true; }
      }
      return;
    }
    const row = event.target.closest('[data-customer-module-row]');
    // Keep native Enter/Space behavior on nested buttons and other controls,
    // rather than also opening the row's profile.
    if (row && event.target === row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openCustomer(row.dataset.customerModuleRow); }
  });
  document.addEventListener('keyup', event => {
    // Space can trigger native summary activation on keyup. The keydown
    // handler already toggled this disclosure, so prevent a second activation.
    if ((event.key === 'Enter' || event.key === ' ') && (event.target.closest('summary.customer-action-trigger') || event.target.closest('[data-customer-module-tab]'))) event.preventDefault();
  });
  document.addEventListener('input', event => { const input = event.target.closest('[data-customer-module-search]'); if (input) { const snapshot = AureumSearch.capture(input); state.customerModule.filters.search = input.value; state.customerModule.pagination.page = 1; state.customerModule.searchPending = true; render(); AureumSearch.restore('[data-customer-module-search]', snapshot); window.clearTimeout(window.__aureumCustomerSearchTimer); window.__aureumCustomerSearchTimer = window.setTimeout(() => refreshCustomers(), 300); } });
  document.addEventListener('change', event => { const input = event.target;
    if (input.matches('#customer-module-status-form select[name="status"]')) { window.AureumFollowUpNoteUI.syncClosureReason(input.closest('form'), input.value); return; }
    if (input.matches('#customer-module-edit-form select[name="property_type"]')) {
      const field = input.closest('form').querySelector('[data-customer-other-property]');
      const other = field.querySelector('input');
      const enabled = input.value === 'Other';
      field.hidden = !enabled; other.disabled = !enabled; other.required = enabled;
      if (!enabled) other.value = '';
      return;
    }
    const filters = state.customerModule.filters;
    if (input.matches('[data-date-filter="customers"]')) {
      if (input.value === 'custom') { ensureCustomerDateDraft(); render(); return; }
      if (!window.AureumDateFilter?.options?.some(([value]) => value === input.value)) return;
      state.customerModule.dateDraft = null;
      Object.assign(filters, { dateRange: input.value, startDate: '', endDate: '' });
      state.customerModule.pagination.page = 1;
      refreshCustomers(); return;
    }
    if (input.matches('[data-date-start="customers"]')) { ensureCustomerDateDraft().startDate = input.value; return; }
    if (input.matches('[data-date-end="customers"]')) { ensureCustomerDateDraft().endDate = input.value; return; }
    if (input.matches('[data-customer-module-agent]')) {
      syncCustomerAgentFilterScope();
      if (state.role === 'SALES_AGENT') return;
    }
    if (input.matches('[data-customer-module-recent-task-type]')) {
      if (input.value && !recentTaskGroups.some(group => group.type === input.value)) return;
      if ((filters.recentTaskType || '') === input.value) return;
      Object.assign(filters, { recentTaskType: input.value, recentTaskSubtype: '' });
      reloadFilteredCustomerPage('[data-customer-module-recent-task-type]');
      return;
    }
    if (input.matches('[data-customer-module-recent-task-subtype]')) {
      const group = recentTaskGroups.find(item => item.type === filters.recentTaskType);
      if (!group?.subtypes.length || (input.value && !group.subtypes.includes(input.value))) return;
      if ((filters.recentTaskSubtype || '') === input.value) return;
      filters.recentTaskSubtype = input.value;
      reloadFilteredCustomerPage('[data-customer-module-recent-task-subtype]');
      return;
    }
    const listFilterKeys = { source: 'source', city: 'city', 'client-type': 'clientType', interest: 'interestedIn', agent: 'agentId' };
    for (const [attribute, key] of Object.entries(listFilterKeys)) {
      if (!input.matches(`[data-customer-module-${attribute}]`)) continue;
      if (filters[key] === input.value) return;
      filters[key] = input.value;
      state.customerModule.pagination.page = 1;
      refreshCustomers(); return;
    }
  });
  document.addEventListener('submit', event => {
    const form = event.target;
    if (form.matches('#customer-module-note-form')) { event.preventDefault(); const id = currentCustomer()?.id; const data = Object.fromEntries(new FormData(form).entries()); if (!id) return; apiFetch(`/api/customers/${id}/notes`, { method: 'POST', body: JSON.stringify(data) }).then(() => { showToast('Client note added'); return openCustomer(id); }).then(refreshCustomers).catch(error => showToast(`Unable to add note: ${error.message}`)); }
    if (form.matches('#customer-module-status-form')) { event.preventDefault(); const id = currentCustomer()?.id; const data = window.AureumFollowUpNoteUI.statusChangePayload(Object.fromEntries(new FormData(form).entries())); if (!id) return; apiFetch(`/api/customers/${id}/status`, { method: 'PATCH', body: JSON.stringify(data) }).then(() => { showToast('Client status updated'); return openCustomer(id); }).then(refreshCustomers).catch(error => showToast(`Unable to update client status: ${error.message}`)); }
    if (form.matches('#customer-module-edit-form')) { event.preventDefault(); const id = currentCustomer()?.id; if (!id) return; const formData = new FormData(form); const raw = Object.fromEntries(formData.entries()); raw.tags = normalizeEditableTags(formData.getAll('tags')); if (raw.property_type === 'Other') { raw.property_type = String(raw.property_type_other || '').trim(); if (!raw.property_type) { showToast('Specify the property type before saving'); return; } } delete raw.property_type_other; const payload = { ...raw, tags: normalizeEditableTags(raw.tags) }; apiFetch(`/api/customers/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }).then(() => { state.customerModule.editing = false; showToast('Client profile updated'); return openCustomer(id); }).then(refreshCustomers).catch(error => showToast(`Unable to update client: ${error.message}`)); }
  });

  if (window.AureumPagination && !window.__aureumCustomerPagerBound) {
    window.__aureumCustomerPagerBound = true;
    window.AureumPagination.attach(document, 'customers', () => state.customers?.meta || state.customerModule.pagination, ({ page, pageSize }) => {
      state.customerModule.pagination = { page, pageSize };
      refreshCustomers();
    });
  }

  // Project Managers share the Sales Manager customer registry scope. Keep
  // the identity in session state, but render the manager-scoped copy and
  // actions used by the shared sales workspace.
  const renderCustomersForRole = renderCustomersModule;
  renderCustomersModule = function renderCustomersWithManagerScope() {
    if (state.role !== 'PROJECT_MANAGER') return renderCustomersForRole();
    const previousRole = state.role;
    state.role = 'SALES_MANAGER';
    try { return renderCustomersForRole(); } finally { state.role = previousRole; }
  };
  const baseCustomerDrawerRenderer = renderCustomerDrawerModule;
  renderCustomerDrawerModule = function renderCustomerDrawerWithTaskNavigation() {
    const html = baseCustomerDrawerRenderer();
    const customer = currentCustomer();
    if (!customer || !html.includes('customer-detail-drawer')) return html;
    const id = escape(customer.id);
    const taskButtons = `<div class="drawer-section"><div class="drawer-section-label">Client work</div><div class="drawer-action-row"><button class="btn btn-gold btn-sm" data-customer-module-action="add-task" data-customer-id="${id}">Add task</button><button class="btn btn-secondary btn-sm" data-customer-module-action="task-history" data-customer-id="${id}">Task history</button></div></div>`;
    return html
      .replace(/<button class="btn btn-secondary btn-sm" data-customer-module-action="follow-up"[^>]*>Schedule follow-up<\/button>/g, '')
      .replace('>Timeline <span>', '>Task History <span>')
      .replace('</aside>', `${taskButtons}</aside>`);
  };
  window.renderCustomers = renderCustomersModule;
  window.renderCustomerDrawer = renderCustomerDrawerModule;
  window.AureumCustomerFilterEnhancer = () => {
    const city = document.querySelector('[data-customer-module-city]');
    const bar = city?.closest('.customer-filter-bar');
    if (!city || !bar || bar.querySelector('[data-customer-module-client-type]')) return;
    const select = document.createElement('select');
    select.className = 'select';
    select.setAttribute('data-customer-module-client-type', '');
    select.setAttribute('aria-label', 'Filter by client type');
    [['', 'All client types'], ['local', 'Local'], ['international', 'International'], ['unknown', 'Unknown']].forEach(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = value === (state.customerModule.filters?.clientType || '');
      select.appendChild(option);
    });
    city.insertAdjacentElement('afterend', select);
  };
  window.AureumCustomerFilterEnhancer();
})();
