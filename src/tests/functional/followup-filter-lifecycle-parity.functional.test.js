const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { startApiServer } = require('../helpers/api-test-server');
const { projectNewLead } = require('../../../backend/lead-new-lifecycle');
const { recentRecordedLeadTask, recentRecordedFollowUpTask, recordedTaskFilterTuple } = require('../../../backend/followup-filter-types');

const paging = { page: 1, pageSize: 100, offset: 0 };
const facetMap = result => Object.fromEntries(result.meta.facets.leadStatuses.map(facet => [facet.value, facet.count]));
const countRowsByStatus = rows => rows.reduce((counts, row) => {
  counts[row.lead_status] = (counts[row.lead_status] || 0) + 1;
  return counts;
}, {});

const scheduledActions = ['Arrange_Meeting', 'Meeting-Scheduled', 'Booking Follow_up'];
test('legacy scheduling-only Meeting is neither lifetime work nor a structured recorded task', () => {
  const record = { status: 'New', tags: ['New'] };
  const events = scheduledActions.map((task_action, i) => ({ id: String(i), activity_type: 'Meeting', description: 'Schedule only', metadata: { task_action }, created_at: '2030-03-01T10:00:00Z' }));
  assert.equal(projectNewLead(record, { activities: events }).is_new, true);
  assert.equal(recentRecordedLeadTask(events).type, '');
  assert.deepEqual(recordedTaskFilterTuple(recentRecordedFollowUpTask(events)), { type: 'Unrecorded', subtype: '', outcome: '' });
  const actual = { id: 'real', activity_type: 'Meeting', description: 'Genuine meeting attempt', metadata: { task_action: 'Meeting', task_subtype: 'Company', task_outcome: 'Attempt' }, created_at: '2030-02-01T10:00:00Z' };
  const history = [...events, actual];
  assert.equal(projectNewLead(record, { activities: history }).is_new, false);
  assert.equal(recentRecordedLeadTask(history).type, 'Meeting');
  assert.deepEqual(recordedTaskFilterTuple(recentRecordedFollowUpTask(history)), { type: 'Meeting', subtype: 'Company', outcome: 'Attempt' });
});

// A stored New status on a worked seed record used to produce a New facet
// even though its row displayed the projected Contacted status.
test('memory follow-up status filters and facets reconcile with lifetime New projection', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('waqas@aureum.com');
  async function get(params = {}) {
    const query = new URLSearchParams({ activeList: '1', page: '1', pageSize: '100', ...params });
    const result = await api.request('/api/follow-ups?' + query, { headers: { cookie } });
    assert.equal(result.response.status, 200, result.text);
    return result.body;
  }
  const all = await get();
  assert.equal(all.data.length, all.meta.total);
  assert.deepEqual(facetMap(all), countRowsByStatus(all.data));
  for (const [status, count] of Object.entries({ New: 0, ...countRowsByStatus(all.data) })) {
    const filtered = await get({ leadStatus: status });
    assert.equal(filtered.meta.total, count, status);
    assert.equal(filtered.meta.facets.recordedTasks.total, count, 'recorded count uses the same lead status scope');
    assert.ok(filtered.data.every(row => row.lead_status === status), status);
  }
});

