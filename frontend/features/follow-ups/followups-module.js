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
  const status = item => dateUtils.getComputedFollowUpStatus(item);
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
  const taskChannel = item => item?.task_channel || (canonicalTaskType(item) === 'Message' ? taskSubtype(item) : '');
  const nextPendingTaskType = item => taskDefinition(item?.next_task_type || item?.follow_up_type || item?.type).label;
  const legacyNextSubtype = (item, taskType) => {
    const candidates = [item?.next_task_type, item?.follow_up_type, item?.type].map(value => String(value || '').trim().toLowerCase()).filter(Boolean);
    if (taskType === 'Meeting') {
      if (candidates.some(raw => ['meet client', 'site visit', 'site visit reminder', 'outdoor visit', 'company/site visit', 'arrange meeting'].includes(raw))) return 'Meet Client';
      if (candidates.some(raw => ['follow-up', 'follow-ups', 'general follow-up', 'payment plan follow-up', 'booking follow-up'].includes(raw))) return 'Follow-up';
    }
    if (taskType === 'Message') {
      const channels = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email', catalogue: 'Catalogue', 'catalogue sent': 'Catalogue' };
      for (const raw of candidates) if (channels[raw]) return channels[raw];
    }
    return '';
  };
  const stateForModule = () => {
    state.followupModule = state.followupModule || {};
    const defaults = { date: 'all', customStart: '', customEnd: '', selectedDate: '', status: '', search: '', agentId: '', type: '', taskType: '', taskGroup: '', overdueType: '', leadStatus: '', priority: '', clientType: '', city: '', historyTask: 'All', sortKey: 'dueDate', sortDirection: 'asc', drawerView: 'task', calendarMonth: currentDate().slice(0, 7), tab: 'overview', form: '', pagination: { page: 1, pageSize: 25 } };
    for (const [key, initial] of Object.entries(defaults)) if (state.followupModule[key] === undefined) state.followupModule[key] = initial;
    state.followupModule.pagination = { page: 1, pageSize: 25, ...(state.followupModule.pagination || {}) };
    return state.followupModule;
  };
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
  function rememberTaskFormBaseline(form) {
    if (!form?.matches?.('#followup-module-recent-form, #followup-module-reschedule-form')) return;
    if (form.dataset.followupBaseline === undefined) form.dataset.followupBaseline = taskFormFingerprint(form);
  }
  function taskFormIsDirty(form) {
    if (!form) return false;
    if (form.querySelector?.('[data-followup-evidence-input]')?.files?.length) return true;
    return form.dataset.followupBaseline !== undefined && form.dataset.followupBaseline !== taskFormFingerprint(form);
  }
  function taskCentreIsDirty() {
    return taskFormIsDirty(document.querySelector?.('#followup-module-recent-form')) || taskFormIsDirty(document.querySelector?.('#followup-module-reschedule-form'));
  }
  const scheduleDrawerFocus = callback => {
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(callback);
    else if (typeof window.setTimeout === 'function') window.setTimeout(callback, 0);
  };
  function rememberFollowupDrawerOpener() {
    const active = document.activeElement;
    if (active?.focus) stateForModule().drawerOpener = active;
  }
  function focusFollowupDrawer() {
    scheduleDrawerFocus(() => {
      const dialog = document.querySelector?.('.followup-detail-drawer[role="dialog"]');
      (dialog?.querySelector?.('[data-followup-module-close]') || dialog)?.focus?.({ preventScroll: true });
    });
  }
  function restoreFollowupDrawerOpener(opener = stateForModule().drawerOpener) {
    delete stateForModule().drawerOpener;
    if (!opener?.focus) return;
    scheduleDrawerFocus(() => opener.focus({ preventScroll: true }));
  }
  function closeFollowupDrawer() {
    const moduleState = stateForModule();
    const opener = moduleState.drawerOpener;
    state.drawer = null;
    moduleState.form = '';
    moduleState.drawerView = 'task';
    state.followupPrefill = null;
    render();
    restoreFollowupDrawerOpener(opener);
  }
  const items = () => (state.followups?.items || []).filter(item => !window.AureumCRMStatusTags?.isTerminal(item.lead_status || item.customer_status, item.followup_tags) && !item.cancelled_by_closure).map(item => ({ ...item, status: status(item), customer: value(item, 'customer', 'customer_name'), phone: value(item, 'phone', 'customer_phone'), agent: value(item, 'agent', 'assigned_agent'), type: value(item, 'type', 'follow_up_type'), city: String(item.city || '').trim(), client_type: item.client_type || 'unknown' }));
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

  function followupDateMatches(item, filter, moduleState) {
    const date = item.due_date; const today = currentDate();
    if (filter === 'all') return true;
    if (filter === 'overdue') return status(item) === 'Overdue';
    if (filter === 'custom') return (!moduleState.customStart || date >= moduleState.customStart) && (!moduleState.customEnd || date <= moduleState.customEnd);
    if (filter === 'today') return date === today;
    if (filter === 'yesterday') return date === addCalendarDays(today, -1);
    if (filter === 'tomorrow') return date === addCalendarDays(today, 1);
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
    return items().filter(item => (!moduleState.status || status(item) === moduleState.status) && followupDateMatches(item, moduleState.date, moduleState) && (!moduleState.selectedDate || item.due_date === moduleState.selectedDate) && (!moduleState.agentId || item.assigned_agent_id === moduleState.agentId) && (!moduleState.type || item.type === moduleState.type) && (!moduleState.taskGroup || matchesTaskGroup(item)) && (!moduleState.taskType || canonicalTaskType(item) === moduleState.taskType) && (!moduleState.overdueType || (status(item) === 'Overdue' && matchesOverdueTask(item))) && (!moduleState.leadStatus || item.lead_status === moduleState.leadStatus) && (!moduleState.priority || item.priority === moduleState.priority) && (!moduleState.clientType || item.client_type === moduleState.clientType) && (!moduleState.city || String(item.city || '').trim().toLowerCase() === String(moduleState.city).trim().toLowerCase()) && (!search || [item.customer, item.phone, item.agent, item.type, item.notes, item.last_activity_description].some(part => String(part || '').toLowerCase().includes(search))));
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

  function emptyState() {
    const moduleState = stateForModule();
    if (moduleState.overdueType) return `<div class="empty-state followup-context-empty"><strong>No overdue ${esc(moduleState.overdueType.toLowerCase())} tasks.</strong><br/>Try another overdue task or clear the filters.</div>`;
    if (moduleState.date === 'yesterday') return '<div class="empty-state followup-context-empty"><strong>No follow-ups for yesterday.</strong><br/>Choose another date to review the schedule.</div>';
    if (moduleState.date === 'today') return '<div class="empty-state followup-context-empty"><strong>No follow-ups due today.</strong><br/>The current filters have no scheduled work.</div>';
    if (moduleState.date === 'tomorrow') return '<div class="empty-state followup-context-empty"><strong>No follow-ups for tomorrow.</strong><br/>Choose another date to review the schedule.</div>';
    if (moduleState.taskType) return `<div class="empty-state followup-context-empty"><strong>No ${esc(moduleState.taskType.toLowerCase())} tasks match this view.</strong><br/>Clear a filter or select another task type.</div>`;
    if (moduleState.search) return '<div class="empty-state followup-context-empty"><strong>No customers match your search.</strong><br/>Check the name, number, task, or agent and try again.</div>';
    return '<div class="empty-state followup-context-empty"><strong>No follow-ups match the selected filters.</strong><br/>Clear a filter or schedule the next task.</div>';
  }

  function table(itemsToRender) {
    if (!itemsToRender.length) return emptyState();
    return `<div class="table-wrap followup-table-wrap"><table class="followup-approved-table"><thead><tr><th>Name</th><th>Number</th><th>Recent Task</th><th>Last Activity Date</th><th>Status</th><th>Last Activity</th><th>Assigned Agent</th><th>Add New Task</th></tr></thead><tbody>${itemsToRender.map(item => { const note = customerListNote(item); const recentTask = canonicalTaskType(item); const activity = item.last_activity_description || item.last_activity || note || 'No activity recorded'; return `<tr data-followup-module-open="${esc(item.id)}" tabindex="0" aria-label="Open tasks for ${esc(item.customer)}">
      <td><button class="followup-customer-button" data-followup-module-open="${esc(item.id)}"><b>${esc(item.customer)}</b></button>${customerTagChips(item)}</td>
      <td data-followup-phone><div class="followup-phone-cell"><span data-followup-phone-mask>${esc(maskPhone(item.phone))}</span><button type="button" class="followup-phone-info" title="${esc(item.phone)}" aria-label="Full number ${esc(item.phone)}">i</button><button type="button" class="followup-phone-copy" data-followup-module-copy-phone data-phone="${esc(item.phone)}" aria-label="Copy number for ${esc(item.customer)}">Copy</button></div></td>
      <td><div class="followup-task-cell"><strong>${esc(recentTask)}</strong><span>${esc(taskSubtype(item))}</span></div></td>
      <td>${window.AureumFollowUpNoteUI.activity(item, { dateTimeOnly: true })}</td><td>${statusBadge(item)}</td><td><span class="followup-last-activity" title="${esc(activity)}">${esc(activity)}</span></td><td>${esc(item.agent)}</td>
      <td><button type="button" class="btn btn-secondary btn-sm followup-add-task" data-followup-module-add-task="${esc(item.id)}" data-followup-id="${esc(item.id)}">+ Add New Task</button></td></tr>`; }).join('')}</tbody></table></div>`;
  }

  function calendar(itemsToRender) {
    const moduleState = stateForModule(); const month = moduleState.calendarMonth || currentDate().slice(0, 7); const [year, monthNumber] = month.split('-').map(Number); const days = metrics.getFollowUpCalendarDays(itemsToRender, month); const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay(); const blanks = Array.from({ length: firstDay }, () => '<span class="followup-calendar-empty"></span>').join('');
    return `<section class="card followup-calendar-card"><div class="followup-calendar-head"><div><div class="eyebrow">Schedule map</div><h3>${new Date(Date.UTC(year, monthNumber - 1, 1)).toLocaleString(undefined, { timeZone: 'UTC', month: 'long', year: 'numeric' })}</h3></div><div class="header-actions"><button class="table-action" data-followup-module-month="prev"></button><button class="table-action" data-followup-module-month="today">Today</button><button class="table-action" data-followup-module-month="next">→</button></div></div><div class="followup-calendar-week">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => `<span>${day}</span>`).join('')}</div><div class="followup-calendar-grid">${blanks}${days.map(day => `<button class="followup-calendar-day ${moduleState.selectedDate === day.date ? 'selected' : ''}" data-followup-module-calendar-date="${day.date}"><strong>${day.day}</strong><span class="followup-calendar-dots">${day.hasScheduled ? '<i class="scheduled"></i>' : ''}${day.hasCompleted ? '<i class="completed"></i>' : ''}${day.hasOverdue ? '<i class="overdue"></i>' : ''}</span></button>`).join('')}</div><div class="followup-calendar-legend"><span><i class="scheduled"></i> Scheduled</span><span><i class="completed"></i> Completed</span><span><i class="overdue"></i> Overdue</span></div></section>`;
  }

  function renderFollowupsModule() {
    const moduleState = stateForModule(); const all = items(); const visible = sortItems(filteredItems());
    const matchingTotal = Number(state.followups?.meta?.total ?? visible.length);
    // Keep one compact workload summary. The table and drawer remain the
    // source of truth; duplicate KPI grids repeated the same counts.
    const summary = metrics.getFollowUpSummaryStats(visible);
    const tomorrow = visible.filter(item => item.due_date === addCalendarDays(currentDate(), 1) && !['Completed', 'Cancelled'].includes(status(item))).length;
    const agents = [...new Map(all.filter(item => item.assigned_agent_id).map(item => [item.assigned_agent_id, [item.assigned_agent_id, item.agent]])).values()];
    const cityFacetValues = Array.isArray(state.followups?.meta?.filters?.cities) ? state.followups.meta.filters.cities : [];
    const cityValues = [...new Map([...cityFacetValues, ...all.map(item => item.city)].filter(Boolean).map(city => [String(city).toLowerCase(), String(city)])).values()].sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }));
    if (state.followups?.loading && !state.followups.items?.length) return pageHeader('Daily rhythm', 'Follow-ups', 'Loading your permitted follow-up schedule.');
    const error = state.followups?.error ? `<div class="empty-state"><strong>Unable to load follow-ups</strong><br/>${esc(state.followups.error)}<br/><button class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>` : '';
    const clientTypeFilter = select('followup_client_type', [['', 'All clients'], ['local', 'Local'], ['international', 'International'], ['unknown', 'Unknown']], moduleState.clientType).replace('name="followup_client_type"', 'name="followup_client_type" aria-label="Filter by client type" data-followup-module-client-type');
    const cityFilter = select('followup_city', [['', 'All cities'], ...cityValues.map(city => [city, city])], moduleState.city).replace('name="followup_city"', 'name="followup_city" aria-label="Filter by city" data-followup-module-city');
    const dateFilter = `<label class="date-filter-control"><span>Date filter</span>${select('followup_date_filter', constants.dateFilters, moduleState.date, '', false).replace('name="followup_date_filter"', 'name="followup_date_filter" data-followup-module-date')}</label>`;
    const agentFilter = role() !== 'SALES_AGENT' ? select('followup_agent', [['', 'All agents'], ...agents], moduleState.agentId).replace('name="followup_agent"', 'name="followup_agent" aria-label="Filter by agent" data-followup-module-agent') : '';
    const statusFilter = select('followup_status', [['', 'All statuses'], ...constants.statuses.map(item => [item, item])], moduleState.status).replace('name="followup_status"', 'name="followup_status" aria-label="Filter by follow-up status" data-followup-module-status-filter');
    const taskButtons = ['Call', 'Meeting', 'Message'].map(label => `<button type="button" class="followup-task-filter ${moduleState.taskGroup === label ? 'is-active' : ''}" data-followup-module-task-group="${label}" aria-pressed="${moduleState.taskGroup === label}">${label}</button>`).join('');
    const pager = window.AureumPagination?.render(state.followups?.meta || { page: moduleState.pagination.page, pageSize: moduleState.pagination.pageSize, total: matchingTotal }, 'followups', { busy: Boolean(state.followups?.loading) }) || '';
    const heroDate = ['overdue', 'today', 'tomorrow'].includes(moduleState.date) ? moduleState.date : 'all';
    const heroScope = role() === 'SALES_AGENT' ? 'My follow-up report' : role() === 'SALES_MANAGER' ? 'Manager-level report' : 'Admin-level report';
    const heroStat = (key, label, helper, count, tone = '') => `<button type="button" class="followup-summary-stat ${tone} ${heroDate === key ? 'is-active' : ''}" data-followup-module-hero-date="${key}" aria-pressed="${heroDate === key}"><span>${label}</span><small>${helper}</small><strong>${esc(count)}</strong></button>`;
    const summaryStrip = `<section class="card followup-command-summary" aria-label="Salesperson portal follow-up report"><div class="followup-command-head"><div><div class="followup-command-eyebrow">Salesperson portal report</div><h2>Follow-up command center</h2><p>Review overdue and upcoming work, then filter the report by client scope and city.</p></div><div class="followup-command-actions"><button type="button" class="btn btn-secondary btn-sm followup-command-clear" data-followup-module-clear>Clear filters</button><span class="followup-command-scope">${esc(heroScope)}</span></div></div><div class="followup-summary-strip" role="group" aria-label="Follow-up date buckets">${heroStat('all', 'All follow-ups', 'Current view', matchingTotal)}${heroStat('overdue', 'Overdue', 'Needs recovery', summary.overdue, 'is-overdue')}${heroStat('today', 'Today', 'Due today', summary.today)}${heroStat('tomorrow', 'Tomorrow', 'Plan next', tomorrow)}</div></section>`;
    const filterMarkup = `<div class="followup-filter-layout"><div class="followup-filter-row followup-filter-row-primary"><div class="search-box">${icons.search}<input data-followup-module-search value="${esc(moduleState.search)}" placeholder="Search customer, phone, or notes..." /></div>${dateFilter}${agentFilter}</div><div class="followup-filter-row followup-filter-row-tasks"><span class="followup-filter-label">Follow-up task</span>${taskButtons}</div><div class="followup-filter-row followup-filter-row-secondary">${statusFilter}${clientTypeFilter}${cityFilter}<button class="btn btn-secondary btn-sm" data-followup-module-clear>Clear</button></div></div>`;
    return pageHeader('Daily rhythm', 'Follow-ups', role() === 'SALES_AGENT' ? 'Work the next conversation assigned to your advisor account.' : role() === 'SALES_MANAGER' ? "Coordinate the team's next conversations and recover overdue commitments." : 'Protect every customer conversation with a clear owner, due time, priority, and outcome.', `<button class="btn btn-secondary" data-followup-module-reload>Refresh</button><button class="btn btn-gold" data-followup-module-create>+ New Customer Follow-up</button>`) + summaryStrip + `<section class="card table-card followup-registry-card">${filterMarkup}${moduleState.date === 'custom' ? `<div class="followup-custom-date-bar"><label>Start date<input type="date" data-followup-module-custom-start value="${esc(moduleState.customStart)}" /></label><label>End date<input type="date" data-followup-module-custom-end value="${esc(moduleState.customEnd)}" /></label><button class="btn btn-gold btn-sm" data-followup-module-apply-custom>Apply range</button></div>` : ''}${state.followups?.loading && !all.length ? '<div class="empty-state">Refreshing the permitted follow-up schedule.</div>' : error && !all.length ? error : table(visible)}${pager}</section>`;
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

  function scheduleFields(item = {}, { showTemperature = true } = {}) {
    const future = dateUtils.toInstant(item.due_date, item.due_time) > Date.now();
    const next = nextAvailableSchedule();
    const taskType = nextPendingTaskType(item);
    const pendingLegacySubtype = legacyNextSubtype(item, taskType);
    const pendingSubtype = item.next_task_subtype || pendingLegacySubtype;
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
      showTemperature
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
    const subtype = historyToken(rawSubtype) === historyToken(task) ? '' : rawSubtype;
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

  function renderFollowupDrawerModule() {
    if (state.drawer === 'create-followup') return renderCreateFollowupDrawerModule();
    const moduleState = stateForModule();
    const detail = state.followupDetail;
    if (!detail) return '<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-drawer-loading-title" tabindex="-1"><div class="drawer-header"><h2 id="followup-drawer-loading-title">Loading follow-up.</h2><button class="drawer-close" data-followup-module-close aria-label="Close">x</button></div></aside>';
    if (moduleState.drawerHydrated === false) { moduleState.drawerHydrated = true; focusFollowupDrawer(); }
    if (detail.error) return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-drawer-error-title" tabindex="-1"><div class="drawer-header"><h2 id="followup-drawer-error-title">Unable to open follow-up</h2><button class="drawer-close" data-followup-module-close aria-label="Close">x</button></div><div class="drawer-section">${esc(detail.error)}</div></aside>`;
    const item = detail.data;
    const drawerView = moduleState.drawerView === 'history' ? 'history' : 'task';
    const closed = ['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) || Boolean(item.completed_at);
    const activityTime = value => { const date = value ? new Date(value) : null; return date && Number.isFinite(date.getTime()) ? (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(date) : date.toLocaleString('en-US', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short', hour12: true })) : String(value || ''); };
    const historySections = renderUnifiedHistory(detail, activityTime, moduleState);
    const recentDescription = item.last_activity_description || item.last_activity || customerListNote(item) || 'No customer activity has been recorded yet.';
    const recentMeta = item.last_activity_by ? `Recorded by ${item.last_activity_by}` : 'Recorded CRM activity';
    const recentTaskType = canonicalTaskType(item);
    const recentNote = customerListNote(item) || (recentDescription === 'No customer activity has been recorded yet.' ? '' : recentDescription);
    const recentChannel = taskChannel(item);
    const recentTaskContext = { taskType: recentTaskType, taskAction: item.task_action || taskAction(item), taskSubtype: taskSubtype(item), taskChannel: recentChannel, taskOutcome: item.task_outcome || (recentTaskType === 'Message' ? inferMessageOutcome(recentChannel, recentNote) : ''), mode: 'recent' };
    const recentTaskFields = window.AureumFollowUpNoteUI.taskFields(recentTaskContext);
    const recentNoteEditor = window.AureumFollowUpNoteUI.noteEditor({ ...recentTaskContext, note: recentNote, recent: true });
    const recentTerminalHydrated = recentTaskType === 'Closed Won' || recentTaskContext.taskOutcome === 'Not Interested';
    const activeTaskView = `<section class="drawer-section followup-task-centre" data-followup-drawer-screen="task"><div class="followup-task-centre-head"><div><span class="eyebrow">Task Centre</span><h3>Recent and next task</h3></div><p>Review the latest customer action, then plan the next contact in one workflow.</p></div><div class="followup-task-stack"><section class="drawer-section followup-task-panel is-recent"><div class="followup-task-heading"><div><span class="eyebrow">Recent Task</span><h3 data-followup-task-heading>${esc(recentTaskType)}</h3></div>${statusBadge(item)}</div><div class="person-meta">${esc(recentMeta || 'No activity date available')}</div><form id="followup-module-recent-form" class="followup-recent-save-form">${recentTaskFields}${recentNoteEditor}<input type="hidden" name="customer_contacted" value="true" /><input type="hidden" name="next_followup_days" value="none" /><p class="form-hint">Update the selected recent task details and remarks. The original task date is not editable here.</p></form></section>
      <section class="drawer-section followup-task-panel is-next" data-followup-next-panel ${recentTerminalHydrated ? 'hidden' : ''}><div class="followup-task-heading"><div><span class="eyebrow">Next Pending Task</span><h3 data-followup-task-heading>${esc(nextPendingTaskType(item))}</h3></div><span class="badge badge-neutral">${esc(item.due_date)} at ${esc(item.due_time)}</span></div><p class="form-hint">Choose the next task, add remarks, then set the required next date and Pakistan time. Not Interested closes the opportunity immediately.</p><form id="followup-module-reschedule-form">${scheduleFields(item)}</form></section></div><div class="followup-task-centre-status" data-followup-task-centre-status role="status" aria-live="polite" hidden></div><div class="drawer-action-row followup-task-centre-actions"><button class="btn btn-secondary" type="button" data-followup-module-close>Cancel</button><button class="btn btn-gold" type="button" data-followup-module-save-task-centre>Save</button></div></section>`;
    const closedTaskView = `<section class="drawer-section followup-task-centre is-closed" data-followup-drawer-screen="task"><div class="followup-task-centre-head"><div><span class="eyebrow">Task Centre</span><h3>Closed task</h3></div><p>This follow-up is closed and preserved in History.</p></div><div class="followup-task-stack"><section class="drawer-section followup-task-panel is-recent"><div class="followup-task-heading"><div><span class="eyebrow">Recent Task</span><h3>${esc(recentTaskType)}</h3></div>${statusBadge(item)}</div><div class="person-meta">${esc(recentMeta || 'Recorded CRM activity')}</div><p class="followup-closed-task-note">${esc(recentNote || recentDescription)}</p></section></div><p class="form-hint">Use + New Customer Follow-up from an active customer record when another contact is permitted.</p><div class="drawer-action-row followup-task-centre-actions"><button class="btn btn-secondary" type="button" data-followup-module-close>Close</button><button class="btn btn-gold" type="button" data-followup-module-drawer-view="history">View History</button></div></section>`;
    const taskView = closed ? closedTaskView : activeTaskView;
    const historyView = `<div data-followup-drawer-screen="history">${historySections}</div>`;
    return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-detail-drawer-title"><div class="drawer-header"><div><div class="eyebrow">Follow-up schedule</div><h2 id="followup-detail-drawer-title">${esc(value(item, 'customer', 'customer_name'))}</h2><p class="page-subtitle">${statusBadge(item)} | ${esc(value(item, 'phone', 'customer_phone'))}</p></div><button class="drawer-close" data-followup-module-close aria-label="Close follow-up">x</button></div>
      <div class="followup-primary-tabs" role="tablist" aria-label="Task and history views"><button type="button" class="${drawerView === 'task' ? 'active' : ''}" role="tab" aria-selected="${drawerView === 'task'}" data-followup-module-drawer-view="task">Task</button><button type="button" class="${drawerView === 'history' ? 'active' : ''}" role="tab" aria-selected="${drawerView === 'history'}" data-followup-module-drawer-view="history">History</button></div>${drawerView === 'task' ? taskView : historyView}</aside>`;
  }

  function customerOptions() {
    const moduleState = stateForModule();
    const source = moduleState.customerOptionsLoaded ? (moduleState.customerOptions || []) : (state.customers?.items || []);
    const permitted = role() === 'SALES_AGENT' ? source.filter(item => item.assigned_agent_id === state.authUser?.id) : source;
    const prefill = state.followupPrefill || {};
    const selected = prefill.customer_id && !permitted.some(item => item.id === prefill.customer_id) ? [{ id: prefill.customer_id, full_name: 'Selected customer', phone: '' }, ...permitted] : permitted;
    return selected.map(customer => `<option value="${esc(customer.id)}" ${customer.id === prefill.customer_id ? 'selected' : ''}>${esc(value(customer, 'full_name', 'name'))} | ${esc(customer.phone)}</option>`).join('') || '<option value="">No permitted customers available</option>';
  }

  function renderCreateFollowupDrawerModule() {
    const prefill = state.followupPrefill || {};
    const moduleState = stateForModule();
    const loading = moduleState.customerOptionsLoading && !moduleState.customerOptionsLoaded ? '<p class="form-hint">Loading permitted customers.</p>' : '';
    return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="followup-create-drawer-title"><div class="drawer-header"><h2 id="followup-create-drawer-title">New Customer Follow-up</h2><button class="drawer-close" data-followup-module-close aria-label="Close follow-up">x</button></div><form id="followup-module-create-form" class="drawer-section">${prefill.lead_id && !prefill.customer_id ? `<input type="hidden" name="lead_id" value="${esc(prefill.lead_id)}" />` : `<div class="form-field"><label>Customer<select name="customer_id" required><option value="">Choose a customer</option>${customerOptions()}</select></label></div>${loading}`}${scheduleFields({}, { showTemperature: false })}<div class="followup-task-centre-status" data-followup-task-centre-status role="status" aria-live="polite" hidden></div><button class="btn btn-gold" type="submit">Schedule follow-up</button></form></aside>`;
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

  async function refreshList() {
    if (typeof loadFollowups === 'function') await loadFollowups(true);
    else if (typeof render === 'function') render();
  }

  const followupEditorSelector = '#followup-module-create-form, #followup-module-recent-form, #followup-module-reschedule-form';
  function canAutoRefreshFollowups() {
    if (!state.ready || state.screen !== 'follow-ups' || document.hidden || state.drawer) return false;
    if (window.__aureumFollowupSaveInProgress) return false;
    // Protect a form that is still in the DOM even if another asynchronous
    // state update temporarily changed state.drawer.
    if (document.querySelector?.(followupEditorSelector)) return false;
    // Never replace the screen while a salesperson is typing or choosing a
    // value.  The next idle polling cycle will refresh the list safely.
    const active = document.activeElement;
    if (active?.matches?.('input, textarea, select, [contenteditable="true"]')) return false;
    return true;
  }

  function openSchedule(id, form = 'reschedule') {
    const moduleState = stateForModule();
    rememberFollowupDrawerOpener();
    moduleState.form = form;
    moduleState.drawerHydrated = false;
    moduleState.drawerView = 'task';
    moduleState.historyTask = 'All';
    delete moduleState.historySubtype;
    openFollowup(id);
    focusFollowupDrawer();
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
      void refreshList().catch(() => {});
      if (state.screen === 'customers' && typeof loadCustomers === 'function') void loadCustomers(true).catch(() => {});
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
      const allowed = mode === 'recent' ? ['Company', 'Outside', 'Video Meeting'] : ['Meet Client', 'Follow-up', 'Not Interested Client'];
      if (!allowed.includes(subtype)) return { message: `Choose a ${mode === 'recent' ? 'meeting task' : 'meeting subtask'} before saving.`, focus: taskButton('Meeting') };
      if (mode === 'recent' && !['Done', 'Attempt'].includes(outcome)) return { message: 'Choose Done or Attempt for the recent meeting.', focus: resultButton || choiceButton(subtype) };
      if (mode === 'next' && subtype === 'Not Interested Client' && outcome !== 'Not Interested') return { message: 'Confirm Not Interested for the terminal next task.', focus: resultButton || choiceButton(subtype) };
    }
    if (taskType === 'Closed Won' && outcome !== 'Won') return { message: 'Confirm Closed Won before saving.', focus: taskButton('Closed Won') };
    return null;
  }

  async function saveTaskCentre() {
    const item = state.followupDetail?.data;
    const recentForm = document.querySelector('#followup-module-recent-form');
    const nextForm = document.querySelector('#followup-module-reschedule-form');
    const button = document.querySelector('[data-followup-module-save-task-centre]');
    if (!item || !recentForm || !nextForm || !button || button.dataset.saving || window.__aureumFollowupSaveInProgress) return;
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
      const evidenceIds = [];
      if (evidenceFile) {
        const upload = await apiFetch(`/api/follow-ups/${item.id}/evidence`, {
          method: 'POST',
          timeoutMs: 120000,
          headers: { 'Content-Type': evidenceFile.type, 'X-Aureum-File-Name': encodeURIComponent(evidenceFile.name) },
          body: evidenceFile
        });
        if (!upload?.data?.id) throw new Error('The meeting image could not be staged. Please try again.');
        evidenceIds.push(upload.data.id);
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
        ...(nextTerminal ? { terminal_disposition: {
          task_type: 'Meeting',
          task_action: 'Arrange Meeting',
          task_subtype: 'Not Interested Client',
          task_outcome: 'Not Interested',
          notes: next.note || ''
        } } : {})
      };
      await apiFetch(`/api/follow-ups/${item.id}/task-centre`, { method: 'PATCH', body: JSON.stringify(payload) });
      const drawerOpener = stateForModule().drawerOpener;
      state.drawer = null;
      state.followupPrefill = null;
      stateForModule().form = '';
      if (state.customers) state.customers.loaded = false;
      if (state.leads) state.leads.loaded = false;
      showToast('Task Centre saved');
      restoreFollowupDrawerOpener(drawerOpener);
      void refreshList().catch(() => {});
      if (state.screen === 'customers' && typeof loadCustomers === 'function') void loadCustomers(true).catch(() => {});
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
    if (target.closest('[data-followup-module-close]')) {
      closeFollowupDrawer(); return;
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
      openSchedule(addTask.dataset.followupModuleAddTask || addTask.dataset.followupId, 'reschedule');
      return;
    }
    const copyPhone = target.closest('[data-followup-module-copy-phone]');
    if (copyPhone) {
      event.preventDefault?.();
      const phone = copyPhone.dataset.phone || '';
      const clipboard = window.navigator?.clipboard;
      if (clipboard?.writeText) clipboard.writeText(phone).then(() => showToast('Number copied')).catch(() => showToast('Unable to copy number'));
      else showToast('Copy is unavailable in this browser');
      return;
    }
    if (target.closest('.followup-phone-info')) return;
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
      if (requestedView === 'history' && moduleState.drawerView !== 'history' && taskCentreIsDirty()) {
        setTaskCentreStatus('Save or cancel changes first.');
        return;
      }
      moduleState.drawerView = requestedView;
      moduleState.form = moduleState.drawerView === 'history' ? '' : 'reschedule';
      render();
      return;
    }
    const open = target.closest('[data-followup-module-open]');
    if (open) { openSchedule(open.dataset.followupModuleOpen); return; }
    const heroDateButton = target.closest('[data-followup-module-hero-date]');
    if (heroDateButton) {
      moduleState.date = heroDateButton.dataset.followupModuleHeroDate || 'all';
      moduleState.selectedDate = '';
      moduleState.overdueType = '';
      moduleState.pagination.page = 1;
      refreshList();
      return;
    }
    const taskGroup = target.closest('[data-followup-module-task-group]');
    if (taskGroup) { moduleState.taskGroup = moduleState.taskGroup === taskGroup.dataset.followupModuleTaskGroup ? '' : taskGroup.dataset.followupModuleTaskGroup; moduleState.taskType = ''; moduleState.pagination.page = 1; refreshList(); return; }
    const statusTab = target.closest('[data-followup-module-status]');
    if (statusTab) { moduleState.status = statusTab.dataset.followupModuleStatus; moduleState.pagination.page = 1; refreshList(); return; }
    const day = target.closest('[data-followup-module-calendar-date]');
    if (day) { moduleState.selectedDate = moduleState.selectedDate === day.dataset.followupModuleCalendarDate ? '' : day.dataset.followupModuleCalendarDate; moduleState.pagination.page = 1; refreshList(); return; }
    const month = target.closest('[data-followup-module-month]');
    if (month) { changeCalendarMonth(month.dataset.followupModuleMonth); return; }
    if (target.closest('[data-followup-module-reload]')) refreshList();
    if (target.closest('[data-followup-module-clear]')) {
      Object.assign(moduleState, { date: 'all', customStart: '', customEnd: '', selectedDate: '', status: '', search: '', agentId: '', type: '', taskType: '', taskGroup: '', overdueType: '', leadStatus: '', priority: '', clientType: '', city: '' }); moduleState.pagination.page = 1; refreshList();
    }
    if (target.closest('[data-followup-module-apply-custom]')) {
      const range = normalizeDateRange(document.querySelector('[data-followup-module-custom-start]')?.value || '', document.querySelector('[data-followup-module-custom-end]')?.value || '');
      moduleState.customStart = range.start;
      moduleState.customEnd = range.end;
      moduleState.date = 'custom'; moduleState.pagination.page = 1; refreshList();
    }
  });
  document.addEventListener('keydown', event => {
    const dialog = document.querySelector?.('.followup-detail-drawer[role="dialog"]');
    if (!dialog) return;
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      closeFollowupDrawer();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
      .filter(element => !element.hidden && !element.closest?.('[hidden]'));
    if (!focusable.length) { event.preventDefault?.(); dialog.focus?.(); return; }
    const first = focusable[0]; const last = focusable[focusable.length - 1]; const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains?.(active))) { event.preventDefault?.(); last.focus?.(); }
    else if (!event.shiftKey && (active === last || !dialog.contains?.(active))) { event.preventDefault?.(); first.focus?.(); }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.target.matches('tr[data-followup-module-open]') && ['Enter', ' '].includes(event.key)) {
      event.preventDefault(); openSchedule(event.target.dataset.followupModuleOpen);
    }
  });
  document.addEventListener('input', event => {
    if (!event.target.matches('[data-followup-module-search]')) return;
    const snapshot = searchFocus.capture(event.target);
    const { value } = event.target;
    const moduleState = stateForModule();
    moduleState.search = value;
    moduleState.pagination.page = 1;
    render();
    searchFocus.restore('[data-followup-module-search]', snapshot);
    if (typeof window.clearTimeout === 'function') window.clearTimeout(window.__aureumFollowupSearchTimer);
    if (typeof window.setTimeout === 'function') window.__aureumFollowupSearchTimer = window.setTimeout(() => refreshList(), 300);
  });
  document.addEventListener('change', event => {
    const target = event.target; const moduleState = stateForModule();
    if (target.matches('[data-followup-module-status-filter]')) { moduleState.status = target.value; moduleState.pagination.page = 1; refreshList(); return; }
    const filters = { date: 'date', agent: 'agentId', 'client-type': 'clientType', city: 'city' };
    for (const [attribute, key] of Object.entries(filters)) {
      if (target.matches(`[data-followup-module-${attribute}]`)) { moduleState[key] = target.value; if (key === 'date' && target.value !== 'overdue') moduleState.overdueType = ''; moduleState.pagination.page = 1; refreshList(); break; }
    }
  });
  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!['followup-module-create-form', 'followup-module-recent-form', 'followup-module-reschedule-form'].includes(form.id)) return;
    event.preventDefault();
    if (form.id === 'followup-module-create-form') {
      setTaskCentreStatus('');
      if (typeof form.reportValidity === 'function' && !form.reportValidity()) {
        setTaskCentreStatus('Complete the required customer, task, remarks, date, and time fields.');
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
  window.renderFollowups = renderFollowupsModule;
  window.renderFollowupDrawer = renderFollowupDrawerModule;
  window.AureumFollowUpRuntime = {
    render: renderFollowupsModule,
    metrics: () => metrics.getFollowUpSuccessMetrics(items()),
    canAutoRefresh: canAutoRefreshFollowups
  };
  if (typeof state !== 'undefined' && state.ready && state.screen === 'follow-ups') render();
}());

