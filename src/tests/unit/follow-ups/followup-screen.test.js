const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../../..');

function screen(now = '2026-10-19T12:00:00Z', items = []) {
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return new Date(now).getTime(); }
  }
  const listeners = {};
  const requests = [];
  const leadRefreshes = [];
  const opened = [];
  const copied = [];
  const toasts = [];
  const statusRegion = { textContent: '', hidden: true, dataset: {} };
  let renderCount = 0;
  let requestFailure = null;
  let leadTaskRows = [];
  let leadTaskError = null;
  let customerTaskRows = [];
  let customerTaskError = null;
  let searchInput;
  let recentTaskForm;
  let nextTaskForm;
  let nextPanel;
  let createTaskForm;
  let taskCentreSaveButton;
  let deferredRequest;
  const workflowStatusControl = {
    focused: false,
    matches(selector) { return selector === '[data-followup-module-workflow-status]'; },
    focus() { this.focused = true; document.activeElement = this; }
  };
  const discardContinueButton = { focused: false, focus() { this.focused = true; } };
  const discardPrompt = {
    hidden: true,
    attributes: { 'aria-hidden': 'true' },
    setAttribute(name, value) { this.attributes[name] = value; },
    querySelector(selector) { return selector === '[data-followup-discard-action="continue"]' ? discardContinueButton : null; }
  };
  const drawerDialog = {
    querySelector(selector) { return selector === '[data-followup-discard-prompt]' ? discardPrompt : null; },
    querySelectorAll() { return []; },
    contains() { return false; },
    focus() { this.focused = true; }
  };
  const document = {
    activeElement: null,
    addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
    querySelector(selector) {
      if (selector === '[data-followup-module-search]') return searchInput;
      if (selector === '[data-followup-module-workflow-status]') return workflowStatusControl;
      if (selector === '#followup-module-recent-form') return recentTaskForm;
      if (selector === '#followup-module-reschedule-form') return nextTaskForm;
      if (selector === '#followup-module-create-form') return createTaskForm;
      if (selector === '[data-followup-module-save-task-centre]') return taskCentreSaveButton;
      if (selector === '[data-followup-task-centre-status]') return statusRegion;
      if (selector === '[data-followup-discard-prompt]') return discardPrompt;
      if (selector === '.followup-detail-drawer[role="dialog"]') return state.drawer ? drawerDialog : null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '#followup-module-create-form, #followup-module-recent-form, #followup-module-reschedule-form') return [createTaskForm, recentTaskForm, nextTaskForm].filter(Boolean);
      return [];
    }
  };
  const authorizedItems = [...items];
  const state = { role: 'SALES_AGENT', followups: { items: [...authorizedItems] }, ready: false };
  const window = { navigator: { clipboard: { writeText: async value => { copied.push(value); } } } };
  const context = vm.createContext({
    window, document, state, Date: Clock, setInterval: () => {},
    navigator: window.navigator,
    openFollowup: id => { opened.push(id); state.drawer = 'followup'; },
    loadLeads: async (my, force) => { leadRefreshes.push({ my, force }); },
    apiFetch: async (endpoint, options) => {
      requests.push({ endpoint, ...options });
      if (/^\/api\/leads\/[^/]+\/follow-ups$/.test(endpoint)) {
        if (leadTaskError) throw leadTaskError;
        return { data: leadTaskRows };
      }
      if (/^\/api\/customers\/[^/]+\/follow-ups$/.test(endpoint)) {
        if (customerTaskError) throw customerTaskError;
        return { data: customerTaskRows };
      }
      if (deferredRequest) await deferredRequest.promise;
      if (requestFailure && (!requestFailure.endpoint || endpoint.includes(requestFailure.endpoint))) {
        const error = requestFailure.error;
        requestFailure = null;
        throw error;
      }
      return endpoint.endsWith('/evidence') ? { data: { id: '11111111-1111-4111-8111-111111111111' } } : { data: {} };
    },
    showToast: message => { toasts.push(message); },
    FormData: class {
      constructor(form) { this.data = new Map(Object.entries(form.values)); }
      entries() { return this.data.entries(); }
      get(name) { const value = this.data.get(name); return Array.isArray(value) ? value[0] : value; }
      getAll(name) { const value = this.data.get(name); return value === undefined ? [] : Array.isArray(value) ? value : [value]; }
    },
    badge: text => `<span>${text}</span>`, icons: { search: '' },
    pageHeader: (_, title, description, actions = '') => `<h1>${title}</h1>${actions}`,
    render: () => {
      renderCount += 1;
      searchInput = {
        value: state.followupModule.search,
        focus() { this.focused = true; },
        setSelectionRange(start, end, direction) { this.selection = [start, end, direction]; }
      };
    }
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'frontend/features/customers/constants/customer-options.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'frontend/shared/contact-phone-privacy.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'frontend/shared/followup-message-format.js'), 'utf8'), context);
  for (const file of [
    'constants/followup-options.js', 'utils/followup-overdue-utils.js',
    'utils/followup-metrics-utils.js', 'utils/followup-note-ui.js', 'followups-module.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'frontend/features/follow-ups', file), 'utf8'), context);
  }
  window.AureumFollowUpRuntime.render();
  const addCalendarDays = (date, days) => {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
  };
  const canonicalTaskType = item => {
    const raw = String(item.task_type || item.type || item.follow_up_type || '').trim().toLowerCase();
    const definition = window.AureumFollowUpConstants.taskTypes.find(option => option.label.toLowerCase() === raw
      || option.legacyValues.some(value => String(value).toLowerCase() === raw));
    return definition?.label || 'Meeting';
  };
  const computedStatus = item => window.AureumFollowUpDateUtils.getComputedFollowUpStatus(item, new Clock());
  const facet = (rows, valueFor, labelFor = valueFor) => {
    const values = new Map();
    for (const row of rows) {
      const value = String(valueFor(row) || '').trim();
      if (!value) continue;
      const key = value.toLowerCase();
      const current = values.get(key);
      if (current) current.count += 1;
      else values.set(key, { value, label: String(labelFor(row) || value), count: 1 });
    }
    return [...values.values()].sort((left, right) => left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }));
  };
  const mockLoadFollowups = () => {
    const moduleState = state.followupModule;
    const allRows = authorizedItems.map(item => {
      const lifecycleStatus = item.lifecycle_status || item.status || 'Pending';
      return { ...item, lifecycle_status: lifecycleStatus, status: computedStatus({ ...item, status: lifecycleStatus }) };
    });
    const today = window.AureumFollowUpDateUtils.todayInTimezone(new Clock());
    const tomorrow = addCalendarDays(today, 1);
    const taskMatches = (item, expected) => !expected || canonicalTaskType(item) === expected;
    const dateMatches = item => {
      const dueDate = String(item.due_date || '');
      if (moduleState.date === 'overdue') return item.status === 'Overdue';
      if (moduleState.date === 'today') return dueDate === today;
      if (moduleState.date === 'yesterday') return dueDate === addCalendarDays(today, -1);
      if (moduleState.date === 'tomorrow') return dueDate === tomorrow;
      if (moduleState.date === 'week') return dueDate >= today && dueDate < addCalendarDays(today, 7);
      if (moduleState.date === 'month') return dueDate.slice(0, 7) === today.slice(0, 7);
      if (moduleState.date === 'custom') return (!moduleState.customStart || dueDate >= moduleState.customStart)
        && (!moduleState.customEnd || dueDate <= moduleState.customEnd);
      return true;
    };
    const query = String(moduleState.search || '').trim().toLowerCase();
    const contextualRows = allRows.filter(item => (!moduleState.agentId || item.assigned_agent_id === moduleState.agentId)
      && (!moduleState.type || item.type === moduleState.type || item.follow_up_type === moduleState.type)
      && taskMatches(item, moduleState.taskType)
      && taskMatches(item, moduleState.taskGroup)
      && (!moduleState.recentTaskType || item.recorded_task_type === moduleState.recentTaskType)
      && (!moduleState.nextTaskType || item.pending_task_type === moduleState.nextTaskType)
      && (!moduleState.workflowStatus || item.workflow_status === moduleState.workflowStatus)
      && (!moduleState.overdueType || (item.status === 'Overdue' && taskMatches(item, moduleState.overdueType)))
      && (!moduleState.temperature || String(item.lead_temperature || '').trim().toLowerCase().replace(/[\s-]+/g, '_') === moduleState.temperature)
      && (!moduleState.city || String(item.city || '').trim().toLowerCase() === String(moduleState.city).trim().toLowerCase())
      && (!query || [item.customer, item.customer_name, item.phone, item.agent, item.assigned_agent, item.type,
        item.follow_up_type, item.task_type, item.notes, item.last_activity_description, item.city]
        .some(value => String(value || '').toLowerCase().includes(query))));
    const recordedType = item => item.recorded_task_type || 'Unrecorded';
    const recordedSubtype = item => item.recorded_task_subtype || 'Unspecified';
    const recordedOutcome = item => item.recorded_task_outcome || 'Unspecified';
    const matchesType = item => !moduleState.recordedTaskType || recordedType(item) === moduleState.recordedTaskType;
    const matchesSubtype = item => !moduleState.recordedTaskSubtype || recordedSubtype(item) === moduleState.recordedTaskSubtype;
    const matchesOutcome = item => !moduleState.recordedTaskOutcome || recordedOutcome(item) === moduleState.recordedTaskOutcome;
    const matchesDate = item => dateMatches(item) && (!moduleState.selectedDate || item.due_date === moduleState.selectedDate);
    const summaryRows = contextualRows.filter(item => matchesType(item) && matchesSubtype(item) && matchesOutcome(item));
    const filtered = summaryRows.filter(matchesDate);
    const facetRows = contextualRows.filter(matchesDate);
    const counts = (rows, keyFor) => rows.reduce((map,item) => {
      const key = keyFor(item);
      map[key] = (map[key] || 0) + 1;
      return map;
    }, {});
    const hasDependent = moduleState.recordedTaskType && moduleState.recordedTaskType !== 'Unrecorded';
    const recordedTasks = {
      total: facetRows.length,
      types: counts(facetRows, recordedType),
      subtypes: hasDependent ? counts(facetRows.filter(matchesType), recordedSubtype) : {},
      outcomes: hasDependent ? counts(facetRows.filter(item => matchesType(item) && matchesSubtype(item)), recordedOutcome) : {}
    };
    const direction = moduleState.sortDirection === 'desc' ? -1 : 1;
    const statusOrder = { Overdue: 0, Pending: 1, Contacted: 2, Rescheduled: 3, Missed: 4, Completed: 5, Cancelled: 6 };
    const comparable = item => {
      if (moduleState.sortKey === 'lastActivityDate') return Date.parse(item.last_activity_at || item.updated_at || '') || 0;
      if (moduleState.sortKey === 'status') return statusOrder[item.status] ?? 99;
      if (moduleState.sortKey === 'assignedAgent') return String(item.agent || item.assigned_agent || '').toLowerCase();
      if (moduleState.sortKey === 'name') return String(item.customer || item.customer_name || '').toLowerCase();
      return `${item.due_date || ''} ${item.due_time || ''}`;
    };
    const sorted = [...filtered].sort((left, right) => {
      const leftValue = comparable(left);
      const rightValue = comparable(right);
      if (leftValue < rightValue) return -1 * direction;
      if (leftValue > rightValue) return direction;
      return String(left.id || '').localeCompare(String(right.id || '')) * direction;
    });
    const page = Math.max(1, Number(moduleState.pagination?.page) || 1);
    const pageSize = Math.max(1, Number(moduleState.pagination?.pageSize) || 25);
    const total = sorted.length;
    const totalPages = Math.ceil(total / pageSize);
    const facets = {
      agents: facet(allRows, item => item.assigned_agent_id, item => item.agent || item.assigned_agent || item.assigned_agent_id),
      cities: facet(allRows, item => item.city),
      clientTypes: facet(allRows, item => item.client_type),
      priorities: facet(allRows, item => item.priority),
      leadStatuses: facet(allRows, item => item.lead_status),
      statuses: facet(allRows, item => item.status),
      taskGroups: facet(allRows, canonicalTaskType), recordedTasks
    };
    state.followups = {
      ...state.followups,
      loading: false,
      error: '',
      appliedTemperature: moduleState.temperature || '',
      appliedWorkflowStatus: moduleState.workflowStatus || '',
      appliedRecordedTaskType: moduleState.recordedTaskType || '',
      appliedRecordedTaskSubtype: moduleState.recordedTaskSubtype || '',
      appliedRecordedTaskOutcome: moduleState.recordedTaskOutcome || '',
      appliedRecordedFacetIdentity: window.AureumFollowUpRecordedFacetIdentity(moduleState),
      appliedSearch: query,
      items: sorted.slice((page - 1) * pageSize, page * pageSize),
      meta: {
        page,
        pageSize,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1 && totalPages > 0,
        summary: {
          all: summaryRows.length,
          overdue: summaryRows.filter(item => item.status === 'Overdue').length,
          today: summaryRows.filter(item => item.due_date === today).length,
          tomorrow: summaryRows.filter(item => item.due_date === tomorrow && !['Completed', 'Cancelled'].includes(item.status)).length
        },
        facets,
        filters: {
          cities: facets.cities.map(item => item.value),
          clientTypes: facets.clientTypes.map(item => item.value)
        }
      }
    };
    return state.followups;
  };
  context.loadFollowups = mockLoadFollowups;
  mockLoadFollowups();
  const taskForm = (id, values, valid = true, evidenceFile = null) => {
    const evidenceInput = { files: evidenceFile ? [evidenceFile] : [], focus() { this.focused = true; } };
    const fields = {
      '[data-followup-task-fields]': { dataset: {
        followupMode: id === 'followup-module-recent-form' ? 'recent' : 'next',
        followupSimplifiedNext: id === 'followup-module-reschedule-form' ? 'true' : 'false'
      } },
      '[data-followup-task-type]': { value: values.task_type || '' },
      '[data-followup-task-action]': { value: values.task_action || values.task_type || '' },
      '[data-followup-task-subtype]': { value: values.task_subtype || '' },
      '[data-followup-task-channel]': { value: values.task_channel || '' },
      '[data-followup-task-outcome]': { value: values.task_outcome || '' },
      '[data-followup-generated-next-note]': id === 'followup-module-reschedule-form' ? { value: values.note || '' } : null,
      '[data-followup-evidence-input]': evidenceInput
    };
    fields['[data-followup-task-fields]'].querySelectorAll = () => [];
    fields['[data-followup-task-fields]'].querySelector = selector => fields[selector] || null;
    return {
      id,
      values,
      dataset: {},
      matches: selector => selector.includes(`#${id}`),
      reportValidity: () => valid,
      querySelector: selector => fields[selector] || null,
      closest: selector => selector === '[data-followup-drawer-screen="task"]'
        ? { querySelector: candidate => candidate === '[data-followup-next-panel]' ? nextPanel : null }
        : null
    };
  };
  const configureTaskCentre = (recentValues, nextValues, { recentValid = true, nextValid = true, evidenceFile = null } = {}) => {
    nextPanel = {
      hidden: false,
      fields: [
        { disabled: false, matches: () => false, closest: () => null },
        { disabled: false, matches: () => true, closest: () => null }
      ],
      querySelectorAll() { return this.fields; }
    };
    recentTaskForm = taskForm('followup-module-recent-form', recentValues, recentValid, evidenceFile);
    nextTaskForm = taskForm('followup-module-reschedule-form', nextValues, nextValid);
    taskCentreSaveButton = {
      dataset: {}, disabled: false, textContent: 'Save', attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; }
    };
    statusRegion.textContent = '';
    statusRegion.hidden = true;
    statusRegion.dataset = {};
    return taskCentreSaveButton;
  };
  const configureCreateForm = (values, { valid = true } = {}) => {
    createTaskForm = taskForm('followup-module-create-form', values, valid);
    createTaskForm.requestSubmit = () => {
      for (const listener of listeners.submit || []) listener({ target: createTaskForm, preventDefault() {} });
    };
    return createTaskForm;
  };
  const clickTaskCentreSave = () => {
    const target = { closest: selector => selector === '[data-followup-module-save-task-centre]' ? taskCentreSaveButton : null };
    for (const listener of listeners.click) listener({ preventDefault() {}, target });
    return taskCentreSaveButton;
  };
  return {
    state, requests, leadRefreshes, opened, copied, toasts, window, document, statusRegion, workflowStatusControl,
    setLeadTasks(rows, error = null) { leadTaskRows = rows; leadTaskError = error; },
    setCustomerTasks(rows, error = null) { customerTaskRows = rows; customerTaskError = error; },
    setFollowupServerRows(rows) { authorizedItems.splice(0, authorizedItems.length, ...rows); },
    get renderCount() { return renderCount; },
    render: window.AureumFollowUpRuntime.render,
    load: mockLoadFollowups,
    drawer: window.renderFollowupDrawer,
    canAutoRefresh: window.AureumFollowUpRuntime.canAutoRefresh,
    clickMenu(id) {
      const menu = {};
      const row = { dataset: { followupModuleOpen: id } };
      for (const listener of listeners.click) listener({ target: { closest: selector => selector === '.followup-action-menu' ? menu : selector === '[data-followup-module-open]' ? row : null } });
    },
    clickCreate() {
      for (const listener of listeners.click) listener({ target: { closest: selector => selector === '[data-followup-module-create]' ? {} : null } });
    },
    clickAction(action, id) {
      const button = { dataset: { followupModuleAction: action, followupId: id } };
      const row = { dataset: { followupModuleOpen: id } };
      for (const listener of listeners.click) listener({ preventDefault() {}, target: { closest: selector => selector === '[data-followup-module-action]' ? button : selector === '[data-followup-module-open]' ? row : null } });
    },
    changeSort(key) {
      const select = { value: key, matches: selector => selector === '[data-followup-module-sort]' };
      for (const listener of listeners.change) listener({ target: select });
    },
    changeWorkflowStatus(value) {
      const select = { value, matches: selector => selector === '[data-followup-module-workflow-status]' };
      for (const listener of listeners.change) listener({ target: select });
    },
    toggleAdditionalFilters() {
      const button = { dataset: { followupModuleAdditionalFiltersToggle: '' } };
      for (const listener of listeners.click) listener({ preventDefault() {}, target: { closest: selector => selector === '[data-followup-module-additional-filters-toggle]' ? button : null } });
    },
    clickRecordedTask(level, value) {
      const key = 'followupModuleRecordedTask' + level[0].toUpperCase() + level.slice(1);
      const button = { dataset: { [key]: value } };
      for (const listener of listeners.click) listener({ preventDefault() {}, target: { closest: selector => selector === `[data-followup-module-recorded-task-${level}]` ? button : null } });
    },
    changeAgent(value) {
      const select = { value, matches: selector => selector === '[data-followup-module-agent]' };
      for (const listener of listeners.change) listener({ target: select });
    },
    clickTemperature(value) {
      const button = { dataset: { followupModuleTemperatureChip: value } };
      for (const listener of listeners.click) listener({ preventDefault() {}, target: { closest: selector => selector === '[data-followup-module-temperature-chip]' ? button : null } });
    },
    clearFollowupFilters() {
      for (const listener of listeners.click) listener({ preventDefault() {}, target: { closest: selector => selector === '[data-followup-module-clear]' ? {} : null } });
    },
    toggleSortDirection() {
      const button = { dataset: { followupModuleSortDirection: '' } };
      for (const listener of listeners.click) listener({ preventDefault() {}, target: { closest: selector => selector === '[data-followup-module-sort-direction]' ? button : null } });
    },
    clickDrawerView(view) {
      const button = { dataset: { followupModuleDrawerView: view } };
      for (const listener of listeners.click) listener({ preventDefault() {}, target: { closest: selector => selector === '[data-followup-module-drawer-view]' ? button : null } });
    },
    clickHistoryTask(task) {
      const button = { dataset: { followupHistoryTask: task } };
      for (const listener of listeners.click) listener({ target: { closest: selector => selector === '[data-followup-history-task]' ? button : null } });
    },
    clickAddTask(id) {
      const button = { dataset: { followupModuleAddTask: id } };
      const row = { dataset: { followupModuleOpen: id } };
      for (const listener of listeners.click) listener({ preventDefault() {}, stopPropagation() {}, target: { closest: selector => selector === '[data-followup-module-add-task]' ? button : selector === '[data-followup-module-open]' ? row : null } });
    },
    clickHubAction(action) {
      const button = { dataset: { followupHubAction: action } };
      for (const listener of listeners.click) listener({ preventDefault() {}, target: { closest: selector => selector === '[data-followup-hub-action]' ? button : null } });
    },
    async clickCopy(phone) {
      await window.AureumContactPrivacy.copyText(phone);
    },
    clickPhoneReveal(phone) {
      const phoneText = { textContent: '' };
      const button = {
        dataset: {},
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; }
      };
      const root = {
        dataset: { contactPhone: window.AureumContactPrivacy.normalize(phone), contactPhoneLabel: 'phone number', contactPhoneRevealed: 'false' },
        querySelector: selector => selector === '[data-contact-phone-display]' ? phoneText : selector === '[data-contact-phone-reveal]' ? button : null
      };
      window.AureumContactPrivacy.setRevealed(root, true);
      return { button, phoneText, root };
    },
    clickTemplate(channel, initial = {}) {
      const typeSelect = { value: initial.taskType || 'Call' };
      const actionInput = { value: initial.taskAction || initial.taskType || 'Call' };
      const subtypeSelect = { value: initial.taskSubtype || 'Connected' };
      const channelSelect = { value: initial.taskChannel || '' };
      const outcomeSelect = { value: initial.taskOutcome || 'Connected' };
      const legacyTypeInput = { value: initial.type || 'Call' };
      const legacyFollowUpTypeInput = { value: initial.followUpType || 'Call' };
      const messageTemplates = { hidden: true };
      const textarea = { value: '', dataset: {}, focus() { this.focused = true; } };
      const fields = {
        '[data-followup-task-type]': typeSelect,
        '[data-followup-task-action]': actionInput,
        '[data-followup-task-subtype]': subtypeSelect,
        '[data-followup-task-channel]': channelSelect,
        '[data-followup-task-outcome]': outcomeSelect,
        '[data-followup-legacy-type]': legacyTypeInput,
        '[data-followup-legacy-follow-up-type]': legacyFollowUpTypeInput,
        '[data-followup-message-templates]': messageTemplates,
        'textarea[name="note"]': textarea
      };
      const root = { dataset: { followupMode: 'recent' }, querySelector: selector => fields[selector] || null, querySelectorAll: () => [] };
      const form = { querySelector: selector => selector === '[data-followup-task-fields]' ? root : fields[selector] || null };
      const button = {
        dataset: { followupNoteTemplate: channel, template: window.AureumFollowUpConstants.noteTemplates[channel] },
        closest: selector => selector === 'form' ? form : selector === '[data-followup-note-template]' ? button : null
      };
      for (const listener of listeners.click) listener({ target: button });
      return { typeSelect, subtypeSelect, channelSelect, messageTemplates, outcomeSelect, legacyTypeInput, legacyFollowUpTypeInput, textarea };
    },
    async submit(id, values) {
      const button = { disabled: false };
      const fields = {
        '[data-followup-task-fields]': { dataset: { followupMode: id === 'followup-module-recent-form' ? 'recent' : 'next' } },
        '[data-followup-task-type]': { value: values.task_type || '' },
        '[data-followup-task-action]': { value: values.task_action || values.task_type || '' },
        '[data-followup-task-subtype]': { value: values.task_subtype || '' },
        '[data-followup-task-channel]': { value: values.task_channel || '' },
        '[data-followup-task-outcome]': { value: values.task_outcome || '' }
      };
      const form = { id, values, dataset: {}, querySelector: selector => selector === 'button[type=submit]' ? button : fields[selector] || null };
      await Promise.all(listeners.submit.map(listener => listener({ target: form, preventDefault() {} })));
      return button;
    },
    configureTaskCentre,
    configureCreateForm,
    get recentTaskForm() { return recentTaskForm; },
    get nextTaskForm() { return nextTaskForm; },
    get nextPanel() { return nextPanel; },
    clickRecentTaskType(type) {
      const button = { dataset: { followupWorkflowType: type } };
      button.closest = selector => selector === '[data-followup-workflow-type]' ? button
        : selector === 'form' ? recentTaskForm : null;
      for (const listener of listeners.click) listener({ target: button });
    },
    get discardPrompt() { return discardPrompt; },
    get discardContinueButton() { return discardContinueButton; },
    clickTaskCentreSave,
    async flushTaskCentreSave() { await new Promise(resolve => setImmediate(resolve)); },
    deferRequests() {
      let release;
      const promise = new Promise(resolve => { release = resolve; });
      deferredRequest = { promise, release };
    },
    releaseRequests() {
      deferredRequest?.release();
      deferredRequest = null;
    },
    failRequest(message, endpoint = '') {
      requestFailure = { endpoint, error: message instanceof Error ? message : new Error(message) };
    },
    clickClose() {
      const button = { focused: false, focus() { this.focused = true; }, closest: selector => selector === '[data-followup-module-close]' ? button : null };
      document.activeElement = button;
      for (const listener of listeners.click) listener({ preventDefault() {}, target: button });
      return button;
    },
    clickDiscardAction(action) {
      const button = { dataset: { followupDiscardAction: action }, closest: selector => selector === '[data-followup-discard-action]' ? button : null };
      for (const listener of listeners.click) listener({ preventDefault() {}, target: button });
    },
    pressEscape() {
      const target = { closest: () => null, matches: () => false };
      for (const listener of listeners.keydown || []) listener({ key: 'Escape', target, preventDefault() {}, stopImmediatePropagation() {} });
    },
    clickMonth(direction) {
      const button = { dataset: { followupModuleMonth: direction } };
      for (const listener of listeners.click) listener({ target: { closest: selector => selector === '[data-followup-module-month]' ? button : null } });
    },
    search(value, start, end, direction) {
      const input = { value, focused: true, selection: [start, end, direction], selectionStart: start, selectionEnd: end, selectionDirection: direction,
        focus() { this.focused = true; },
        setSelectionRange(from, to, dir) { this.selection = [from, to, dir]; },
        matches: selector => selector === '[data-followup-module-search]' };
      searchInput = input;
      for (const listener of listeners.input) listener({ target: input });
      mockLoadFollowups();
      return searchInput;
    }
  };
}

