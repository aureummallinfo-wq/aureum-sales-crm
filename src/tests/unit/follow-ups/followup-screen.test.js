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
      return { data: {} };
    },
    showToast: () => {},
    FormData: class {
      constructor(form) { this.data = new Map(Object.entries(form.values)); }
      entries() { return this.data.entries(); }
      get(name) { const value = this.data.get(name); return Array.isArray(value) ? value[0] : value; }
      getAll(name) { const value = this.data.get(name); return value === undefined ? [] : Array.isArray(value) ? value : [value]; }
    },
    badge: text => `<span>${text}</span>`, icons: { search: '' },
    pageHeader: (_, title, description, actions = '') => `<h1>${title}</h1>${actions}`,
    render: () => {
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
  const taskForm = (id, values, valid = true) => {
    const fields = {
      '[data-followup-task-type]': { value: values.task_type || '' },
      '[data-followup-task-subtype]': { value: values.task_subtype || '' },
      '[data-followup-task-channel]': { value: values.task_channel || '' },
      '[data-followup-task-outcome]': { value: values.task_outcome || '' }
    };
    return {
      id,
      values,
      dataset: {},
      reportValidity: () => valid,
      querySelector: selector => fields[selector] || null
    };
  };
  const configureTaskCentre = (recentValues, nextValues, { recentValid = true, nextValid = true } = {}) => {
    recentTaskForm = taskForm('followup-module-recent-form', recentValues, recentValid);
    nextTaskForm = taskForm('followup-module-reschedule-form', nextValues, nextValid);
    taskCentreSaveButton = {
      dataset: {}, disabled: false, textContent: 'Save', attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; }
    };
    return taskCentreSaveButton;
  };
  const clickTaskCentreSave = () => {
    const target = { closest: selector => selector === '[data-followup-module-save-task-centre]' ? taskCentreSaveButton : null };
    for (const listener of listeners.click) listener({ preventDefault() {}, target });
    return taskCentreSaveButton;
  };
  return {
    state, requests, opened, copied, window, document,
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
      const subtypeSelect = { value: initial.taskSubtype || 'Connected' };
      const channelSelect = { value: initial.taskChannel || '' };
      const outcomeSelect = { value: initial.taskOutcome || 'Connected' };
      const legacyTypeInput = { value: initial.type || 'Call' };
      const legacyFollowUpTypeInput = { value: initial.followUpType || 'Call' };
      const messageTemplates = { hidden: true };
      const textarea = { value: '', dataset: {}, focus() { this.focused = true; } };
      const fields = {
        '[data-followup-task-type]': typeSelect,
        '[data-followup-task-subtype]': subtypeSelect,
        '[data-followup-task-channel]': channelSelect,
        '[data-followup-task-outcome]': outcomeSelect,
        '[data-followup-legacy-type]': legacyTypeInput,
        '[data-followup-legacy-follow-up-type]': legacyFollowUpTypeInput,
        '[data-followup-message-templates]': messageTemplates,
        'textarea[name="note"]': textarea
      };
      const root = { querySelector: selector => fields[selector] || null, querySelectorAll: () => [] };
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
        '[data-followup-task-type]': { value: values.task_type || '' },
        '[data-followup-task-subtype]': { value: values.task_subtype || '' },
        '[data-followup-task-channel]': { value: values.task_channel || '' },
        '[data-followup-task-outcome]': { value: values.task_outcome || '' }
      };
      const form = { id, values, dataset: {}, querySelector: selector => selector === 'button[type=submit]' ? button : fields[selector] || null };
      await Promise.all(listeners.submit.map(listener => listener({ target: form, preventDefault() {} })));
      return button;
    },
    configureTaskCentre,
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

