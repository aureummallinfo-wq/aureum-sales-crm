(function () {
  'use strict';

  const esc = value => window.AureumUI?.escape ? window.AureumUI.escape(String(value ?? '')) : String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  const safeDate = value => value ? (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(value) : new Date(value).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', hour12: true })) : '-';
  const display = value => value === null || value === undefined || String(value).trim() === '' ? '-' : esc(value);
  const metaContactMarkup = item => {
    const privacy = window.AureumContactPrivacy;
    if (!privacy) return '<span class="contact-private contact-private-empty">Number hidden</span>';
    return privacy.renderList([
      { label: 'Phone', value: item?.phone, normalizedValue: item?.phone ? item?.normalized_phone : '' },
      { label: 'WhatsApp', value: item?.whatsapp_number, normalizedValue: !item?.phone ? item?.normalized_phone : '' }
    ], { ...privacy.permissions(item), emptyLabel: 'Phone missing' });
  };
  const rawValue = (item, ...keys) => {
    const raw = item?.raw_payload && typeof item.raw_payload === 'object' ? item.raw_payload : {};
    for (const key of keys) {
      const value = item?.[key] ?? raw?.[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return value;
    }
    const normalizeKey = value => String(value || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const normalizedKeys = new Set(keys.map(normalizeKey));
    const match = Object.entries(raw).find(([key, value]) => normalizedKeys.has(normalizeKey(key)) && value !== undefined && value !== null && String(value).trim() !== '');
    if (match) return match[1];
    return '';
  };
  const statusTone = value => ({ 'Pending review': 'warning', Reviewed: 'neutral', 'Sent to CRM': 'success', Rejected: 'danger', Failed: 'danger', Sent: 'success', 'Ready for Meta': 'warning', Queued: 'warning' }[value] || 'neutral');
  const metaStatus = value => `<span class="badge badge-${statusTone(value)}">${esc(value || 'Pending review')}</span>`;
  const phoneQualityLabel = value => ({ too_long: 'Phone Too Long', incomplete: 'Incomplete Phone', invalid_format: 'Invalid Phone', missing: 'Phone Missing', valid: 'Valid Phone' }[value] || 'Phone Not Checked');
  const qualityBadges = item => {
    const badges = [];
    if (item?.duplicate_review_status === 'Not a duplicate') badges.push('<span class="badge badge-neutral">Not a Duplicate</span>');
    else if (item?.duplicate_status === 'Duplicate' || item?.duplicate_review_status === 'Confirmed duplicate' || item?.duplicate_review_status === 'Merged') badges.push('<span class="badge badge-danger">Duplicate Lead</span>');
    else if (item?.duplicate_status === 'Possible duplicate') badges.push('<span class="badge badge-warning">Possible Duplicate</span>');
    if (['too_long', 'incomplete', 'invalid_format'].includes(item?.phone_validation_status)) badges.push(`<span class="badge badge-danger">${esc(phoneQualityLabel(item.phone_validation_status))}</span>`);
    return badges.length ? `<div class="meta-quality-badges">${badges.join('')}</div>` : '';
  };
  const sourceLabel = item => {
    const source = String(rawValue(item, 'source_label', 'source', 'source_channel', 'platform') || 'Meta').toLowerCase();
    if (source.includes('messenger')) return 'Meta - Messenger';
    if (source.includes('instagram')) return 'Meta - Instagram';
    if (source.includes('website')) return 'Website - Form';
    if (source.includes('whatsapp')) return 'WhatsApp - Organic';
    return 'Meta - Lead Ads';
  };
  const interestLabel = item => rawValue(item, 'interested_in', 'interest_category', 'interest') || 'Not provided';
  const budgetLabel = item => rawValue(item, 'budget', 'residential_budget', 'commercial_budget') || 'Budget pending';
  const paymentLabel = item => rawValue(item, 'payment_preference', 'payment_method') || 'Not provided';
  const attributionLabel = item => {
    const campaign = rawValue(item, 'campaign_name', 'campaign_id');
    const campaignId = rawValue(item, 'campaign_id');
    const adset = rawValue(item, 'adset_name', 'adset_id');
    const adsetId = rawValue(item, 'adset_id');
    const form = rawValue(item, 'form_name', 'form_id');
    const formId = rawValue(item, 'form_id');
    return `<b>${display(campaign || 'Campaign not provided')}</b>${campaignId ? `<div class="person-meta">Campaign ID: ${display(campaignId)}</div>` : ''}<div class="person-meta">${display(adset || 'Ad set not provided')}${adsetId ? ` · ${display(adsetId)}` : ''}</div><div class="person-meta">${display(form || 'Form not provided')}${formId ? ` · ${display(formId)}` : ''}</div>`;
  };
  const crmTagValues = item => (Array.isArray(item?.crm_tags) ? item.crm_tags : []).map(value => String(value || '').trim()).filter(Boolean);
  const crmTagsText = item => crmTagValues(item).join(', ') || 'No tags';
  const crmTagsMarkup = item => {
    const tags = crmTagValues(item);
    return tags.length ? `<div class="meta-crm-tags">${tags.map(tag => `<span class="lead-tag meta-crm-tag">${esc(tag)}</span>`).join('')}</div>` : '<div class="person-meta">No tags</div>';
  };
  const crmOwnerMarkup = item => item?.crm_lead_id
    ? `<b>${display(item.crm_assigned_agent || 'Unassigned')}</b>${item.crm_assigned_team ? `<div class="person-meta">${display(item.crm_assigned_team)}</div>` : ''}`
    : '<span class="person-meta">Not assigned</span>';
  const crmStatusMarkup = item => item?.crm_lead_id
    ? `${metaStatus(item.crm_status || 'CRM record')}<div class="person-meta">${display(item.crm_priority || 'Priority not set')}</div>${crmTagsMarkup(item)}`
    : '<span class="badge badge-neutral">Not in CRM</span><div class="person-meta">Approve and send to create the CRM record</div>';
  const statusOptions = ['Pending review', 'Reviewed', 'Sent to CRM', 'Rejected', 'Failed'];
  const metaCards = {
    pending: { label: 'Pending review', count: 'pendingReview', description: 'Needs a decision', tone: 'down' },
    sent: { label: 'Sent to CRM', count: 'sentToCrm', description: 'Linked or sent records', tone: 'up' },
    ready: { label: 'Ready for Meta', count: 'readyForMeta', description: 'Ready or queued for feedback', tone: 'up' },
    duplicate: { label: 'Duplicate leads', count: 'duplicateCount', description: 'Detected or confirmed matches', tone: 'down' }
  };
  const validMetaCard = key => Object.prototype.hasOwnProperty.call(metaCards, key);
  const activeMetaCard = () => validMetaCard(state.metaInbox.filters?.cardFilter) ? state.metaInbox.filters.cardFilter : '';
  const hasMetaFilters = () => Object.values(state.metaInbox.filters || {}).some(value => String(value || '').trim());
  const countLabel = value => Number.isSafeInteger(value) && value >= 0 ? value : '—';
  const sourceOptions = ['meta_lead_ads', 'meta_messenger', 'meta_instagram', 'website_form', 'website_chat', 'whatsapp', 'referral_partner', 'manual_entry', 'import', 'event_qr'];
  const sourceOptionLabel = value => ({ meta_lead_ads: 'Meta - Lead Ads', meta_messenger: 'Meta - Messenger', meta_instagram: 'Meta - Instagram', website_form: 'Website - Form', website_chat: 'Website - Chat', whatsapp: 'WhatsApp - Organic', referral_partner: 'Referral - Partner', manual_entry: 'Manual - Staff Entry', import: 'Import - CSV/Excel', event_qr: 'Event - QR Code' }[value] || value);
  const selectedMetaIds = () => new Set(Array.isArray(state.metaInbox.selectedIds) ? state.metaInbox.selectedIds.map(String) : []);
  const duplicateDecisionResolved = item => item?.duplicate_status === 'Unique' || ['Confirmed duplicate', 'Not a duplicate', 'Merged'].includes(item?.duplicate_review_status);
  const hasBlockingPhoneIssue = item => ['too_long', 'incomplete', 'invalid_format'].includes(item?.phone_validation_status);
  const canBulkSelect = item => Boolean(item && !item.crm_lead_id && item.review_status !== 'Sent to CRM' && item.review_status !== 'Rejected' && duplicateDecisionResolved(item) && !hasBlockingPhoneIssue(item));
  const canBulkDelete = item => Boolean(item && !item.crm_lead_id && item.review_status !== 'Sent to CRM' && item.duplicate_status === 'Duplicate' && ['Confirmed duplicate', 'Merged'].includes(item.duplicate_review_status));
const canImportHistoricalMeta = () => ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(String(state.role || '').toUpperCase());
  const metaAssignees = () => (state.leadModule?.agents || []).filter(item => ['Active', 'active', undefined].includes(item.status) && ['sales_agent', 'sales_manager'].includes(item.role));
  const ensureMetaAssignees = () => {
    if (!canImportHistoricalMeta() || state.leadModule?.agentsLoaded || state.leadModule?.agentsLoading) return;
    window.loadLeadAgents?.();
  };
  const metaAssigneeOptions = () => `<option value="">Keep current queue / unassigned</option>${metaAssignees().map(agent => `<option value="${esc(agent.id)}" ${String(state.metaInbox.bulkAgentId || '') === String(agent.id) ? 'selected' : ''}>${esc(agent.full_name || agent.fullName || agent.name)}${agent.team_name ? ` · ${esc(agent.team_name)}` : ''}</option>`).join('')}`;

  const metaCityOptions = () => {
    const filters = state.metaInbox.filters || {};
    const summaryCities = Array.isArray(state.metaInbox.summary?.cities) ? state.metaInbox.summary.cities : [];
    const itemCities = (state.metaInbox.items || []).map(item => String(item.city || '').trim()).filter(Boolean);
    const cities = [...new Map([...summaryCities, ...itemCities].map(city => [String(city).toLowerCase(), String(city)])).values()]
      .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }));
    return `<select class="select" data-meta-intake-city aria-label="Filter by city"><option value="">All cities</option>${cities.map(city => `<option value="${esc(city)}" ${String(filters.city || '').toLowerCase() === city.toLowerCase() ? 'selected' : ''}>${esc(city)}</option>`).join('')}</select>`;
  };

  function metaFilters() {
    const filters = state.metaInbox.filters || {};
    return `<div class="filter-bar meta-intake-filters">
      <div class="search-box meta-search">${icons.search}<input data-meta-intake-search value="${esc(filters.q || '')}" placeholder="Search name, phone, WhatsApp, email, Meta ID, campaign, ad set, or form" /></div>
      <select class="select" data-meta-intake-source aria-label="Meta intake source"><option value="">All sources</option>${sourceOptions.map(item => `<option value="${item}" ${filters.source === item ? 'selected' : ''}>${sourceOptionLabel(item)}</option>`).join('')}</select>
      <select class="select" data-meta-intake-status aria-label="Meta intake status"><option value="">All review statuses</option>${statusOptions.map(item => `<option value="${item}" ${filters.status === item ? 'selected' : ''}>${item}</option>`).join('')}</select>
      <select class="select" data-meta-intake-quality aria-label="Meta intake data quality"><option value="">All data quality</option><option value="duplicate" ${filters.quality === 'duplicate' ? 'selected' : ''}>Duplicate leads</option><option value="possible_duplicate" ${filters.quality === 'possible_duplicate' ? 'selected' : ''}>Possible duplicates</option><option value="invalid_phone" ${filters.quality === 'invalid_phone' ? 'selected' : ''}>Invalid phone numbers</option><option value="unique" ${filters.quality === 'unique' ? 'selected' : ''}>Unique valid leads</option></select>
      <select class="select" data-meta-intake-interest aria-label="Interested property"><option value="">All interests</option>${['Studio', '1-Bed Apartment', '2-Bed Apartment', 'Commercial Shop', 'Corporate Office', 'Food Court Space'].map(item => `<option value="${esc(item)}" ${filters.interest === item ? 'selected' : ''}>${esc(item)}</option>`).join('')}</select>
      <select class="select" data-meta-intake-client-type aria-label="Filter by client type"><option value="">All client types</option><option value="local" ${filters.clientType === 'local' ? 'selected' : ''}>Local</option><option value="international" ${filters.clientType === 'international' ? 'selected' : ''}>International</option><option value="unknown" ${filters.clientType === 'unknown' ? 'selected' : ''}>Unknown</option></select>
      ${metaCityOptions()}
      <input class="select" data-meta-intake-from type="date" value="${esc(filters.dateFrom || '')}" aria-label="Meta intake date from" />
      <input class="select" data-meta-intake-to type="date" value="${esc(filters.dateTo || '')}" aria-label="Meta intake date to" />
      <button class="btn btn-secondary btn-sm" data-meta-intake-clear>Clear</button>
    </div>`;
  }

  function metaTable(items) {
    if (!items.length) return hasMetaFilters()
      ? '<div class="empty-state" role="status"><strong>No Meta leads match these filters</strong><br/>Clear the selected card or adjust the other filters to see more records.</div>'
      : '<div class="empty-state" role="status"><strong>No Meta lead records yet</strong><br/>New staging records will appear here before CRM delivery.</div>';
    const selected = selectedMetaIds();
    const selectableItems = items.filter(canBulkSelect);
    const allSelectableSelected = selectableItems.length > 0 && selectableItems.every(item => selected.has(String(item.id)));
    return `<div class="table-wrap meta-table-scroll"><table class="meta-intake-table"><thead><tr><th class="meta-select-column"><input type="checkbox" data-meta-intake-select-all aria-label="Select all unsent Meta leads" ${allSelectableSelected ? 'checked' : ''} ${selectableItems.length ? '' : 'disabled'} /></th><th>Lead ID</th><th>Received</th><th class="meta-contact-column">Lead / Contact</th><th>Source</th><th>Interested property</th><th>Purpose</th><th>Budget</th><th>Payment</th><th class="meta-attribution-column">Attribution</th><th>CRM owner</th><th>CRM status / tags</th><th>Review status</th><th>Action</th></tr></thead><tbody>${items.map(item => {
      const id = item.id;
      const deliveryStatus = item.crm_lead_id ? metaStatus('Sent to CRM') : '<span class="badge badge-neutral">Not sent</span>';
      const feedbackStatus = ['Ready for Meta', 'Queued'].includes(item.feedback_status) ? `<div class="meta-table-substatus" title="Meta feedback status">${metaStatus(item.feedback_status)}</div>` : '';
      const selectable = canBulkSelect(item);
      const rowState = selected.has(String(id)) ? ' class="is-selected" aria-selected="true"' : '';
      return `<tr data-meta-staging-open="${esc(id)}"${rowState}>
        <td class="meta-select-column" data-label="Select"><input type="checkbox" data-meta-intake-select="${esc(id)}" aria-label="Select ${esc(item.full_name || 'Meta lead')}" ${selected.has(String(id)) ? 'checked' : ''} ${selectable ? '' : 'disabled'} /></td>
        <td data-label="Lead ID"><span class="meta-id" title="${esc(item.external_lead_id || id)}">${esc(String(item.external_lead_id || id).slice(-10))}</span></td>
        <td data-label="Received">${safeDate(item.submitted_at || item.created_at)}</td>
        <td class="meta-contact-column crm-contact-cell" data-label="Lead / Contact"><b>${display(item.full_name || 'Unnamed lead')}</b><div class="person-meta">${metaContactMarkup(item)}</div><div class="person-meta">${display(item.email || 'Email missing')}</div>${qualityBadges(item)}</td>
        <td data-label="Source"><span class="source-badge source-meta">${esc(sourceLabel(item))}</span></td>
        <td data-label="Interested property"><b>${display(interestLabel(item))}</b><div class="person-meta">${display(rawValue(item, 'property_type', 'residential_property_type', 'commercial_property_type'))}</div></td>
        <td data-label="Purpose">${display(rawValue(item, 'purpose', 'residential_investment_purpose', 'commercial_investment_purpose'))}</td>
        <td data-label="Budget">${display(budgetLabel(item))}</td>
        <td data-label="Payment">${display(paymentLabel(item))}</td>
        <td class="meta-attribution-column" data-label="Attribution">${attributionLabel(item)}</td>
        <td class="meta-crm-owner-column" data-label="CRM owner">${crmOwnerMarkup(item)}</td>
        <td class="meta-crm-status-column" data-label="CRM status / tags">${crmStatusMarkup(item)}</td>
        <td data-label="Review status">${metaStatus(item.review_status)}<div class="meta-table-substatus">${deliveryStatus}</div>${feedbackStatus}</td>
        <td data-label="Action"><button class="table-action" data-meta-staging-open-button="${esc(id)}">View details</button></td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
  }

  function renderMetaIntake() {
    const data = state.metaInbox; const items = data.items || [];
    const busy = Boolean(data.loading || data.retrying);
    // Counts are server totals, never estimates from the current 25-row page.
    const summary = busy || data.error ? {} : (data.summary || {});
    const total = countLabel(data.meta?.total);
    const dataQualitySummary = `<span class="badge badge-danger">${esc(countLabel(summary.duplicateCount))} duplicate matches</span><span class="badge badge-warning">${esc(countLabel(summary.invalidPhoneCount))} phone issues</span>`;
    const pager = !busy && !data.error && data.summary && total !== '—' && window.AureumPagination?.render(data.meta, 'meta-intake', { busy }) || '';
    const body = busy ? '<div class="empty-state" role="status">Checking for Meta intake records…</div>' : data.error ? `<div class="empty-state" role="alert"><strong>Meta intake could not be loaded</strong><br/>${esc(data.error)}<br/><button class="btn btn-secondary btn-sm" data-meta-intake-reload>Retry</button></div>` : `${metaTable(items)}${pager}`;
    ensureMetaAssignees();
    const selectedCount = selectedMetaIds().size;
    const deletableSelectedCount = [...selectedMetaIds()].filter(id => (items || []).some(item => String(item.id) === String(id) && canBulkDelete(item))).length;
    const deleteSelected = state.role === 'SUPER_ADMIN' && deletableSelectedCount ? `<button class="btn btn-danger btn-sm" data-meta-bulk-delete>Delete ${deletableSelectedCount} confirmed duplicate${deletableSelectedCount === 1 ? '' : 's'}</button>` : '';
    const bulkToolbar = selectedCount && !busy && !data.error ? `<div class="meta-bulk-toolbar" role="status"><strong>${selectedCount} selected</strong><label class="meta-bulk-assignment"><span>Assign to</span><select data-meta-bulk-agent aria-label="Assign selected Meta leads">${metaAssigneeOptions()}</select></label><span class="meta-bulk-help">Selected leads will appear in All Leads. Choose an agent to place them directly in that agent’s My Leads.</span><button class="btn btn-gold btn-sm" data-meta-bulk-send>Send to All Leads</button>${deleteSelected}<button class="btn btn-secondary btn-sm" data-meta-clear-selection>Clear selection</button></div>` : '';
    const selectedCard = activeMetaCard();
    const metricValue = value => busy ? '<span class="kpi-loading" aria-label="Loading">…</span>' : esc(countLabel(value));
    const card = (key, { label, count, description, tone }) => `<button type="button" class="card kpi-card meta-intake-kpi${selectedCard === key ? ' is-active' : ''}" data-meta-card="${key}" aria-pressed="${selectedCard === key}" aria-busy="${busy}"><span class="kpi-label">${esc(label)}</span><span class="kpi-value">${metricValue(summary[count])}</span><span class="kpi-foot"><span class="trend-${tone}">${esc(description)}</span></span></button>`;
    const loadLabel = busy ? 'Loading matching leads…' : data.error ? 'Matching count unavailable' : total === '—' || !data.summary ? 'Matching count pending' : `${total} matching ${total === 1 ? 'lead' : 'leads'} · ${items.length} visible${data.refreshing ? ' · Refreshing' : ''}`;
    const resultsSummary = `<div class="meta-intake-filter-results"><span class="meta-intake-result-count" data-meta-intake-matches role="status" aria-live="polite">${selectedCard ? `${esc(metaCards[selectedCard].label)} · ` : ''}${esc(loadLabel)}</span>${selectedCard ? `<button type="button" class="btn btn-secondary btn-sm" data-meta-card-clear aria-label="Clear ${esc(metaCards[selectedCard].label)} card filter">Clear card</button>` : ''}</div>`;
    const importAction = canImportHistoricalMeta() ? '<button class="btn btn-gold" data-meta-historical-import>Import historical leads</button>' : '';
    return pageHeader('Pre-CRM review queue', 'Meta Intake', 'Review Meta leads, add the business outcome, and send approved records into the CRM.', `${importAction}<button class="btn btn-secondary" data-meta-intake-reload>Refresh</button>`) + `<section class="grid grid-4 meta-intake-kpis" aria-label="Meta Intake card filters">${Object.entries(metaCards).map(([key, definition]) => card(key, definition)).join('')}</section><section class="card table-card meta-intake-card" style="margin-top:18px"><div class="section-title"><div><div class="eyebrow">Meta lead staging</div><h3>Review before CRM</h3><p>Raw Meta data is retained for reconciliation. Internal notes stay in the CRM; Meta receives only approved outcome signals through the later Conversions API step.</p></div><div class="meta-quality-summary">${dataQualitySummary}</div></div>${metaFilters()}${resultsSummary}${bulkToolbar}${body}</section>${renderMetaHistoricalImportDialog()}`;
  }

  function renderMetaHistoricalImportDialog() {
    const dialog = state.metaInbox.importDialog;
    if (!dialog) return '';
    const total = Number(dialog.total || dialog.records?.length || 0);
    const progress = total ? Math.min(100, Math.round((Number(dialog.completed || 0) / total) * 100)) : 0;
    const busy = Boolean(dialog.importing);
    const fileLabel = dialog.fileName ? esc(dialog.fileName) : 'No file selected';
    const result = dialog.result ? `<p class="form-hint">Staged ${dialog.result.staged || 0} of ${dialog.result.requested || total} records.${dialog.result.failed ? ` ${dialog.result.failed} records need review.` : ''}</p>` : '';
    return `<div class="import-dialog-backdrop" data-meta-import-close><section class="import-dialog" role="dialog" aria-modal="true" aria-labelledby="meta-import-title" onclick="event.stopPropagation()"><div class="drawer-header"><div><div class="eyebrow">Historical Meta recovery</div><h2 id="meta-import-title">Import into Meta Intake</h2><p class="page-subtitle">Records are added as Pending review. Nothing is sent to All Leads automatically.</p></div><button class="drawer-close" type="button" data-meta-import-close aria-label="Close">×</button></div><div class="drawer-section"><p><b>${fileLabel}</b></p>${total ? `<p class="form-hint">${total} records ready. Existing Meta IDs are idempotent, so the same record will not create a second staging row.</p>` : '<p class="form-hint">Choose a JSON file containing an array of raw Meta lead records.</p>'}${busy ? `<div class="meta-import-progress" role="status">Importing ${dialog.completed || 0} of ${total} records (${progress}%)…</div>` : result}</div><div class="drawer-action-row">${busy ? '' : '<button class="btn btn-secondary" type="button" data-meta-import-choose>Choose JSON file</button>'}${!busy && total ? '<button class="btn btn-gold" type="button" data-meta-import-start>Start import</button>' : ''}<button class="btn btn-secondary" type="button" data-meta-import-close>${busy ? 'Run in background' : 'Cancel'}</button></div></section></div>`;
  }

  function chooseHistoricalMetaFile() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json';
    input.addEventListener('change', async () => {
      const file = input.files?.[0]; if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const records = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.records) ? parsed.records : []);
        if (!records.length) throw new Error('The JSON file must contain an array of Meta lead records.');
        if (records.length > 5000) throw new Error('Import up to 5,000 records in one recovery run.');
        state.metaInbox.importDialog = { fileName: file.name, records, total: records.length, completed: 0, importing: false, result: null };
        render();
      } catch (error) { showToast(error.message || 'The Meta history file could not be read.'); }
    });
    input.click();
  }

  async function importHistoricalMetaLeads() {
    const dialog = state.metaInbox.importDialog; if (!dialog?.records?.length || dialog.importing) return;
    dialog.importing = true; dialog.completed = 0; dialog.result = null; render();
    const totalResult = { requested: dialog.records.length, staged: 0, failed: 0 };
    try {
      for (let offset = 0; offset < dialog.records.length; offset += 50) {
        const batch = dialog.records.slice(offset, offset + 50);
        const response = await apiFetch('/api/meta/staging/bulk-import', { method: 'POST', body: JSON.stringify({ records: batch }) });
        totalResult.staged += Number(response.meta?.staged || response.data?.length || 0);
        totalResult.failed += Number(response.meta?.failed || 0);
        dialog.completed = Math.min(dialog.records.length, offset + batch.length); render();
      }
      dialog.importing = false; dialog.result = totalResult;
      await loadMetaIntake(true);
      showToast(`Historical import complete: ${totalResult.staged} records staged for review.`);
    } catch (error) {
      dialog.importing = false; dialog.result = totalResult; showToast(error.message || 'Historical Meta import failed.');
    } finally { render(); }
  }

  function detailValue(label, value) { return `<div class="detail-field"><div class="detail-label">${esc(label)}</div><div class="detail-value">${display(value)}</div></div>`; }
  function contactDetailValue(label, value, item, normalizedValue = '') {
    const privacy = window.AureumContactPrivacy;
    const markup = privacy
      ? privacy.render(value, { ...privacy.permissions(item), label, normalizedValue })
      : '<span class="contact-private contact-private-empty">Number hidden</span>';
    return `<div class="detail-field"><div class="detail-label">${esc(label)}</div><div class="detail-value">${markup}</div></div>`;
  }
  function detailGrid(fields) { return `<div class="meta-detail-grid">${fields.join('')}</div>`; }
  function editField(label, name, value, type = 'text') { return `<div class="form-field"><label for="meta-edit-${esc(name)}">${esc(label)}</label><input id="meta-edit-${esc(name)}" name="${esc(name)}" type="${esc(type)}" value="${esc(value ?? '')}" /></div>`; }
  function editGrid(fields) { return `<div class="form-grid meta-edit-grid">${fields.join('')}</div>`; }
  function metaSection(title, accessory, content, open = false, className = '') {
    const classes = ['meta-drawer-section', className].filter(Boolean).join(' ');
    return `<details class="${classes}"${open ? ' open' : ''}><summary class="meta-drawer-section-summary"><span class="meta-drawer-section-title"><span class="meta-drawer-section-chevron" aria-hidden="true">›</span><span>${title}</span></span><span class="meta-drawer-section-accessory">${accessory}</span></summary><div class="meta-drawer-section-content">${content}</div></details>`;
  }

  function renderMetaStagingDrawer() {
    const item = state.metaInbox.selected;
    if (!item) return `<div class="drawer-backdrop meta-intake-backdrop" data-close-drawer></div><aside class="drawer meta-intake-drawer"><div class="drawer-header"><div><div class="eyebrow">Meta intake</div><h2>Loading lead…</h2></div><button class="drawer-close" data-close-drawer aria-label="Close details">${icons.close}</button></div><div class="empty-state">Loading the staged Meta lead.</div></aside>`;
    const p = item.raw_payload || {};
    const displayPayload = window.AureumContactPrivacy?.redactPayload
      ? window.AureumContactPrivacy.redactPayload(p)
      : { contact_data: '[hidden because privacy controls are unavailable]' };
    const field = (...keys) => rawValue(item, ...keys);
    const feedback = item.feedback_status && item.feedback_status !== 'Not queued' ? metaStatus(item.feedback_status) : '<span class="badge badge-neutral">Not queued</span>';
    const duplicateMatchName = item.duplicate_match_name || item.duplicate_match_staging_name || '';
    const duplicateMatchId = item.duplicate_match_lead_id || item.duplicate_of_staging_id || '';
    const duplicateDecision = item.duplicate_status !== 'Unique'
      ? `<div class="meta-duplicate-actions"><button class="btn btn-secondary btn-sm" type="button" data-meta-duplicate-decision="Confirmed duplicate">Confirm duplicate</button><button class="btn btn-secondary btn-sm" type="button" data-meta-duplicate-decision="Not a duplicate">Not a duplicate</button>${item.duplicate_match_lead_id ? `<button class="table-action" type="button" data-meta-original-lead="${esc(item.duplicate_match_lead_id)}">View original lead</button>` : ''}</div>`
      : '';
    return `<div class="drawer-backdrop meta-intake-backdrop" data-close-drawer></div><aside class="drawer meta-intake-drawer" aria-label="Meta lead details">
      <div class="drawer-header"><div><div class="eyebrow">Meta lead review</div><h2>${display(item.full_name || 'Unnamed lead')}</h2><p class="page-subtitle">${metaStatus(item.review_status)} <span class="drawer-separator">·</span> ${esc(sourceLabel(item))}</p></div><button class="drawer-close" data-close-drawer aria-label="Close details">${icons.close}</button></div>
      <form id="meta-staging-review-form">
        ${metaSection('Lead & contact', `<span class="source-badge source-meta">${esc(sourceLabel(item))}</span>`, `${detailGrid([detailValue('Internal CRM ID', item.id), detailValue('Meta Lead ID', item.external_lead_id)])}${editGrid([editField('Full name', 'full_name', item.full_name), editField('Phone number', 'phone', item.phone), editField('WhatsApp number', 'whatsapp_number', item.whatsapp_number), editField('Email', 'email', item.email, 'email'), editField('City', 'city', item.city), editField('Country', 'country', field('country')), editField('Area / address', 'area', item.area), editField('Active contact', 'active_contact', field('active_contact', 'any_active_contact')), editField('Consent', 'consent_status', field('consent_status') || 'Not captured')])}`, true)}
        ${metaSection('Data quality', qualityBadges(item) || '<span class="badge badge-success">No issue detected</span>', `${detailGrid([contactDetailValue('Original phone', item.phone || item.whatsapp_number, item), contactDetailValue('Normalized phone', item.normalized_phone, item, item.normalized_phone), detailValue('Phone validation', phoneQualityLabel(item.phone_validation_status)), detailValue('Validation reason', item.phone_validation_reason), detailValue('Duplicate status', item.duplicate_status), detailValue('Review decision', item.duplicate_review_status), detailValue('Matching record', duplicateMatchName || duplicateMatchId), detailValue('Duplicate reason', item.duplicate_reason)])}${duplicateDecision}`, item.duplicate_status !== 'Unique' || ['too_long', 'incomplete', 'invalid_format'].includes(item.phone_validation_status), 'meta-quality-section')}
        ${metaSection('Client qualification', '<span class="detail-hint">Correct missing or incorrectly mapped Meta answers before sending</span>', editGrid([editField('Interested in', 'interested_in', field('interested_in', 'interest_category', 'interest', 'what_are_you_interested_in?', 'what_are_you_interested_in?_')), editField('Property type', 'property_type', field('property_type', 'residential_property_type', 'commercial_property_type')), editField('Commercial property type', 'commercial_property_type', field('commercial_property_type')), editField('Residential budget', 'residential_budget', field('residential_budget', 'budget_residential')), editField('Commercial budget', 'commercial_budget', field('commercial_budget', 'budget_commercial')), editField('Purpose of investment', 'purpose', field('purpose', 'residential_investment_purpose', 'purpose_of_investment')), editField('Commercial purpose', 'commercial_investment_purpose', field('commercial_investment_purpose', 'purpose_commercial')), editField('Investment type', 'investment_type', field('investment_type', 'select_your_investment_')), editField('Down payment', 'down_payment', field('down_payment', 'how_much_down_payment_you_can_pay', 'how_much_down_payment_you_can_manage?')), editField('Preferred contact', 'preferred_contact_method', field('preferred_contact_method', 'best_contact_method')), editField('Payment preference', 'payment_preference', field('payment_preference', 'payment_method')), editField('Purchase timeline', 'buying_timeline', field('buying_timeline', 'purchase_timeline')), editField('Site visit interest', 'site_visit_interest', field('site_visit_interest'))]))}
        ${metaSection('Meta attribution', '<span class="detail-hint">Correct attribution when Zapier or Meta sends incomplete labels</span>', editGrid([editField('Source medium', 'source_medium', field('source_medium') || (sourceLabel(item).includes('Lead Ads') ? 'Paid' : 'Organic')), editField('Campaign name', 'campaign_name', field('campaign_name')), editField('Campaign ID', 'campaign_id', field('campaign_id')), editField('Ad set name', 'adset_name', field('adset_name')), editField('Ad set ID', 'adset_id', field('adset_id')), editField('Ad name', 'ad_name', field('ad_name')), editField('Ad ID', 'ad_id', field('ad_id')), editField('Form name', 'form_name', field('form_name')), editField('Form ID', 'form_id', field('form_id')), editField('Page ID', 'page_id', field('page_id')), editField('Platform', 'platform', field('platform') || 'Meta')]))}
        ${metaSection('CRM processing', feedback, detailGrid([detailValue('Review status', item.review_status), detailValue('CRM delivery', item.crm_lead_id ? 'Sent to CRM' : 'Not sent'), detailValue('Assigned sales agent', item.crm_lead_id ? (item.crm_assigned_agent || 'Unassigned') : 'Not assigned'), detailValue('Assigned team', item.crm_assigned_team || 'Not assigned'), detailValue('CRM status', item.crm_lead_id ? (item.crm_status || 'Not set') : 'Not in CRM'), detailValue('CRM priority', item.crm_priority || 'Not set'), detailValue('CRM tags', item.crm_lead_id ? crmTagsText(item) : 'Not in CRM'), detailValue('CRM lead ID', item.crm_lead_legacy_id || item.crm_lead_id), detailValue('Ingested via', field('ingested_via') || 'n8n webhook'), detailValue('Reviewed by', item.reviewer_name), detailValue('Reviewed at', item.reviewed_at ? safeDate(item.reviewed_at) : '-'), detailValue('Received at', safeDate(item.submitted_at || item.created_at)), detailValue('Last updated', safeDate(item.updated_at))]), false, 'meta-processing-section')}
        ${metaSection('Review decision', '<span class="detail-hint">Internal notes are never sent to Meta</span>', `<div class="form-grid"><div class="form-field"><label>Review status</label><select name="review_status">${statusOptions.map(value => `<option ${item.review_status === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div><div class="form-field"><label>Outcome for Meta</label><select name="outcome"><option value="">Choose outcome</option>${['New','Contacted','Qualified','Hot','Follow-up','Closed Won','Not Interested'].map(value => `<option ${item.outcome === value ? 'selected' : ''}>${value}</option>`).join('')}</select></div><div class="form-field full"><label>Review notes</label><textarea name="review_notes" rows="4" placeholder="What did the team learn from this lead?">${esc(item.review_notes || '')}</textarea></div></div>`, false)}
        ${metaSection('Original Meta payload', '<span class="detail-hint">Raw data received from Meta/Zapier; contact numbers are masked in this view</span>', `<pre class="meta-payload-pre">${esc(JSON.stringify(displayPayload, null, 2))}</pre>`, false, 'meta-payload-section')}
        <div class="drawer-section meta-intake-actions"><button class="btn btn-secondary" type="submit">Save review</button>${item.review_status === 'Sent to CRM' ? '<span class="badge badge-success">CRM record created</span>' : item.review_status === 'Reviewed' && String(item.outcome || '').trim() ? (hasBlockingPhoneIssue(item) ? '<span class="detail-hint">Correct the phone number before sending.</span>' : !duplicateDecisionResolved(item) ? '<span class="detail-hint">Confirm whether this is a duplicate before sending.</span>' : `<button class="btn btn-gold" type="button" data-meta-send-crm="${esc(item.id)}">Approve & send to CRM</button>`) : '<span class="detail-hint">Save a Reviewed status and outcome before sending.</span>'}</div>
      </form>
    </aside>`;
  }

  function renderMetaIntakeState() {
    const focusedCard = document.activeElement?.closest?.('[data-meta-card]')?.dataset.metaCard;
    if (typeof window.renderWithSearchFocus === 'function') {
      window.renderWithSearchFocus('[data-meta-intake-search]');
    } else render();
    // Loading recreates the card buttons; keep keyboard navigation on the same card.
    if (validMetaCard(focusedCard)) document.querySelector(`[data-meta-card="${focusedCard}"]`)?.focus?.({ preventScroll: true });
  }

  function currentMetaRequestSignature() {
    const filters = state.metaInbox.filters || {};
    const pagination = state.metaInbox.pagination || {};
    return JSON.stringify({ filters: Object.entries(filters).sort(([left], [right]) => left.localeCompare(right)), page: pagination.page, pageSize: pagination.pageSize });
  }

  async function loadMetaIntake(force = false, retryAttempt = 0, options = {}) {
    if (!state.authUser || state.screen !== 'meta-inbox') return;
    window.clearTimeout?.(state.metaInbox.searchTimer);
    state.metaInbox.searchTimer = null;
    const silent = Boolean(options?.silent);
    state.metaInbox.startupLoadTriggered = true;
    const requestToken = (state.metaInbox.requestToken || 0) + 1;
    state.metaInbox.requestToken = requestToken;
    state.metaInbox.retryToken = requestToken;
    state.metaInbox.retrying = false;
    state.metaInbox.refreshing = true;
    state.metaInbox.loading = !silent;
    state.metaInbox.error = '';
    const filters = state.metaInbox.filters || {};
    const hasFilters = hasMetaFilters();
    const pagination = state.metaInbox.pagination = { page: 1, pageSize: 25, ...(state.metaInbox.pagination || {}) };
    const requestSignature = currentMetaRequestSignature();
    if (!silent) renderMetaIntakeState();
    try {
      const query = new URLSearchParams(Object.fromEntries(Object.entries({ ...filters, page: pagination.page, pageSize: pagination.pageSize }).filter(([, value]) => value)));
      // Meta Intake is a live staging queue. It must not cache an empty response
      // while Zapier/Meta is writing or committing a new record.
      const result = await apiFetch(`/api/meta/staging?${query.toString()}`, { cacheTtl: 0, ...(force ? { force: true } : {}) });
      if (requestToken !== state.metaInbox.requestToken || state.screen !== 'meta-inbox' || requestSignature !== currentMetaRequestSignature()) return;
      state.metaInbox.items = result.data || [];
      state.metaInbox.summary = result.summary || {};
      state.metaInbox.meta = result.meta || { page: pagination.page, pageSize: pagination.pageSize };
      state.metaInbox.lastLoadedAt = Date.now();
      state.metaInbox.lastCheckedAt = state.metaInbox.lastLoadedAt;
      state.metaInbox.version = String(result.meta?.version || result.summary?.version || '');
      const selectableIds = new Set(state.metaInbox.items.filter(canBulkSelect).map(item => String(item.id)));
      state.metaInbox.selectedIds = (state.metaInbox.selectedIds || []).filter(id => selectableIds.has(String(id)));
      const retryDelays = [500, 1000, 2000];
      if (!state.metaInbox.items.length && !hasFilters && retryAttempt < retryDelays.length) {
        state.metaInbox.retrying = true;
        const retryDelay = retryDelays[retryAttempt];
        window.setTimeout(() => {
          if (state.authUser && state.screen === 'meta-inbox' && !state.metaInbox.loading && !state.metaInbox.refreshing && state.metaInbox.retryToken === requestToken && currentMetaRequestSignature() === requestSignature) loadMetaIntake(true, retryAttempt + 1);
        }, retryDelay);
      } else {
        state.metaInbox.retrying = false;
      }
    } catch (error) {
      if (requestToken === state.metaInbox.requestToken && requestSignature === currentMetaRequestSignature() && state.screen === 'meta-inbox') {
        state.metaInbox.error = error.message;
        state.metaInbox.retrying = false;
      }
    } finally {
      if (requestToken === state.metaInbox.requestToken && requestSignature === currentMetaRequestSignature()) {
        state.metaInbox.loading = false;
        state.metaInbox.refreshing = false;
        if (state.screen === 'meta-inbox') renderMetaIntakeState();
      }
    }
  }

  function resetMetaFilterPage() {
    window.clearTimeout(state.metaInbox.searchTimer);
    state.metaInbox.searchTimer = null;
    state.metaInbox.pagination = { pageSize: 25, ...(state.metaInbox.pagination || {}), page: 1 };
    state.metaInbox.selectedIds = [];
    state.metaInbox.bulkAgentId = '';
  }

  function changeMetaCard(key) {
    if (key && !validMetaCard(key)) return;
    const filters = state.metaInbox.filters || (state.metaInbox.filters = {});
    const next = filters.cardFilter === key ? '' : key;
    // These two card dimensions replace conflicting ordinary controls. All
    // other filters (including form, search, source and date) remain intact.
    if (next === 'pending' || next === 'sent') filters.status = '';
    if (next === 'duplicate') filters.quality = '';
    filters.cardFilter = next;
    resetMetaFilterPage();
    loadMetaIntake();
  }

  async function openMetaStaging(id) {
    state.drawer = 'meta-staging'; state.metaInbox.selected = null; render();
    try { const result = await apiFetch(`/api/meta/staging/${encodeURIComponent(id)}`, { force: true }); state.metaInbox.selected = result.data; render(); } catch (error) { state.metaInbox.error = error.message; state.drawer = null; render(); }
  }

  async function bulkSendMetaLeads() {
    const ids = [...selectedMetaIds()].filter(id => (state.metaInbox.items || []).some(item => String(item.id) === String(id) && canBulkSelect(item)));
    if (!ids.length) return;
    const assignedAgentId = document.querySelector('[data-meta-bulk-agent]')?.value || '';
    const assignedAgent = metaAssignees().find(item => String(item.id) === String(assignedAgentId));
    const assignmentMessage = assignedAgent ? ` They will be assigned to ${assignedAgent.full_name || assignedAgent.fullName || assignedAgent.name}.` : ' They will remain in the current team queue or unassigned.';
    if (!window.confirm(`Send ${ids.length} selected lead${ids.length === 1 ? '' : 's'} to All Leads?${assignmentMessage}`)) return;
    const button = document.querySelector('[data-meta-bulk-send]');
    if (button) { button.disabled = true; button.textContent = 'Sending…'; }
    let sent = 0; const failed = [];
    for (const id of ids) {
      try { await apiFetch(`/api/meta/staging/${encodeURIComponent(id)}/send-to-crm`, { method: 'POST', body: JSON.stringify({ bulk_approve: true, outcome: 'New', assigned_agent_id: assignedAgentId || undefined }) }); sent += 1; }
      catch (error) { failed.push(error.message || 'Unable to send'); }
    }
    state.metaInbox.selectedIds = [];
    state.metaInbox.bulkAgentId = '';
    await loadMetaIntake();
    showToast(failed.length ? `${sent} sent to All Leads; ${failed.length} need review.` : `${sent} lead${sent === 1 ? '' : 's'} sent to All Leads.`);
  }

  async function bulkDeleteMetaLeads() {
    const ids = [...selectedMetaIds()].filter(id => (state.metaInbox.items || []).some(item => String(item.id) === String(id) && canBulkDelete(item)));
    if (!ids.length || !window.confirm(`Delete ${ids.length} confirmed duplicate Meta record${ids.length === 1 ? '' : 's'} from Meta Intake? The original CRM Lead will be preserved.`)) return;
    const button = document.querySelector('[data-meta-bulk-delete]');
    if (button) { button.disabled = true; button.textContent = 'Deleting…'; }
    try {
      const result = await apiFetch('/api/meta/staging/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) });
      state.metaInbox.selectedIds = [];
      await loadMetaIntake();
      showToast(`${result.meta?.deleted || 0} Meta lead${result.meta?.deleted === 1 ? '' : 's'} deleted.`);
    } catch (error) { showToast(error.message || 'Unable to delete the selected Meta leads.'); }
    finally { render(); }
  }

  function bindMetaIntakeEvents() {
    document.querySelectorAll('[data-meta-card]').forEach(element => element.addEventListener('click', () => changeMetaCard(element.dataset.metaCard)));
    document.querySelectorAll('[data-meta-card-clear]').forEach(element => element.addEventListener('click', () => {
      const previous = activeMetaCard();
      changeMetaCard('');
      if (previous) document.querySelector(`[data-meta-card="${previous}"]`)?.focus?.({ preventScroll: true });
    }));
    document.querySelectorAll('[data-meta-historical-import]').forEach(element => element.addEventListener('click', chooseHistoricalMetaFile));
    document.querySelectorAll('[data-meta-import-choose]').forEach(element => element.addEventListener('click', chooseHistoricalMetaFile));
    document.querySelectorAll('[data-meta-import-start]').forEach(element => element.addEventListener('click', importHistoricalMetaLeads));
    document.querySelectorAll('[data-meta-import-close]').forEach(element => element.addEventListener('click', event => { if (state.metaInbox.importDialog?.importing && event.target.matches('[data-meta-import-close]')) return; state.metaInbox.importDialog = null; render(); }));
    document.querySelectorAll('[data-meta-staging-open], [data-meta-staging-open-button]').forEach(element => element.addEventListener('click', event => { event.stopPropagation(); openMetaStaging(element.dataset.metaStagingOpen || element.dataset.metaStagingOpenButton); }));
    document.querySelectorAll('[data-meta-intake-select]').forEach(element => element.addEventListener('click', event => event.stopPropagation()));
    document.querySelectorAll('[data-meta-intake-select]').forEach(element => element.addEventListener('change', event => { const id = String(event.target.dataset.metaIntakeSelect); const selected = selectedMetaIds(); event.target.checked ? selected.add(id) : selected.delete(id); state.metaInbox.selectedIds = [...selected]; render(); }));
    const selectAll = document.querySelector('[data-meta-intake-select-all]'); if (selectAll) selectAll.addEventListener('change', event => { const selected = selectedMetaIds(); (state.metaInbox.items || []).filter(canBulkSelect).forEach(item => event.target.checked ? selected.add(String(item.id)) : selected.delete(String(item.id))); state.metaInbox.selectedIds = [...selected]; render(); });
    document.querySelectorAll('[data-meta-bulk-send]').forEach(element => element.addEventListener('click', bulkSendMetaLeads));
    document.querySelectorAll('[data-meta-bulk-agent]').forEach(element => element.addEventListener('change', event => { state.metaInbox.bulkAgentId = event.target.value; render(); }));
    document.querySelectorAll('[data-meta-bulk-delete]').forEach(element => element.addEventListener('click', bulkDeleteMetaLeads));
    document.querySelectorAll('[data-meta-clear-selection]').forEach(element => element.addEventListener('click', () => { state.metaInbox.selectedIds = []; render(); }));
    document.querySelectorAll('[data-meta-intake-reload]').forEach(element => element.addEventListener('click', () => loadMetaIntake(true)));
    document.querySelectorAll('[data-meta-intake-clear]').forEach(element => element.addEventListener('click', () => { state.metaInbox.filters = { q: '', status: '', source: '', interest: '', quality: '', clientType: '', city: '', formId: '', dateFrom: '', dateTo: '', cardFilter: '' }; resetMetaFilterPage(); loadMetaIntake(); }));
    const search = document.querySelector('[data-meta-intake-search]'); if (search) search.addEventListener('input', event => {
      const snapshot = window.AureumSearch?.capture?.(event.target);
      state.metaInbox.filters.q = event.target.value;
      resetMetaFilterPage();
      // Immediately invalidate older requests and their retries while typing.
      // Otherwise an older response may display wrong counts during debounce.
      state.metaInbox.requestToken = (state.metaInbox.requestToken || 0) + 1;
      state.metaInbox.retryToken = state.metaInbox.requestToken;
      state.metaInbox.loading = true;
      state.metaInbox.retrying = false;
      state.metaInbox.error = '';
      render(); window.AureumSearch?.restore?.('[data-meta-intake-search]', snapshot);
      state.metaInbox.searchTimer = window.setTimeout(() => loadMetaIntake(), 300);
    });
    const bindFilter = (selector, key) => { const element = document.querySelector(selector); if (element) element.addEventListener('change', event => {
      const filters = state.metaInbox.filters;
      filters[key] = event.target.value;
      if ((key === 'status' && ['pending', 'sent'].includes(filters.cardFilter)) || (key === 'quality' && filters.cardFilter === 'duplicate')) filters.cardFilter = '';
      resetMetaFilterPage(); loadMetaIntake();
    }); };
    bindFilter('[data-meta-intake-source]', 'source'); bindFilter('[data-meta-intake-status]', 'status'); bindFilter('[data-meta-intake-quality]', 'quality'); bindFilter('[data-meta-intake-interest]', 'interest'); bindFilter('[data-meta-intake-client-type]', 'clientType'); bindFilter('[data-meta-intake-city]', 'city'); bindFilter('[data-meta-intake-from]', 'dateFrom'); bindFilter('[data-meta-intake-to]', 'dateTo');
    const form = document.querySelector('#meta-staging-review-form'); if (form) form.addEventListener('submit', async event => { event.preventDefault(); try { const data = Object.fromEntries(new FormData(form).entries()); if (data.outcome) data.feedback_status = 'Ready for Meta'; const result = await apiFetch(`/api/meta/staging/${encodeURIComponent(state.metaInbox.selected.id)}`, { method: 'PATCH', body: JSON.stringify(data) }); state.metaInbox.selected = result.data; showToast('Meta intake review saved'); await loadMetaIntake(); } catch (error) { showToast(error.message); } });
    document.querySelectorAll('[data-meta-duplicate-decision]').forEach(button => button.addEventListener('click', async () => { try { const result = await apiFetch(`/api/meta/staging/${encodeURIComponent(state.metaInbox.selected.id)}`, { method: 'PATCH', body: JSON.stringify({ duplicate_review_status: button.dataset.metaDuplicateDecision }) }); state.metaInbox.selected = result.data; showToast(button.dataset.metaDuplicateDecision === 'Not a duplicate' ? 'Marked as a separate lead' : 'Duplicate confirmed'); await loadMetaIntake(); } catch (error) { showToast(error.message); } }));
    document.querySelectorAll('[data-meta-original-lead]').forEach(button => button.addEventListener('click', () => { state.drawer = null; navigate('leads'); openLead(button.dataset.metaOriginalLead); }));
    document.querySelectorAll('[data-meta-send-crm]').forEach(button => button.addEventListener('click', async () => { if (!window.confirm('Approve this reviewed Meta lead and send it to the CRM?')) return; try { const result = await apiFetch(`/api/meta/staging/${encodeURIComponent(button.dataset.metaSendCrm)}/send-to-crm`, { method: 'POST', body: '{}' }); state.metaInbox.selected = result.data; showToast('Lead sent to CRM'); await loadMetaIntake(); } catch (error) { showToast(error.message); } }));
  }

  window.renderMetaIntake = renderMetaIntake;
  window.renderMetaStagingDrawer = renderMetaStagingDrawer;
  window.loadMetaIntake = loadMetaIntake;
  const previousRenderDrawer = renderDrawer;
  renderDrawer = function renderMetaAwareDrawer() { if (state.drawer === 'meta-staging') return renderMetaStagingDrawer(); return previousRenderDrawer(); };
  const previousBind = bind;
  bind = function bindWithMetaIntake() { previousBind(); bindMetaIntakeEvents(); };
  if (window.AureumPagination && !window.__aureumMetaPagerBound) {
    window.__aureumMetaPagerBound = true;
    window.AureumPagination.attach(document, 'meta-intake', () => state.metaInbox.meta || state.metaInbox.pagination, ({ page, pageSize }) => {
      resetMetaFilterPage(); state.metaInbox.pagination = { page, pageSize }; loadMetaIntake();
    });
  }
  window.setTimeout(() => { if (state.authUser && state.ready && state.screen === 'meta-inbox' && !state.metaInbox.startupLoadTriggered) { state.metaInbox.startupLoadTriggered = true; loadMetaIntake(); } }, 1000);
  async function checkMetaIntakeVersion() {
    if (!state.authUser || state.screen !== 'meta-inbox' || state.metaInbox.loading || state.metaInbox.refreshing || state.metaInbox.checking || document.visibilityState === 'hidden') return;
    state.metaInbox.checking = true;
    try {
      const filters = state.metaInbox.filters || {};
      const requestSignature = currentMetaRequestSignature();
      const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, value]) => value)));
      const result = await apiFetch(`/api/meta/staging/version?${query.toString()}`, { cacheTtl: 0, force: true });
      if (state.screen !== 'meta-inbox' || state.metaInbox.loading || state.metaInbox.refreshing || requestSignature !== currentMetaRequestSignature()) return;
      state.metaInbox.lastCheckedAt = Date.now();
      const version = String(result.data?.version || '');
      if (!state.metaInbox.version || version !== state.metaInbox.version) await loadMetaIntake(true, 3, { silent: true });
    } catch {
      // Keep the last confirmed list visible. The next scheduled check retries.
    } finally {
      state.metaInbox.checking = false;
    }
  }
  const revalidateMetaIntake = () => {
    if (Date.now() - Number(state.metaInbox.lastCheckedAt || 0) < 5000) return;
    void checkMetaIntakeVersion();
  };
  if (!window.__aureumMetaRefreshBound) {
    window.__aureumMetaRefreshBound = true;
    window.addEventListener('focus', revalidateMetaIntake);
    document.addEventListener('visibilitychange', revalidateMetaIntake);
    window.setInterval(revalidateMetaIntake, 15000);
  }
  if (state.authUser && state.ready && state.screen === 'meta-inbox') { render(); loadMetaIntake(); }
})();