const reminder = (id, due_date) => ({
  id,
  customer: id,
  phone: '0300-1234567',
  type: 'Call',
  follow_up_type: 'Call',
  agent: 'Adnan Agent',
  assigned_agent: 'Adnan Agent',
  status: 'Pending',
  notes: 'Customer asked for a call back.',
  last_activity_description: 'Customer asked for a call back.',
  last_activity_at: '2026-10-18T08:00:00Z',
  due_date,
  due_time: '10:00'
});

test('Tomorrow shows the scheduled next Pakistan date, including month and year rollover', () => {
  for (const [now, today, tomorrow] of [
    ['2026-10-19T12:00:00Z', '2026-10-19', '2026-10-20'],
    ['2026-10-31T20:00:00Z', '2026-11-01', '2026-11-02'],
    ['2026-12-31T12:00:00Z', '2026-12-31', '2027-01-01']
  ]) {
    const app = screen(now, [reminder('due-today', today), reminder('due-tomorrow', tomorrow)]);
    app.state.followupModule.date = 'tomorrow';
    app.load();
    const html = app.render();
    assert.match(html, /Open tasks for due-tomorrow/);
    assert.doesNotMatch(html, /Open tasks for due-today/);
  }
});

test('last activity date and description agree without hiding genuine activity or changing due-date order', () => {
  const timestamp = '2026-10-18T08:00:00Z';
  const noEvent = {
    ...reminder('No Event', '2026-10-20'),
    id: 'no-event',
    notes: 'Plan a future call',
    last_activity_description: 'Plan a future call',
    last_activity_at: timestamp,
    updated_at: timestamp
  };
  const actual = {
    ...reminder('Actual Event', '2026-10-21'),
    id: 'actual-event',
    last_activity_description: 'Customer asked for a call back.',
    last_activity_at: timestamp,
    last_activity_type: 'Call',
    last_activity_by: 'Previous Agent',
    updated_at: '2026-10-19T08:00:00Z'
  };
  const app = screen(undefined, [noEvent, actual]);
  app.load();
  const html = app.render();
  const row = id => [...html.matchAll(/<tr\b[^>]*data-followup-module-open="([^"]+)"[^>]*>[\s\S]*?<\/tr>/g)].find(match => match[1] === id)?.[0] || '';
  assert.match(row('no-event'), /data-label="Last Activity Date">-<\/td>/);
  assert.match(row('no-event'), /data-label="Last Activity"><span[^>]*>No activity yet<\/span>/);
  assert.doesNotMatch(row('no-event'), /<time|Plan a future call/);
  assert.match(row('actual-event'), /data-label="Last Activity Date"><time datetime="2026-10-18T08:00:00\.000Z"/);
  assert.match(row('actual-event'), /Customer asked for a call back\./);
  assert.ok(html.indexOf('data-followup-module-open="no-event"') < html.indexOf('data-followup-module-open="actual-event"'));
});

test('search keeps keyboard focus and selection while filtering customer rows', () => {
  const app = screen(undefined, [reminder('Ahmed Khan', '2026-10-20'), reminder('Sara Malik', '2026-10-20')]);
  const input = app.search('Ahmed', 2, 4, 'backward');
  assert.equal(input.focused, true);
  assert.deepEqual(input.selection, [2, 4, 'backward']);
  assert.match(app.render(), /Open tasks for Ahmed Khan/);
  assert.doesNotMatch(app.render(), /Open tasks for Sara Malik/);
});

test('approved follow-up table exposes the final columns, masked number actions and task hub without retired controls', async () => {
  const app = screen(undefined, [
    { ...reminder('Zulu Customer', '2026-10-20'), id: 'zulu', phone: '0300-1234567' },
    { ...reminder('Alpha Customer', '2026-10-21'), id: 'alpha', phone: '0311-7654321' }
  ]);
  let html = app.render();
  const headings = [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)]
    .map(match => match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
  assert.deepEqual(headings, ['Name', 'Number', 'Recent Task', 'Last Activity Date', 'Schedule Status', 'Last Activity', 'Assigned Agent', 'Add New Task']);
  assert.match(html, /<table class="followup-approved-table" aria-label="Follow-up schedule">/);
  assert.equal((html.match(/<th scope="col">/g) || []).length, 8);
  assert.match(html, /data-followup-module-search aria-label="Search follow-ups"/);

  assert.doesNotMatch(html, /data-followup-module-sort/);
  assert.doesNotMatch(html, /data-followup-module-sort-direction/);
  assert.doesNotMatch(html, />Sort by\s*</);
  assert.doesNotMatch(html, /followup-filter-more/);
  assert.doesNotMatch(html, />More filters</);

  const phoneCell = html.match(/<td\b[^>]*data-followup-phone[^>]*>[\s\S]*?<\/td>/)?.[0];
  assert.ok(phoneCell, 'Number cell must expose a stable accessibility contract');
  assert.match(phoneCell, /data-contact-phone-private/);
  assert.match(phoneCell, /class="[^"]*contact-private-reveal/);
  assert.match(phoneCell, /data-contact-phone-copy/);
  assert.match(phoneCell, /data-contact-phone="03001234567"/);
  assert.doesNotMatch(phoneCell, /title="0300-1234567"|aria-label="[^"]*0300-1234567/);
  const maskedText = phoneCell.match(/data-contact-phone-display[^>]*>([^<]+)</)?.[1];
  assert.ok(maskedText && maskedText !== '0300-1234567', 'full phone must not be visible in the table');
  assert.match(html, /data-followup-module-add-task="alpha"/);
  assert.match(html, /aria-label="Open task actions for Alpha Customer"/);
  assert.match(html, /title="Add Task or view Task History"/);
  assert.match(html, /class="btn btn-secondary btn-sm followup-add-task"[^>]*><span aria-hidden="true">\+<\/span>/);
  await app.clickCopy('0300-1234567');
  assert.deepEqual(app.copied, ['03001234567']);

  app.state.followupDetail = { data: reminder('Alpha Customer', '2026-10-21') };
  app.clickAddTask('alpha');
  assert.deepEqual(app.opened, ['alpha']);
  assert.equal(app.state.followupModule.drawerView, 'hub');
});

test('follow-up rows render, reveal and copy every distinct contact number independently', async () => {
  const app = screen(undefined, [{
    ...reminder('Multi Number Customer', '2026-10-20'),
    phone: '0300-1234567',
    whatsapp_number: '+923117654321',
    phone_numbers: [
      { number: '+923001234567', label: 'Primary', is_primary: true },
      { e164: '+971501234567', label: 'UAE office' },
      { phone_number: '+923117654321', label: 'WhatsApp', is_whatsapp: true }
    ]
  }]);
  const html = app.render();
  const phoneCell = html.match(/<td\b[^>]*data-followup-phone[^>]*>[\s\S]*?<\/td>/)?.[0] || '';

  assert.equal((phoneCell.match(/data-followup-phone-entry=/g) || []).length, 3);
  assert.equal((phoneCell.match(/data-contact-phone-reveal aria-pressed/g) || []).length, 3);
  assert.equal((phoneCell.match(/data-contact-phone-copy/g) || []).length, 3);
  assert.match(phoneCell, /UAE office/);
  assert.match(phoneCell, /WhatsApp/);
  assert.doesNotMatch(phoneCell, />\+971501234567</, 'full numbers stay masked until explicitly revealed');

  await app.clickCopy('+971501234567');
  await app.clickCopy('+923117654321');
  assert.deepEqual(app.copied, ['+971501234567', '+923117654321']);

  const reveal = app.clickPhoneReveal('+971501234567');
  assert.equal(reveal.phoneText.textContent, '+971501234567');
  assert.equal(reveal.root.dataset.contactPhoneRevealed, 'true');
  assert.equal(reveal.button.attributes['aria-pressed'], 'true');
});

test('row plus opens Add Task, Task History, and Lead Source without splitting the atomic Task Centre', () => {
  const app = screen();
  const item = {
    ...reminder('action-hub-customer', '2026-10-20'),
    customer_id: 'customer', task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested'
  };
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
  app.clickAddTask(item.id);

  let html = app.drawer();
  assert.match(html, /data-followup-drawer-screen="hub"/);
  assert.equal((html.match(/data-followup-hub-action=/g) || []).length, 3);
  for (const [action, label] of [['add', 'Add Task'], ['review', 'Task History'], ['source', 'Lead Source']]) {
    assert.match(html, new RegExp(`data-followup-hub-action="${action}"[\\s\\S]*?<strong>${label}<\\/strong>`));
  }
  assert.doesNotMatch(html, /data-followup-hub-action="recent"/);
  assert.doesNotMatch(html, /id="followup-module-recent-form"|id="followup-module-reschedule-form"|data-followup-module-save-task-centre/);

  app.clickHubAction('add');
  html = app.drawer();
  assert.equal(app.state.followupModule.drawerView, 'task');
  assert.equal(app.state.followupModule.taskAnchor, 'next');
  assert.match(html, /followup-task-panel is-next is-targeted/);
  assert.equal((html.match(/data-followup-module-save-task-centre/g) || []).length, 1);
  assert.ok(html.indexOf('Recent Task') < html.indexOf('Next Task'));

  app.clickHubAction('review');
  html = app.drawer();
  assert.equal(app.state.followupModule.drawerView, 'history');
  assert.match(html, /Task history/);
  assert.doesNotMatch(html, /id="followup-module-recent-form"|id="followup-module-reschedule-form"|<textarea/i);

  app.clickHubAction('source');
  html = app.drawer();
  assert.equal(app.state.followupModule.drawerView, 'source');
  assert.match(html, /Lead source/);
  assert.doesNotMatch(html, /id="followup-module-recent-form"|id="followup-module-reschedule-form"|data-followup-module-save-task-centre/);
});

test('Task History cannot replace a dirty Add Task form', () => {
  const app = screen();
  const item = {
    ...reminder('draft-preservation-customer', '2026-10-20'),
    customer_id: 'customer', task_type: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done'
  };
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
  app.clickAddTask(item.id);
  app.clickHubAction('add');
  app.configureTaskCentre(
    { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done', note: 'Unsaved field value' },
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Follow-up', task_outcome: 'Follow-up' },
    { evidenceFile: { name: 'unsaved-meeting.jpg', type: 'image/jpeg', size: 1024 } }
  );
  const recentForm = app.recentTaskForm;
  const evidence = recentForm.querySelector('[data-followup-evidence-input]').files[0];
  const renderCount = app.renderCount;

  app.clickHubAction('review');

  assert.equal(app.renderCount, renderCount, 'Task History must not replace a dirty Add Task form');
  assert.equal(app.state.followupModule.drawerView, 'task');
  assert.equal(app.recentTaskForm, recentForm);
  assert.equal(app.recentTaskForm.values.note, 'Unsaved field value');
  assert.equal(app.recentTaskForm.querySelector('[data-followup-evidence-input]').files[0], evidence);
  assert.match(app.statusRegion.textContent, /Save or cancel changes first/i);
});

test('direct Task Centre opens with Add Task selected', () => {
  const app = screen();
  const item = { ...reminder('direct-task-customer', '2026-10-20'), customer_id: 'customer' };
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };

  app.clickAction('reschedule', item.id);

  const html = app.drawer();
  assert.equal(app.state.followupModule.drawerView, 'task');
  assert.equal(app.state.followupModule.taskAnchor, 'next');
  assert.match(html, /data-followup-hub-action="add"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-followup-hub-action="add"/);
  assert.match(html, /followup-task-panel is-next is-targeted/);
  assert.doesNotMatch(html, /data-followup-hub-action="recent"/);
});

