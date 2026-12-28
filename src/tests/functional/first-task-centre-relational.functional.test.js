const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');

const NEXT = {
  task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later',
  notes: 'Call the prospect again.', due_date: '2099-11-02', due_time: '12:15'
};

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8')
    .replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
  for (const name of ['002_production_crm_schema.sql', '003_workspace_settings.sql',
    '012_opportunity_closure.sql', '014_edit_saved_notes.sql',
    '016_closed_won_followup_lifecycle.sql', '036_lead_reassignment_acknowledgement.sql',
    '037_meta_assignment_needs_action.sql', '040_merge_closed_lost_into_not_interested.sql',
    '043_followup_task_centre_v2.sql', '044_followup_command_receipts.sql',
    '052_first_task_centre_evidence.sql']) await db.exec(migration(name));
  const rows = rows => rows.map(row => row.updated_at ? { ...row, updated_at: new Date(row.updated_at) } : row);
  const sql = {
    query: async (query, params = []) => rows((await db.query(query, params)).rows),
    pool: { connect: async () => ({
      query: async (query, params = []) => {
        const result = await db.query(query, params);
        return { ...result, rows: rows(result.rows) };
      }, release() {}
    }) }
  };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('First Task Centre','first-task-centre') RETURNING id");
  await sql.query(`INSERT INTO crm.lead_statuses(workspace_id,legacy_id,name,slug) VALUES
    ($1,'new','New','new'),($1,'contacted','Contacted','contacted'),
    ($1,'not_interested','Not Interested','not-interested'),($1,'closed_won','Closed Won','closed-won')`, [workspace.id]);
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Sales') RETURNING id", [workspace.id]);
  const [agent] = await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'agent','agent@example.test','Agent','test','sales_agent',$2) RETURNING id", [workspace.id, team.id]);
  await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'other','other@example.test','Other','test','sales_agent',$2)", [workspace.id, team.id]);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team', full_name: 'Agent', screen_access: ['leads', 'my-leads', 'customers', 'follow-ups'] };
  const other = { ...actor, id: 'other', full_name: 'Other' };
  const createLead = async id => {
    const [lead] = await sql.query(`INSERT INTO crm.leads(workspace_id,legacy_id,full_name,status_id,assigned_agent_id,assigned_team_id)
      VALUES($1,$2,$3,(SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New'),$4,$5) RETURNING id`,
    [workspace.id, id, `Prospect ${id}`, agent.id, team.id]);
    return lead;
  };
  const request = async (route, body, key, user = actor, method = 'POST') => {
    const response = {};
    const api = createRelationalApi({ repository, workspaceId: workspace.id,
      json: (_, status, payload) => { response.status = status; response.body = payload; return true; },
      readBody: async req => req.body, leadView: row => row, customerView: row => row,
      followUpView: row => row });
    await api.handle({ method, headers: { 'idempotency-key': key }, body }, response,
      new URL(route, 'http://crm.test'), user);
    return response;
  };
  return { sql, repository, workspaceId: workspace.id, actor, other, createLead, request };
}

test('client quick filters count the full authorized scope and match paginated results', { timeout: 60_000 }, async t => {
  const { sql, repository, workspaceId, actor, createLead, request } = await fixture(t);
  const first = await createLead('quick-first');
  const second = await createLead('quick-second');
  const [agent] = await sql.query("SELECT id FROM crm.users WHERE legacy_id='agent'");
  await sql.query(`INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,customer_status)
    VALUES($1,'quick-c1',$2,'First',$4,'Contacted'),($1,'quick-c2',$3,'Second',$4,'Closed Won')`,
  [workspaceId, first.id, second.id, agent.id]);
  await sql.query(`INSERT INTO crm.lead_assignment_history(lead_id,to_agent_id,requires_action) VALUES($1,$2,true)`, [first.id, agent.id]);
  await sql.query(`INSERT INTO crm.follow_ups(workspace_id,lead_id,assigned_agent_id,follow_up_type,due_at)
    VALUES($1,$2,$3,'Call',now()+interval '1 day')`, [workspaceId, first.id, agent.id]);
  const options = { workspaceId, user: actor, pagination: { page: 1, pageSize: 1, offset: 0 } };
  const all = await repository.listCustomers(options);
  assert.deepEqual(all.meta.quickCounts, { all: 2, needsAction: 1, active: 1, followUps: 1 });
  for (const quickFilter of ['needsAction','active','followUps']) {
    const result = await repository.listCustomers({ ...options, quickFilter });
    assert.equal(result.meta.total, 1);
    assert.equal(result.rows[0].lead_id, 'quick-first');
    assert.deepEqual(result.meta.quickCounts, all.meta.quickCounts);
  }
  assert.equal((await request('/api/customers?quickFilter=invalid', null, null, actor, 'GET')).status, 400);
});