test('calendar arrows move one month in both directions and Today restores the current month', () => {
  const originalTimezone = process.env.TZ;
  try {
    for (const timezone of ['Asia/Karachi', 'UTC', 'America/Los_Angeles']) {
      process.env.TZ = timezone;
      const app = screen();
      app.state.followupModule.calendarOpen = true;
      app.clickMonth('next');
      assert.equal(app.state.followupModule.calendarMonth, '2026-11', timezone);
      assert.match(app.render(), /November 2026/);
      app.clickMonth('prev');
      assert.equal(app.state.followupModule.calendarMonth, '2026-10', timezone);
      app.clickMonth('prev');
      assert.equal(app.state.followupModule.calendarMonth, '2026-09', timezone);
      app.clickMonth('today');
      assert.equal(app.state.followupModule.calendarMonth, '2026-10', timezone);
      // October 1, 2026 is Thursday, regardless of the browser's timezone.
      const grid = app.render().split('class="followup-calendar-grid">')[1].split('<button')[0];
      assert.equal((grid.match(/followup-calendar-empty/g) || []).length, 4, timezone);
      app.state.followupModule.calendarMonth = '2026-12';
      app.clickMonth('next');
      assert.equal(app.state.followupModule.calendarMonth, '2027-01', timezone);
    }
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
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

test('approved follow-up table exposes the final columns, masked number actions, sorting and Add New Task', async () => {
  const app = screen(undefined, [
    { ...reminder('Zulu Customer', '2026-10-20'), id: 'zulu', phone: '0300-1234567' },
    { ...reminder('Alpha Customer', '2026-10-21'), id: 'alpha', phone: '0311-7654321' }
  ]);
  let html = app.render();
  const headings = [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)]
    .map(match => match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
  assert.deepEqual(headings, ['Name', 'Number', 'Recent Task', 'Next Pending Task', 'Last Activity Date', 'Status', 'Last Activity', 'Assigned Agent', 'Add New Task']);

  const sortControl = html.match(/<select\b[^>]*data-followup-module-sort[\s\S]*?<\/select>/)?.[0];
  assert.ok(sortControl, 'table must expose its sort state and control');
  for (const [key, label] of [['name', 'Name'], ['lastActivityDate', 'Last Activity Date'], ['status', 'Status']]) {
    assert.match(sortControl, new RegExp(`value="${key}"[^>]*>${label}<`));
  }
  assert.match(html, /data-followup-module-sort-direction/);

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

  app.changeSort('name');
  html = app.render();
  assert.ok(html.indexOf('Alpha Customer') < html.indexOf('Zulu Customer'), 'Name selection sorts ascending');
  app.toggleSortDirection();
  html = app.render();
  assert.ok(html.indexOf('Zulu Customer') < html.indexOf('Alpha Customer'), 'direction control sorts descending');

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

test('date and overdue filters use the final labels and canonical task taxonomy', () => {
  const app = screen();
  const dateLabels = app.window.AureumFollowUpConstants.dateFilters.map(option => option[1]);
  assert.deepEqual(Array.from(dateLabels), ['All dates', 'Today', 'Yesterday', 'Tomorrow', 'Overdue', 'Custom range']);
  assert.ok(!dateLabels.some(label => /Today.*Pending/i.test(label)), 'Today Pending must stay removed');
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.taskTypes, type => type.label), ['Call', 'Message', 'Arrange meeting', 'Meet client', 'Follow-ups']);
  assert.ok(app.window.AureumFollowUpConstants.taskTypes.every(type => type.legacyValues.length), 'each canonical task must map to existing API values');
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.taskTypes.find(type => type.label === 'Call').subtypes), ['Answered', 'Not answered']);
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.taskTypes.find(type => type.label === 'Call').outcomes), ['Connected', 'Interested', 'Needs more details', 'Requested site visit', 'Asked to call later', 'Payment-plan discussion', 'Not Interested', 'Not Answered', 'No answer', 'Busy', 'Wrong Number', 'Phone switched off', 'Call rejected']);
  assert.deepEqual(Array.from(app.window.AureumFollowUpConstants.taskTypes.find(type => type.label === 'Meet client').outcomes), ['Customer unavailable', 'Visit completed', 'Customer no-show', 'Not Interested']);
  assert.deepEqual(Object.keys(app.window.AureumFollowUpConstants.noteTemplates), ['WhatsApp', 'SMS', 'Email', 'Catalogue']);
  assert.ok(Object.values(app.window.AureumFollowUpConstants.noteTemplates).every(template => template.includes('Sales Remarks:')));

  app.state.followupModule.date = 'overdue';
  const html = app.render();
  const overdueFilter = html.match(/<select\b[^>]*data-followup-module-overdue-type[\s\S]*?<\/select>/)?.[0];
  assert.ok(overdueFilter, 'Overdue task type must be a separate filter');
  for (const label of ['Arrange meeting', 'Meet client', 'Follow-ups']) assert.match(overdueFilter, new RegExp(`>${label}<`));
  for (const label of ['Call', 'Message', 'Arrange meeting', 'Meet client', 'Follow-ups']) assert.match(html, new RegExp(`>${label}<`));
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
  assert.match(html, /followup-filter-more/);
  assert.doesNotMatch(html, /followup-status-tabs/);
  assert.doesNotMatch(html, /followup-performance-card/);
  assert.doesNotMatch(html, /Completion rate/);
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
  app.state.followupModule.overdueType = 'Arrange meeting';
  html = app.render();
  assert.match(html, /No overdue arrange meeting tasks\./);
});

