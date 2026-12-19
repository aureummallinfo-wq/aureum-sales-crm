const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { startApiServer } = require('../helpers/api-test-server');

test('lead task lookup ignores list filters and enforces lead ownership in memory mode', async t => {
  const api = await startApiServer(t);
  const agentCookie = await api.login('adan@aureum.com');
  const otherCookie = await api.login('saqib@aureum.com');
  const request = (route, cookie = agentCookie, method = 'GET', body) => api.request(route, {
    method, headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const created = await request('/api/leads', agentCookie, 'POST', {
    full_name: 'Scoped task lookup', phone: '+923001238881', interested_in: 'Commercial'
  });
  assert.equal(created.response.status, 201, created.text);
  const leadId = created.body.data.id;
  assert.equal(created.body.data.customer_id, null, 'an untagged lead starts without a customer');

  const invalid = await request(`/api/leads/${leadId}/notes`, agentCookie, 'POST', {
    note: 'Invalid temperature', customer_contacted: true, next_followup_days: 'custom',
    next_due_date: '2099-10-20', next_due_time: '13:00', temperature: 'boiling'
  });
  assert.equal(invalid.response.status, 422, invalid.text);
  assert.equal((await request(`/api/leads/${leadId}`)).body.data.customer_id, null);

  const scheduled = await request(`/api/leads/${leadId}/notes`, agentCookie, 'POST', {
    note: 'Plan a call for the customer', customer_contacted: true, next_followup_days: 'custom',
    next_due_date: '2099-10-20', next_due_time: '13:00', temperature: 'hot'
  });
  assert.equal(scheduled.response.status, 201, scheduled.text);
  const profile = await request(`/api/leads/${leadId}`);
  assert.equal(profile.body.data.lead_temperature, 'hot');
  assert.ok(profile.body.data.customer_id, 'the first scheduled task links a customer for consistent follow-up access');

  const hiddenByFilter = await request('/api/follow-ups/my?date=overdue&page=2&pageSize=10');
  assert.equal(hiddenByFilter.response.status, 200, hiddenByFilter.text);
  const byLead = await request(`/api/leads/${leadId}/follow-ups?date=overdue&page=2&pageSize=10`);
  assert.equal(byLead.response.status, 200, byLead.text);
  assert.equal(byLead.body.data.length, 1);
  assert.equal(byLead.body.data[0].lead_id, leadId);
  assert.equal(byLead.body.data[0].lead_temperature, 'hot');

  const forbidden = await request(`/api/leads/${leadId}/follow-ups`, otherCookie);
  assert.equal(forbidden.response.status, 403, forbidden.text);
  const missing = await request('/api/leads/missing-record/follow-ups');
  assert.equal(missing.response.status, 404, missing.text);
});

test('relational lead task history is scoped and first task temperature is atomic with note history', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8')
    .replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
  for (const name of ['002_production_crm_schema.sql', '003_workspace_settings.sql',
    '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '043_followup_task_centre_v2.sql']) {
    await db.exec(migration(name));
  }
  const sql = { query: async (query, params) => (await db.query(query, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Lead tasks','lead-tasks') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Sales') RETURNING id", [workspace.id]);
  const [agent] = await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'agent','agent@example.test','Agent','test','sales_agent',$2) RETURNING id", [workspace.id, team.id]);
  await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'other','other@example.test','Other','test','sales_agent',$2)", [workspace.id, team.id]);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team', full_name: 'Agent', workspace_id: workspace.id };
  const other = { ...actor, id: 'other', full_name: 'Other' };
  const [lead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id) VALUES($1,'lead','Prospect',$2,$3) RETURNING id", [workspace.id, agent.id, team.id]);
  const [customer] = await sql.query("INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id) VALUES($1,'customer',$2,'Prospect',$3,$4) RETURNING id", [workspace.id, lead.id, agent.id, team.id]);
  const body = { customer_contacted: true, next_followup_days: 'custom', next_due_date: '2099-10-20', next_due_time: '13:00', temperature: 'hot' };
  await repository.addLeadActivity(workspace.id, 'lead', actor, 'Note added', 'First planned task', { note_input: body });
  assert.equal((await repository.getLead(workspace.id, 'lead')).lead_temperature, 'hot');
  let changes = await sql.query('SELECT from_temperature,to_temperature,source_follow_up_id FROM crm.lead_temperature_history WHERE lead_id=$1', [lead.id]);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].from_temperature, null);
  assert.equal(changes[0].to_temperature, 'hot');
  assert.ok(changes[0].source_follow_up_id);

  await repository.addCustomerNote(workspace.id, 'customer', actor, 'Plan next meeting', { ...body, next_due_date: '2099-10-21', temperature: 'cold' });
  assert.equal((await repository.getLead(workspace.id, 'lead')).lead_temperature, 'cold');
  changes = await sql.query('SELECT from_temperature,to_temperature FROM crm.lead_temperature_history WHERE lead_id=$1 ORDER BY created_at', [lead.id]);
  assert.equal(changes.length, 2);
  assert.ok(changes.some(change => change.from_temperature === 'hot' && change.to_temperature === 'cold'));
  await repository.addCustomerNote(workspace.id, 'customer', actor, 'Keep temperature', { ...body, next_due_date: '2099-10-22', temperature: undefined });
  assert.equal((await repository.getLead(workspace.id, 'lead')).lead_temperature, 'cold');
  assert.equal((await sql.query('SELECT id FROM crm.lead_temperature_history WHERE lead_id=$1', [lead.id])).length, 2);
  await assert.rejects(repository.addCustomerNote(workspace.id, 'customer', actor, 'Bad temperature', { ...body, temperature: 'boiling' }), /Choose Very Cold/);

  await sql.query("INSERT INTO crm.follow_ups(workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,status) VALUES($1,'old-completed',$2,$3,$4,$5,'Call','2099-01-01','Completed')", [workspace.id, lead.id, customer.id, agent.id, team.id]);
  const response = {};
  const api = createRelationalApi({ repository, workspaceId: workspace.id,
    json: (_, status, result) => { response.status = status; response.body = result; return true; },
    leadView: row => row, followUpView: row => row });
  const request = (route, user = actor) => api.handle({ method: 'GET' }, {}, new URL(route, 'http://crm.test'), user);
  await request('/api/leads/lead/follow-ups?date=overdue&page=2&pageSize=10');
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 2, 'history includes the current and completed task regardless of list filters');
  assert.ok(response.body.data.some(item => item.id === 'old-completed'));
  await request('/api/leads/lead/follow-ups', other);
  assert.equal(response.status, 403);
  await request('/api/leads/unknown/follow-ups');
  assert.equal(response.status, 404);
});
