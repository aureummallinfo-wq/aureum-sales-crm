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
    return taskDefinitions().find(item => item.label.toLowerCase() === normalized || (item.legacyValues || []).some(legacy => String(legacy).toLowerCase() === normalized)) || taskDefinitions().find(item => item.label === 'Follow-ups') || { label: 'Follow-ups', legacyValue: 'General Follow-up', legacyValues: [] };
  };
  const canonicalTaskType = item => taskDefinition(item?.task_type || item?.type || item?.follow_up_type).label;
  const taskSubtype = item => item?.task_subtype || (canonicalTaskType(item) === 'Message' && ['WhatsApp', 'SMS', 'Email', 'Catalogue', 'Catalogue sent'].includes(String(item?.type || item?.follow_up_type || '')) ? String(item.type || item.follow_up_type).replace(' sent', '') : canonicalTaskType(item));
  const taskChannel = item => item?.task_channel || (canonicalTaskType(item) === 'Message' ? taskSubtype(item) : '');
  const nextPendingTaskType = item => taskDefinition(item?.next_task_type || item?.follow_up_type || item?.type).label;
  const stateForModule = () => {
    state.followupModule = state.followupModule || {};
    const defaults = { date: 'all', customStart: '', customEnd: '', selectedDate: '', status: '', search: '', agentId: '', type: '', taskType: '', taskGroup: '', overdueType: '', leadStatus: '', priority: '', clientType: '', city: '', sortKey: 'dueDate', sortDirection: 'asc', drawerView: 'task', calendarMonth: currentDate().slice(0, 7), tab: 'overview', form: '', pagination: { page: 1, pageSize: 25 } };
    for (const [key, initial] of Object.entries(defaults)) if (state.followupModule[key] === undefined) state.followupModule[key] = initial;
    state.followupModule.pagination = { page: 1, pageSize: 25, ...(state.followupModule.pagination || {}) };
    return state.followupModule;
  };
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
      if (moduleState.overdueType === 'Follow-ups') return !['Arrange meeting', 'Meet client'].includes(task);
      return task === moduleState.overdueType;
    };
    const matchesTaskGroup = item => {
      if (!moduleState.taskGroup) return true;
      const task = canonicalTaskType(item);
      if (moduleState.taskGroup === 'Meeting') return ['Arrange meeting', 'Meet client'].includes(task);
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
    return `<div class="table-wrap followup-table-wrap"><table class="followup-approved-table"><thead><tr><th>Name</th><th>Number</th><th>Recent Task</th><th>Next Pending Task</th><th>Last Activity Date</th><th>Status</th><th>Last Activity</th><th>Assigned Agent</th><th>Add New Task</th></tr></thead><tbody>${itemsToRender.map(item => { const note = customerListNote(item); const recentTask = canonicalTaskType(item); const pendingTask = nextPendingTaskType(item); const activity = item.last_activity_description || item.last_activity || note || 'No activity recorded'; return `<tr data-followup-module-open="${esc(item.id)}" tabindex="0" aria-label="Open tasks for ${esc(item.customer)}">
      <td><button class="followup-customer-button" data-followup-module-open="${esc(item.id)}"><b>${esc(item.customer)}</b></button>${customerTagChips(item)}</td>
      <td data-followup-phone><div class="followup-phone-cell"><span data-followup-phone-mask>${esc(maskPhone(item.phone))}</span><button type="button" class="followup-phone-info" title="${esc(item.phone)}" aria-label="Full number ${esc(item.phone)}">i</button><button type="button" class="followup-phone-copy" data-followup-module-copy-phone data-phone="${esc(item.phone)}" aria-label="Copy number for ${esc(item.customer)}">Copy</button></div></td>
      <td><div class="followup-task-cell"><strong>${esc(recentTask)}</strong><span>${esc(taskSubtype(item))}</span></div></td>
      <td><div class="followup-task-cell is-next"><strong>${esc(pendingTask)}</strong><span>${esc(item.due_date)} at ${esc(item.due_time)}</span></div></td>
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
    const agents = [...new Map(all.filter(item => item.assigned_agent_id).map(item => [item.assigned_agent_id, [item.assigned_agent_id, item.agent]])).values()]; const leadStatuses = [...new Set(all.map(item => item.lead_status).filter(Boolean))];
    const cityFacetValues = Array.isArray(state.followups?.meta?.filters?.cities) ? state.followups.meta.filters.cities : [];
    const cityValues = [...new Map([...cityFacetValues, ...all.map(item => item.city)].filter(Boolean).map(city => [String(city).toLowerCase(), String(city)])).values()].sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }));
    if (state.followups?.loading && !state.followups.items?.length) return pageHeader('Daily rhythm', 'Follow-ups', 'Loading your permitted follow-up schedule.');
    const error = state.followups?.error ? `<div class="empty-state"><strong>Unable to load follow-ups</strong><br/>${esc(state.followups.error)}<br/><button class="btn btn-secondary btn-sm" data-followup-module-reload>Retry</button></div>` : '';
    const clientTypeFilter = select('followup_client_type', [['', 'All clients'], ['local', 'Local'], ['international', 'International'], ['unknown', 'Unknown']], moduleState.clientType).replace('name="followup_client_type"', 'name="followup_client_type" aria-label="Filter by client type" data-followup-module-client-type');
    const cityFilter = select('followup_city', [['', 'All cities'], ...cityValues.map(city => [city, city])], moduleState.city).replace('name="followup_city"', 'name="followup_city" aria-label="Filter by city" data-followup-module-city');
    const dateFilter = `<label class="date-filter-control"><span>Date filter</span>${select('followup_date_filter', constants.dateFilters, moduleState.date, '', false).replace('name="followup_date_filter"', 'name="followup_date_filter" data-followup-module-date')}</label>`;
    const agentFilter = role() !== 'SALES_AGENT' ? select('followup_agent', [['', 'All agents'], ...agents], moduleState.agentId).replace('name="followup_agent"', 'name="followup_agent" aria-label="Filter by agent" data-followup-module-agent') : '';
    const statusFilter = select('followup_status', [['', 'All statuses'], ...constants.statuses.map(item => [item, item])], moduleState.status).replace('name="followup_status"', 'name="followup_status" aria-label="Filter by follow-up status" data-followup-module-status-filter');
    const taskTypeFilter = select('followup_task_type', [['', 'All task types'], ...taskDefinitions().map(item => [item.label, item.label])], moduleState.taskType).replace('name="followup_task_type"', 'name="followup_task_type" aria-label="Filter by task subtype" data-followup-module-task-type');
    const overdueSelected = moduleState.date === 'overdue' ? (moduleState.overdueType || 'overdue') : '';
    const overdueFilter = select('followup_overdue_type', [['overdue', 'All overdue'], ...(constants.overdueTaskTypes || []).map(item => [item, item])], overdueSelected).replace('name="followup_overdue_type"', 'name="followup_overdue_type" aria-label="Filter overdue task" data-followup-module-overdue-type');
    const taskButtons = ['Call', 'Meeting', 'Message'].map(label => `<button type="button" class="followup-task-filter ${moduleState.taskGroup === label ? 'is-active' : ''}" data-followup-module-task-group="${label}" aria-pressed="${moduleState.taskGroup === label}">${label}</button>`).join('');
    const advancedFilters = `<details class="followup-filter-more"><summary>More filters</summary><div class="followup-filter-more-grid">${taskTypeFilter}${select('followup_priority', [['', 'All priorities'], ...constants.priorities], moduleState.priority).replace('name="followup_priority"', 'name="followup_priority" data-followup-module-priority')}${leadStatuses.length ? select('followup_lead_status', [['', 'All lead statuses'], ...leadStatuses], moduleState.leadStatus).replace('name="followup_lead_status"', 'name="followup_lead_status" data-followup-module-lead-status') : ''}</div></details>`;
    const sortToolbar = `<div class="followup-table-toolbar"><span>${esc(visible.length)} task${visible.length === 1 ? '' : 's'} on this page</span><div class="followup-sort-controls"><label>Sort by ${select('followup_sort', [['dueDate', 'Due Date'], ['lastActivityDate', 'Last Activity Date'], ['status', 'Status'], ['assignedAgent', 'Assigned Agent'], ['name', 'Name']], moduleState.sortKey).replace('name="followup_sort"', 'name="followup_sort" data-followup-module-sort')}</label><button type="button" class="table-action followup-sort-direction" data-followup-module-sort-direction aria-label="Sort ${moduleState.sortDirection === 'asc' ? 'descending' : 'ascending'}" title="Sort ${moduleState.sortDirection === 'asc' ? 'descending' : 'ascending'}">${moduleState.sortDirection === 'asc' ? '' : ''}</button></div></div>`;
    const pager = window.AureumPagination?.render(state.followups?.meta || { page: moduleState.pagination.page, pageSize: moduleState.pagination.pageSize, total: matchingTotal }, 'followups', { busy: Boolean(state.followups?.loading) }) || '';
    const heroDate = ['overdue', 'today', 'tomorrow'].includes(moduleState.date) ? moduleState.date : 'all';
    const heroScope = role() === 'SALES_AGENT' ? 'My follow-up report' : role() === 'SALES_MANAGER' ? 'Manager-level report' : 'Admin-level report';
    const heroStat = (key, label, helper, count, tone = '') => `<button type="button" class="followup-summary-stat ${tone} ${heroDate === key ? 'is-active' : ''}" data-followup-module-hero-date="${key}" aria-pressed="${heroDate === key}"><span>${label}</span><small>${helper}</small><strong>${esc(count)}</strong></button>`;
    const summaryStrip = `<section class="card followup-command-summary" aria-label="Salesperson portal follow-up report"><div class="followup-command-head"><div><div class="followup-command-eyebrow">Salesperson portal report</div><h2>Follow-up command center</h2><p>Review overdue and upcoming work, then filter the report by client scope and city.</p></div><div class="followup-command-actions"><button type="button" class="btn btn-secondary btn-sm followup-command-clear" data-followup-module-clear>Clear filters</button><span class="followup-command-scope">${esc(heroScope)}</span></div></div><div class="followup-summary-strip" role="group" aria-label="Follow-up date buckets">${heroStat('all', 'All follow-ups', 'Current view', matchingTotal)}${heroStat('overdue', 'Overdue', 'Needs recovery', summary.overdue, 'is-overdue')}${heroStat('today', 'Today', 'Due today', summary.today)}${heroStat('tomorrow', 'Tomorrow', 'Plan next', tomorrow)}</div></section>`;
    const filterMarkup = `<div class="followup-filter-layout"><div class="followup-filter-row followup-filter-row-primary"><div class="search-box">${icons.search}<input data-followup-module-search value="${esc(moduleState.search)}" placeholder="Search customer, phone, or notes..." /></div>${dateFilter}${agentFilter}</div><div class="followup-filter-row followup-filter-row-tasks"><span class="followup-filter-label">Follow-up task</span>${overdueFilter}${taskButtons}</div><div class="followup-filter-row followup-filter-row-secondary">${statusFilter}${clientTypeFilter}${cityFilter}<button class="btn btn-secondary btn-sm" data-followup-module-clear>Clear</button>${advancedFilters}</div></div>`;
    return pageHeader('Daily rhythm', 'Follow-ups', role() === 'SALES_AGENT' ? 'Work the next conversation assigned to your advisor account.' : role() === 'SALES_MANAGER' ? "Coordinate the team's next conversations and recover overdue commitments." : 'Protect every customer conversation with a clear owner, due time, priority, and outcome.', `<button class="btn btn-secondary" data-followup-module-calendar-toggle>${moduleState.calendarOpen ? 'Hide calendar' : 'Calendar view'}</button><button class="btn btn-secondary" data-followup-module-reload>Refresh</button><button class="btn btn-gold" data-followup-module-create>+ New Customer Follow-up</button>`) + summaryStrip + `${moduleState.calendarOpen ? calendar(visible) : ''}<section class="card table-card followup-registry-card">${filterMarkup}${moduleState.date === 'custom' ? `<div class="followup-custom-date-bar"><label>Start date<input type="date" data-followup-module-custom-start value="${esc(moduleState.customStart)}" /></label><label>End date<input type="date" data-followup-module-custom-end value="${esc(moduleState.customEnd)}" /></label><button class="btn btn-gold btn-sm" data-followup-module-apply-custom>Apply range</button></div>` : ''}${sortToolbar}${state.followups?.loading && !all.length ? '<div class="empty-state">Refreshing the permitted follow-up schedule.</div>' : error && !all.length ? error : table(visible)}${pager}</section>`;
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

  function scheduleFields(item = {}) {
    const future = dateUtils.toInstant(item.due_date, item.due_time) > Date.now();
    const next = nextAvailableSchedule();
    const taskType = nextPendingTaskType(item);
    const recentMatchesPending = canonicalTaskType(item) === taskType;
    return window.AureumFollowUpNoteUI.scheduleFields({
      dueDate: future ? item.due_date : next.date,
      dueTime: future ? item.due_time : next.time, minDate: currentDate(), tag: item.followup_tag || item.lead_status, selectedTags: item.followup_tags,
      taskType,
      taskSubtype: item.next_task_subtype || (recentMatchesPending ? taskSubtype(item) : ''),
      taskChannel: item.next_task_channel || (recentMatchesPending ? taskChannel(item) : ''),
      taskOutcome: item.next_task_outcome || (recentMatchesPending ? (item.task_outcome || '') : ''),
      note: item.next_task_notes || ''
    });
  }

  function renderFollowupDrawerModule() {
    if (state.drawer === 'create-followup') return renderCreateFollowupDrawerModule();
    const detail = state.followupDetail;
    if (!detail) return '<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer"><div class="drawer-header"><h2>Loading follow-up.</h2><button class="drawer-close" data-followup-module-close aria-label="Close">x</button></div></aside>';
    if (detail.error) return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer"><div class="drawer-header"><h2>Unable to open follow-up</h2><button class="drawer-close" data-followup-module-close aria-label="Close">x</button></div><div class="drawer-section">${esc(detail.error)}</div></aside>`;
    const item = detail.data;
    const moduleState = stateForModule();
    const drawerView = moduleState.drawerView === 'history' || moduleState.form === 'note' ? 'history' : 'task';
    const closed = ['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) || Boolean(item.completed_at);
    const notes = Array.isArray(detail.notes) ? detail.notes : [];
    const noteEntries = notes.length ? notes : item.notes ? [{ note: item.notes, user_name: item.last_activity_by, created_at: item.last_activity_at }] : [];
    const followUps = Array.isArray(detail.followUps) ? detail.followUps : [];
    const taskActivity = (Array.isArray(detail.activity) ? detail.activity : []).filter(entry => entry?.metadata?.task_type || ['Call', 'Message', 'Arrange meeting', 'Meet client', 'Follow-ups', 'Meeting'].includes(String(entry?.activity_type || '')));
    const activityTime = value => { const date = value ? new Date(value) : null; return date && Number.isFinite(date.getTime()) ? (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(date) : date.toLocaleString('en-US', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short', hour12: true })) : String(value || ''); };
    const noteMarkup = noteEntries.length ? noteEntries.map(entry => `<article class="customer-note"><div class="customer-note-head"><strong>Remark</strong><span>${esc(entry.user_name || entry.user_id || 'Aureum teammate')}</span></div><p>${esc(entry.note || entry.description || '')}</p><time>${esc(activityTime(entry.created_at))}</time></article>`).join('') : '<div class="empty-state">No notes or remarks have been added yet.</div>';
    const customerHistory = [...followUps.map(entry => ({ kind: 'Follow-up', title: `${value(entry, 'follow_up_type', 'type')} | ${value(entry, 'status', 'lifecycle_status')}`, text: entry.notes || entry.last_activity_description || 'No remark recorded.', actor: value(entry, 'assigned_agent', 'agent'), at: entry.updated_at || entry.created_at, due: entry.due_date ? `${entry.due_date} at ${entry.due_time || ''}` : '' })), ...taskActivity.map(entry => { const metadata = entry.metadata || {}; const task = metadata.task_type || entry.activity_type || 'Task'; const outcome = metadata.task_outcome || ''; return { kind: 'Task', title: `${task}${outcome ? ` · ${outcome}` : ''}`, text: entry.description || entry.notes || 'Task recorded.', actor: entry.user_name || entry.actor_name || entry.user_id || 'Aureum teammate', at: entry.created_at || entry.occurred_at || entry.updated_at, due: '' }; }), ...noteEntries.map(entry => ({ kind: 'Remark', title: 'Customer note', text: entry.note || entry.description || '', actor: entry.user_name || entry.user_id || 'Aureum teammate', at: entry.created_at, due: '' }))].filter((entry, index, all) => index === all.findIndex(candidate => [candidate.kind, candidate.title, candidate.text, candidate.at].join('|') === [entry.kind, entry.title, entry.text, entry.at].join('|'))).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const customerHistoryMarkup = customerHistory.length ? customerHistory.map(entry => `<article class="followup-history-row customer-history-row"><div class="customer-note-head"><strong>${esc(entry.kind)}: ${esc(entry.title)}</strong><span>${esc(entry.actor)}</span></div><p>${esc(entry.text)}</p><small>${esc(entry.due ? `${entry.due} | ` : '')}${esc(activityTime(entry.at))}</small></article>`).join('') : '<div class="empty-state">No follow-up or remarks have been recorded yet.</div>';
    const historySections = `<div class="drawer-section"><div class="drawer-section-label">Complete customer history</div><div class="followup-history-list">${customerHistoryMarkup}</div></div><div class="drawer-section"><div class="drawer-section-label">Notes & remarks</div><div class="customer-note-list">${noteMarkup}</div></div>`;
    const recentDescription = item.last_activity_description || item.last_activity || customerListNote(item) || 'No customer activity has been recorded yet.';
    const recentMeta = item.last_activity_by ? `Recorded by ${item.last_activity_by}` : 'Recorded CRM activity';
    const recentTaskType = canonicalTaskType(item);
    const recentTaskContext = { taskType: recentTaskType, taskSubtype: taskSubtype(item), taskChannel: taskChannel(item), taskOutcome: item.task_outcome || '' };
    const recentTaskFields = window.AureumFollowUpNoteUI.taskFields(recentTaskContext);
    const recentNote = customerListNote(item) || (recentDescription === 'No customer activity has been recorded yet.' ? '' : recentDescription);
    const recentNoteEditor = window.AureumFollowUpNoteUI.noteEditor({ ...recentTaskContext, note: recentNote, recent: true });
    const activeTaskView = `<section class="drawer-section followup-task-centre" data-followup-drawer-screen="task"><div class="followup-task-centre-head"><div><span class="eyebrow">Task Centre</span><h3>Recent and next task</h3></div><p>Review the latest customer action, then plan the next contact in one workflow.</p></div><div class="followup-task-stack"><section class="drawer-section followup-task-panel is-recent"><div class="followup-task-heading"><div><span class="eyebrow">Recent Task</span><h3 data-followup-task-heading>${esc(recentTaskType)}</h3></div>${statusBadge(item)}</div><div class="person-meta">${esc(recentMeta || 'No activity date available')}</div><form id="followup-module-recent-form" class="followup-recent-save-form">${recentTaskFields}${recentNoteEditor}<input type="hidden" name="customer_contacted" value="true" /><input type="hidden" name="next_followup_days" value="none" /><p class="form-hint">Update the selected recent task details and remarks. The original task date is not editable here.</p></form></section>
      <section class="drawer-section followup-task-panel is-next"><div class="followup-task-heading"><div><span class="eyebrow">Next Pending Task</span><h3 data-followup-task-heading>${esc(nextPendingTaskType(item))}</h3></div><span class="badge badge-neutral">${esc(item.due_date)} at ${esc(item.due_time)}</span></div><p class="form-hint">Choose the next task, record the outcome and Sales Remarks, then set the required next date and time.</p><form id="followup-module-reschedule-form">${scheduleFields(item)}</form></section></div><div class="drawer-action-row followup-task-centre-actions"><button class="btn btn-secondary" type="button" data-followup-module-close>Cancel</button><button class="btn btn-gold" type="button" data-followup-module-save-task-centre>Save</button></div></section>`;
    const closedTaskView = `<section class="drawer-section followup-task-centre is-closed" data-followup-drawer-screen="task"><div class="followup-task-centre-head"><div><span class="eyebrow">Task Centre</span><h3>Closed task</h3></div><p>This follow-up is closed and preserved in History.</p></div><div class="followup-task-stack"><section class="drawer-section followup-task-panel is-recent"><div class="followup-task-heading"><div><span class="eyebrow">Recent Task</span><h3>${esc(recentTaskType)}</h3></div>${statusBadge(item)}</div><div class="person-meta">${esc(recentMeta || 'Recorded CRM activity')}</div><p class="followup-closed-task-note">${esc(recentNote || recentDescription)}</p></section></div><p class="form-hint">Use + New Customer Follow-up from an active customer record when another contact is permitted.</p><div class="drawer-action-row followup-task-centre-actions"><button class="btn btn-secondary" type="button" data-followup-module-close>Close</button><button class="btn btn-gold" type="button" data-followup-module-drawer-view="history">View History</button></div></section>`;
    const taskView = closed ? closedTaskView : activeTaskView;
    const historyView = `<div data-followup-drawer-screen="history">${historySections}<div class="drawer-section followup-history-note"><div class="drawer-section-label">Add note</div><form id="followup-module-note-form">${window.AureumFollowUpNoteUI.noteFields()}<div class="drawer-action-row"><button class="btn btn-secondary" type="button" data-followup-module-close>Cancel</button><button class="btn btn-gold" type="submit">Save note</button></div></form></div></div>`;
    return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer"><div class="drawer-header"><div><div class="eyebrow">Follow-up schedule</div><h2>${esc(value(item, 'customer', 'customer_name'))}</h2><p class="page-subtitle">${statusBadge(item)} | ${esc(value(item, 'phone', 'customer_phone'))}</p></div><button class="drawer-close" data-followup-module-close aria-label="Close follow-up">x</button></div>
      <div class="followup-primary-tabs" role="tablist" aria-label="Task and history views"><button type="button" class="${drawerView === 'task' ? 'active' : ''}" role="tab" aria-selected="${drawerView === 'task'}" data-followup-module-drawer-view="task">Task</button><button type="button" class="${drawerView === 'history' ? 'active' : ''}" role="tab" aria-selected="${drawerView === 'history'}" data-followup-module-drawer-view="history">History</button></div>${drawerView === 'task' ? taskView : historyView}</aside>`;
  }

  // Keep History sectioned like the approved drawer: complete task history,
  // message-specific history, notes/remarks, then the add-note form.  The
  // base renderer remains responsible for the existing Task/History tabs.
  const baseRenderFollowupDrawerModule = renderFollowupDrawerModule;
  function renderMessageHistorySection(detail) {
    const followUps = Array.isArray(detail?.followUps) ? detail.followUps : [];
    const notes = Array.isArray(detail?.notes) ? detail.notes : [];
    const activity = Array.isArray(detail?.activity) ? detail.activity : [];
    const historyTime = value => { const date = value ? new Date(value) : null; return date && Number.isFinite(date.getTime()) ? (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(date) : date.toLocaleString('en-US', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short', hour12: true })) : String(value || ''); };
    const metadata = item => item?.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const messageChannel = item => {
      const meta = metadata(item);
      const raw = meta.task_channel || meta.task_subtype || meta.channel || meta.message_channel || item?.task_channel || item?.task_subtype || item?.channel || item?.message_channel || '';
      const normalized = String(raw).trim().toLowerCase();
      return ({ whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email', catalogue: 'Catalogue', 'catalogue sent': 'Catalogue' })[normalized] || '';
    };
    const isMessageActivity = item => {
      const meta = metadata(item);
      return messageChannel(item) || String(meta.task_type || item?.task_type || item?.activity_type || '').trim().toLowerCase() === 'message';
    };
    const normalizedMessageIdentity = entry => [entry.channel, entry.outcome, entry.text]
      .map(value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase())
      .join('|');
    const sameLogicalMessageSave = (left, right) => {
      if (normalizedMessageIdentity(left) !== normalizedMessageIdentity(right)) return false;
      const leftTime = Date.parse(left.at || '');
      const rightTime = Date.parse(right.at || '');
      if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) return Math.abs(leftTime - rightTime) <= 10000;
      return String(left.at || '') === String(right.at || '');
    };
    const entries = [
      ...followUps.filter(item => canonicalTaskType(item) === 'Message').map(item => ({
        channel: taskChannel(item) || taskSubtype(item) || 'Message',
        outcome: item.task_outcome || metadata(item).task_outcome || '',
        text: item.notes || item.last_activity_description || 'Message recorded.',
        actor: value(item, 'assigned_agent', 'agent'),
        at: item.updated_at || item.created_at,
        due: item.due_date ? `${item.due_date} at ${item.due_time || ''}` : ''
      })),
      ...activity.filter(isMessageActivity).map(item => ({
        channel: messageChannel(item) || 'Message',
        outcome: metadata(item).task_outcome || item.task_outcome || '',
        text: item.description || item.notes || 'Message recorded.',
        actor: item.user_name || item.actor_name || item.last_activity_by || item.user_id || 'Aureum teammate',
        at: item.created_at || item.occurred_at || item.updated_at,
        due: ''
      })),
      ...notes.filter(isMessageActivity).map(item => ({
        channel: messageChannel(item) || 'Message',
        outcome: metadata(item).task_outcome || item.task_outcome || '',
        text: item.note || item.description || 'Message note recorded.',
        actor: item.user_name || item.user_id || 'Aureum teammate',
        at: item.created_at,
        due: ''
      }))
    ].filter(entry => entry.text).filter((entry, index, all) => index === all.findIndex(candidate => sameLogicalMessageSave(candidate, entry))).sort((left, right) => String(right.at || '').localeCompare(String(left.at || '')));
    const content = entries.length ? entries.map(entry => `<article class="followup-history-row followup-message-history-row"><div class="customer-note-head"><strong>${esc(entry.channel)} message${entry.outcome ? ` · ${esc(entry.outcome)}` : ''}</strong><span>${esc(entry.actor)}</span></div><p>${esc(entry.text)}</p><small>${esc(entry.due ? `${entry.due} | ` : '')}${esc(historyTime(entry.at))}</small></article>`).join('') : '<div class="empty-state">No message history has been recorded yet.</div>';
    return `<div class="drawer-section followup-history-section"><div class="drawer-section-label">Message history</div><div class="followup-history-list">${content}</div></div>`;
  }
  renderFollowupDrawerModule = function renderSectionedFollowupDrawer() {
    const html = baseRenderFollowupDrawerModule();
    if (!html.includes('Notes &amp; remarks') && !html.includes('Notes & remarks')) return html;
    const messageSection = renderMessageHistorySection(state.followupDetail || {});
    return html.replace('<div class="drawer-section"><div class="drawer-section-label">Notes & remarks</div>', `${messageSection}<div class="drawer-section"><div class="drawer-section-label">Notes & remarks</div>`);
  };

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
    return `<div class="drawer-backdrop" data-followup-module-close></div><aside class="drawer followup-detail-drawer"><div class="drawer-header"><h2>New Customer Follow-up</h2><button class="drawer-close" data-followup-module-close aria-label="Close follow-up">x</button></div><form id="followup-module-create-form" class="drawer-section">${prefill.lead_id && !prefill.customer_id ? `<input type="hidden" name="lead_id" value="${esc(prefill.lead_id)}" />` : `<div class="form-field"><label>Customer<select name="customer_id" required><option value="">Choose a customer</option>${customerOptions()}</select></label></div>${loading}`}${scheduleFields()}<button class="btn btn-gold" type="submit">Schedule follow-up</button></form></aside>`;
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

  const followupEditorSelector = '#followup-module-create-form, #followup-module-recent-form, #followup-module-reschedule-form, #followup-module-note-form';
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
    moduleState.form = form;
    moduleState.drawerView = form === 'note' ? 'history' : 'task';
    openFollowup(id);
  }

  async function saveWorkflow(form, endpoint, success, { method = 'POST', closeDrawer = true } = {}) {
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
      // The note is already committed at this point. Do not make the user wait
      // for a second full registry request before confirming the save.
      void refreshList().catch(() => {});
      if (state.screen === 'customers' && typeof loadCustomers === 'function') void loadCustomers(true).catch(() => {});
      if (!closeDrawer && state.drawer) render();
    } catch (error) {
      showToast(error.message);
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
    if (Object.prototype.hasOwnProperty.call(data, 'note')) data.note = window.AureumFollowUpNoteUI.normalizeTaskNote(form, data.note);
    const tags = formData.getAll('followup_tag');
    if (tags.length) { data.followup_tag = tags[0]; data.followup_tags = tags; }
    if (data.task_type) {
      data.task_subtype = data.task_subtype || data.task_type;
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

  async function saveTaskCentre() {
    const item = state.followupDetail?.data;
    const recentForm = document.querySelector('#followup-module-recent-form');
    const nextForm = document.querySelector('#followup-module-reschedule-form');
    const button = document.querySelector('[data-followup-module-save-task-centre]');
    if (!item || !recentForm || !nextForm || !button || button.dataset.saving || window.__aureumFollowupSaveInProgress) return;
    if (typeof recentForm.reportValidity === 'function' && !recentForm.reportValidity()) return;
    const recent = workflowPayload(recentForm);
    const terminal = recent.task_outcome === 'Not Interested';
    if (!terminal && typeof nextForm.reportValidity === 'function' && !nextForm.reportValidity()) return;
    const next = workflowPayload(nextForm);
    const payload = {
      recent: {
        task_type: recent.task_type,
        task_subtype: recent.task_subtype,
        task_channel: recent.task_channel,
        task_outcome: recent.task_outcome,
        notes: recent.note || ''
      },
      next: terminal ? null : {
        task_type: next.task_type,
        task_subtype: next.task_subtype,
        task_channel: next.task_channel,
        task_outcome: next.task_outcome,
        notes: next.note || '',
        due_date: next.next_due_date,
        due_time: next.next_due_time,
        followup_tag: next.followup_tag,
        followup_tags: next.followup_tags || []
      }
    };
    button.dataset.saving = 'true';
    button.disabled = true;
    button.setAttribute?.('aria-busy', 'true');
    button.textContent = 'Saving...';
    window.__aureumFollowupSaveInProgress = true;
    try {
      await apiFetch(`/api/follow-ups/${item.id}/task-centre`, { method: 'PATCH', body: JSON.stringify(payload) });
      state.drawer = null;
      state.followupPrefill = null;
      stateForModule().form = '';
      if (state.customers) state.customers.loaded = false;
      if (state.leads) state.leads.loaded = false;
      showToast('Task Centre saved');
      void refreshList().catch(() => {});
      if (state.screen === 'customers' && typeof loadCustomers === 'function') void loadCustomers(true).catch(() => {});
      render();
    } catch (error) {
      showToast(error.message);
    } finally {
      delete button.dataset.saving;
      button.disabled = false;
      button.removeAttribute?.('aria-busy');
      button.textContent = 'Save';
      window.__aureumFollowupSaveInProgress = false;
    }
  }

  document.addEventListener('click', event => {
    const target = event.target;
    const moduleState = stateForModule();
    if (target.closest('[data-followup-module-save-task-centre]')) {
      void saveTaskCentre();
      return;
    }
    if (target.closest('[data-followup-module-close]')) {
      state.drawer = null; moduleState.form = ''; moduleState.drawerView = 'task'; state.followupPrefill = null; render(); return;
    }
    if (target.closest('[data-followup-module-create]')) {
      state.followupPrefill = null; state.drawer = 'create-followup'; state.followupDetail = null; moduleState.form = ''; moduleState.drawerView = 'task'; render();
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
      if (['reschedule', 'note'].includes(action.dataset.followupModuleAction)) openSchedule(action.dataset.followupId, action.dataset.followupModuleAction);
      return;
    }
    // Let the dropdown open without triggering the row's follow-up editor.
    if (target.closest('.followup-action-menu')) return;
    const form = target.closest('[data-followup-module-form]');
    if (form) { moduleState.form = form.dataset.followupModuleForm; render(); return; }
    const drawerView = target.closest('[data-followup-module-drawer-view]');
    if (drawerView) { moduleState.drawerView = drawerView.dataset.followupModuleDrawerView; moduleState.form = moduleState.drawerView === 'history' ? '' : 'reschedule'; render(); return; }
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
    if (target.closest('[data-followup-module-calendar-toggle]')) { moduleState.calendarOpen = !moduleState.calendarOpen; render(); return; }
    if (target.closest('[data-followup-module-sort-direction]')) { moduleState.sortDirection = moduleState.sortDirection === 'asc' ? 'desc' : 'asc'; render(); return; }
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
    if (target.matches('[data-followup-module-sort]')) { moduleState.sortKey = target.value; render(); return; }
    if (target.matches('[data-followup-module-overdue-type]')) { moduleState.overdueType = target.value === 'overdue' ? '' : target.value; moduleState.date = 'overdue'; moduleState.pagination.page = 1; refreshList(); return; }
    if (target.matches('[data-followup-module-status-filter]')) { moduleState.status = target.value; moduleState.pagination.page = 1; refreshList(); return; }
    const filters = { date: 'date', agent: 'agentId', type: 'type', 'task-type': 'taskType', priority: 'priority', 'lead-status': 'leadStatus', 'client-type': 'clientType', city: 'city' };
    for (const [attribute, key] of Object.entries(filters)) {
      if (target.matches(`[data-followup-module-${attribute}]`)) { moduleState[key] = target.value; if (key === 'date' && target.value !== 'overdue') moduleState.overdueType = ''; moduleState.pagination.page = 1; refreshList(); break; }
    }
  });
  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!['followup-module-create-form', 'followup-module-recent-form', 'followup-module-reschedule-form', 'followup-module-note-form'].includes(form.id)) return;
    event.preventDefault();
    if (form.id === 'followup-module-create-form') {
      const data = new FormData(form);
      const endpoint = data.get('customer_id') ? `/api/customers/${data.get('customer_id')}/notes` : `/api/leads/${data.get('lead_id')}/notes`;
      await saveWorkflow(form, endpoint, 'Follow-up scheduled: Contacted');
      return;
    }
    if (['followup-module-recent-form', 'followup-module-reschedule-form'].includes(form.id)) {
      await saveTaskCentre();
      return;
    }
    const item = state.followupDetail?.data;
    if (!item) return;
    const note = form.id === 'followup-module-note-form';
    const closed = ['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) || Boolean(item.completed_at);
    const endpoint = !note && closed ? (item.customer_id ? `/api/customers/${item.customer_id}/notes` : `/api/leads/${item.lead_id}/notes`) : `/api/follow-ups/${item.id}/notes`;
    await saveWorkflow(form, endpoint, note ? 'Note added' : 'Follow-up rescheduled: Contacted');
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

