const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { startApiServer } = require('../helpers/api-test-server');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');

test('Invalid suppresses memory reminders without cancelling them on read', async t => {
  const api = await startApiServer(t, { env: { DATABASE_URL_UNPOOLED: '', EXPO_PUSH_ENABLED: 'false', CRM_READINESS: '0' } });
  const cookie = await api.login('adan@aureum.com');
  const otherCookie = await api.login('saqib@aureum.com');
  async function request(url, method = 'GET', body, auth = cookie, expected = 200) {
    const result = await api.request(url, { method, headers: { cookie: auth, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(result.response.status, expected, result.text);
    return result.body;
  }
  const lead = (await request('/api/leads', 'POST', { full_name: 'Invalid visibility fixture', phone: '+923034560121', interested_in: 'Commercial', tags: ['Contacted'] }, cookie, 201)).data;
  const customer = (await request(`/api/leads/${lead.id}/customer`, 'POST', { schedule_followup: true, followup_tag: 'Follow-up', note: 'Planned fixture', next_due_date: '2099-01-01', next_due_time: '10:00' })).data;
  const active = '/api/follow-ups/my?q=Invalid+visibility+fixture';
  const first = await request(`${active}&page=1&pageSize=10`);
  assert.equal(first.meta.total, 1);
  const reminder = first.data[0];
  const dashboard = () => request('/api/dashboard/summary?dateRange=custom&startDate=2020-01-01&endDate=2100-01-01');
  const dueBefore = (await dashboard()).data.followUpsDue;
  await request(`/api/leads/${lead.id}/status`, 'PATCH', { status: 'Invalid' });
  for (let repeat = 0; repeat < 2; repeat++) {
    const list = await request(`${active}&page=1&pageSize=10`);
    assert.equal(list.meta.total, 0);
    assert.equal(list.meta.summary.all, 0);
    assert.equal((await request(active)).data.length, 0);
    const history = (await request(`/api/leads/${lead.id}/follow-ups`)).data.find(item => item.id === reminder.id);
    assert.equal(history.lifecycle_status, 'Pending');
    assert.notEqual(history.cancelled_by_closure, true);
    const client = await request(`/api/customers/${customer.id}`);
    assert.equal(client.data.customer_status, 'Invalid');
    assert.ok(client.followUps.some(item => item.id === reminder.id && item.lifecycle_status === 'Pending'));
  }
  assert.equal((await dashboard()).data.followUpsDue, dueBefore - 1);
  await request(`/api/leads/${lead.id}/follow-ups`, 'GET', undefined, otherCookie, 403);
  const rejectedInvalid = await request(`/api/leads/${lead.id}/status`, 'PATCH', { status: 'New' }, cookie, 422);
  assert.match(rejectedInvalid.error, /system-managed/i);
  assert.equal((await request(`/api/leads/${lead.id}`)).data.status, 'Invalid');
  assert.equal((await request(`/api/customers/${customer.id}`)).data.customer_status, 'Invalid');
  assert.equal((await request(active)).data.length, 0);
  assert.equal((await request(`/api/leads/${lead.id}/follow-ups`)).data.find(item => item.id === reminder.id).lifecycle_status, 'Pending');
  await request(`/api/leads/${lead.id}/status`, 'PATCH', { status: 'Contacted' });
  assert.deepEqual((await request(active)).data.map(item => item.id), [reminder.id], 'Invalid itself must not destroy an existing reminder');
  // Genuine closure remains irreversible for the old reminder.
  await request(`/api/leads/${lead.id}/status`, 'PATCH', { status: 'Not Interested', closure_reason: 'Fixture closure' });
  const rejectedClosure = await request(`/api/leads/${lead.id}/status`, 'PATCH', { status: 'New' }, cookie, 422);
  assert.match(rejectedClosure.error, /system-managed/i);
  assert.equal((await request(`/api/leads/${lead.id}`)).data.status, 'Not Interested');
  assert.equal((await request(`/api/customers/${customer.id}`)).data.closure_reason, 'Fixture closure');
  assert.equal((await request(`/api/leads/${lead.id}/follow-ups`)).data.find(item => item.id === reminder.id).lifecycle_status, 'Cancelled');
  await request(`/api/leads/${lead.id}/status`, 'PATCH', { status: 'Contacted' });
  assert.equal((await request(active)).data.length, 0);
  const closedHistory = (await request(`/api/leads/${lead.id}/follow-ups`)).data.find(item => item.id === reminder.id);
  assert.equal(closedHistory.lifecycle_status, 'Cancelled');
  assert.equal(closedHistory.cancelled_by_closure, true);
});

test('relational paginated and unpaged reminder scope suppresses Invalid status/tags but retains history', async t => {
  const db = new PGlite(); t.after(() => db.close());
  for (const file of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async (query, params) => (await db.query(query, params)).rows };
  const repo = createNeonRepository(sql);
  const [ws] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Invalid QA','invalid-qa') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Team') RETURNING id", [ws.id]);
  const [agent] = await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'agent','agent@example.test','Agent','test','sales_agent',$2) RETURNING id", [ws.id, team.id]);
  const [other] = await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,'other','other@example.test','Other','test','sales_agent',$2) RETURNING id", [ws.id, team.id]);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team', workspace_id: ws.id };
  const [newStatus] = await sql.query("INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES($1,'New','new') RETURNING id", [ws.id]);
  const [invalidStatus] = await sql.query("INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES($1,'Invalid','invalid') RETURNING id", [ws.id]);
  const [contactedStatus] = await sql.query("INSERT INTO crm.lead_statuses(workspace_id,name,slug) VALUES($1,'Contacted','contacted') RETURNING id", [ws.id]);
  for (const [key, leadStatus, customerStatus, leadTags, customerTags, owner] of [
    ['active', newStatus.id, 'New', [], [], agent.id],
    ['lead-invalid', invalidStatus.id, 'New', [], [], agent.id],
    ['client-invalid', newStatus.id, 'Invalid', [], [], agent.id],
    ['lead-tag', newStatus.id, 'New', ['Invalid'], [], agent.id],
    ['client-tag', newStatus.id, 'New', [], ['Invalid'], agent.id],
    ['other', newStatus.id, 'New', [], [], other.id]
  ]) {
    const [lead] = await sql.query('INSERT INTO crm.leads(workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id,status_id,metadata) VALUES($1,$2,$2,$3,$4,$5,$6::jsonb) RETURNING id', [ws.id, `lead-${key}`, owner, team.id, leadStatus, JSON.stringify({ tags: leadTags })]);
    const [customer] = await sql.query('INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id,customer_status,metadata) VALUES($1,$2,$3,$2,$4,$5,$6,$7::jsonb) RETURNING id', [ws.id, `customer-${key}`, lead.id, owner, team.id, customerStatus, JSON.stringify({ tags: customerTags })]);
    await sql.query("INSERT INTO crm.follow_ups(workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,status) VALUES($1,$2,$3,$4,$5,$6,'Call','2099-01-01','Pending')", [ws.id, `reminder-${key}`, lead.id, customer.id, owner, team.id]);
  }
  const before = await sql.query('SELECT legacy_id, status, cancelled_by_closure, updated_at FROM crm.follow_ups ORDER BY legacy_id');
  // Invoke the API list paths while disabling unrelated local notification writes.
  const repository = { ...repo, listFollowUps: options => repo.listFollowUps({ ...options, notify: false }) };
  const api = createRelationalApi({ repository, workspaceId: ws.id, json: (res, status, body) => { res.status = status; res.body = body; return true; }, followUpView: row => row });
  async function request(route, user = actor, expected = 200) { const res = {}; await api.handle({ method: 'GET' }, res, new URL(route, 'http://crm.test'), user); assert.equal(res.status, expected); return res.body; }
  const paged = await request('/api/follow-ups/my?page=1&pageSize=10');
  assert.equal(paged.meta.total, 1);
  assert.equal(paged.meta.summary.all, 1);
  assert.deepEqual(paged.data.map(row => row.id), ['reminder-active']);
  assert.deepEqual((await request('/api/follow-ups/my')).data.map(row => row.id), ['reminder-active']);
  for (const key of ['lead-invalid', 'client-invalid', 'lead-tag', 'client-tag']) {
    const history = await repo.listLeadFollowUpHistory(ws.id, `lead-${key}`, actor);
    assert.equal(history.length, 1);
    assert.equal(history[0].id, `reminder-${key}`);
    assert.equal(history[0].lifecycle_status, 'Pending');
    assert.equal(history[0].cancelled_by_closure, false);
    assert.equal((await repo.listLeadFollowUpHistory(ws.id, `lead-${key}`, { ...actor, id: 'other' })).length, 0);
  }
  assert.deepEqual(await sql.query('SELECT legacy_id, status, cancelled_by_closure, updated_at FROM crm.follow_ups ORDER BY legacy_id'), before);
  await assert.rejects(repo.changeLeadStatus(ws.id, 'lead-lead-invalid', actor, 'New'), /system-managed/i);
  assert.equal((await repo.getLead(ws.id, 'lead-lead-invalid')).status, 'Invalid');
  assert.deepEqual(await sql.query('SELECT legacy_id, status, cancelled_by_closure, updated_at FROM crm.follow_ups ORDER BY legacy_id'), before);
  await sql.query("UPDATE crm.leads SET status_id=$1 WHERE legacy_id='lead-lead-invalid'", [contactedStatus.id]);
  assert.deepEqual(new Set((await request('/api/follow-ups/my')).data.map(row => row.id)), new Set(['reminder-active', 'reminder-lead-invalid']));
});
