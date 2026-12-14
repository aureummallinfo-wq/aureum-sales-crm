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
  const opened = [];
  const copied = [];
  const toasts = [];
  const statusRegion = { textContent: '', hidden: true, dataset: {} };
  let renderCount = 0;
  let requestFailure = null;
  let searchInput;
  let recentTaskForm;
  let nextTaskForm;
  let taskCentreSaveButton;
  let deferredRequest;
  const document = {
    addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
    querySelector(selector) {
      if (selector === '[data-followup-module-search]') return searchInput;
      if (selector === '#followup-module-recent-form') return recentTaskForm;
      if (selector === '#followup-module-reschedule-form') return nextTaskForm;
      if (selector === '[data-followup-module-save-task-centre]') return taskCentreSaveButton;
      if (selector === '[data-followup-task-centre-status]') return statusRegion;
      return null;
    }
  };
  const state = { role: 'SALES_AGENT', followups: { items }, ready: false };
  const window = { navigator: { clipboard: { writeText: async value => { copied.push(value); } } } };
  const context = vm.createContext({
    window, document, state, Date: Clock, setInterval: () => {},
    navigator: window.navigator,
    openFollowup: id => { opened.push(id); state.drawer = 'followup'; },
    apiFetch: async (endpoint, options) => {
      requests.push({ endpoint, ...options });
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
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'frontend/shared/followup-message-format.js'), 'utf8'), context);
  for (const file of [
    'constants/followup-options.js', 'utils/followup-overdue-utils.js',
    'utils/followup-metrics-utils.js', 'utils/followup-note-ui.js', 'followups-module.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'frontend/features/follow-ups', file), 'utf8'), context);
  }
  window.AureumFollowUpRuntime.render();
  const taskForm = (id, values, valid = true, evidenceFile = null) => {
    const evidenceInput = { files: evidenceFile ? [evidenceFile] : [], focus() { this.focused = true; } };
    const fields = {
      '[data-followup-task-fields]': { dataset: { followupMode: id === 'followup-module-recent-form' ? 'recent' : 'next' } },
      '[data-followup-task-type]': { value: values.task_type || '' },
      '[data-followup-task-action]': { value: values.task_action || values.task_type || '' },
      '[data-followup-task-subtype]': { value: values.task_subtype || '' },
      '[data-followup-task-channel]': { value: values.task_channel || '' },
      '[data-followup-task-outcome]': { value: values.task_outcome || '' },
      '[data-followup-evidence-input]': evidenceInput
    };
    return {
      id,
      values,
      dataset: {},
      matches: selector => selector.includes(`#${id}`),
      reportValidity: () => valid,
      querySelector: selector => fields[selector] || null
    };
  };
  const configureTaskCentre = (recentValues, nextValues, { recentValid = true, nextValid = true, evidenceFile = null } = {}) => {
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
  const clickTaskCentreSave = () => {
    const target = { closest: selector => selector === '[data-followup-module-save-task-centre]' ? taskCentreSaveButton : null };
    for (const listener of listeners.click) listener({ preventDefault() {}, target });
    return taskCentreSaveButton;
  };
  return {
    state, requests, opened, copied, toasts, window, document, statusRegion,
    get renderCount() { return renderCount; },
    render: window.AureumFollowUpRuntime.render,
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
    async clickCopy(phone) {
      const button = { dataset: { followupModuleCopyPhone: '', phone } };
      await Promise.all(listeners.click.map(listener => listener({ preventDefault() {}, stopPropagation() {}, target: { closest: selector => selector === '[data-followup-module-copy-phone]' ? button : null } })));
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
    get recentTaskForm() { return recentTaskForm; },
    get nextTaskForm() { return nextTaskForm; },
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
    clickMonth(direction) {
      const button = { dataset: { followupModuleMonth: direction } };
      for (const listener of listeners.click) listener({ target: { closest: selector => selector === '[data-followup-module-month]' ? button : null } });
    },
    search(value, start, end, direction) {
      const input = { value, selectionStart: start, selectionEnd: end, selectionDirection: direction, matches: selector => selector === '[data-followup-module-search]' };
      for (const listener of listeners.input) listener({ target: input });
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
    const html = app.render();
    assert.match(html, /Open tasks for due-tomorrow/);
    assert.doesNotMatch(html, /Open tasks for due-today/);
  }
});

test('search keeps keyboard focus and selection while filtering customer rows', () => {
  const app = screen(undefined, [reminder('Ahmed Khan', '2026-10-20'), reminder('Sara Malik', '2026-10-20')]);
  const input = app.search('Ahmed', 2, 4, 'backward');
  assert.equal(input.focused, true);
  assert.deepEqual(input.selection, [2, 4, 'backward']);
  assert.match(app.render(), /Open tasks for Ahmed Khan/);
  assert.doesNotMatch(app.render(), /Open tasks for Sara Malik/);
});

test('approved follow-up table exposes the final columns, masked number actions and Add New Task without retired controls', async () => {
  const app = screen(undefined, [
    { ...reminder('Zulu Customer', '2026-10-20'), id: 'zulu', phone: '0300-1234567' },
    { ...reminder('Alpha Customer', '2026-10-21'), id: 'alpha', phone: '0311-7654321' }
  ]);
  let html = app.render();
  const headings = [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)]
    .map(match => match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
  assert.deepEqual(headings, ['Name', 'Number', 'Recent Task', 'Last Activity Date', 'Status', 'Last Activity', 'Assigned Agent', 'Add New Task']);

  assert.doesNotMatch(html, /data-followup-module-sort/);
  assert.doesNotMatch(html, /data-followup-module-sort-direction/);
  assert.doesNotMatch(html, />Sort by\s*</);
  assert.doesNotMatch(html, /followup-filter-more/);
  assert.doesNotMatch(html, />More filters</);

  const phoneCell = html.match(/<td\b[^>]*data-followup-phone[^>]*>[\s\S]*?<\/td>/)?.[0];
  assert.ok(phoneCell, 'Number cell must expose a stable accessibility contract');
  assert.match(phoneCell, /data-followup-phone-mask/);
  assert.match(phoneCell, /class="[^"]*followup-phone-info/);
  assert.match(phoneCell, /data-followup-module-copy-phone/);
  assert.match(phoneCell, /data-phone="0300-1234567"/);
  const maskedText = phoneCell.match(/data-followup-phone-mask[^>]*>([^<]+)</)?.[1];
  assert.ok(maskedText && maskedText !== '0300-1234567', 'full phone must not be visible in the table');
  assert.match(html, /data-followup-module-add-task="alpha"/);
  await app.clickCopy('0300-1234567');
  assert.deepEqual(app.copied, ['0300-1234567']);

  app.state.followupDetail = { data: reminder('Alpha Customer', '2026-10-21') };
  app.clickAddTask('alpha');
  assert.deepEqual(app.opened, ['alpha']);
});

test('international number masks preserve the complete E.164 calling code', () => {
  const app = screen(undefined, [
    { ...reminder('UAE Customer', '2026-10-20'), phone: '+971501234567' },
    { ...reminder('Pakistan Customer', '2026-10-20'), phone: '+923001234567' }
  ]);
  const html = app.render();
  assert.match(html, /data-followup-phone-mask>\+971/);
  assert.match(html, /data-followup-phone-mask>\+92/);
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
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.meetingNextSubtypes), ['Meet Client', 'Follow-up', 'Not Interested Client']);
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.temperatures), ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold']);
  assert.deepEqual(Object.keys(app.window.AureumFollowUpConstants.noteTemplates), ['WhatsApp', 'SMS', 'Email', 'Catalogue']);
  assert.ok(Object.values(app.window.AureumFollowUpConstants.noteTemplates).every(template => template.includes('Sales Remarks:')));

  app.state.followupModule.date = 'overdue';
  const html = app.render();
  assert.doesNotMatch(html, /data-followup-module-overdue-type/);
  assert.doesNotMatch(html, />All overdue</);
  for (const label of ['Call', 'Meeting', 'Message']) assert.match(html, new RegExp(`>${label}<`));
  assert.doesNotMatch(html, /data-followup-module-task-type/);
  assert.doesNotMatch(html, /followup-filter-more/);
});

