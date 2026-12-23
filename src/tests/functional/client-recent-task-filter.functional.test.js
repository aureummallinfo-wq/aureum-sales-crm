const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { startApiServer } = require('../helpers/api-test-server');

const RECENT = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Actual client call.' };
const NEXT = { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Future message only.', due_date: '2099-12-30', due_time: '14:30' };
const MESSAGE = { task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Customer replied', notes: 'Actual WhatsApp conversation.' };
const query = (type, subtype = '', additional = {}) => new URLSearchParams({ q: 'Client Recent Task QA', recentTaskType: type, ...(subtype ? { recentTaskSubtype: subtype } : {}), ...additional }).toString();
const invalid = ['recentTaskSubtype=Answered', 'recentTaskType=Meeting&recentTaskSubtype=Answered', 'recentTaskType=Call&recentTaskSubtype=Busy', 'recentTaskType=Closed+Won&recentTaskSubtype=Closed+Won', 'recentTaskType=SMS', 'temperature=Priority'];

async function assertPaged(get, route, ids) {
  const filters = query('Call', 'Answered', { temperature: 'Hot', city: 'Lahore' });
  const first = await get(`${route}?${filters}&page=1&pageSize=10`);
  const second = await get(`${route}?${filters}&page=2&pageSize=10`);
  const unpaged = await get(`${route}?${filters}`);
  assert.equal(first.meta.total, ids.length);
  assert.equal(second.meta.total, ids.length);
  assert.equal(first.data.length, 10);
  assert.equal(second.data.length, ids.length - 10);
  const actual = [...first.data, ...second.data].map(row => row.id);
  assert.equal(new Set(actual).size, ids.length, 'mirrored records cannot duplicate clients');
  assert.deepEqual(new Set(actual), new Set(ids));
  assert.deepEqual(unpaged.data.map(row => row.id), actual, 'unpaged export uses identical filtering and stable order');
}

test('memory Clients combine actual Task Centre choices with linked temperature before paging, scope and export', async t => {
  const api = await startApiServer(t, { env: { DATABASE_URL_UNPOOLED: '', EXPO_PUSH_ENABLED: 'false', CRM_READINESS: '0' } });
  const owner = await api.login('adan@aureum.com');
  const other = await api.login('saqib@aureum.com');
  const admin = await api.login('waqas@aureum.com');
  const request = (route, user = owner, method = 'GET', body, key) => api.request(route, { method, headers: { cookie: user, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const get = user => async route => { const reply = await request(route, user); assert.equal(reply.response.status, 200, reply.text); return reply.body; };
  const lead = async (i, user = owner, linked = false) => {
    const created = await request('/api/leads', user, 'POST', { full_name: `Client Recent Task QA ${i}`, phone: `+92309456${String(i).padStart(4, '0')}`, city: 'Lahore', interested_in: 'Apartment', ...(linked ? { tags: ['Contacted'] } : {}) });
    assert.equal(created.response.status, 201, created.text);
    return created.body.data;
  };
  const task = async (entry, user = owner, recent = RECENT, temperature = 'hot', directCustomer = false) => {
    const route = directCustomer ? `/api/customers/${entry.customer_id}/task-centre` : `/api/leads/${entry.id}/task-centre`;
    const result = await request(route, user, 'POST', { recent, next: recent.task_type === 'Closed Won' ? null : NEXT, temperature }, `client-recent-filter-${entry.id}`);
    assert.ok([200, 201].includes(result.response.status), result.text);
    const detail = await get(user)(`/api/leads/${entry.id}`);
    assert.ok(detail.data.customer_id);
    return { customer: detail.data.customer_id, reminder: result.body.data?.id };
  };
  const ids = [];
  for (let i = 1; i <= 12; i++) {
    const direct = i === 12;
    const item = await task(await lead(i, owner, direct), owner, RECENT, 'hot', direct);
    ids.push(item.customer);
  }
  const future = await lead(13, owner, true);
  const scheduled = await request(`/api/customers/${future.customer_id}/follow-ups`, owner, 'POST', { type: 'Meeting', due_date: '2099-10-20', due_time: '13:00', note: 'Scheduled only, no meeting yet.' });
  assert.equal(scheduled.response.status, 201, scheduled.text);
  const unanswered = await task(await lead(14), owner, { ...RECENT, task_subtype: 'Not answered', task_outcome: 'Busy' });
  const switched = await task(await lead(15));
  const update = await request(`/api/follow-ups/${switched.reminder}/task-centre`, owner, 'PATCH', { recent: MESSAGE, next: NEXT, temperature: 'hot' });
  assert.equal(update.response.status, 200, update.text);
  const company = await task(await lead(16), owner, { task_type: 'Meeting', task_subtype: 'Company', task_outcome: 'Done', notes: 'Met in office.' });
  const cold = await task(await lead(17), owner, RECENT, 'cold');
  const outside = await task(await lead(18, other), other);
  const closed = await task(await lead(19), owner, { task_type: 'Closed Won', task_outcome: 'Won', notes: 'Opportunity won.' });
  const note = await request(`/api/customers/${ids[0]}/notes`, owner, 'POST', { note: 'Generic note about a future Meeting.' });
  assert.equal(note.response.status, 201, note.text);
  await assertPaged(get(owner), '/api/customers/my', ids);
  await assertPaged(get(admin), '/api/customers', [...ids, outside.customer]);
  const filtered = async (type, subtype, extra = {}) => (await get(owner)(`/api/customers/my?${query(type, subtype, extra)}`)).data.map(row => row.id);
  assert.deepEqual(await filtered('Call', 'Not answered'), [unanswered.customer]);
  assert.deepEqual(await filtered('Message', 'WhatsApp'), [switched.customer]);
  assert.deepEqual(await filtered('Message', 'SMS'), []);
  assert.deepEqual(await filtered('Meeting', 'Company'), [company.customer]);
  assert.deepEqual(await filtered('Closed Won'), [closed.customer]);
  assert.deepEqual(await filtered('Call', 'Answered', { temperature: 'cold' }), [cold.customer]);
  assert.ok(!(await filtered('Meeting')).includes(future.customer_id));
  assert.ok(!(await filtered('Call')).includes(switched.customer));
  assert.deepEqual((await get(other)(`/api/customers/my?${query('Call', 'Answered')}`)).data.map(row => row.id), [outside.customer]);
  for (const filter of invalid) {
    assert.equal((await request(`/api/customers/my?${filter}`)).response.status, 400);
    assert.equal((await request(`/api/customers?${filter}`, admin)).response.status, 400);
  }
  assert.equal((await request(`/api/customers?${query('Call')}`)).response.status, 403);
  const terminal = await request(`/api/follow-ups/${switched.reminder}/task-centre`, owner, 'PATCH', {
    recent: { ...RECENT, task_subtype: 'Not answered', task_outcome: 'Busy' }, next: null, temperature: 'cold',
    terminal_disposition: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested', notes: 'No future contact.' }
  });
  assert.equal(terminal.response.status, 200, terminal.text);
  assert.ok((await filtered('Call', 'Not answered')).includes(switched.customer));
  assert.ok(!(await filtered('Meeting')).includes(switched.customer));
});

test('relational Clients select latest actual task across same-owner linked and customer-only history before filtering', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const name of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '036_lead_reassignment_acknowledgement.sql', '037_meta_assignment_needs_action.sql', '043_followup_task_centre_v2.sql', '045_lead_multi_phone_storage.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async (statement, params) => (await db.query(statement, params)).rows };
  const repository = createNeonRepository(sql);
  const [ws] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Client QA','client-qa') RETURNING id");
  const [outside] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Outside QA','outside-qa') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Sales') RETURNING id", [ws.id]);
  const makeUser = async name => (await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$2,'test','sales_agent',$4) RETURNING id", [ws.id, name, `${name}@example.test`, team.id]))[0];
  const owner = await makeUser('owner'); const other = await makeUser('other');
  const before = '2025-01-02T09:00:00Z'; const after = '2025-01-03T09:00:00Z';
  const makeClient = async (i, user = owner, temperature = 'hot', wsId = ws.id, linkedUser = user, linkedWs = wsId) => {
    const [lead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,phone,assigned_agent_id,assigned_team_id,city,lead_temperature) VALUES($1,$2,$3,$4,$5,$6,'Lahore',$7) RETURNING id", [linkedWs, `client-lead-${i}`, `Client Recent Task QA ${i}`, `+92309567${String(i).padStart(4, '0')}`, linkedWs === ws.id ? linkedUser.id : null, linkedWs === ws.id ? team.id : null, temperature]);
    const [client] = await sql.query("INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id,metadata,created_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,'2025-01-02T00:00:00Z') RETURNING id", [wsId, `client-qa-${i}`, lead.id, `Client Recent Task QA ${i}`, wsId === ws.id ? user.id : null, wsId === ws.id ? team.id : null, JSON.stringify({ city: 'Lahore', priority: i === 1 ? 'High' : 'Medium' })]);
    return { lead: lead.id, customer: client.id, id: `client-qa-${i}` };
  };
  const activity = (item, table, type, metadata = {}, at = before, id = null) => sql.query(`INSERT INTO crm.${table}_activities(id,${table}_id,actor_user_id,activity_type,description,metadata,created_at) VALUES(coalesce($1::uuid,gen_random_uuid()),$2,$3,$4,'Free text is not a subtype',$5::jsonb,$6)`, [id, item[table], owner.id, type, JSON.stringify(metadata), at]);
  const ids = [];
  for (let i = 1; i <= 12; i++) {
    const item = await makeClient(i); ids.push(item.id);
    // First client has only a pre-conversion lead event, second has only
    // client history, and the others contain exact mirrored timestamps.
    if (i !== 2) await activity(item, 'lead', 'Call', { task_subtype: 'Answered', next_task_type: 'Message', next_task_subtype: 'SMS' });
    if (i !== 1) await activity(item, 'customer', 'Call', { task_subtype: 'Answered', next_task_type: 'Message', next_task_subtype: 'SMS' });
    if (i <= 4) await activity(item, 'customer', ['Arrange Meeting', 'Meeting Scheduled', 'Site Visit Reminder', 'Booking Follow-up'][i - 1], { task_subtype: 'Company' }, after);
    if (i === 5) await activity(item, 'lead', 'Note added', { task_type: 'Meeting', task_subtype: 'Company' }, after);
    if (i === 6) await activity(item, 'customer', 'Meeting', { task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client' }, after);
  }
  const scheduled = await makeClient(13); await activity(scheduled, 'lead', 'Meeting scheduled', { task_subtype: 'Company' });
  const unanswered = await makeClient(14); await activity(unanswered, 'customer', 'Phone call', { task_subtype: 'Busy' });
  const switched = await makeClient(15); await activity(switched, 'lead', 'Call', { task_subtype: 'Answered' }); await activity(switched, 'customer', 'WhatsApp', {}, after);
  const meeting = await makeClient(16); await activity(meeting, 'customer', 'Meeting', { task_subtype: 'Company meeting' });
  const cold = await makeClient(17, owner, 'cold'); await activity(cold, 'lead', 'Call', { task_outcome: 'Interested' });
  const another = await makeClient(18, other); await activity(another, 'customer', 'Call', { task_subtype: 'Answered' });
  const closed = await makeClient(19); await activity(closed, 'customer', 'Closed Won');
  const otherWorkspace = await makeClient(20, owner, 'hot', outside.id); await activity(otherWorkspace, 'customer', 'Call', { task_subtype: 'Answered' });
  const unknown = await makeClient(21); await activity(unknown, 'lead', 'Call', { task_subtype: 'Answered' }); await activity(unknown, 'customer', 'Call', {}, after);
  const stale = await makeClient(22, owner, 'hot', ws.id, other);
  await activity(stale, 'lead', 'Call', { task_subtype: 'Answered' }, after);
  await activity(stale, 'customer', 'Message', { task_channel: 'Catalogue' }, before);
  const crossWorkspaceLink = await makeClient(23, owner, 'hot', ws.id, owner, outside.id); await activity(crossWorkspaceLink, 'lead', 'Call', { task_subtype: 'Answered' });
  const deleted = await makeClient(24); await activity(deleted, 'customer', 'Call', { task_subtype: 'Answered' }); await sql.query('UPDATE crm.customers SET deleted_at=now() WHERE id=$1', [deleted.customer]);
  const tied = await makeClient(25);
  await activity(tied, 'lead', 'Call', { task_subtype: 'Answered' }, after, '00000000-0000-4000-8000-000000000001');
  await activity(tied, 'customer', 'Email', {}, after, '00000000-0000-4000-8000-000000000002');
  const actor = { id: 'owner', role: 'sales_agent', team_id: 'team', workspace_id: ws.id };
  const otherActor = { ...actor, id: 'other' }; const admin = { ...actor, role: 'super_admin' };
  const api = createRelationalApi({ repository, workspaceId: ws.id, json: (res, status, body) => { res.status = status; res.body = body; return true; }, customerView: row => row });
  const send = async (route, user) => { const res = {}; await api.handle({ method: 'GET' }, res, new URL(route, 'http://crm.test'), user); return res; };
  const get = user => async route => { const reply = await send(route, user); assert.equal(reply.status, 200, JSON.stringify(reply.body)); return reply.body; };
  await assertPaged(get(actor), '/api/customers/my', ids);
  await assertPaged(get(admin), '/api/customers', [...ids, another.id]);
  const filtered = async (type, subtype, extra = {}) => (await get(actor)(`/api/customers/my?${query(type, subtype, extra)}`)).data.map(row => row.id);
  assert.deepEqual(await filtered('Call', 'Not answered'), [unanswered.id]);
  assert.deepEqual(await filtered('Message', 'WhatsApp'), [switched.id]);
  assert.deepEqual(await filtered('Message', 'SMS'), []);
  assert.deepEqual(await filtered('Message', 'Email'), [tied.id]);
  assert.deepEqual(await filtered('Message', 'Catalogue'), [stale.id], 'a stale lead link does not hide the client’s own legitimate task');
  assert.deepEqual(await filtered('Meeting', 'Company'), [meeting.id]);
  assert.deepEqual(await filtered('Closed Won'), [closed.id]);
  assert.deepEqual(await filtered('Call', 'Answered', { temperature: 'cold' }), [cold.id]);
  assert.deepEqual(await filtered('Call', 'Answered', { priority: 'High' }), [ids[0]], 'legacy explicit priority remains compatible');
  assert.ok((await filtered('Call')).includes(unknown.id));
  assert.ok(!(await filtered('Call', 'Answered')).includes(unknown.id));
  for (const item of [stale, crossWorkspaceLink, switched, tied, deleted, otherWorkspace]) assert.ok(!(await filtered('Call', 'Answered')).includes(item.id));
  for (const filter of invalid) {
    assert.equal((await send(`/api/customers/my?${filter}`, actor)).status, 400);
    assert.equal((await send(`/api/customers?${filter}`, admin)).status, 400);
  }
  // The relational API uses effective screen access; even the non-my route
  // is constrained to the selected sales-agent owner, not company records.
  assert.deepEqual((await get(actor)(`/api/customers?${query('Call', 'Answered', { temperature: 'Hot' })}`)).data.map(row => row.id).sort(), ids.slice().sort());
  assert.equal((await send(`/api/customers?${query('Call')}`, { ...actor, screen_access: ['my-leads'] })).status, 403);
  assert.deepEqual((await get(otherActor)(`/api/customers/my?${query('Call', 'Answered')}`)).data.map(row => row.id), [another.id]);
});
