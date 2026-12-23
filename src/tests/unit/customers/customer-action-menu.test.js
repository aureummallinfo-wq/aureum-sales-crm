const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/customers/customers-module.js'), 'utf8');

function app({ role = 'SALES_MANAGER', items = [{ id: 'client-1', lead_id: 'lead-1', full_name: 'Client One', status: 'New' }], preview = null } = {}) {
  const handlers = new Map();
  const menus = [];
  const opened = [];
  const taskRequests = [];
  const apiRequests = [];
  const confirms = [];
  const window = {
    AureumTaskNavigation: { openForRecord: async input => taskRequests.push(input) },
    AureumFollowUpNoteUI: { activity: item => `<span>${item.last_activity_at || ''}</span>` },
    addEventListener() {},
    confirm: message => { confirms.push(message); return false; }
  };
  const document = {
    documentElement: { clientWidth: 1200, clientHeight: 800 },
    querySelector: () => null,
    querySelectorAll: selector => selector === '.customer-action-menu[open]' ? menus.filter(menu => menu.open) : [],
    addEventListener(type, listener) { handlers.set(type, listener); }
  };
  const state = { role, customers: { items }, customerModule: { statusesLoaded: true } };
  vm.runInNewContext(source, {
    window, document, state, render() {}, showToast() {}, person: name => name,
    pageHeader: (eyebrow, title, subtitle, actions) => `<header>${title}${actions}</header>`,
    openCustomer: id => opened.push(id),
    apiFetch: async (url, options) => { apiRequests.push({ url, body: JSON.parse(options.body) }); return { data: preview }; }
  });

  function menu({ supportsPopover = true, open = false } = {}) {
    const attrs = new Map(), vars = new Map();
    let popoverOpen = false, summaryFocus = 0;
    const summary = { getBoundingClientRect: () => ({ left: 1080, right: 1160, top: 740, bottom: 768 }), focus: () => { summaryFocus++; } };
    const options = {
      setAttribute: (key, value) => attrs.set(key, value), hasAttribute: key => attrs.has(key), removeAttribute: key => attrs.delete(key),
      matches: selector => selector === ':popover-open' && popoverOpen,
      style: { setProperty: (key, value) => vars.set(key, value), removeProperty: key => vars.delete(key) },
      offsetWidth: 220, scrollHeight: 286,
      get offsetHeight() { return Math.min(288, parseFloat(vars.get('--customer-actions-max-height') || '288')); },
      get clientHeight() { return this.offsetHeight - 2; }
    };
    if (supportsPopover) { options.showPopover = () => { popoverOpen = true; }; options.hidePopover = () => { popoverOpen = false; }; }
    const element = { open, matches: selector => selector === '.customer-action-menu', querySelector: selector => selector === 'summary' ? summary : options };
    menus.push(element);
    return { element, options, vars, attrs, isPopoverOpen: () => popoverOpen, summaryFocus: () => summaryFocus };
  }
  function event(type, target, key, repeat = false) {
    let prevented = false;
    handlers.get(type)?.({ target, key, repeat, preventDefault: () => { prevented = true; } });
    return prevented;
  }
  return { menu, event, render: window.renderCustomers, opened, taskRequests, apiRequests, confirms };
}

test('one native Actions disclosure renders a real chevron and preserves current record actions', () => {
  assert.equal([...source.matchAll(/function actionMenu\(customer\)/g)].length, 1);
  const html = app().render();
  const menu = html.match(/<details class="customer-action-menu">[\s\S]*?<\/details>/)[0];
  assert.match(menu, /<summary class="table-action customer-action-trigger" aria-label="Actions for Client One">/);
  assert.match(menu, /<svg class="customer-action-chevron" aria-hidden="true"/);
  assert.doesNotMatch(menu, /Actions\s*\?|>\?<\/span>/);
  for (const action of ['edit', 'call', 'whatsapp', 'note', 'add-task', 'task-history', 'status', 'lead']) assert.match(menu, new RegExp(`data-customer-module-action="${action}"`));
  assert.match(menu, /data-customer-module-open="client-1"/);
  assert.doesNotMatch(app({ items: [{ id: 'client-only' }] }).render(), /data-customer-module-action="lead"/);
});

test('row keyboard shortcuts do not intercept nested disclosure and action controls', () => {
  const page = app();
  const row = { dataset: { customerModuleRow: 'client-1' }, closest: selector => selector === '[data-customer-module-row]' ? row : null };
  const menu = page.menu({ open: true, supportsPopover: false });
  const nested = { closest: selector => selector === '[data-customer-module-row]' ? row : selector === '.customer-action-menu' ? menu.element : null };
  assert.equal(page.event('keydown', nested, 'Enter'), false);
  assert.equal(page.event('keydown', nested, ' '), false);
  assert.equal(page.opened.length, 0);
  assert.equal(page.event('keydown', row, 'Enter'), true);
  assert.deepEqual(page.opened, ['client-1']);
  assert.equal(page.event('keydown', nested, 'Escape'), true);
  assert.equal(menu.element.open, false);
  assert.equal(menu.summaryFocus(), 1);
});