test('Follow-up drawer keeps the customer phone masked in its header', () => {
  const app = screen();
  const item = { ...reminder('masked-drawer-customer', '2026-10-20'), customer_id: 'customer', phone: '+92 300 1234567' };
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';

  const html = app.drawer();

  assert.doesNotMatch(html, /\+92 300 1234567/);
  assert.match(html, /4567/);
});

test('closed follow-up action hub keeps Add Task visible but disabled', () => {
  const app = screen();
  const item = { ...reminder('closed-action-hub', '2026-10-20'), lifecycle_status: 'Completed', status: 'Completed', completed_at: '2026-10-20T10:00:00Z' };
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
  app.clickAddTask(item.id);
  const html = app.drawer();
  assert.match(html, /data-followup-hub-action="add" disabled aria-disabled="true"/);
  assert.match(html, /data-followup-hub-action="review"/);
  assert.doesNotMatch(html, /data-followup-hub-action="recent"/);
  assert.doesNotMatch(html, /data-followup-module-save-task-centre/);
});

test('international number masks preserve the complete E.164 calling code', () => {
  const app = screen(undefined, [
    { ...reminder('UAE Customer', '2026-10-20'), phone: '+971501234567' },
    { ...reminder('Pakistan Customer', '2026-10-20'), phone: '+923001234567' }
  ]);
  const html = app.render();
  assert.match(html, /data-contact-phone-display>\+971/);
  assert.match(html, /data-contact-phone-display>\+92/);
});

test('date filters use the final labels and canonical task taxonomy without the retired overdue selector', () => {
  const app = screen();
  const dateLabels = app.window.AureumFollowUpConstants.dateFilters.map(option => option[1]);
  assert.deepEqual(Array.from(dateLabels), ['All dates', 'Today', 'Yesterday', 'Tomorrow', 'Overdue', 'Custom range']);
  assert.ok(!dateLabels.some(label => /Today.*Pending/i.test(label)), 'Today Pending must stay removed');
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.taskTypes, type => type.label), ['Call', 'Meeting', 'Message', 'Closed Won']);
  assert.ok(app.window.AureumFollowUpConstants.taskTypes.every(type => type.legacyValues.length), 'each canonical task must map to existing API values');
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.taskTypes.find(type => type.label === 'Call').subtypes), ['Answered', 'Not answered']);
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.taskTypes.find(type => type.label === 'Call').outcomes), ['Connected', 'Interested', 'Needs more details', 'Requested site visit', 'Asked to call later', 'Payment-plan discussion', 'Not Interested', 'Not Answered', 'No answer', 'Busy', 'Wrong Number', 'Phone switched off', 'Call rejected']);
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.meetingRecentSubtypes), ['Company', 'Outside', 'Video Meeting']);
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.meetingNextSubtypes), ['Arrange Meeting', 'Meet Client', 'Follow-up', 'Not Interested Client']);
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.temperatures), ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold']);
  assert.deepEqual(Object.keys(app.window.AureumFollowUpConstants.noteTemplates), ['WhatsApp', 'SMS', 'Email', 'Catalogue']);
  assert.ok(Object.values(app.window.AureumFollowUpConstants.noteTemplates).every(template => template.includes('Sales Remarks:')));

  app.state.followupModule.date = 'overdue';
  const html = app.render();
  assert.doesNotMatch(html, /data-followup-module-overdue-type/);
  assert.doesNotMatch(html, />All overdue</);
  for (const label of ['All statuses', 'Arrange Meeting', 'Meet Client', 'Follow-up']) assert.match(html, new RegExp(`>${label}<`));
  assert.doesNotMatch(html, /data-followup-module-task-type/);
  assert.doesNotMatch(html, /followup-filter-more/);
});

test('follow-up screen uses one compact summary and the grouped Figma filter layout', () => {
  const app = screen();
  const html = app.render();
  assert.match(html, /followup-command-summary/);
  assert.match(html, /Follow-up command center/);
  assert.equal((html.match(/followup-command-summary/g) || []).length, 1);
  assert.doesNotMatch(html, /Salesperson portal(?: follow-up)? report|followup-command-eyebrow/i);
  assert.match(html, /aria-labelledby="followup-command-title"/);
  assert.match(html, /<h2 id="followup-command-title">Follow-up command center<\/h2>/);
  assert.match(html, /Review overdue and upcoming work by date, task, lead temperature, and city\./);
  const hero = html.slice(html.indexOf('followup-command-summary'), html.indexOf('followup-registry-card'));
  assert.equal((hero.match(/data-followup-module-hero-date=/g) || []).length, 4);
  for (const removed of ['followup-summary-stat-needs-action', 'New / No Activity', 'Needs first action']) assert.ok(!hero.includes(removed));
  for (const date of ['all', 'overdue', 'today', 'tomorrow']) assert.match(hero, new RegExp(`data-followup-module-hero-date="${date}"`));
  assert.doesNotMatch(html, /name="followup_date_filter"|data-followup-module-date(?:\s|=|>)/, 'the separate Date Filter dropdown is removed');
  assert.doesNotMatch(html, /<span>Date filter<\/span>/i);
  assert.match(hero, /data-followup-module-clear/);
  assert.ok(html.indexOf('followup-command-summary') < html.indexOf('followup-registry-card'));
  for (const label of ['All follow-ups', 'Overdue', 'Today', 'Tomorrow']) assert.match(html, new RegExp(`>${label}<`));
  const statusFilter = html.match(/<select[^>]*data-followup-module-workflow-status[^>]*>[\s\S]*?<\/select>/)?.[0];
  assert.ok(statusFilter, 'one unified workflow status select is shown');
  assert.equal((html.match(/data-followup-module-workflow-status/g) || []).length, 1);
  assert.deepEqual(Array.from(statusFilter.matchAll(/<option value="([^"]*)"[^>]*>([^<]+)<\/option>/g), match => match.slice(1)), [
    ['', 'All statuses'], ['arrange_meeting', 'Arrange Meeting'], ['meet_client', 'Meet Client'], ['follow_up', 'Follow-up']
  ]);
  assert.doesNotMatch(statusFilter, /Closed Won|Not Interested/);
  assert.doesNotMatch(html, /data-followup-module-recent-task-type|data-followup-module-next-task-type/);
  assert.match(html, /<details[^>]*data-followup-workflow-status-help[^>]*>[\s\S]*?<summary[^>]*aria-label="About workflow status"[^>]*>\?<\/summary>/);
  assert.doesNotMatch(html, /data-followup-module-task-group/);
  assert.doesNotMatch(html, /data-followup-module-status-filter/);
  assert.match(html, /role="group" aria-label="Filter by lead temperature"/);
  assert.deepEqual(Array.from(html.matchAll(/data-followup-module-temperature-chip="([^"]*)" aria-pressed="([^"]+)">([^<]+)<\/button>/g), match => match.slice(1)), [
    ['', 'true', 'All temperatures'], ['very_hot', 'false', 'Very Hot'], ['hot', 'false', 'Hot'],
    ['moderate', 'false', 'Moderate'], ['cold', 'false', 'Cold'], ['very_cold', 'false', 'Very Cold']
  ]);
  assert.doesNotMatch(html, />All clients<|data-followup-module-client-type/);
  assert.doesNotMatch(html, />All lead statuses<|data-followup-module-lead-status/);
  assert.doesNotMatch(html, /data-followup-module-priority|>All priorities</);
  assert.match(html, />All cities</);
  assert.doesNotMatch(html, /followup-filter-more/);
  assert.doesNotMatch(html, />More filters</);
  assert.doesNotMatch(html, /data-followup-module-sort/);
  assert.doesNotMatch(html, /data-followup-module-sort-direction/);
  assert.doesNotMatch(html, /followup-status-tabs/);
  assert.doesNotMatch(html, /followup-performance-card/);
  assert.doesNotMatch(html, /Completion rate/);
  assert.doesNotMatch(html, /data-followup-module-calendar-toggle/);
  assert.doesNotMatch(html, />Calendar view</);
});

test('Follow-ups command center has one accessible title and preserves scoped date cards for every sales role', () => {
  const app = screen();
  app.state.followupModule.date = 'today';
  const roles = {
    SALES_AGENT: 'My follow-up report',
    SALES_MANAGER: 'Manager-level report',
    PROJECT_MANAGER: 'Manager-level report',
    SUPER_ADMIN: 'Admin-level report'
  };
  for (const [role, scope] of Object.entries(roles)) {
    app.state.role = role;
    app.load();
    app.state.followups.meta = { total: 19, summary: { all: 19, overdue: 7, today: 3, tomorrow: 5 } };
    const html = app.render();
    const hero = html.match(/<section class="card followup-command-summary"[^>]*>[\s\S]*?<\/section>/)?.[0];
    assert.ok(hero, `${role} should have the command center`);
    assert.match(hero, /aria-labelledby="followup-command-title"/);
    assert.equal((hero.match(/id="followup-command-title"/g) || []).length, 1);
    assert.match(hero, /<h2 id="followup-command-title">Follow-up command center<\/h2>/);
    assert.doesNotMatch(hero, /Salesperson portal(?: follow-up)? report|followup-command-eyebrow/i);
    assert.match(hero, new RegExp(`<span class="followup-command-scope">${scope}<\\/span>`));
    assert.match(hero, /data-followup-module-clear>Clear filters<\/button>/);
    assert.deepEqual(Array.from(hero.matchAll(/data-followup-module-hero-date="([^"]+)" aria-pressed="([^"]+)"><span>[^<]*<\/span><small>[^<]*<\/small><strong>(\d+)<\/strong>/g), match => match.slice(1)), [
      ['all', 'false', '19'], ['overdue', 'false', '7'], ['today', 'true', '3'], ['tomorrow', 'false', '5']
    ]);
  }
});

test('Follow-ups owner filter is in the same position across roles while personal ownership is locked', () => {
  const app = screen(undefined, [
    { ...reminder('Assigned reminder', '2026-10-20'), assigned_agent_id: 'peer-id', agent: 'Peer agent' }
  ]);
  const ownerMarkup = html => html.match(/<select[^>]*data-followup-module-agent[^>]*>[\s\S]*?<\/select>/)?.[0];
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER']) {
    app.state.role = role;
    app.state.authUser = { id: role, workspace_id: 'workspace-1' };
    const html = app.render();
    const owner = ownerMarkup(html);
    assert.ok(owner, role);
    assert.ok(html.indexOf('data-followup-module-search') < html.indexOf('data-followup-module-agent'));
    assert.ok(html.indexOf('data-followup-module-agent') < html.indexOf('data-followup-module-workflow-status'));
    assert.doesNotMatch(owner, /\bdisabled\b/);
    assert.match(owner, /value="peer-id"[^>]*>Peer agent<\/option>/);
    app.changeAgent('peer-id');
    assert.equal(app.state.followupModule.agentId, 'peer-id');
    assert.match(ownerMarkup(app.render()), /value="peer-id" selected/);
  }
  app.state.role = 'SALES_AGENT';
  app.state.authUser = { id: 'self', workspace_id: 'workspace-1' };
  const personalHTML = app.render();
  const owner = ownerMarkup(personalHTML);
  assert.ok(personalHTML.indexOf('data-followup-module-search') < personalHTML.indexOf('data-followup-module-agent'));
  assert.ok(personalHTML.indexOf('data-followup-module-agent') < personalHTML.indexOf('data-followup-module-workflow-status'));
  assert.match(owner, /\bdisabled\b[^>]*><option value="">My assigned records<\/option>/);
  assert.doesNotMatch(owner, /peer-id|Peer agent|All agents/);
  assert.equal(app.state.followupModule.agentId, '');
  app.state.followupModule.agentId = 'peer-id';
  app.changeAgent('peer-id');
  assert.equal(app.state.followupModule.agentId, '');
  app.render();
  assert.equal(app.state.followupModule.agentId, '');
});

test('unified Status filters current workflow stage without conflating recorded activity, and reset the page', () => {
  const app = screen(undefined, [
    { ...reminder('Recorded call', '2026-10-20'), workflow_status: 'arrange_meeting', recorded_task_type: 'Call', pending_task_type: 'Meeting' },
    { ...reminder('Recorded meeting', '2026-10-20'), workflow_status: 'meet_client', recorded_task_type: 'Meeting', pending_task_type: 'Meeting' },
    { ...reminder('Planned follow-up', '2026-10-20'), workflow_status: 'follow_up', recorded_task_type: 'Call', pending_task_type: 'Meeting' },
    { ...reminder('Planned message only', '2026-10-20'), workflow_status: '', recorded_task_type: '', pending_task_type: 'Message' }
  ]);
  const filters = app.state.followupModule;
  assert.match(app.render(), /Not recorded/);
  assert.match(app.render(), /Arrange Meeting/);
  assert.match(app.render(), /Last recorded: Call/);
  for (const stage of ['arrange_meeting', 'meet_client', 'follow_up']) {
    filters.pagination.page = 2;
    app.changeWorkflowStatus(stage);
    assert.equal(filters.workflowStatus, stage);
    assert.equal(filters.pagination.page, 1);
    assert.equal(app.state.followups.meta.total, 1);
    assert.equal(app.state.followups.items[0].workflow_status, stage);
  }
  app.changeWorkflowStatus('closed_won');
  assert.equal(filters.workflowStatus, 'follow_up', 'terminal workflow stage must not be accepted');
  assert.equal(app.requests.length, 0, 'filter selections do not invoke task mutations');
  app.clearFollowupFilters();
  assert.equal(filters.workflowStatus, '');
  assert.equal(app.state.followups.meta.total, 4);
});