test('follow-up screen uses one compact summary and the grouped Figma filter layout', () => {
  const app = screen();
  const html = app.render();
  assert.match(html, /followup-command-summary/);
  assert.match(html, /Follow-up command center/);
  assert.equal((html.match(/followup-command-summary/g) || []).length, 1);
  assert.match(html, /Salesperson portal report/i);
  assert.match(html, /<h2>Follow-up command center<\/h2>/);
  assert.match(html, /Review overdue and upcoming work, then filter the report by client scope and city\./);
  const hero = html.slice(html.indexOf('followup-command-summary'), html.indexOf('followup-registry-card'));
  assert.equal((hero.match(/followup-summary-stat/g) || []).length, 4);
  for (const date of ['all', 'overdue', 'today', 'tomorrow']) assert.match(hero, new RegExp(`data-followup-module-hero-date="${date}"`));
  assert.match(hero, /data-followup-module-clear/);
  assert.ok(html.indexOf('followup-command-summary') < html.indexOf('followup-registry-card'));
  for (const label of ['All follow-ups', 'Overdue', 'Today', 'Tomorrow']) assert.match(html, new RegExp(`>${label}<`));
  assert.match(html, /data-followup-module-task-group="Call"/);
  assert.match(html, /data-followup-module-task-group="Meeting"/);
  assert.match(html, /data-followup-module-task-group="Message"/);
  assert.match(html, /data-followup-module-status-filter/);
  assert.match(html, />All statuses</);
  assert.match(html, />All clients</);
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
  let html = app.render();
  assert.match(html, /class="empty-state followup-context-empty"/);
  assert.match(html, /No follow-ups for yesterday\./);

  app.state.followupModule.date = 'overdue';
  app.state.followupModule.overdueType = 'Meeting';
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
  const html = app.render();
  for (const id of ['arrange-task', 'meet-task', 'general-task']) assert.match(html, new RegExp(`Open tasks for ${id}`));
  for (const id of ['call-task', 'message-task']) assert.doesNotMatch(html, new RegExp(`Open tasks for ${id}`));
});

