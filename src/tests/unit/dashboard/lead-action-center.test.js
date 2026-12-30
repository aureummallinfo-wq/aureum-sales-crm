const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/dashboard/dashboard-module.js'), 'utf8');
const followupSource = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/follow-ups/followups-module.js'), 'utf8');
const timestamp = '2026-12-30T10:00:00Z';
const counts = { assignedCount: 100, needsAction: 89, pending: 50, dueSoon: 20, overdueUntouched: 19, timely: 7, workedLate: 3, unknown: 1, hotAtRisk: 12 };
const defaultItem = { leadId: 'lead-1', leadName: 'One Lead', agentId: 'a-1', agentName: 'Agent One', teamId: 't-1', teamName: 'Team One', state: 'overdue_untouched', assignedAt: '2026-12-29T05:00:00Z', dueAt: '2026-12-30T05:00:00Z', ageMinutes: 1740, firstResponseAt: null, status: 'New' };
function snapshot({ items = [defaultItem], summary = counts, pagination = { page: 1, pageSize: 25, total: 89, pages: 4 } } = {}) {
  return { asOf: timestamp, policy: { slaHours: 24, dueSoonHours: 4 }, summary, pagination, items,
    agentBreakdown: [{ ...summary, agentId: 'a-1', agentName: 'Agent One', teamId: 't-1', teamName: 'Team One' }],
    teamBreakdown: [{ ...summary, teamId: 't-1', teamName: 'Team One' }] };
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function harness(role = 'SALES_AGENT') {
  let signedIn = 'account-one';
  let handler = async () => snapshot();
  const requests = [], tasks = [], toasts = [], opened = [], events = {};
  const state = { role, authUser: { id: 'a-1', workspace_id: 'w1', team_id: 't-1' }, screen: 'dashboard', drawer: null, dashboard: {} };
  const window = {
    aureumPortalSessionKey: () => signedIn,
    AureumTaskNavigation: { async openForRecord(input) { tasks.push(input); return true; } },
    addEventListener(name, callback) { events[name] = callback; }
  };
  const context = {
    state, window, document: { addEventListener(name, callback) { (events[name] ||= []).push(callback); }, querySelector() { return null; } },
    icons: { arrow: '' }, URLSearchParams, Intl,
    apiFetch: async (url, options) => { requests.push({ url, options }); return handler(url, options); },
    canAccess: () => true,
    navigate: screen => { state.screen = screen; },
    openLead: async id => { opened.push(id); },
    showToast: message => toasts.push(message)
  };
  vm.runInNewContext(source, context, { filename: 'dashboard-module.js' });
  return { context, state, window, requests, tasks, toasts, opened, events,
    respond: fn => { handler = fn; },
    switchAccount: key => { signedIn = key; } };
}

test('uses server counts rather than paginated item length, renders scoped response fields and exact action', async () => {
  const app = harness();
  assert.equal(await app.context.loadLeadActionQueue(), true);
  assert.equal(app.requests[0].url, '/api/leads/action-queue?state=needs_action&page=1&pageSize=25');
  assert.equal(app.requests[0].options.cacheTtl, 0);
  const html = app.context.renderLeadActionCenter();
  assert.match(html, /Needs action<\/span><strong>89/);
  assert.match(html, /All assigned<\/span><strong>100/);
  assert.match(html, /Hot leads due \/ overdue<\/span><strong>12/);
  assert.match(html, /89 leads/);
  assert.match(html, /Page 1 of 4/);
  assert.match(html, /Age: 1d 5h/);
  assert.match(html, /Response due/);
  assert.match(html, /First response/);
  assert.match(html, /data-action-queue-task="lead-1"/);
  assert.doesNotMatch(html, /Agent breakdown|Team breakdown|Agent One|Team One/);
});

test('manager shows authorized server agent/team breakdown and scope filters, not client-computed results', async () => {
  const app = harness('SALES_MANAGER');
  await app.context.loadLeadActionQueue();
  const html = app.context.renderLeadActionCenter();
  assert.match(html, /Agent breakdown/);
  assert.match(html, /Team breakdown/);
  assert.match(html, /data-action-queue-scope="agentId" data-action-queue-value="a-1"/);
  assert.match(html, /data-action-queue-scope="teamId" data-action-queue-value="t-1"/);
  const context = app.context.leadActionContext();
  context.filters.agentId = 'a-1';
  context.filters.teamId = 't-1';
  context.filters.state = 'overdue_untouched';
  await app.context.loadLeadActionQueue();
  const url = new URL(app.requests.at(-1).url, 'https://crm.test');
  assert.equal(url.searchParams.get('agentId'), 'a-1');
  assert.equal(url.searchParams.get('teamId'), 't-1');
  assert.equal(url.searchParams.get('state'), 'overdue_untouched');
  assert.match(app.context.renderLeadActionCenter(), /Clear team \/ agent filter/);
});

test('closed unresolved assignments preserve response breach but show manager review instead of an impossible Add task', () => {
  const app=harness();
  for(const status of ['Closed Won','Not Interested','Invalid']){
    const row=app.context.leadActionRow({...defaultItem,status});
    assert.match(row,/Overdue/);
    assert.match(row,/Closed — manager review/);
    assert.match(row,/data-action-queue-lead="lead-1"/);
    assert.doesNotMatch(row,/data-action-queue-task/);
  }
  const unknown=app.context.leadActionRow({...defaultItem,state:'unknown',reason:'Qualifying response history is incomplete'});
  assert.match(unknown,/Qualifying response history is incomplete/);
  assert.doesNotMatch(unknown,/Assignment history not verified/);
});

test('owner scope drift is a separate management data-quality count, not response coverage', async () => {
  const app = harness('SALES_MANAGER');
  app.respond(async () => snapshot({ summary: { ...counts, ownerScopeDrift: 3 } }));
  await app.context.loadLeadActionQueue();
  const html = app.context.renderLeadActionCenter();
  assert.match(html, /3 assigned record\(s\) have a team ownership mismatch and are excluded from these totals/);
  assert.match(html, /All assigned<\/span><strong>100/);
  assert.match(html, /Overdue<\/span><strong>19/);
});

test('unknown evidence, malformed snapshots and loading are explicitly distinguished from zero', async () => {
  const app = harness();
  const pending = deferred();
  app.respond(() => pending.promise);
  const request = app.context.loadLeadActionQueue();
  assert.match(app.context.renderLeadActionCenter(), /Loading verified response data/);
  pending.resolve(snapshot({ items: [{ ...defaultItem, leadName: '<script>Injected</script>', state: 'unknown', assignedAt: null, dueAt: null, ageMinutes: null }] }));
  await request;
  const html = app.context.renderLeadActionCenter();
  assert.match(html, /Assignment history not verified/);
  assert.match(html, /Age: Unknown/);
  assert.match(html, /&lt;script&gt;Injected&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>|Age: 0m/);
  app.respond(async () => ({ items: [] }));
  assert.equal(await app.context.loadLeadActionQueue({ force: true }), false);
  const error = app.context.renderLeadActionCenter();
  assert.match(error, /Unable to load the lead action queue/);
  assert.doesNotMatch(error, /All assigned<\/span><strong>0/);
});

test('data from a previous sign-in cannot populate this action queue', async () => {
  const app = harness();
  const old = deferred();
  app.respond(() => old.promise);
  const previous = app.context.loadLeadActionQueue();
  app.switchAccount('account-two');
  app.respond(async () => snapshot({ items: [{ ...defaultItem, leadName: 'New Account Lead' }] }));
  assert.equal(await app.context.loadLeadActionQueue(), true);
  old.resolve(snapshot({ items: [{ ...defaultItem, leadName: 'Old Account Private Lead' }] }));
  assert.equal(await previous, false);
  const html = app.context.renderLeadActionCenter();
  assert.match(html, /New Account Lead/);
  assert.doesNotMatch(html, /Old Account Private Lead/);
});

test('a committed mutation discards the stale queue snapshot before the next request', async () => {
  const app = harness();
  await app.context.loadLeadActionQueue();
  assert.match(app.context.renderLeadActionCenter(), /Overdue<\/span><strong>19/);
  app.window.AureumLeadActionCenter.refresh();
  const html = app.context.renderLeadActionCenter();
  assert.match(html, /Loading verified response data/);
  assert.doesNotMatch(html, /Overdue<\/span><strong>19/);
});

test('notification deep link fetches authorized exact lead and invokes existing Task Centre', async () => {
  const app = harness();
  app.state.screen = 'my-leads';
  app.respond(async url => url.includes('action-queue?')
    ? snapshot()
    : { data: { id: 'lead/1', full_name: 'Fresh authorized lead', status: 'New' } });
  assert.equal(await app.window.AureumLeadActionCenter.open({ state: 'overdue_untouched', leadId: 'lead/1' }), true);
  assert.equal(app.state.screen, 'dashboard');
  assert.ok(app.requests.some(request => request.url === '/api/leads/lead%2F1' && request.options.force === true && request.options.cacheTtl === 0));
  assert.equal(app.tasks.length, 1);
  assert.equal(app.tasks[0].leadId, 'lead/1');
  assert.equal(app.tasks[0].leadName, 'Fresh authorized lead');
  assert.equal(app.tasks[0].view, 'add');
});

test('denied, mismatched and stale lead lookups never open another Task Centre', async () => {
  const app = harness();
  app.respond(async () => { throw new Error('Access denied'); });
  assert.equal(await app.context.openLeadActionRecord('lead-1', true), false);
  app.respond(async () => ({ data: { id: 'wrong-lead', status: 'New' } }));
  assert.equal(await app.context.openLeadActionRecord('lead-1', true), false);
  const pending = deferred();
  app.respond(() => pending.promise);
  const request = app.context.openLeadActionRecord('lead-1', true);
  app.switchAccount('account-two');
  pending.resolve({ data: { id: 'lead-1', status: 'New' } });
  assert.equal(await request, false);
  assert.equal(app.tasks.length, 0);
});

test('unavailable role/route and open drawers fail closed; terminal lead can be reviewed but not worked', async () => {
  const hr = harness('HR');
  assert.equal(hr.context.renderLeadActionCenter(), '');
  assert.equal(await hr.window.AureumLeadActionCenter.open({ state: 'needs_action' }), false);
  assert.equal(hr.requests.length, 0);
  const app = harness();
  app.state.drawer = 'followup';
  assert.equal(await app.context.openLeadActionRecord('lead-1', true), false);
  assert.equal(app.requests.length, 0);
  app.state.drawer = null;
  app.respond(async () => ({ data: { id: 'lead-1', status: 'Closed Won' } }));
  assert.equal(await app.context.openLeadActionRecord('lead-1', true), false);
  app.context.canAccess = screen => screen !== 'follow-ups';
  assert.equal(await app.context.openLeadActionRecord('lead-1', true), false);
  assert.equal(app.tasks.length, 0);
  assert.equal(await app.context.openLeadActionRecord('lead-1', false), true);
  assert.deepEqual(app.opened, ['lead-1']);
});

test('existing task navigation verifies session across asynchronous authorized lookup', () => {
  const start = followupSource.indexOf('async function openTaskForRecord');
  const end = followupSource.indexOf('function openFollowupComposer', start);
  const functionSource = followupSource.slice(start, end);
  assert.match(functionSource, /const sessionKey = window\.aureumPortalSessionKey\?\.\(\)/);
  assert.equal((functionSource.match(/sessionKey !== window\.aureumPortalSessionKey\?\.\(\)/g) || []).length, 2);
});

test('a response duration is only shown for valid assignment and verified response timestamps', () => {
  const app = harness();
  const timely = { ...defaultItem, state: 'timely', assignedAt: '2026-12-29T05:00:00Z', firstResponseAt: '2026-12-29T06:45:00Z' };
  assert.match(app.context.leadActionRow(timely), /Response time: 1h 45m/);
  assert.doesNotMatch(app.context.leadActionRow({ ...timely, state: 'unknown' }), /Response time:/);
  assert.doesNotMatch(app.context.leadActionRow({ ...timely, firstResponseAt: '2026-12-28T10:00:00Z' }), /Response time:/);
});

const flush = () => new Promise(resolve => setImmediate(resolve));
test('registry annotations batch unique exact linked IDs and ignore omitted or foreign leads', async () => {
  const app = harness();
  app.state.screen = 'my-leads';
  app.respond(async url => {
    const query = new URL(url, 'https://crm.test').searchParams;
    assert.deepEqual(query.getAll('leadIds'), ['lead-1','lead-2','lead-3']);
    return { asOf: timestamp, items: [defaultItem, { ...defaultItem, leadId: 'lead-2', state: 'unknown', dueAt: timestamp }, { ...defaultItem, leadId: 'foreign-id' }] };
  });
  const ui = app.window.AureumLeadActionCenter;
  ui.prepareAnnotations('my-leads', ['lead-3','lead-1','lead-2','lead-1',null]);
  ui.prepareAnnotations('my-leads', ['lead-2','lead-1','lead-3']);
  await flush();
  assert.equal(app.requests.length, 1);
  assert.match(app.requests[0].url, /^\/api\/leads\/action-states\?/);
  assert.match(ui.annotation('lead-1'), /Response: Overdue/);
  assert.match(ui.annotation('lead-1'), /Due: .* PKT/);
  assert.match(ui.annotation('lead-2'), /Response: Unknown/);
  assert.doesNotMatch(ui.annotation('lead-2'), /Due:/);
  assert.doesNotMatch(ui.annotation('lead-3'), /Response:/);
  assert.doesNotMatch(ui.annotation('foreign-id'), /Response:/);
  ui.prepareAnnotations('my-leads', ['lead-3','lead-2','lead-1']);
  await flush();
  assert.equal(app.requests.length, 1, 'ordinary rerenders reuse the bounded snapshot');
});

test('registry page change, successful mutation invalidation and session changes cannot retain stale badges', async () => {
  const app = harness();
  app.state.screen = 'customers';
  const ui = app.window.AureumLeadActionCenter;
  const first = deferred();
  app.respond(() => first.promise);
  ui.prepareAnnotations('customers', ['lead-1']);
  app.respond(async () => ({ asOf: timestamp, items: [{ ...defaultItem, leadId: 'lead-2', state: 'timely' }] }));
  ui.prepareAnnotations('customers', ['lead-2']);
  await flush();
  first.resolve({ asOf: timestamp, items: [defaultItem] });
  await flush();
  assert.match(ui.annotation('lead-2'), /Response: Timely/);
  assert.doesNotMatch(ui.annotation('lead-1'), /Response:/);
  ui.refresh();
  assert.doesNotMatch(ui.annotation('lead-2'), /Response:/);
  ui.prepareAnnotations('customers', ['lead-2']);
  await flush();
  assert.match(ui.annotation('lead-2'), /Response: Timely/);
  app.switchAccount('account-two');
  assert.doesNotMatch(ui.annotation('lead-2'), /Response:/);
});

test('registry batch API failure and unsupported roles omit annotation rather than inventing a response', async () => {
  const app = harness();
  app.state.screen = 'follow-ups';
  app.respond(async () => { throw new Error('503'); });
  app.window.AureumLeadActionCenter.prepareAnnotations('follow-ups', ['lead-1']);
  await flush();
  assert.doesNotMatch(app.window.AureumLeadActionCenter.annotation('lead-1'), /Response:/);
  app.window.AureumLeadActionCenter.prepareAnnotations('follow-ups', ['lead-1']);
  await flush();
  assert.equal(app.requests.length, 1, 'no request storm after an unavailable evidence source');
  const hr = harness('HR');
  hr.state.screen = 'customers';
  hr.window.AureumLeadActionCenter.prepareAnnotations('customers', ['lead-1']);
  assert.equal(hr.window.AureumLeadActionCenter.annotation('lead-1'), '');
  assert.equal(hr.requests.length, 0);
});

test('registry batches cap each request at a maximum of 100 IDs', async () => {
  const app = harness();
  app.state.screen = 'leads';
  const requestSizes = [];
  app.respond(async url => {
    requestSizes.push(new URL(url, 'https://crm.test').searchParams.getAll('leadIds').length);
    return { asOf: timestamp, items: [] };
  });
  app.window.AureumLeadActionCenter.prepareAnnotations('leads', Array.from({ length: 101 }, (_, index) => `lead-${index}`));
  await flush();
  assert.deepEqual(requestSizes, [100, 1]);
});

test('registries use only public lead IDs or linked lead foreign keys for the batch lookup', () => {
  const leadSource = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/leads/leads-module.js'), 'utf8');
  const clientSource = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/customers/customers-module.js'), 'utf8');
  assert.match(leadSource, /prepareAnnotations\?\.\(my \? 'my-leads' : 'leads', items\.map\(lead => lead\.id\)\)/);
  assert.match(clientSource, /prepareAnnotations\?\.\('customers', items\.map\(customer => customer\.lead_id \|\| customer\.leadId\)\)/);
  assert.match(followupSource, /prepareAnnotations\?\.\('follow-ups', itemsToRender\.map\(item => item\.lead_id \|\| item\.leadId\)\)/);
});