test('Follow-up temperature chips use saved lead temperature independently from priority and status', () => {
  const app = screen(undefined, [
    { ...reminder('Very Hot prospect', '2026-10-20'), lead_temperature: 'very_hot', priority: 'Low', recorded_task_type: 'Call', pending_task_type: 'Message' },
    { ...reminder('Hot prospect', '2026-10-20'), lead_temperature: 'hot', priority: 'Low', recorded_task_type: 'Call', pending_task_type: 'Call' },
    { ...reminder('Moderate prospect', '2026-10-20'), lead_temperature: 'moderate', priority: 'High', recorded_task_type: 'Meeting', pending_task_type: 'Meeting', workflow_status: 'meet_client' },
    { ...reminder('Cold prospect', '2026-10-20'), lead_temperature: 'cold', priority: 'High', recorded_task_type: 'Call', pending_task_type: 'Message' },
    { ...reminder('Very Cold prospect', '2026-10-20'), lead_temperature: 'very_cold', priority: 'High', recorded_task_type: 'Call', pending_task_type: 'Message' },
    { ...reminder('Legacy priority only', '2026-10-20'), priority: 'High', lead_status: 'Hot', recorded_task_type: 'Call', pending_task_type: 'Message' }
  ]);
  const filters = app.state.followupModule;
  const options = ['very_hot', 'hot', 'moderate', 'cold', 'very_cold'];
  for (const temperature of options) {
    filters.pagination.page = 2;
    app.clickTemperature(temperature);
    assert.equal(filters.temperature, temperature);
    assert.equal(filters.pagination.page, 1);
    assert.equal(app.state.followups.meta.total, 1);
    assert.equal(app.state.followups.items[0].lead_temperature, temperature);
    assert.equal(app.state.followups.meta.summary.all, 1);
    const html = app.render();
    assert.match(html, new RegExp(`data-followup-module-temperature-chip="${temperature}" aria-pressed="true"`));
    assert.equal(Array.from(html.matchAll(/data-followup-module-temperature-chip="[^"]*" aria-pressed="true"/g)).length, 1);
    assert.match(html, /<th scope="col">Schedule Status<\/th>/, 'table keeps its distinct lifecycle status column');
  }
  app.clickTemperature('high');
  assert.equal(filters.temperature, 'very_cold', 'invalid legacy priority is not a chip option');
  app.changeWorkflowStatus('meet_client');
  assert.equal(app.state.followups.meta.total, 0);
  app.clickTemperature('moderate');
  assert.equal(filters.workflowStatus, 'meet_client');
  assert.equal(app.state.followups.meta.total, 1);
  app.clickTemperature('');
  assert.equal(filters.workflowStatus, 'meet_client');
  assert.equal(app.state.followups.meta.total, 1);
  app.clickTemperature('moderate');
  app.clearFollowupFilters();
  assert.equal(filters.workflowStatus, '');
  assert.equal(filters.temperature, '');
  assert.equal(app.state.followups.meta.total, 6);
  assert.match(app.render(), /data-followup-module-temperature-chip="" aria-pressed="true"/);
});

test('temperature changes never show mismatched rows or counts during refresh or errors, including empty results', () => {
  const app = screen(undefined, [{ ...reminder('Previous prospect', '2026-10-20'), lead_temperature: 'hot' }]);
  app.state.followupModule.temperature = 'cold';
  app.state.followups.loading = true;
  let html = app.render();
  assert.match(html, /Applying lead temperature filter/);
  assert.match(html, /data-followup-module-temperature-chip="cold" aria-pressed="true"/);
  assert.doesNotMatch(html, /Open tasks for Previous prospect/);
  assert.match(html, /data-followup-module-hero-date="all"[^>]*><span>All follow-ups<\/span><small>Current view<\/small><strong>—<\/strong>/);
  assert.match(html, /class="card table-card followup-registry-card" aria-busy="true"/);
  app.state.followups.loading = false;
  app.state.followups.error = 'Request failed';
  html = app.render();
  assert.match(html, /Unable to apply the selected lead temperature/);
  assert.match(html, /data-followup-module-reload>Retry/);
  assert.doesNotMatch(html, /Open tasks for Previous prospect/);
  app.clickTemperature('very_cold');
  assert.equal(app.state.followups.meta.total, 0);
  assert.match(app.render(), /No follow-ups match the selected lead temperature/);
  app.state.followupModule.temperature = 'hot';
  app.state.followups.loading = true;
  html = app.render();
  assert.match(html, /Applying lead temperature filter/);
  assert.match(html, /data-followup-module-temperature-chip="hot" aria-pressed="true"/);
  app.load();
  assert.match(app.render(), /Open tasks for Previous prospect/);
});

test('workflow status changes hide stale rows/counts during refresh and failure, and recover with the current result', () => {
  const app = screen(undefined, [{ ...reminder('Old stage prospect', '2026-10-20'), workflow_status: 'arrange_meeting', recorded_task_type: 'Call' }]);
  app.state.followupModule.workflowStatus = 'meet_client';
  app.state.followups.loading = true;
  let html = app.render();
  assert.match(html, /Refreshing workflow status/);
  assert.doesNotMatch(html, /Open tasks for Old stage prospect/);
  assert.match(html, /data-followup-module-hero-date="all"[^>]*><span>All follow-ups<\/span><small>Current view<\/small><strong>[-\u2014]<\/strong>/);
  app.state.followups.loading = false;
  app.state.followups.error = 'Status request failed';
  html = app.render();
  assert.match(html, /Unable to refresh workflow status/);
  assert.match(html, /data-followup-module-reload>Retry/);
  assert.doesNotMatch(html, /Showing results last updated/, 'do not claim old results are displayed when they are hidden');
  assert.doesNotMatch(html, /Open tasks for Old stage prospect/);
  app.load();
  assert.equal(app.state.followups.meta.total, 0);
  assert.match(app.render(), /No follow-ups match the selected workflow status/);
  app.changeWorkflowStatus('arrange_meeting');
  assert.match(app.render(), /Open tasks for Old stage prospect/);
});

test('successful Task Centre save refreshes the selected workflow status view and resets an obsolete page', async () => {
  const row = { ...reminder('status-save', '2026-10-20'), customer_id: 'customer', workflow_status: 'arrange_meeting', recorded_task_type: 'Call' };
  const app = screen(undefined, [row]);
  app.state.screen = 'follow-ups';
  app.changeWorkflowStatus('arrange_meeting');
  assert.equal(app.state.followups.meta.total, 1);
  app.state.followupModule.pagination.page = 2;
  app.state.followupDetail = { data: row, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  app.configureTaskCentre(
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Recorded another actual call.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Meeting with the client was arranged.', next_due_date: '2026-10-21', next_due_time: '11:00', temperature: 'Hot' }
  );
  app.setFollowupServerRows([{ ...row, workflow_status: 'meet_client', recorded_task_type: 'Call' }]);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(app.requests.filter(request => request.endpoint.endsWith('/task-centre')).length, 1);
  assert.equal(app.state.followupModule.workflowStatus, 'arrange_meeting');
  assert.equal(app.state.followupModule.pagination.page, 1);
  assert.equal(app.state.followups.meta.total, 0, 'the committed stage no longer matches the old selected filter');
  assert.equal(app.workflowStatusControl.focused, true, 'the filter is reachable after the saved row disappears');
  app.changeWorkflowStatus('meet_client');
  assert.equal(app.state.followups.meta.total, 1);
  assert.match(app.render(), /Last recorded: Call/);
});

test('retired client type, lead status, follow-up status and priority filters never exclude eligible follow-ups', () => {
  const app = screen(undefined, [
    { ...reminder('Local contacted', '2026-10-20'), lead_status: 'Contacted', client_type: 'local' },
    { ...reminder('International new', '2026-10-20'), lead_status: 'New', client_type: 'international' }
  ]);
  assert.equal(Object.hasOwn(app.state.followupModule, 'leadStatus'), false);
  assert.equal(Object.hasOwn(app.state.followupModule, 'clientType'), false);
  assert.equal(Object.hasOwn(app.state.followupModule, 'status'), false);
  assert.equal(Object.hasOwn(app.state.followupModule, 'priority'), false);
  Object.assign(app.state.followupModule, { leadStatus: 'Qualified', clientType: 'unknown', status: 'Completed', priority: 'High' });
  app.render();
  assert.equal(Object.hasOwn(app.state.followupModule, 'status'), false);
  assert.equal(Object.hasOwn(app.state.followupModule, 'priority'), false);
  app.load();
  assert.equal(app.state.followups.meta.total, 2);
  const html = app.render();
  assert.match(html, /Open tasks for Local contacted/);
  assert.match(html, /Open tasks for International new/);
});

test('a predefined message note uses the approved channel wording', () => {
  const app = screen();
  const expected = {
    WhatsApp: 'WhatsApp message was sent to the customer via WhatsApp.\nSales Remarks:',
    SMS: 'SMS was sent to the customer via SMS.\nSales Remarks:',
    Email: 'Email was sent to the customer.\nSales Remarks:',
    Catalogue: 'Catalogue was shared with the customer.\nSales Remarks:'
  };
  for (const channel of Object.keys(expected)) {
    const fields = app.clickTemplate(channel);
    assert.equal(app.window.AureumFollowUpConstants.noteTemplates[channel], expected[channel], channel);
    assert.equal(fields.textarea.value, expected[channel], channel);
    assert.equal(fields.textarea.focused, true, channel);
  }
});

test('empty states explain the active date and overdue task context', () => {
  const app = screen();
  app.state.followupModule.date = 'yesterday';
  app.load();
  let html = app.render();
  assert.match(html, /class="empty-state followup-context-empty"/);
  assert.match(html, /No follow-ups for yesterday\./);

  app.state.followupModule.date = 'overdue';
  app.state.followupModule.overdueType = 'Meeting';
  app.load();
  html = app.render();
  assert.match(html, /No overdue meeting tasks\./);
});

test('legacy meeting reminders normalize into the Meeting overdue category', () => {
  const task = (id, type) => ({ ...reminder(id, '2026-10-18'), type, follow_up_type: type });
  const app = screen(undefined, [
    task('call-task', 'Call'), task('message-task', 'WhatsApp'), task('arrange-task', 'Booking Follow-up'),
    task('meet-task', 'Site Visit Reminder'), task('general-task', 'General Follow-up')
  ]);
  app.state.followupModule.date = 'overdue';
  app.state.followupModule.overdueType = 'Meeting';
  app.load();
  const html = app.render();
  for (const id of ['arrange-task', 'meet-task', 'general-task']) assert.match(html, new RegExp(`Open tasks for ${id}`));
  for (const id of ['call-task', 'message-task']) assert.doesNotMatch(html, new RegExp(`Open tasks for ${id}`));
});

test('follow-up drawer keeps Recent Task above Next Task in one continuous Task view and keeps full History separate', () => {
  const app = screen();
  app.state.followupDetail = {
    data: {
      ...reminder('customer-followup', '2026-10-18'),
      customer_id: 'customer',
      type: 'General Follow-up',
      follow_up_type: 'General Follow-up',
      manager_remarks: 'Manager priority note',
      notes: 'Latest customer remark',
      last_activity_by: 'Adnan Agent',
      reschedule_history: [{ fromDate: '2026-10-18', fromTime: '10:00', toDate: '2026-10-21', toTime: '09:47', reason: 'Customer requested a later call.' }]
    },
    notes: [{ note: 'Previous agent note', user_name: 'Adnan Agent', created_at: '2026-10-18T08:00:00Z' }],
    activity: [
      { activity_type: 'Meeting', description: 'Company meeting was completed.\nSales Remarks: Previous agent note', user_name: 'Adnan Agent', created_at: '2026-10-18T08:00:00Z', metadata: { task_type: 'Meeting', task_subtype: 'Company', task_outcome: 'Done' } },
      { activity_type: 'Call', description: 'Customer answered the call.\nSales Remarks: Earlier conversation', user_name: 'Earlier Agent', created_at: '2026-10-17T08:00:00Z', metadata: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected' } }
    ],
    followUps: [
      { id: 'customer-followup', follow_up_type: 'General follow-up', status: 'Contacted', notes: 'Latest customer remark', assigned_agent: 'Adnan Agent', due_date: '2026-10-21', due_time: '09:47', updated_at: '2026-10-19T08:00:00Z' },
      { id: 'older-followup', follow_up_type: 'Call', status: 'Completed', notes: 'Earlier conversation', assigned_agent: 'Earlier Agent', due_date: '2026-10-15', due_time: '11:30', updated_at: '2026-10-15T07:00:00Z' }
    ]
  };
  app.state.drawer = 'followup';
  let html = app.drawer();
  assert.match(html, /data-followup-module-drawer-view="task"/);
  assert.match(html, /data-followup-module-drawer-view="history"/);
  assert.ok(html.indexOf('Recent Task') < html.indexOf('Next Task'));
  assert.match(html, /id="followup-module-recent-form"/);
  assert.equal((html.match(/data-followup-module-save-task-centre/g) || []).length, 1, 'Task Centre must expose one Save action');
  assert.match(html, /data-followup-module-save-task-centre>Save<\/button>/);
  assert.doesNotMatch(html, /Save Next Task/);
  assert.ok(html.indexOf('id="followup-module-reschedule-form"') < html.indexOf('data-followup-module-save-task-centre'), 'the one Save action belongs below both task editors');
  const recentTaskMarkup = html.slice(html.indexOf('Recent Task'), html.indexOf('Next Task'));
  assert.doesNotMatch(recentTaskMarkup, /<time|2026-\d{2}-\d{2}/, 'Recent Task must not repeat an activity date/time');
  assert.doesNotMatch(html, /Complete customer history/);
  assert.doesNotMatch(html, /Message history/);
  assert.doesNotMatch(html, /Notes &(?:amp;)? remarks/);
  assert.doesNotMatch(html, /Choose Meet Client|Choose the next task|Not Interested closes the opportunity/);
  assert.match(html, /id="followup-module-reschedule-form"/);
  for (const label of ['Call', 'Meeting', 'Message', 'Closed Won', 'Arrange Meeting', 'Meet Client', 'Follow-up', 'Not Interested']) assert.match(html, new RegExp(`>${label}<`));
  assert.doesNotMatch(html, /Closed Lost \/ Not Interested Client/);
  assert.match(html, /name="follow_up_type" value="Meeting" data-followup-legacy-follow-up-type/);
  for (const channel of ['WhatsApp', 'SMS', 'Email', 'Catalogue']) assert.match(html, new RegExp(channel));
  assert.match(recentTaskMarkup, /data-followup-note-label>Remarks<\/span>/);
  assert.doesNotMatch(html, /Manager priority note/);
  assert.doesNotMatch(html, /Follow-up activity/);
  assert.doesNotMatch(html, /name="manager_remarks"|Manager remarks\s*<span[^>]*>Optional/i, 'Follow-up tasks must not expose manager remarks');

  app.state.role = 'SALES_MANAGER';
  html = app.drawer();
  assert.doesNotMatch(html, /name="manager_remarks"|Manager remarks\s*<span[^>]*>Optional/i, 'sales managers use Reports coaching, not Follow-up task remarks');
  app.state.role = 'PROJECT_MANAGER';
  html = app.drawer();
  assert.doesNotMatch(html, /name="manager_remarks"|Manager remarks\s*<span[^>]*>Optional/i, 'project managers use Reports coaching, not Follow-up task remarks');
  app.state.role = 'SALES_AGENT';
  html = app.drawer();
  assert.doesNotMatch(html, /name="manager_remarks"|Manager remarks\s*<span[^>]*>Optional/i, 'sales agents must not see manager remarks');

  app.clickDrawerView('history');
  html = app.drawer();
  assert.match(html, /Task history/);
  assert.match(html, /Previous agent note/);
  assert.match(html, /Earlier conversation/);
  assert.match(html, /Earlier Agent/);
  for (const category of ['All', 'Call', 'Meeting', 'Message', 'Closed Won']) assert.match(html, new RegExp(`data-followup-history-task="${category}"`));
  assert.doesNotMatch(html, /data-followup-history-subtype|>Subtask</);
  assert.doesNotMatch(html, /Message history/);
  assert.doesNotMatch(html, /followup-module-note-form|history-note-templates|data-followup-note-template|Add note|Save note|<textarea/i, 'History is a read-only event log');
  assert.doesNotMatch(html, /Customer requested a later call\./);
  assert.doesNotMatch(html, /Reschedule history/);
  assert.doesNotMatch(html, /Moved to 2026-10-21 · 09:47/);
  assert.doesNotMatch(html, /id="followup-module-reschedule-form"/);
});

test('closed follow-ups are read-only and never expose a Task Centre Save that the API must reject', () => {
  const app = screen();
  app.state.followupDetail = {
    data: {
      ...reminder('closed-followup', '2026-10-18'),
      customer_id: 'customer', lifecycle_status: 'Completed', status: 'Completed',
      completed_at: '2026-10-18T11:00:00Z', notes: 'Customer conversation completed.'
    },
    notes: [], activity: [], followUps: []
  };
  app.state.drawer = 'followup';
  const html = app.drawer();
  assert.match(html, /Closed task/);
  assert.match(html, /closed and preserved in History/);
  assert.match(html, /Use \+ New Client Follow-up/);
  assert.doesNotMatch(html, /id="followup-module-recent-form"|id="followup-module-reschedule-form"/);
  assert.doesNotMatch(html, /data-followup-module-save-task-centre/);
  assert.doesNotMatch(html, /Saving opens the next permitted contact/);
});

test('Recent stays detailed while Next exposes four peer task choices', () => {
  const app = screen();
  app.state.followupDetail = {
    data: {
      ...reminder('section-workflow', '2026-10-20'),
      customer_id: 'customer',
      task_type: 'Call',
      task_subtype: 'Connected',
      task_outcome: 'Interested',
      notes: 'Customer answered and requested more details.'
    },
    notes: [],
    activity: [],
    followUps: []
  };
  app.state.drawer = 'followup';

  const html = app.drawer();
  assert.equal((html.match(/followup-task-centre/g) || []).length >= 1, true, 'Recent and Next must share one Task Centre widget');
  assert.equal((html.match(/class="drawer-section followup-task-centre"/g) || []).length, 1, 'only one Task Centre wrapper is allowed');
  const recentForm = html.match(/<form\b[^>]*id="followup-module-recent-form"[^>]*>[\s\S]*?<\/form>/)?.[0];
  const nextForm = html.match(/<form\b[^>]*id="followup-module-reschedule-form"[^>]*>[\s\S]*?<\/form>/)?.[0];
  assert.ok(recentForm, 'Recent Task must remain editable at the top of the Task drawer');
  assert.ok(nextForm, 'Next Task must remain directly below Recent Task');
  assert.equal((recentForm.match(/<textarea\b/g) || []).length, 1, 'Recent Task has exactly one Remarks box');
  assert.equal((nextForm.match(/<textarea\b/g) || []).length, 0, 'Next Task must not expose a separate Remarks box');
  assert.doesNotMatch(`${recentForm}${nextForm}`, /Saved message format|data-followup-message-prefix|followup-message-format/);
  assert.ok(html.indexOf(recentForm) < html.indexOf(nextForm), 'the two forms must not be split into separate sub-screens');
  const workflowText = markup => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

  assert.match(recentForm, /class="[^"]*followup-workflow-tabs/, 'Recent Task needs section-style activity tabs');
  assert.match(recentForm, /role="radiogroup"/, 'Recent Task choices need an accessible group');
  assert.match(recentForm, /role="radio"/, 'Recent Task choices need accessible selectable cards or chips');
  for (const activity of ['Call', 'Meeting', 'Message']) {
    assert.match(recentForm, new RegExp(`data-followup-workflow-type="${activity}"`), `Recent Task needs a ${activity} section`);
  }
  for (const [label, form] of [['Recent Task', recentForm], ['Next Task', nextForm]]) {
    for (const field of ['task_type', 'task_action', 'task_subtype', 'task_channel', 'task_outcome']) {
      assert.doesNotMatch(form, new RegExp(`<select\\b[^>]*name="${field}"`), `${label} must not expose ${field} as a dropdown`);
      assert.match(form, new RegExp(`<input(?=[^>]*\\btype="hidden")(?=[^>]*\\bname="${field}")[^>]*>`), `${label} must keep ${field} in the submitted payload`);
    }
    assert.match(form, /aria-checked="(?:true|false)"/, `${label} must expose selected choice state`);
    assert.doesNotMatch(form, /data-followup-message-templates|data-followup-note-template=/);
  }
  assert.match(recentForm, /data-followup-choice-field=/);
  assert.match(recentForm, /data-followup-choice-value=/);
  assert.match(recentForm, /data-followup-workflow-type="Closed Won"/);
  assert.doesNotMatch(nextForm, /followup-workflow-tabs|data-followup-workflow-type=/, 'the four peer Next Task choices need no redundant top-level tab');
  assert.doesNotMatch(nextForm, /data-followup-choice-field=|data-followup-choice-value=/, 'Next Task must not expose a second result selector');
  assert.match(nextForm, /data-followup-generated-next-note/, 'Next Task must generate its canonical remark without a separate editor');

  for (const label of ['Answered', 'Not answered', 'Interested', 'Asked to call later']) {
    assert.match(workflowText(recentForm), new RegExp(`\\b${label}\\b`, 'i'));
  }
  for (const label of ['Arrange Meeting', 'Meet Client', 'Follow-up', 'Not Interested']) {
    assert.match(workflowText(nextForm), new RegExp(`\\b${label}\\b`, 'i'));
  }
  const meetingPanel = nextForm.match(/<section class="followup-workflow-panel" data-followup-workflow-panel="Meeting"[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(meetingPanel, 'Next Task needs one plug-and-play panel');
  for (const [id, label, subtype] of [['arrange-meeting', 'Arrange Meeting', 'Arrange Meeting'], ['meet-client', 'Meet Client', 'Meet Client'], ['follow-up', 'Follow-up', 'Follow-up'], ['not-interested-client', 'Not Interested', 'Not Interested Client']]) {
    assert.equal((meetingPanel.match(new RegExp(`data-followup-choice-id="${id}"`, 'g')) || []).length, 1, `${label} must appear once`);
    assert.match(meetingPanel, new RegExp(`data-followup-choice-id="${id}"[^>]*data-task-type="Meeting"[^>]*data-task-action="Arrange Meeting"[^>]*data-task-subtype="${subtype}"`));
  }
  assert.equal((meetingPanel.match(/data-followup-choice-id=/g) || []).length, 4, 'Next Task exposes exactly four peer task cards');
  assert.match(nextForm, />Not Interested</);
  assert.doesNotMatch(nextForm, /Closed Lost|Closed Lost \/ Not Interested Client/);
  assert.match(nextForm, /name="temperature"/);
  assert.doesNotMatch(nextForm, /name="followup_tag"|name="followup_tags"/);
  const outside = app.window.AureumFollowUpNoteUI.taskFields({ taskType: 'Meeting', taskSubtype: 'Outside', taskOutcome: 'Done', mode: 'recent' });
  assert.match(outside, /data-followup-evidence-field(?![^>]*hidden)/);
  assert.match(outside, /name="task_evidence"[^>]*accept="image\/jpeg,image\/png,image\/webp"[^>]*required/);
  assert.doesNotMatch(nextForm, /data-followup-quick=/);
  assert.equal((nextForm.match(/name="next_due_date"/g) || []).length, 1, 'Next Task has one date field');
  assert.equal((nextForm.match(/name="next_due_time"/g) || []).length, 1, 'Next Task has one Pakistan time field');
  assert.equal((nextForm.match(/name="temperature"/g) || []).length, 1, 'Next Task has one temperature selector');
  assert.deepEqual([...nextForm.matchAll(/data-followup-temperature="([^"]+)"/g)].map(match => match[1]), ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold']);

  const closedLost = app.window.AureumFollowUpNoteUI.scheduleFields({
    taskType: 'Meeting', taskAction: 'Arrange Meeting', taskSubtype: 'Not Interested Client', taskOutcome: 'Not Interested',
    dueDate: '2026-10-21', dueTime: '11:00', temperature: 'Cold', simplifiedNext: true
  });
  assert.match(closedLost, /name="task_type" value="Meeting"/);
  assert.match(closedLost, /name="task_action" value="Arrange Meeting"/);
  assert.match(closedLost, /name="task_subtype" value="Not Interested Client"/);
  assert.match(closedLost, /name="task_outcome" value="Not Interested"/);
  assert.match(closedLost, /data-followup-next-schedule hidden/);
  assert.match(closedLost, /name="next_due_date"[^>]*disabled/);
  assert.match(closedLost, /name="next_due_time"[^>]*disabled/);
  assert.doesNotMatch(closedLost, /data-followup-choice-value="Not Interested"|<textarea\b|data-followup-quick=/);
  assert.match(closedLost, /name="temperature" value="Cold"/);
});

test('legacy pending Message data falls back to a neutral simplified Arrange Meeting choice', () => {
  const app = screen();
  const item = {
    ...reminder('message-workflow', '2026-10-20'),
    customer_id: 'customer',
    task_type: 'Call',
    task_subtype: 'Answered',
    task_outcome: 'Interested',
    next_task_type: 'Message',
    follow_up_type: 'WhatsApp'
  };
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';

  const html = app.drawer();
  const nextForm = html.match(/<form\b[^>]*id="followup-module-reschedule-form"[^>]*>[\s\S]*?<\/form>/)?.[0] || '';
  assert.match(nextForm, /name="task_type" value="Meeting"/);
  assert.match(nextForm, /name="task_action" value="Arrange Meeting"/);
  assert.match(nextForm, /name="task_subtype" value=""/);
  assert.match(nextForm, /name="task_channel" value=""/);
  assert.match(nextForm, /name="task_outcome" value=""/);
  assert.equal((nextForm.match(/data-followup-choice-id=/g) || []).length, 4);
  assert.doesNotMatch(nextForm, /data-followup-workflow-panel="Message"|>WhatsApp<|>SMS<|>Email<|>Catalogue</);
  assert.doesNotMatch(nextForm, /data-followup-message-templates|data-followup-note-template=|Saved message format|<textarea\b|data-followup-quick=/);
  assert.match(nextForm, /data-followup-generated-next-note/);
});

test('message formatter preserves salesperson remarks while regenerating every channel prefix', () => {
  const app = screen();
  const formatter = app.window.AureumFollowUpMessageFormat;
  const cases = [
    ['WhatsApp', 'Sent', 'WhatsApp message was sent to the customer via WhatsApp.'],
    ['SMS', 'Delivered', 'SMS was delivered to the customer.'],
    ['Email', 'Opened', 'Customer opened the email.'],
    ['Catalogue', 'Sent/shared', 'Catalogue was shared with the customer.']
  ];
  for (const [channel, outcome, prefix] of cases) {
    const note = formatter.formatTaskMessage({ channel, outcome, note: 'Old system text\nSale Remarks: Customer requested a callback.' });
    assert.equal(note, `${prefix}\nSales Remarks: Customer requested a callback.`, channel);
    assert.equal(formatter.extractSalesRemarks(note), 'Customer requested a callback.', channel);
  }
});

test('one Task Centre Save submits a detailed Recent message and simplified Next meeting in one request', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('single-save-message', '2026-10-20'), customer_id: 'customer' }, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const recent = {
    task_type: 'Message', task_action: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Sent',
    note: 'Payment plan shared with the customer.'
  };
  const next = {
    task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up', task_channel: '', task_outcome: '',
    note: 'Meeting follow-up was scheduled.', next_due_date: '2026-10-20', next_due_time: '15:00',
    temperature: 'Hot'
  };
  app.configureTaskCentre(recent, next);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();

  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].endpoint, '/api/follow-ups/single-save-message/task-centre');
  assert.equal(app.requests[0].method, 'PATCH');
  const payload = JSON.parse(app.requests[0].body);
  assert.deepEqual(payload.recent, {
    task_type: 'Message', task_action: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Sent',
    notes: 'WhatsApp message was sent to the customer via WhatsApp.\nSales Remarks: Payment plan shared with the customer.', evidence_ids: []
  });
  assert.deepEqual(payload.next, {
    task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up', task_channel: '', task_outcome: '',
    notes: 'Meeting follow-up was scheduled.',
    due_date: '2026-10-20', due_time: '15:00'
  });
  assert.equal(payload.temperature, 'Hot');
  assert.equal(JSON.stringify(payload).includes('followup_tag'), false);
});

test('Recent Not Interested saves without validating or submitting the discarded Next Task', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('single-save-terminal', '2026-10-20'), customer_id: 'customer' }, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const recent = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not Interested', note: 'Customer is not interested.' };
  const invalidNext = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', note: '', next_due_date: '', next_due_time: '', followup_tag: [] };
  app.configureTaskCentre(recent, invalidNext, { nextValid: false });
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();

  assert.equal(app.requests.length, 1);
  const payload = JSON.parse(app.requests[0].body);
  assert.equal(payload.recent.task_outcome, 'Not Interested');
  assert.equal(payload.next, null);
});

