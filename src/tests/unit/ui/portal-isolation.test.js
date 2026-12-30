const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const shell = fs.readFileSync(path.join(__dirname, '../../../../frontend/app-shell.js'), 'utf8');
function browser(fetch) {
  const window = { setTimeout, clearTimeout };
  const context = vm.createContext({ window, document: { querySelector: () => null }, fetch, AbortController, URL, console });
  vm.runInContext(shell.slice(0, shell.indexOf('/* Personal display preferences')), context);
  for (const name of ['loadFollowups', 'loadCustomers']) {
    const start = shell.indexOf(`async function ${name}(`);
    const end = shell.indexOf('\nfunction ', start);
    vm.runInContext(shell.slice(start, end), context);
  }
  vm.runInContext('render = () => {}; window.test = { state, apiFetch, portalSessionKey, loadFollowups, loadCustomers };', context);
  return window.test;
}
const user = (id, workspace_id = 'lahore') => ({ id, workspace_id, role: 'sales_agent', team_id: 'team-a' });
const response = (name, status = 200) => ({ ok: status === 200, status, json: async () => ({ data: [{ id: name }], error: 'Expired session' }) });

test('profile changes clear customer records, follow-ups, details and cached responses', async () => {
  let requests = 0;
  const app = browser(async () => response(`result-${++requests}`));
  app.state.authUser = user('adan');
  const priorScope = app.portalSessionKey();
  const old = await app.apiFetch('/api/follow-ups/my', { cacheTtl: 15000 });
  await app.apiFetch('/api/follow-ups/my', { cacheTtl: 15000 });
  assert.equal(requests, 1);
  app.state.followups.items = old.data;
  app.state.customers.items = [{ id: 'private-customer' }];
  app.state.followupDetail = { data: { id: 'private-reminder' } };
  app.state.notificationsData = [{ message: 'Private customer' }];
  app.state.authUser = user('saqib');
  assert.notEqual(app.portalSessionKey(), priorScope);
  assert.equal(app.state.followups.items.length, 0);
  assert.equal(app.state.customers.items.length, 0);
  assert.equal(app.state.followupDetail, null);
  assert.equal(app.state.notificationsData.length, 0);
  const current = await app.apiFetch('/api/follow-ups/my', { cacheTtl: 15000 });
  assert.equal(requests, 2);
  assert.equal(current.data[0].id, 'result-2');
});

test('Follow-ups requests use workflow status and lead temperature, and ignore retired filter state', async () => {
  const urls = [];
  const app = browser(async url => { urls.push(url); return response('reminder'); });
  app.state.authUser = user('agent');
  Object.assign(app.state.followupModule, {
    leadStatus: 'Contacted', clientType: 'international', status: 'Pending', priority: 'High', temperature: 'very_hot', city: 'Lahore', date: 'today', recentTaskType: 'Call', nextTaskType: 'Follow-up', taskType: 'Call', taskGroup: 'Call', type: 'Call', overdueType: 'Call', workflowStatus: 'meet_client', recordedTaskType: 'Call', recordedTaskSubtype: 'Not answered', recordedTaskOutcome: 'Busy', search: 'Sample'
  });
  await app.loadFollowups();
  assert.equal(urls.length, 1);
  const params = new URL(urls[0], 'https://crm.example.test').searchParams;
  assert.equal(params.has('leadStatus'), false);
  assert.equal(params.has('clientType'), false);
  assert.equal(params.has('status'), false);
  assert.equal(params.has('priority'), false);
  assert.equal(params.get('temperature'), 'very_hot');
  assert.equal(params.get('city'), 'Lahore');
  assert.equal(params.get('date'), 'today');
  assert.equal(params.has('recentTaskType'), false);
  assert.equal(params.has('nextTaskType'), false);
  assert.equal(params.has('taskType'), false);
  assert.equal(params.has('taskGroup'), false);
  assert.equal(params.has('type'), false);
  assert.equal(params.has('overdueTask'), false);
  assert.equal(params.get('workflowStatus'), 'meet_client');
  assert.equal(params.get('recordedTaskType'), 'Call');
  assert.equal(params.get('recordedTaskSubtype'), 'Not answered');
  assert.equal(params.get('recordedTaskOutcome'), 'Busy');
  assert.equal(params.get('q'), 'Sample');
  assert.equal(app.state.followups.appliedTemperature, 'very_hot');
  assert.equal(app.state.followups.appliedWorkflowStatus, 'meet_client');
  assert.equal(app.state.followups.appliedRecordedTaskType, 'Call');
  assert.equal(app.state.followups.appliedRecordedTaskSubtype, 'Not answered');
  assert.equal(app.state.followups.appliedRecordedTaskOutcome, 'Busy');
  app.state.followupModule.recordedTaskType = '';
  app.state.followupModule.recordedTaskSubtype = '';
  app.state.followupModule.recordedTaskOutcome = '';
  app.state.followupModule.temperature = '';
  app.state.followupModule.workflowStatus = '';
  await app.loadFollowups();
  assert.equal(new URL(urls[1], 'https://crm.example.test').searchParams.has('temperature'), false);
  assert.equal(new URL(urls[1], 'https://crm.example.test').searchParams.has('workflowStatus'), false);
  assert.equal(app.state.followups.appliedTemperature, '');
  assert.equal(app.state.followups.appliedWorkflowStatus, '');
  for (const field of ['recordedTaskType', 'recordedTaskSubtype', 'recordedTaskOutcome']) {
    assert.equal(new URL(urls[1], 'https://crm.example.test').searchParams.has(field), false);
    assert.equal(app.state.followups['applied' + field[0].toUpperCase() + field.slice(1)], '');
  }
});