test('focused Actions summary toggles exactly once on Enter and Space, not on repeat or keyup', () => {
  const page = app();
  const menu = page.menu({ supportsPopover: false });
  const summary = { closest: selector => selector === '.customer-action-menu' ? menu.element : selector === 'summary.customer-action-trigger' ? summary : null };
  for (const key of ['Enter', ' ']) {
    assert.equal(page.event('keydown', summary, key), true);
    assert.equal(menu.element.open, true);
    assert.equal(page.event('keydown', summary, key, true), true);
    assert.equal(menu.element.open, true);
    assert.equal(page.event('keyup', summary, key), true);
    assert.equal(menu.element.open, true);
    assert.equal(page.event('keydown', summary, key), true);
    assert.equal(menu.element.open, false);
    assert.equal(page.event('keyup', summary, key), true);
    assert.equal(menu.element.open, false);
  }
  assert.equal(page.opened.length, 0);
});

test('opening a second menu closes the first, places popup above bottom row, and Escape removes top layer', () => {
  const page = app();
  const first = page.menu({ open: true });
  page.event('toggle', first.element);
  assert.equal(first.isPopoverOpen(), true);
  const second = page.menu({ open: true });
  page.event('toggle', second.element);
  assert.equal(first.element.open, false);
  assert.equal(first.isPopoverOpen(), false);
  assert.equal(first.attrs.has('popover'), false);
  assert.equal(second.isPopoverOpen(), true);
  assert.equal(second.vars.get('--customer-actions-x'), '940px');
  assert.equal(second.vars.get('--customer-actions-y'), '448px');
  const target = { closest: selector => selector === '.customer-action-menu' ? second.element : null };
  assert.equal(page.event('keydown', target, 'Escape'), true);
  assert.equal(second.isPopoverOpen(), false);
  assert.equal(second.attrs.has('popover'), false);
  assert.equal(second.vars.size, 0);
  assert.equal(second.summaryFocus(), 1);
});

test('fallback disclosure stays open without Popover API and closes on an outside click', () => {
  const page = app();
  const menu = page.menu({ open: true, supportsPopover: false });
  page.event('toggle', menu.element);
  assert.equal(menu.element.open, true);
  assert.equal(menu.attrs.has('popover'), false);
  page.event('click', { closest: () => null });
  assert.equal(menu.element.open, false);
});

test('selecting Add task closes its disclosure and navigates exactly once to the shared Task Centre', () => {
  const page = app();
  const menu = page.menu({ open: true });
  page.event('toggle', menu.element);
  const action = { dataset: { customerModuleAction: 'add-task', customerId: 'client-1' } };
  const target = { closest: selector => selector === '.customer-action-menu' ? menu.element : selector === '[data-customer-module-action]' ? action : null };
  assert.equal(page.event('click', target), true);
  assert.equal(menu.element.open, false);
  assert.equal(menu.isPopoverOpen(), false);
  assert.equal(page.taskRequests.length, 1);
  assert.equal(page.taskRequests[0].leadId, 'lead-1');
  assert.equal(page.taskRequests[0].customerId, 'client-1');
  assert.equal(page.taskRequests[0].view, 'add');
});

test('cleanup wording specifies the remaining-lead target and is visible only to Super Admin; cancellation does not write', async () => {
  const preview = { activeCount: 913, excess: 1, selectedCount: 1, canReachTarget: true, candidates: [{ id: 'candidate' }], selectedCandidateIds: ['candidate'] };
  const superAdmin = app({ role: 'SUPER_ADMIN', preview });
  const html = superAdmin.render();
  assert.match(html, /data-customer-module-cleanup title="[^"]*912 active leads remaining[^"]*"[^>]*>Preview lead cleanup \(target: 912\)/);
  for (const role of ['SALES_MANAGER', 'SALES_AGENT', 'PROJECT_MANAGER']) assert.doesNotMatch(app({ role }).render(), /data-customer-module-cleanup/);
  superAdmin.event('click', { closest: selector => selector === '[data-customer-module-cleanup]' ? {} : null });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(superAdmin.apiRequests, [{ url: '/api/leads/cleanup-unused', body: { dryRun: true, targetCount: 912 } }]);
  assert.equal(superAdmin.confirms.length, 1);
  assert.match(superAdmin.confirms[0], /All Meta-source, Meta-tagged, and Meta-attributed Leads are protected/);
});

test('Client normalization does not substitute general record update time for last activity time', () => {
  const updatedAt = '2026-10-08T00:00:00Z';
  const html = app({ items: [{ id: 'client-only', full_name: 'Client Only', updated_at: updatedAt }] }).render();
  assert.doesNotMatch(html, new RegExp(updatedAt));
  const actualEvent = '2026-10-09T00:00:00Z';
  assert.match(app({ items: [{ id: 'client-worked', updated_at: updatedAt, last_activity_at: actualEvent }] }).render(), new RegExp(actualEvent));
});