test('required Outside meeting evidence is staged before the one atomic Task Centre PATCH', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('outside-evidence', '2026-10-20'), customer_id: 'customer' }, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const recent = { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done', note: 'Outside meeting completed.' };
  const next = { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Arrange the next client meeting.', next_due_date: '2026-10-21', next_due_time: '11:00', temperature: 'Very Hot' };
  app.configureTaskCentre(recent, next);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(app.requests.length, 0);
  assert.match(app.statusRegion.textContent, /Attach a meeting image/);
  assert.equal(app.statusRegion.hidden, false);

  const evidenceFile = { name: 'نام-🏠.webp', type: 'image/webp', size: 2048 };
  app.configureTaskCentre(recent, next, { evidenceFile });
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[0].endpoint, '/api/follow-ups/outside-evidence/evidence');
  assert.equal(app.requests[0].method, 'POST');
  assert.equal(app.requests[0].timeoutMs, 120000);
  assert.equal(app.requests[0].headers['Content-Type'], 'image/webp');
  assert.equal(app.requests[0].headers['X-Aureum-File-Name'], encodeURIComponent(evidenceFile.name));
  assert.equal(app.requests[0].body, evidenceFile);
  assert.equal(app.requests[1].endpoint, '/api/follow-ups/outside-evidence/task-centre');
  const payload = JSON.parse(app.requests[1].body);
  assert.deepEqual(payload.recent.evidence_ids, ['11111111-1111-4111-8111-111111111111']);
  assert.equal(payload.temperature, 'Very Hot');
  const noteUiSource = fs.readFileSync(path.join(ROOT, 'frontend/features/follow-ups/utils/followup-note-ui.js'), 'utf8');
  assert.match(noteUiSource, /target\.value = '';/, 'invalid evidence is cleared so the same filename can be selected again');
  assert.match(noteUiSource, /readAsDataURL\(file\)/);
  assert.doesNotMatch(noteUiSource, /createObjectURL|blob:/);
});

test('a different evidence File object with identical metadata is staged again after a failed save', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('evidence-object-identity', '2026-10-20'), customer_id: 'customer' }, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const recent = { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done', note: 'Outside meeting completed.' };
  const next = { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', note: 'Call tomorrow.', next_due_date: '2026-10-21', next_due_time: '11:00', temperature: 'Hot' };
  const metadata = { name: 'meeting-proof.jpg', type: 'image/jpeg', size: 2048, lastModified: 1790000000000 };

  app.configureTaskCentre(recent, next, { evidenceFile: { ...metadata } });
  app.failRequest('Task save failed after staging.', '/task-centre');
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(app.requests.filter(request => request.endpoint.endsWith('/evidence')).length, 1);

  app.configureTaskCentre(recent, next, { evidenceFile: { ...metadata } });
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();

  assert.equal(app.requests.filter(request => request.endpoint.endsWith('/evidence')).length, 2);
  assert.equal(app.requests.filter(request => request.endpoint.endsWith('/task-centre')).length, 2);
});

test('Task Centre Save blocks a duplicate request while the first atomic save is pending', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('single-save-dedupe', '2026-10-20'), customer_id: 'customer' }, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const recent = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' };
  const next = { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Meeting with the client was arranged.', next_due_date: '2026-10-20', next_due_time: '15:00', followup_tag: 'Follow-up' };
  const button = app.configureTaskCentre(recent, next);
  app.deferRequests();
  app.clickTaskCentreSave();
  app.clickTaskCentreSave();
  assert.equal(app.requests.length, 1);
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, 'Saving...');
  app.releaseRequests();
  await app.flushTaskCentreSave();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Save');
});

test('unified History exposes category-only filters and keeps remarks under their task category', () => {
  const app = screen();
  const item = { ...reminder('message-history', '2026-10-20'), customer_id: 'customer' };
  app.state.followupDetail = {
    data: item,
    notes: [],
    followUps: [],
    activity: [
      { activity_type: 'Message', description: 'WhatsApp message was sent to the customer via WhatsApp.\nSales Remarks: Payment plan shared.', user_name: 'Agent One', created_at: '2026-10-19T10:00:00Z', metadata: { task_type: 'Message', task_channel: 'WhatsApp', task_outcome: 'Sent' } },
      { activity_type: 'Message', description: 'SMS was sent to the customer via SMS.\nSales Remarks: Reminder shared.', actor_name: 'Agent Two', created_at: '2026-10-19T09:00:00Z', metadata: { task_type: 'Message', task_channel: 'SMS', task_outcome: 'Delivered' } },
      { activity_type: 'Message', description: 'Email was sent to the customer.\nSales Remarks: Brochure shared.', user_id: 'agent-3', created_at: '2026-10-19T08:00:00Z', metadata: { task_type: 'Message', task_channel: 'Email', task_outcome: 'Opened' } },
      { activity_type: 'Message', description: 'Catalogue was shared with the customer.\nSales Remarks: Customer requested details.', created_at: '2026-10-19T07:00:00Z', metadata: { task_type: 'Message', task_channel: 'Catalogue', task_outcome: 'Sent/shared' } },
      { activity_type: 'Meeting', description: 'The customer meeting was completed successfully.\nSales Remarks: Budget confirmed.', user_name: 'Agent One', created_at: '2026-10-19T06:00:00Z', metadata: { task_type: 'Arrange meeting', task_subtype: 'Arrange meeting', task_outcome: 'Done' } }
    ]
  };
  app.state.drawer = 'followup';
  app.clickDrawerView('history');
  let html = app.drawer();
  assert.match(html, /Task history/);
  for (const category of ['All', 'Call', 'Meeting', 'Message', 'Closed Won']) assert.match(html, new RegExp(`data-followup-history-task="${category}"`));
  assert.doesNotMatch(html, /data-followup-history-subtype|Message history/);
  for (const [channel, outcome] of [['WhatsApp', 'Sent'], ['SMS', 'Delivered'], ['Email', 'Opened'], ['Catalogue', 'Sent\/shared']]) {
    assert.match(html, new RegExp(`Message · ${channel} · ${outcome}`));
  }
  assert.match(html, /Payment plan shared\./);
  assert.match(html, /Budget confirmed/);
  app.clickHistoryTask('Message');
  html = app.drawer();
  assert.match(html, /Payment plan shared\./);
  assert.match(html, /Brochure shared\./);
  assert.doesNotMatch(html, /Budget confirmed/);
  app.clickHistoryTask('Meeting');
  html = app.drawer();
  assert.match(html, /Budget confirmed/);
  assert.doesNotMatch(html, /Payment plan shared\./);
});

test('unified History ignores pending-task copies and preserves separately recorded events', () => {
  const app = screen();
  const item = { ...reminder('message-history-dedupe', '2026-10-20'), customer_id: 'customer' };
  const note = 'SMS was sent to the customer via SMS.\nSales Remarks: Payment reminder shared.';
  app.state.followupDetail = {
    data: item,
    notes: [],
    followUps: [
      { ...item, follow_up_type: 'Message', task_type: 'Message', task_channel: 'SMS', task_subtype: 'SMS', task_outcome: 'Sent', notes: note, updated_at: '2026-10-19T09:00:00Z' }
    ],
    activity: [
      { activity_type: 'Message', description: note, created_at: '2026-10-19T09:00:02Z', metadata: { task_type: 'Message', task_channel: 'SMS', task_outcome: 'Sent' } },
      { activity_type: 'Message', description: note, created_at: '2026-10-19T09:05:00Z', metadata: { task_type: 'Message', task_channel: 'SMS', task_outcome: 'Sent' } }
    ]
  };
  app.state.drawer = 'followup';
  app.clickDrawerView('history');

  const html = app.drawer();
  assert.doesNotMatch(html, /Message history/);
  assert.equal((html.match(/<strong>Message · SMS · Sent<\/strong>/g) || []).length, 2);
});