test('relational first Call records one attempt and future task, then replays without duplicate effects', { timeout: 60_000 }, async t => {
  const { sql, repository, workspaceId, actor, other, createLead, request } = await fixture(t);
  const lead = await createLead('new-prospect');
  const payload = {
    recent: { task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy', notes: 'The line was busy.' },
    next: NEXT, temperature: 'hot'
  };
  const route = '/api/leads/new-prospect/task-centre';
  const denied = await request(route, payload, 'first-denied', other);
  assert.equal(denied.status, 403);
  const missingKey = await request(route, payload, undefined);
  assert.equal(missingKey.status, 422);
  const invalid = await request(route, { ...payload, next: { ...NEXT, due_date: '2000-01-01' } }, 'first-invalid');
  assert.equal(invalid.status, 422);
  assert.equal((await sql.query('SELECT id FROM crm.customers WHERE lead_id=$1', [lead.id])).length, 0,
    'rejected first save must not create a customer or a reminder');
  assert.equal((await sql.query('SELECT id FROM crm.follow_ups WHERE lead_id=$1', [lead.id])).length, 0);

  const first = await request(route, payload, 'first-save-001');
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.meta.idempotentReplay, false);
  assert.ok(first.body.meta.commandId);
  assert.equal(first.body.data.due_date, NEXT.due_date);
  assert.equal(first.body.data.task_subtype, 'Not answered');
  const [stored] = await sql.query('SELECT id,status,customer_id FROM crm.follow_ups WHERE lead_id=$1', [lead.id]);
  assert.equal(stored.status, 'Pending');
  assert.ok(stored.customer_id, 'a previously untagged lead acquires its customer relationship atomically');
  const [counts] = await sql.query(`SELECT
    (SELECT count(*)::integer FROM crm.follow_up_activities WHERE follow_up_id=$1) AS follow_up_activities,
    (SELECT count(*)::integer FROM crm.lead_activities WHERE lead_id=$2) AS lead_activities,
    (SELECT count(*)::integer FROM crm.customer_activities WHERE customer_id=$3) AS customer_activities,
    (SELECT count(*)::integer FROM crm.follow_up_command_receipts WHERE follow_up_id=$1) AS receipts,
    (SELECT count(*)::integer FROM crm.outbox_events WHERE aggregate_id=$1 AND event_type='follow_up_task_centre_created') AS outbox`,
  [stored.id, lead.id, stored.customer_id]);
  assert.deepEqual(counts, { follow_up_activities: 1, lead_activities: 1, customer_activities: 1, receipts: 1, outbox: 1 });
  const after = await repository.getLead(workspaceId, 'new-prospect');
  assert.equal(after.status, 'New', 'an unanswered call is an attempt, not successful contact');
  assert.equal(after.last_contacted_at, null);
  assert.equal(after.lead_temperature, 'hot');
  assert.equal((await sql.query('SELECT id FROM crm.lead_temperature_history WHERE lead_id=$1', [lead.id])).length, 1);

  const replay = await request(route, payload, 'first-save-001');
  assert.equal(replay.status, 201, JSON.stringify(replay.body));
  assert.equal(replay.body.meta.idempotentReplay, true);
  assert.equal(replay.body.data.id, first.body.data.id);
  assert.equal((await sql.query('SELECT id FROM crm.follow_up_activities WHERE follow_up_id=$1', [stored.id])).length, 1);
  assert.equal((await sql.query('SELECT id FROM crm.follow_ups WHERE lead_id=$1', [lead.id])).length, 1);
  const conflict = await request(route, { ...payload, temperature: 'cold' }, 'first-save-001');
  assert.equal(conflict.status, 409);
  const active = await request(route, payload, 'first-second-command');
  assert.equal(active.status, 409, 'a new command must open the existing Task Centre');
  assert.equal((await sql.query('SELECT id FROM crm.follow_up_command_receipts WHERE follow_up_id=$1', [stored.id])).length, 1);

  // Verify the relational registry reads actual first and subsequent Task
  // Centre writes, rather than merely matching hand-built activity fixtures.
  const filteredIds = async (recentTaskType, recentTaskSubtype) => (await repository.listLeads({
    workspaceId, user: actor, recentTaskType, recentTaskSubtype
  })).map(row => row.id);
  const clientLeadIds = async (recentTaskType, recentTaskSubtype, temperature) => (await repository.listCustomers({
    workspaceId, user: actor, recentTaskType, recentTaskSubtype, temperature
  })).map(row => row.lead_id);
  const [firstActivity] = await sql.query('SELECT activity_type,metadata FROM crm.lead_activities WHERE lead_id=$1', [lead.id]);
  assert.equal(firstActivity.activity_type, 'Call');
  assert.equal(firstActivity.metadata.task_subtype, 'Not answered');
  assert.deepEqual(await filteredIds('Call', 'Not answered'), ['new-prospect']);
  assert.deepEqual(await filteredIds('Call', 'Answered'), []);
  assert.deepEqual(await clientLeadIds('Call', 'Not answered', 'hot'), ['new-prospect']);
  assert.deepEqual(await clientLeadIds('Call', 'Answered', 'hot'), []);
  const updateRoute = `/api/follow-ups/${first.body.data.id}/task-centre`;
  const update = await request(updateRoute, {
    recent: { task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Customer replied', notes: 'Client replied.' },
    next: NEXT, temperature: 'hot', expected_updated_at: new Date(first.body.data.updated_at).toISOString()
  }, 'subsequent-save-001', actor, 'PATCH');
  assert.equal(update.status, 200, JSON.stringify(update.body));
  const [messageActivity] = await sql.query("SELECT activity_type,metadata FROM crm.lead_activities WHERE lead_id=$1 AND activity_type='Message'", [lead.id]);
  assert.equal(messageActivity.metadata.task_channel, 'WhatsApp');
  assert.deepEqual(await filteredIds('Message', 'WhatsApp'), ['new-prospect']);
  assert.deepEqual(await filteredIds('Call', 'Not answered'), []);
  assert.deepEqual(await clientLeadIds('Message', 'WhatsApp', 'hot'), ['new-prospect']);
  assert.deepEqual(await clientLeadIds('Call', 'Not answered'), []);

  // A separate terminal disposition is represented as an additional Meeting
  // activity, but was never an actual recent meeting with the client.
  const terminal = await request(updateRoute, {
    recent: payload.recent, next: null, temperature: 'cold', expected_updated_at: new Date(update.body.data.updated_at).toISOString(),
    terminal_disposition: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested', notes: 'Do not schedule another task.' }
  }, 'subsequent-terminal-001', actor, 'PATCH');
  assert.equal(terminal.status, 200, JSON.stringify(terminal.body));
  assert.deepEqual(await filteredIds('Call', 'Not answered'), ['new-prospect']);
  assert.deepEqual(await filteredIds('Meeting'), []);
  assert.deepEqual(await clientLeadIds('Call', 'Not answered', 'cold'), ['new-prospect']);
  assert.deepEqual(await clientLeadIds('Meeting'), []);
});

test('relational first terminal decision is history only, idempotent, and leaves no active reminder', { timeout: 60_000 }, async t => {
  const { sql, repository, workspaceId, createLead, request } = await fixture(t);
  const lead = await createLead('terminal-prospect');
  const body = {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not interested', notes: 'Client declined.' },
    next: null, temperature: 'cold'
  };
  const route = '/api/leads/terminal-prospect/task-centre';
  const first = await request(route, body, 'first-terminal-001');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data, null);
  assert.equal(first.body.meta.terminal, true);
  const [history] = await sql.query('SELECT id,status,cancelled_by_closure,customer_id FROM crm.follow_ups WHERE lead_id=$1', [lead.id]);
  assert.equal(history.status, 'Cancelled');
  assert.equal(history.cancelled_by_closure, true);
  assert.ok(history.customer_id);
  const activities = await sql.query('SELECT metadata FROM crm.follow_up_activities WHERE follow_up_id=$1', [history.id]);
  assert.equal(activities.filter(item => item.metadata?.command_id === first.body.meta.commandId).length, 1,
    'the Recent task is recorded once alongside the closure history');
  assert.equal((await sql.query("SELECT id FROM crm.notifications WHERE related_entity_id=$1 AND event_key IN ('follow_up_due','follow_up_overdue') AND NOT is_read", [history.id])).length, 0);
  assert.equal((await repository.getLead(workspaceId, 'terminal-prospect')).status, 'Not Interested');
  const replay = await request(route, body, 'first-terminal-001');
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.meta.idempotentReplay, true);
  assert.equal((await sql.query('SELECT id FROM crm.follow_ups WHERE lead_id=$1', [lead.id])).length, 1);
  assert.equal((await sql.query('SELECT id FROM crm.follow_up_activities WHERE follow_up_id=$1', [history.id])).length, activities.length);
});

