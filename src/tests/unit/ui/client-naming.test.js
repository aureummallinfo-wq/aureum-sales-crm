const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const clientModule = read('frontend/features/customers/customers-module.js');
const fixture = { id: 'client-1', lead_id: 'lead-1', full_name: 'Test Client', phone: '+923001234567', status: 'New' };

function clientPage(role, { list = { items: [fixture] }, detail = null, editing = false } = {}) {
  const requests = [], downloads = [], toasts = [], handlers = new Map();
  let blob;
  const state = { role, customers: list, customerDetail: detail, customerModule: { statusesLoaded: true, editing } };
  const window = { AureumFollowUpNoteUI: { activity: () => '', fields: () => '', closureReasonField: () => '', closureReasonHintField: () => '' }, addEventListener() {} };
  const document = {
    addEventListener: (type, handler) => handlers.set(type, handler),
    querySelector: () => null, querySelectorAll: () => [],
    createElement(tag) { assert.equal(tag, 'a'); return { click() { downloads.push(this.download); } }; }
  };
  const context = { window, document, state, render() {}, person: name => name, pageHeader: (eyebrow, title, copy, actions) => `<h1>${title}</h1>${actions || ''}`, showToast: message => toasts.push(message),
    apiFetch: async (endpoint, options) => { requests.push({ endpoint, options }); return { data: [fixture] }; },
    Blob, URLSearchParams, URL: { createObjectURL(value) { blob = value; return 'blob:fixture'; }, revokeObjectURL() {} } };
  vm.runInNewContext(clientModule, context);
  return { render: window.renderCustomers, drawer: window.renderCustomerDrawer, requests, downloads, toasts,
    async exportCsv() { handlers.get('click')({ preventDefault() {}, target: { closest: selector => selector === '[data-customer-module-export]' ? {} : null } }); await new Promise(resolve => setImmediate(resolve)); return blob && blob.text(); } };
}

test('Clients registry shows one consistent heading and accessible row actions for every sales role', () => {
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER', 'SALES_AGENT']) {
    const html = clientPage(role).render();
    assert.match(html, /<h1>Clients<\/h1>/);
    assert.match(html, /class="kpi-label">Total Clients<\/span>/);
    assert.match(html, /aria-label="Total Clients"/);
    assert.doesNotMatch(html, /Matching Clients/);
    assert.match(html, /Client registry/);
    assert.match(html, /All Clients/);
    assert.match(html, />Edit client<\/button>/);
    assert.match(html, /data-customer-module-export>Export Clients CSV/);
    assert.doesNotMatch(html, /<h1>Customers<\/h1>|>Edit customer<|>All Customers</);
  }
});

test('Clients loading/error/empty states and profile editing use the same display term', () => {
  const loading = clientPage('SALES_MANAGER', { list: { items: [], loading: true } }).render();
  assert.match(loading, /<h1>Clients<\/h1>/);
  assert.match(clientPage('SALES_MANAGER', { list: { items: [], error: 'Fixture error' } }).render(), /Unable to load clients/);
  assert.match(clientPage('SALES_MANAGER', { list: { items: [] } }).render(), /No clients found/);
  assert.match(clientPage('SALES_MANAGER').drawer(), /Loading permitted client details/);
  const drawer = clientPage('SALES_MANAGER', { detail: { data: fixture } }).drawer();
  assert.match(drawer, />Client relationship</);
  assert.match(drawer, /Close client profile/);
  assert.match(drawer, />Client status</);
  assert.match(drawer, />Change client status</);
  const editor = clientPage('SALES_MANAGER', { detail: { data: fixture }, editing: true }).drawer();
  assert.match(editor, /Edit client profile/);
  assert.match(editor, />Save client</);
  assert.match(editor, /id="customer-module-edit-form"/);
});

test('Client CSV download name changes while role-aware API paths, columns and record values are preserved', async () => {
  for (const [role, endpoint] of [['SALES_AGENT', '/api/customers/my'], ['SALES_MANAGER', '/api/customers'], ['SUPER_ADMIN', '/api/customers']]) {
    const page = clientPage(role);
    const csv = await page.exportCsv();
    assert.equal(page.requests.length, 1);
    assert.equal(page.requests[0].endpoint, endpoint);
    assert.deepEqual(page.downloads, ['aureum-clients.csv']);
    assert.match(csv, /^Name,Phone,WhatsApp,Email,City,Interested In,Budget,Assigned Agent,Status\nTest Client,\+923001234567,/);
    assert.deepEqual(page.toasts, ['Client CSV downloaded']);
  }
});

test('Dashboard Client KPI naming keeps the same API-backed counts and destination', () => {
  const context = { state: { role: 'SALES_MANAGER' }, window: {}, document: { addEventListener() {} } };
  vm.runInNewContext(read('frontend/features/dashboard/dashboard-module.js'), context);
  const summary = { myCustomers: 17, totalCustomers: 21, activeCustomers: 20 };
  for (const [role, label, value] of [['SALES_AGENT', 'My Clients', 17], ['SALES_MANAGER', 'Team Clients', 21], ['PROJECT_MANAGER', 'Team Clients', 21], ['SUPER_ADMIN', 'Total Clients', 21]]) {
    const html = context.dashboardSummaryKpis(summary, role);
    assert.match(html, new RegExp(`data-dashboard-kpi-screen="customers"[^>]*aria-label="Open ${label}"`));
    assert.match(html, new RegExp(`<div class="dashboard-stat-title">${label}</div><div class="dashboard-stat-value">${value}</div>`));
    assert.doesNotMatch(html, /(?:My|Team|Total) Customers/);
  }
  assert.ok(context.window.dashboardContracts.dashboardRoleConfig.SALES_AGENT.quickActions.some(([screen, label]) => screen === 'customers' && label === 'Open Clients'));
});

test('Shared navigation, report tabs, and configuration display Clients without renaming route/permission keys', () => {
  const shell = read('frontend/app-shell.js');
  assert.match(shell, /customers: '\/customers'/);
  assert.match(shell, /customers: 'Clients'/);
  assert.match(shell, /\['customers', 'Clients', 'customers'\]/);
  assert.match(shell, /customers: \['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'PROJECT_MANAGER'\]/);
  const reports = read('frontend/reports-users-runtime.js');
  assert.match(reports, /\['customers', 'Clients', 'Client records and activity'\]/);
  assert.match(reports, /item === 'customers' \? 'Clients'/);
  for (const file of ['frontend/module9-settings-account-runtime.js', 'frontend/settings-system-enhancements.js']) assert.match(read(file), /'customer-statuses', 'Client statuses'/);
  assert.match(read('frontend/features/leads/leads-module.js'), /linkedCustomerId\(lead\) \? 'Client profile' : 'Create client'/);
  assert.match(read('frontend/features/follow-ups/followups-module.js'), /<label>Client<select name="customer_id" required><option value="">Choose a client/);
});