test('table shows workflow stage and truthful Recent Task while the drawer keeps Next Task independent', () => {
  const app = screen();
  const item = {
    ...reminder('independent-task-sources', '2026-10-20'),
    customer_id: 'customer',
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested',
    recorded_task_type: 'Call', recorded_task_subtype: 'Answered', recorded_task_outcome: 'Connected', workflow_status: 'meet_client',
    next_task_type: 'Meet client', follow_up_type: 'Site Visit Reminder',
    notes: 'Customer answered the recent call.'
  };
  app.state.followups.items = [item];
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const table = app.render();
  const recentCell = table.match(/<div class="followup-task-cell"><strong[^>]*>[\s\S]*?<\/div>/)?.[0] || '';
  assert.match(recentCell, /<strong[^>]*>Meet Client<\/strong>/);
  assert.match(recentCell, /Last recorded: Call · Answered · Connected/);
  assert.doesNotMatch(recentCell, /Interested/, 'reminder task metadata is not authoritative activity');
  assert.doesNotMatch(table, /followup-task-cell is-next/);

  const html = app.drawer();
  const recent = html.match(/<section class="drawer-section followup-task-panel is-recent(?: is-targeted)?">[\s\S]*?<\/section>/)?.[0] || '';
  const next = html.match(/<section class="drawer-section followup-task-panel is-next(?: is-targeted)?"[^>]*>[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(recent, /<h3 data-followup-task-heading>Call<\/h3>/);
  assert.match(recent, /name="task_type" value="Call"/);
  assert.match(next, /<h3 data-followup-task-heading>Next Task<\/h3>/);
  assert.match(next, /name="task_type" value="Meeting"/);
  assert.match(next, /name="task_action" value="Arrange Meeting"/);
  assert.match(next, /name="task_subtype" value="Meet Client"/);
  assert.doesNotMatch(next, /name="task_channel" value="WhatsApp"/);
});

test('Recent Task never falls back to reminder fields or orphaned historical details', () => {
  const app = screen(undefined, [
    { ...reminder('pending-only', '2026-10-20'), workflow_status: 'arrange_meeting', task_type: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done', recorded_task_type: '', recorded_task_subtype: 'Outside', recorded_task_outcome: 'Done' },
    { ...reminder('old-call', '2026-10-20'), task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', recorded_task_type: 'Call' },
    { ...reminder('sent-message', '2026-10-20'), recorded_task_type: 'Message', recorded_task_subtype: 'SMS', recorded_task_outcome: 'Sent' }
  ]);
  const cells = new Map([...app.render().matchAll(/<tr data-followup-module-open="([^"]+)"[\s\S]*?<div class="followup-task-cell">([\s\S]*?)<\/div>[\s\S]*?<\/tr>/g)].map(match => [match[1], match[2]]));
  assert.equal(cells.size, 3);
  assert.match(cells.get('pending-only'), /Arrange Meeting/);
  assert.match(cells.get('pending-only'), /Last recorded: Not recorded/);
  assert.doesNotMatch(cells.get('pending-only'), /Outside|Done/);
  assert.match(cells.get('old-call'), /Last recorded: Call<\/span>/);
  assert.doesNotMatch(cells.get('old-call'), /Answered|Connected/);
  assert.match(cells.get('sent-message'), /Last recorded: Message · SMS · Sent/);
});

test('reopening a scheduled task preserves its choice independently of the recent activity', () => {
  for (const [nextType, subtype, expected] of [
    ['Meeting', 'Arrange Meeting', 'Arrange Meeting'],
    ['Meeting', 'Meet Client', 'Meet Client'],
    ['Meeting', 'Follow-up', 'Follow-up'],
    ['Booking follow-up', '', 'Arrange Meeting'],
    ['Meeting', 'Meeting scheduled', 'Arrange Meeting'],
    ['Booking follow-up', 'Follow-up', 'Follow-up']
  ]) {
    const app = screen();
    const item = {
      ...reminder('reopen-task', '2026-10-20'), customer_id: 'customer',
      task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested',
      next_task_type: nextType, next_task_subtype: subtype
    };
    app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
    app.state.drawer = 'followup';
    const html = app.drawer();
    const next = html.match(/<form\b[^>]*id="followup-module-reschedule-form"[^>]*>[\s\S]*?<\/form>/)?.[0] || '';
    assert.ok(next.includes('name="task_subtype" value="' + expected + '"'), nextType + ' / ' + subtype);
    const selected = next.match(/<button\b[^>]*aria-checked="true"[^>]*data-followup-choice-id="[^"]+"[^>]*>/g) || [];
    assert.equal(selected.length, 1);
    assert.ok(selected[0].includes('data-task-subtype="' + expected + '"'));
    assert.doesNotMatch(html, />Next Task<\/span><h3[^>]*>Next Task</);
  }
});

test('a legacy pending SMS requires a fresh simplified meeting subtask selection', () => {
  const app = screen();
  const item = {
    ...reminder('independent-message-channel', '2026-10-20'),
    customer_id: 'customer',
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested',
    follow_up_type: 'Message', next_task_type: 'Message',
    next_task_subtype: 'SMS', next_task_channel: 'SMS', next_task_outcome: 'Delivered'
  };
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';

  const html = app.drawer();
  const recent = html.match(/<form\b[^>]*id="followup-module-recent-form"[^>]*>[\s\S]*?<\/form>/)?.[0] || '';
  const next = html.match(/<form\b[^>]*id="followup-module-reschedule-form"[^>]*>[\s\S]*?<\/form>/)?.[0] || '';
  assert.match(recent, /name="task_type" value="Call"/);
  assert.match(next, /name="task_type" value="Meeting"/);
  assert.match(next, /name="task_action" value="Arrange Meeting"/);
  assert.match(next, /name="task_subtype" value=""/);
  assert.match(next, /name="task_channel" value=""/);
  assert.match(next, /name="task_outcome" value=""/);
  assert.equal((next.match(/data-followup-choice-id=/g) || []).length, 4);
  assert.doesNotMatch(next, /data-followup-result-set=|>SMS<|value="Delivered"/);
});

test('selected workflow tabs use the shared accessible action treatment', () => {
  const css = fs.readFileSync(path.join(ROOT, 'frontend/aureum-design-system.css'), 'utf8');
  const sharedRule = css.match(/\.followup-workflow-fields\s*\{[^}]+\}/)?.[0] || '';
  const selectedTabRule = css.match(/\.followup-workflow-tab\.is-selected[^\{]*\{[^}]+\}/)?.[0] || '';
  assert.match(sharedRule, /--followup-action:\s*#0b5698/);
  assert.match(sharedRule, /--followup-action-soft:/);
  assert.match(selectedTabRule, /background:\s*var\(--followup-action,\s*#0b5698\)/);
});

test('custom task radios and drawers provide keyboard focus behavior with accessible dark contrast', () => {
  const app = screen();
  const markup = app.window.AureumFollowUpNoteUI.taskFields({ taskType: 'Message', taskSubtype: 'SMS', taskChannel: 'SMS', taskOutcome: 'Delivered', mode: 'recent' });
  assert.match(markup, /data-followup-workflow-type="Message"[^>]*tabindex="0"|tabindex="0"[^>]*data-followup-workflow-type="Message"/);
  assert.match(markup, /data-followup-workflow-type="Call"[^>]*tabindex="-1"|tabindex="-1"[^>]*data-followup-workflow-type="Call"/);
  assert.match(markup, /data-followup-choice-value="Delivered"[^>]*tabindex="0"|tabindex="0"[^>]*data-followup-choice-value="Delivered"/);

  const noteUiSource = fs.readFileSync(path.join(ROOT, 'frontend/features/follow-ups/utils/followup-note-ui.js'), 'utf8');
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) assert.match(noteUiSource, new RegExp(key));
  assert.match(noteUiSource, /querySelectorAll\('\[role="radio"\]'\)/);

  const moduleSource = fs.readFileSync(path.join(ROOT, 'frontend/features/follow-ups/followups-module.js'), 'utf8');
  assert.match(moduleSource, /event\.key === 'Escape'/);
  assert.match(moduleSource, /event\.key !== 'Tab'/);
  assert.match(moduleSource, /restoreFollowupDrawerOpener/);
  assert.match(moduleSource, /drawerHydrated === false/);
  assert.match(moduleSource, /\.followup-detail-drawer\[role="dialog"\]/);

  const luminance = hex => {
    const channels = [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  for (const color of ['#0b5698', '#1f5d3e', '#823427', '#7e2922', '#843912', '#6b4800', '#195778', '#35447f']) {
    assert.ok(1.05 / (luminance(color) + 0.05) >= 4.5, `${color} needs 4.5:1 contrast against white text`);
  }
  const css = fs.readFileSync(path.join(ROOT, 'frontend/aureum-design-system.css'), 'utf8');
  for (const color of ['#0b5698', '#1f5d3e', '#823427', '#7e2922', '#843912', '#6b4800', '#195778', '#35447f']) assert.match(css, new RegExp(color, 'i'));
});

test('dormant Follow-up fallback cannot reintroduce editable History notes', () => {
  const source = fs.readFileSync(path.join(ROOT, 'frontend/app-runtime.js'), 'utf8');
  assert.doesNotMatch(source, /data-followup-note|followup-note-form|Add note|Save note|\/api\/follow-ups\/\$\{[^}]+\}\/notes/);
});

test('Recent progressive disclosure stays intact while Next exposes the four peer task choices', () => {
  const css = fs.readFileSync(path.join(ROOT, 'frontend/aureum-design-system.css'), 'utf8');
  const hiddenRule = css.match(/\.followup-workflow-panel\[hidden\][\s\S]*?\{[^}]+\}/)?.[0] || '';
  assert.match(hiddenRule, /\.followup-workflow-fields\[data-followup-result-set\]\[hidden\]/);
  assert.match(hiddenRule, /display:\s*none\s*!important/);

  const app = screen();
  app.state.followupDetail = {
    data: {
      ...reminder('sms-progressive-workflow', '2026-10-20'),
      customer_id: 'customer',
      task_type: 'Message',
      task_subtype: 'SMS',
      task_channel: 'SMS',
      task_outcome: 'Delivered',
      next_task_type: 'Message',
      next_task_notes: 'SMS was delivered to the customer.\nSales Remarks: Saved next reminder.',
      follow_up_type: 'SMS'
    },
    notes: [], activity: [], followUps: []
  };
  app.state.drawer = 'followup';
  const html = app.drawer();
  const recentForm = html.match(/<form\b[^>]*id="followup-module-recent-form"[^>]*>[\s\S]*?<\/form>/)?.[0] || '';
  const nextForm = html.match(/<form\b[^>]*id="followup-module-reschedule-form"[^>]*>[\s\S]*?<\/form>/)?.[0] || '';
  assert.match(recentForm, /data-followup-workflow-panel="Message"(?![^>]*\bhidden\b)/);
  for (const panel of ['Call', 'Meeting']) {
    assert.match(recentForm, new RegExp(`data-followup-workflow-panel="${panel}"[^>]*\\bhidden\\b`));
  }
  assert.match(recentForm, /data-followup-result-set="sms"(?![^>]*\bhidden\b)/);
  for (const channel of ['whatsapp', 'email', 'catalogue']) {
    assert.match(recentForm, new RegExp(`data-followup-result-set="${channel}"[^>]*\\bhidden\\b`));
  }
  assert.ok(recentForm.indexOf('data-followup-result-set="sms"') < recentForm.indexOf('data-followup-note-label>Remarks'));
  assert.ok(recentForm.indexOf('data-followup-note-label>Remarks') > -1);
  assert.doesNotMatch(recentForm, /Save changes|Save Next Task|data-followup-module-save-task-centre/);
  assert.match(nextForm, /data-followup-workflow-panel="Meeting"(?![^>]*\bhidden\b)/);
  assert.doesNotMatch(nextForm, /data-followup-workflow-panel="(?:Call|Message)"|data-followup-result-set=|data-followup-note-label>Remarks|<textarea\b|data-followup-quick=/);
  assert.equal((nextForm.match(/data-followup-choice-id=/g) || []).length, 4);
  assert.ok(nextForm.indexOf('name="next_due_date"') > -1);
  assert.ok(nextForm.indexOf('name="next_due_date"') < nextForm.indexOf('name="next_due_time"'));
  assert.ok(nextForm.indexOf('name="next_due_time"') < nextForm.indexOf('name="temperature"'));
  const temperatures = [...nextForm.matchAll(/data-followup-temperature="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(temperatures, ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold']);
  assert.doesNotMatch(nextForm, /name="followup_tag"|name="followup_tags"|>Qualified<|>Visit Scheduled</);
  assert.doesNotMatch(nextForm, /Save changes|Save Next Task|data-followup-module-save-task-centre/);
});

test('follow-up drawer assets share a fresh progressive-disclosure cache version', () => {
  const index = fs.readFileSync(path.join(ROOT, 'frontend/index.html'), 'utf8');
  const token = 'followup-task-centre=20261214-3';
  for (const asset of [
    'aureum-design-system.css',
    'app-shell.js',
    'app-runtime.js',
    'shared/followup-message-format.js',
    'features/follow-ups/utils/followup-note-ui.js',
    'features/follow-ups/constants/followup-options.js',
    'features/follow-ups/followups-module.js'
  ]) {
    const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(index, new RegExp(`${escaped}\\?[^"']*${token}`), `${asset} must force clients to load the progressive drawer`);
  }
  assert.match(index, /app-shell\.js\?[^"']*followup-release-hardening=20261215-2/, 'app-shell.js must be cache-busted for the release hardening changes');
  const simplifiedNextToken = 'next-task-simple=20261215-1';
  for (const asset of [
    'features/follow-ups/utils/followup-note-ui.js',
    'features/follow-ups/followups-module.js'
  ]) {
    const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(index, new RegExp(`${escaped}\\?[^"']*${simplifiedNextToken}`), `${asset} must force clients to load the simplified Next Task`);
  }
  assert.match(index, /features\/follow-ups\/followups-module\.js\?[^"']*next-task-copy=20261215-1/, 'followups-module.js must be cache-busted after removing redundant Next Task copy');
});

test('New Client Follow-up selects a permitted customer and saves a validated task without a misleading temperature control', async () => {
  const app = screen();
  app.state.authUser = { id: 'agent' };
  app.state.customers = { items: [
    { id: 'new-customer', full_name: 'New Customer', phone: '0300-1234567', assigned_agent_id: 'agent' },
    { id: 'other-customer', full_name: 'Other Customer', assigned_agent_id: 'another-agent' }
  ] };
  assert.match(app.render(), /data-followup-module-create>\+ New Client Follow-up/);
  app.clickCreate();
  assert.equal(app.state.drawer, 'create-followup');
  const form = app.drawer();
  assert.match(form, /<h2 id="followup-create-drawer-title">New Client Follow-up<\/h2>/);
  assert.match(form, /<select name="customer_id" required>/);
  assert.match(form, /<option value="">Choose a client<\/option>/);
  assert.match(form, /value="new-customer"\s*>New Customer/);
  assert.doesNotMatch(form, /value="other-customer"/);
  assert.match(form, /data-followup-simplified-next="false"/);
  for (const activity of ['Call', 'Meeting', 'Message']) assert.match(form, new RegExp(`data-followup-workflow-type="${activity}"`));
  assert.equal((form.match(/<textarea\b/g) || []).length, 1, 'create flow keeps its Remarks editor');
  for (const quick of ['30', '60', 'today', 'tomorrow']) assert.match(form, new RegExp(`data-followup-quick="${quick}"`));
  for (const field of ['customer_id', 'note', 'next_due_date', 'next_due_time']) assert.ok(form.includes(`name="${field}"`), field);
  assert.doesNotMatch(form, /name="temperature"|data-followup-temperature=/, 'create flow must not offer a value that its notes endpoint cannot persist');
  assert.doesNotMatch(form, /name="followup_tag"|name="followup_tags"/);
  assert.match(form, /name="next_due_date" type="date" value="2026-10-19"/);
  assert.match(form, /name="next_due_time" type="time" value="18:00"/);
  assert.match(form, /type="submit">Schedule follow-up/);
  const payload = { customer_id: 'new-customer', note: 'Customer requested a call tomorrow.', customer_contacted: 'true', next_followup_days: 'custom', next_due_date: '2026-10-20', next_due_time: '14:30', task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_channel: '', task_outcome: 'Asked to call later', type: 'Call', follow_up_type: 'Call' };
  await app.submit('followup-module-create-form', payload);
  assert.equal(app.requests[0].endpoint, '/api/customers/new-customer/notes');
  assert.equal(app.requests[0].method, 'POST');
  assert.deepEqual(JSON.parse(app.requests[0].body), { ...payload, note: 'Customer asked to be contacted later.\nSales Remarks: Customer requested a call tomorrow.' });
  assert.equal(app.state.drawer, null);
});

test('New Client Follow-up blocks a neutral task and keeps API errors inside the drawer', async () => {
  const app = screen();
  app.state.drawer = 'create-followup';
  const neutral = { customer_id: 'customer', note: 'Keep this draft.', next_due_date: '2026-10-20', next_due_time: '14:30', task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: '', task_channel: '', task_outcome: '' };
  await app.submit('followup-module-create-form', neutral);
  assert.equal(app.requests.length, 0);
  assert.match(app.statusRegion.textContent, /meeting subtask/i);
  assert.equal(app.state.drawer, 'create-followup');

  const valid = { ...neutral, task_subtype: 'Meet Client', type: 'Meeting', follow_up_type: 'Meeting' };
  app.failRequest('<img src=x onerror=alert(1)>', '/api/customers/');
  await app.submit('followup-module-create-form', valid);
  assert.equal(app.requests.length, 1);
  assert.equal(app.statusRegion.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(app.renderCount, 0);
  assert.equal(app.state.drawer, 'create-followup');
  assert.equal(valid.note, 'Keep this draft.');
});

test('All Leads resolves an existing task from the server outside the loaded Follow-ups page', async () => {
  const app = screen();
  app.state.followups.items = [{ id: 'unrelated', lead_id: 'different-lead', status: 'Pending' }];
  app.setLeadTasks([
    { id: 'closed-task', lead_id: 'selected-lead', lifecycle_status: 'Completed', updated_at: '2026-10-20T09:00:00Z' },
    { id: 'active-task', lead_id: 'selected-lead', lifecycle_status: 'Pending', updated_at: '2026-10-18T09:00:00Z' }
  ]);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'selected-lead', view: 'add' }), true);
  assert.equal(app.requests[0].endpoint, '/api/leads/selected-lead/follow-ups');
  assert.deepEqual(app.opened, ['active-task']);
  assert.equal(app.state.followupModule.taskAnchor, 'next');
  assert.equal(app.state.drawer, 'followup');
});

test('an active All Leads task keeps the existing atomic PATCH workflow', async () => {
  const app = screen();
  app.setLeadTasks([{ id: 'active-task', lead_id: 'selected-lead', lifecycle_status: 'Pending', due_date: '2026-10-20', due_time: '10:00' }]);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'selected-lead', view: 'add' }), true);
  assert.deepEqual(app.opened, ['active-task']);
  app.state.followupDetail = { data: { ...reminder('active-task', '2026-10-20'), lead_id: 'selected-lead' } };
  app.configureTaskCentre(
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Meet tomorrow.', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Hot' }
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const mutations = app.requests.filter(request => request.method === 'POST' || request.method === 'PATCH');
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].endpoint, '/api/follow-ups/active-task/task-centre');
  assert.equal(mutations[0].method, 'PATCH');
});

test('All Leads Recent task opens a new editable interaction with prior history when no active task exists', async () => {
  const app = screen();
  app.setLeadTasks([
    { id: 'old-task', task_type: 'Meeting', lifecycle_status: 'Completed', updated_at: '2026-10-18T09:00:00Z', notes: 'Earlier meeting.' },
    { id: 'recent-task', task_type: 'Call', lifecycle_status: 'Cancelled', updated_at: '2026-10-20T09:00:00Z', notes: 'Latest cancelled call.' }
  ]);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'selected-lead', view: 'recent' }), true);
  assert.deepEqual(app.opened, []);
  assert.equal(app.state.drawer, 'create-followup');
  assert.equal(app.state.followupModule.taskAnchor, 'recent');
  const html = app.drawer();
  assert.match(html, /Previous recorded task: Call - Latest cancelled call\./);
  assert.match(html, /id="followup-module-recent-form"/);
});

test('All Leads Add Task opens an editable Recent and Next Task Centre without inventing activity', async () => {
  const app = screen();
  app.setLeadTasks([]);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'lead-1', customerId: 'customer-1', leadName: 'Selected Lead', view: 'add' }), true);
  let html = app.drawer();
  assert.equal(app.state.drawer, 'create-followup');
  assert.match(html, /<h2 id="followup-create-drawer-title">Selected Lead<\/h2>/);
  assert.doesNotMatch(html, /Choose a client/);
  assert.match(html, /data-followup-task-section="recent"/);
  assert.match(html, /id="followup-module-recent-form"/);
  assert.match(html, /id="followup-module-reschedule-form"/);
  assert.match(html, /data-followup-simplified-next="true"/);
  const nextForm = html.match(/<form id="followup-module-reschedule-form"[^>]*>([\s\S]*?)<\/form>/)?.[1];
  assert.ok(nextForm);
  for (const choice of ['Arrange Meeting', 'Meet Client', 'Follow-up', 'Not Interested']) {
    assert.match(nextForm, new RegExp(`<strong>${choice}</strong>`));
  }
  assert.match(nextForm, /data-task-subtype="Not Interested Client"/);
  assert.doesNotMatch(nextForm, /data-followup-workflow-type=/, 'Next Task keeps the compact four-choice Follow-ups layout');
  assert.match(html, /name="temperature"/);
  assert.match(html, /data-followup-next-panel/);
  assert.ok(html.indexOf('Recent Task') < html.indexOf('Next Task'));
  assert.match(html, /data-followup-module-save-task-centre/);
  assert.match(html, /data-followup-hub-action="review"/);
  assert.doesNotMatch(html, /Recorded CRM activity|last_activity_description|lead-module-note-form|followup-module-note-form/);
  const recentForm = html.match(/<form id="followup-module-recent-form"[^>]*>([\s\S]*?)<\/form>/)?.[1];
  assert.ok(recentForm, 'the first contact has an editable Recent Task form');
  assert.equal(recentForm.match(/<textarea name="note"[^>]*>([\s\S]*?)<\/textarea>/)?.[1].trim(), '', 'no previous conversation is fabricated');
  assert.equal(app.state.followupModule.taskAnchor, 'recent');
  app.clickDrawerView('history');
  html = app.drawer();
  assert.match(html, /No task history yet/);
  assert.doesNotMatch(html, /class="timeline-item"/);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'lead-2', leadName: 'New Lead', view: 'add' }), true);
  html = app.drawer();
  assert.match(html, /New Lead/);
  assert.match(html, /id="followup-module-recent-form"/);
});

test('historical-only lead opens the first workflow with real Recent and History content', async () => {
  const app = screen();
  app.setLeadTasks([
    { id: 'older', task_type: 'Meeting', lifecycle_status: 'Completed', updated_at: '2026-10-18T09:00:00Z', due_date: '2026-10-18', due_time: '10:00', notes: 'Earlier visit remarks.' },
    { id: 'latest', task_type: 'Call', lifecycle_status: 'Completed', updated_at: '2026-10-20T09:00:00Z', due_date: '2026-10-20', due_time: '11:00', notes: 'Latest call remarks.' }
  ]);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'lead-1', leadName: 'Existing Lead', view: 'add' }), true);
  assert.equal(app.state.drawer, 'create-followup');
  let html = app.drawer();
  assert.match(html, /id="followup-module-recent-form"/);
  assert.match(html, /id="followup-module-reschedule-form"/);
  assert.match(html, /Previous recorded task: Call - Latest call remarks\./);
  assert.match(html, /Latest call remarks\./);
  const recentForm = html.match(/<form id="followup-module-recent-form"[^>]*>([\s\S]*?)<\/form>/)?.[1];
  assert.equal(recentForm?.match(/<textarea name="note"[^>]*>([\s\S]*?)<\/textarea>/)?.[1].trim(), '', 'prior remarks are context, not a new activity draft');
  assert.doesNotMatch(html, /No recent task has been recorded/);
  app.clickDrawerView('history');
  html = app.drawer();
  assert.match(html, /Task History[\s\S]*Call[\s\S]*Meeting/);
  assert.match(html, /Latest call remarks\.[\s\S]*Earlier visit remarks\./);
  assert.doesNotMatch(html, /No task history yet/);
});