test('follow-up drawer keeps Recent Task above Next Pending Task in one continuous Task view and keeps full History separate', () => {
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
  assert.ok(html.indexOf('Recent Task') < html.indexOf('Next Pending Task'));
  assert.match(html, /id="followup-module-recent-form"/);
  assert.equal((html.match(/data-followup-module-save-task-centre/g) || []).length, 1, 'Task Centre must expose one Save action');
  assert.match(html, /data-followup-module-save-task-centre>Save<\/button>/);
  assert.doesNotMatch(html, /Save changes|Save Next Task/);
  assert.ok(html.indexOf('id="followup-module-reschedule-form"') < html.indexOf('data-followup-module-save-task-centre'), 'the one Save action belongs below both task editors');
  const recentTaskMarkup = html.slice(html.indexOf('Recent Task'), html.indexOf('Next Pending Task'));
  assert.doesNotMatch(recentTaskMarkup, /<time|2026-\d{2}-\d{2}/, 'Recent Task must not repeat an activity date/time');
  assert.doesNotMatch(html, /Complete customer history/);
  assert.doesNotMatch(html, /Message history/);
  assert.doesNotMatch(html, /Notes &(?:amp;)? remarks/);
  assert.match(html, /id="followup-module-reschedule-form"/);
  for (const label of ['Call', 'Meeting', 'Message', 'Closed Won', 'Meet Client', 'Follow-up', 'Closed Lost \/ Not Interested Client']) assert.match(html, new RegExp(`>${label}<`));
  assert.match(html, /name="follow_up_type" value="Meeting" data-followup-legacy-follow-up-type/);
  for (const channel of ['WhatsApp', 'SMS', 'Email', 'Catalogue']) assert.match(html, new RegExp(channel));
  assert.match(html, /Sales Remarks:/);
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
  assert.match(html, /Use \+ New Customer Follow-up/);
  assert.doesNotMatch(html, /id="followup-module-recent-form"|id="followup-module-reschedule-form"/);
  assert.doesNotMatch(html, /data-followup-module-save-task-centre/);
  assert.doesNotMatch(html, /Saving opens the next permitted contact/);
});