test('overdue Follow-ups is the catch-all outside the two meeting categories', () => {
  const task = (id, type) => ({ ...reminder(id, '2026-10-18'), type, follow_up_type: type });
  const app = screen(undefined, [
    task('call-task', 'Call'), task('message-task', 'WhatsApp'), task('arrange-task', 'Booking Follow-up'),
    task('meet-task', 'Site Visit Reminder'), task('general-task', 'General Follow-up')
  ]);
  app.state.followupModule.date = 'overdue';
  app.state.followupModule.overdueType = 'Follow-ups';
  const html = app.render();
  for (const id of ['call-task', 'message-task', 'general-task']) assert.match(html, new RegExp(`Open tasks for ${id}`));
  for (const id of ['arrange-task', 'meet-task']) assert.doesNotMatch(html, new RegExp(`Open tasks for ${id}`));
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
    activity: [{ activity_type: 'Note added', description: 'Previous agent note', user_name: 'Adnan Agent', created_at: '2026-10-18T08:00:00Z' }],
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
  for (const label of ['Call', 'Message', 'Arrange meeting', 'Meet client', 'Follow-ups']) assert.match(html, new RegExp(`>${label}<`));
  assert.match(html, /name="follow_up_type" value="General Follow-up" data-followup-legacy-follow-up-type/);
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
  assert.match(html, /Complete customer history/);
  assert.match(html, /Previous agent note/);
  assert.match(html, /Earlier conversation/);
  assert.match(html, /Earlier Agent/);
  assert.match(html, /Message history/);
  assert.match(html, /history-note-templates/);
  for (const channel of ['WhatsApp', 'SMS', 'Email', 'Catalogue']) assert.match(html, new RegExp(`data-followup-note-template="${channel}"`));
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
  assert.ok(html.indexOf(recentForm) < html.indexOf(nextForm), 'the two forms must not be split into separate sub-screens');
  const workflowText = markup => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

  for (const [label, form] of [['Recent Task', recentForm], ['Next Pending Task', nextForm]]) {
    assert.match(form, /class="[^"]*followup-workflow-tabs/, `${label} needs section-style activity tabs`);
    assert.match(form, /role="radiogroup"/, `${label} choices need an accessible group`);
    assert.match(form, /role="radio"/, `${label} choices need accessible selectable cards or chips`);
    for (const activity of ['Call', 'Meeting', 'Message']) {
      assert.match(form, new RegExp(`data-followup-workflow-type="${activity}"`), `${label} needs a ${activity} section`);
    }
    for (const field of ['task_type', 'task_subtype', 'task_channel', 'task_outcome']) {
      assert.doesNotMatch(form, new RegExp(`<select\\b[^>]*name="${field}"`), `${label} must not expose ${field} as a dropdown`);
      assert.match(form, new RegExp(`<input(?=[^>]*\\btype="hidden")(?=[^>]*\\bname="${field}")[^>]*>`), `${label} must keep ${field} in the submitted payload`);
    }
    assert.doesNotMatch(form, /<input(?=[^>]*\bname="task_type")(?=[^>]*\bvalue="Meeting")[^>]*>/, 'Meeting is a UI group, not a backend task type');
    assert.match(form, /data-followup-choice-field=/, `${label} needs section/card choice hooks`);
    assert.match(form, /data-followup-choice-value=/, `${label} needs explicit choice values`);
    assert.match(form, /aria-checked="(?:true|false)"/, `${label} must expose selected choice state`);
    assert.doesNotMatch(form, /data-followup-message-templates/, `${label} must not repeat message channels in a second template row`);
    assert.doesNotMatch(form, /data-followup-note-template=/, `${label} message cards must be the only channel controls`);
  }
  assert.match(nextForm, /data-followup-auto-remark=/, 'Next Task must replace stale generated text when its selected result changes');

  // These labels capture the guided flow shown in the approved drawer: a
  // salesperson chooses a visible action/result instead of interpreting a
  // generic select menu.
  for (const label of ['Answered', 'Not answered', 'Interested', 'Asked to call later']) {
    assert.match(workflowText(recentForm), new RegExp(`\\b${label}\\b`, 'i'));
  }
  for (const label of ['Arrange meeting', 'Meet client', 'Follow-ups', 'WhatsApp', 'SMS', 'Email']) {
    assert.match(workflowText(nextForm), new RegExp(`\\b${label}\\b`, 'i'));
  }
  const meetingPanel = nextForm.match(/<section class="followup-workflow-panel" data-followup-workflow-panel="Meeting"[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(meetingPanel, 'Meeting needs its own plug-and-play panel');
  for (const [id, label] of [['arrange-meeting', 'Arrange meeting'], ['meet-client', 'Meet client']]) {
    assert.equal((meetingPanel.match(new RegExp(`data-followup-choice-id="${id}"`, 'g')) || []).length, 1, `${label} must appear once`);
    assert.match(meetingPanel, new RegExp(`data-followup-choice-id="${id}"[^>]*data-task-type="${label}"`));
  }
  for (const value of ['Arrange meeting', 'Meet client', 'Follow-ups']) {
    assert.match(nextForm, new RegExp(`data-followup-choice-value="${value}"`), `${value} must be a one-click next action`);
  }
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
  assert.match(nextForm, /Saved message format/);
  assert.match(nextForm, /data-followup-message-prefix>WhatsApp message was sent to the customer via WhatsApp\.<\/p>/);
  assert.match(nextForm, /data-followup-note-label>Sales Remarks<\/span>/);
  assert.match(nextForm, /data-followup-note-mode="message"/);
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
    task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Sent',
    note: 'Payment plan shared with the customer.'
  };
  const next = {
    task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Delivered',
    note: 'Send the installment reminder.', next_due_date: '2026-10-20', next_due_time: '15:00',
    followup_tag: ['Qualified', 'Follow-up']
  };
  app.configureTaskCentre(recent, next);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();

  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].endpoint, '/api/follow-ups/single-save-message/task-centre');
  assert.equal(app.requests[0].method, 'PATCH');
  const payload = JSON.parse(app.requests[0].body);
  assert.deepEqual(payload.recent, {
    task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Sent',
    notes: 'WhatsApp message was sent to the customer via WhatsApp.\nSales Remarks: Payment plan shared with the customer.'
  });
  assert.deepEqual(payload.next, {
    task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Delivered',
    notes: 'SMS was delivered to the customer.\nSales Remarks: Send the installment reminder.',
    due_date: '2026-10-20', due_time: '15:00', followup_tag: 'Qualified', followup_tags: ['Qualified', 'Follow-up']
  });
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

