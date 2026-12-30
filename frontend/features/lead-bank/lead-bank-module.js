(function initializeAureumLeadBankModule() {
  state.leadBank = state.leadBank || {
    query: '',
    society: '',
    loading: false,
    error: '',
    results: [],
    matchType: '',
    claimingId: '',
    confirmedShared: {},
    importFile: null,
    importFileBase64: '',
    importLoading: false,
    importSource: '',
    importError: '',
    preview: null,
    previewSource: '',
    batches: [],
    agents: [],
    agentsLoading: false,
    assignmentLoading: false,
    assignmentCount: '',
    assignmentAgentId: '',
    assignmentSource: '',
    assignmentError: '',
    adminPanelOpen: false,
    assignmentRequest: null
  };

  const pendingAssignmentKey = 'aureum:lead-bank:pending-assignment';
  try {
    const pending = JSON.parse(sessionStorage.getItem(pendingAssignmentKey) || 'null');
    if (pending && typeof pending.agentId === 'string' && Number.isInteger(pending.count)
        && /^[A-Za-z0-9._:-]{8,128}$/.test(String(pending.key || ''))) {
      state.leadBank.assignmentRequest = pending;
      state.leadBank.assignmentAgentId = pending.agentId;
      state.leadBank.assignmentCount = String(pending.count);
      state.leadBank.assignmentSource = pending.sourceTagKey || '';
      state.leadBank.adminPanelOpen = true;
    }
  } catch { sessionStorage.removeItem(pendingAssignmentKey); }

  const escape = value => window.AureumUI?.escape
    ? window.AureumUI.escape(String(value ?? ''))
    : String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const isAdmin = () => state.role === 'SUPER_ADMIN';
  const isManager = () => state.role === 'SALES_MANAGER';
  const canAllocate = () => isAdmin() || isManager();
  const isAgent = () => state.role === 'SALES_AGENT';
  const leadBankSources = [
    ['sui_gas_housing_society', 'Sui Gas Housing Society'],
    ['bahria_town_lahore', 'Bahria Town Lahore'],
    ['jaecoo', 'Jaecoo']
  ];
  const validSource = key => leadBankSources.some(([value]) => value === key);
  const sourceLabel = key => leadBankSources.find(([value]) => value === key)?.[1] || '';
  const sourceOptions = selected => leadBankSources.map(([key, label]) => `<option value="${escape(key)}" ${selected === key ? 'selected' : ''}>${escape(label)}</option>`).join('');
  const clearImportPreview = () => {
    state.leadBank.importFileBase64 = '';
    state.leadBank.preview = null;
    state.leadBank.previewSource = '';
  };

  function resultStatus(item) {
    if (item.ownLeadId) return '<span class="lead-bank-state lead-bank-state-owned">In My Leads</span>';
    if (item.existingCrmContact) return '<span class="lead-bank-state lead-bank-state-claimed">Already in CRM</span>';
    if (item.state === 'claimed') return '<span class="lead-bank-state lead-bank-state-claimed">Unavailable</span>';
    if (item.sharedPhone) return '<span class="lead-bank-state lead-bank-state-shared">Shared number</span>';
    return '<span class="lead-bank-state lead-bank-state-available">Available</span>';
  }

  function renderResult(item) {
    const sharedConfirmed = Boolean(state.leadBank.confirmedShared?.[item.id]);
    const disabled = state.leadBank.claimingId === item.id || (item.sharedPhone && !sharedConfirmed);
    const action = item.ownLeadId
      ? '<button type="button" class="btn btn-secondary lead-bank-claim" data-lead-bank-open-my>Open in My Leads</button>'
      : item.existingCrmContact
        ? '<div class="lead-bank-unavailable-note">This contact already exists in the active CRM and cannot be claimed again.</div>'
        : item.claimEligible
        ? `<div class="lead-bank-claim-zone">
            ${item.sharedPhone ? `<label class="lead-bank-confirm"><input type="checkbox" data-lead-bank-confirm-shared="${escape(item.id)}" ${sharedConfirmed ? 'checked' : ''} /> <span>I confirm this is the correct member.</span></label>` : ''}
            <button type="button" class="btn btn-gold lead-bank-claim" data-lead-bank-claim="${escape(item.id)}" ${disabled ? 'disabled' : ''}>
              ${state.leadBank.claimingId === item.id ? 'Assigning…' : 'Assign to me'}
            </button>
          </div>`
        : '<div class="lead-bank-unavailable-note">This member is no longer available to claim.</div>';

    return `<article class="card lead-bank-result-card" data-lead-bank-result="${escape(item.id)}">
      <div class="lead-bank-result-top">
        <div>
          <div class="eyebrow">Member ${escape(item.membershipNo || '')}</div>
          <h3>${escape(item.fullName || 'Member')}</h3>
        </div>
        ${resultStatus(item)}
      </div>
      <div class="lead-bank-result-grid">
        <div><span>Society / Area</span><strong>${escape(item.societyArea || 'Not identified')}</strong></div>
        <div><span>Plot</span><strong>${escape(item.plotNo || 'Not available')}</strong></div>
        <div><span>Matched contact</span><strong>${escape(item.maskedPhone || 'Number protected')}</strong></div>
        <div><span>Source field</span><strong>${escape(item.matchedPhoneSource ? item.matchedPhoneSource.replace(/_/g, ' ') : item.matchType || 'Membership')}</strong></div>
      </div>
      ${item.sharedPhone ? `<div class="lead-bank-warning" role="note"><strong>Shared contact.</strong> This exact phone matches ${Number(item.sharedPhoneCount || 0)} available members. Confirm the name, membership, society and plot before claiming.</div>` : ''}
      ${action}
    </article>`;
  }

  function renderResults() {
    if (state.leadBank.loading) return '<section class="lead-bank-results"><div class="card lead-bank-loading" aria-live="polite"><span class="spinner"></span><div><strong>Searching Lead Bank</strong><p>Checking exact phone and membership matches.</p></div></div></section>';
    if (state.leadBank.error) return `<section class="lead-bank-results"><div class="card lead-bank-error" role="alert"><strong>Search could not be completed.</strong><p>${escape(state.leadBank.error)}</p></div></section>`;
    if (!state.leadBank.query) return '<section class="lead-bank-results"><div class="card lead-bank-empty"><div class="lead-bank-empty-icon">⌕</div><h3>Search before viewing a member</h3><p>Enter a complete phone number or exact membership number. Lead Bank is intentionally not a browseable directory.</p></div></section>';
    if (!state.leadBank.results.length) return '<section class="lead-bank-results"><div class="card lead-bank-empty"><div class="lead-bank-empty-icon">0</div><h3>No exact match found</h3><p>Check the complete number or membership ID. Partial and fuzzy phone matches are not used for assignment.</p></div></section>';
    return `<section class="lead-bank-results"><div class="lead-bank-results-head"><div><span class="eyebrow">Exact matches</span><h2>${state.leadBank.results.length} member${state.leadBank.results.length === 1 ? '' : 's'} found</h2></div><span class="badge badge-neutral">${escape(state.leadBank.matchType === 'phone' ? 'Phone match' : 'Membership match')}</span></div><div class="lead-bank-result-list">${state.leadBank.results.map(renderResult).join('')}</div></section>`;
  }

  function renderImportSummary() {
    const preview = state.leadBank.preview;
    if (!preview || !validSource(state.leadBank.previewSource) || state.leadBank.previewSource !== state.leadBank.importSource) return '';
    const summary = preview.summary || {};
    const reviewRows = Array.isArray(preview.reviewRows) ? preview.reviewRows : [];
    return `<div class="lead-bank-import-preview">
      <div class="lead-bank-import-summary">
        <div><span>Total rows</span><strong>${Number(summary.total || 0)}</strong></div>
        <div class="is-ready"><span>Ready</span><strong>${Number(summary.ready || 0)}</strong></div>
        <div class="is-review"><span>Review</span><strong>${Number(summary.review || 0)}</strong></div>
        <div class="is-duplicate"><span>Duplicate</span><strong>${Number(summary.duplicate || 0)}</strong></div>
        <div class="is-rejected"><span>Rejected</span><strong>${Number(summary.rejected || 0)}</strong></div>
      </div>
      <div class="lead-bank-preview-meta"><span>${escape(preview.fileName || '')}</span><span>${escape(preview.sheetName || '')}</span><span>Header row ${Number(preview.headerRow || 0)}</span><span>Source: ${escape(sourceLabel(state.leadBank.previewSource))}</span></div>
      ${reviewRows.length ? `<details class="lead-bank-review-details"><summary>Review sample (${reviewRows.length})</summary><div class="lead-bank-review-list">${reviewRows.slice(0, 20).map(row => `<div><strong>${escape(row.membershipNo || 'No membership')}</strong><span>${escape(row.fullName || 'Unnamed')}</span><small>${escape((row.qaNotes || []).join(' · '))}</small></div>`).join('')}</div></details>` : ''}
      <div class="lead-bank-import-actions"><button type="button" class="btn btn-gold" data-lead-bank-stage ${state.leadBank.importLoading ? 'disabled' : ''}>${state.leadBank.importLoading ? 'Staging…' : 'Stage validated import'}</button><span>Staging does not create active CRM Leads. Counts are revalidated against current inventory.</span></div>
    </div>`;
  }

  function renderBatch(batch) {
    const published = batch.status === 'published';
    return `<div class="lead-bank-batch-row">
      <div><strong>${escape(batch.source_name || 'Lead Bank import')}</strong></div>
      <div class="lead-bank-batch-actions"><span class="badge ${published ? 'badge-completed' : 'badge-neutral'}">${escape(batch.status || 'staged')}</span>${published ? '' : `<button type="button" class="btn btn-secondary btn-sm" data-lead-bank-publish="${escape(batch.id)}">Publish ready rows</button>`}</div>
    </div>`;
  }

  function renderSourceSummary() {
    const summary = state.leadBank.sourceSummary;
    const num = value => Number(value || 0).toLocaleString('en-US');
    if (state.leadBank.sourceSummaryError) return `<div class="lead-bank-error compact" role="alert">${escape(state.leadBank.sourceSummaryError)}</div>`;
    if (!summary) return '<p class="person-meta">Loading source counts…</p>';
    const rows = Array.isArray(summary.tags) ? summary.tags : [];
    const coverage = summary.coverage || {};
    const observed = summary.observed_at ? new Date(summary.observed_at) : null;
    const observedLabel = observed && !Number.isNaN(observed.getTime())
      ? ` Updated: ${escape(new Intl.DateTimeFormat('en-PK', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Karachi' }).format(observed))} PKT.` : '';
    return `<section class="lead-bank-source-summary" aria-label="Lead Bank source counts">
      <div class="lead-bank-section-title"><strong>Lead Bank source counts</strong><button type="button" class="table-action" data-lead-bank-refresh-source>Refresh</button></div>
      <p class="person-meta">${summary.scope === 'team_and_bank' ? 'Claimed and assigned counts show leads linked to your team; bank inventory counts are workspace-wide. Visible total combines those two scopes and excludes claims outside your team or without a linked team. ' : ''}Published records only. Claimed records have left the bank; assigned now have a current owner on a valid CRM lead. Owner issues means a claimed record has no current owner or valid linked lead. Available records can include duplicate or shared phones, so fewer may be safe to assign. Totals include under-review records, which cannot be assigned. Unclassified: ${num(coverage.unclassified)} of ${num(coverage.eligible)}.${observedLabel}</p>
      ${rows.length ? `<div class="lead-bank-source-table-wrap"><table><thead><tr><th scope="col">Source tag</th><th scope="col">${summary.scope === 'team_and_bank' ? 'Visible total' : 'Total'}</th><th scope="col">Claimed</th><th scope="col">Assigned now</th><th scope="col">Owner issues</th><th scope="col">Available</th></tr></thead><tbody>${rows.map(row => `<tr><th scope="row">${escape(row.display_name)}${row.active === false ? ' (inactive)' : ''}</th><td>${num(row.total)}</td><td>${num(row.claimed)}</td><td>${num(row.assigned)}</td><td>${num(row.owner_issues)}</td><td>${num(row.available)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="person-meta">No source tags have been configured yet.</p>'}
    </section>`;
  }

  function renderAdminPanel() {
    if (!canAllocate()) return '';
    const agentOptions = (state.leadBank.agents || []).map(agent => {
      const id = agent.id || agent.agentId;
      const role = String(agent.role || agent.agentRole || '').toLowerCase();
      if (!id || !['sales_agent'].includes(role) || String(agent.status || 'active').toLowerCase() !== 'active' || !agent.teamId) return '';
      return `<option value="${escape(id)}" ${String(state.leadBank.assignmentAgentId || '') === String(id) ? 'selected' : ''}>${escape(agent.full_name || agent.fullName || agent.name || 'Sales agent')}</option>`;
    }).join('');
    const assignmentDisabled = state.leadBank.assignmentLoading || state.leadBank.agentsLoading || !agentOptions;
    return `<details class="card lead-bank-admin-panel" data-lead-bank-admin-panel ${state.leadBank.adminPanelOpen ? 'open' : ''}>
      <summary><span><span class="eyebrow">${isAdmin() ? 'Super Admin' : 'Sales Manager'}</span><strong>Lead Bank pipeline</strong></span><span class="lead-bank-admin-chevron">⌄</span></summary>
      <div class="lead-bank-admin-body">
        <section class="lead-bank-assignment-panel">
          <div class="lead-bank-assignment-copy">
            <span class="eyebrow">Controlled allocation</span>
            <h3>Assign a lead count to one agent</h3>
            <p>Choose an active sales agent and the number of safe, published Lead Bank members to move into that agent's Assigned Leads. The allocation is atomic and remains separate from Meta Intake.</p>
          </div>
          <form class="lead-bank-assignment-form" data-lead-bank-assign-count>
            <label><span>Sales agent</span><select name="target_agent_id" required ${assignmentDisabled ? 'disabled' : ''}><option value="">${state.leadBank.agentsLoading ? 'Loading agents…' : agentOptions ? 'Select an agent' : 'No active sales agents'}</option>${agentOptions}</select></label>
            <label><span>Lead count</span><input name="count" type="number" min="1" max="50" inputmode="numeric" value="${escape(state.leadBank.assignmentCount)}" placeholder="e.g. 25" required ${assignmentDisabled ? 'disabled' : ''} /></label>
            <label><span>Lead source</span><select name="source_tag_key" required ${assignmentDisabled ? 'disabled' : ''}><option value="">Select source</option>${sourceOptions(state.leadBank.assignmentSource)}</select></label>
            <button type="submit" class="btn btn-gold" ${assignmentDisabled ? 'disabled' : ''}>${state.leadBank.assignmentLoading ? 'Assigning…' : 'Assign leads'}</button>
          </form>
          ${state.leadBank.assignmentError ? `<div class="lead-bank-error compact" role="alert">${escape(state.leadBank.assignmentError)}</div>` : ''}
          <p class="lead-bank-assignment-safety"><strong>Safety:</strong> shared-phone and active-CRM duplicates are skipped; if the requested safe count is not available, nothing is assigned.</p>
        </section>
        ${isAdmin() ? `<div class="lead-bank-import-divider"><span>Inventory management</span></div>
        <div class="lead-bank-import-row">
          <label class="lead-bank-file-picker"><input type="file" accept=".xlsx,.xls" data-lead-bank-file ${state.leadBank.importLoading ? 'disabled' : ''} /><span>Select Excel workbook</span><small>${state.leadBank.importFile ? escape(state.leadBank.importFile.name) : 'Lead Bank workbook · maximum 10 MB'}</small></label>
          <label><span>Import source</span><select data-lead-bank-import-source ${state.leadBank.importLoading ? 'disabled' : ''}><option value="">Select source</option>${sourceOptions(state.leadBank.importSource)}</select></label>
          <button type="button" class="btn btn-secondary" data-lead-bank-preview ${!state.leadBank.importFile || !validSource(state.leadBank.importSource) || state.leadBank.importLoading ? 'disabled' : ''}>Preview import</button>
        </div>
        ${state.leadBank.importError ? `<div class="lead-bank-error compact" role="alert">${escape(state.leadBank.importError)}</div>` : ''}
        ${renderImportSummary()}` : ''}
        ${renderSourceSummary()}
        ${isAdmin() ? `<div class="lead-bank-batches"><div class="lead-bank-section-title"><strong>Import batches</strong><button type="button" class="table-action" data-lead-bank-refresh-batches>Refresh</button></div>${state.leadBank.batches.length ? state.leadBank.batches.map(renderBatch).join('') : '<p class="person-meta">No Lead Bank import batches yet.</p>'}</div>` : ''}
      </div>
    </details>`;
  }

  function renderLeadBank() {
    const header = pageHeader('Sales resource', 'Lead Bank', 'Find an existing member by exact phone or membership ID, then securely move the selected member into your active CRM pipeline.', isAdmin() ? '<span class="badge badge-neutral">Admin import enabled</span>' : '');
    const search = `<section class="lead-bank-search-hero">
      <div class="lead-bank-search-copy"><span class="eyebrow">Protected inventory</span><h2>Search before you claim</h2><p>Accepted phone formats include 0300…, 300…, 92300…, +92300… and 0092…. Partial numbers are never auto-assigned.</p></div>
      <form class="lead-bank-search-form" data-lead-bank-search>
        <label><span>Phone or membership number</span><div class="lead-bank-search-input"><span aria-hidden="true">⌕</span><input name="q" value="${escape(state.leadBank.query)}" autocomplete="off" placeholder="0300 1234567 or S-1237A" required /></div></label>
        <label><span>Society / Area <small>optional</small></span><input name="society" value="${escape(state.leadBank.society)}" placeholder="e.g. DHA Lahore" /></label>
        <button class="btn btn-gold" type="submit" ${state.leadBank.loading ? 'disabled' : ''}>${state.leadBank.loading ? 'Searching…' : 'Search Lead Bank'}</button>
      </form>
      <div class="lead-bank-privacy-note"><span>Private by design</span><p>Agents cannot browse the full inventory. Phone numbers stay masked until the member becomes an assigned CRM Lead.</p></div>
    </section>`;
    return header + renderAdminPanel() + search + renderResults();
  }

  async function fileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('The selected workbook could not be read.'));
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(file);
    });
  }

  async function loadAgents(force = false) {
    if (!canAllocate()) return;
    state.leadBank.agentsLoading = true;
    try {
      const result = await apiFetch('/api/agents', { cacheTtl: 15000, force });
      state.leadBank.agents = (Array.isArray(result.data) ? result.data : [])
        .filter(agent => String(agent.role || '').toLowerCase() === 'sales_agent')
        .filter(agent => String(agent.status || 'active').toLowerCase() === 'active' && Boolean(agent.teamId));
    } catch (error) {
      state.leadBank.assignmentError = error.message;
    } finally {
      state.leadBank.agentsLoading = false;
    }
  }

  async function loadBatches(force = false) {
    if (!isAdmin()) return;
    try {
      const result = await apiFetch('/api/lead-bank/import-batches', { cacheTtl: 15000, force });
      state.leadBank.batches = Array.isArray(result.data) ? result.data : [];
    } catch (error) {
      state.leadBank.importError = error.message;
    }
  }

  async function loadSourceSummary() {
    if (!canAllocate()) return;
    try {
      const result = await apiFetch('/api/lead-bank/source-tags/summary', { cacheTtl: 0, force: true });
      state.leadBank.sourceSummary = result.data || null;
      state.leadBank.sourceSummaryError = '';
    } catch (error) {
      state.leadBank.sourceSummary = null;
      state.leadBank.sourceSummaryError = 'Source counts could not be loaded.';
    }
  }

  async function loadLeadBank(force = false) {
    if (canAllocate()) await Promise.all([loadBatches(force), loadAgents(force), loadSourceSummary()]);
    if (state.screen === 'lead-bank') render();
  }

  async function searchLeadBank(query, society = '') {
    state.leadBank.query = String(query || '').trim();
    state.leadBank.society = String(society || '').trim();
    state.leadBank.loading = true;
    state.leadBank.error = '';
    state.leadBank.results = [];
    state.leadBank.confirmedShared = {};
    render();
    try {
      const params = new URLSearchParams({ q: state.leadBank.query });
      if (state.leadBank.society) params.set('society', state.leadBank.society);
      const result = await apiFetch(`/api/lead-bank/search?${params.toString()}`, { cacheTtl: 0, force: true });
      state.leadBank.results = Array.isArray(result.data) ? result.data : [];
      state.leadBank.matchType = result.matchType || '';
    } catch (error) {
      state.leadBank.error = error.message;
    } finally {
      state.leadBank.loading = false;
      render();
    }
  }

  document.addEventListener('submit', async event => {
    const assignmentForm = event.target.closest?.('[data-lead-bank-assign-count]');
    if (assignmentForm) {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(assignmentForm).entries());
      const count = Number(data.count);
      const agentId = String(data.target_agent_id || '').trim();
      const sourceTagKey = String(data.source_tag_key || '');
      if (!canAllocate() || !agentId || !validSource(sourceTagKey) || !Number.isInteger(count) || count < 1 || count > 50 || state.leadBank.assignmentLoading) return;
      state.leadBank.assignmentAgentId = agentId;
      state.leadBank.assignmentCount = String(count);
      state.leadBank.assignmentSource = sourceTagKey;
      state.leadBank.adminPanelOpen = true;
      const previous = state.leadBank.assignmentRequest;
      if (previous && (previous.agentId !== agentId || previous.count !== count || previous.sourceTagKey !== sourceTagKey)) {
        state.leadBank.assignmentAgentId = previous.agentId;
        state.leadBank.assignmentCount = String(previous.count);
        state.leadBank.assignmentSource = previous.sourceTagKey || '';
        state.leadBank.assignmentError = 'The previous allocation outcome is unconfirmed. Resolve that request before changing agent, count or source.';
        render();
        return;
      }
      const request = previous || { agentId, count, sourceTagKey, key: crypto.randomUUID() };
      state.leadBank.assignmentRequest = request;
      sessionStorage.setItem(pendingAssignmentKey, JSON.stringify(request));
      state.leadBank.assignmentLoading = true;
      state.leadBank.assignmentError = '';
      render();
      try {
        const result = await apiFetch('/api/lead-bank/assign-count', {
          method: 'POST',
          body: JSON.stringify({ target_agent_id: agentId, count, source_tag_key: sourceTagKey, idempotency_key: request.key })
        });
        const agent = state.leadBank.agents.find(item => String(item.id || item.agentId) === agentId);
        const assigned = Number(result?.data?.assignedCount || count);
        showToast(`${assigned} Lead Bank lead${assigned === 1 ? '' : 's'} assigned to ${agent?.full_name || agent?.fullName || agent?.name || 'the selected agent'}.`);
        await loadSourceSummary();
        state.leadBank.assignmentCount = '';
        state.leadBank.assignmentRequest = null;
        sessionStorage.removeItem(pendingAssignmentKey);
      } catch (error) {
        state.leadBank.assignmentError = error.message;
        if (error.status >= 400 && error.status < 500 && error.status !== 408) {
          state.leadBank.assignmentRequest = null;
          sessionStorage.removeItem(pendingAssignmentKey);
        }
      } finally {
        state.leadBank.assignmentLoading = false;
        render();
      }
      return;
    }
    const form = event.target.closest?.('[data-lead-bank-search]');
    if (!form) return;
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    searchLeadBank(data.q, data.society);
  });

  document.addEventListener('toggle', event => {
    if (event.target.matches?.('[data-lead-bank-admin-panel]')) {
      state.leadBank.adminPanelOpen = event.target.open;
    }
  }, true);

  document.addEventListener('change', async event => {
    const importSource = event.target.closest?.('[data-lead-bank-import-source]');
    if (importSource) {
      if (!isAdmin() || state.leadBank.importLoading) return;
      if (state.leadBank.importSource !== importSource.value) {
        state.leadBank.importSource = importSource.value;
        clearImportPreview();
        state.leadBank.importError = '';
        render();
      }
      return;
    }
    const fileInput = event.target.closest?.('[data-lead-bank-file]');
    if (fileInput) {
      if (!isAdmin() || state.leadBank.importLoading) return;
      state.leadBank.importFile = fileInput.files?.[0] || null;
      clearImportPreview();
      state.leadBank.importError = '';
      render();
      return;
    }
    const confirmation = event.target.closest?.('[data-lead-bank-confirm-shared]');
    if (confirmation) {
      state.leadBank.confirmedShared[confirmation.dataset.leadBankConfirmShared] = Boolean(confirmation.checked);
      render();
    }
  });

  document.addEventListener('click', async event => {
    const preview = event.target.closest?.('[data-lead-bank-preview]');
    if (preview) {
      event.preventDefault();
      if (!isAdmin() || !state.leadBank.importFile || !validSource(state.leadBank.importSource) || state.leadBank.importLoading) return;
      const file = state.leadBank.importFile;
      const source = state.leadBank.importSource;
      clearImportPreview();
      state.leadBank.importLoading = true;
      state.leadBank.importError = '';
      render();
      try {
        const fileBase64 = await fileAsDataUrl(file);
        const result = await apiFetch('/api/lead-bank/import/preview', { method: 'POST', body: JSON.stringify({ file_name: file.name, file_base64: fileBase64, source_tag_key: source }) });
        if (result.data?.sourceTagKey && result.data.sourceTagKey !== source) throw new Error('Import preview source did not match the selected source.');
        if (state.leadBank.importSource !== source || state.leadBank.importFile !== file) return;
        state.leadBank.importFileBase64 = fileBase64;
        state.leadBank.previewSource = source;
        state.leadBank.preview = result.data || null;
      } catch (error) {
        state.leadBank.importError = error.message;
      } finally {
        state.leadBank.importLoading = false;
        render();
      }
      return;
    }

    const stage = event.target.closest?.('[data-lead-bank-stage]');
    if (stage) {
      event.preventDefault();
      if (!isAdmin() || state.leadBank.importLoading || !state.leadBank.importFile || !state.leadBank.importFileBase64 || !state.leadBank.preview || !validSource(state.leadBank.importSource) || state.leadBank.previewSource !== state.leadBank.importSource) return;
      state.leadBank.importLoading = true;
      state.leadBank.importError = '';
      render();
      try {
        const result = await apiFetch('/api/lead-bank/import/commit', { method: 'POST', body: JSON.stringify({ file_name: state.leadBank.importFile.name, file_base64: state.leadBank.importFileBase64, source_tag_key: state.leadBank.importSource }) });
        showToast(result?.data?.alreadyExisting ? 'This workbook is already staged.' : 'Lead Bank import staged.');
        clearImportPreview();
        state.leadBank.importFile = null;
        await Promise.all([loadBatches(true), loadSourceSummary()]);
      } catch (error) {
        state.leadBank.importError = error.message;
      } finally {
        state.leadBank.importLoading = false;
        render();
      }
      return;
    }

    const publish = event.target.closest?.('[data-lead-bank-publish]');
    if (publish) {
      event.preventDefault();
      publish.disabled = true;
      try {
        const result = await apiFetch(`/api/lead-bank/import-batches/${encodeURIComponent(publish.dataset.leadBankPublish)}/publish`, { method: 'POST', body: '{}' });
        showToast(`${Number(result?.data?.available || 0)} Lead Bank records published.`);
        await Promise.all([loadBatches(true), loadSourceSummary()]);
      } catch (error) {
        showToast(error.message);
      }
      render();
      return;
    }

    if (event.target.closest?.('[data-lead-bank-refresh-source]')) {
      event.preventDefault();
      await loadSourceSummary();
      render();
      return;
    }

    if (event.target.closest?.('[data-lead-bank-refresh-batches]')) {
      event.preventDefault();
      await loadBatches(true);
      render();
      return;
    }

    if (event.target.closest?.('[data-lead-bank-open-my]')) {
      event.preventDefault();
      navigate('my-leads');
      return;
    }

    const claim = event.target.closest?.('[data-lead-bank-claim]');
    if (claim) {
      event.preventDefault();
      const item = state.leadBank.results.find(record => String(record.id) === String(claim.dataset.leadBankClaim));
      if (!item || !item.claimToken || state.leadBank.claimingId) return;
      if (item.sharedPhone && !state.leadBank.confirmedShared[item.id]) return;
      state.leadBank.claimingId = item.id;
      render();
      try {
        await apiFetch(`/api/lead-bank/${encodeURIComponent(item.id)}/claim`, {
          method: 'POST',
          body: JSON.stringify({
            claim_token: item.claimToken,
            idempotency_key: crypto.randomUUID(),
            confirm_shared_phone: Boolean(item.sharedPhone)
          })
        });
        showToast('Member assigned to My Leads.');
        state.leadBank.results = state.leadBank.results.filter(record => record.id !== item.id);
        state.leadBank.claimingId = '';
        navigate('my-leads');
      } catch (error) {
        state.leadBank.claimingId = '';
        if (error.status === 409) {
          state.leadBank.error = error.message;
          state.leadBank.results = state.leadBank.results.filter(record => record.id !== item.id);
        } else showToast(error.message);
        render();
      }
    }
  });

  window.renderLeadBank = renderLeadBank;
  window.loadLeadBank = loadLeadBank;
})();