test('late workflow Status responses cannot overwrite the selected newer status results', async () => {
  const pending = [];
  const app = browser(() => new Promise(resolve => pending.push(resolve)));
  app.state.authUser = user('adan');
  app.state.followupModule.workflowStatus = 'arrange_meeting';
  const oldResult = app.loadFollowups();
  app.state.followupModule.workflowStatus = 'meet_client';
  const newResult = app.loadFollowups();
  pending[1](response('meet-reminder'));
  await newResult;
  pending[0](response('stale-arrange-reminder'));
  await oldResult;
  assert.equal(app.state.followups.appliedWorkflowStatus, 'meet_client');
  assert.equal(app.state.followups.items[0].id, 'meet-reminder');
});

test('late follow-up and customer responses cannot overwrite the new profile', async () => {
  const pending = [];
  const app = browser(() => new Promise(resolve => pending.push(resolve)));
  app.state.authUser = user('adan');
  const oldFollowups = app.loadFollowups();
  const oldCustomers = app.loadCustomers();
  app.state.authUser = user('saqib');
  const newFollowups = app.loadFollowups();
  const newCustomers = app.loadCustomers();
  pending[2](response('saqib-reminder'));
  pending[3](response('saqib-customer'));
  await Promise.all([newFollowups, newCustomers]);
  pending[0](response('adan-reminder'));
  pending[1](response('adan-customer'));
  await Promise.all([oldFollowups, oldCustomers]);
  assert.equal(app.state.followups.items[0].id, 'saqib-reminder');
  assert.equal(app.state.customers.items[0].id, 'saqib-customer');
  assert.equal(app.state.followups.error, '');
  assert.equal(app.state.customers.error, '');
});

test('an old unauthorized response cannot sign out the next profile', async () => {
  let finish;
  const app = browser(() => new Promise(resolve => { finish = resolve; }));
  app.state.authUser = user('adan');
  const oldRequest = app.apiFetch('/api/follow-ups/my');
  const rejected = assert.rejects(oldRequest, /account changed/);
  app.state.authUser = user('saqib');
  finish(response('old', 401));
  await rejected;
  assert.equal(app.state.authUser.id, 'saqib');
});

test('workspace, team and logout changes invalidate the same account scope', () => {
  const app = browser(async () => response('unused'));
  app.state.authUser = user('agent');
  const lahore = app.portalSessionKey();
  app.state.followups.items = [{ id: 'lahore-only' }];
  app.state.authUser = user('agent', 'other-city');
  assert.notEqual(app.portalSessionKey(), lahore);
  assert.equal(app.state.followups.items.length, 0);
  app.state.customers.items = [{ id: 'other-city-only' }];
  app.state.authUser = { ...app.state.authUser, team_id: 'team-b' };
  assert.equal(app.state.customers.items.length, 0);
  app.state.followups.items = [{ id: 'team-b-only' }];
  app.state.authUser = null;
  assert.equal(app.state.followups.items.length, 0);
});

test('late recorded task responses cannot overwrite rows or option counts for a newer parent/subtype/outcome selection', async () => {
  const pending = [];
  const app = browser(() => new Promise(resolve => pending.push(resolve)));
  app.state.authUser = user('adan');
  Object.assign(app.state.followupModule, { recordedTaskType: 'Call', recordedTaskSubtype: 'Answered', recordedTaskOutcome: 'Connected' });
  const oldResult = app.loadFollowups();
  Object.assign(app.state.followupModule, { recordedTaskType: 'Meeting', recordedTaskSubtype: 'Company', recordedTaskOutcome: 'Done' });
  const newResult = app.loadFollowups();
  const current = { total: 3, types: { Call: 2, Meeting: 1 }, subtypes: { Company: 1 }, outcomes: { Done: 1 } };
  const stale = { total: 999, types: { Call: 999 }, subtypes: { Answered: 999 }, outcomes: { Connected: 999 } };
  const result = (id, recordedTasks) => ({ ok: true, status: 200, json: async () => ({ data: [{ id }], meta: { facets: { recordedTasks } } }) });
  pending[1](result('current-company-meeting',current));
  await newResult;
  pending[0](result('stale-connected-call',stale));
  await oldResult;
  assert.equal(app.state.followups.appliedRecordedTaskType,'Meeting');
  assert.equal(app.state.followups.appliedRecordedTaskSubtype,'Company');
  assert.equal(app.state.followups.appliedRecordedTaskOutcome,'Done');
  assert.equal(app.state.followups.items[0].id,'current-company-meeting');
  assert.deepEqual(app.state.followups.meta.facets.recordedTasks,current);
  app.state.authUser = user('saqib');
  assert.equal(app.state.followups.items.length,0);
  assert.ok(!app.state.followups.meta?.facets?.recordedTasks,'prior profile counts are cleared');
});
