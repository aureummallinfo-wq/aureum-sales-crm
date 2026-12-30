(function initializeAureumFollowUpsModule() {
  const constants = window.AureumFollowUpConstants || {};
  const searchFocus = window.AureumSearch || {
    capture(input) {
      if (!input) return null;
      return {
        selectionStart: Number.isFinite(input.selectionStart) ? input.selectionStart : String(input.value || '').length,
        selectionEnd: Number.isFinite(input.selectionEnd) ? input.selectionEnd : String(input.value || '').length,
        selectionDirection: input.selectionDirection || 'none'
      };
    },
    restore(targetOrSelector, snapshot) {
      const input = typeof targetOrSelector === 'string' ? document.querySelector(targetOrSelector) : targetOrSelector;
      if (!input || !snapshot) return;
      input.focus({ preventScroll: true });
      const max = String(input.value || '').length;
      const start = Math.max(0, Math.min(max, snapshot.selectionStart ?? max));
      const end = Math.max(start, Math.min(max, snapshot.selectionEnd ?? start));
      input.setSelectionRange(start, end, snapshot.selectionDirection || 'none');
    }
  };
  const dateUtils = window.AureumFollowUpDateUtils;
  const metrics = window.AureumFollowUpMetrics;
  const esc = value => window.AureumUI?.escape ? window.AureumUI.escape(String(value ?? '')) : String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const role = () => state.role === 'PROJECT_MANAGER' ? 'SALES_MANAGER' : (state.role || '');
  const currentDate = () => dateUtils.todayInTimezone();
  const value = (item, ...keys) => { for (const key of keys) if (item?.[key] !== undefined && item?.[key] !== null && item[key] !== '') return item[key]; return '-'; };
  const status = item => String(item?.status || dateUtils.getComputedFollowUpStatus(item));
  const allowedTags = () => window.AureumCRMStatusTags?.tagValues || window.AureumCustomerConstants?.tags || [];
  const canonicalTag = tag => { const choices = allowedTags(); const text = String(tag || '').trim(); const normalized = window.AureumCRMStatusTags?.normalize ? window.AureumCRMStatusTags.normalize(text, '') : text; return choices.includes(normalized) ? normalized : ''; };
  const followupTags = item => [...new Set((item.followup_tags || (item.followup_tag ? [item.followup_tag] : [])).map(canonicalTag).filter(Boolean))];
  const businessTags = item => { const selected = followupTags(item); const fallback = canonicalTag(value(item, 'lead_status')); return (selected.length ? selected : fallback ? [fallback] : []).map(tag => badge(tag)).join(' '); };
  const customerTagChips = item => followupTags(item).map(tag => `<span class="customer-tag">${esc(tag)}</span>`).join('');
  const customerListNote = item => {
    const note = String(item?.notes || '').trim();
    return /^Created automatically from the Follow-up status tag\.?$/i.test(note) ? '' : note;
  };
  const statusBadge = item => status(item) === 'Contacted' ? '<span class="badge followup-contacted-badge">Contacted</span>' : badge(status(item));
  const taskDefinitions = () => constants.taskTypes || [];
  const taskDefinition = rawValue => {
    const normalized = String(rawValue || '').trim().toLowerCase();
    return taskDefinitions().find(item => item.label.toLowerCase() === normalized || (item.legacyValues || []).some(legacy => String(legacy).toLowerCase() === normalized)) || taskDefinitions().find(item => item.label === 'Meeting') || { label: 'Meeting', legacyValue: 'Meeting', legacyValues: [] };
  };
  const canonicalTaskType = item => taskDefinition(item?.task_type || item?.type || item?.follow_up_type).label;
  const taskAction = item => item?.task_action || (canonicalTaskType(item) === 'Meeting' ? 'Meeting' : canonicalTaskType(item));
  const taskSubtype = item => item?.task_subtype || (canonicalTaskType(item) === 'Message' && ['WhatsApp', 'SMS', 'Email', 'Catalogue', 'Catalogue sent'].includes(String(item?.type || item?.follow_up_type || '')) ? String(item.type || item.follow_up_type).replace(' sent', '') : '');
  const visibleTaskSubtype = raw => String(raw || '').trim().toLowerCase() === 'not interested client' ? 'Not Interested' : String(raw || '');
  const taskChannel = item => item?.task_channel || (canonicalTaskType(item) === 'Message' ? taskSubtype(item) : '');
  const nextPendingTaskType = item => taskDefinition(item?.next_task_type || item?.follow_up_type || item?.type).label;
  const legacyNextSubtype = (item, taskType) => {
    const sources = item?.next_task_subtype ? [item.next_task_subtype] : [item?.next_task_type, item?.follow_up_type, item?.type];
    const candidates = sources.map(value => String(value || '').trim().toLowerCase()).filter(Boolean);
    if (taskType === 'Meeting') {
      if (candidates.some(raw => ['arrange meeting', 'meeting scheduled', 'booking follow-up'].includes(raw))) return 'Arrange Meeting';
      if (candidates.some(raw => ['meet client', 'site visit', 'site visit reminder', 'outdoor visit', 'company/site visit'].includes(raw))) return 'Meet Client';
      if (candidates.some(raw => ['follow-up', 'follow-ups', 'general follow-up', 'payment plan follow-up'].includes(raw))) return 'Follow-up';
    }
    if (taskType === 'Message') {
      const channels = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email', catalogue: 'Catalogue', 'catalogue sent': 'Catalogue' };
      for (const raw of candidates) if (channels[raw]) return channels[raw];
    }
    return '';
  };
  const workflowStatuses = [['arrange_meeting', 'Arrange Meeting'], ['meet_client', 'Meet Client'], ['follow_up', 'Follow-up']];
  const workflowStatusLabel = value => workflowStatuses.find(([token]) => token === value)?.[1] || '';
  const recordedTaskTypes = ['Call', 'Meeting', 'Message', 'Closed Won', 'Unrecorded'];
  const recordedTaskSubtypes = type => ({
    Call: ['Answered', 'Not answered', 'Unspecified'],
    Meeting: ['Company', 'Outside', 'Video Meeting', 'Unspecified'],
    Message: ['WhatsApp', 'SMS', 'Email', 'Catalogue', 'Unspecified'],
    'Closed Won': ['Unspecified']
  }[type] || []);
  const recordedTaskOutcomes = (type, subtype) => {
    const prefixes = window.AureumFollowUpMessageFormat?.PREFIXES || {};
    const messageOutcomes = subtype && Object.prototype.hasOwnProperty.call(prefixes, subtype)
      ? Object.keys(prefixes[subtype]) : [...new Set(Object.values(prefixes).flatMap(Object.keys))];
    const outcomes = {
      Call: ['Connected', 'Interested', 'Needs more details', 'Requested site visit', 'Asked to call later', 'Payment-plan discussion', 'Not Interested', 'Not Answered', 'No answer', 'Busy', 'Wrong Number', 'Phone switched off', 'Call rejected'],
      Meeting: ['Done', 'Attempt', 'Rescheduled', 'Cancelled', 'Customer unavailable', 'Visit completed', 'Customer no-show', 'Not Interested'],
      Message: messageOutcomes,
      'Closed Won': ['Won']
    }[type];
    return outcomes ? [...outcomes, 'Unspecified'] : [];
  };
  const recordedFilterLevels = { type: 'recordedTaskType', subtype: 'recordedTaskSubtype', outcome: 'recordedTaskOutcome' };
  const recordedFilterSelection = moduleState => JSON.stringify(Object.values(recordedFilterLevels).map(key => moduleState?.[key] || ''));
  // A count belongs to one authorized, full filtered dataset, not the current
  // page. Capture every scope/filter dimension before the asynchronous request.
  const recordedFacetIdentity = moduleState => JSON.stringify([
    state.authUser?.workspace_id || state.authUser?.workspaceId || '',
    state.authUser?.id || state.authUser?.db_id || '', state.role || '',
    String(moduleState.search || '').trim().replace(/\s+/g, ' ').toLowerCase(),
    moduleState.date || 'all', moduleState.customStart || '', moduleState.customEnd || '', moduleState.selectedDate || '',
    moduleState.temperature || '', state.role === 'SALES_AGENT' ? '' : (moduleState.agentId || ''), moduleState.city || '',
    moduleState.workflowStatus || '',
    ...(moduleState.workflowStatus ? ['', '', '', ''] : [moduleState.type || '', moduleState.taskType || '', moduleState.taskGroup || '', moduleState.overdueType || '']),
    ...Object.values(recordedFilterLevels).map(key => moduleState[key] || '')
  ]);
  window.AureumFollowUpRecordedFacetIdentity = recordedFacetIdentity;
  // Only the authoritative list projection can describe completed work. A reminder
  // may carry future task metadata even when nothing has actually been recorded.
  const recordedTaskLabel = item => {
    const recordedType = String(item?.recorded_task_type || '').trim();
    if (!recordedType) return 'Not recorded';
    const values = [recordedType, visibleTaskSubtype(item.recorded_task_subtype), item.recorded_task_outcome]
      .map(value => String(value || '').trim()).filter(Boolean);
    const uniqueValues = values.filter((value, index) => values.findIndex(candidate => candidate.toLowerCase() === value.toLowerCase()) === index);
    return uniqueValues.join(' · ');
  };
  const temperatures = (constants.temperatures || ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold']).map(label => [label.toLowerCase().replace(/\s+/g, '_'), label]);
  const stateForModule = () => {
    state.followupModule = state.followupModule || {};
    const defaults = { date: 'all', customStart: '', customEnd: '', selectedDate: '', temperature: '', search: '', agentId: '', type: '', taskType: '', taskGroup: '', workflowStatus: '', recordedTaskType: '', recordedTaskSubtype: '', recordedTaskOutcome: '', additionalFiltersExpanded: false, overdueType: '', city: '', historyTask: 'All', sortKey: 'dueDate', sortDirection: 'asc', drawerView: 'task', drawerFocus: '', taskAnchor: '', taskCommandKey: '', taskCommandFingerprint: '', taskEvidenceFingerprint: '', taskEvidenceIds: [], calendarMonth: currentDate().slice(0, 7), tab: 'overview', form: '', pagination: { page: 1, pageSize: 25 } };
    for (const [key, initial] of Object.entries(defaults)) if (state.followupModule[key] === undefined) state.followupModule[key] = initial;
    const user = state.authUser;
    const agentScope = JSON.stringify([user?.workspace_id || user?.workspaceId || '', user?.id || user?.db_id || '', role()]);
    if (role() === 'SALES_AGENT' || (state.followupModule.agentFilterScope !== undefined && state.followupModule.agentFilterScope !== agentScope)) state.followupModule.agentId = '';
    state.followupModule.agentFilterScope = agentScope;
    // Retired list filters must not keep limiting the schedule after a client upgrade.
    delete state.followupModule.status;
    delete state.followupModule.priority;
    delete state.followupModule.recentTaskType;
    delete state.followupModule.nextTaskType;
    if (!workflowStatusLabel(state.followupModule.workflowStatus)) state.followupModule.workflowStatus = '';
    if (state.followupModule.workflowStatus) Object.assign(state.followupModule, { taskGroup: '', type: '', taskType: '', overdueType: '' });
    if (!recordedTaskTypes.includes(state.followupModule.recordedTaskType)) state.followupModule.recordedTaskType = '';
    if (!recordedTaskSubtypes(state.followupModule.recordedTaskType).includes(state.followupModule.recordedTaskSubtype)) state.followupModule.recordedTaskSubtype = '';
    if (!recordedTaskOutcomes(state.followupModule.recordedTaskType, state.followupModule.recordedTaskSubtype).includes(state.followupModule.recordedTaskOutcome)) state.followupModule.recordedTaskOutcome = '';
    if (!temperatures.some(([value]) => value === state.followupModule.temperature)) state.followupModule.temperature = '';
    state.followupModule.pagination = { page: 1, pageSize: 25, ...(state.followupModule.pagination || {}) };
    return state.followupModule;
  };
  function setDateFilter(moduleState, date) {
    if (!constants.dateFilters.some(([key]) => key === date)) return false;
    moduleState.date = date;
    moduleState.selectedDate = '';
    moduleState.overdueType = '';
    if (date !== 'custom') {
      moduleState.customStart = '';
      moduleState.customEnd = '';
    }
    moduleState.pagination.page = 1;
    return true;
  }
  function setWorkflowStatusFilter(moduleState, value) {
    if (value !== '' && !workflowStatusLabel(value)) return false;
    if (moduleState.workflowStatus === value) return false;
    Object.assign(moduleState, { workflowStatus: value, taskGroup: '', type: '', taskType: '', overdueType: '' });
    moduleState.pagination.page = 1;
    return true;
  }
  function setRecordedTaskFilter(moduleState, level, value) {
    const key = recordedFilterLevels[level];
    if (!key) return false;
    const allowed = level === 'type' ? recordedTaskTypes
      : level === 'subtype' ? recordedTaskSubtypes(moduleState.recordedTaskType)
      : recordedTaskOutcomes(moduleState.recordedTaskType, moduleState.recordedTaskSubtype);
    if (value !== '' && !allowed.includes(value)) return false;
    if (moduleState[key] === value) return false;
    moduleState[key] = value;
    if (level === 'type') moduleState.recordedTaskSubtype = '';
    if (level !== 'outcome') moduleState.recordedTaskOutcome = '';
    moduleState.pagination.page = 1;
    return true;
  }
  const taskCentreStatusElement = () => document.querySelector?.('[data-followup-task-centre-status]');
  function setTaskCentreStatus(message, { focus } = {}) {
    const region = taskCentreStatusElement();
    if (!region) return false;
    region.textContent = String(message || '');
    region.hidden = !message;
    if (message) region.dataset.tone = 'error';
    else delete region.dataset.tone;
    focus?.focus?.({ preventScroll: true });
    return true;
  }
  window.AureumFollowUpTaskCentreStatus = {
    show(message, options) { return setTaskCentreStatus(message, options); },
    clear() { return setTaskCentreStatus(''); }
  };
  const taskFormFingerprint = form => {
    if (!form) return '';
    const entries = [...new FormData(form).entries()]
      .filter(([name]) => name !== 'task_evidence')
      .map(([name, entryValue]) => [String(name), String(entryValue ?? '')])
      .sort(([leftName, leftValue], [rightName, rightValue]) => leftName.localeCompare(rightName) || leftValue.localeCompare(rightValue));
    return JSON.stringify(entries);
  };
  const evidenceFileIdentities = new WeakMap();
  let nextEvidenceFileIdentity = 1;
  const evidenceFileFingerprint = file => {
    if (!file || (typeof file !== 'object' && typeof file !== 'function')) return '';
    if (!evidenceFileIdentities.has(file)) evidenceFileIdentities.set(file, nextEvidenceFileIdentity++);
    return `${evidenceFileIdentities.get(file)}:${file.name || ''}:${Number(file.size || 0)}:${Number(file.lastModified || 0)}`;
  };
  const followupEditorSelector = '#followup-module-create-form, #followup-module-recent-form, #followup-module-reschedule-form';
  function rememberTaskFormBaseline(form) {
    if (!form?.matches?.(followupEditorSelector)) return;
    if (form.dataset.followupBaseline === undefined) form.dataset.followupBaseline = taskFormFingerprint(form);
  }
  function taskFormIsDirty(form) {
    if (!form) return false;
    if (form.querySelector?.('[data-followup-evidence-input]')?.files?.length) return true;
    return form.dataset.followupBaseline !== undefined && form.dataset.followupBaseline !== taskFormFingerprint(form);
  }
  function followupDrawerIsDirty() {
    return [...(document.querySelectorAll?.(followupEditorSelector) || [])].some(taskFormIsDirty);
  }
  const scheduleDrawerFocus = callback => {
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(callback);
    else if (typeof window.setTimeout === 'function') window.setTimeout(callback, 0);
  };
  function rememberFollowupDrawerOpener() {
    const active = document.activeElement;
    if (active?.focus) stateForModule().drawerOpener = active;
  }
  function focusFollowupDrawer(target = '') {
    scheduleDrawerFocus(() => {
      const dialog = document.querySelector?.('.followup-detail-drawer[role="dialog"]');
      dialog?.querySelectorAll?.(followupEditorSelector)?.forEach(rememberTaskFormBaseline);
      const requested = target === 'hub'
        ? dialog?.querySelector?.('[data-followup-hub-action]:not([disabled])')
        : target === 'recent' || target === 'next'
          ? dialog?.querySelector?.(`[data-followup-task-section="${target}"]`)
          : target === 'history'
            ? dialog?.querySelector?.('[data-followup-history-task]')
            : target === 'source'
              ? dialog?.querySelector?.('[data-followup-source-heading]')
            : null;
      (requested || dialog?.querySelector?.('[data-followup-module-close]') || dialog)?.focus?.({ preventScroll: true });
      requested?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    });
  }
  function activateTaskAnchor(anchor) {
    const moduleState = stateForModule();
    moduleState.drawerView = 'task';
    moduleState.form = 'reschedule';
    moduleState.taskAnchor = anchor;
    const dialog = document.querySelector?.('.followup-detail-drawer[role="dialog"]');
    dialog?.querySelectorAll?.('[data-followup-task-section]')?.forEach(section => {
      section.closest?.('.followup-task-panel')?.classList?.toggle('is-targeted', section.dataset.followupTaskSection === anchor);
    });
    dialog?.querySelectorAll?.('[data-followup-hub-action]')?.forEach(button => {
      const active = button.dataset.followupHubAction === 'add';
      button.classList?.toggle('active', active);
      button.setAttribute?.('aria-pressed', String(active));
    });
    focusFollowupDrawer(anchor);
  }
  function restoreFollowupDrawerOpener(opener = stateForModule().drawerOpener) {
    delete stateForModule().drawerOpener;
    if (!opener?.focus) return;
    scheduleDrawerFocus(() => opener.focus({ preventScroll: true }));
  }
  function resetTaskCommandState() {
    const moduleState = stateForModule();
    moduleState.taskCommandKey = '';
    moduleState.taskCommandFingerprint = '';
    moduleState.taskEvidenceFingerprint = '';
    moduleState.taskEvidenceIds = [];
  }
  const newTaskCommandKey = itemId => `task-centre:${String(itemId || 'follow-up')}:${window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
  function hideDiscardPrompt({ restoreFocus = true } = {}) {
    const moduleState = stateForModule();
    const prompt = document.querySelector?.('[data-followup-discard-prompt]');
    if (prompt) {
      prompt.hidden = true;
      prompt.setAttribute?.('aria-hidden', 'true');
    }
    const trigger = moduleState.discardPromptTrigger;
    delete moduleState.discardPromptTrigger;
    if (restoreFocus) trigger?.focus?.({ preventScroll: true });
  }
  function showDiscardPrompt(trigger) {
    const moduleState = stateForModule();
    const prompt = document.querySelector?.('[data-followup-discard-prompt]');
    if (!prompt) return false;
    moduleState.discardPromptTrigger = trigger || document.activeElement;
    prompt.hidden = false;
    prompt.setAttribute?.('aria-hidden', 'false');
    prompt.querySelector?.('[data-followup-discard-action="continue"]')?.focus?.({ preventScroll: true });
    return true;
  }
  function finalizeFollowupDrawerClose() {
    const moduleState = stateForModule();
    const opener = moduleState.drawerOpener;
    state.drawer = null;
    moduleState.form = '';
    moduleState.drawerView = 'task';
    moduleState.drawerFocus = '';
    moduleState.taskAnchor = '';
    resetTaskCommandState();
    delete moduleState.discardPromptTrigger;
    state.followupPrefill = null;
    render();
    restoreFollowupDrawerOpener(opener);
  }
  function requestFollowupDrawerClose(trigger) {
    if (window.__aureumFollowupSaveInProgress) return;
    if (!followupDrawerIsDirty()) {
      finalizeFollowupDrawerClose();
      return;
    }
    showDiscardPrompt(trigger);
  }
  function renderDiscardPrompt() {
    return `<section class="followup-discard-prompt" data-followup-discard-prompt role="alertdialog" aria-modal="true" aria-labelledby="followup-discard-title" aria-describedby="followup-discard-description" aria-hidden="true" hidden><div><span class="eyebrow">Unsaved changes</span><h3 id="followup-discard-title">Keep your task updates?</h3><p id="followup-discard-description">Your remarks, task selections, schedule, or meeting evidence have not been saved.</p></div><div class="drawer-action-row"><button type="button" class="btn btn-secondary" data-followup-discard-action="continue">Continue editing</button><button type="button" class="btn btn-secondary followup-discard-button" data-followup-discard-action="discard">Discard changes</button><button type="button" class="btn btn-gold" data-followup-discard-action="save">Save changes</button></div></section>`;
  }
  const items = () => (state.followups?.items || []).filter(item => !window.AureumCRMStatusTags?.isTerminal(item.lead_status || item.customer_status, item.followup_tags) && !item.cancelled_by_closure).map(item => {
    const mapped = { ...item, status: status(item), customer: value(item, 'customer', 'customer_name'), phone: value(item, 'phone', 'customer_phone'), agent: value(item, 'agent', 'assigned_agent'), type: value(item, 'type', 'follow_up_type'), city: String(item.city || '').trim(), client_type: item.client_type || 'unknown' };
    const phoneNumbers = phoneEntries(mapped);
    return { ...mapped, phone: mapped.phone || phoneNumbers[0]?.number || '', phone_numbers: phoneNumbers };
  });
  const select = (name, options, selected, label, required = false) => `<select name="${name}" ${required ? 'required' : ''}>${label ? `<option value="">${esc(label)}</option>` : ''}${options.map(option => { const val = Array.isArray(option) ? option[0] : option; const text = Array.isArray(option) ? option[1] : option; return `<option value="${esc(val)}" ${String(val) === String(selected || '') ? 'selected' : ''}>${esc(text)}</option>`; }).join('')}</select>`;

  // Calendar values are dates in Pakistan, not instants to convert to UTC.
  function addCalendarDays(date, days) {
    const calendarDate = new Date(`${date}T00:00:00Z`);
    calendarDate.setUTCDate(calendarDate.getUTCDate() + days);
    return calendarDate.toISOString().slice(0, 10);
  }

  function normalizeDateRange(start, end) {
    if (start && end && end < start) return { start: end, end: start };
    return { start, end };
  }

  function changeCalendarMonth(direction) {
    const moduleState = stateForModule();
    if (direction === 'today') {
      moduleState.calendarMonth = currentDate().slice(0, 7);
    } else {
      const [year, month] = moduleState.calendarMonth.split('-').map(Number);
      moduleState.calendarMonth = new Date(Date.UTC(year, month - 1 + (direction === 'next' ? 1 : -1), 1)).toISOString().slice(0, 7);
    }
    render();
  }

  function commandDateBucket(item, now = new Date()) {
    if (['Completed', 'Cancelled'].includes(status(item)) || item.completed_at) return '';
    const stored = item.due_at ? Date.parse(item.due_at) : NaN;
    const instant = Number.isFinite(stored) ? stored : dateUtils.toInstant(item.due_date, item.due_time);
    if (!Number.isFinite(instant)) return '';
    if (instant <= now.getTime()) return 'overdue';
    const today = dateUtils.todayInTimezone(now);
    const dueDay = dateUtils.todayInTimezone(new Date(instant));
    if (dueDay === today) return 'today';
    if (dueDay === addCalendarDays(today, 1)) return 'tomorrow';
    return '';
  }
  function followupDateMatches(item, filter, moduleState) {
    const date = item.due_date; const today = currentDate();
    if (filter === 'all') return true;
    if (['today', 'tomorrow', 'overdue'].includes(filter)) return commandDateBucket(item) === filter;
    if (filter === 'custom') return (!moduleState.customStart || date >= moduleState.customStart) && (!moduleState.customEnd || date <= moduleState.customEnd);
    if (filter === 'yesterday') return date === addCalendarDays(today, -1);
    if (filter === 'week') return date >= today && date < addCalendarDays(today, 7);
    if (filter === 'month') return date.slice(0, 7) === today.slice(0, 7);
    return true;
  }

  function filteredItems() {
    const moduleState = stateForModule(); const search = moduleState.search.trim().toLowerCase();
    const matchesOverdueTask = item => {
      if (!moduleState.overdueType) return true;
      const task = canonicalTaskType(item);
      return task === moduleState.overdueType;
    };
    const matchesTaskGroup = item => {
      if (!moduleState.taskGroup) return true;
      const task = canonicalTaskType(item);
      return task === moduleState.taskGroup;
    };
    return items().filter(item => followupDateMatches(item, moduleState.date, moduleState) && (!moduleState.selectedDate || item.due_date === moduleState.selectedDate) && (!moduleState.agentId || item.assigned_agent_id === moduleState.agentId) && (!moduleState.type || item.type === moduleState.type) && (!moduleState.taskGroup || matchesTaskGroup(item)) && (!moduleState.taskType || canonicalTaskType(item) === moduleState.taskType) && (!moduleState.overdueType || (status(item) === 'Overdue' && matchesOverdueTask(item))) && (!moduleState.temperature || String(item.lead_temperature || '').trim().toLowerCase().replace(/[\s-]+/g, '_') === moduleState.temperature) && (!moduleState.city || String(item.city || '').trim().toLowerCase() === String(moduleState.city).trim().toLowerCase()) && (!search || [item.customer, phoneSearchText(item), item.agent, item.type, item.notes, item.last_activity_description].some(part => String(part || '').toLowerCase().includes(search))));
  }

  function sortItems(itemsToSort) {
    const moduleState = stateForModule(); const direction = moduleState.sortDirection === 'desc' ? -1 : 1;
    const statusOrder = { Overdue: 0, Pending: 1, Contacted: 2, Rescheduled: 3, Missed: 4, Completed: 5, Cancelled: 6 };
    const comparable = item => {
      if (moduleState.sortKey === 'lastActivityDate') return Date.parse(item.last_activity_at || item.updated_at || '') || 0;
      if (moduleState.sortKey === 'status') return statusOrder[status(item)] ?? 99;
      if (moduleState.sortKey === 'assignedAgent') return String(item.agent || '').toLowerCase();
      if (moduleState.sortKey === 'name') return String(item.customer || '').toLowerCase();
      return `${item.due_date || ''} ${item.due_time || ''}`;
    };
    return [...itemsToSort].sort((left, right) => {
      const a = comparable(left); const b = comparable(right);
      if (a < b) return -1 * direction;
      if (a > b) return 1 * direction;
      return String(left.customer || '').localeCompare(String(right.customer || ''), undefined, { sensitivity: 'base' }) * direction;
    });
  }

  const twoDigitCallingCodes = new Set(['20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47', '48', '49', '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66', '81', '82', '84', '86', '90', '91', '92', '93', '94', '95', '98']);
  function internationalCallingCode(digits) {
    if (digits.startsWith('1') || digits.startsWith('7')) return digits.slice(0, 1);
    if (twoDigitCallingCodes.has(digits.slice(0, 2))) return digits.slice(0, 2);
    return digits.slice(0, Math.min(3, Math.max(1, digits.length - 4)));
  }
  function maskPhone(phone) {
    const raw = String(phone || '').trim(); const digits = raw.replace(/\D/g, '');
    if (!digits) return 'Not available';
    const suffix = digits.slice(-4); const country = raw.startsWith('+') && digits.length > 4 ? `+${internationalCallingCode(digits)} ` : '';
    return `${country}••• ••• ${suffix}`;
  }

  function phoneEntries(item = {}) {
    let supplied = item.phone_numbers;
    if (typeof supplied === 'string') {
      try { supplied = JSON.parse(supplied); } catch { supplied = []; }
    }
    const candidates = Array.isArray(supplied) ? supplied : [];
    const legacy = [
      item.phone || item.customer_phone ? { number: item.phone || item.customer_phone, is_primary: true } : null,
      item.whatsapp_number || item.customer_whatsapp_number ? { number: item.whatsapp_number || item.customer_whatsapp_number, is_whatsapp: true } : null
    ].filter(Boolean);
    const hasExplicitPrimary = candidates.some(value => typeof value === 'object' && value?.is_primary);
    const seen = new Set();
    return [...candidates, ...legacy].map((entry, index) => {
      const source = typeof entry === 'string' ? { number: entry } : (entry || {});
      const number = String(source.number || source.phone_number || source.normalized_number || source.normalized || source.e164 || source.phone || source.value || '').trim();
      let key = number.replace(/\D/g, '') || number.toLowerCase();
      if (/^0\d{8,10}$/.test(key)) key = `92${key.slice(1)}`;
      if (!number || seen.has(key)) return null;
      seen.add(key);
      const isPrimary = Boolean(source.is_primary || source.primary || (!index && !hasExplicitPrimary));
      const isWhatsapp = Boolean(source.is_whatsapp || source.whatsapp);
      const label = String(source.label || source.type || (isPrimary ? 'Primary' : isWhatsapp ? 'WhatsApp' : '')).trim();
      return { ...source, number, is_primary: isPrimary, is_whatsapp: isWhatsapp, label };
    }).filter(Boolean).slice(0, 5);
  }

  function phoneSearchText(item) {
    return phoneEntries(item).map(entry => entry.number).join(' ');
  }

  function followupContactMarkup(item) {
    const numbers = phoneEntries(item);
    const privacy = window.AureumContactPrivacy;
    if (!numbers.length) return privacy?.render ? privacy.render('', { emptyLabel: 'Not available' }) : '<span data-followup-phone-mask>Not available</span>';
    const phonePermissions = privacy?.permissions?.(item) || { canReveal: true, canCopy: true };
    return `<div class="followup-phone-list">${numbers.map((entry, index) => {
      const label = entry.label || (entry.is_primary ? 'Primary' : entry.is_whatsapp ? 'WhatsApp' : `Number ${index + 1}`);
      if (privacy?.render) {
        const privateMarkup = privacy.render(entry.number, {
          label,
          showLabel: true,
          canReveal: phonePermissions.canReveal,
          canCopy: phonePermissions.canCopy,
          className: 'followup-phone-value'
        });
        return `<div class="followup-phone-cell" data-followup-phone-entry="${index}">${privateMarkup}</div>`;
      }
      return `<div class="followup-phone-cell" data-followup-phone-entry="${index}"><span class="followup-phone-value"><span>${esc(maskPhone(entry.number))}</span><small>${esc(label)}</small></span></div>`;
    }).join('')}</div>`;
  }

  function emptyState() {
    const moduleState = stateForModule();
    if (moduleState.overdueType) return `<div class="empty-state followup-context-empty"><strong>No overdue ${esc(moduleState.overdueType.toLowerCase())} tasks.</strong><br/>Try another overdue task or clear the filters.</div>`;
    if (moduleState.date === 'yesterday') return '<div class="empty-state followup-context-empty"><strong>No follow-ups for yesterday.</strong><br/>Choose another date to review the schedule.</div>';
    if (moduleState.date === 'today') return '<div class="empty-state followup-context-empty"><strong>No follow-ups due today.</strong><br/>The current filters have no scheduled work.</div>';
    if (moduleState.date === 'tomorrow') return '<div class="empty-state followup-context-empty"><strong>No follow-ups for tomorrow.</strong><br/>Choose another date to review the schedule.</div>';
    if (moduleState.recordedTaskType) return '<div class="empty-state followup-context-empty"><strong>No follow-ups match the selected recorded task filters.</strong><br/>Choose another task filter or clear the filters.</div>';
    if (moduleState.workflowStatus) return '<div class="empty-state followup-context-empty"><strong>No follow-ups match the selected workflow status.</strong><br/>Clear a filter or select another status.</div>';
    if (moduleState.taskGroup || moduleState.taskType) return `<div class="empty-state followup-context-empty"><strong>No ${esc((moduleState.taskGroup || moduleState.taskType).toLowerCase())} tasks match this view.</strong><br/>Clear a filter or select another task type.</div>`;
    if (moduleState.search) return '<div class="empty-state followup-context-empty"><strong>No clients match your search.</strong><br/>Check the name, number, task, or agent and try again.</div>';
    if (moduleState.temperature) return '<div class="empty-state followup-context-empty"><strong>No follow-ups match the selected lead temperature.</strong><br/>Choose another temperature or clear the filters.</div>';
    return '<div class="empty-state followup-context-empty"><strong>No follow-ups match the selected filters.</strong><br/>Clear a filter or schedule the next task.</div>';
  }

  function table(itemsToRender) {
    if (!state.followups?.loading && !state.followups?.error) window.AureumLeadActionCenter?.prepareAnnotations?.('follow-ups', itemsToRender.map(item => item.lead_id || item.leadId));
    if (!itemsToRender.length) return emptyState();
    return `<div class="table-wrap followup-table-wrap"><table class="followup-approved-table" aria-label="Follow-up schedule"><thead><tr><th scope="col">Name</th><th scope="col">Number</th><th scope="col">Recent Task</th><th scope="col">Last Activity Date</th><th scope="col">Schedule Status</th><th scope="col">Last Activity</th><th scope="col">Assigned Agent</th><th scope="col">Add New Task</th></tr></thead><tbody>${itemsToRender.map(item => { const workflowStatus = workflowStatusLabel(item.workflow_status); const recentTask = recordedTaskLabel(item); const activity = window.AureumFollowUpNoteUI.activityDetails(item).description; return `<tr data-followup-module-open="${esc(item.id)}" tabindex="0" aria-label="Open tasks for ${esc(item.customer)}">
      <td data-label="Name"><button class="followup-customer-button" data-followup-module-open="${esc(item.id)}"><b>${esc(item.customer)}</b></button>${customerTagChips(item)}</td>
      <td class="crm-contact-cell" data-label="Number" data-followup-phone>${followupContactMarkup(item)}</td>
      <td data-label="Recent Task"><div class="followup-task-cell"><strong title="Current workflow status">${esc(workflowStatus || 'No workflow status')}</strong><span>Last recorded: ${esc(recentTask)}</span></div>${!state.followups?.loading && !state.followups?.error ? window.AureumLeadActionCenter?.annotation?.(item.lead_id || item.leadId) || '' : ''}</td>
      <td data-label="Last Activity Date">${window.AureumFollowUpNoteUI.activity(item, { dateTimeOnly: true })}</td><td data-label="Schedule Status">${statusBadge(item)}</td><td data-label="Last Activity"><span class="followup-last-activity" title="${esc(activity)}">${esc(activity)}</span></td><td data-label="Assigned Agent">${esc(item.agent)}</td>
      <td class="followup-task-action-cell" data-label="Add New Task"><button type="button" class="btn btn-secondary btn-sm followup-add-task" data-followup-module-add-task="${esc(item.id)}" data-followup-id="${esc(item.id)}" aria-label="Open task actions for ${esc(item.customer)}" title="Add Task or view Task History"><span aria-hidden="true">+</span></button></td></tr>`; }).join('')}</tbody></table></div>`;
  }

  function calendar(itemsToRender) {
    const moduleState = stateForModule(); const month = moduleState.calendarMonth || currentDate().slice(0, 7); const [year, monthNumber] = month.split('-').map(Number); const days = metrics.getFollowUpCalendarDays(itemsToRender, month); const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay(); const blanks = Array.from({ length: firstDay }, () => '<span class="followup-calendar-empty"></span>').join('');
    return `<section class="card followup-calendar-card"><div class="followup-calendar-head"><div><div class="eyebrow">Schedule map</div><h3>${new Date(Date.UTC(year, monthNumber - 1, 1)).toLocaleString(undefined, { timeZone: 'UTC', month: 'long', year: 'numeric' })}</h3></div><div class="header-actions"><button class="table-action" data-followup-module-month="prev"></button><button class="table-action" data-followup-module-month="today">Today</button><button class="table-action" data-followup-module-month="next">→</button></div></div><div class="followup-calendar-week">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => `<span>${day}</span>`).join('')}</div><div class="followup-calendar-grid">${blanks}${days.map(day => `<button class="followup-calendar-day ${moduleState.selectedDate === day.date ? 'selected' : ''}" data-followup-module-calendar-date="${day.date}"><strong>${day.day}</strong><span class="followup-calendar-dots">${day.hasScheduled ? '<i class="scheduled"></i>' : ''}${day.hasCompleted ? '<i class="completed"></i>' : ''}${day.hasOverdue ? '<i class="overdue"></i>' : ''}</span></button>`).join('')}</div><div class="followup-calendar-legend"><span><i class="scheduled"></i> Scheduled</span><span><i class="completed"></i> Completed</span><span><i class="overdue"></i> Overdue</span></div></section>`;
  }

  const recordedCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  function groupRecordedCount(counts, options) {
    if (!counts) return null;
    const values = options.map(option => recordedCount(counts[option]));
    return values.every(value => value !== null) ? values.reduce((total, value) => total + value, 0) : null;
  }
  function recordedFilterControls(moduleState, facet) {
    const expanded = Boolean(moduleState.additionalFiltersExpanded);
    const selected = Object.values(recordedFilterLevels).filter(key => moduleState[key]).length;
    const toggle = `<button type="button" class="btn btn-secondary btn-sm followup-additional-filters-toggle" data-followup-module-additional-filters-toggle aria-expanded="${expanded}" aria-controls="followup-additional-filters"><span aria-hidden="true" class="followup-additional-filters-icon">${expanded ? '−' : '+'}</span> Additional Filters${selected ? `<span class="followup-additional-filters-active-count" aria-label="${selected} active task filters">${selected}</span>` : ''}</button>`;
    const group = (level, heading, allLabel, options, counts, total) => {
      const key = recordedFilterLevels[level];
      const choices = [['', allLabel, total], ...options.map(option => [option, option === 'Unrecorded' ? 'No recorded task' : option, recordedCount(counts?.[option])])];
      return `<div class="followup-recorded-filter-group"><span class="followup-recorded-filter-label">${heading}</span><div class="followup-recorded-filter-choices" role="group" aria-label="${heading}">${choices.map(([value, label, count]) => `<button type="button" class="followup-choice-chip followup-recorded-filter-chip${moduleState[key] === value ? ' is-selected' : ''}" aria-pressed="${moduleState[key] === value}" data-followup-module-recorded-task-${level}="${esc(value)}"><span>${esc(label)}</span><span class="followup-recorded-filter-count" data-followup-recorded-count>${count === null ? '—' : esc(count)}</span></button>`).join('')}</div></div>`;
    };
    let content = '';
    if (expanded) {
      const type = moduleState.recordedTaskType;
      const subtype = moduleState.recordedTaskSubtype;
      const subtypes = recordedTaskSubtypes(type);
      const outcomes = recordedTaskOutcomes(type, subtype);
      content = '<h3 class="followup-recorded-filter-title">Latest recorded task</h3>'
        + group('type', 'Task type', 'All task types', recordedTaskTypes, facet?.types, recordedCount(facet?.total))
        + (subtypes.length ? group('subtype', 'Sub-task', 'All sub-tasks', subtypes, facet?.subtypes, groupRecordedCount(facet?.subtypes, subtypes)) : '')
        + (outcomes.length ? group('outcome', 'Outcome', 'All outcomes', outcomes, facet?.outcomes, groupRecordedCount(facet?.outcomes, outcomes)) : '');
    }
    const panel = `<section class="followup-additional-filters-panel" id="followup-additional-filters" aria-label="Latest recorded task filters" data-followup-module-additional-filters${expanded ? '' : ' hidden'}>${content}</section>`;
    return { toggle, panel };
  }

  function renderFollowupsModule() {
    const moduleState = stateForModule(); const all = items();
    // Never show rows or counts from a previous filter or a committed task's old status.
    const temperatureMismatch = moduleState.temperature !== (state.followups?.appliedTemperature || '');
    const searchMismatch = String(moduleState.search || '').trim().replace(/\s+/g, ' ').toLowerCase() !== (state.followups?.appliedSearch || '');
    const workflowStatusMismatch = state.followups?.appliedWorkflowStatus === null || moduleState.workflowStatus !== (state.followups?.appliedWorkflowStatus || '');
    const recordedTaskMismatch = Object.values(recordedFilterLevels).some(key => {
      const applied = state.followups?.[`applied${key.charAt(0).toUpperCase()}${key.slice(1)}`];
      return applied === null || moduleState[key] !== (applied || '');
    });
    // A previously successful response must belong to the entire selected
    // scope, not just the three task selectors. Date/calendar, city, agent,
    // and legacy filter changes can make every old row and summary misleading.
    const appliedFacetIdentity = state.followups?.appliedRecordedFacetIdentity;
    const scopeMismatch = appliedFacetIdentity !== undefined && appliedFacetIdentity !== recordedFacetIdentity(moduleState);
    const filterMismatch = temperatureMismatch || searchMismatch || workflowStatusMismatch || recordedTaskMismatch || scopeMismatch;
    const visible = filterMismatch ? [] : all;
    const matchingTotal = filterMismatch ? 0 : Number(state.followups?.meta?.total ?? visible.length);
    const localSummary = metrics.getFollowUpSummaryStats(visible);
    const serverSummary = state.followups?.meta?.summary;
    const summary = filterMismatch ? { all: '—', overdue: '—', today: '—', tomorrow: '—' }
      : serverSummary && typeof serverSummary === 'object'
      ? { all: Number(serverSummary.all || 0), overdue: Number(serverSummary.overdue || 0), today: Number(serverSummary.today || 0), tomorrow: Number(serverSummary.tomorrow || 0) }
      : { all: matchingTotal, overdue: localSummary.overdue, today: visible.filter(item => commandDateBucket(item) === 'today').length, tomorrow: visible.filter(item => commandDateBucket(item) === 'tomorrow').length };
    const facets = state.followups?.meta?.facets || {};
    // Facet counts are full server intersections, never a count of visible page rows.
    const recordedFilters = recordedFilterControls(moduleState,
      !filterMismatch && !state.followups?.loading && !state.followups?.error
      && state.followups?.appliedRecordedFacetIdentity === recordedFacetIdentity(moduleState) ? facets.recordedTasks : null);
    const facetOptions = (name, fallback = []) => Array.isArray(facets[name]) && facets[name].length
      ? facets[name].map(item => [String(item.value ?? ''), String(item.label ?? item.value ?? '')]).filter(([facetValue]) => facetValue)
      : fallback;
    const agents = facetOptions('agents', [...new Map(all.filter(item => item.assigned_agent_id).map(item => [item.assigned_agent_id, [item.assigned_agent_id, item.agent]])).values()]);
    const cityFacetValues = facetOptions('cities').map(([facetValue]) => facetValue).concat(Array.isArray(state.followups?.meta?.filters?.cities) ? state.followups.meta.filters.cities : []);
    const cityValues = [...new Map([...cityFacetValues, ...all.map(item => item.city)].filter(Boolean).map(city => [String(city).toLowerCase(), String(city)])).values()].sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }));
    if (state.followups?.loading && !state.followups.items?.length && !state.followups.meta) return pageHeader('Daily rhythm', 'Follow-ups', 'Loading your permitted follow-up schedule.');
    const error = state.followups?.error ? `<div class="empty-state"><strong>Unable to load follow-ups</strong><br/>${esc(state.followups.error)}<br/><button class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>` : '';
    const lastSuccessfulAt = Number(state.followups?.lastSuccessfulAt || 0);
    const lastUpdated = lastSuccessfulAt
      ? (window.AureumPreferences?.formatDateTime
        ? window.AureumPreferences.formatDateTime(new Date(lastSuccessfulAt))
        : new Date(lastSuccessfulAt).toLocaleString('en-US', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short', hour12: true }))
      : 'an earlier refresh';
    const staleBanner = !filterMismatch && state.followups?.error && all.length
      ? `<div class="followup-stale-banner" role="alert"><div><strong>Could not refresh Follow-ups.</strong><span>Showing results last updated ${esc(lastUpdated)}.</span><small>${esc(state.followups.error)}</small></div><button type="button" class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>`
      : '';
    const cityFilter = select('followup_city', [['', 'All cities'], ...cityValues.map(city => [city, city])], moduleState.city).replace('name="followup_city"', 'name="followup_city" aria-label="Filter by city" data-followup-module-city');
    // Use the same control in each portal. Personal ownership is enforced by
    // authentication, so the locked filter must not include any owner IDs.
    const agentFilter = role() === 'SALES_AGENT'
      ? '<select name="followup_agent" aria-label="Filter by agent" data-followup-module-agent disabled><option value="">My assigned records</option></select>'
      : select('followup_agent', [['', 'All agents'], ...agents], moduleState.agentId).replace('name="followup_agent"', 'name="followup_agent" aria-label="Filter by agent" data-followup-module-agent');
    const temperatureChips = [['', 'All temperatures'], ...temperatures].map(([value, label]) =>
      `<button type="button" class="followup-choice-chip${value ? ` temperature-${value.replace(/_/g, '-')}` : ''}${moduleState.temperature === value ? ' is-selected' : ''}" data-followup-module-temperature-chip="${value}" aria-pressed="${moduleState.temperature === value}">${label}</button>`
    ).join('');
    const temperatureFilter = `<div class="followup-temperature-filter"><span class="lead-workflow-label">Lead temperature</span><div class="followup-choice-chips" role="group" aria-label="Filter by lead temperature">${temperatureChips}</div></div>`;
    const workflowFilter = `<div class="followup-workflow-status-control"><div class="followup-workflow-status-heading"><label for="followup-workflow-status">Status</label><details class="followup-workflow-status-help" data-followup-workflow-status-help><summary aria-label="About workflow status" title="About workflow status">?</summary><div class="followup-workflow-status-explanation" id="followup-workflow-status-explanation">Status shows the current saved next action. Last recorded shows actual task history. Use the + button on a client row to add a task or view that client's Task History.</div></details></div>${select('followup_workflow_status', [['', 'All statuses'], ...workflowStatuses], moduleState.workflowStatus).replace('name="followup_workflow_status"', 'name="followup_workflow_status" id="followup-workflow-status" data-followup-module-workflow-status aria-label="Filter by workflow status" aria-describedby="followup-workflow-status-explanation"')}</div>`;
    const pager = filterMismatch ? '' : window.AureumPagination?.render(state.followups?.meta || { page: moduleState.pagination.page, pageSize: moduleState.pagination.pageSize, total: matchingTotal }, 'followups', { busy: Boolean(state.followups?.loading) }) || '';
    const heroDate = ['all', 'overdue', 'today', 'tomorrow'].includes(moduleState.date) && !moduleState.selectedDate ? moduleState.date : '';
    const heroScope = role() === 'SALES_AGENT' ? 'My follow-up report' : role() === 'SALES_MANAGER' ? 'Manager-level report' : 'Admin-level report';
    const heroStat = (key, label, helper, count, tone = '') => `<button type="button" class="followup-summary-stat ${tone} ${heroDate === key ? 'is-active' : ''}" data-followup-module-hero-date="${key}" aria-pressed="${heroDate === key}"><span>${label}</span><small>${helper}</small><strong>${esc(count)}</strong></button>`;
    const summaryStrip = `<section class="card followup-command-summary" aria-labelledby="followup-command-title"><div class="followup-command-head"><div><h2 id="followup-command-title">Follow-up command center</h2><p>Review overdue and upcoming work by date, task, lead temperature, and city.</p></div><div class="followup-command-actions"><button type="button" class="btn btn-secondary btn-sm followup-command-clear" data-followup-module-clear>Clear filters</button><span class="followup-command-scope">${esc(heroScope)}</span></div></div><div class="followup-summary-strip" role="group" aria-label="Follow-up date buckets">${heroStat('all', 'All follow-ups', 'Current view', summary.all)}${heroStat('overdue', 'Overdue', 'Needs recovery', summary.overdue, 'is-overdue')}${heroStat('today', 'Today', 'Upcoming today', summary.today)}${heroStat('tomorrow', 'Tomorrow', 'Due tomorrow', summary.tomorrow)}</div></section>`;
    const filterMarkup = `<div class="followup-filter-layout"><div class="followup-filter-row followup-filter-row-primary"><div class="search-box">${icons.search}<input data-followup-module-search aria-label="Search follow-ups" value="${esc(moduleState.search)}" placeholder="Search client, phone, or notes..." /></div>${agentFilter}${workflowFilter}${recordedFilters.toggle}</div>${recordedFilters.panel}<div class="followup-filter-row followup-filter-row-secondary">${temperatureFilter}${cityFilter}<button class="btn btn-secondary btn-sm" data-followup-module-clear>Clear</button></div></div>`;
    const registryContent = searchMismatch
      ? state.followups?.error
        ? `<div class="empty-state" role="alert"><strong>Unable to search follow-ups.</strong><br/>${esc(state.followups.error)}<br/><button type="button" class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>`
        : '<div class="empty-state" role="status">Searching follow-ups.</div>'
      : temperatureMismatch
      ? state.followups?.error
        ? `<div class="empty-state" role="alert"><strong>Unable to apply the selected lead temperature.</strong><br/>Previous results are hidden because they do not match the selected filter.<br/>${esc(state.followups.error)}<br/><button type="button" class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>`
        : '<div class="empty-state" role="status">Applying lead temperature filter…</div>'
      : workflowStatusMismatch
      ? state.followups?.error
        ? `<div class="empty-state" role="alert"><strong>Unable to refresh workflow status.</strong><br/>Previous results are hidden because they may no longer be current.<br/>${esc(state.followups.error)}<br/><button type="button" class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>`
        : '<div class="empty-state" role="status">Refreshing workflow status.</div>'
      : recordedTaskMismatch
      ? state.followups?.error
        ? `<div class="empty-state" role="alert"><strong>Unable to apply the selected recorded task filters.</strong><br/>Previous results are hidden because they do not match the selected filters.<br/>${esc(state.followups.error)}<br/><button type="button" class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>`
        : '<div class="empty-state" role="status">Applying recorded task filters.</div>'
      : scopeMismatch
      ? state.followups?.error
        ? `<div class="empty-state" role="alert"><strong>Unable to refresh the selected follow-up scope.</strong><br/>Previous results are hidden because they do not match the selected filters.<br/>${esc(state.followups.error)}<br/><button type="button" class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>`
        : '<div class="empty-state" role="status">Refreshing the selected follow-up scope.</div>'
      : state.followups?.loading && !all.length ? '<div class="empty-state" role="status">Refreshing the permitted follow-up schedule.</div>' : error && !all.length ? error : table(visible);
    return pageHeader('Daily rhythm', 'Follow-ups', role() === 'SALES_AGENT' ? 'Work the next conversation assigned to your advisor account.' : role() === 'SALES_MANAGER' ? "Coordinate the team's next conversations and recover overdue commitments." : 'Protect every customer conversation with a clear owner, due time, temperature, and outcome.', `<button class="btn btn-secondary" data-followup-module-reload>Refresh</button><button class="btn btn-gold" data-followup-module-create>+ New Client Follow-up</button>`) + summaryStrip + staleBanner + `<section class="card table-card followup-registry-card" aria-busy="${Boolean(state.followups?.loading)}">${filterMarkup}${moduleState.date === 'custom' ? `<div class="followup-custom-date-bar"><label>Start date<input type="date" data-followup-module-custom-start value="${esc(moduleState.customStart)}" /></label><label>End date<input type="date" data-followup-module-custom-end value="${esc(moduleState.customEnd)}" /></label><button class="btn btn-gold btn-sm" data-followup-module-apply-custom>Apply range</button></div>` : ''}${registryContent}${pager}</section>`;
  }

  function nextAvailableSchedule() {
    const instant = new Date(Date.now() + 60 * 60000);
    instant.setSeconds(0, 0);
    const remainder = instant.getMinutes() % 5;
    if (remainder) instant.setMinutes(instant.getMinutes() + (5 - remainder));
    const parts = dateUtils.zonedNowParts(instant);
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    return date === currentDate() ? { date, time: `${parts.hour}:${parts.minute}` } : { date: addCalendarDays(currentDate(), 1), time: '10:00' };
  }

  const inferMessageOutcome = (channel, note) => {
    const prefixes = window.AureumFollowUpMessageFormat?.PREFIXES?.[channel] || {};
    const text = String(note || '').trim();
    return Object.entries(prefixes).find(([, prefix]) => text === prefix || text.startsWith(`${prefix}\n`))?.[0] || '';
  };

  function scheduleFields(item = {}, { showTemperature = true, simplifiedNext = true } = {}) {
    const future = dateUtils.toInstant(item.due_date, item.due_time) > Date.now();
    const next = nextAvailableSchedule();
    const taskType = simplifiedNext ? 'Meeting' : nextPendingTaskType(item);
    const pendingLegacySubtype = legacyNextSubtype(item, taskType);
    const pendingSubtype = pendingLegacySubtype || item.next_task_subtype || '';
    const pendingChannel = item.next_task_channel || (taskType === 'Message' ? pendingLegacySubtype : '');
    const pendingNote = item.next_task_notes || '';
    return window.AureumFollowUpNoteUI.scheduleFields({
      dueDate: future ? item.due_date : next.date,
      dueTime: future ? item.due_time : next.time,
      minDate: currentDate(),
      temperature: item.lead_temperature || item.temperature || '',
      taskType,
      taskAction: item.next_task_action || (taskType === 'Meeting' ? 'Arrange Meeting' : taskType),
      taskSubtype: pendingSubtype,
      taskChannel: pendingChannel,
      taskOutcome: item.next_task_outcome || (taskType === 'Message' ? inferMessageOutcome(pendingChannel || pendingSubtype, pendingNote) : ''),
      note: pendingNote,
      showTemperature,
      simplifiedNext
    });
  }

  const historyTasks = ['Call', 'Meeting', 'Message', 'Closed Won'];
  const historyToken = raw => String(raw || '').trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').toLowerCase();
  const historyMetadata = entry => {
    if (entry?.metadata && typeof entry.metadata === 'object') return entry.metadata;
    if (typeof entry?.metadata !== 'string') return {};
    try { const parsed = JSON.parse(entry.metadata); return parsed && typeof parsed === 'object' ? parsed : {}; } catch (_) { return {}; }
  };
  const historyTaskFromText = entry => {
    const text = String(entry?.description || entry?.note || entry?.notes || '').trim();
    if (/^(?:whatsapp|sms|email|catalogue)\b/i.test(text)) return 'Message';
    if (/^(?:call|phone call)\b/i.test(text) || /^customer\b[^\n.]*\bcall\b/i.test(text)) return 'Call';
    if (/^(?:(?:company|outside|video)\s+)?meeting\b/i.test(text) || /^the customer meeting\b/i.test(text)) return 'Meeting';
    if (/^(?:closed won|the opportunity was successfully closed won)\b/i.test(text)) return 'Closed Won';
    return '';
  };
  const historyTaskFromValue = value => {
    const normalized = historyToken(value);
    if (['call', 'phone call'].includes(normalized)) return 'Call';
    if (['message', 'whatsapp', 'sms', 'email', 'catalogue', 'catalogue sent'].includes(normalized)) return 'Message';
    if (['meeting', 'arrange meeting', 'meet client', 'follow up', 'follow ups', 'general follow up', 'payment plan follow up', 'booking follow up', 'site visit', 'site visit reminder', 'outdoor visit', 'company/site visit', 'company meeting', 'outside meeting', 'video meeting'].includes(normalized)) return 'Meeting';
    if (normalized === 'closed won') return 'Closed Won';
    return '';
  };
  const historyTask = entry => {
    const metadata = historyMetadata(entry);
    const candidates = [metadata.task_type, entry?.task_type, metadata.task_channel, entry?.task_channel, metadata.channel, entry?.channel, metadata.task_subtype, entry?.task_subtype, entry?.follow_up_type, entry?.type, entry?.activity_type];
    for (const candidate of candidates) {
      const normalized = historyToken(candidate);
      if (!normalized) continue;
      const task = historyTaskFromValue(normalized);
      if (task) return task;
    }
    return historyTaskFromText(entry);
  };
  const historyChannel = entry => {
    const metadata = historyMetadata(entry);
    const channels = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email', catalogue: 'Catalogue', 'catalogue sent': 'Catalogue' };
    for (const candidate of [metadata.task_channel, entry?.task_channel, metadata.channel, entry?.channel, metadata.message_channel, entry?.message_channel, metadata.task_subtype, entry?.task_subtype, entry?.follow_up_type, entry?.type, entry?.activity_type]) {
      const channel = channels[historyToken(candidate)];
      if (channel) return channel;
    }
    const textChannel = String(entry?.description || entry?.note || entry?.notes || '').trim().match(/^(WhatsApp|SMS|Email|Catalogue)\b/i)?.[1] || '';
    if (textChannel) return channels[historyToken(textChannel)] || '';
    return '';
  };
  const displayTemperature = value => {
    const token = historyToken(value);
    return (constants.temperatures || ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold']).find(label => historyToken(label) === token) || String(value || '');
  };
  const completedHistoryFollowUp = entry => Boolean(entry?.completed_at) || historyToken(entry?.lifecycle_status || entry?.status) === 'completed';
  const lifecycleHistoryActivity = entry => {
    const metadata = historyMetadata(entry);
    const candidates = [entry?.activity_type, entry?.event_type, entry?.action, metadata.activity_type, metadata.event_type, metadata.lifecycle_status, entry?.description];
    return candidates.some(value => /^(?:follow up |followup )(?:completed|missed|cancelled|canceled|rescheduled)(?:\b|$)/.test(historyToken(value)));
  };
  function historyEntry(entry, source) {
    const metadata = historyMetadata(entry);
    const task = historyTask(entry);
    const neutralLifecycle = !task && ['activity', 'timeline'].includes(source) && lifecycleHistoryActivity(entry);
    if (!task && source !== 'note' && !neutralLifecycle) return null;
    const explicitSubtype = task ? (metadata.task_subtype ?? entry?.task_subtype ?? '') : '';
    const channel = task === 'Message' ? historyChannel(entry) : '';
    const rawSubtype = channel || String(explicitSubtype || '').trim();
    const subtype = historyToken(rawSubtype) === historyToken(task) ? '' : visibleTaskSubtype(rawSubtype);
    const outcome = task ? String(metadata.task_outcome ?? entry?.task_outcome ?? (source === 'followup' ? 'Completed' : '')).trim() : '';
    const evidenceIds = Array.isArray(metadata.evidence_ids) ? metadata.evidence_ids : (Array.isArray(metadata.task_evidence_ids) ? metadata.task_evidence_ids : []);
    const rawEvidence = entry?.evidence || metadata.evidence || evidenceIds.map(id => ({ id }));
    const evidence = (Array.isArray(rawEvidence) ? rawEvidence : rawEvidence ? [rawEvidence] : []).filter(Boolean);
    const text = String(entry?.description || entry?.note || entry?.notes || entry?.last_activity_description || '').trim();
    if (!text) return null;
    return {
      task, subtype, outcome, text, evidence, source,
      temperature: displayTemperature(metadata.temperature_at_event || metadata.temperature || ''),
      actor: entry?.user_name || entry?.actor_name || entry?.assigned_agent || entry?.user_id || 'Aureum teammate',
      at: source === 'followup' ? (entry?.completed_at || entry?.updated_at || entry?.created_at || '') : (entry?.created_at || entry?.occurred_at || entry?.completed_at || entry?.updated_at || ''),
      logicalRef: metadata.note_id || entry?.note_id || metadata.history_event_id || entry?.history_event_id || ''
    };
  }
  const historySignature = entry => [entry.task, entry.subtype, entry.outcome, entry.text, entry.actor].map(value => historyToken(value)).join('|');
  const historyRemarks = entry => {
    const match = String(entry?.text || '').match(/(?:^|\n)Sales?\s+Remarks\s*:\s*([\s\S]*)$/i);
    return historyToken(match?.[1] || '');
  };
  const historyNoteDuplicate = (left, right) => {
    if (!historyTimesMatch(left, right) || historyToken(left.actor) !== historyToken(right.actor)) return false;
    const leftText = historyToken(left.text); const rightText = historyToken(right.text);
    return (left.source === 'note' && leftText && leftText === historyRemarks(right))
      || (right.source === 'note' && rightText && rightText === historyRemarks(left));
  };
  const historyTimesMatch = (left, right) => {
    const leftTime = Date.parse(left.at || ''); const rightTime = Date.parse(right.at || '');
    return Number.isFinite(leftTime) && Number.isFinite(rightTime) && Math.abs(leftTime - rightTime) <= 15000;
  };
  const mergeHistoryEvidence = (left = [], right = []) => [...new Map([...left, ...right].map(item => {
    const id = typeof item === 'string' ? item : item?.id;
    return [String(id || JSON.stringify(item)), item];
  })).values()];
  const historyEvidenceUrl = id => {
    const path = `/api/follow-up-evidence/${encodeURIComponent(id)}`;
    if (typeof apiUrl === 'function') return apiUrl(path);
    return `${String(window.__AUREUM_API_BASE_URL__ || '').replace(/\/+$/, '')}${path}`;
  };
  function unifiedHistoryEntries(detail) {
    const activities = Array.isArray(detail?.activity) ? detail.activity : [];
    const timeline = Array.isArray(detail?.timeline) ? detail.timeline : [];
    const recordedActivities = [...activities, ...timeline];
    const notes = (Array.isArray(detail?.notes) ? detail.notes : []).map(note => {
      if (historyTask(note) || !note?.id) return note;
      const relatedActivity = recordedActivities.find(activity => {
        const metadata = historyMetadata(activity);
        return String(metadata.note_id || activity?.note_id || '') === String(note.id);
      });
      return relatedActivity ? { ...note, metadata: { ...historyMetadata(relatedActivity), ...historyMetadata(note), note_id: note.id } } : note;
    });
    const sources = [
      ...activities.map(entry => [entry, 'activity']),
      ...timeline.map(entry => [entry, 'timeline']),
      ...notes.map(entry => [entry, 'note']),
      ...(Array.isArray(detail?.followUps) ? detail.followUps.filter(completedHistoryFollowUp).map(entry => [entry, 'followup']) : [])
    ];
    const rank = { activity: 4, timeline: 3, note: 2, followup: 1 };
    const candidates = sources.map(([entry, source]) => historyEntry(entry, source)).filter(Boolean)
      .sort((left, right) => (rank[right.source] - rank[left.source]) || String(right.at || '').localeCompare(String(left.at || '')));
    const unique = [];
    for (const candidate of candidates) {
      const duplicate = unique.find(entry => (entry.logicalRef && entry.logicalRef === candidate.logicalRef)
        || (historySignature(entry) === historySignature(candidate) && historyTimesMatch(entry, candidate))
        || historyNoteDuplicate(entry, candidate));
      if (!duplicate) { unique.push(candidate); continue; }
      duplicate.evidence = mergeHistoryEvidence(duplicate.evidence, candidate.evidence);
      if (!duplicate.temperature) duplicate.temperature = candidate.temperature;
    }
    return unique.sort((left, right) => String(right.at || '').localeCompare(String(left.at || '')));
  }

  function renderUnifiedHistory(detail, activityTime, moduleState) {
    const entries = unifiedHistoryEntries(detail);
    const taskFilters = ['All', ...historyTasks];
    if (!taskFilters.includes(moduleState.historyTask)) moduleState.historyTask = 'All';
    const filtered = entries.filter(entry => moduleState.historyTask === 'All' || entry.task === moduleState.historyTask);
    const controls = `<div class="followup-history-filters"><span class="followup-section-label">Task</span><div class="followup-choice-chips" role="group" aria-label="Filter task history">${taskFilters.map(filter => `<button type="button" class="followup-choice-chip ${moduleState.historyTask === filter ? 'is-selected' : ''}" aria-pressed="${moduleState.historyTask === filter}" data-followup-history-task="${esc(filter)}">${esc(filter)}</button>`).join('')}</div></div>`;
    const cards = filtered.length ? filtered.map(entry => {
      const displayTask = entry.task || 'Recorded note';
      const title = [displayTask, entry.subtype, entry.outcome].filter(Boolean).join(' \u00b7 ');
      const evidence = (entry.evidence || []).map(item => {
        const id = typeof item === 'string' ? item : item.id;
        const url = id ? historyEvidenceUrl(id) : '';
        return url ? `<a class="followup-evidence-link" href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="Meeting evidence" loading="lazy" />View image</a>` : '';
      }).join('');
      return `<article class="followup-history-row customer-history-row"><div class="customer-note-head"><strong>${esc(title)}</strong><span>${esc(entry.actor)}</span></div><div class="followup-history-tags"><span>${esc(displayTask)}</span>${entry.subtype ? `<span>${esc(entry.subtype)}</span>` : ''}${entry.outcome ? `<span>${esc(entry.outcome)}</span>` : ''}${entry.temperature ? `<span class="is-temperature">${esc(entry.temperature)}</span>` : ''}</div><p>${esc(entry.text)}</p>${evidence ? `<div class="followup-history-evidence">${evidence}</div>` : ''}<small>${esc(activityTime(entry.at))}</small></article>`;
    }).join('') : '<div class="empty-state">No recorded task history matches these filters.</div>';
    return `<div class="drawer-section followup-history-section"><div class="drawer-section-label">Task history</div>${controls}<div class="followup-history-list">${cards}</div></div>`;
  }

  const sourceContextValue = value => Array.isArray(value) ? (value.filter(Boolean).join(', ') || 'Not captured') : (value === undefined || value === null || String(value).trim() === '' ? 'Not captured' : String(value));
  const sourceContextField = (label, value, { phone = false } = {}) => {
    const content = phone && value && window.AureumContactPrivacy?.render
      ? window.AureumContactPrivacy.render(String(value), { label, showLabel: false, className: 'followup-source-phone' })
      : `<strong>${esc(phone && value ? maskPhone(value) : sourceContextValue(value))}</strong>`;
    return `<div class="followup-source-field"><span>${esc(label)}</span>${content}</div>`;
  };
  const sourceContextSection = (title, fields, { open = false, accessory = '' } = {}) => `<details class="followup-source-section"${open ? ' open' : ''}><summary><span><i aria-hidden="true">›</i>${esc(title)}</span>${accessory}</summary><div class="followup-source-section-body"><div class="followup-source-grid">${fields.join('')}</div></div></details>`;
  function renderFollowupLeadSource(detail, item) {
    const source = detail?.lead_source_context && typeof detail.lead_source_context === 'object' ? detail.lead_source_context : null;
    if (!source) return `<section class="drawer-section followup-source-state" data-followup-drawer-screen="source"><div data-followup-source-heading tabindex="-1"><span class="eyebrow">Lead source</span><h3>Source details unavailable</h3><p>The original enquiry details were not returned for this follow-up.</p></div></section>`;
    const contact = source.lead_and_contact || {}; const quality = source.data_quality || {}; const qualification = source.qualification || {}; const attribution = source.attribution || {}; const processing = source.crm_processing || {};
    const isMeta = String(source.origin || '').toLowerCase() === 'meta';
    const fields = entries => entries.map(([label, field, options]) => sourceContextField(label, field, options));
    const contactFields = fields([['Internal CRM ID', contact.internal_crm_id], ['Meta Lead ID', contact.meta_lead_id], ['Full name', contact.full_name || value(item, 'customer_name', 'customer')], ['Phone number', contact.phone, { phone: true }], ['WhatsApp number', contact.whatsapp_number, { phone: true }], ['Email', contact.email], ['City', contact.city], ['Country', contact.country], ['Area / address', contact.area], ['Active contact', contact.active_contact], ['Consent', contact.consent_status]]);
    const qualityFields = fields([['Original phone', quality.original_phone, { phone: true }], ['Normalized phone', quality.normalized_phone, { phone: true }], ['Phone validation', quality.phone_validation_status], ['Validation reason', quality.phone_validation_reason], ['Duplicate status', quality.duplicate_status], ['Review decision', quality.duplicate_review_status], ['Matching record', quality.matching_record], ['Duplicate reason', quality.duplicate_reason]]);
    const qualificationFields = fields([['Interested in', qualification.interested_in], ['Property type', qualification.property_type], ['Residential property type', qualification.residential_property_type], ['Commercial property type', qualification.commercial_property_type], ['Residential budget', qualification.residential_budget], ['Commercial budget', qualification.commercial_budget || qualification.budget], ['Purpose of investment', qualification.residential_investment_purpose || qualification.purpose], ['Commercial purpose', qualification.commercial_investment_purpose], ['Investment type', qualification.investment_type], ['Down payment', qualification.down_payment], ['Preferred contact', qualification.preferred_contact_method], ['Payment preference', qualification.payment_preference], ['Purchase timeline', qualification.buying_timeline], ['Site visit interest', qualification.site_visit_interest]]);
    const attributionFields = fields([['Source channel', attribution.source_channel], ['Source medium', attribution.source_medium], ['Platform', attribution.platform], ['Campaign name', attribution.campaign_name], ['Campaign ID', attribution.campaign_id], ['Ad set name', attribution.adset_name], ['Ad set ID', attribution.adset_id], ['Ad name', attribution.ad_name], ['Ad ID', attribution.ad_id], ['Form name', attribution.form_name], ['Form ID', attribution.form_id], ['Page ID', attribution.page_id], ['Ingested via', attribution.ingested_via]]);
    const processingFields = fields([['Review status', processing.review_status], ['CRM delivery', processing.crm_delivery], ['CRM lead ID', processing.crm_lead_id], ['Assigned sales agent', processing.assigned_sales_agent], ['Assigned team', processing.assigned_team], ['CRM status', processing.crm_status], ['CRM priority', processing.crm_priority], ['CRM tags', processing.crm_tags], ['Received at', processing.received_at], ['Reviewed by', processing.reviewed_by], ['Reviewed at', processing.reviewed_at], ['Sent to CRM at', processing.crm_sent_at], ['Last updated', processing.last_updated]]);
    const payload = source.capabilities?.has_payload && source.capabilities?.can_view_payload && source.original_payload ? `<details class="followup-source-section"><summary><span><i aria-hidden="true">›</i>Original Meta payload</span><span class="followup-source-hint">Redacted source snapshot</span></summary><div class="followup-source-section-body"><pre class="followup-source-payload">${esc(JSON.stringify(source.original_payload, null, 2))}</pre></div></details>` : '';
    const availability = String(source.availability || 'available').toLowerCase(); const notice = availability === 'available' ? '' : `<div class="followup-source-notice">${availability === 'partial' ? 'Some original source fields were not retained. Available facts are shown below.' : 'Original source details were not captured for this record.'}</div>`;
    return `<section class="drawer-section followup-source-view" data-followup-drawer-screen="source"><div class="followup-source-head" data-followup-source-heading tabindex="-1"><div><span class="eyebrow">${esc(isMeta ? 'Meta lead source' : 'Lead source')}</span><h3>${esc(source.origin_label || 'Original enquiry')}</h3><p>${esc(contact.full_name || value(item, 'customer_name', 'customer'))} &middot; Read-only source context</p></div><span class="followup-source-origin">${esc(source.origin_label || 'Source')}</span></div>${notice}<div class="followup-source-sections">${sourceContextSection('Lead & contact', contactFields, { open: true, accessory: `<span class="followup-source-badge">${esc(source.origin_label || 'Lead source')}</span>` })}${sourceContextSection('Data quality', qualityFields, { accessory: `<span class="followup-source-hint">${esc(quality.duplicate_status || 'No issue detected')}</span>` })}${sourceContextSection('Client qualification', qualificationFields, { accessory: '<span class="followup-source-hint">Original enquiry answers</span>' })}${sourceContextSection(isMeta ? 'Meta attribution' : 'Source attribution', attributionFields, { accessory: '<span class="followup-source-hint">Original acquisition details</span>' })}${sourceContextSection('CRM processing', processingFields, { accessory: `<span class="followup-source-badge">${esc(processing.crm_delivery || 'CRM record')}</span>` })}${payload}</div></section>`;
  }

  function renderFollowupActionHub(item, { closed, addTaskUnavailable }) {
    const customer = value(item, 'customer', 'customer_name');
    const addDisabled = addTaskUnavailable ? ' disabled aria-disabled="true"' : '';
    const addTaskHelp = closed
      ? 'This follow-up is closed. Start a new permitted follow-up from the client record.'
      : addTaskUnavailable
        ? 'The latest task has a terminal result, so another task cannot be scheduled here.'
        : 'Open the Task Centre at Next Task and schedule the next contact.';
    return `<section class="drawer-section followup-action-hub" data-followup-drawer-screen="hub"><div class="followup-action-hub-head"><span class="eyebrow">Quick actions</span><h3>Choose what to open</h3><p>Continue work for ${esc(customer)} without leaving the Follow-ups screen.</p></div><div class="followup-action-hub-grid" role="group" aria-label="Follow-up actions for ${esc(customer)}">
      <button type="button" class="followup-action-hub-card is-add" data-followup-hub-action="add"${addDisabled}><span class="followup-action-hub-icon" aria-hidden="true">+</span><span><strong>Add Task</strong><small>${addTaskHelp}</small></span></button>
      <button type="button" class="followup-action-hub-card is-review" data-followup-hub-action="review"><span class="followup-action-hub-icon" aria-hidden="true">☰</span><span><strong>Task History</strong><small>Open the read-only task history and review remarks by activity category.</small></span></button>
      <button type="button" class="followup-action-hub-card is-source" data-followup-hub-action="source"><span class="followup-action-hub-icon" aria-hidden="true">&#8599;</span><span><strong>Lead Source</strong><small>Review the original enquiry, qualification answers, and acquisition details.</small></span></button>
    </div></section>`;
  }

  function renderFollowupDrawerModule() {
    if (state.drawer === 'create-followup') return renderCreateFollowupDrawerModule();
    const moduleState = stateForModule();
    const detail = state.followupDetail;
    if (!detail) return '<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-drawer-loading-title" tabindex="-1"><div class="drawer-header"><h2 id="followup-drawer-loading-title">Loading follow-up.</h2><button class="drawer-close" data-followup-module-close aria-label="Close">x</button></div></aside>';
    if (moduleState.drawerHydrated === false) {
      moduleState.drawerHydrated = true;
      const focusTarget = moduleState.drawerFocus || (moduleState.drawerView === 'hub' ? 'hub' : '');
      moduleState.drawerFocus = '';
      focusFollowupDrawer(focusTarget);
    }
    if (detail.error) return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-drawer-error-title" tabindex="-1"><div class="drawer-header"><h2 id="followup-drawer-error-title">Unable to open follow-up</h2><button class="drawer-close" data-followup-module-close aria-label="Close">x</button></div><div class="drawer-section">${esc(detail.error)}</div></aside>`;
    const item = detail.data;
    const drawerView = ['hub', 'history', 'source'].includes(moduleState.drawerView) ? moduleState.drawerView : 'task';
    const terminalProfile = Boolean(window.AureumCRMStatusTags?.isTerminal(item.lead_status || item.customer_status, item.followup_tags));
    const persistedTerminalOutcome = canonicalTaskType(item) === 'Closed Won' || String(item.task_outcome || '').trim() === 'Not Interested';
    const readOnly = ['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) || Boolean(item.completed_at || item.cancelled_by_closure || terminalProfile || persistedTerminalOutcome);
    if (drawerView === 'task') {
      if (readOnly) moduleState.taskAnchor = 'recent';
      else if (!['recent', 'next'].includes(moduleState.taskAnchor)) moduleState.taskAnchor = 'next';
    }
    const activityTime = value => { const date = value ? new Date(value) : null; return date && Number.isFinite(date.getTime()) ? (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(date) : date.toLocaleString('en-US', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short', hour12: true })) : String(value || ''); };
    const historySections = renderUnifiedHistory(detail, activityTime, moduleState);
    const recentDescription = item.last_activity_description || item.last_activity || customerListNote(item) || 'No client activity has been recorded yet.';
    const recentMeta = item.last_activity_by ? `Recorded by ${item.last_activity_by}` : 'Recorded CRM activity';
    const recentTaskType = canonicalTaskType(item);
    const recentNote = customerListNote(item) || (['No customer activity has been recorded yet.', 'No client activity has been recorded yet.'].includes(recentDescription) ? '' : recentDescription);
    const recentChannel = taskChannel(item);
    const recentTaskContext = { taskType: recentTaskType, taskAction: item.task_action || taskAction(item), taskSubtype: taskSubtype(item), taskChannel: recentChannel, taskOutcome: item.task_outcome || (recentTaskType === 'Message' ? inferMessageOutcome(recentChannel, recentNote) : ''), mode: 'recent' };
    const recentTaskFields = window.AureumFollowUpNoteUI.taskFields(recentTaskContext);
    const recentNoteEditor = window.AureumFollowUpNoteUI.noteEditor({ ...recentTaskContext, note: recentNote, recent: true });
    const recentTerminalHydrated = recentTaskType === 'Closed Won' || recentTaskContext.taskOutcome === 'Not Interested';
    const addTaskUnavailable = readOnly || recentTerminalHydrated;
    if (recentTerminalHydrated && moduleState.taskAnchor === 'next') moduleState.taskAnchor = 'recent';
    const recentTargetClass = moduleState.taskAnchor === 'recent' ? ' is-targeted' : '';
    const nextTargetClass = moduleState.taskAnchor === 'next' ? ' is-targeted' : '';
    const activeTaskView = `<section class="drawer-section followup-task-centre" data-followup-drawer-screen="task"><div class="followup-task-centre-head"><div><span class="eyebrow">Task Centre</span><h3>Recent and next task</h3></div><p>Review the latest client action, then plan the next contact in one workflow.</p></div><div class="followup-task-stack"><section class="drawer-section followup-task-panel is-recent${recentTargetClass}"><div class="followup-task-heading" data-followup-task-section="recent" tabindex="-1"><div><span class="eyebrow">Recent Task</span><h3 data-followup-task-heading>${esc(recentTaskType)}</h3></div>${statusBadge(item)}</div><div class="person-meta">${esc(recentMeta || 'No activity date available')}</div><form id="followup-module-recent-form" class="followup-recent-save-form">${recentTaskFields}${recentNoteEditor}<input type="hidden" name="customer_contacted" value="true" /><input type="hidden" name="next_followup_days" value="none" /><p class="form-hint">Update the selected recent task details and remarks. The original task date is not editable here.</p></form></section>
      <section class="drawer-section followup-task-panel is-next${nextTargetClass}" data-followup-next-panel ${recentTerminalHydrated ? 'hidden' : ''} data-followup-task-section="next" tabindex="-1"><div class="followup-task-heading"><div><h3 data-followup-task-heading>Next Task</h3></div><span class="badge badge-neutral">${esc(item.due_date)} at ${esc(item.due_time)}</span></div><form id="followup-module-reschedule-form">${scheduleFields(item)}</form></section></div><div class="followup-task-centre-status" data-followup-task-centre-status role="status" aria-live="polite" hidden></div><div class="drawer-action-row followup-task-centre-actions"><button class="btn btn-secondary" type="button" data-followup-module-close>Cancel</button><button class="btn btn-gold" type="button" data-followup-module-save-task-centre>Save</button></div>${renderDiscardPrompt()}</section>`;
    const closedTaskView = `<section class="drawer-section followup-task-centre is-closed" data-followup-drawer-screen="task"><div class="followup-task-centre-head"><div><span class="eyebrow">Task Centre</span><h3>Closed task</h3></div><div><span class="badge badge-neutral">Read only</span><p>This follow-up is closed and preserved in History.</p></div></div><div class="followup-task-stack"><section class="drawer-section followup-task-panel is-recent${recentTargetClass}"><div class="followup-task-heading" data-followup-task-section="recent" tabindex="-1"><div><span class="eyebrow">Recent Task</span><h3>${esc(recentTaskType)}</h3></div>${statusBadge(item)}</div><div class="person-meta">${esc(recentMeta || 'Recorded CRM activity')}</div><p class="followup-closed-task-note">${esc(recentNote || recentDescription)}</p></section></div><p class="form-hint">Use + New Client Follow-up from an active client record when another contact is permitted.</p><div class="drawer-action-row followup-task-centre-actions"><button class="btn btn-secondary" type="button" data-followup-module-close>Close</button><button class="btn btn-gold" type="button" data-followup-module-drawer-view="history">View Task History</button></div></section>`;
    const taskView = readOnly ? closedTaskView : activeTaskView;
    const historyView = `<div data-followup-drawer-screen="history">${historySections}</div>`;
    const sourceView = renderFollowupLeadSource(detail, item);
    const actionHub = renderFollowupActionHub(item, { closed: readOnly, addTaskUnavailable });
    const actionNavigation = `<div class="followup-primary-tabs is-three-column" role="group" aria-label="Follow-up actions"><button type="button" class="${drawerView === 'task' ? 'active' : ''}" aria-pressed="${drawerView === 'task'}" data-followup-hub-action="add" data-followup-module-drawer-view="task" ${addTaskUnavailable ? 'disabled aria-disabled="true"' : ''}>Add Task</button><button type="button" class="${drawerView === 'history' ? 'active' : ''}" aria-pressed="${drawerView === 'history'}" data-followup-hub-action="review" data-followup-module-drawer-view="history">Task History</button><button type="button" class="${drawerView === 'source' ? 'active' : ''}" aria-pressed="${drawerView === 'source'}" data-followup-hub-action="source" data-followup-module-drawer-view="source">Lead Source</button></div>`;
    return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-detail-drawer-title"><div class="drawer-header"><div><div class="eyebrow">Follow-up schedule</div><h2 id="followup-detail-drawer-title">${esc(value(item, 'customer', 'customer_name'))}</h2><p class="page-subtitle">${statusBadge(item)} | ${esc(maskPhone(value(item, 'phone', 'customer_phone')))}</p></div><button class="drawer-close" data-followup-module-close aria-label="Close follow-up">x</button></div>
      ${drawerView === 'hub' ? actionHub : `${actionNavigation}${drawerView === 'task' ? taskView : drawerView === 'source' ? sourceView : historyView}`}</aside>`;
  }

  function customerOptions() {
    const moduleState = stateForModule();
    const source = moduleState.customerOptionsLoaded ? (moduleState.customerOptions || []) : (state.customers?.items || []);
    const permitted = role() === 'SALES_AGENT' ? source.filter(item => item.assigned_agent_id === state.authUser?.id) : source;
    const prefill = state.followupPrefill || {};
    const selected = prefill.customer_id && !permitted.some(item => item.id === prefill.customer_id) ? [{ id: prefill.customer_id, full_name: 'Selected client', phone: '' }, ...permitted] : permitted;
    return selected.map(customer => `<option value="${esc(customer.id)}" ${customer.id === prefill.customer_id ? 'selected' : ''}>${esc(value(customer, 'full_name', 'name'))} | ${esc(window.AureumContactPrivacy?.mask(customer.phone) || maskPhone(customer.phone))}</option>`).join('') || '<option value="">No permitted clients available</option>';
  }

  function renderCreateFollowupDrawerModule() {
    const prefill = state.followupPrefill || {};
    const moduleState = stateForModule();
    const recordTaskCentre = ['all-leads', 'task-navigation'].includes(prefill.source) && Boolean(prefill.lead_id || prefill.customer_id);
    const loading = moduleState.customerOptionsLoading && !moduleState.customerOptionsLoaded ? '<p class="form-hint">Loading permitted clients.</p>' : '';
    if (!recordTaskCentre) return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-create-drawer-title"><div class="drawer-header"><h2 id="followup-create-drawer-title">New Client Follow-up</h2><button class="drawer-close" data-followup-module-close aria-label="Close follow-up">x</button></div><form id="followup-module-create-form" class="drawer-section"><div class="form-field"><label>Client<select name="customer_id" required><option value="">Choose a client</option>${customerOptions()}</select></label></div>${loading}${scheduleFields({}, { showTemperature: false, simplifiedNext: false })}<div class="followup-task-centre-status" data-followup-task-centre-status role="status" aria-live="polite" hidden></div><button class="btn btn-gold" type="submit">Schedule follow-up</button></form>${renderDiscardPrompt()}</aside>`;
    const lead = (state.leads?.items || []).find(item => String(item.id) === String(prefill.lead_id)) || {};
    const customer = (state.customers?.items || []).find(item => String(item.id) === String(prefill.customer_id))
      || (prefill.customer_id && String(state.customerDetail?.data?.id || '') === String(prefill.customer_id) ? state.customerDetail.data : {});
    const title = prefill.lead_name || lead.full_name || customer.full_name || 'Record task';
    const previousTasks = Array.isArray(prefill.previous_tasks) ? prefill.previous_tasks : [];
    const previous = previousTasks[0];
    const previousRemark = String(previous?.notes || previous?.last_activity_description || '').trim();
    const previousSummary = previous
      ? `<p class="form-hint followup-previous-task">Previous recorded task: ${esc(canonicalTaskType(previous))}${previousRemark ? ` - ${esc(previousRemark)}` : ''}. Record the new action below.</p>`
      : '<p class="form-hint">Record the first client action below.</p>';
    const historySummary = previousTasks.length
      ? `<div class="followup-history-list">${previousTasks.map(task => {
          const remark = String(task.notes || task.last_activity_description || '').trim();
          const closed = task.cancelled_by_closure || ['Cancelled', 'Completed'].includes(task.lifecycle_status || task.status);
          const when = closed ? task.last_activity_at || task.completed_at || task.updated_at || task.created_at : [task.due_date, task.due_time].filter(Boolean).join(' at ');
          return `<div class="timeline-item"><div class="timeline-dot"></div><div><strong>${esc(canonicalTaskType(task))}</strong><div class="person-meta">${esc(task.lifecycle_status || task.status || 'Recorded')} &middot; ${esc(when || 'Date unavailable')}</div>${remark ? `<p>${esc(remark)}</p>` : ''}</div></div>`;
        }).join('')}</div>`
      : '<p class="form-hint">No task history yet. The first saved action will appear here.</p>';
    const source = lead.lead_source_context || customer.lead_source_context;
    const sourceView = source
      ? renderFollowupLeadSource({ lead_source_context: source }, { customer: title })
      : `<section class="drawer-section followup-source-state" data-followup-drawer-screen="source"><div data-followup-source-heading tabindex="-1"><span class="eyebrow">Lead source</span><h3>Original enquiry</h3><p>${esc(lead.lead_source || lead.origin || customer.lead_source || customer.origin || 'Source details unavailable for this record.')}</p></div></section>`;
    const drawerView = ['history', 'source'].includes(moduleState.drawerView) ? moduleState.drawerView : 'task';
    const navigation = `<div class="followup-primary-tabs is-three-column" role="group" aria-label="Follow-up actions"><button type="button" class="${drawerView === 'task' ? 'active' : ''}" aria-pressed="${drawerView === 'task'}" data-followup-hub-action="add" data-followup-module-drawer-view="task">Add Task</button><button type="button" class="${drawerView === 'history' ? 'active' : ''}" aria-pressed="${drawerView === 'history'}" data-followup-hub-action="review" data-followup-module-drawer-view="history">Task History</button><button type="button" class="${drawerView === 'source' ? 'active' : ''}" aria-pressed="${drawerView === 'source'}" data-followup-hub-action="source" data-followup-module-drawer-view="source">Lead Source</button></div>`;
    const recentFields = window.AureumFollowUpNoteUI.taskFields({ taskType: '', mode: 'recent', startUnselected: true });
    const recentNote = window.AureumFollowUpNoteUI.noteEditor({ taskType: '', mode: 'recent', recent: true });
    const taskView = `<section class="drawer-section followup-task-centre" data-followup-drawer-screen="task"><div class="followup-task-centre-head"><div><span class="eyebrow">Task Centre</span><h3>Recent and next task</h3></div><p>Record the client action, then plan the next contact in one workflow.</p></div><div class="followup-task-stack">
      <section class="drawer-section followup-task-panel is-recent${moduleState.taskAnchor === 'recent' ? ' is-targeted' : ''}" data-followup-task-section="recent" tabindex="-1"><div class="followup-task-heading"><div><span class="eyebrow">Recent Task</span><h3 data-followup-task-heading>Choose recent task</h3></div></div>${previousSummary}<form id="followup-module-recent-form" class="followup-recent-save-form">${recentFields}${recentNote}</form></section>
      <section class="drawer-section followup-task-panel is-next${moduleState.taskAnchor === 'next' ? ' is-targeted' : ''}" data-followup-next-panel data-followup-task-section="next" tabindex="-1"><div class="followup-task-heading"><div><h3 data-followup-task-heading>Next Task</h3></div></div><form id="followup-module-reschedule-form">${scheduleFields({}, { showTemperature: true, simplifiedNext: true })}</form></section></div><div class="followup-task-centre-status" data-followup-task-centre-status role="status" aria-live="polite" hidden></div><div class="drawer-action-row followup-task-centre-actions"><button class="btn btn-secondary" type="button" data-followup-module-close>Cancel</button><button class="btn btn-gold" type="button" data-followup-module-save-task-centre>Save</button></div>${renderDiscardPrompt()}</section>`;
    return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-create-drawer-title"><div class="drawer-header"><div><div class="eyebrow">Task Centre</div><h2 id="followup-create-drawer-title">${esc(title)}</h2><p class="page-subtitle">Record this interaction and schedule the next task.</p></div><button class="drawer-close" data-followup-module-close aria-label="Close follow-up">x</button></div>${navigation}${drawerView === 'task' ? taskView : drawerView === 'source' ? sourceView : `<div data-followup-drawer-screen="history" class="drawer-section followup-history-section"><div class="drawer-section-label">Task History</div>${historySummary}</div>`}</aside>`;
  }
  async function ensureCustomerOptions() {
    const moduleState = stateForModule();
    if (moduleState.customerOptionsLoaded || moduleState.customerOptionsLoading) return;
    const current = state.customers?.items || [];
    const total = Number(state.customers?.meta?.total);
    if (current.length && (!Number.isFinite(total) || total <= current.length)) {
      moduleState.customerOptions = current;
      moduleState.customerOptionsLoaded = true;
      return;
    }
    moduleState.customerOptionsLoading = true;
    try {
      const endpoint = role() === 'SALES_AGENT' ? '/api/customers/my' : '/api/customers';
      const result = await apiFetch(endpoint, { cacheTtl: 30 * 1000 });
      moduleState.customerOptions = result.data || [];
      moduleState.customerOptionsLoaded = true;
    } catch {
      moduleState.customerOptions = current;
    } finally {
      moduleState.customerOptionsLoading = false;
      if (state.drawer === 'create-followup') render();
    }
  }

  async function refreshList(focusSelector = '') {
    if (!focusSelector) {
      const active = document.activeElement;
      const selected = active?.dataset?.followupModuleTemperatureChip;
      if (active?.matches?.('[data-followup-module-temperature-chip]') && (selected === '' || temperatures.some(([value]) => value === selected))) focusSelector = `[data-followup-module-temperature-chip="${selected}"]`;
      else if (active?.matches?.('[data-followup-module-additional-filters-toggle]')) focusSelector = '[data-followup-module-additional-filters-toggle]';
      else {
        const moduleState = state.followupModule || {};
        for (const level of Object.keys(recordedFilterLevels)) {
          const attribute = `data-followup-module-recorded-task-${level}`;
          if (!active?.matches?.(`[${attribute}]`)) continue;
          const value = active.dataset?.[`followupModuleRecordedTask${level.charAt(0).toUpperCase()}${level.slice(1)}`] ?? active.getAttribute?.(attribute);
          const allowed = level === 'type' ? recordedTaskTypes
            : level === 'subtype' ? recordedTaskSubtypes(moduleState.recordedTaskType)
            : recordedTaskOutcomes(moduleState.recordedTaskType, moduleState.recordedTaskSubtype);
          if (value === '' || allowed.includes(value)) focusSelector = `[${attribute}="${value}"]`;
          break;
        }
      }
    }
    const originalScreen = state.screen;
    const originalTemperature = state.followupModule?.temperature;
    const originalWorkflowStatus = state.followupModule?.workflowStatus;
    const originalRecordedSelection = recordedFilterSelection(state.followupModule);
    const originalFacetIdentity = recordedFacetIdentity(state.followupModule || {});
    const restoreFilterFocus = () => {
      if (!focusSelector || state.screen !== originalScreen || state.drawer || state.followupModule?.temperature !== originalTemperature || state.followupModule?.workflowStatus !== originalWorkflowStatus || recordedFilterSelection(state.followupModule) !== originalRecordedSelection || recordedFacetIdentity(state.followupModule || {}) !== originalFacetIdentity) return;
      const active = document.activeElement;
      if (!active || active === document.body || active.matches?.(focusSelector)) document.querySelector?.(focusSelector)?.focus?.({ preventScroll: true });
    };
    const pending = typeof loadFollowups === 'function' ? loadFollowups(true) : typeof render === 'function' ? render() : undefined;
    restoreFilterFocus();
    await pending;
    restoreFilterFocus();
  }
  function refreshCommittedTaskList() {
    if (state.screen === 'follow-ups' && state.followups) {
      const moduleState = stateForModule();
      // A saved task can change workflow or recorded-task category, including
      // moving off the last page of the currently filtered result.
      if (moduleState.workflowStatus || moduleState.recordedTaskType) moduleState.pagination.page = 1;
      state.followups.appliedWorkflowStatus = null;
      state.followups.appliedRecordedFacetIdentity = null;
      state.followups.appliedRecordedTaskType = null;
      // The opener may disappear once its stage changes. Keep keyboard users in
      // the filter controls rather than losing focus to the page body.
      void refreshList(moduleState.recordedTaskType ? '[data-followup-module-additional-filters-toggle]' : '[data-followup-module-workflow-status]').catch(() => {});
      return;
    }
    void refreshList().catch(() => {});
  }
  function refreshLeadRegistryAfterTaskSave() {
    if (['leads', 'my-leads'].includes(state.screen) && typeof loadLeads === 'function') {
      void loadLeads(state.screen === 'my-leads', true).catch(() => {});
    }
  }

  function canAutoRefreshFollowups() {
    if (!state.ready || state.screen !== 'follow-ups' || document.hidden || state.drawer) return false;
    if (window.__aureumFollowupSaveInProgress) return false;
    if (document.querySelector?.('[data-followup-workflow-status-help][open]')) return false;
    // Protect a form that is still in the DOM even if another asynchronous
    // state update temporarily changed state.drawer.
    if (document.querySelector?.(followupEditorSelector)) return false;
    // Never replace the screen while a salesperson is typing or choosing a
    // value.  The next idle polling cycle will refresh the list safely.
    const active = document.activeElement;
    if (active?.matches?.('input, textarea, select, [contenteditable="true"]')) return false;
    return true;
  }

  function openSchedule(id, form = 'reschedule', { drawerView = 'task', focusTarget = '', taskAnchor = '' } = {}) {
    const moduleState = stateForModule();
    const resolvedTaskAnchor = drawerView === 'task' ? (taskAnchor || 'next') : taskAnchor;
    rememberFollowupDrawerOpener();
    moduleState.form = form;
    moduleState.drawerHydrated = false;
    moduleState.drawerView = drawerView;
    moduleState.drawerFocus = focusTarget || resolvedTaskAnchor;
    moduleState.taskAnchor = resolvedTaskAnchor;
    moduleState.historyTask = 'All';
    delete moduleState.historySubtype;
    resetTaskCommandState();
    openFollowup(id);
    focusFollowupDrawer(drawerView === 'hub' ? 'hub' : moduleState.drawerFocus);
  }

  async function saveWorkflow(form, endpoint, success, { method = 'POST', closeDrawer = true, scopedErrors = false } = {}) {
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    window.__aureumFollowupSaveInProgress = true;
    const button = form.querySelector('button[type=submit]');
    const originalButtonLabel = button?.textContent || '';
    if (button) {
      button.disabled = true;
      button.setAttribute?.('aria-busy', 'true');
      button.textContent = 'Saving.';
    }
    try {
      const drawerOpener = closeDrawer ? stateForModule().drawerOpener : null;
      const data = workflowPayload(form, { method });
      if (form.id === 'followup-module-create-form' && Object.prototype.hasOwnProperty.call(data, 'temperature')) {
        const selected = String(data.temperature || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
        if (['very_cold', 'cold', 'moderate', 'hot', 'very_hot'].includes(selected)) data.temperature = selected;
        else delete data.temperature;
      }
      const response = await apiFetch(endpoint, { method, body: JSON.stringify(data) });
      if (closeDrawer) {
        state.drawer = null;
        state.followupPrefill = null;
        stateForModule().form = '';
      } else if (response?.data && state.followupDetail?.data) {
        state.followupDetail.data = { ...state.followupDetail.data, ...response.data };
      }
      if (state.customers) state.customers.loaded = false;
      if (state.leads) state.leads.loaded = false;
      showToast(success);
      if (closeDrawer) restoreFollowupDrawerOpener(drawerOpener);
      // The note is already committed at this point. Do not make the user wait
      // for a second full registry request before confirming the save.
      refreshCommittedTaskList();
      if (state.screen === 'customers' && typeof loadCustomers === 'function') void loadCustomers(true).catch(() => {});
      refreshLeadRegistryAfterTaskSave();
      if (!closeDrawer && state.drawer) render();
    } catch (error) {
      if (scopedErrors) setTaskCentreStatus(error?.message || 'The follow-up could not be scheduled. Please try again.');
      else showToast(error.message);
    } finally {
      delete form.dataset.saving;
      window.__aureumFollowupSaveInProgress = false;
      if (button) {
        button.disabled = false;
        button.removeAttribute?.('aria-busy');
        button.textContent = originalButtonLabel;
      }
    }
  }

  function workflowPayload(form, { method = 'POST' } = {}) {
    const formData = new FormData(form);
    const data = Object.fromEntries(formData.entries());
    delete data.task_evidence;
    if (Object.prototype.hasOwnProperty.call(data, 'note')) data.note = window.AureumFollowUpNoteUI.normalizeTaskNote(form, data.note);
    if (data.task_type) {
      data.task_action = data.task_action || data.task_type;
      data.task_subtype = data.task_subtype || '';
      data.task_channel = data.task_channel || '';
      data.task_outcome = data.task_outcome || '';
      data.follow_up_type = data.follow_up_type || data.type || 'General Follow-up';
      data.type = data.type || data.follow_up_type;
    }
    if (method === 'PATCH') {
      data.notes = data.note || data.notes || '';
      delete data.note;
      delete data.type;
      delete data.follow_up_type;
      delete data.next_followup_days;
      delete data.next_due_date;
      delete data.next_due_time;
      delete data.customer_contacted;
    }
    return data;
  }

  function validateTaskSelection(task, form, mode) {
    const taskType = String(task.task_type || '');
    const subtype = String(task.task_subtype || '');
    const channel = String(task.task_channel || '');
    const outcome = String(task.task_outcome || '');
    const taskButton = type => form?.querySelector?.(`[data-followup-workflow-type="${type}"]`);
    const choiceButton = value => form?.querySelector?.(`[data-task-subtype="${value}"], [data-task-channel="${value}"]`);
    const resultButton = form?.querySelector?.('[data-followup-choice-field="task_outcome"]');
    const simplifiedNext = mode === 'next' && Boolean(form?.querySelector?.('[data-followup-simplified-next="true"]'));
    if (simplifiedNext && taskType !== 'Meeting') {
      return { message: 'Choose a Next Task before saving.', focus: choiceButton('Arrange Meeting') || choiceButton('Meet Client') };
    }
    if (!['Call', 'Meeting', 'Message', ...(mode === 'recent' ? ['Closed Won'] : [])].includes(taskType)) {
      return { message: `Choose a ${mode === 'recent' ? 'Recent' : 'Next'} Task category before saving.`, focus: taskButton('Call') };
    }
    if (taskType === 'Call') {
      if (!['Answered', 'Not answered'].includes(subtype)) return { message: `Choose whether the ${mode === 'recent' ? 'recent' : 'next'} call is Answered or Not answered.`, focus: taskButton('Call') };
      if (!outcome) return { message: 'Choose a call result before saving.', focus: resultButton || choiceButton(subtype) };
    }
    if (taskType === 'Message') {
      if (!['WhatsApp', 'SMS', 'Email', 'Catalogue'].includes(channel) || subtype !== channel) return { message: 'Choose a message channel before saving.', focus: taskButton('Message') };
      if (!outcome) return { message: 'Choose a message result before saving.', focus: resultButton || choiceButton(channel) };
    }
    if (taskType === 'Meeting') {
      const allowed = mode === 'recent' ? ['Company', 'Outside', 'Video Meeting'] : ['Arrange Meeting', 'Meet Client', 'Follow-up', 'Not Interested Client'];
      if (!allowed.includes(subtype)) return { message: mode === 'recent' ? 'Choose a meeting task before saving.' : (simplifiedNext ? 'Choose a Next Task before saving.' : 'Choose a meeting subtask before saving.'), focus: taskButton('Meeting') || choiceButton('Arrange Meeting') };
      if (mode === 'recent' && !['Done', 'Attempt'].includes(outcome)) return { message: 'Choose Done or Attempt for the recent meeting.', focus: resultButton || choiceButton(subtype) };
      if (mode === 'next' && subtype === 'Not Interested Client' && outcome !== 'Not Interested') return { message: 'Confirm Not Interested for the terminal next task.', focus: resultButton || choiceButton(subtype) };
    }
    if (taskType === 'Closed Won' && outcome !== 'Won') return { message: 'Confirm Closed Won before saving.', focus: taskButton('Closed Won') };
    return null;
  }

  async function saveTaskCentre() {
    const item = state.followupDetail?.data;
    const prefill = state.drawer === 'create-followup' ? state.followupPrefill || {} : {};
    const createTarget = ['all-leads', 'task-navigation'].includes(prefill.source)
      ? prefill.lead_id ? { kind: 'leads', id: prefill.lead_id } : prefill.customer_id ? { kind: 'customers', id: prefill.customer_id } : null
      : null;
    const recentForm = document.querySelector('#followup-module-recent-form');
    const nextForm = document.querySelector('#followup-module-reschedule-form');
    const button = document.querySelector('[data-followup-module-save-task-centre]');
    if ((!item && !createTarget) || !recentForm || !nextForm || !button || button.dataset.saving || window.__aureumFollowupSaveInProgress) return;
    setTaskCentreStatus('');
    const recent = workflowPayload(recentForm);
    const next = workflowPayload(nextForm);
    const recentValidation = validateTaskSelection(recent, recentForm, 'recent');
    if (recentValidation) { setTaskCentreStatus(recentValidation.message, { focus: recentValidation.focus }); return; }
    const recentTerminal = recent.task_type === 'Closed Won' || recent.task_outcome === 'Not Interested';
    const nextTerminal = next.task_type === 'Meeting' && next.task_action === 'Arrange Meeting' && next.task_subtype === 'Not Interested Client' && next.task_outcome === 'Not Interested';
    const terminal = recentTerminal || nextTerminal;
    if (!recentTerminal) {
      const nextValidation = validateTaskSelection(next, nextForm, 'next');
      if (nextValidation) { setTaskCentreStatus(nextValidation.message, { focus: nextValidation.focus }); return; }
    }
    const evidenceInput = recentForm.querySelector?.('[data-followup-evidence-input]');
    const evidenceFile = evidenceInput?.files?.[0] || null;
    const evidenceRequired = recent.task_type === 'Meeting' && ['Outside', 'Video Meeting'].includes(recent.task_subtype);
    if (evidenceRequired && !evidenceFile) {
      setTaskCentreStatus('Attach a meeting image before saving this task.', { focus: evidenceInput });
      return;
    }
    if (evidenceFile && (!['image/jpeg', 'image/png', 'image/webp'].includes(evidenceFile.type) || Number(evidenceFile.size || 0) > 5 * 1024 * 1024)) {
      setTaskCentreStatus(Number(evidenceFile.size || 0) > 5 * 1024 * 1024 ? 'Meeting image must be 5 MB or smaller.' : 'Use a JPG, PNG, or WebP meeting image.', { focus: evidenceInput });
      return;
    }
    if (typeof recentForm.reportValidity === 'function' && !recentForm.reportValidity()) {
      setTaskCentreStatus('Complete the required Recent Task fields before saving.');
      return;
    }
    if (!recentTerminal && typeof nextForm.reportValidity === 'function' && !nextForm.reportValidity()) {
      setTaskCentreStatus('Complete the required Next Task date, time, and remarks before saving.');
      return;
    }
    button.dataset.saving = 'true';
    button.disabled = true;
    button.setAttribute?.('aria-busy', 'true');
    button.textContent = 'Saving...';
    window.__aureumFollowupSaveInProgress = true;
    try {
      const moduleState = stateForModule();
      const evidenceFingerprint = evidenceFileFingerprint(evidenceFile);
      if (evidenceFingerprint !== moduleState.taskEvidenceFingerprint) {
        moduleState.taskEvidenceFingerprint = evidenceFingerprint;
        moduleState.taskEvidenceIds = [];
      }
      const evidenceIds = [...(moduleState.taskEvidenceIds || [])];
      if (evidenceFile) {
        if (!evidenceIds.length) {
          const evidenceEndpoint = item ? `/api/follow-ups/${encodeURIComponent(item.id)}/evidence` : `/api/${createTarget.kind}/${encodeURIComponent(createTarget.id)}/task-centre/evidence`;
          const upload = await apiFetch(evidenceEndpoint, {
            method: 'POST',
            timeoutMs: 120000,
            headers: { 'Content-Type': evidenceFile.type, 'X-Aureum-File-Name': encodeURIComponent(evidenceFile.name) },
            body: evidenceFile
          });
          if (!upload?.data?.id) throw new Error('The meeting image could not be staged. Please try again.');
          evidenceIds.push(upload.data.id);
          moduleState.taskEvidenceIds = [...evidenceIds];
        }
      }
      const payload = {
        recent: {
          task_type: recent.task_type,
          task_action: recent.task_action,
          task_subtype: recent.task_subtype,
          task_channel: recent.task_channel,
          task_outcome: recent.task_outcome,
          notes: recent.note || '',
          evidence_ids: evidenceIds
        },
        next: terminal ? null : {
          task_type: next.task_type,
          task_action: next.task_action,
          task_subtype: next.task_subtype,
          task_channel: next.task_channel,
          task_outcome: next.task_outcome,
          notes: next.note || '',
          due_date: next.next_due_date,
          due_time: next.next_due_time
        },
        temperature: next.temperature || '',
        ...(item?.updated_at ? { expected_updated_at: item.updated_at } : {}),
        ...(nextTerminal ? { terminal_disposition: {
          task_type: 'Meeting',
          task_action: 'Arrange Meeting',
          task_subtype: 'Not Interested Client',
          task_outcome: 'Not Interested',
          notes: next.note || ''
        } } : {})
      };
      const commandFingerprint = JSON.stringify(payload);
      if (!moduleState.taskCommandKey || moduleState.taskCommandFingerprint !== commandFingerprint) {
        moduleState.taskCommandKey = newTaskCommandKey(item ? item.id : `${createTarget.kind}:${createTarget.id}`);
        moduleState.taskCommandFingerprint = commandFingerprint;
      }
      await apiFetch(item ? `/api/follow-ups/${encodeURIComponent(item.id)}/task-centre` : `/api/${createTarget.kind}/${encodeURIComponent(createTarget.id)}/task-centre`, {
        method: item ? 'PATCH' : 'POST',
        headers: { 'Idempotency-Key': moduleState.taskCommandKey, ...(item?.updated_at ? { 'If-Match': `"${item.updated_at}"` } : {}) },
        body: JSON.stringify(payload)
      });
      const drawerOpener = stateForModule().drawerOpener;
      state.drawer = null;
      state.followupPrefill = null;
      stateForModule().form = '';
      resetTaskCommandState();
      if (state.customers) state.customers.loaded = false;
      if (state.leads) state.leads.loaded = false;
      showToast('Task Centre saved');
      restoreFollowupDrawerOpener(drawerOpener);
      refreshCommittedTaskList();
      if (state.screen === 'customers' && typeof loadCustomers === 'function') void loadCustomers(true).catch(() => {});
      refreshLeadRegistryAfterTaskSave();
      render();
    } catch (error) {
      setTaskCentreStatus(error?.message || 'Task Centre could not be saved. Please try again.');
    } finally {
      delete button.dataset.saving;
      button.disabled = false;
      button.removeAttribute?.('aria-busy');
      button.textContent = 'Save';
      window.__aureumFollowupSaveInProgress = false;
    }
  }

  const rememberBaselineFromEvent = event => rememberTaskFormBaseline(event.target?.closest?.('#followup-module-recent-form, #followup-module-reschedule-form'));
  document.addEventListener('focusin', rememberBaselineFromEvent, true);
  document.addEventListener('input', rememberBaselineFromEvent, true);
  document.addEventListener('change', rememberBaselineFromEvent, true);
  document.addEventListener('click', rememberBaselineFromEvent, true);

  document.addEventListener('click', event => {
    const target = event.target;
    const moduleState = stateForModule();
    const historyTask = target.closest('[data-followup-history-task]');
    if (historyTask) {
      moduleState.historyTask = historyTask.dataset.followupHistoryTask || 'All';
      // Clear any saved value from the retired dependent subcategory filter.
      delete moduleState.historySubtype;
      render();
      return;
    }
    if (target.closest('[data-followup-module-save-task-centre]')) {
      void saveTaskCentre();
      return;
    }
    const discardAction = target.closest('[data-followup-discard-action]');
    if (discardAction) {
      event.preventDefault?.();
      const actionName = discardAction.dataset.followupDiscardAction;
      if (actionName === 'continue') {
        hideDiscardPrompt();
        return;
      }
      if (actionName === 'discard') {
        hideDiscardPrompt({ restoreFocus: false });
        finalizeFollowupDrawerClose();
        return;
      }
      if (actionName === 'save') {
        hideDiscardPrompt({ restoreFocus: false });
        const createForm = document.querySelector?.('#followup-module-create-form');
        if (createForm) createForm.requestSubmit?.();
        else void saveTaskCentre();
        return;
      }
    }
    const hubAction = target.closest('[data-followup-hub-action]');
    if (hubAction) {
      event.preventDefault?.();
      const actionName = hubAction.dataset.followupHubAction;
      if (actionName === 'history' || actionName === 'review' || actionName === 'source') {
        if (moduleState.drawerView === 'task' && followupDrawerIsDirty()) {
          setTaskCentreStatus('Save or cancel changes first.');
          return;
        }
        moduleState.drawerView = actionName === 'source' ? 'source' : 'history';
        moduleState.form = '';
        moduleState.taskAnchor = '';
        render();
        focusFollowupDrawer(moduleState.drawerView);
        return;
      }
      if (actionName === 'add') {
        const taskAnchor = state.drawer === 'create-followup' && state.followupPrefill?.source ? 'recent' : 'next';
        if (moduleState.drawerView === 'task') {
          activateTaskAnchor(taskAnchor);
          return;
        }
        moduleState.drawerView = 'task';
        moduleState.form = 'reschedule';
        moduleState.taskAnchor = taskAnchor;
        render();
        focusFollowupDrawer(moduleState.taskAnchor);
        return;
      }
    }
    if (target.closest('[data-followup-module-close]')) {
      requestFollowupDrawerClose(target.closest('[data-followup-module-close]')); return;
    }
    if (target.closest('[data-followup-module-create]')) {
      rememberFollowupDrawerOpener();
      state.followupPrefill = null; state.drawer = 'create-followup'; state.followupDetail = null; moduleState.form = ''; moduleState.drawerView = 'task'; render();
      focusFollowupDrawer();
      ensureCustomerOptions();
      return;
    }
    const addTask = target.closest('[data-followup-module-add-task]');
    if (addTask) {
      event.preventDefault?.();
      openSchedule(addTask.dataset.followupModuleAddTask || addTask.dataset.followupId, 'reschedule', { drawerView: 'hub', focusTarget: 'hub' });
      return;
    }
    const action = target.closest('[data-followup-module-action]');
    if (action) {
      event.preventDefault();
      if (action.dataset.followupModuleAction === 'reschedule') openSchedule(action.dataset.followupId, 'reschedule');
      return;
    }
    // Let the dropdown open without triggering the row's follow-up editor.
    if (target.closest('.followup-action-menu')) return;
    const form = target.closest('[data-followup-module-form]');
    if (form) { moduleState.form = form.dataset.followupModuleForm; render(); return; }
    const drawerView = target.closest('[data-followup-module-drawer-view]');
    if (drawerView) {
      const requestedView = drawerView.dataset.followupModuleDrawerView;
      if (['history', 'source'].includes(requestedView) && moduleState.drawerView !== requestedView && followupDrawerIsDirty()) {
        setTaskCentreStatus('Save or cancel changes first.');
        return;
      }
      moduleState.drawerView = requestedView;
      moduleState.form = ['history', 'source'].includes(moduleState.drawerView) ? '' : 'reschedule';
      if (requestedView === 'hub') moduleState.taskAnchor = '';
      render();
      focusFollowupDrawer(['history', 'source'].includes(requestedView) ? requestedView : requestedView === 'hub' ? 'hub' : moduleState.taskAnchor);
      return;
    }
    const open = target.closest('[data-followup-module-open]');
    if (open) { openSchedule(open.dataset.followupModuleOpen); return; }
    const additionalFiltersToggle = target.closest('[data-followup-module-additional-filters-toggle]');
    if (additionalFiltersToggle) {
      event.preventDefault?.();
      moduleState.additionalFiltersExpanded = !moduleState.additionalFiltersExpanded;
      render();
      document.querySelector?.('[data-followup-module-additional-filters-toggle]')?.focus?.({ preventScroll: true });
      return;
    }
    for (const level of Object.keys(recordedFilterLevels)) {
      const attribute = `data-followup-module-recorded-task-${level}`;
      const chip = target.closest(`[${attribute}]`);
      if (!chip) continue;
      event.preventDefault?.();
      const value = chip.dataset?.[`followupModuleRecordedTask${level.charAt(0).toUpperCase()}${level.slice(1)}`] ?? chip.getAttribute?.(attribute);
      if (setRecordedTaskFilter(moduleState, level, value)) {
        window.clearTimeout?.(window.__aureumFollowupSearchTimer);
        void refreshList(`[${attribute}="${value}"]`);
      }
      return;
    }
    const heroDateButton = target.closest('[data-followup-module-hero-date]');
    if (heroDateButton) {
      if (setDateFilter(moduleState, heroDateButton.dataset.followupModuleHeroDate || 'all')) refreshList();
      return;
    }
    const temperatureChip = target.closest('[data-followup-module-temperature-chip]');
    if (temperatureChip) {
      event.preventDefault?.();
      const value = temperatureChip.dataset.followupModuleTemperatureChip;
      if (value !== '' && !temperatures.some(([temperature]) => value === temperature)) return;
      if (moduleState.temperature === value) return;
      moduleState.temperature = value;
      moduleState.pagination.page = 1;
      window.clearTimeout?.(window.__aureumFollowupSearchTimer);
      void refreshList(`[data-followup-module-temperature-chip="${value}"]`);
      return;
    }
    const day = target.closest('[data-followup-module-calendar-date]');
    if (day) { moduleState.selectedDate = moduleState.selectedDate === day.dataset.followupModuleCalendarDate ? '' : day.dataset.followupModuleCalendarDate; moduleState.pagination.page = 1; refreshList(); return; }
    const month = target.closest('[data-followup-module-month]');
    if (month) { changeCalendarMonth(month.dataset.followupModuleMonth); return; }
    if (target.closest('[data-followup-module-reload]')) refreshList();
    if (target.closest('[data-followup-module-clear]')) {
      Object.assign(moduleState, { date: 'all', customStart: '', customEnd: '', selectedDate: '', temperature: '', search: '', agentId: '', type: '', taskType: '', taskGroup: '', workflowStatus: '', recordedTaskType: '', recordedTaskSubtype: '', recordedTaskOutcome: '', additionalFiltersExpanded: false, overdueType: '', city: '' });
      moduleState.pagination.page = 1;
      window.clearTimeout?.(window.__aureumFollowupSearchTimer);
      const focusSelector = target.closest('.followup-command-summary') ? '.followup-command-summary [data-followup-module-clear]' : '.followup-filter-layout [data-followup-module-clear]';
      void refreshList(focusSelector);
      return;
    }
    if (target.closest('[data-followup-module-apply-custom]')) {
      const range = normalizeDateRange(document.querySelector('[data-followup-module-custom-start]')?.value || '', document.querySelector('[data-followup-module-custom-end]')?.value || '');
      moduleState.customStart = range.start;
      moduleState.customEnd = range.end;
      setDateFilter(moduleState, 'custom'); refreshList();
    }
  });
  document.addEventListener('keydown', event => {
    const dialog = document.querySelector?.('.followup-detail-drawer[role="dialog"]');
    if (!dialog) return;
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      const prompt = document.querySelector?.('[data-followup-discard-prompt]');
      if (prompt && !prompt.hidden) hideDiscardPrompt();
      else requestFollowupDrawerClose(document.activeElement);
      return;
    }
    if (event.key !== 'Tab') return;
    const discardPrompt = dialog.querySelector?.('[data-followup-discard-prompt]');
    const focusRoot = discardPrompt && !discardPrompt.hidden ? discardPrompt : dialog;
    const focusable = [...focusRoot.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
      .filter(element => !element.hidden && !element.closest?.('[hidden]'));
    if (!focusable.length) { event.preventDefault?.(); focusRoot.focus?.(); return; }
    const first = focusable[0]; const last = focusable[focusable.length - 1]; const active = document.activeElement;
    if (event.shiftKey && (active === first || !focusRoot.contains?.(active))) { event.preventDefault?.(); last.focus?.(); }
    else if (!event.shiftKey && (active === last || !focusRoot.contains?.(active))) { event.preventDefault?.(); first.focus?.(); }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.target.matches('tr[data-followup-module-open]') && ['Enter', ' '].includes(event.key)) {
      event.preventDefault(); openSchedule(event.target.dataset.followupModuleOpen);
    }
  });
  document.addEventListener('input', event => {
    if (!event.target.matches('[data-followup-module-search]')) return;
    const { value } = event.target;
    const moduleState = stateForModule();
    moduleState.search = value;
    moduleState.pagination.page = 1;
    // Keep the input mounted while typing and invalidate older responses.
    if (state.followups) state.followups.requestToken = (state.followups.requestToken || 0) + 1;
    document.querySelectorAll?.('[data-followup-recorded-count]')?.forEach(element => { element.textContent = '—'; });
    if (typeof window.clearTimeout === 'function') window.clearTimeout(window.__aureumFollowupSearchTimer);
    if (typeof window.setTimeout === 'function') window.__aureumFollowupSearchTimer = window.setTimeout(() => refreshList(), 300);
  });
  document.addEventListener('change', event => {
    const target = event.target; const moduleState = stateForModule();
    if (target.matches('[data-followup-module-date]')) {
      if (setDateFilter(moduleState, target.value)) refreshList();
      return;
    }
    if (target.matches('[data-followup-module-workflow-status]')) {
      if (setWorkflowStatusFilter(moduleState, target.value)) {
        window.clearTimeout?.(window.__aureumFollowupSearchTimer);
        void refreshList('[data-followup-module-workflow-status]');
      }
      return;
    }
    const filters = { agent: 'agentId', city: 'city' };
    for (const [attribute, key] of Object.entries(filters)) {
      if (!target.matches(`[data-followup-module-${attribute}]`)) continue;
      if (key === 'agentId' && role() === 'SALES_AGENT') return;
      moduleState[key] = target.value;
      moduleState.pagination.page = 1;
      refreshList();
      break;
    }
  });
  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!['followup-module-create-form', 'followup-module-recent-form', 'followup-module-reschedule-form'].includes(form.id)) return;
    event.preventDefault();
    if (form.id === 'followup-module-create-form') {
      setTaskCentreStatus('');
      if (typeof form.reportValidity === 'function' && !form.reportValidity()) {
        setTaskCentreStatus('Complete the required client, task, remarks, date, and time fields.');
        return;
      }
      const task = workflowPayload(form);
      const validation = validateTaskSelection(task, form, 'next');
      if (validation) { setTaskCentreStatus(validation.message, { focus: validation.focus }); return; }
      const data = new FormData(form);
      const endpoint = data.get('customer_id') ? `/api/customers/${data.get('customer_id')}/notes` : `/api/leads/${data.get('lead_id')}/notes`;
      await saveWorkflow(form, endpoint, 'Follow-up scheduled: Contacted', { scopedErrors: true });
      return;
    }
    if (['followup-module-recent-form', 'followup-module-reschedule-form'].includes(form.id)) {
      await saveTaskCentre();
      return;
    }
  });

  if (window.AureumPagination && !window.__aureumFollowupPagerBound) {
    window.__aureumFollowupPagerBound = true;
    window.AureumPagination.attach(document, 'followups', () => state.followups?.meta || stateForModule().pagination, ({ page, pageSize }) => {
      stateForModule().pagination = { page, pageSize };
      refreshList();
    });
  }

  setInterval(() => {
    if (canAutoRefreshFollowups()) refreshList().catch(() => {});
  }, 60000);
  let taskLookupRequest = 0;
  const taskTimestamp = item => Date.parse(item.last_activity_at || item.updated_at || item.completed_at || item.created_at || '') || 0;
  const closedLeadTaskStatus = status => ['Not Interested', 'Closed Won', 'Invalid'].includes(String(status || '').trim());
  const taskIsActive = item => !['Completed', 'Cancelled'].includes(String(item.lifecycle_status || item.status || ''))
    && !item.completed_at && !item.cancelled_by_closure && !item.cancelled_at
    && !['Not Interested', 'Won'].includes(String(item.task_outcome || ''))
    && !closedLeadTaskStatus(item.lead_status || item.customer_status);
  async function tasksForRecord({ leadId = '', customerId = '', followUpId = '' } = {}) {
    if (leadId) {
      // All Leads must resolve the complete permitted task history. The Follow-ups
      // table is filtered and paginated, so its current rows are not authoritative.
      const result = await apiFetch(`/api/leads/${encodeURIComponent(leadId)}/follow-ups`, { cacheTtl: 0 });
      if (!Array.isArray(result?.data)) throw new Error('Unable to load this lead’s tasks. Please try again.');
      return result.data;
    }
    if (customerId) {
      const result = await apiFetch(`/api/customers/${encodeURIComponent(customerId)}/follow-ups`, { cacheTtl: 0 });
      if (!Array.isArray(result?.data)) throw new Error('Unable to load this customer\'s tasks. Please try again.');
      return result.data;
    }
    return [
      ...(state.followups?.items || []),
      ...(state.customerDetail?.followUps || state.customerDetail?.follow_ups || [])
    ].filter(item => (followUpId && String(item.id) === String(followUpId))
      || (customerId && String(item.customer_id || item.customerId) === String(customerId)));
  }

  async function openTaskForRecord({ leadId = '', customerId = '', followUpId = '', leadName = '', leadStatus = '', view = 'add' } = {}) {
    const request = ++taskLookupRequest;
    const sessionKey = window.aureumPortalSessionKey?.();
    const recordLookup = Boolean(leadId || customerId);
    if (recordLookup) {
      rememberFollowupDrawerOpener();
      state.followupDetail = null;
      state.drawer = 'followup';
      render();
    }
    let tasks;
    try {
      tasks = await tasksForRecord({ leadId, customerId, followUpId });
    } catch (error) {
      if (request !== taskLookupRequest || sessionKey !== window.aureumPortalSessionKey?.() || (recordLookup && state.drawer !== 'followup')) return false;
      state.followupDetail = { error: error.message || 'Unable to load this lead’s tasks.' };
      if (recordLookup) render(); else showToast(state.followupDetail.error);
      return false;
    }
    if (request !== taskLookupRequest || sessionKey !== window.aureumPortalSessionKey?.() || (recordLookup && state.drawer !== 'followup')) return false;
    const ordered = [...tasks].sort((left, right) => taskTimestamp(right) - taskTimestamp(left));
    if (view !== 'history' && closedLeadTaskStatus(leadStatus || ordered[0]?.lead_status || ordered[0]?.customer_status)) {
      state.followupDetail = { error: 'This lead is closed. Review its task history or reactivate the lead before adding work.' };
      if (recordLookup) render(); else showToast(state.followupDetail.error);
      return false;
    }
    const active = ordered.find(taskIsActive);
    const item = active || (view === 'history' ? ordered[0] : null);
    if (item?.id) {
      const recent = view === 'recent';
      openSchedule(item.id, 'reschedule', {
        drawerView: view === 'history' ? 'history' : 'task',
        focusTarget: view === 'history' ? 'history' : recent ? 'recent' : 'next',
        taskAnchor: view === 'history' ? '' : recent ? 'recent' : 'next'
      });
      return true;
    }
    if (!recordLookup) rememberFollowupDrawerOpener();
    state.followupPrefill = { lead_id: leadId || '', customer_id: customerId || '', lead_name: leadName || '', source: leadId ? 'all-leads' : 'task-navigation', previous_tasks: ordered };
    state.followupDetail = null;
    state.drawer = 'create-followup';
    stateForModule().form = '';
    stateForModule().drawerView = view === 'history' ? 'history' : 'task';
    stateForModule().taskAnchor = 'recent';
    resetTaskCommandState();
    render();
    focusFollowupDrawer(view === 'history' ? 'history' : stateForModule().taskAnchor);
    return true;
  }

  function openFollowupComposer(prefill = {}) {
    ++taskLookupRequest;
    rememberFollowupDrawerOpener();
    state.followupPrefill = { ...prefill };
    state.followupDetail = null;
    state.drawer = 'create-followup';
    stateForModule().form = '';
    stateForModule().drawerView = 'task';
    render();
    focusFollowupDrawer();
    ensureCustomerOptions();
  }
  window.openFollowupComposer = openFollowupComposer;
  window.AureumTaskNavigation = { openForRecord: openTaskForRecord };
  const baseFollowupDrawerRenderer = renderFollowupDrawerModule;
  renderFollowupDrawerModule = function renderFollowupDrawerWithTaskHistoryOnly() {
    const html = baseFollowupDrawerRenderer();
    return html
      .replace(/\s*<button type="button" class="followup-action-hub-card is-recent"[\s\S]*?<\/button>/, '')
      .replace(/<button type="button" class="[^"]*"[^>]*data-followup-hub-action="recent"[\s\S]*?<\/button>/, '')
      .replace('>Review / Remarks<', '>Task History<')
      .replace('>View Review / Remarks<', '>View Task History<');
  };
  window.renderFollowups = renderFollowupsModule;
  window.renderFollowupDrawer = renderFollowupDrawerModule;
  window.AureumFollowUpRuntime = {
    render: renderFollowupsModule,
    metrics: () => metrics.getFollowUpSuccessMetrics(items()),
    canAutoRefresh: canAutoRefreshFollowups
  };
  if (typeof state !== 'undefined' && state.ready && state.screen === 'follow-ups') render();
}());

