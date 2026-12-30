const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { recentRecordedLeadTask } = require('../../../backend/followup-filter-types');
const { startApiServer } = require('../helpers/api-test-server');

const query = (type, subtype = '', additional = {}) => new URLSearchParams({ q: 'Recent Task Registry QA', recentTaskType: type, ...(subtype ? { recentTaskSubtype: subtype } : {}), ...additional }).toString();
const invalid = ['recentTaskSubtype=Answered', 'recentTaskType=Meeting&recentTaskSubtype=Answered', 'recentTaskType=Call&recentTaskSubtype=Busy', 'recentTaskType=Closed+Won&recentTaskSubtype=Closed+Won', 'recentTaskType=SMS'];
const recentCall = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Real call.' };
const nextMessage = { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Future message only.', due_date: '2099-12-30', due_time: '14:30' };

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
  assert.equal(new Set(actual).size, ids.length);
  assert.deepEqual(new Set(actual), new Set(ids));
  assert.deepEqual(unpaged.data.map(row => row.id), actual);
}

test('memory leads filter actual latest Task Centre work and subtask before pagination, not future task or new notes', async t => {
  const api = await startApiServer(t, { env: { DATABASE_URL_UNPOOLED: '', EXPO_PUSH_ENABLED: 'false', CRM_READINESS: '0' } });
  const cookie = await api.login('adan@aureum.com');
  const other = await api.login('saqib@aureum.com');
  const admin = await api.login('waqas@aureum.com');
  const request = (route, user = cookie, method = 'GET', body, key) => api.request(route, { method, headers: { cookie: user, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const get = user => async route => { const reply = await request(route, user); assert.equal(reply.response.status, 200, reply.text); return reply.body; };
  const create = async (i, user = cookie, city = 'Lahore', tags = []) => {
    const created = await request('/api/leads', user, 'POST', { full_name: `Recent Task Registry QA ${i}`, phone: `+92309678${String(i).padStart(4, '0')}`, city, interested_in: 'Apartment', tags });
    assert.equal(created.response.status, 201, created.text);
    return created.body.data.id;
  };
  const task = async (id, user = cookie, recent = recentCall, temperature = 'hot') => {
    const result = await request(`/api/leads/${id}/task-centre`, user, 'POST', { recent, next: recent.task_type === 'Closed Won' ? null : nextMessage, temperature }, `lead-recent-filter-${id}`);
    assert.ok([200, 201].includes(result.response.status), result.text);
    return result.body.data?.id;
  };
  const ids = [];
  for (let i = 1; i <= 12; i++) { const id = await create(i); await task(id); ids.push(id); }
  const scheduledOnly = await create(13);
  const scheduled = await request(`/api/leads/${scheduledOnly}/notes`, cookie, 'POST', { note: 'Scheduled future task only.', customer_contacted: true, next_followup_days: 'custom', next_due_date: '2099-10-20', next_due_time: '13:00', task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected' });
  assert.equal(scheduled.response.status, 201, scheduled.text);
  const unanswered = await create(14);
  await task(unanswered, cookie, { ...recentCall, task_subtype: 'Not answered', task_outcome: 'Busy' });
  const switched = await create(15);
  const reminder = await task(switched);
  const update = await request(`/api/follow-ups/${reminder}/task-centre`, cookie, 'PATCH', { recent: { task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Customer replied', notes: 'Latest actual message.' }, next: nextMessage, temperature: 'hot' });
  assert.equal(update.response.status, 200, update.text);
  const company = await create(16);
  await task(company, cookie, { task_type: 'Meeting', task_subtype: 'Company', task_outcome: 'Done', notes: 'Office meeting.' });
  const cold = await create(17);
  await task(cold, cookie, recentCall, 'cold');
  const otherLead = await create(18, other);
  await task(otherLead, other);
  const closed = await create(19);
  await task(closed, cookie, { task_type: 'Closed Won', task_outcome: 'Won', notes: 'Opportunity won.' });
  const note = await request(`/api/leads/${ids[0]}/notes`, cookie, 'POST', { note: 'Non-task note after actual call.' });
  assert.equal(note.response.status, 201, note.text);
  await assertPaged(get(cookie), '/api/leads/my', ids);
  await assertPaged(get(admin), '/api/leads', [...ids, otherLead]);
  const filteredIds = async (type, subtype) => (await get(cookie)(`/api/leads/my?${query(type, subtype)}`)).data.map(row => row.id);
  assert.deepEqual(await filteredIds('Call', 'Not answered'), [unanswered]);
  assert.deepEqual(await filteredIds('Message', 'WhatsApp'), [switched]);
  assert.deepEqual(await filteredIds('Message', 'SMS'), []);
  assert.deepEqual(await filteredIds('Meeting', 'Company'), [company]);
  assert.deepEqual(await filteredIds('Closed Won'), [closed]);
  assert.ok(!(await filteredIds('Call')).includes(scheduledOnly));
  assert.ok(!(await filteredIds('Call')).includes(switched));
  assert.deepEqual((await get(other)(`/api/leads/my?${query('Call', 'Answered')}`)).data.map(row => row.id), [otherLead]);
  for (const filter of invalid) assert.equal((await request(`/api/leads/my?${filter}`)).response.status, 400);
  assert.equal((await request(`/api/leads?${query('Call')}`)).response.status, 403);
  const tagged = await create(22, cookie, 'Lahore', ['Qualified']);
  await task(tagged);
  const taggedCall = await get(cookie)(`/api/leads/my?${query('Call', 'Answered', { statusTag: 'Contacted', q: 'Recent Task Registry QA 22' })}`);
  assert.deepEqual(taggedCall.data.map(row => row.id), [tagged]);
  assert.equal((await request('/api/leads/my?statusTag=Unapproved')).response.status, 400);
  const terminal = await request(`/api/follow-ups/${reminder}/task-centre`, cookie, 'PATCH', {
    recent: { ...recentCall, task_subtype: 'Not answered', task_outcome: 'Busy' }, next: null, temperature: 'cold',
    terminal_disposition: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested', notes: 'Do not schedule another task.' }
  });
  assert.equal(terminal.response.status, 200, terminal.text);
  assert.ok((await filteredIds('Call', 'Not answered')).includes(switched));
  assert.ok(!(await filteredIds('Meeting')).includes(switched));
  assert.ok(!(await filteredIds('Message', 'WhatsApp')).includes(switched));
});

test('relational registry uses the same latest typed event, ignores reminder aliases/metadata-only notes and validates scope/filters', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const migration of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '036_lead_reassignment_acknowledgement.sql', '037_meta_assignment_needs_action.sql', '043_followup_task_centre_v2.sql', '045_lead_multi_phone_storage.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', migration), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async (statement, params) => (await db.query(statement, params)).rows };
  const repository = createNeonRepository(sql);
  const [ws] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Recent Task Registry QA','recent-task-qa') RETURNING id");
  const [outsideWs] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Other Workspace','other-workspace') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Sales') RETURNING id", [ws.id]);
  const makeUser = async name => (await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$2,'test','sales_agent',$4) RETURNING id", [ws.id, name, `${name}@example.test`, team.id]))[0];
  const owner = await makeUser('owner'); const other = await makeUser('other');
  async function makeLead(i, user = owner, temperature = 'hot', workspace = ws.id) {
    const [row] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,phone,assigned_agent_id,assigned_team_id,city,lead_temperature,created_at) VALUES($1,$2,$3,$4,$5,$6,'Lahore',$7,'2025-01-02T00:00:00Z') RETURNING id", [workspace, `recent-qa-${i}`, `Recent Task Registry QA ${i}`, `+92309765${String(i).padStart(4, '0')}`, workspace === ws.id ? user.id : null, workspace === ws.id ? team.id : null, temperature]);
    return row.id;
  }
  const activity = (lead, type, metadata = {}, at = '2025-01-02T09:00:00Z') => sql.query("INSERT INTO crm.lead_activities(lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES($1,$2,$3,'QA activity',$4::jsonb,$5)", [lead, owner.id, type, JSON.stringify(metadata), at]);
  const ids = [];
  for (let i = 1; i <= 12; i++) {
    const id = await makeLead(i);
    await activity(id, 'Call', { task_subtype: 'Answered', task_outcome: 'Connected', next_task_type: 'Message', next_task_subtype: 'SMS' });
    ids.push(`recent-qa-${i}`);
    if (i <= 4) await activity(id, ['Arrange Meeting', 'Meeting Scheduled', 'Site Visit Reminder', 'Booking Follow-up'][i - 1], {task_subtype: 'Company'}, '2025-01-03T09:00:00Z');
    if (i === 5) await activity(id, 'Note added', { task_type: 'Meeting', task_subtype: 'Company' }, '2025-01-03T09:00:00Z');
    if (i === 6) await activity(id, 'Meeting', { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested' }, '2025-01-03T09:00:00Z');
  }
  const scheduled = await makeLead(13);
  await activity(scheduled, 'Meeting scheduled', { task_type: 'Meeting', task_subtype: 'Company' });
  const unanswered = await makeLead(14);
  await activity(unanswered, 'Phone call', { task_subtype: 'Busy' });
  const switched = await makeLead(15);
  await activity(switched, 'Call', { task_subtype: 'Answered' });
  await activity(switched, 'WhatsApp', {}, '2025-01-03T09:00:00Z');
  const meeting = await makeLead(16);
  await activity(meeting, 'Meeting', { task_subtype: 'Company meeting', task_outcome: 'Done' });
  const cold = await makeLead(17, owner, 'cold');
  await activity(cold, 'Call', { task_outcome: 'Interested' });
  const otherLead = await makeLead(18, other);
  await activity(otherLead, 'Call', { task_subtype: 'Answered' });
  const closed = await makeLead(19);
  await activity(closed, 'Closed Won', { task_outcome: 'Won' });
  await sql.query(`UPDATE crm.leads SET metadata=coalesce(metadata,'{}'::jsonb) || '{"tags":["Qualified","Follow-up"]}'::jsonb WHERE id=$1`, [closed]);
  const wrongWorkspace = await makeLead(20, owner, 'hot', outsideWs.id);
  await activity(wrongWorkspace, 'Call', { task_subtype: 'Answered' });
  // A subsequent real event with no subtype must not match an older specific subtask.
  const unknown = await makeLead(21);
  await activity(unknown, 'Call', { task_subtype: 'Answered' });
  await activity(unknown, 'Call', {}, '2025-01-03T09:00:00Z');
  const actor = { id: 'owner', role: 'sales_agent', team_id: 'team', workspace_id: ws.id };
  const otherActor = { ...actor, id: 'other' }; const admin = { ...actor, role: 'super_admin' };
  const api = createRelationalApi({ repository, workspaceId: ws.id, json: (res, status, body) => { res.status = status; res.body = body; return true; }, leadView: row => row });
  const send = async (route, user) => { const res = {}; await api.handle({ method: 'GET' }, res, new URL(route, 'http://crm.test'), user); return res; };
  const get = user => async route => { const reply = await send(route, user); assert.equal(reply.status, 200, JSON.stringify(reply.body)); return reply.body; };
  await assertPaged(get(actor), '/api/leads/my', ids);
  await assertPaged(get(admin), '/api/leads', [...ids, 'recent-qa-18']);
  const filteredIds = async (type, subtype) => (await get(actor)(`/api/leads/my?${query(type, subtype)}`)).data.map(row => row.id);
  assert.deepEqual(await filteredIds('Call', 'Not answered'), ['recent-qa-14']);
  assert.deepEqual(await filteredIds('Message', 'WhatsApp'), ['recent-qa-15']);
  assert.deepEqual(await filteredIds('Message', 'SMS'), []);
  assert.deepEqual(await filteredIds('Meeting', 'Company'), ['recent-qa-16']);
  assert.deepEqual(await filteredIds('Closed Won'), ['recent-qa-19']);
  assert.ok((await filteredIds('Call')).includes('recent-qa-21'));
  assert.ok(!(await filteredIds('Call', 'Answered')).includes('recent-qa-21'));
  assert.deepEqual((await get(otherActor)(`/api/leads/my?${query('Call', 'Answered')}`)).data.map(row => row.id), ['recent-qa-18']);
  // Historical lifecycle New and an old manually assigned New tag do not
  // make a lead untouched when its immutable history proves actual work.
  await sql.query(`UPDATE crm.leads SET metadata=coalesce(metadata,'{}'::jsonb) || '{"tags":["New","Qualified","Follow-up"]}'::jsonb WHERE id=$1`, [closed]);
  const newLead = await get(actor)(`/api/leads/my?${query('Closed Won', '', { status: 'New' })}`);
  assert.deepEqual(newLead.data, []);
  const currentNewTag = await get(actor)(`/api/leads/my?${query('Closed Won', '', { statusTag: 'New', page: '1', pageSize: '10' })}`);
  assert.equal(currentNewTag.meta.total, 0);
  assert.equal(currentNewTag.meta.statusTagCounts.New, 0);
  assert.equal(currentNewTag.meta.newCount, 0);
  // Only the scheduled-but-unworked record qualifies as New in the owner's
  // full candidate set. Its synthetic reminder is not a recorded recent task.
  const untouched = await get(actor)('/api/leads/my?q=Recent+Task+Registry+QA&statusTag=New&page=1&pageSize=10');
  assert.deepEqual(untouched.data.map(row => row.id), ['recent-qa-13']);
  assert.equal(untouched.meta.total, 1);
  assert.equal(untouched.meta.statusTagCounts.New, 1);
  assert.equal(untouched.meta.newCount, 1);
  assert.ok(untouched.data[0].tags.includes('New'));
  const tagged = await get(actor)(`/api/leads/my?${query('Closed Won', '', { statusTag: 'Qualified' })}`);
  assert.deepEqual(tagged.data.map(row => row.id), ['recent-qa-19']);
  assert.equal((await get(actor)(`/api/leads/my?${query('Call', 'Answered', { statusTag: 'Qualified' })}`)).data.length, 0);
  await sql.query(`UPDATE crm.leads SET metadata=jsonb_set(coalesce(metadata,'{}'::jsonb),'{tags}',to_jsonb('Qualified; closed_lost'::text),true) WHERE id=$1`, [closed]);
  assert.deepEqual((await get(actor)(`/api/leads/my?${query('Closed Won', '', { statusTag: 'Not Interested' })}`)).data.map(row => row.id), ['recent-qa-19']);
  assert.deepEqual((await get(actor)(`/api/leads/my?${query('Closed Won', '', { statusTag: 'Qualified' })}`)).data.map(row => row.id), ['recent-qa-19']);
  // City facets and server predicates agree with the displayed canonical name
  // even when a Pakistani city is stored as an alias with an overseas phone.
  await sql.query(`UPDATE crm.leads SET city='LHR', phone='+447911123456',
    metadata='{"phone_country_code":"GB"}'::jsonb WHERE id=$1`, [closed]);
  await sql.query(`UPDATE crm.leads SET city=NULL, metadata='{"city":"=Dammam"}'::jsonb WHERE id=$1`, [meeting]);
  await sql.query(`UPDATE crm.leads SET city='Lāhore' WHERE id=$1`, [cold]);
  await sql.query(`UPDATE crm.leads SET city='=03370798141' WHERE id=$1`, [scheduled]);
  const citiesPage = await get(actor)('/api/leads/my?page=1&pageSize=10');
  assert.ok(citiesPage.meta.filters.cities.includes('Lahore'));
  assert.ok(citiesPage.meta.filters.cities.includes('Dammam'));
  assert.ok(!citiesPage.meta.filters.cities.includes('LHR'));
  assert.ok(!citiesPage.meta.filters.cities.includes('=03370798141'));
  const lahore = await get(actor)('/api/leads/my?city=Lahore&page=1&pageSize=100');
  assert.ok(lahore.data.some(row => row.id === 'recent-qa-19' && row.city === 'Lahore'));
  assert.ok(lahore.data.some(row => row.id === 'recent-qa-17' && row.city === 'Lahore'));
  assert.ok(!lahore.data.some(row => row.id === 'recent-qa-16'));
  const london = await get(actor)('/api/leads/my?city=Dammam&page=1&pageSize=100');
  assert.deepEqual(london.data.map(row => row.id), ['recent-qa-16']);
  const malformedStillSearchable = await get(actor)('/api/leads/my?q=Recent%20Task%20Registry%20QA%2013');
  assert.ok(malformedStillSearchable.data.some(row => row.id === 'recent-qa-13'));
  assert.equal((await send('/api/leads/my?statusTag=Unapproved', actor)).status, 400);
  for (const filter of invalid) assert.equal((await send(`/api/leads/my?${filter}`, actor)).status, 400);
});

test('memory canonicalization excludes scheduling aliases and reads structured legacy choices only', () => {
  const actual = { id: 'first', activity_type: 'Phone call', metadata: { task_subtype: 'Busy' }, created_at: '2025-01-01T00:00:00Z' };
  const schedule = ['Arrange Meeting', 'Meeting Scheduled', 'Site Visit Reminder', 'Booking Follow-up', 'Note added'].map((activity_type, index) => ({ id: `ignore-${index}`, activity_type, metadata: { task_type: 'Meeting', task_subtype: 'Company' }, created_at: '2025-01-02T00:00:00Z' }));
  schedule.push({ id: 'terminal-disposition', activity_type: 'Meeting', metadata: { task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client', task_outcome: 'Not Interested' }, created_at: '2025-01-02T00:00:00Z' });
  assert.deepEqual(recentRecordedLeadTask([actual, ...schedule]), { type: 'Call', subtype: 'Not answered' });
  assert.deepEqual(recentRecordedLeadTask(schedule), { type: '', subtype: '' });
  assert.deepEqual(recentRecordedLeadTask([{ activity_type: 'Email' }]), { type: 'Message', subtype: 'Email' });
  assert.deepEqual(recentRecordedLeadTask([{ activity_type: 'Meeting', metadata: { task_subtype: 'Video call' } }]), { type: 'Meeting', subtype: 'Video Meeting' });
  assert.deepEqual(recentRecordedLeadTask([{ activity_type: 'Call', description: 'Connected, customer answered' }]), { type: 'Call', subtype: '' });
});
