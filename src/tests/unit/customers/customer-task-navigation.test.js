const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function customerPage({ items = [], detail = null } = {}) {
  const requests = [];
  const legacy = [];
  const notices = [];
  const clickHandlers = [];
  const state = { role: 'SALES_MANAGER', customers: { items }, customerDetail: detail ? { data: detail } : null, customerModule: { statusesLoaded: true } };
  const window = {
    AureumTaskNavigation: { openForRecord: async input => { requests.push({ ...input }); return true; } },
    openFollowupComposer: input => legacy.push(input)
  };
  const document = {
    querySelector: () => null,
    addEventListener(type, listener) { if (type === 'click') clickHandlers.push(listener); }
  };
  const context = vm.createContext({ state, window, document, render() {}, showToast: message => notices.push(message) });
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/customers/customers-module.js'), 'utf8'), context);
  async function action(kind, id) {
    const button = { dataset: { customerModuleAction: kind, customerId: id } };
    const event = { preventDefault() {}, target: { closest(selector) {
      if (selector === '[data-customer-module-action]') return button;
      if (selector.includes('[data-customer-module-action=') && selector.includes('"' + kind + '"')) return button;
      return null;
    } } };
    for (const handler of clickHandlers) await handler(event);
  }
  return { requests, legacy, notices, action };
}

test('record-specific Client Add task uses linked lead identity and Task Centre once', async () => {
  const app = customerPage({ items: [{ id: 'client-1', lead_id: 'lead-1', full_name: 'Client One', status: 'New' }] });
  await app.action('add-task', 'client-1');
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].leadId, 'lead-1');
  assert.equal(app.requests[0].customerId, 'client-1');
  assert.equal(app.requests[0].view, 'add');
  assert.equal(app.legacy.length, 0);
});

test('record-specific Client Schedule follow-up uses Task Centre rather than the legacy composer', async () => {
  const app = customerPage({ items: [{ id: 'client-1', lead_id: 'lead-1', full_name: 'Client One', status: 'New' }] });
  await app.action('follow-up', 'client-1');
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].customerId, 'client-1');
  assert.equal(app.requests[0].view, 'add');
  assert.equal(app.legacy.length, 0);
});

test('Client drawer outside the current page uses its true linked lead for task actions', async () => {
  const app = customerPage({ detail: { id: 'client-offpage', lead_id: 'lead-offpage', full_name: 'Off-page Client', status: 'New' } });
  await app.action('add-task', 'client-offpage');
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].leadId, 'lead-offpage');
  assert.equal(app.requests[0].customerId, 'client-offpage');
  assert.equal(app.requests[0].view, 'add');
});

test('Client without a lead uses its own identity for task history', async () => {
  const app = customerPage({ items: [{ id: 'client-only', full_name: 'Client Only', status: 'New' }] });
  await app.action('task-history', 'client-only');
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].customerId, 'client-only');
  assert.equal(app.requests[0].leadId || '', '');
  assert.equal(app.requests[0].view, 'history');
  assert.equal(app.legacy.length, 0);
});