test('Recent and Next task forms use plug-and-play sections instead of task dropdowns', () => {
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
  assert.ok(nextForm, 'Next Pending Task must remain directly below Recent Task');
  assert.equal((recentForm.match(/<textarea\b/g) || []).length, 1, 'Recent Task has exactly one Remarks box');
  assert.equal((nextForm.match(/<textarea\b/g) || []).length, 1, 'Next Task has exactly one Remarks box');
  assert.doesNotMatch(`${recentForm}${nextForm}`, /Saved message format|data-followup-message-prefix|followup-message-format/);
  assert.ok(html.indexOf(recentForm) < html.indexOf(nextForm), 'the two forms must not be split into separate sub-screens');
  const workflowText = markup => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

  for (const [label, form] of [['Recent Task', recentForm], ['Next Pending Task', nextForm]]) {
    assert.match(form, /class="[^"]*followup-workflow-tabs/, `${label} needs section-style activity tabs`);
    assert.match(form, /role="radiogroup"/, `${label} choices need an accessible group`);
    assert.match(form, /role="radio"/, `${label} choices need accessible selectable cards or chips`);
    for (const activity of ['Call', 'Meeting', 'Message']) {
      assert.match(form, new RegExp(`data-followup-workflow-type="${activity}"`), `${label} needs a ${activity} section`);
    }
    for (const field of ['task_type', 'task_action', 'task_subtype', 'task_channel', 'task_outcome']) {
      assert.doesNotMatch(form, new RegExp(`<select\\b[^>]*name="${field}"`), `${label} must not expose ${field} as a dropdown`);
      assert.match(form, new RegExp(`<input(?=[^>]*\\btype="hidden")(?=[^>]*\\bname="${field}")[^>]*>`), `${label} must keep ${field} in the submitted payload`);
    }
    assert.match(form, /data-followup-choice-field=/, `${label} needs section/card choice hooks`);
    assert.match(form, /data-followup-choice-value=/, `${label} needs explicit choice values`);
    assert.match(form, /aria-checked="(?:true|false)"/, `${label} must expose selected choice state`);
    assert.doesNotMatch(form, /data-followup-message-templates/, `${label} must not repeat message channels in a second template row`);
    assert.doesNotMatch(form, /data-followup-note-template=/, `${label} message cards must be the only channel controls`);
  }
  assert.match(recentForm, /data-followup-workflow-type="Closed Won"/);
  assert.doesNotMatch(nextForm, /data-followup-workflow-type="Closed Won"/);
  assert.match(nextForm, /data-followup-auto-remark=/, 'Next Task must replace stale generated text when its selected result changes');

  // These labels capture the guided flow shown in the approved drawer: a
  // salesperson chooses a visible action/result instead of interpreting a
  // generic select menu.
  for (const label of ['Answered', 'Not answered', 'Interested', 'Asked to call later']) {
    assert.match(workflowText(recentForm), new RegExp(`\\b${label}\\b`, 'i'));
  }
  for (const label of ['Meet Client', 'Follow-up', 'Closed Lost \/ Not Interested Client', 'WhatsApp', 'SMS', 'Email']) {
    assert.match(workflowText(nextForm), new RegExp(`\\b${label}\\b`, 'i'));
  }
  const meetingPanel = nextForm.match(/<section class="followup-workflow-panel" data-followup-workflow-panel="Meeting"[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(meetingPanel, 'Meeting needs its own plug-and-play panel');
  for (const [id, label, subtype] of [['meet-client', 'Meet Client', 'Meet Client'], ['follow-up', 'Follow-up', 'Follow-up'], ['not-interested-client', 'Closed Lost / Not Interested Client', 'Not Interested Client']]) {
    assert.equal((meetingPanel.match(new RegExp(`data-followup-choice-id="${id}"`, 'g')) || []).length, 1, `${label} must appear once`);
    assert.match(meetingPanel, new RegExp(`data-followup-choice-id="${id}"[^>]*data-task-type="Meeting"[^>]*data-task-action="Arrange Meeting"[^>]*data-task-subtype="${subtype}"`));
  }
  assert.match(nextForm, /data-followup-choice-value="Not Interested"/);
  assert.match(nextForm, /name="temperature"/);
  assert.doesNotMatch(nextForm, /name="followup_tag"|name="followup_tags"/);
  const outside = app.window.AureumFollowUpNoteUI.taskFields({ taskType: 'Meeting', taskSubtype: 'Outside', taskOutcome: 'Done', mode: 'recent' });
  assert.match(outside, /data-followup-evidence-field(?![^>]*hidden)/);
  assert.match(outside, /name="task_evidence"[^>]*accept="image\/jpeg,image\/png,image\/webp"[^>]*required/);
  assert.match(nextForm, /data-followup-quick="30"/);
  assert.match(nextForm, /data-followup-quick="60"/);
  assert.match(nextForm, /data-followup-quick="today"/);
  assert.match(nextForm, /data-followup-quick="tomorrow"/);
});

test('Message is a one-click plug-and-play section with the uploaded HTML wording', () => {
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
  const messagePanel = nextForm.match(/<section class="followup-workflow-panel" data-followup-workflow-panel="Message"[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(messagePanel, 'Message needs its own visible plug-and-play panel');
  for (const [id, label, channel] of [
    ['whatsapp', 'WhatsApp', 'WhatsApp'],
    ['sms', 'SMS', 'SMS'],
    ['email', 'Email', 'Email'],
    ['catalogue', 'Catalogue', 'Catalogue']
  ]) {
    assert.equal((messagePanel.match(new RegExp(`data-followup-choice-id="${id}"`, 'g')) || []).length, 1, `${label} must appear once`);
    assert.match(messagePanel, new RegExp(`data-followup-choice-id="${id}"[^>]*data-task-type="Message"[^>]*data-task-channel="${channel}"`));
    assert.match(messagePanel, new RegExp(`>${label}<`));
  }
  assert.doesNotMatch(nextForm, /data-followup-message-templates|data-followup-note-template=/);
  assert.doesNotMatch(nextForm, /Saved message format|data-followup-message-prefix|followup-message-format/);
  assert.equal((nextForm.match(/<textarea\b/g) || []).length, 1, 'Next Task has one Remarks editor');
  assert.match(nextForm, /data-followup-note-label>Remarks<\/span>/);
  assert.match(nextForm, /data-followup-note-mode="remarks"/);
  assert.doesNotMatch(nextForm, /WhatsApp message sent\.\nSale Remarks:/);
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

test('one Task Centre Save submits independent normalized Recent and Next messages in one request', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('single-save-message', '2026-10-20'), customer_id: 'customer' }, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const recent = {
    task_type: 'Message', task_action: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Sent',
    note: 'Payment plan shared with the customer.'
  };
  const next = {
    task_type: 'Message', task_action: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Delivered',
    note: 'Send the installment reminder.', next_due_date: '2026-10-20', next_due_time: '15:00',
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
    task_type: 'Message', task_action: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Delivered',
    notes: 'SMS was delivered to the customer.\nSales Remarks: Send the installment reminder.',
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

test('Task Centre Save blocks a duplicate request while the first atomic save is pending', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('single-save-dedupe', '2026-10-20'), customer_id: 'customer' }, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const recent = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' };
  const next = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', note: 'Call tomorrow.', next_due_date: '2026-10-20', next_due_time: '15:00', followup_tag: 'Follow-up' };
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

test('table shows only Recent Task while the drawer keeps Next Pending Task independent', () => {
  const app = screen();
  const item = {
    ...reminder('independent-task-sources', '2026-10-20'),
    customer_id: 'customer',
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested',
    next_task_type: 'Meet client', follow_up_type: 'Site Visit Reminder',
    notes: 'Customer answered the recent call.'
  };
  app.state.followups.items = [item];
  app.state.followupDetail = { data: item, notes: [], activity: [], followUps: [] };
  app.state.drawer = 'followup';
  const table = app.render();
  const recentCell = table.match(/<div class="followup-task-cell"><strong>[\s\S]*?<\/div>/)?.[0] || '';
  assert.match(recentCell, /<strong>Call<\/strong>/);
  assert.doesNotMatch(table, /followup-task-cell is-next/);

  const html = app.drawer();
  const recent = html.match(/<section class="drawer-section followup-task-panel is-recent">[\s\S]*?<\/section>/)?.[0] || '';
  const next = html.match(/<section class="drawer-section followup-task-panel is-next"[^>]*>[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(recent, /<h3 data-followup-task-heading>Call<\/h3>/);
  assert.match(recent, /name="task_type" value="Call"/);
  assert.match(next, /<h3 data-followup-task-heading>Meeting<\/h3>/);
  assert.match(next, /name="task_type" value="Meeting"/);
  assert.match(next, /name="task_action" value="Arrange Meeting"/);
  assert.match(next, /name="task_subtype" value="Meet Client"/);
  assert.doesNotMatch(next, /name="task_channel" value="WhatsApp"/);
});

test('a pending SMS keeps its channel and result when the Recent Task is Call', () => {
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
  assert.match(next, /name="task_type" value="Message"/);
  assert.match(next, /name="task_channel" value="SMS"/);
  assert.match(next, /name="task_outcome" value="Delivered"/);
  assert.match(next, /data-followup-result-set="sms" >/);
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

test('inactive task sections and unselected channel results remain hidden', () => {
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
  assert.match(nextForm, /data-followup-workflow-panel="Message"(?![^>]*\bhidden\b)/);
  for (const panel of ['Call', 'Meeting']) {
    assert.match(nextForm, new RegExp(`data-followup-workflow-panel="${panel}"[^>]*\\bhidden\\b`));
  }
  assert.match(nextForm, /data-followup-result-set="sms"(?![^>]*\bhidden\b)/);
  assert.match(nextForm, /data-followup-result-set="not-interested-client" hidden[\s\S]*data-followup-choice-value="Not Interested"/);
  assert.match(nextForm, /data-followup-note-mode="remarks"[^>]*>SMS was delivered to the customer\.\nSales Remarks: Saved next reminder\.<\/textarea>/);
  for (const channel of ['whatsapp', 'email', 'catalogue']) {
    assert.match(nextForm, new RegExp(`data-followup-result-set="${channel}"[^>]*\\bhidden\\b`));
  }
  assert.ok(recentForm.indexOf('data-followup-result-set="sms"') < recentForm.indexOf('data-followup-note-label>Remarks'));
  assert.ok(recentForm.indexOf('data-followup-note-label>Remarks') > -1);
  assert.doesNotMatch(recentForm, /Save changes|Save Next Task|data-followup-module-save-task-centre/);
  assert.ok(nextForm.indexOf('data-followup-result-set="sms"') < nextForm.indexOf('data-followup-note-label>Remarks'));
  assert.ok(nextForm.indexOf('data-followup-note-label>Remarks') < nextForm.indexOf('name="next_due_date"'));
  assert.ok(nextForm.indexOf('name="next_due_date"') > -1);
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
});

test('New Customer Follow-up selects a permitted customer and saves a validated task without a misleading temperature control', async () => {
  const app = screen();
  app.state.authUser = { id: 'agent' };
  app.state.customers = { items: [
    { id: 'new-customer', full_name: 'New Customer', phone: '0300-1234567', assigned_agent_id: 'agent' },
    { id: 'other-customer', full_name: 'Other Customer', assigned_agent_id: 'another-agent' }
  ] };
  assert.match(app.render(), /data-followup-module-create>\+ New Customer Follow-up/);
  app.clickCreate();
  assert.equal(app.state.drawer, 'create-followup');
  const form = app.drawer();
  assert.match(form, /<h2 id="followup-create-drawer-title">New Customer Follow-up<\/h2>/);
  assert.match(form, /<select name="customer_id" required>/);
  assert.match(form, /<option value="">Choose a customer<\/option>/);
  assert.match(form, /value="new-customer"\s*>New Customer/);
  assert.doesNotMatch(form, /value="other-customer"/);
  for (const field of ['customer_id', 'note', 'next_due_date', 'next_due_time']) assert.ok(form.includes(`name="${field}"`), field);
  assert.doesNotMatch(form, /name="temperature"|data-followup-temperature=/, 'create flow must not offer a value that its notes endpoint cannot persist');
  assert.doesNotMatch(form, /name="followup_tag"|name="followup_tags"/);
  assert.match(form, /name="next_due_date" type="date" value="2026-10-19"/);
  assert.match(form, /name="next_due_time" type="time" value="18:00"/);
  assert.match(form, /type="submit">Schedule follow-up/);
  const payload = { customer_id: 'new-customer', note: 'Customer requested a call tomorrow.', customer_contacted: 'true', next_followup_days: 'custom', next_due_date: '2026-10-20', next_due_time: '14:30', task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Meet Client', task_channel: '', task_outcome: '', type: 'Meeting', follow_up_type: 'Meeting' };
  await app.submit('followup-module-create-form', payload);
  assert.equal(app.requests[0].endpoint, '/api/customers/new-customer/notes');
  assert.equal(app.requests[0].method, 'POST');
  assert.deepEqual(JSON.parse(app.requests[0].body), { ...payload, note: 'Meeting with the client was arranged.\nSales Remarks: Customer requested a call tomorrow.' });
  assert.equal(app.state.drawer, null);
});

test('New Customer Follow-up blocks a neutral task and keeps API errors inside the drawer', async () => {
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

test('terminal task hydration and saves preserve temperature and the selected Next disposition', async () => {
  const hydrated = screen();
  hydrated.state.followupDetail = { data: { ...reminder('closed-won-hydrated', '2026-10-20'), task_type: 'Closed Won', task_subtype: 'Closed Won', task_outcome: 'Won', lead_temperature: 'very_hot' }, notes: [], activity: [], followUps: [] };
  hydrated.state.drawer = 'followup';
  const hydratedHtml = hydrated.drawer();
  assert.match(hydratedHtml, /data-followup-next-panel hidden/);
  assert.match(hydratedHtml, /name="temperature" value="Very Hot"/);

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
    { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested', note: 'Customer requested no further contact.', next_due_date: '', next_due_time: '', temperature: 'Cold' }
  );
  terminal.clickTaskCentreSave();
  await terminal.flushTaskCentreSave();
  const terminalPayload = JSON.parse(terminal.requests[0].body);
  assert.equal(terminalPayload.next, null);
  assert.deepEqual(terminalPayload.terminal_disposition, {
    task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested',
    notes: 'Not Interested Client meeting: Customer confirmed they are not interested at this time.\nSales Remarks: Customer requested no further contact.'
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
  const next = { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', note: 'Keep next remarks.', next_due_date: '2026-10-21', next_due_time: '11:00', temperature: 'Hot' };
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
  const next = { note: 'Customer agreed to a call.', task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', next_due_date: '2026-10-20', next_due_time: '14:30', temperature: 'Cold' };
  const button = app.configureTaskCentre(recent, next);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(button.disabled, false);
  assert.equal(app.requests[0].endpoint, '/api/follow-ups/followup/task-centre');
  assert.equal(app.requests[0].method, 'PATCH');
  assert.deepEqual(JSON.parse(app.requests[0].body), {
    recent: { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_channel: '', task_outcome: 'Interested', notes: 'Customer answered the call and is interested in the property.\nSales Remarks: Customer confirmed the latest requirement.', evidence_ids: [] },
    next: { task_type: 'Call', task_action: 'Call', task_subtype: 'Answered', task_channel: '', task_outcome: 'Asked to call later', notes: 'Customer asked to be contacted later.\nSales Remarks: Customer agreed to a call.', due_date: '2026-10-20', due_time: '14:30' },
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
    note: 'Customer requested the catalogue.',
    customer_contacted: 'true',
    next_followup_days: 'custom',
    next_due_date: '2026-10-20',
    next_due_time: '14:30',
    type: 'WhatsApp',
    follow_up_type: 'WhatsApp',
    task_type: 'Message',
    task_action: 'Message',
    task_subtype: 'WhatsApp',
    task_channel: 'WhatsApp',
    task_outcome: 'Customer replied'
  };
  app.configureTaskCentre(
    { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    task
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const payload = JSON.parse(app.requests[0].body);
  assert.deepEqual(payload.next, {
    task_type: 'Message', task_action: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Customer replied',
    notes: 'Customer replied on WhatsApp.\nSales Remarks: Customer requested the catalogue.',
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