test('relational first customer Task Centre attaches staged evidence and rolls back invalid save', { timeout: 60_000 }, async t => {
  const { sql, repository, workspaceId, actor, other, createLead, request } = await fixture(t);
  const lead = await createLead('meeting-prospect');
  await sql.query("INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id) SELECT workspace_id,'meeting-customer',id,full_name,assigned_agent_id,assigned_team_id FROM crm.leads WHERE id=$1", [lead.id]);
  await assert.rejects(repository.createInitialTaskEvidence(workspaceId, 'customer', 'meeting-customer', other, {
    storage_key: 'outside.webp', original_file_name: 'outside.webp', mime_type: 'image/webp', byte_size: 8, sha256: 'a'.repeat(64)
  }), /scope/i);
  const evidence = await repository.createInitialTaskEvidence(workspaceId, 'customer', 'meeting-customer', actor, {
    storage_key: 'outside.webp', original_file_name: 'outside.webp', mime_type: 'image/webp', byte_size: 8, sha256: 'a'.repeat(64)
  });
  const body = {
    recent: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done',
      evidence_ids: [evidence.id], notes: 'Met the client outside the office.' },
    next: NEXT, temperature: 'very_hot'
  };
  const invalid = await request('/api/customers/meeting-customer/task-centre',
    { ...body, next: { ...NEXT, due_date: '2000-01-01' } }, 'meeting-invalid');
  assert.equal(invalid.status, 422);
  assert.equal((await sql.query('SELECT id FROM crm.follow_ups WHERE lead_id=$1', [lead.id])).length, 0);
  assert.equal((await sql.query('SELECT state FROM crm.follow_up_evidence WHERE id=$1', [evidence.id]))[0].state, 'staged');
  const first = await request('/api/customers/meeting-customer/task-centre', body, 'meeting-first');
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const [attached] = await sql.query('SELECT state,follow_up_id,follow_up_activity_id FROM crm.follow_up_evidence WHERE id=$1', [evidence.id]);
  assert.equal(attached.state, 'attached');
  assert.ok(attached.follow_up_id);
  assert.ok(attached.follow_up_activity_id);
  assert.equal((await repository.listFollowUpActivities(workspaceId, first.body.data.id))[0].evidence[0].id, evidence.id);
  assert.equal((await repository.getLead(workspaceId, 'meeting-prospect')).lead_temperature, 'very_hot');
});
