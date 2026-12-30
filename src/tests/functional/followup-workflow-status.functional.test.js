const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { startApiServer } = require('../helpers/api-test-server');
const { workflowStatusForFollowUp, sqlWorkflowStatus, recentRecordedFollowUpTask } = require('../../../backend/followup-filter-types');

const stageLabels = { arrange_meeting: 'Arrange Meeting', meet_client: 'Meet Client', follow_up: 'Follow-up' };
const recentCall = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Genuine recorded call.' };
const scheduledMeeting = (subtype, day = 20) => ({
  task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: subtype,
  notes: 'Plan the next client meeting action.', due_date: `2099-12-${day}`, due_time: '14:30'
});
const query = (options = {}) => new URLSearchParams({
  page: '1', pageSize: '10', activeList: '1', ...options
});

test('recorded activity projection uses one genuine history event and not scheduling metadata', () => {
  const call = { id: '1', activity_type: 'Call', created_at: '2030-01-01T10:00:00Z', metadata: { task_subtype: 'Answered', task_outcome: 'Connected' } };
  const scheduled = { id: '2', activity_type: 'Meeting scheduled', created_at: '2030-01-01T11:00:00Z', metadata: { task_subtype: 'Arrange Meeting' } };
  const synthetic = { id: '3', activity_type: 'Meeting', created_at: '2030-01-01T12:00:00Z', metadata: { task_action: 'Arrange Meeting', task_subtype: 'Meet Client' } };
  const phoneFailed = { id: '4', activity_type: 'Phone call', created_at: '2030-01-01T13:00:00Z', metadata: { task_subtype: 'Busy' } };
  const meeting = { id: '5', activity_type: 'Meeting', created_at: '2030-01-01T14:00:00Z', metadata: { task_action: 'Meeting', task_subtype: 'Company', task_outcome: 'Done' } };
  assert.deepEqual(recentRecordedFollowUpTask([synthetic, scheduled]), { type: '', subtype: '', outcome: '' });
  assert.deepEqual(recentRecordedFollowUpTask([scheduled, call, synthetic]), { type: 'Call', subtype: 'Answered', outcome: 'Connected' });
  assert.deepEqual(recentRecordedFollowUpTask([synthetic, call, phoneFailed]), { type: 'Call', subtype: 'Not answered', outcome: 'Busy' });
  assert.deepEqual(recentRecordedFollowUpTask([meeting, call, phoneFailed]), { type: 'Meeting', subtype: 'Company', outcome: 'Done' });
  assert.equal(workflowStatusForFollowUp({ follow_up_type: 'Meeting', task_subtype: 'Arrange Meeting', next_task_type: 'Meeting' }), '', 'recent or generic meeting metadata is not a stage');
  assert.equal(workflowStatusForFollowUp({ follow_up_type: 'Meeting', next_task_type: 'Meeting', next_task_subtype: 'Company/site visit' }), '', 'a historical meeting subtype is not a planned action');
  assert.equal(workflowStatusForFollowUp({ follow_up_type: 'Site Visit Reminder', next_task_type: 'Message', next_task_subtype: 'SMS' }), '', 'an explicit non-meeting pending task overrides a stale type alias');
});