test('memory New vs Unrecorded distinguish a mere reminder, a genuine note, and a real call', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = async (route, method = 'GET', body) => {
    const result = await api.request(route, { method, headers: { cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return result;
  };
  async function fixture(id) {
    const created = await request('/api/leads', 'POST', { full_name: `Filter Lifecycle QA ${id}`, phone: '+923174893' + id, interested_in: 'Shop', tags: ['Qualified'] });
    assert.equal(created.response.status, 201, created.text);
    assert.equal(created.body.data.is_new, true);
    const reminder = await request('/api/follow-ups', 'POST', {
      customer_id: created.body.data.customer_id, assigned_agent_id: 'usr_003', follow_up_type: 'Call',
      priority: 'Medium', due_date: '2099-12-20', due_time: '10:00', notes: 'Future reminder only.'
    });
    assert.equal(reminder.response.status, 201, reminder.text);
    return { lead: created.body.data.id, reminder: reminder.body.data.id };
  }
  const untouched = await fixture('001');
  const noted = await fixture('002');
  const note = await request(`/api/leads/${noted.lead}/notes`, 'POST', { note: 'Genuine sales discussion without a structured task.', next_followup_days: 'none' });
  assert.equal(note.response.status, 201, note.text);
  async function list(params) {
    const query = new URLSearchParams({ activeList: '1', page: '1', pageSize: '100', q: 'Filter Lifecycle QA', ...params });
    const result = await request('/api/follow-ups/my?' + query);
    assert.equal(result.response.status, 200, result.text);
    return result.body;
  }
  const newUnrecorded = await list({ leadStatus: 'New', recordedTaskType: 'Unrecorded' });
  assert.deepEqual(newUnrecorded.data.map(row => row.id), [untouched.reminder]);
  assert.equal(newUnrecorded.meta.facets.recordedTasks.total, 1);
  const workedUnrecorded = await list({ leadStatus: 'Contacted', recordedTaskType: 'Unrecorded' });
  assert.deepEqual(workedUnrecorded.data.map(row => row.id), [noted.reminder]);
  assert.equal(workedUnrecorded.meta.facets.recordedTasks.total, 1);
  const saved = await request(`/api/follow-ups/${untouched.reminder}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy', notes: 'Actual contact attempt.' },
    next: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Arrange Meeting', due_date: '2099-12-21', due_time: '11:00', notes: 'Plan next meeting.' }
  });
  assert.equal(saved.response.status, 200, saved.text);
  const old = await list({ leadStatus: 'New', recordedTaskType: 'Unrecorded' });
  assert.equal(old.meta.total, 0);
  assert.equal(old.meta.facets.recordedTasks.total, 0);
  const call = await list({ leadStatus: 'Contacted', workflowStatus: 'arrange_meeting', recordedTaskType: 'Call', recordedTaskSubtype: 'Not answered', recordedTaskOutcome: 'Busy' });
  assert.deepEqual(call.data.map(row => row.id), [untouched.reminder]);
  assert.equal(call.meta.facets.recordedTasks.types.Call, 1);
});

test('relational active paged/unpaged lists share canonical reminder and terminal legacy suppression while history remains readable', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const migration of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', migration), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Filter QA','qa') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'qa-team','QA') RETURNING id", [workspace.id]);
  const [newStatus] = await sql.query("INSERT INTO crm.lead_statuses(workspace_id,legacy_id,name,slug) VALUES($1,'new','New','new') RETURNING id", [workspace.id]);
  const [legacyClosed] = await sql.query("INSERT INTO crm.lead_statuses(workspace_id,legacy_id,name,slug) VALUES($1,'closed-lost','Closed Lost','closed-lost') RETURNING id", [workspace.id]);
  const [owner] = await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'qa-user','test@example.test','QA','test','sales_agent',$2) RETURNING id", [workspace.id, team.id]);
  async function relationship(id, { tags = [], statusId = newStatus.id, customerTags = [] } = {}) {
    const [lead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,phone,status_id,assigned_agent_id,assigned_team_id,metadata) VALUES($1,$2,$2,'03010000000',$3,$4,$5,$6::jsonb) RETURNING id", [workspace.id, id, statusId, owner.id, team.id, JSON.stringify({ tags })]);
    const [customer] = await sql.query("INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,phone,assigned_agent_id,assigned_team_id,metadata) VALUES($1,$2,$3,$2,'03010000000',$4,$5,$6::jsonb) RETURNING id", [workspace.id, 'customer-' + id, lead.id, owner.id, team.id, JSON.stringify({ tags: customerTags })]);
    return { lead, customer };
  }
  async function remind(id, { lead, customer }, date, outcome) {
    const [reminder] = await sql.query("INSERT INTO crm.follow_ups(workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,status,priority) VALUES($1,$2,$3,$4,$5,$6,'Call',$7,'Pending','Medium') RETURNING id", [workspace.id, id, lead.id, customer.id, owner.id, team.id, date + 'T10:00:00+05:00']);
    if (outcome) await sql.query("INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,'Call','QA actual work',$3::jsonb,'2030-01-01T10:00:00Z')", [reminder.id, owner.id, JSON.stringify({ task_subtype: outcome === 'Busy' ? 'Not answered' : 'Answered', task_outcome: outcome })]);
    return reminder;
  }
  const duplicate = await relationship('duplicate-client');
  await remind('canonical', duplicate, '2099-12-10', 'Connected');
  await remind('duplicate', duplicate, '2099-12-20', 'Busy');
  const scheduled = await relationship('new-scheduled');
  const scheduledReminder = await remind('new-scheduled-reminder', scheduled, '2099-12-11', null);
  for (const task_action of scheduledActions) {
    await sql.query("INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,'Meeting','Schedule only',$3::jsonb,'2030-03-01T10:00:00Z')", [scheduledReminder.id, owner.id, JSON.stringify({ task_action })]);
  }
  const closedCases = [
    ['closed-array', { tags: ['New', 'Closed Lost'] }],
    ['closed-string', { tags: 'New;Closed_Lost' }],
    ['closed-raw', {}],
    ['closed-customer-string', { customerTags: 'New | Not_Interested' }],
    ['invalid-array', { tags: ['Invalid'] }]
  ];
  for (const [id, data] of closedCases) await remind(id + '-reminder', await relationship(id, data), '2099-12-15', 'Connected');
  // Simulate a historical imported status mismatch after a reminder already existed;
  // the database correctly refuses scheduling a fresh reminder for a closed lead.
  await sql.query("UPDATE crm.leads SET status_id=$1 WHERE legacy_id='closed-raw' AND workspace_id=$2", [legacyClosed.id, workspace.id]);
  const before = await sql.query('SELECT legacy_id,status,cancelled_by_closure,metadata FROM crm.follow_ups ORDER BY legacy_id');
  const user = { role: 'super_admin', id: 'admin', workspace_id: workspace.id };
  const params = { workspaceId: workspace.id, user, notify: false, activeList: true, includeCompleted: false };
  for (const filters of [
    { selectedDate: '2099-12-20', recordedTaskType: 'Call', recordedTaskOutcome: 'Busy' },
    { selectedDate: '2099-12-20' },
    { recordedTaskType: 'Call', recordedTaskOutcome: 'Busy' }
  ]) {
    const unpaged = await repository.listFollowUps({ ...params, ...filters });
    const paged = await repository.listFollowUps({ ...params, ...filters, pagination: paging });
    assert.deepEqual(unpaged.map(row => row.id), [], 'older duplicate cannot match a different date or recorded outcome');
    assert.deepEqual(paged.rows.map(row => row.id), []);
    assert.equal(paged.meta.total, 0);
  }
  const active = await repository.listFollowUps({ ...params, pagination: paging });
  const activeUnpaged = await repository.listFollowUps(params);
  assert.deepEqual(active.rows.map(row => row.id), ['canonical', 'new-scheduled-reminder']);
  assert.deepEqual(activeUnpaged.map(row => row.id), ['canonical', 'new-scheduled-reminder']);
  assert.equal(active.meta.facets.recordedTasks.total, 2);
  assert.deepEqual(facetMap(active), { Contacted: 1, New: 1 });
  const unrecorded = await repository.listFollowUps({ ...params, leadStatus: 'New', recordedTaskType: 'Unrecorded', pagination: paging });
  assert.deepEqual(unrecorded.rows.map(row => row.id), ['new-scheduled-reminder']);
  assert.equal(unrecorded.rows[0].recorded_task_type, '');
  assert.equal(unrecorded.meta.facets.recordedTasks.types.Unrecorded, 1);
  assert.equal(unrecorded.meta.facets.recordedTasks.types.Meeting, 0);
  const history = { ...params, activeList: false, includeHistory: true, includeCompleted: true };
  for (const [id] of closedCases) {
    const historical = await repository.listFollowUps({ ...history, leadId: id });
    assert.deepEqual(historical.map(row => row.id), [id + '-reminder'], 'terminal reminder history is retained');
  }
  const duplicateHistory = await repository.listFollowUps({ ...history, leadId: 'duplicate-client' });
  assert.deepEqual(duplicateHistory.map(row => row.id), ['canonical', 'duplicate']);
  assert.deepEqual(await sql.query('SELECT legacy_id,status,cancelled_by_closure,metadata FROM crm.follow_ups ORDER BY legacy_id'), before, 'filters never mutate old work');
  await sql.query("INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,'Meeting','Genuine meeting attempt',$3::jsonb,'2030-02-01T10:00:00Z')", [scheduledReminder.id, owner.id, JSON.stringify({ task_action: 'Meeting', task_subtype: 'Company', task_outcome: 'Attempt' })]);
  const genuineMeeting = await repository.listFollowUps({ ...params, leadStatus: 'Contacted', recordedTaskType: 'Meeting', recordedTaskSubtype: 'Company', recordedTaskOutcome: 'Attempt', pagination: paging });
  assert.deepEqual(genuineMeeting.rows.map(row => row.id), ['new-scheduled-reminder']);
  assert.equal(genuineMeeting.rows[0].recorded_task_outcome, 'Attempt');
  assert.equal(genuineMeeting.meta.facets.recordedTasks.outcomes.Attempt, 1);
  assert.equal(facetMap(genuineMeeting).New ?? 0, 0);
});