test('Recent Task on a new lead opens the same editable Task Centre focused on Recent', async () => {
  const app = screen();
  app.setLeadTasks([]);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'new-lead', leadName: 'New Lead', view: 'recent' }), true);
  assert.equal(app.state.drawer, 'create-followup');
  assert.equal(app.state.followupModule.taskAnchor, 'recent');
  const html = app.drawer();
  assert.match(html, /id="followup-module-recent-form"/);
  assert.match(html, /id="followup-module-reschedule-form"/);
  assert.match(html, /data-followup-module-save-task-centre/);
  assert.deepEqual(app.opened, []);
  assert.doesNotMatch(html, /Recorded CRM activity|lead-module-note-form/);
  app.configureTaskCentre(
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up', task_outcome: '', note: 'Meet tomorrow.', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Hot' }
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const mutation = app.requests.find(request => request.endpoint === '/api/leads/new-lead/task-centre');
  assert.equal(mutation?.method, 'POST');
  assert.equal(JSON.parse(mutation.body).recent.task_type, 'Call');
});

test('first task saves Recent and Next atomically for a linked lead without a customer note POST', async () => {
  const app = screen();
  app.state.screen = 'leads';
  app.state.leads = { items: [], loaded: true };
  app.setLeadTasks([]);
  await app.window.AureumTaskNavigation.openForRecord({ leadId: 'linked-lead', customerId: 'linked-customer', leadName: 'Lead Name', view: 'add' });
  app.configureTaskCentre(
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Arrange a visit.', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Hot' }
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const mutations = app.requests.filter(request => request.method === 'POST');
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].endpoint, '/api/leads/linked-lead/task-centre');
  assert.ok(mutations[0].headers['Idempotency-Key']);
  const payload = JSON.parse(mutations[0].body);
  assert.equal(payload.recent.task_type, 'Call');
  assert.equal(payload.recent.task_outcome, 'Connected');
  assert.match(payload.recent.notes, /Sales Remarks: Customer answered\./);
  assert.deepEqual(payload.recent.evidence_ids, []);
  assert.deepEqual(payload.next, {
    task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_channel: '', task_outcome: '',
    notes: 'Arrange a visit.', due_date: '2026-10-20', due_time: '14:30'
  });
  assert.equal(payload.temperature, 'Hot');
  assert.equal(app.state.drawer, null);
  assert.deepEqual(app.leadRefreshes, [{ my: false, force: true }]);
});

test('first task retains the draft on failure and retries the same idempotency key', async () => {
  const app = screen();
  app.state.screen = 'my-leads';
  app.state.leads = { items: [], loaded: true };
  app.setLeadTasks([]);
  await app.window.AureumTaskNavigation.openForRecord({ leadId: 'new-lead', leadName: 'New Lead', view: 'add' });
  const recent = { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' };
  const next = { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up', task_outcome: '', note: 'Meet again tomorrow.', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Cold' };
  app.configureTaskCentre(recent, next);
  app.failRequest('Atomic save unavailable', '/task-centre');
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const mutations = () => app.requests.filter(request => request.endpoint === '/api/leads/new-lead/task-centre');
  assert.equal(mutations().length, 1);
  assert.equal(app.state.drawer, 'create-followup');
  assert.match(app.statusRegion.textContent, /Atomic save unavailable/);
  assert.equal(app.recentTaskForm.values.note, 'Customer answered.');
  assert.equal(app.nextTaskForm.values.note, 'Meet again tomorrow.');
  assert.deepEqual(app.leadRefreshes, []);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(mutations().length, 2);
  assert.equal(mutations()[1].headers['Idempotency-Key'], mutations()[0].headers['Idempotency-Key']);
  assert.equal(app.state.drawer, null);
  assert.deepEqual(app.leadRefreshes, [{ my: true, force: true }]);
});

test('first terminal Recent task omits the invalid Next task', async () => {
  const app = screen();
  app.setLeadTasks([]);
  await app.window.AureumTaskNavigation.openForRecord({ leadId: 'terminal-lead', view: 'add' });
  app.configureTaskCentre(
    { task_type: 'Closed Won', task_action: 'Close Opportunity', task_subtype: 'Closed Won', task_outcome: 'Won', note: 'Contract signed.' },
    { task_type: 'Call', task_subtype: '', task_outcome: '', note: '', next_due_date: '', next_due_time: '', temperature: 'Very Hot' },
    { nextValid: false }
  );
  app.clickRecentTaskType('Closed Won');
  assert.equal(app.nextPanel.hidden, true, 'selecting a terminal Recent task hides Next Task');
  assert.equal(app.nextPanel.fields[0].disabled, true, 'Next Task inputs are disabled');
  assert.equal(app.nextPanel.fields[1].disabled, false, 'the temperature control remains available');
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const mutation = app.requests.find(request => request.endpoint === '/api/leads/terminal-lead/task-centre');
  assert.ok(mutation);
  assert.equal(mutation.method, 'POST');
  const payload = JSON.parse(mutation.body);
  assert.equal(payload.recent.task_outcome, 'Won');
  assert.equal(payload.next, null);
});

test('first Outside meeting stages evidence in lead scope before its atomic POST', async () => {
  const app = screen();
  app.setLeadTasks([]);
  await app.window.AureumTaskNavigation.openForRecord({ leadId: 'outside-lead', view: 'add' });
  const recent = { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done', note: 'Met the customer outside.' };
  const next = { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up', task_outcome: '', note: 'Meet tomorrow.', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Hot' };
  const evidenceFile = { name: 'meeting.jpg', type: 'image/jpeg', size: 2048 };
  app.configureTaskCentre(recent, next, { evidenceFile });
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const mutations = app.requests.filter(request => request.method === 'POST');
  assert.deepEqual(mutations.map(request => request.endpoint), [
    '/api/leads/outside-lead/task-centre/evidence', '/api/leads/outside-lead/task-centre'
  ]);
  assert.equal(mutations[0].body, evidenceFile);
  assert.deepEqual(JSON.parse(mutations[1].body).recent.evidence_ids, ['11111111-1111-4111-8111-111111111111']);
});

test('customer-only first task and Recent Task use customer Task Centre scope', async () => {
  const app = screen();
  for (const view of ['add', 'recent']) {
    assert.equal(await app.window.AureumTaskNavigation.openForRecord({ customerId: 'customer-only', view }), true);
    assert.equal(app.state.drawer, 'create-followup');
    assert.equal(app.state.followupModule.taskAnchor, 'recent');
    assert.match(app.drawer(), /id="followup-module-recent-form"[\s\S]*id="followup-module-reschedule-form"/);
    app.state.drawer = null;
  }
  await app.window.AureumTaskNavigation.openForRecord({ customerId: 'customer-only', view: 'add' });
  app.configureTaskCentre(
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up', task_outcome: '', note: 'Meet tomorrow.', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Hot' }
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const mutation = app.requests.find(request => request.endpoint === '/api/customers/customer-only/task-centre');
  assert.ok(mutation);
  assert.equal(mutation.method, 'POST');
});

test('customer-only Add Task resolves an active task beyond the loaded Follow-ups page', async () => {
  const app = screen();
  app.state.followups.items = [{ id: 'unrelated-task', customer_id: 'another-customer' }];
  app.setCustomerTasks([{ id: 'existing-customer-task', customer_id: 'customer-only', lifecycle_status: 'Pending', due_date: '2026-10-20' }]);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ customerId: 'customer-only', view: 'add' }), true);
  assert.equal(app.requests[0].endpoint, '/api/customers/customer-only/follow-ups');
  assert.deepEqual(app.opened, ['existing-customer-task']);
  assert.equal(app.state.drawer, 'followup');
});

test('Client follow-up composer remains a customer form when its customer has a linked lead', () => {
  const app = screen();
  app.state.customers = { items: [{ id: 'customer-1', full_name: 'Client One', assigned_agent_id: 'agent' }] };
  app.state.authUser = { id: 'agent' };
  app.window.openFollowupComposer({ lead_id: 'lead-1', customer_id: 'customer-1' });
  const html = app.drawer();
  assert.match(html, /New Client Follow-up/);
  assert.match(html, /<select name="customer_id" required>/);
  assert.match(html, /value="customer-1" selected/);
  assert.doesNotMatch(html, /Plan the first next task for this lead/);
});

test('All Leads lookup error never opens a new task from stale cached data', async () => {
  const app = screen();
  app.state.followups.items = [{ id: 'stale-task', lead_id: 'selected-lead', status: 'Pending' }];
  app.setLeadTasks([], new Error('Task lookup unavailable'));
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'selected-lead', view: 'add' }), false);
  assert.deepEqual(app.opened, []);
  assert.equal(app.state.drawer, 'followup');
  assert.match(app.drawer(), /Task lookup unavailable/);
});

test('All Leads does not create work for a closed lead even if a stale task looks active', async () => {
  const app = screen();
  app.setLeadTasks([{ id: 'stale-task', lifecycle_status: 'Pending', lead_status: 'Not Interested' }]);
  assert.equal(await app.window.AureumTaskNavigation.openForRecord({ leadId: 'selected-lead', leadStatus: 'Not Interested', view: 'add' }), false);
  assert.deepEqual(app.opened, []);
  assert.equal(app.state.drawer, 'followup');
  assert.match(app.drawer(), /This lead is closed/);
});

test('All Leads first task submits temperature through the lead Task Centre endpoint', async () => {
  const app = screen();
  app.setLeadTasks([]);
  await app.window.AureumTaskNavigation.openForRecord({ leadId: 'lead-1', customerId: 'customer-1', view: 'add' });
  app.configureTaskCentre(
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Arrange a meeting.', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Very Hot' }
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const mutation = app.requests.find(request => request.endpoint === '/api/leads/lead-1/task-centre');
  assert.ok(mutation);
  assert.equal(JSON.parse(mutation.body).temperature, 'Very Hot');
});