test('memory workflow status is server-authoritative, scoped, read-only, and updates after a real Task Centre save', async t => {
  const api = await startApiServer(t);
  const cookies = {
    own: await api.login('adan@aureum.com'),
    other: await api.login('saqib@aureum.com'),
    manager: await api.login('dua@aureum.com'),
    admin: await api.login('waqas@aureum.com')
  };
  const request = (scope, route, method = 'GET', body, key) => api.request(route, {
    method, headers: { cookie: cookies[scope], 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const entries = [];
  async function fixture(scope, label, next) {
    const index = entries.length;
    const created = await request(scope, '/api/leads', 'POST', {
      full_name: `Workflow QA ${label}`, phone: `+923124567${String(index).padStart(3, '0')}`, interested_in: 'Shop', city: 'Lahore'
    });
    assert.equal(created.response.status, 201, created.text);
    const saved = await request(scope, `/api/leads/${created.body.data.id}/task-centre`, 'POST', {
      recent: recentCall, next
    }, `workflow-qa-${index}`);
    assert.equal(saved.response.status, 201, saved.text);
    entries.push(saved.body.data.id);
    return saved.body.data.id;
  }
  for (let index = 0; index < 11; index++) await fixture('own', `Arrange ${index}`, scheduledMeeting('Arrange Meeting', 10 + index));
  const meetId = await fixture('own', 'Meet', scheduledMeeting('Meet Client'));
  const followId = await fixture('own', 'Follow', scheduledMeeting('Follow-up'));
  const messageId = await fixture('own', 'Message', {
    task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent',
    notes: 'Send appointment reminder.', due_date: '2099-12-23', due_time: '10:00'
  });
  const otherId = await fixture('other', 'Other agent', scheduledMeeting('Arrange Meeting'));

  const list = async (scope, options = {}, route = scope === 'own' || scope === 'other' ? '/api/follow-ups/my' : '/api/follow-ups') => {
    const result = await request(scope, `${route}?${query({ q: 'Workflow QA', sortKey: 'dueDate', sortDirection: 'asc', ...options })}`);
    assert.equal(result.response.status, 200, result.text);
    return result.body;
  };
  const original = (await request('own', `/api/follow-ups/${entries[0]}`)).body;
  const first = await list('own', { workflowStatus: 'arrange_meeting' });
  const nextPage = await list('own', { workflowStatus: 'arrange_meeting', page: '2' });
  assert.deepEqual([first.data.length, nextPage.data.length], [10, 1]);
  assert.deepEqual([first.meta.total, nextPage.meta.total, first.meta.summary.all, nextPage.meta.summary.all], [11, 11, 11, 11]);
  assert.deepEqual([...first.data, ...nextPage.data].map(row => row.id), entries.slice(0, 11));
  assert.ok([...first.data, ...nextPage.data].every(row => row.workflow_status === 'arrange_meeting' && row.recorded_task_type === 'Call' && row.recorded_task_subtype === 'Answered' && row.recorded_task_outcome === 'Connected' && row.pending_task_type === 'Meeting'));
  assert.deepEqual((await list('own', { workflowStatus: 'meet_client' })).data.map(row => [row.id, row.workflow_status]), [[meetId, 'meet_client']]);
  assert.deepEqual((await list('own', { workflowStatus: 'follow_up' })).data.map(row => [row.id, row.workflow_status]), [[followId, 'follow_up']]);
  const all = await list('own', { pageSize: '100' });
  assert.equal(all.meta.total, 14);
  assert.equal(all.data.find(row => row.id === messageId).workflow_status, '', 'All must retain non-meeting pending tasks without fabricating a workflow stage');
  assert.equal(all.data.some(row => row.id === otherId), false);
  assert.equal((await list('own', { workflowStatus: 'arrange_meeting', date: 'today' })).meta.total, 0);
  assert.equal((await list('own', { workflowStatus: 'arrange_meeting', date: 'today' })).meta.summary.all, 11);
  assert.equal((await list('own', { workflowStatus: 'arrange_meeting', recentTaskType: 'Meeting' })).meta.total, 0, 'legacy API filters retain their independent meaning');
  assert.deepEqual((await list('other', { workflowStatus: 'arrange_meeting' })).data.map(row => row.id), [otherId]);
  assert.equal((await list('manager', { workflowStatus: 'arrange_meeting' })).meta.total, 12);
  assert.equal((await list('admin', { workflowStatus: 'arrange_meeting' })).meta.total, 12);
  assert.ok(all.meta.facets.workflowStatuses.some(facet => facet.value === 'arrange_meeting' && facet.count === 11));
  for (const invalid of ['Meeting', 'closed_won', 'not_interested', 'unknown']) {
    const result = await request('own', `/api/follow-ups/my?${query({ workflowStatus: invalid })}`);
    assert.equal(result.response.status, 422, result.text);
  }
  const afterQueries = (await request('own', `/api/follow-ups/${entries[0]}`)).body;
  assert.deepEqual(afterQueries.activity, original.activity, 'selecting a status must not write history');
  assert.deepEqual(afterQueries.notes, original.notes, 'selecting a status must not write notes');

  const saved = await request('own', `/api/follow-ups/${entries[0]}/task-centre`, 'PATCH', {
    recent: { ...recentCall, notes: 'Recorded the next real call.' },
    next: scheduledMeeting('Meet Client', 24)
  });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal((await list('own', { workflowStatus: 'arrange_meeting' })).meta.total, 10);
  const transitioned = await list('own', { workflowStatus: 'meet_client' });
  assert.equal(transitioned.meta.total, 2);
  assert.ok(transitioned.data.some(row => row.id === entries[0] && row.recorded_task_type === 'Call' && row.recorded_task_subtype === 'Answered' && row.recorded_task_outcome === 'Connected' && row.workflow_status === 'meet_client'));
  assert.ok((await request('own', `/api/follow-ups/${entries[0]}`)).body.activity.length > original.activity.length);
  const completed = await request('own', `/api/follow-ups/${entries[0]}/complete`, 'PATCH', { completion_note: 'Completed fixture' });
  assert.equal(completed.response.status, 200, completed.text);
  assert.equal((await list('own', { workflowStatus: 'meet_client' })).meta.total, 1);
  assert.equal((await list('own', { pageSize: '100' })).meta.total, 13);
});

test('JS and relational workflow-stage resolution agree for canonical, legacy, unknown and terminal reminders', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8');
  await db.exec(migration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(migration('003_workspace_settings.sql'));
  await db.exec(migration('012_opportunity_closure.sql'));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Workflow QA','workflow-qa') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'workflow-team','Workflow team') RETURNING id", [workspace.id]);
  const [newStatus] = await sql.query("INSERT INTO crm.lead_statuses (workspace_id,legacy_id,name,slug) VALUES ($1,'new','New','new') RETURNING id", [workspace.id]);
  const agents = [];
  for (const label of ['owner','other']) {
    const [row] = await sql.query(`INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id)
      VALUES ($1,$2,$3,$2,'test','sales_agent',$4) RETURNING id`, [workspace.id, label, `${label}@example.test`, team.id]);
    agents.push(row);
  }
  const cases = [
    { id: 'arrange', type: 'Meeting', metadata: { next_task_type: 'Meeting', next_task_subtype: 'Arrange Meeting' }, expected: 'arrange_meeting' },
    { id: 'meet', type: 'Meeting', metadata: { next_task_type: 'Meeting', next_task_subtype: 'Meet Client' }, expected: 'meet_client' },
    { id: 'follow', type: 'Meeting', metadata: { next_task_type: 'Meeting', next_task_subtype: 'Follow-up' }, expected: 'follow_up' },
    { id: 'legacy-arrange', type: 'Meeting scheduled', metadata: {}, expected: 'arrange_meeting' },
    { id: 'legacy-meet', type: 'Site Visit Reminder', metadata: {}, expected: 'meet_client' },
    { id: 'legacy-follow', type: 'General Follow-up', metadata: {}, expected: 'follow_up' },
    { id: 'generic-meeting', type: 'Meeting', metadata: {}, expected: '' },
    { id: 'invalid-subtype', type: 'Meeting', metadata: { next_task_type: 'Meeting', next_task_subtype: 'Unknown' }, expected: '' },
    { id: 'message', type: 'Message', metadata: { next_task_type: 'Message', next_task_subtype: 'SMS' }, expected: '' },
    { id: 'completed', type: 'Meeting', metadata: { next_task_type: 'Meeting', next_task_subtype: 'Meet Client' }, status: 'Completed', expected: '' },
    { id: 'terminal', type: 'Meeting', metadata: { next_task_type: 'Meeting', next_task_subtype: 'Not Interested Client' }, expected: '' },
    { id: 'other-owner', type: 'Meeting', metadata: { next_task_type: 'Meeting', next_task_subtype: 'Arrange Meeting' }, ownerIndex: 1, expected: 'arrange_meeting' }
  ];
  // Add more matches than the page size, with a distinct selected reminder for each customer.
  for (let index = 0; index < 9; index++) cases.push({ id: `arrange-more-${index}`, type: 'Meeting', metadata: { next_task_type: 'Meeting', next_task_subtype: 'Arrange Meeting' }, expected: 'arrange_meeting' });
  const inserts = new Map();
  for (const [index, item] of cases.entries()) {
    const owner = agents[item.ownerIndex || 0].id;
    const phone = `0301${String(index).padStart(7, '0')}`;
    const [lead] = await sql.query(`INSERT INTO crm.leads (workspace_id,legacy_id,full_name,phone,city,status_id,priority,assigned_agent_id,assigned_team_id)
      VALUES ($1,$2,$2,$3,'Lahore',$4,'Medium',$5,$6) RETURNING id`, [workspace.id, `lead-${item.id}`, phone, newStatus.id, owner, team.id]);
    const [customer] = await sql.query(`INSERT INTO crm.customers (workspace_id,legacy_id,lead_id,full_name,phone,assigned_agent_id,assigned_team_id)
      VALUES ($1,$2,$3,$2,$4,$5,$6) RETURNING id`, [workspace.id, `customer-${item.id}`, lead.id, phone, owner, team.id]);
    const [row] = await sql.query(`INSERT INTO crm.follow_ups (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,priority,status,metadata,completed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Medium',$9,$10::jsonb,$11) RETURNING *`, [workspace.id,item.id,lead.id,customer.id,owner,team.id,item.type,`2099-12-${String(index+1).padStart(2,'0')}T10:00:00+05:00`,item.status || 'Pending', JSON.stringify(item.metadata),item.status === 'Completed' ? '2026-01-01T10:00:00Z' : null]);
    inserts.set(item.id, row);
    assert.equal(workflowStatusForFollowUp(row), item.expected, `JS: ${item.id}`);
    const [{ stage }] = await sql.query(`SELECT ${sqlWorkflowStatus('f')} AS stage FROM crm.follow_ups f WHERE f.id=$1`, [row.id]);
    assert.equal(stage || '', item.expected, `SQL: ${item.id}`);
  }
  const arrange = inserts.get('arrange');
  await sql.query(`INSERT INTO crm.follow_up_activities (follow_up_id,actor_user_id,activity_type,description,metadata,created_at) VALUES
    ($1,$2,'Call','Recorded call','{"task_subtype":"Answered","task_outcome":"Connected"}','2030-01-01T11:00:00Z'),
    ($1,$2,'Meeting','Synthetic planned meeting','{"task_action":"Arrange Meeting","task_subtype":"Meet Client"}','2030-01-01T12:00:00Z'),
    ($1,$2,'Site Visit Reminder','Schedule event','{}','2030-01-01T13:00:00Z')`, [arrange.id, arrange.assigned_agent_id]);
  await sql.query(`INSERT INTO crm.follow_ups (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,priority,status,metadata)
    VALUES ($1,'duplicate-not-current',$2,$3,$4,$5,'Meeting','2099-12-31T10:00:00+05:00','Medium','Pending','{"next_task_type":"Meeting","next_task_subtype":"Meet Client"}'::jsonb)`, [workspace.id,arrange.lead_id,arrange.customer_id,arrange.assigned_agent_id,arrange.assigned_team_id]);

  const admin = { role: 'super_admin', id: 'admin', workspace_id: workspace.id };
  const owner = { role: 'sales_agent', id: 'owner', workspace_id: workspace.id, team_id: 'workflow-team' };
  const list = (user, options = {}) => repository.listFollowUps({ workspaceId: workspace.id, user, notify: false,
    activeList: true, includeCompleted: false, pagination: { page: 1, pageSize: 10, offset: 0 }, ...options });
  const first = await list(admin, { workflowStatus: 'arrange_meeting' });
  const next = await list(admin, { workflowStatus: 'arrange_meeting', pagination: { page: 2, pageSize: 10, offset: 10 } });
  assert.deepEqual([first.rows.length, next.rows.length], [10, 2]);
  assert.equal(first.meta.total, 12);
  assert.equal(next.meta.total, 12);
  assert.ok([...first.rows, ...next.rows].every(row => row.workflow_status === 'arrange_meeting'));
  const recordedCall = first.rows.find(row => row.id === 'arrange');
  assert.deepEqual([recordedCall.recorded_task_type, recordedCall.recorded_task_subtype, recordedCall.recorded_task_outcome], ['Call', 'Answered', 'Connected']);
  const filteredByRecorded = await list(admin, { workflowStatus: 'arrange_meeting', recentTaskType: 'Call' });
  assert.deepEqual(filteredByRecorded.rows.map(row => row.id), ['arrange']);
  assert.equal((await list(admin, { workflowStatus: 'arrange_meeting', recentTaskType: 'Meeting' })).meta.total, 0);
  assert.equal((await list(owner, { workflowStatus: 'arrange_meeting' })).meta.total, 11);
  assert.deepEqual((await list(admin, { workflowStatus: 'meet_client' })).rows.map(row => row.id).sort(), ['legacy-meet','meet']);
  assert.deepEqual((await list(admin, { workflowStatus: 'follow_up' })).rows.map(row => row.id).sort(), ['follow','legacy-follow']);
  const all = await list(admin, { pagination: { page: 1, pageSize: 100, offset: 0 } });
  assert.ok(all.rows.some(row => row.id === 'message' && row.workflow_status === ''));
  const unrecorded = all.rows.find(row => row.id === 'legacy-meet');
  assert.deepEqual([unrecorded.recorded_task_type, unrecorded.recorded_task_subtype, unrecorded.recorded_task_outcome], ['', '', '']);
  assert.ok(!all.rows.some(row => row.id === 'duplicate-not-current'));
  assert.ok(all.meta.facets.workflowStatuses.some(facet => facet.value === 'arrange_meeting' && facet.count === 12));
  for (const token of Object.keys(stageLabels)) {
    const filtered = await list(admin, { workflowStatus: token, pagination: { page: 1, pageSize: 100, offset: 0 } });
    assert.equal(filtered.meta.total, cases.filter(item => item.expected === token).length, token);
    assert.equal(filtered.meta.summary.all, filtered.meta.total, token);
  }
  const api = createRelationalApi({ repository, workspaceId: workspace.id, json: (res, status, body) => { Object.assign(res, { status, body }); return true; }, followUpView: row => row });
  const invalid = {};
  await api.handle({ method: 'GET' }, invalid, new URL('http://crm.test/api/follow-ups?activeList=1&workflowStatus=Not%20Interested'), admin);
  assert.equal(invalid.status, 422);
  const valid = {};
  await api.handle({ method: 'GET' }, valid, new URL('http://crm.test/api/follow-ups?activeList=1&workflowStatus=meet_client'), admin);
  assert.equal(valid.status, 200);
  assert.deepEqual(valid.body.data.map(row => [row.id,row.workflow_status]).sort(), [['legacy-meet','meet_client'], ['meet','meet_client']]);
});