test('History records WhatsApp, SMS, Email and Catalogue messages from task activity', () => {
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
  const html = app.drawer();
  const section = html.slice(html.indexOf('Message history'), html.indexOf('Notes &amp; remarks') > -1 ? html.indexOf('Notes &amp; remarks') : html.indexOf('Notes & remarks'));
  assert.match(section, /Message history/);
  for (const [channel, outcome] of [['WhatsApp', 'Sent'], ['SMS', 'Delivered'], ['Email', 'Opened'], ['Catalogue', 'Sent\/shared']]) {
    assert.match(section, new RegExp(`${channel} message[^<]*`));
    assert.match(section, new RegExp(outcome));
  }
  assert.match(section, /Payment plan shared\./);
  assert.match(section, /Brochure shared\./);
  assert.doesNotMatch(section, /No message history has been recorded yet/);
  assert.doesNotMatch(section, /Budget confirmed/, 'Meeting activity belongs to complete task history, not Message history');
  assert.match(html.slice(html.indexOf('Complete customer history'), html.indexOf('Message history')), /Arrange meeting · Done/);
  assert.match(html.slice(html.indexOf('Complete customer history'), html.indexOf('Message history')), /Budget confirmed/);
});

test('Message history collapses copies of one save but preserves a later repeated message', () => {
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
  const sectionEnd = html.indexOf('Notes &amp; remarks') > -1 ? html.indexOf('Notes &amp; remarks') : html.indexOf('Notes & remarks');
  const messageHistory = html.slice(html.indexOf('Message history'), sectionEnd);
  assert.equal((messageHistory.match(/SMS message/g) || []).length, 2);
});