test('existing Task Centre save refreshes My Leads only after a successful atomic commit', async () => {
  const recent = { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' };
  const next = { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Next meeting arranged.', next_due_date: '2026-10-20', next_due_time: '15:00', temperature: 'Hot' };
  const app = screen();
  app.state.screen = 'my-leads';
  app.state.leads = { items: [], loaded: true };
  app.state.followupDetail = { data: { ...reminder('existing-task', '2026-10-20'), customer_id: 'customer' } };
  app.state.drawer = 'followup';
  app.configureTaskCentre(recent, next);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.deepEqual(app.leadRefreshes, [{ my: true, force: true }]);
  assert.equal(app.state.drawer, null);

  const failed = screen();
  failed.state.screen = 'my-leads';
  failed.state.leads = { items: [], loaded: true };
  failed.state.followupDetail = { data: { ...reminder('failed-task', '2026-10-20'), customer_id: 'customer' } };
  failed.state.drawer = 'followup';
  failed.configureTaskCentre(recent, next);
  failed.failRequest('Atomic save unavailable', '/task-centre');
  failed.clickTaskCentreSave();
  await failed.flushTaskCentreSave();
  assert.deepEqual(failed.leadRefreshes, []);
  assert.equal(failed.state.drawer, 'followup');
  assert.match(failed.statusRegion.textContent, /Atomic save unavailable/);
});

test('terminal task hydration and saves preserve temperature and the selected Next disposition', async () => {
  const hydrated = screen();
  hydrated.state.followupDetail = { data: { ...reminder('closed-won-hydrated', '2026-10-20'), task_type: 'Closed Won', task_subtype: 'Closed Won', task_outcome: 'Won', lead_temperature: 'very_hot' }, notes: [], activity: [], followUps: [] };
  hydrated.state.drawer = 'followup';
  const hydratedHtml = hydrated.drawer();
  assert.match(hydratedHtml, /Closed task/);
  assert.match(hydratedHtml, />Read only</);
  assert.match(hydratedHtml, /data-followup-hub-action="add"[^>]*disabled aria-disabled="true"/);
  assert.doesNotMatch(hydratedHtml, /id="followup-module-recent-form"|id="followup-module-reschedule-form"|data-followup-module-save-task-centre/);

  hydrated.configureTaskCentre(
    { task_type: 'Closed Won', task_action: 'Close Opportunity', task_subtype: 'Closed Won', task_outcome: 'Won', note: 'Agreement signed.' },
    { task_type: 'Call', task_subtype: '', task_outcome: '', note: '', next_due_date: '', next_due_time: '', temperature: 'Very Hot' },
    { nextValid: false }
  );
  hydrated.clickTaskCentreSave();
  await hydrated.flushTaskCentreSave();
  const wonPayload = JSON.parse(hydrated.requests[0].body);
  assert.equal(wonPayload.next, null);
  assert.equal(wonPayload.temperature, 'Very Hot');
  assert.equal(wonPayload.terminal_disposition, undefined);

  const terminal = screen();
  terminal.state.followupDetail = { data: { ...reminder('next-terminal', '2026-10-20') } };
  terminal.configureTaskCentre(
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested', note: 'Customer was marked Not Interested.', next_due_date: '', next_due_time: '', temperature: 'Cold' }
  );
  terminal.clickTaskCentreSave();
  await terminal.flushTaskCentreSave();
  const terminalPayload = JSON.parse(terminal.requests[0].body);
  assert.equal(terminalPayload.next, null);
  assert.deepEqual(terminalPayload.terminal_disposition, {
    task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested',
    notes: 'Customer was marked Not Interested.'
  });
  assert.equal(terminalPayload.temperature, 'Cold');

  const emptyRemarks = screen();
  emptyRemarks.state.followupDetail = { data: { ...reminder('next-terminal-empty', '2026-10-20') } };
  emptyRemarks.configureTaskCentre(
    { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested', note: '', next_due_date: '', next_due_time: '', temperature: 'Cold' },
    { nextValid: false }
  );
  emptyRemarks.clickTaskCentreSave();
  await emptyRemarks.flushTaskCentreSave();
  assert.equal(emptyRemarks.requests.length, 0);
  assert.match(emptyRemarks.statusRegion.textContent, /required Next Task/i);
});

test('mixed-source History keeps legacy events, excludes pending copies and deduplicates by event and actor', () => {
  const app = screen();
  app.window.__AUREUM_API_BASE_URL__ = 'https://api.example.test/';
  const message = 'SMS was delivered to the customer.\nSales Remarks: Payment reminder shared.';
  app.state.followupDetail = {
    data: { ...reminder('mixed-history', '2026-10-20'), customer_id: 'customer', lead_temperature: 'very_cold' },
    activity: [
      { activity_type: 'Message', description: message, user_name: 'Agent One', created_at: '2026-10-19T10:00:00Z', metadata: { note_id: 'note-1', task_type: 'Message', task_channel: 'SMS', task_outcome: 'Delivered', task_evidence_ids: ['22222222-2222-4222-8222-222222222222'], temperature_at_event: 'very_hot' } },
      { activity_type: 'Meeting', description: 'Same meeting text.', user_name: 'Agent One', created_at: '2026-10-19T09:00:00Z', metadata: { task_type: 'Meeting', task_outcome: 'Done' } },
      { activity_type: 'Meeting', description: 'Same meeting text.', user_name: 'Agent Two', created_at: '2026-10-19T09:00:01Z', metadata: { task_type: 'Meeting', task_outcome: 'Done' } }
    ],
    timeline: [
      { activity_type: 'Message', description: message, user_name: 'Agent One', created_at: '2026-10-19T10:00:01Z', metadata: { note_id: 'note-1', task_type: 'Message', task_channel: 'SMS', task_outcome: 'Delivered' } },
      { activity_type: 'followup_missed', description: 'Follow-up missed because the customer was unavailable.', user_name: 'Agent One', created_at: '2026-10-18T08:00:00Z' },
      { activity_type: 'Follow-up cancelled', description: 'Follow-up cancelled after a duplicate was found.', user_name: 'Agent Two', created_at: '2026-10-18T07:00:00Z' },
      { activity_type: 'followup_rescheduled', description: 'Follow-up rescheduled at the customer request.', user_name: 'Agent Three', created_at: '2026-10-18T06:00:00Z' },
      { activity_type: 'followup_completed', description: 'Follow-up completed after the signed form arrived.', user_name: 'Agent Four', created_at: '2026-10-18T05:00:00Z' }
    ],
    notes: [
      { id: 'note-1', note: 'Payment reminder shared.', user_name: 'Agent One', created_at: '2026-10-19T10:00:02Z' },
      { id: 'note-2', note: 'Standalone preparation note.', user_name: 'Agent Three', created_at: '2026-10-18T09:00:00Z' }
    ],
    followUps: [
      { follow_up_type: 'Phone call', lifecycle_status: 'Completed', created_at: '2026-10-01T08:00:00Z', completed_at: '2026-10-17T09:00:00Z', updated_at: '2026-10-18T09:00:00Z', notes: 'Legacy completed call.', assigned_agent: 'Agent Four', temperature: 'very_cold' },
      { follow_up_type: 'Booking Follow-up', lifecycle_status: 'Completed', completed_at: '2026-10-16T09:00:00Z', notes: 'Legacy booking meeting.', assigned_agent: 'Agent Five' },
      { follow_up_type: 'Phone call', lifecycle_status: 'Pending', notes: 'Pending task copy.', updated_at: '2026-10-20T09:00:00Z' }
    ]
  };
  app.state.drawer = 'followup';
  app.clickDrawerView('history');
  const html = app.drawer();
  assert.equal((html.match(/Payment reminder shared\./g) || []).length, 1);
  assert.equal((html.match(/Same meeting text\./g) || []).length, 2, 'identical events by different agents remain distinct');
  assert.match(html, /Message · SMS · Delivered/);
  assert.match(html, />Very Hot<\/span>/);
  assert.doesNotMatch(html, /Very Cold<\/span>|very_cold/);
  assert.match(html, /22222222-2222-4222-8222-222222222222/);
  assert.match(html, /https:\/\/api\.example\.test\/api\/follow-up-evidence\/22222222-2222-4222-8222-222222222222/);
  assert.match(html, /Recorded note/);
  assert.match(html, /Legacy completed call/);
  assert.match(html, /Legacy booking meeting/);
  for (const reason of ['customer was unavailable', 'duplicate was found', 'customer request', 'signed form arrived']) assert.match(html, new RegExp(reason));
  assert.doesNotMatch(html, /Pending task copy/);
  assert.match(html, /Oct 17, 2026/, 'completed follow-up uses completed_at instead of created_at or updated_at');
  app.clickHistoryTask('Call');
  const callHistory = app.drawer();
  assert.match(callHistory, /Legacy completed call/);
  assert.doesNotMatch(callHistory, /customer was unavailable|duplicate was found|customer request|signed form arrived/);
  app.clickHistoryTask('Meeting');
  assert.match(app.drawer(), /Legacy booking meeting/);
  app.clickHistoryTask('Message');
  assert.match(app.drawer(), /Payment reminder shared/);
});

test('Task Centre failures and dirty tab guards preserve draft fields without a global rerender', async () => {
  const app = screen();
  const file = { name: 'meeting.png', type: 'image/png', size: 2048 };
  const recent = { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done', note: 'Keep recent remarks.' };
  const next = { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Meeting with the client was arranged.', next_due_date: '2026-10-21', next_due_time: '11:00', temperature: 'Hot' };
  app.state.followupDetail = { data: { ...reminder('draft-preservation', '2026-10-20') } };
  app.state.drawer = 'followup';
  app.configureTaskCentre(recent, next, { evidenceFile: file });
  app.failRequest('<img src=x onerror=alert(1)>', '/evidence');
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(app.statusRegion.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(app.renderCount, 0);
  assert.equal(app.recentTaskForm.values.note, 'Keep recent remarks.');
  assert.equal(app.nextTaskForm.values.next_due_date, '2026-10-21');
  assert.equal(app.nextTaskForm.values.temperature, 'Hot');
  assert.equal(app.recentTaskForm.querySelector('[data-followup-evidence-input]').files[0], file);

  app.recentTaskForm.dataset.followupBaseline = '[]';
  app.clickDrawerView('history');
  assert.equal(app.state.followupModule.drawerView, 'task');
  assert.equal(app.statusRegion.textContent, 'Save or cancel changes first.');
  assert.equal(app.renderCount, 0);
});

test('dirty Task Centre close paths preserve drafts until the user explicitly discards', () => {
  const app = screen();
  const evidence = { name: 'outside-meeting.png', type: 'image/png', size: 2048 };
  app.state.followupDetail = { data: { ...reminder('dirty-close', '2026-10-20') } };
  app.state.drawer = 'followup';
  app.configureTaskCentre(
    { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done', note: 'Keep these remarks.' },
    { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', note: 'Call tomorrow.', next_due_date: '2026-10-21', next_due_time: '11:00', temperature: 'Hot' },
    { evidenceFile: evidence }
  );

  const closeButton = app.clickClose();
  assert.equal(app.state.drawer, 'followup');
  assert.equal(app.discardPrompt.hidden, false);
  assert.equal(app.discardPrompt.attributes['aria-hidden'], 'false');
  assert.equal(app.discardContinueButton.focused, true);
  assert.equal(app.recentTaskForm.values.note, 'Keep these remarks.');
  assert.equal(app.recentTaskForm.querySelector('[data-followup-evidence-input]').files[0], evidence);

  app.clickDiscardAction('continue');
  assert.equal(app.discardPrompt.hidden, true);
  assert.equal(closeButton.focused, true);
  assert.equal(app.state.drawer, 'followup');

  app.pressEscape();
  assert.equal(app.discardPrompt.hidden, false, 'Escape uses the same unsaved-changes guard');
  app.pressEscape();
  assert.equal(app.discardPrompt.hidden, true, 'Escape on the confirmation returns to editing');
  assert.equal(app.state.drawer, 'followup');

  app.clickClose();
  app.clickDiscardAction('discard');
  assert.equal(app.state.drawer, null);
});

test('unsaved-changes confirmation can save atomically and clean drawers close immediately', async () => {
  const app = screen();
  const evidence = { name: 'outside-meeting.jpg', type: 'image/jpeg', size: 1024 };
  app.state.followupDetail = { data: { ...reminder('dirty-save', '2026-10-20') } };
  app.state.drawer = 'followup';
  app.configureTaskCentre(
    { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done', note: 'Meeting completed.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Meet again.', next_due_date: '2026-10-21', next_due_time: '11:00', temperature: 'Hot' },
    { evidenceFile: evidence }
  );
  app.clickClose();
  app.clickDiscardAction('save');
  await app.flushTaskCentreSave();
  assert.equal(app.requests.filter(request => request.endpoint.endsWith('/evidence')).length, 1);
  assert.equal(app.requests.filter(request => request.endpoint.endsWith('/task-centre')).length, 1);
  assert.equal(app.state.drawer, null);

  const clean = screen();
  clean.state.drawer = 'followup';
  clean.clickClose();
  assert.equal(clean.state.drawer, null);
  assert.equal(clean.discardPrompt.hidden, true);
});

test('New Client Follow-up drafts use the same unsaved-changes protection', () => {
  const app = screen();
  app.state.drawer = 'create-followup';
  const form = app.configureCreateForm({
    customer_id: 'customer', task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '',
    note: 'Do not lose this schedule.', next_due_date: '2026-10-21', next_due_time: '11:00'
  });
  form.dataset.followupBaseline = '[]';

  app.clickClose();
  assert.equal(app.state.drawer, 'create-followup');
  assert.equal(app.discardPrompt.hidden, false);
  assert.equal(form.values.note, 'Do not lose this schedule.');
  app.clickDiscardAction('continue');
  assert.equal(app.state.drawer, 'create-followup');
  assert.equal(app.discardPrompt.hidden, true);
});

test('stale refresh errors keep rows visible with a safe retry banner and freshness time', () => {
  const app = screen(undefined, [reminder('stale-result', '2026-10-20')]);
  app.state.followups.error = '<img src=x onerror=alert(1)>';
  app.state.followups.lastSuccessfulAt = Date.parse('2026-10-19T10:30:00+05:00');
  const html = app.render();
  assert.match(html, /followup-stale-banner/);
  assert.match(html, /Could not refresh Follow-ups/);
  assert.match(html, /last updated/);
  assert.match(html, /data-followup-module-reload/);
  assert.match(html, /Open tasks for stale-result/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/);

  const shell = fs.readFileSync(path.join(ROOT, 'frontend/app-shell.js'), 'utf8');
  assert.match(shell, /lastSuccessfulAt:\s*Date\.now\(\)/);
  assert.match(shell, /followups:\s*\{\s*loading:\s*false,\s*error:\s*'',\s*items:\s*\[\],\s*lastSuccessfulAt:\s*0\s*\}/);
});

test('one prioritized temperature replaces lifecycle status-tag controls', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('followup', '2026-10-18'), lead_temperature: 'Hot', followup_tags: ['Qualified', 'Follow-up'] } };
  app.state.drawer = 'followup';
  const html = app.drawer();
  assert.match(html, /name="temperature" value="Hot"/);
  const temperatures = [...html.matchAll(/data-followup-temperature="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(temperatures, ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold']);
  assert.doesNotMatch(html, /name="followup_tag"|name="followup_tags"|>Qualified<|>Visit Scheduled</);
  app.configureTaskCentre(
    { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', note: 'Agreed the next visit.', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Very Hot' }
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const payload = JSON.parse(app.requests[0].body);
  assert.equal(payload.temperature, 'Very Hot');
  assert.equal(JSON.stringify(payload).includes('followup_tag'), false);
});

test('single Task Centre Save and History notes use their intended workflow endpoints', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('followup', '2026-10-18'), customer_id: 'customer' } };
  app.state.drawer = 'followup';
  const recent = { note: 'Customer confirmed the latest requirement.', task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested' };
  const next = { note: 'Meeting with the client was arranged.', task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_outcome: '', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Cold' };
  const button = app.configureTaskCentre(recent, next);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(button.disabled, false);
  assert.equal(app.requests[0].endpoint, '/api/follow-ups/followup/task-centre');
  assert.equal(app.requests[0].method, 'PATCH');
  assert.deepEqual(JSON.parse(app.requests[0].body), {
    recent: { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_channel: '', task_outcome: 'Interested', notes: 'Customer answered the call and is interested in the property.\nSales Remarks: Customer confirmed the latest requirement.', evidence_ids: [] },
    next: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_channel: '', task_outcome: '', notes: 'Meeting with the client was arranged.', due_date: '2026-10-20', due_time: '14:30' },
    temperature: 'Cold'
  });
  assert.equal(app.state.drawer, null);
  const requestCount = app.requests.length;
  await app.submit('followup-module-note-form', { note: 'Must not be posted.' });
  assert.equal(app.requests.length, requestCount, 'the retired History notes form has no submit route');
});

test('single Task Centre Save sends canonical next-task metadata without legacy type leakage', async () => {
  const app = screen();
  app.state.role = 'SALES_MANAGER';
  app.state.followupDetail = { data: { ...reminder('followup', '2026-10-18'), customer_id: 'customer' } };
  app.state.drawer = 'followup';
  const task = {
    note: 'Meeting follow-up was scheduled.',
    customer_contacted: 'true',
    next_followup_days: 'custom',
    next_due_date: '2026-10-20',
    next_due_time: '14:30',
    type: 'WhatsApp',
    follow_up_type: 'WhatsApp',
    task_type: 'Meeting',
    task_action: 'Arrange Meeting',
    task_subtype: 'Follow-up',
    task_channel: '',
    task_outcome: ''
  };
  app.configureTaskCentre(
    { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    task
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const payload = JSON.parse(app.requests[0].body);
  assert.deepEqual(payload.next, {
    task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up', task_channel: '', task_outcome: '',
    notes: 'Meeting follow-up was scheduled.',
    due_date: '2026-10-20', due_time: '14:30'
  });
  assert.equal(payload.next.type, undefined);
  assert.equal(payload.next.follow_up_type, undefined);
});

test('background refresh cannot replace a follow-up form while an agent is typing or saving', () => {
  const app = screen();
  app.state.ready = true;
  app.state.screen = 'follow-ups';
  app.state.drawer = null;
  app.document.hidden = false;
  assert.equal(app.canAutoRefresh(), true, 'an idle list may refresh');

  app.state.drawer = 'followup';
  assert.equal(app.canAutoRefresh(), false, 'an open note drawer must block refresh');

  app.state.drawer = null;
  app.document.activeElement = { matches: selector => selector.includes('textarea') };
  assert.equal(app.canAutoRefresh(), false, 'typing in an editable field must block refresh');

  app.document.activeElement = null;
  app.window.__aureumFollowupSaveInProgress = true;
  assert.equal(app.canAutoRefresh(), false, 'an in-flight save must block refresh');
});


test('Additional Filters lists task counts from the contextual server facet and composes with workflow and temperature', () => {
  const items = [
    { ...reminder('First connected', '2026-10-20'), workflow_status: 'arrange_meeting', lead_temperature:'hot', recorded_task_type:'Call', recorded_task_subtype:'Answered', recorded_task_outcome:'Connected' },
    { ...reminder('Second connected', '2026-10-20'), workflow_status: 'arrange_meeting', lead_temperature:'cold', recorded_task_type:'Call', recorded_task_subtype:'Answered', recorded_task_outcome:'Connected' },
    { ...reminder('Busy client', '2026-10-21'), workflow_status: 'meet_client', lead_temperature:'hot', recorded_task_type:'Call', recorded_task_subtype:'Not answered', recorded_task_outcome:'Busy' },
    { ...reminder('Client met', '2026-10-20'), workflow_status: 'meet_client', lead_temperature:'hot', recorded_task_type:'Meeting', recorded_task_subtype:'Company', recorded_task_outcome:'Done' },
    { ...reminder('Pending only', '2026-10-21'), workflow_status: 'follow_up', lead_temperature:'hot', pending_task_type:'Call', recorded_task_type:'' }
  ];
  const app = screen(undefined, items);
  const filters = app.state.followupModule;
  const chip = (html, level, value) => Array.from(html.matchAll(/<button[^>]*data-followup-module-recorded-task-(type|subtype|outcome)="([^"]*)"[^>]*>[\s\S]*?<\/button>/g)).find(match => match[1] === level && match[2] === value)?.[0];
  const count = (html, level, value) => chip(html,level,value)?.match(/data-followup-recorded-count>([^<]+)<\/span>/)?.[1];
  let html = app.render();
  assert.match(html, /data-followup-module-additional-filters-toggle aria-expanded="false"/);
  assert.doesNotMatch(html, /data-followup-module-recorded-task-type=/);
  app.toggleAdditionalFilters();
  html = app.render();
  assert.match(html, /data-followup-module-additional-filters-toggle aria-expanded="true"/);
  assert.equal(count(html,'type',''),'5');
  assert.equal(count(html,'type','Call'),'3');
  assert.equal(count(html,'type','Meeting'),'1');
  assert.equal(count(html,'type','Unrecorded'),'1');
  assert.doesNotMatch(html, /data-followup-module-recorded-task-subtype=/);
  filters.pagination.page = 2;
  app.clickRecordedTask('type','Call');
  assert.equal(filters.pagination.page,1);
  assert.equal(filters.recordedTaskType,'Call');
  assert.equal(app.state.followups.meta.total,3);
  html = app.render();
  assert.match(chip(html,'type','Call'), /aria-pressed="true"/);
  assert.equal(count(html,'subtype','Answered'),'2');
  assert.equal(count(html,'subtype','Not answered'),'1');
  assert.equal(count(html,'outcome','Connected'),'2');
  app.clickRecordedTask('subtype','Answered');
  app.clickRecordedTask('outcome','Connected');
  assert.equal(app.state.followups.meta.total,2);
  assert.ok(app.state.followups.items.every(item => item.recorded_task_subtype === 'Answered' && item.recorded_task_outcome === 'Connected'));
  assert.match(app.render(), /aria-label="3 active task filters"/);
  app.changeWorkflowStatus('arrange_meeting');
  app.clickTemperature('hot');
  assert.equal(app.state.followups.meta.total,1);
  assert.equal(app.state.followups.items[0].customer,'First connected');
  html = app.render();
  assert.equal(count(html,'type',''),'1');
  assert.equal(count(html,'outcome','Connected'),'1');
  app.clickTemperature('');
  app.changeWorkflowStatus('');
  app.clickRecordedTask('subtype','Not answered');
  assert.equal(filters.recordedTaskOutcome,'');
  assert.equal(app.state.followups.meta.total,1);
  assert.match(app.render(), /Open tasks for Busy client/);
  app.clickRecordedTask('outcome','Busy');
  app.clickRecordedTask('type','Meeting');
  assert.equal(filters.recordedTaskSubtype,'');
  assert.equal(filters.recordedTaskOutcome,'');
  assert.equal(count(app.render(),'subtype','Company'),'1');
  app.clickRecordedTask('type','Unrecorded');
  assert.equal(app.state.followups.meta.total,1);
  html = app.render();
  assert.match(html, /Open tasks for Pending only/);
  assert.doesNotMatch(html, /data-followup-module-recorded-task-subtype=|data-followup-module-recorded-task-outcome=/);
  app.clearFollowupFilters();
  assert.equal(filters.recordedTaskType,'');
  assert.equal(filters.recordedTaskSubtype,'');
  assert.equal(filters.recordedTaskOutcome,'');
  assert.equal(filters.additionalFiltersExpanded,false);
  assert.equal(app.state.followups.meta.total,5);
  assert.equal(app.requests.length,0,'filter interactions do not mutate tasks');
});

test('recorded task chips never show stale numbers or previous mismatched rows during request failures or date scope changes', () => {
  const app = screen(undefined,[{ ...reminder('Recorded previous call','2026-10-20'), recorded_task_type:'Call', recorded_task_subtype:'Answered', recorded_task_outcome:'Connected' }]);
  app.state.role = 'SALES_MANAGER';
  app.load();
  app.toggleAdditionalFilters();
  assert.match(app.render(), /data-followup-module-recorded-task-type="Call"[^>]*><span>Call<\/span><span[^>]*data-followup-recorded-count>1</);
  app.state.followupModule.recordedTaskType = 'Meeting';
  app.state.followups.loading = true;
  let html = app.render();
  assert.match(html,/Applying recorded task filters/);
  assert.doesNotMatch(html,/Open tasks for Recorded previous call/);
  assert.match(html,/data-followup-module-recorded-task-type="Call"[^>]*><span>Call<\/span><span[^>]*data-followup-recorded-count>[-\u2014]</);
  app.state.followups.loading = false;
  app.state.followups.error = 'request failed';
  html = app.render();
  assert.match(html,/Unable to apply the selected recorded task filters/);
  assert.match(html,/data-followup-module-reload>Retry/);
  assert.doesNotMatch(html,/Open tasks for Recorded previous call/);
  app.load();
  assert.equal(app.state.followups.meta.total,0);
  assert.match(app.render(),/No follow-ups match the selected recorded task filters/);
  app.clickRecordedTask('type','Call');
  assert.match(app.render(),/Open tasks for Recorded previous call/);
  app.window.AureumPagination = { render: () => '<div data-fixture-pager>Pager</div>' };
  for (const [key, value] of [['selectedDate', '2026-10-22'], ['date', 'today'], ['city', 'Lahore'], ['agentId', 'agent-2']]) {
    app.state.followupModule[key] = value;
    app.state.followups.loading = true;
    html = app.render();
    assert.match(html, /Refreshing the selected follow-up scope/);
    assert.doesNotMatch(html, /Open tasks for Recorded previous call|data-fixture-pager/);
    assert.match(html, /<span>All follow-ups<\/span><small>Current view<\/small><strong>[-\u2014]<\/strong>/);
    assert.match(html,/data-followup-module-recorded-task-type="Call"[^>]*><span>Call<\/span><span[^>]*data-followup-recorded-count>[-\u2014]</,'counts from the previous scope are not reused');
    app.state.followups.loading = false;
    app.state.followups.error = 'scope request failed';
    html = app.render();
    assert.match(html, /Unable to refresh the selected follow-up scope/);
    assert.match(html, /scope request failed/);
    assert.match(html, /data-followup-module-reload>Retry/);
    assert.doesNotMatch(html, /Open tasks for Recorded previous call|Showing results last updated|data-fixture-pager/);
    app.load();
    assert.equal(app.state.followups.meta.total,0);
    assert.doesNotMatch(app.render(), /Open tasks for Recorded previous call/);
    app.state.followupModule[key] = key === 'date' ? 'all' : '';
    app.load();
    assert.match(app.render(), /Open tasks for Recorded previous call/);
    assert.match(app.render(), /data-fixture-pager/);
  }
});
