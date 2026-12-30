const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const peers = [{ agentId: 'peer-id', agentName: 'Peer Name', id: 'peer-id', fullName: 'Peer Name' }];
const roles = ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT'];

test('dashboard recent leads keeps the ownership filter in every sales role, with self scope locked and no peer query', async () => {
  const source = read('frontend/features/dashboard/dashboard-module.js');
  assert.match(source, /dashboardRecentLeadAgentFilterOptions\(allAgentPerformance\)\}\$\{dashboardRecentLeadDateFilterOptions\(\)/);
  for (const role of roles) {
    const requests = [];
    const state = { role, authUser: { id: 'self' }, dashboardRecentLeadAgentId: 'peer-id' };
    const context = { state, window: {}, document: { addEventListener() {} }, URLSearchParams, apiFetch(url) { requests.push(url); return {}; } };
    vm.runInNewContext(source, context);
    const markup = context.dashboardRecentLeadAgentFilterOptions(peers);
    assert.match(markup, /<span>Assigned Agent<\/span>/);
    const agent = role === 'SALES_AGENT';
    if (agent) {
      assert.match(markup, /disabled><option>My assigned leads<\/option>/);
      assert.doesNotMatch(markup, /peer-id|Peer Name/);
    } else {
      assert.match(markup, /peer-id/);
      assert.match(markup, /All agents/);
      assert.doesNotMatch(markup, /disabled/);
    }
    await context.dashboardInitialEndpoint();
    const query = new URL(requests[0], 'https://crm.test').searchParams;
    assert.equal(query.get('assignedAgentId'), agent ? null : 'peer-id');
  }
});

test('task filters keep the same order; agents cannot select or submit another assignee', async () => {
  const source = read('frontend/features/tasks/tasks-module.js');
  for (const role of roles) {
    const requests = [];
    const state = { role, authUser: { id: 'self' }, tasks: { users: peers, items: [], filters: { assignedTo: 'peer-id', priority: 'High' } } };
    const context = {
      state, window: {}, document: { addEventListener() {} }, URLSearchParams,
      pageHeader: () => '', kpi: () => '', canAccess: () => true, render() {},
      AureumSearch: { capture() {}, restore() {} },
      apiFetch(url) { requests.push(url); return Promise.resolve({ data: [] }); }
    };
    vm.runInNewContext(source, context);
    const markup = context.renderTasks();
    assert.deepEqual([...markup.matchAll(/<label class="form-field"><span>([^<]+)/g)].map(match => match[1]), ['Search', 'Status', 'Priority', 'Assignee']);
    const agent = role === 'SALES_AGENT';
    if (agent) {
      assert.match(markup, /disabled><option>My assigned tasks<\/option>/);
      assert.doesNotMatch(markup, /peer-id|Peer Name/);
      assert.equal(state.tasks.filters.assignedTo, 'all');
      state.tasks.filters.assignedTo = 'peer-id';
    } else {
      assert.match(markup, /peer-id/);
    }
    await context.loadTasks();
    const query = new URL(requests[0], 'https://crm.test').searchParams;
    assert.equal(query.get('priority'), 'High');
    assert.equal(query.get('assignedTo'), agent ? null : 'peer-id');
    assert.equal(requests.length, 1);
  }
});

test('follow-ups shell forbids stale or forged assignee IDs for agents without removing permitted manager filters', async () => {
  const shell = read('frontend/app-shell.js');
  const start = shell.indexOf('async function loadFollowups(');
  const source = shell.slice(start, shell.indexOf('\nfunction renderFollowups(', start));
  for (const role of roles) {
    const requests = [];
    const state = { role, authUser: { id: 'self' }, followups: { items: [] }, followupModule: { agentId: 'peer-id', workflowStatus: 'followup', city: 'Lahore' } };
    const context = { state, window: {}, portalSessionKey: () => role, render() {}, apiFetch(url) { requests.push(url); return Promise.resolve({ data: [] }); } };
    vm.runInNewContext(source, context);
    await context.loadFollowups(true);
    assert.equal(requests.length, 1);
    const url = new URL(requests[0], 'https://crm.test');
    const agent = role === 'SALES_AGENT';
    assert.equal(url.pathname, agent ? '/api/follow-ups/my' : '/api/follow-ups');
    assert.equal(url.searchParams.get('agentId'), agent ? null : 'peer-id');
    assert.equal(url.searchParams.get('workflowStatus'), 'followup');
    assert.equal(url.searchParams.get('city'), 'Lahore');
    assert.equal(state.followups.error, '');
  }
});

