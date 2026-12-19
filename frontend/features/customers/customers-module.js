(function initializeAureumCustomersModule() {
  const options = window.AureumCustomerConstants || {};
  const defaultStatuses = options.statuses || ["New","Contacted","Qualified","Hot","Warm","Cold","Follow-up","Visit Scheduled","Visit Completed","Meeting Scheduled","Negotiation","Booking","Closed Won","No Response","Not Interested","Invalid"];
  const sources = options.sources || ['Website', 'WhatsApp', 'Facebook', 'Sales Partner', 'Walk-in', 'Referral', 'Manual Entry'];
  const interests = options.interests || ['1 Bed Apartment', '2 Bed Apartment', 'Commercial Shop', 'Corporate Office', 'Food Court Space'];
  const propertyTypes = options.propertyTypes || ['Studio', '1 Bed Apartment', '2 Bed Apartment', 'Commercial', 'Office', 'Food Court Space', 'Other'];
  const tagOptions = options.tags || ["New","Contacted","Qualified","Hot","Warm","Cold","Follow-up","Visit Scheduled","Visit Completed","Meeting Scheduled","Negotiation","Booking","Closed Won","No Response","Not Interested","Invalid"];
  const priorities = options.priorities || ['High', 'Medium', 'Low'];
  const userNames = { usr_001: 'Mian Waqas Ashraf', usr_002: 'Sales Manager', usr_003: 'Ali Raza' };
  state.customerModule = state.customerModule || { tab: 'overview', editing: false, filters: { search: '', status: '', source: '', city: '', clientType: '', interestedIn: '', priority: '', agentId: '' } };
  state.customerModule.filters = { search: '', status: '', source: '', city: '', clientType: '', interestedIn: '', priority: '', agentId: '', dateRange: 'all', startDate: '', endDate: '', ...(state.customerModule.filters || {}) };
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
  const field = (item, key, fallback = '—') => item && item[key] !== undefined && item[key] !== null && item[key] !== '' ? item[key] : fallback;
  const title = value => String(value || '').replace(/_/g, ' ').replace(/\b\w/g, char => char.toUpperCase());
  const canonicalInterest = value => ({ 'Commercial Shop': 'Commercial', 'Corporate Office': 'Office' }[String(value || '').trim()] || String(value || '').trim());
  const customerName = customer => field(customer, 'full_name', field(customer, 'fullName', 'Customer'));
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
  const multiTagOptions = selected => tagOptions.map(tag => `<option value="${escape(tag)}" ${normalizeTags(selected).some(item => item.toLowerCase() === String(tag).toLowerCase()) ? 'selected' : ''}>${escape(tag)}</option>`).join('');
  const multiTagField = (selected = '') => `<select name="tags" class="tag-multi-select" multiple size="4" aria-describedby="customer-tags-help">${multiTagOptions(selected)}</select><small id="customer-tags-help" class="form-hint">Select one or more tags.</small>`;
  const tags = customer => (Array.isArray(customer?.tags) ? customer.tags : []).filter(tag => tagOptions.includes(tag)).map(tag => `<span class="customer-tag">${escape(tag)}</span>`).join('') || '<span class="person-meta">No tags</span>';

  function normalizeCustomer(customer) {
    if (!customer) return customer;
    return { ...customer, status: customer.status || customer.customer_status, source: customer.source || customer.lead_source, interest: customer.interest || customer.interested_in, agent: customer.agent || customer.assigned_agent, next: customer.next || customer.next_follow_up_at, last_activity: customer.last_activity_description || customer.last_activity || '', last_activity_at:customer.last_activity_at || customer.updated_at };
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
    const filters = state.customerModule.filters || {};
    const query = String(filters.search || '').trim().toLowerCase();
    return (state.customers?.items || []).map(normalizeCustomer).filter(customer => {
      const haystack = [customerName(customer), customer.phone, customer.whatsapp_number, customer.email, customer.city, customerInterest(customer), customerAgent(customer)].join(' ').toLowerCase();
      if (query && !haystack.includes(query)) return false;
      if (filters.status && customerStatus(customer) !== filters.status) return false;
      if (filters.source && customerSource(customer) !== filters.source) return false;
      if (filters.city && String(customer.city || '') !== filters.city) return false;
      if (filters.clientType && customerClientType(customer) !== filters.clientType) return false;
      if (filters.interestedIn && canonicalInterest(customerInterest(customer)) !== canonicalInterest(filters.interestedIn)) return false;
      if (filters.priority && String(customer.priority || '') !== filters.priority) return false;
      if (filters.agentId) {
        const agentId = customerAgentId(customer);
        if (filters.agentId === '__unassigned__' ? agentId : agentId !== String(filters.agentId)) return false;
      }
      return true;
    });
  }

  function summaryCard(label, value, detail, tone = '') { return `<div class="card customer-summary-card"><div class="kpi-label">${escape(label)}</div><div class="kpi-value">${escape(value)}</div><div class="customer-summary-detail ${tone ? `is-${tone}` : ''}">${escape(detail)}</div></div>`; }

  function customerStatusTabs() {
    const active = state.customerModule.filters?.status || '';
    const tabs = [['All Clients', ''], ...statuses.map(status => [status, status])];
    return `<div class="customer-status-tabs" role="tablist">${tabs.map(([label, value]) => `<button class="customer-status-tab ${active === value ? 'active' : ''}" data-customer-module-tab="${escape(value)}" role="tab" aria-selected="${active === value}">${escape(label)}</button>`).join('')}</div>`;
  }

  function customerAgentFilterOptions(all) {
    if (state.role === 'SALES_AGENT') return '';
    const records = [...new Map(all.map(customer => {
      const id = customerAgentId(customer);
      return [id || '__unassigned__', [id || '__unassigned__', id ? customerAgent(customer) : 'Unassigned']];
    })).values()].sort((left, right) => String(left[1]).localeCompare(String(right[1])));
    const selected = String(state.customerModule.filters?.agentId || '');
    return `<select class="select" data-customer-module-agent aria-label="Filter by assigned agent"><option value="">All agents</option>${records.map(([id, name]) => `<option value="${escape(id)}" ${selected === id ? 'selected' : ''}>${escape(name)}</option>`).join('')}</select>`;
  }

  function actionMenu(customer) {
    const id = escape(customer.id);
    return `<details class="customer-action-menu"><summary class="table-action" aria-label="Actions for ${escape(customerName(customer))}">Actions <span aria-hidden="true">⌄</span></summary><div class="customer-action-options"><button data-customer-module-open="${id}">Open profile</button><button data-customer-module-action="edit" data-customer-id="${id}">Edit customer</button><button data-customer-module-action="call" data-customer-id="${id}">Call</button><button data-customer-module-action="whatsapp" data-customer-id="${id}">WhatsApp</button><button data-customer-module-action="note" data-customer-id="${id}">Add note</button><button data-customer-module-action="follow-up" data-customer-id="${id}">Schedule follow-up</button><button data-customer-module-action="status" data-customer-id="${id}">Change status</button>${customer.lead_id ? `<button data-customer-module-action="lead" data-customer-id="${id}">Open linked lead</button>` : ''}</div></details>`;
  }

  function tableRows(items) {
    if (!items.length) return `<tr><td colspan="11"><div class="customer-empty-inline"><strong>No clients found.</strong><span>Try clearing a filter or searching another client.</span><button class="btn btn-secondary btn-sm" data-customer-module-reset>Reset filters</button></div></td></tr>`;
    return items.map(customer => `<tr data-customer-module-row="${escape(customer.id)}" tabindex="0" aria-label="Open ${escape(customerName(customer))} profile">
      <td data-label="Client name"><button class="customer-name-button" data-customer-module-open="${escape(customer.id)}">${person(escape(customerName(customer)), escape(initials(customer)))}</button></td>
      <td class="crm-contact-cell" data-label="Phone / WhatsApp">${customerContactMarkup(customer)}</td>
      <td data-label="Email">${escape(field(customer, 'email'))}</td>
      <td data-label="City">${escape(field(customer, 'city'))}</td>
      <td data-label="Interested in">${escape(customerInterest(customer))}</td>
      <td data-label="Budget"><b>${escape(field(customer, 'budget'))}</b></td>
      <td data-label="Assigned agent">${escape(customerAgent(customer))}</td>
      <td data-label="Status / tags">${statusBadge(customerStatus(customer))}<div class="customer-tags">${tags(customer)}</div></td>
      <td data-label="Last activity">${window.AureumFollowUpNoteUI.activity(customer)}</td>
      <td data-label="Next follow-up">${escape(field(customer, 'next'))}</td>
      <td data-label="Actions">${actionMenu(customer)}</td>
    </tr>`).join('');
  }

  function renderCustomerLoading() { return pageHeader('Client relationships', 'Clients', 'Loading the permitted client registry…') + '<div class="customer-loading-grid"><div class="customer-skeleton"></div><div class="customer-skeleton customer-skeleton-tall"></div></div>'; }
  function renderCustomerError() { return pageHeader('Client relationships', 'Clients', 'The client registry could not load.') + `<div class="card customer-error-state"><div class="access-mark">!</div><h2>Unable to load clients</h2><p>${escape(state.customers?.error || 'Client data is unavailable.')}</p><button class="btn btn-secondary" data-customer-module-reload>Retry</button></div>`; }

  function renderCustomersModule() {
    if (state.customers?.loading && !state.customers.items?.length) return renderCustomerLoading();
    if (state.customers?.error && !state.customers.items?.length) return renderCustomerError();
    const all = (state.customers?.items || []).map(normalizeCustomer);
    const items = visibleCustomers();
    const matchingTotal = Number(state.customers?.meta?.total ?? items.length);
    const active = items.filter(customer => !['Closed Won', 'Not Interested', 'Invalid'].includes(customerStatus(customer))).length;
    const hot = items.filter(customer => customerStatus(customer) === 'Hot').length;
    const due = items.filter(hasScheduledFollowUp).length;
    const booking = items.filter(customer => customerStatus(customer) === 'Negotiation').length;
    const closed = items.filter(customer => customerStatus(customer) === 'Closed Won').length;
    const scopeDetail = state.role === 'SALES_AGENT' ? 'Matching assigned records' : ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role) ? 'Matching team records' : 'Matching company records';
     const cityOptions = [...new Set([...(state.customers?.meta?.filters?.cities || []), ...all.map(customer => customer.city).filter(Boolean)])].sort();
    const clientTypeOptions = `<option value="">All client types</option><option value="local" ${state.customerModule.filters?.clientType === 'local' ? 'selected' : ''}>Local</option><option value="international" ${state.customerModule.filters?.clientType === 'international' ? 'selected' : ''}>International</option><option value="unknown" ${state.customerModule.filters?.clientType === 'unknown' ? 'selected' : ''}>Unknown</option>`;
    const agentFilter = customerAgentFilterOptions(all);
    const dateFilter = window.AureumDateFilter?.render('customers', state.customerModule.filters?.dateRange || 'all', state.customerModule.filters?.startDate || '', state.customerModule.filters?.endDate || '') || '';
    const pager = window.AureumPagination?.render(state.customers?.meta || { page: state.customerModule.pagination.page, pageSize: state.customerModule.pagination.pageSize, total: matchingTotal }, 'customers', { busy: Boolean(state.customers?.loading) }) || '';
    const reconcileAction = state.role === 'SUPER_ADMIN' ? '<button class="btn btn-gold" data-customer-module-reconcile>Reconcile profiles</button><button class="btn btn-secondary" data-customer-module-cleanup>Preview cleanup to 912</button>' : '';
    return pageHeader('Client relationships', 'Customers', state.role === 'SALES_AGENT' ? 'Work only the client relationships assigned to your advisor account.' : state.role === 'SALES_MANAGER' ? 'Review the team client book, activity, and next commercial action.' : 'Review the complete Aureum client book, activity, and next commercial action.', `${reconcileAction}<button class="btn btn-secondary" data-customer-module-export>Export CSV</button><button class="btn btn-secondary" data-customer-module-reload>Refresh</button><button class="btn btn-secondary" data-screen="${state.role === 'SALES_AGENT' ? 'my-leads' : 'leads'}">Open leads</button>`) + `<section class="grid grid-4 customer-summary-grid">${summaryCard('Matching Clients', matchingTotal, scopeDetail)}${summaryCard('Active on this page', active, 'Current page', 'green')}${summaryCard('Hot on this page', hot, 'Current page', hot ? 'hot' : '')}${summaryCard('Follow-ups on this page', due, 'Current page', due ? 'warm' : '')}${summaryCard('Negotiation on this page', booking, 'Current page', booking ? 'booking' : '')}${summaryCard('Closed on this page', closed, 'Current page', 'green')}</section><section class="card table-card customer-registry-card"><div class="customer-registry-head"><div><h2>Client registry</h2><p>${items.length} records on this page · ${matchingTotal} matching records.</p></div><span class="badge badge-neutral">${state.role === 'SUPER_ADMIN' ? 'Company scope' : state.role === 'SALES_MANAGER' ? 'Team scope' : 'Assigned only'}</span></div>${customerStatusTabs()}<div class="customer-filter-bar"><label class="customer-search-field"><span aria-hidden="true">⌕</span><input data-customer-module-search value="${escape(state.customerModule.filters?.search || '')}" placeholder="Search name, phone, WhatsApp, email…" aria-label="Search clients" /></label><select class="select" data-customer-module-source aria-label="Filter by source">${selectOptions(sources, state.customerModule.filters?.source || '', 'All sources')}</select><select class="select" data-customer-module-city aria-label="Filter by city">${selectOptions(cityOptions, state.customerModule.filters?.city || '', 'All cities')}</select><select class="select" data-customer-module-client-type aria-label="Filter by client type">${clientTypeOptions}</select><select class="select" data-customer-module-interest aria-label="Filter by interest">${selectOptions(interests, state.customerModule.filters?.interestedIn || '', 'All interests')}</select><select class="select" data-customer-module-priority aria-label="Filter by priority">${selectOptions(priorities, state.customerModule.filters?.priority || '', 'All priorities')}</select>${agentFilter}${dateFilter}<button class="btn btn-secondary btn-sm" data-customer-module-reset>Reset</button></div><div class="table-wrap customer-table-wrap"><table class="customer-data-table"><thead><tr><th>Client name</th><th>Phone / WhatsApp</th><th>Email</th><th>City</th><th>Interested in</th><th>Budget</th><th>Assigned agent</th><th>Status / tags</th><th>Last activity</th><th>Next follow-up</th><th>Actions</th></tr></thead><tbody>${tableRows(items)}</tbody></table></div>${pager}</section>`;
  }

  function detailItem(label, value) { const normalized = ['Last contacted', 'Next follow-up', 'Created date'].includes(label) ? formatCustomerAttributionDate(value) : value; return `<div><div class="detail-label">${escape(label)}</div><div class="detail-value">${escape(normalized ?? '-')}</div></div>`; }
  function contactDetailItem(customer) { return `<div><div class="detail-label">Phone / WhatsApp</div><div class="detail-value">${customerContactMarkup(customer)}</div></div>`; }
  function editValue(customer, key) { return escape(customer?.[key] ?? ''); }
  function renderCustomerEditForm(customer) {
    const selectedTags = normalizeTags(customer.tags || customer.tag);
    const property = customer.property_type || '';
    const customProperty = property && !propertyTypes.includes(property) ? property : '';
    const otherProperty = property === 'Other' || Boolean(customProperty);
    return `<form id="customer-module-edit-form" class="drawer-section"><div class="drawer-section-label">Edit customer profile</div><div class="form-grid"><div class="form-field"><label for="customer-edit-name">Full name *</label><input id="customer-edit-name" name="full_name" required value="${editValue(customer, 'full_name')}" /></div><div class="form-field"><label for="customer-edit-phone">Phone *</label><input id="customer-edit-phone" name="phone" required value="${editValue(customer, 'phone')}" /></div><div class="form-field"><label for="customer-edit-whatsapp">WhatsApp</label><input id="customer-edit-whatsapp" name="whatsapp_number" value="${editValue(customer, 'whatsapp_number')}" /></div><div class="form-field"><label for="customer-edit-email">Email</label><input id="customer-edit-email" name="email" type="email" value="${editValue(customer, 'email')}" /></div><div class="form-field"><label for="customer-edit-city">City</label><input id="customer-edit-city" name="city" value="${editValue(customer, 'city')}" /></div><div class="form-field"><label for="customer-edit-area">Area / locality</label><input id="customer-edit-area" name="area" value="${editValue(customer, 'area')}" /></div><div class="form-field"><label>Preferred contact</label><select name="preferred_contact_method">${selectOptions(['Phone call', 'WhatsApp', 'Email'], customer.preferred_contact_method || 'Phone call')}</select></div><div class="form-field"><label>Interested in</label><select name="interested_in">${selectOptions(interests, customerInterest(customer), 'Choose an interest')}</select></div><div class="form-field"><label>Property type</label><select name="property_type">${selectOptions(propertyTypes, otherProperty ? 'Other' : property, 'Choose a property type')}</select></div><div class="form-field" data-customer-other-property ${otherProperty ? '' : 'hidden'}><label for="customer-property-other">Specify property type *</label><input id="customer-property-other" name="property_type_other" value="${escape(customProperty)}" placeholder="e.g. Penthouse or Warehouse" maxlength="240" ${otherProperty ? 'required' : 'disabled'} /></div><div class="form-field"><label>Budget</label><input name="budget" value="${editValue(customer, 'budget')}" /></div><div class="form-field"><label>Preferred location</label><input name="preferred_location" value="${editValue(customer, 'preferred_location')}" /></div><div class="form-field"><label>Purpose</label><input name="purpose" value="${editValue(customer, 'purpose')}" /></div><div class="form-field"><label>Buying timeline</label><input name="buying_timeline" value="${editValue(customer, 'buying_timeline')}" /></div><div class="form-field"><label>Status tags</label>${multiTagField(selectedTags)}</div></div><div class="drawer-action-row"><button type="button" class="btn btn-secondary" data-customer-module-action="cancel-edit" data-customer-id="${escape(customer.id)}">Cancel</button><button type="submit" class="btn btn-gold">Save customer</button></div></form>`;
  }
  function activityList(items) { return items?.length ? items.map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><div class="timeline-title">${escape(title(item.activity_type || item.activityType || 'Activity'))}</div><div class="timeline-copy">${escape(item.description || '')}</div>${item.metadata?.note_edited_at ? `<small>Edited by ${escape(item.metadata.note_edited_by)} · ${escape(window.AureumSavedNotes.time(item.metadata.note_edited_at))}</small>` : ''}<div class="timeline-time">${escape(window.AureumSavedNotes.time(item.created_at || item.createdAt))}</div></div></div>`).join('') : '<div class="empty-state">No activity recorded yet.</div>'; }
  function noteList(items) { return items?.length ? items.map(note=>window.AureumSavedNotes.card(note,'customers',currentCustomer().id)).join('') : '<div class="empty-state">No notes added yet.</div>'; }
  function followUpList(items) { return items?.length ? items.map(item => `<div class="customer-followup-preview"><div><strong>${escape(item.type || item.follow_up_type || item.followUpType || 'Follow-up')}</strong><span>${escape(item.due_date || item.dueDate || 'Not scheduled')}${item.due_time || item.dueTime ? ` · ${escape(item.due_time || item.dueTime)}` : ''}</span></div><div>${statusBadge(item.status || 'Pending')}</div><p>${escape(item.note || item.notes || 'No note added.')}</p></div>`).join('') : '<div class="empty-state">No follow-ups found.</div>'; }

  function renderCustomerDrawerModule() {
    const detail = state.customerDetail;
    if (!detail) return `<div class="drawer-backdrop" data-customer-module-close></div><aside class="drawer customer-detail-drawer"><div class="drawer-header"><div><div class="eyebrow">Customer relationship</div><h2>Loading profile…</h2></div><button class="drawer-close" data-customer-module-close aria-label="Close customer profile">×</button></div><div class="empty-state">Loading permitted customer details…</div></aside>`;
    if (detail.error) return profileErrorDrawer(detail, { kind: 'customer', closeAttr: 'data-customer-module-close' });
    const customer = normalizeCustomer(detail.data);
    const tab = state.customerModule.tab || 'overview';
    const timeline = detail.timeline || detail.activity || [];
    const notes = detail.notes || [];
    const followUps = detail.followUps || detail.follow_ups || [];
    const statusEditor = ['SUPER_ADMIN', 'SALES_MANAGER'].includes(state.role) ? `<form id="customer-module-status-form" class="customer-status-editor"><label for="customer-module-status">Change customer status</label><div><select id="customer-module-status" name="status">${selectOptions(statuses, customerStatus(customer))}</select><input name="closure_reason" maxlength="1000" aria-label="Closure reason" placeholder="Closure reason (default: Not Interested)" /><button class="btn btn-gold btn-sm" type="submit">Save status</button></div></form>` : '';
    const overview = `<div class="drawer-section"><div class="drawer-section-label">Contact information</div><div class="detail-grid">${detailItem('Full name', customerName(customer))}${contactDetailItem(customer)}${detailItem('Email', customer.email)}${detailItem('City / area', `${field(customer, 'city')} · ${field(customer, 'area')}`)}${detailItem('Preferred contact', customer.preferred_contact_method || 'Phone')}</div></div><div class="drawer-section"><div class="drawer-section-label">Interest information</div><div class="detail-grid">${detailItem('Interested in', customerInterest(customer))}${detailItem('Property type', customer.property_type)}${detailItem('Budget', customer.budget)}${detailItem('Preferred location', customer.preferred_location)}${detailItem('Purpose', customer.purpose)}${detailItem('Buying timeline', customer.buying_timeline)}</div></div>${customerMetaAttributionView(customer)}<div class="drawer-section"><div class="drawer-section-label">CRM information</div><div class="detail-grid">${detailItem('Customer status', customerStatus(customer))}${customer.closure_reason ? detailItem('Closure reason',customer.closure_reason) : ''}${detailItem('Lead source', customerSource(customer))}${detailItem('Assigned agent', customerAgent(customer))}${detailItem('Last contacted', customer.last_contacted_at)}${detailItem('Last activity', customer.last_activity_description || customer.last_activity || 'No activity yet')}${detailItem('Next follow-up', customer.next_follow_up_at)}${detailItem('Created date', customer.created_at)} </div><div class="customer-drawer-tags">${tags(customer)}</div>${statusEditor}</div>`;
    const notesView = `<div class="drawer-section"><form id="customer-module-note-form">${window.AureumFollowUpNoteUI.fields({closed:customerStatus(customer) === 'Not Interested'})}<button class="btn btn-gold btn-sm" type="submit">Save note</button></form></div><div class="customer-note-list">${noteList(notes)}</div>`;
    const followupsView = `<div class="drawer-section"><div class="customer-placeholder"><strong>Follow-up history</strong><p>Review completed and upcoming touchpoints, or schedule the next customer commitment.</p><button class="btn btn-gold btn-sm" data-customer-module-action="follow-up" data-customer-id="${escape(customer.id)}">Create follow-up</button></div></div><div class="customer-followup-list">${followUpList(followUps)}</div>`;
    const body = state.customerModule.editing ? renderCustomerEditForm(customer) : tab === 'timeline' ? `<div class="drawer-section customer-activity-timeline">${activityList(timeline)}</div>` : tab === 'notes' ? notesView : tab === 'follow-ups' ? followupsView : overview;
    return `<div class="drawer-backdrop" data-customer-module-close></div><aside class="drawer customer-detail-drawer"><div class="drawer-header"><div><div class="eyebrow">Customer relationship</div><h2>${escape(customerName(customer))}</h2><p class="page-subtitle">${statusBadge(customerStatus(customer))} · ${escape(customerAgent(customer))} · ${escape(customerSource(customer))}</p></div><button class="drawer-close" data-customer-module-close aria-label="Close customer profile">×</button></div>${state.customerModule.editing ? '' : `<div class="drawer-section customer-quick-actions"><button class="btn btn-gold btn-sm" data-customer-module-action="call" data-customer-id="${escape(customer.id)}">Call</button><button class="btn btn-secondary btn-sm" data-customer-module-action="whatsapp" data-customer-id="${escape(customer.id)}">WhatsApp</button><button class="btn btn-secondary btn-sm" data-customer-module-action="note" data-customer-id="${escape(customer.id)}">Add note</button><button class="btn btn-secondary btn-sm" data-customer-module-action="follow-up" data-customer-id="${escape(customer.id)}">Schedule follow-up</button><button class="btn btn-secondary btn-sm" data-customer-module-action="edit" data-customer-id="${escape(customer.id)}">Edit</button></div><div class="customer-drawer-tabs"><button class="${tab === 'overview' ? 'active' : ''}" data-customer-module-drawer-tab="overview">Overview</button><button class="${tab === 'timeline' ? 'active' : ''}" data-customer-module-drawer-tab="timeline">Timeline <span>${timeline.length}</span></button><button class="${tab === 'notes' ? 'active' : ''}" data-customer-module-drawer-tab="notes">Notes <span>${notes.length}</span></button><button class="${tab === 'follow-ups' ? 'active' : ''}" data-customer-module-drawer-tab="follow-ups">Follow-ups <span>${followUps.length}</span></button></div>`}${body}</aside>`;
  }

  async function refreshCustomers() { try { await loadCustomers(true); } catch { /* loadCustomers renders its own state */ } }
  async function exportCustomers() {
    try {
      const filters = state.customerModule.filters || {};
      const query = new URLSearchParams();
      if (filters.search) query.set('q', filters.search);
      if (filters.status) query.set('status', filters.status);
      if (filters.source) query.set('source', filters.source);
      if (filters.city) query.set('city', filters.city);
      if (filters.interestedIn) query.set('interest', filters.interestedIn);
      if (filters.priority) query.set('priority', filters.priority);
      if (filters.agentId) query.set('agentId', filters.agentId);
      const customerDate = window.AureumDateFilter?.query(filters.dateRange || 'all', filters.startDate || '', filters.endDate || '');
      if (customerDate) { query.set('dateFrom', customerDate.start); query.set('dateTo', customerDate.end); }
      const endpoint = `${state.role === 'SALES_AGENT' ? '/api/customers/my' : '/api/customers'}${query.toString() ? `?${query}` : ''}`;
      const result = await apiFetch(endpoint, { force: true });
      const rows = (result.data || []).map(normalizeCustomer).map(customer => [customerName(customer), customer.phone, customer.whatsapp_number, customer.email, customer.city, customerInterest(customer), customer.budget, customerAgent(customer), customerStatus(customer)]);
      const csv = [['Name', 'Phone', 'WhatsApp', 'Email', 'City', 'Interested In', 'Budget', 'Assigned Agent', 'Status'], ...rows].map(row => row.map(value => { const text = String(value ?? ''); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; }).join(',')).join('\n');
      const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); link.download = 'aureum-customers.csv'; link.click(); URL.revokeObjectURL(link.href); showToast('Customer CSV downloaded');
    } catch (error) { showToast(`Unable to export customers: ${error.message}`); }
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
      if (!eligible) { showToast('No eligible Leads need Customer profiles.'); return; }
      if (!window.confirm(`Create or match ${eligible} Customer profile${eligible === 1 ? '' : 's'} to the existing Leads? Only ${assignmentCount} currently unassigned Lead${assignmentCount === 1 ? '' : 's'} will be distributed round-robin across these three portals: ${agentNames}. Existing Lead ownership will not change.`)) return;
      const result = await apiFetch('/api/leads/reconcile-customers', { method: 'POST', body: JSON.stringify({ mode: 'all', agentIdentifiers }) });
      const createdCount = Number(result.data?.createdCount || 0);
      const matchedCount = Number(result.data?.matchedCount || 0);
      const assignedCount = Number(result.data?.assigned?.length || 0);
      const alignedCount = Number(result.data?.alignedCount || 0);
      showToast(`${createdCount + matchedCount} Customer profile${createdCount + matchedCount === 1 ? '' : 's'} matched to Leads; ${assignedCount} unassigned Lead${assignedCount === 1 ? '' : 's'} routed and ${alignedCount} existing owner link${alignedCount === 1 ? '' : 's'} aligned.`);
      await refreshCustomers();
    } catch (error) { showToast(`Unable to reconcile Customer profiles: ${error.message}`); }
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
      const approved = window.confirm(`Current active Leads: ${activeCount}. Target: ${targetCount}. Archive exactly ${count} verified duplicate non-Meta Leads? Each selected record is an unassigned New Lead with no Customer profile, notes/activity, or follow-up, and matches an older Lead by a strong identity key. All Meta-source, Meta-tagged, and Meta-attributed Leads are protected. Sample: ${sample}.`);
      if (!approved) return;
      const result = await apiFetch('/api/leads/cleanup-unused', { method: 'POST', body: JSON.stringify({ dryRun: false, targetCount, candidateIds: data.selectedCandidateIds || [], expectedActiveCount: activeCount }) });
      if (result.data?.partial || result.data?.targetReached === false) { showToast(`Cleanup stopped after ${result.data?.deletedCount || 0} archive${result.data?.deletedCount === 1 ? '' : 's'}; the target was not reached. Please preview again.`); return; }
      showToast(`${result.data?.deletedCount || 0} unused non-Meta Lead${result.data?.deletedCount === 1 ? '' : 's'} archived. ${result.data?.finalActiveCount || targetCount} active Leads remain; Meta Leads were preserved.`);
      await refreshCustomers();
    } catch (error) { showToast(`Unable to clean unused Leads: ${error.message}`); }
  }
  async function customerAction(action, id) {
    const customer = (state.customers?.items || []).find(item => item.id === id) || currentCustomer();
    if (!customer) return;
    if (action === 'call') { window.location.href = `tel:${String(customer.phone || '').replace(/[^+\d]/g, '')}`; return; }
    if (action === 'whatsapp') { const phone = String(customer.whatsapp_number || customer.phone || '').replace(/\D/g, ''); window.open(`https://wa.me/${phone}`, '_blank', 'noopener'); return; }
    if (action === 'follow-up' && customerStatus(customer) === 'Not Interested') {showToast('Reactivate this opportunity by choosing an active status before scheduling.');return;}
    if (action === 'follow-up') { window.openFollowupComposer?.({ customer_id: id, lead_id: customer.lead_id || customer.leadId || '' }); return; }
    if (action === 'edit') {
      if (currentCustomer()?.id !== id) await openCustomer(id);
      if (currentCustomer()?.id === id) { state.customerModule.editing = true; render(); }
      return;
    }
    if (action === 'cancel-edit') { state.customerModule.editing = false; render(); return; }
    if (action === 'note') { state.customerModule.tab = 'notes'; await openCustomer(id); return; }
    if (action === 'status') { state.customerModule.tab = 'overview'; await openCustomer(id); return; }
    if (action === 'lead') { const linkedLead = customer.lead_id || customer.leadId; if (linkedLead) await openLead(linkedLead); else showToast('No linked lead is available for this customer.'); }
  }

  document.addEventListener('click', event => {
    const cleanup = event.target.closest('[data-customer-module-cleanup]'); if (cleanup) { event.preventDefault(); cleanupUnusedLeads(); return; }
    const row = event.target.closest('[data-customer-module-row]');
    if (row && !event.target.closest('button, a, input, select, textarea, summary, details')) { openCustomer(row.dataset.customerModuleRow); return; }
    const close = event.target.closest('[data-customer-module-close]'); if (close) { state.drawer = null; state.customerDetail = null; render(); return; }
    const open = event.target.closest('[data-customer-module-open]'); if (open) { event.preventDefault(); openCustomer(open.dataset.customerModuleOpen); return; }
    const tab = event.target.closest('[data-customer-module-tab]'); if (tab) { state.customerModule.filters.status = tab.dataset.customerModuleTab || ''; state.customerModule.pagination.page = 1; refreshCustomers(); return; }
    const drawerTab = event.target.closest('[data-customer-module-drawer-tab]'); if (drawerTab) { state.customerModule.tab = drawerTab.dataset.customerModuleDrawerTab; render(); return; }
     const reset = event.target.closest('[data-customer-module-reset]'); if (reset) { state.customerModule.filters = { search: '', status: '', source: '', city: '', clientType: '', interestedIn: '', priority: '', agentId: '', dateRange: 'all', startDate: '', endDate: '' }; state.customerModule.pagination.page = 1; refreshCustomers(); return; }
    const dateApply = event.target.closest('[data-date-apply="customers"]'); if (dateApply) { state.customerModule.pagination.page = 1; refreshCustomers(); return; }
    const reload = event.target.closest('[data-customer-module-reload]'); if (reload) refreshCustomers();
    const exportButton = event.target.closest('[data-customer-module-export]'); if (exportButton) exportCustomers();
    const reconcile = event.target.closest('[data-customer-module-reconcile]'); if (reconcile) reconcileCustomerProfiles();
    const action = event.target.closest('[data-customer-module-action]'); if (action) { event.preventDefault(); customerAction(action.dataset.customerModuleAction, action.dataset.customerId); }
  });
  document.addEventListener('keydown', event => { const row = event.target.closest('[data-customer-module-row]'); if (row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openCustomer(row.dataset.customerModuleRow); } });
  document.addEventListener('input', event => { const input = event.target.closest('[data-customer-module-search]'); if (input) { const snapshot = AureumSearch.capture(input); state.customerModule.filters.search = input.value; state.customerModule.pagination.page = 1; render(); AureumSearch.restore('[data-customer-module-search]', snapshot); window.clearTimeout(window.__aureumCustomerSearchTimer); window.__aureumCustomerSearchTimer = window.setTimeout(() => refreshCustomers(), 300); } });
  document.addEventListener('change', event => { const input = event.target;
    if (input.matches('#customer-module-edit-form select[name="property_type"]')) {
      const field = input.closest('form').querySelector('[data-customer-other-property]');
      const other = field.querySelector('input');
      const enabled = input.value === 'Other';
      field.hidden = !enabled; other.disabled = !enabled; other.required = enabled;
      if (!enabled) other.value = '';
      return;
    }
     const filters = state.customerModule.filters; if (input.matches('[data-customer-module-source]')) filters.source = input.value; if (input.matches('[data-customer-module-city]')) filters.city = input.value; if (input.matches('[data-customer-module-client-type]')) filters.clientType = input.value; if (input.matches('[data-customer-module-interest]')) filters.interestedIn = input.value; if (input.matches('[data-customer-module-priority]')) filters.priority = input.value; if (input.matches('[data-customer-module-agent]')) filters.agentId = input.value; if (input.matches('[data-date-filter="customers"]')) { filters.dateRange = input.value; filters.startDate = ''; filters.endDate = ''; state.customerModule.pagination.page = 1; if (input.value !== 'custom') refreshCustomers(); else render(); return; } if (input.matches('[data-date-start="customers"]')) filters.startDate = input.value; if (input.matches('[data-date-end="customers"]')) filters.endDate = input.value; if (input.matches('[data-customer-module-source], [data-customer-module-city], [data-customer-module-client-type], [data-customer-module-interest], [data-customer-module-priority], [data-customer-module-agent]')) { state.customerModule.pagination.page = 1; refreshCustomers(); } });
  document.addEventListener('submit', event => {
    const form = event.target;
    if (form.matches('#customer-module-note-form')) { event.preventDefault(); const id = currentCustomer()?.id; const data = Object.fromEntries(new FormData(form).entries()); if (!id) return; apiFetch(`/api/customers/${id}/notes`, { method: 'POST', body: JSON.stringify(data) }).then(() => { showToast('Customer note added'); return openCustomer(id); }).then(refreshCustomers).catch(error => showToast(`Unable to add note: ${error.message}`)); }
    if (form.matches('#customer-module-status-form')) { event.preventDefault(); const id = currentCustomer()?.id; const data = Object.fromEntries(new FormData(form).entries()); if (!id) return; apiFetch(`/api/customers/${id}/status`, { method: 'PATCH', body: JSON.stringify(data) }).then(() => { showToast('Customer status updated'); return openCustomer(id); }).then(refreshCustomers).catch(error => showToast(`Unable to update customer status: ${error.message}`)); }
    if (form.matches('#customer-module-edit-form')) { event.preventDefault(); const id = currentCustomer()?.id; if (!id) return; const formData = new FormData(form); const raw = Object.fromEntries(formData.entries()); raw.tags = normalizeTags(formData.getAll('tags')); if (raw.property_type === 'Other') { raw.property_type = String(raw.property_type_other || '').trim(); if (!raw.property_type) { showToast('Specify the property type before saving'); return; } } delete raw.property_type_other; const payload = { ...raw, tags: normalizeTags(raw.tags) }; apiFetch(`/api/customers/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }).then(() => { state.customerModule.editing = false; showToast('Customer profile updated'); return openCustomer(id); }).then(refreshCustomers).catch(error => showToast(`Unable to update customer: ${error.message}`)); }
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
  function actionMenu(customer) {
    const id = escape(customer.id);
    return `<details class="customer-action-menu"><summary class="table-action" aria-label="Actions for ${escape(customerName(customer))}">Actions <span aria-hidden="true">?</span></summary><div class="customer-action-options"><button data-customer-module-open="${id}">Open profile</button><button data-customer-module-action="edit" data-customer-id="${id}">Edit customer</button><button data-customer-module-action="call" data-customer-id="${id}">Call</button><button data-customer-module-action="whatsapp" data-customer-id="${id}">WhatsApp</button><button data-customer-module-action="note" data-customer-id="${id}">Add note</button><button data-customer-module-action="add-task" data-customer-id="${id}">Add task</button><button data-customer-module-action="task-history" data-customer-id="${id}">Task history</button><button data-customer-module-action="status" data-customer-id="${id}">Change status</button>${customer.lead_id ? `<button data-customer-module-action="lead" data-customer-id="${id}">Open linked lead</button>` : ''}</div></details>`;
  }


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
  const baseCustomerRegistryRenderer = renderCustomersModule;
  renderCustomersModule = function renderCustomersWithNeedsActionCard() {
    const html = baseCustomerRegistryRenderer();
    const records = typeof visibleCustomers === 'function' ? visibleCustomers() : (state.customers?.items || []);
    const noActivity = records.filter(customer => Boolean(customer.needs_action)).length;
    return html.replace('<section class="grid grid-4 customer-summary-grid">', `<section class="grid grid-4 customer-summary-grid">${summaryCard('New / No Activity', noActivity, 'Current page - needs first action', noActivity ? 'warning' : '')}`);
  };
  document.addEventListener('click', event => {
    const action = event.target.closest?.('[data-customer-module-action="add-task"], [data-customer-module-action="task-history"]');
    if (!action) return;
    event.preventDefault();
    const id = action.dataset.customerId || '';
    const customer = (state.customers?.items || []).find(item => String(item.id) === String(id)) || {};
    window.AureumTaskNavigation?.openForRecord?.({ customerId: id, leadId: customer.lead_id || customer.leadId || '', view: action.dataset.customerModuleAction === 'task-history' ? 'history' : 'add' });
  });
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