test('table and drawer read Recent Task and Next Pending Task from independent task sources', () => {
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
  const pendingCell = table.match(/<div class="followup-task-cell is-next"><strong>[\s\S]*?<\/div>/)?.[0] || '';
  assert.match(recentCell, /<strong>Call<\/strong>/);
  assert.match(pendingCell, /<strong>Meet client<\/strong>/);

  const html = app.drawer();
  const recent = html.match(/<section class="drawer-section followup-task-panel is-recent">[\s\S]*?<\/section>/)?.[0] || '';
  const next = html.match(/<section class="drawer-section followup-task-panel is-next">[\s\S]*?<\/section>/)?.[0] || '';
  assert.match(recent, /<h3 data-followup-task-heading>Call<\/h3>/);
  assert.match(recent, /name="task_type" value="Call"/);
  assert.match(next, /<h3 data-followup-task-heading>Meet client<\/h3>/);
  assert.match(next, /name="task_type" value="Meet client"/);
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

test('selected workflow tabs inherit their action colour from the shared workflow fields container', () => {
  const css = fs.readFileSync(path.join(ROOT, 'frontend/aureum-design-system.css'), 'utf8');
  const sharedRule = css.match(/\.followup-workflow-fields\s*\{[^}]+\}/)?.[0] || '';
  const selectedTabRule = css.match(/\.followup-workflow-tab\.is-selected[^\{]*\{[^}]+\}/)?.[0] || '';
  assert.match(sharedRule, /--followup-action:\s*#2f8ff0/);
  assert.match(sharedRule, /--followup-action-soft:/);
  assert.match(selectedTabRule, /background:\s*var\(--followup-action,\s*#2f8ff0\)/);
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
  for (const panel of ['Call', 'Meeting', 'Follow-up']) {
    assert.match(nextForm, new RegExp(`data-followup-workflow-panel="${panel}"[^>]*\\bhidden\\b`));
  }
  assert.match(nextForm, /data-followup-result-set="sms"(?![^>]*\bhidden\b)/);
  assert.doesNotMatch(nextForm, /data-followup-choice-value="Not Interested"/);
  assert.match(nextForm, /data-followup-note-mode="message"[^>]*>Saved next reminder\.<\/textarea>/);
  for (const channel of ['whatsapp', 'email', 'catalogue']) {
    assert.match(nextForm, new RegExp(`data-followup-result-set="${channel}"[^>]*\\bhidden\\b`));
  }
  assert.ok(recentForm.indexOf('data-followup-result-set="sms"') < recentForm.indexOf('data-followup-note-label>Sales Remarks'));
  assert.ok(recentForm.indexOf('data-followup-note-label>Sales Remarks') > -1);
  assert.doesNotMatch(recentForm, /Save changes|Save Next Task|data-followup-module-save-task-centre/);
  assert.ok(nextForm.indexOf('data-followup-result-set="sms"') < nextForm.indexOf('data-followup-note-label>Sales Remarks'));
  assert.ok(nextForm.indexOf('data-followup-note-label>Sales Remarks') < nextForm.indexOf('name="next_due_date"'));
  assert.ok(nextForm.indexOf('name="next_due_date"') > -1);
  assert.match(nextForm, /<option value="Follow-up"/);
  for (const terminalTag of ['Closed Won', 'Not Interested', 'Invalid']) {
    assert.doesNotMatch(nextForm, new RegExp(`<option value="${terminalTag}"`), `${terminalTag} is an outcome, not a future-task status tag`);
  }
  assert.doesNotMatch(nextForm, /Save changes|Save Next Task|data-followup-module-save-task-centre/);
});

test('follow-up drawer assets share a fresh progressive-disclosure cache version', () => {
  const index = fs.readFileSync(path.join(ROOT, 'frontend/index.html'), 'utf8');
  const token = 'followup-task-centre=20261213-4';
  for (const asset of [
    'aureum-design-system.css',
    'shared/followup-message-format.js',
    'features/follow-ups/utils/followup-note-ui.js',
    'features/follow-ups/constants/followup-options.js',
    'features/follow-ups/followups-module.js'
  ]) {
    const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(index, new RegExp(`${escaped}\\?[^"']*${token}`), `${asset} must force clients to load the progressive drawer`);
  }
});

test('New Customer Follow-up selects a permitted customer and saves their note, date, time and tag', async () => {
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
  assert.match(form, /<h2>New Customer Follow-up<\/h2>/);
  assert.match(form, /<select name="customer_id" required>/);
  assert.match(form, /<option value="">Choose a customer<\/option>/);
  assert.match(form, /value="new-customer"\s*>New Customer/);
  assert.doesNotMatch(form, /value="other-customer"/);
  for (const field of ['customer_id', 'note', 'next_due_date', 'next_due_time', 'followup_tag']) assert.ok(form.includes(`name="${field}"`), field);
  assert.match(form, /name="next_due_date" type="date" value="2026-10-19"/);
  assert.match(form, /name="next_due_time" type="time" value="18:00"/);
  assert.match(form, /type="submit">Schedule follow-up/);
  const payload = { customer_id: 'new-customer', note: 'Customer requested a call tomorrow.', customer_contacted: 'true', next_followup_days: 'custom', next_due_date: '2026-10-20', next_due_time: '14:30', followup_tag: 'Follow-up', followup_tags: ['Follow-up'] };
  await app.submit('followup-module-create-form', payload);
  assert.equal(app.requests[0].endpoint, '/api/customers/new-customer/notes');
  assert.equal(app.requests[0].method, 'POST');
  assert.deepEqual(JSON.parse(app.requests[0].body), payload);
  assert.equal(app.state.drawer, null);
});

test('multiple status tags stay selected and are all submitted when rescheduling', async () => {
  const app = screen();
  const selected = ['Qualified', 'Follow-up', 'Visit Scheduled'];
  app.state.followupDetail = { data: { ...reminder('followup', '2026-10-18'), followup_tags: selected } };
  app.state.drawer = 'followup';
  const html = app.drawer();
  assert.match(html, /name="followup_tag"[^>]*multiple/);
  for (const tag of selected) assert.ok(html.includes(`value="${tag}" selected`));
  app.configureTaskCentre(
    { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', note: 'Customer answered.' },
    { task_type: 'Meet client', task_subtype: 'Meet client', task_outcome: 'Planned', note: 'Agreed the next visit.', next_due_date: '2026-10-20', next_due_time: '14:30', followup_tag: selected }
  );
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  const payload = JSON.parse(app.requests[0].body);
  assert.deepEqual(payload.next.followup_tags, selected);
  assert.equal(payload.next.followup_tag, 'Qualified');
});

test('single Task Centre Save and History notes use their intended workflow endpoints', async () => {
  const app = screen();
  app.state.followupDetail = { data: { ...reminder('followup', '2026-10-18'), customer_id: 'customer' } };
  app.state.drawer = 'followup';
  const recent = { note: 'Customer confirmed the latest requirement.', task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested' };
  const next = { note: 'Customer agreed to a call.', task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', next_due_date: '2026-10-20', next_due_time: '14:30', followup_tag: 'Follow-up' };
  const button = app.configureTaskCentre(recent, next);
  app.clickTaskCentreSave();
  await app.flushTaskCentreSave();
  assert.equal(button.disabled, false);
  assert.equal(app.requests[0].endpoint, '/api/follow-ups/followup/task-centre');
  assert.equal(app.requests[0].method, 'PATCH');
  assert.deepEqual(JSON.parse(app.requests[0].body), {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_channel: '', task_outcome: 'Interested', notes: recent.note },
    next: { task_type: 'Call', task_subtype: 'Answered', task_channel: '', task_outcome: 'Asked to call later', notes: next.note, due_date: '2026-10-20', due_time: '14:30', followup_tag: 'Follow-up', followup_tags: ['Follow-up'] }
  });
  assert.equal(app.state.drawer, null);
  const note = { note: 'Internal preparation.', customer_contacted: 'false', next_followup_days: 'none' };
  await app.submit('followup-module-note-form', note);
  assert.equal(app.requests[1].endpoint, '/api/follow-ups/followup/notes');
  assert.deepEqual(JSON.parse(app.requests[1].body), note);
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
    followup_tag: 'Follow-up',
    type: 'WhatsApp',
    follow_up_type: 'WhatsApp',
    task_type: 'Message',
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
    task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Customer replied',
    notes: 'Customer replied on WhatsApp.\nSales Remarks: Customer requested the catalogue.',
    due_date: '2026-10-20', due_time: '14:30', followup_tag: 'Follow-up', followup_tags: ['Follow-up']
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

