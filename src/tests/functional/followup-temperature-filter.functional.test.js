const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { startApiServer } = require('../helpers/api-test-server');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { validateIsoDate } = require('../../../backend/security-utils');

const TEMPERATURES = ['very_hot', 'hot', 'moderate', 'cold', 'very_cold'];
const RECENT = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Recorded contact.' };
const NEXT = { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Next reminder.', due_date: '2099-12-20', due_time: '14:30' };
const query = options => new URLSearchParams({ q: 'Temperature Filter QA', page: '1', pageSize: '10', sortKey: 'name', ...options }).toString();
const sortedIds = rows => rows.map(row => row.id).sort();

test('memory Follow-ups filter all five Task Centre temperatures, not inferred status/priority, before pagination and summary', async t => {
  const api = await startApiServer(t);
  const owner = await api.login('adan@aureum.com');
  const other = await api.login('saqib@aureum.com');
  const admin = await api.login('waqas@aureum.com');
  const request = (route, cookie = owner, method = 'GET', body, key) => api.request(route, {
    method, headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const list = async (options = {}, cookie = owner, scope = '/my') => {
    const result = await request(`/api/follow-ups${scope}?${query(options)}`, cookie);
    assert.equal(result.response.status, 200, result.text);
    return result.body;
  };
  const make = async (index, temperature, cookie = owner) => {
    const suffix = String(index).padStart(3, '0');
    const lead = await request('/api/leads', cookie, 'POST', {
      full_name: `Temperature Filter QA ${suffix}`, phone: `+923101512${suffix}`, city: 'Lahore',
      interested_in: 'Commercial', tags: ['Contacted'], priority: 'High'
    });
    assert.equal(lead.response.status, 201, lead.text);
    const reminder = temperature ? await request(`/api/leads/${lead.body.data.id}/task-centre`, cookie, 'POST', { recent: RECENT, next: NEXT, temperature }, `temperature-${suffix}`)
      : await request('/api/follow-ups', cookie, 'POST', { customer_id: lead.body.data.customer_id, follow_up_type: 'Call', due_date: NEXT.due_date, due_time: NEXT.due_time, priority: 'High' });
    assert.equal(reminder.response.status, 201, reminder.text);
    return reminder.body.data.id;
  };
  const expected = new Map();
  for (const [index, temperature] of TEMPERATURES.entries()) expected.set(temperature, [await make(index + 1, temperature)]);
  for (let index = 6; index <= 16; index++) expected.get('hot').push(await make(index, 'hot'));
  const unset = await make(17, null);
  const outside = await make(18, 'hot', other);

  for (const temperature of TEMPERATURES) {
    const first = await list({ temperature });
    const second = await list({ temperature, page: '2' });
    assert.deepEqual(sortedIds([...first.data, ...second.data]), [...expected.get(temperature)].sort());
    assert.ok([...first.data, ...second.data].every(row => row.lead_temperature === temperature));
    assert.equal(first.meta.total, expected.get(temperature).length);
    assert.equal(first.meta.summary.all, first.meta.total);
    assert.deepEqual(second.meta.summary, first.meta.summary);
    assert.deepEqual(second.meta.facets, first.meta.facets, 'all facets, including recorded task counts, remain stable across pages');
    assert.equal(first.meta.facets.recordedTasks.total, first.meta.total, 'recorded task facet total matches selected temperature');
  }
  const hot = await list({ temperature: 'Hot' });
  assert.equal(hot.data.length, 10);
  assert.equal(hot.meta.totalPages, 2);
  assert.equal(hot.meta.total, 12);
  assert.ok(hot.meta.facets.temperatures.some(facet => facet.value === 'very_cold'));
  assert.equal(hot.meta.facets.temperatures.find(facet => facet.value === 'hot').count, 12);
  const all = await list({ temperature: '', pageSize: '25' });
  assert.equal(all.meta.total, 17);
  const { recordedTasks: allRecorded, ...allFacets } = all.meta.facets;
  const { recordedTasks: hotRecorded, ...hotFacets } = hot.meta.facets;
  assert.deepEqual(hotFacets, allFacets, 'existing facets stay authorized across temperatures');
  assert.equal(allRecorded.total, 17);
  assert.equal(hotRecorded.total, 12);
  assert.equal(all.data.find(row => row.id === unset).lead_temperature, null);
  assert.ok(all.data.some(row => row.priority === 'High' && row.lead_temperature !== 'hot'));
  assert.equal((await list({ temperature: 'hot', recentTaskType: 'Call', nextTaskType: 'Message', city: 'Lahore', agentId: 'usr_003', selectedDate: NEXT.due_date })).meta.total, 12);
  const wrongDate = await list({ temperature: 'hot', date: 'today' });
  assert.equal(wrongDate.meta.total, 0);
  const { recordedTasks: dateRecorded, ...dateFacets } = wrongDate.meta.facets;
  assert.equal(dateRecorded.total, 0);
  assert.deepEqual(dateFacets, hotFacets, 'existing facets stay authorized across date views');
  assert.equal(wrongDate.meta.summary.all, 12, 'hero buckets count the selected temperature independent of date');
  assert.equal((await list({ temperature: 'hot', city: 'Karachi' })).meta.total, 0);
  assert.equal((await list({ temperature: 'hot', priority: 'High' })).meta.total, 12, 'legacy priority remains independently filterable');
  assert.deepEqual(sortedIds((await list({ temperature: 'hot' }, other)).data), [outside]);
  assert.equal((await list({ temperature: 'hot' }, admin, '')).meta.total, 13);
  assert.equal((await request('/api/follow-ups/my?temperature=boiling')).response.status, 400);
  assert.equal((await request('/api/follow-ups?temperature=boiling', admin)).response.status, 400);
  assert.equal((await request('/api/follow-ups?temperature=hot')).response.status, 403);

  const changed = expected.get('hot')[0];
  const saved = await request(`/api/follow-ups/${changed}/task-centre`, owner, 'PATCH', { recent: RECENT, next: NEXT, temperature: 'Very Cold' });
  assert.equal(saved.response.status, 200, saved.text);
  assert.equal((await list({ temperature: 'hot' })).meta.total, 11);
  assert.deepEqual(sortedIds((await list({ temperature: 'very_cold' })).data), [...expected.get('very_cold'), changed].sort());
  const closure = await request(`/api/follow-ups/${changed}/task-centre`, owner, 'PATCH', {
    recent: { ...RECENT, task_outcome: 'Not Interested', notes: 'No future contact.' }, next: null, temperature: 'very_cold'
  });
  assert.equal(closure.response.status, 200, closure.text);
  assert.deepEqual(sortedIds((await list({ temperature: 'very_cold' })).data), expected.get('very_cold'), 'terminal opportunities remain excluded');
});

test('relational Follow-ups filter canonical linked lead temperature before pagination, keep facets authorized, and compose without status inference', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
  for (const name of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '016_closed_won_followup_lifecycle.sql', '040_merge_closed_lost_into_not_interested.sql', '043_followup_task_centre_v2.sql', '045_lead_multi_phone_storage.sql']) await db.exec(migration(name));
  const sql = { query: async (statement, params) => (await db.query(statement, params)).rows };
  const repository = createNeonRepository(sql);
  const [ws] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Temperature QA','temperature-qa') RETURNING id");
  const [externalWs] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Other Workspace','other-workspace') RETURNING id");
  const makeUser = async (name, w = ws.id) => {
    const [team] = await sql.query('INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,$2,$2) RETURNING id', [w, `team-${name}`]);
    const [user] = await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$2,'test','sales_agent',$4) RETURNING id", [w, name, `${name}@example.test`, team.id]);
    return { id: user.id, team: team.id, workspace: w };
  };
  const owner = await makeUser('owner'); const other = await makeUser('other'); const external = await makeUser('external', externalWs.id);
  await sql.query("INSERT INTO crm.lead_statuses(workspace_id,legacy_id,name,slug) VALUES($1,'new','New','new'),($1,'contacted','Contacted','contacted'),($1,'hot','Hot','hot'),($1,'closed','Not Interested','not-interested')", [ws.id]);
  const actor = { id: 'owner', role: 'sales_agent', team_id: 'team-owner', workspace_id: ws.id, full_name: 'owner' };
  const otherActor = { ...actor, id: 'other', team_id: 'team-other' };
  const admin = { ...actor, role: 'super_admin' };
  const make = async (index, temperature, user = owner, terminal = false) => {
    const suffix = String(index).padStart(3, '0');
    const id = `reminder-${suffix}`; const name = `Temperature Filter QA ${suffix}`;
    const [lead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id,city,status_id,lead_temperature,priority) VALUES($1,$2,$3,$4,$5,'Lahore',(SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name=$6),$7,'High') RETURNING id", [user.workspace, `lead-${suffix}`, name, user.id, user.team, terminal ? 'Not Interested' : 'Hot', temperature]);
    const [customer] = await sql.query("INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id,metadata) VALUES($1,$2,$3,$4,$5,$6,'{\"lead_temperature\":\"hot\",\"city\":\"Lahore\"}'::jsonb) RETURNING id", [user.workspace, `customer-${suffix}`, lead.id, name, user.id, user.team]);
    await sql.query("INSERT INTO crm.follow_ups(workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,priority,metadata,status,cancelled_by_closure) VALUES($1,$2,$3,$4,$5,$6,'Call','2099-12-20T14:30:00+05:00','High','{\"lead_temperature\":\"hot\"}'::jsonb,$7,$8)", [user.workspace, id, lead.id, customer.id, user.id, user.team, terminal ? 'Cancelled' : 'Pending', terminal]);
    return id;
  };
  const expected = new Map();
  for (const [index, temperature] of TEMPERATURES.entries()) expected.set(temperature, [await make(index + 1, temperature)]);
  for (let index = 6; index <= 16; index++) expected.get('hot').push(await make(index, 'hot'));
  const unset = await make(17, null);
  const another = await make(18, 'hot', other);
  await make(19, 'hot', owner, true);
  await make(20, 'hot', external);

  const api = createRelationalApi({ repository, workspaceId: ws.id, json: (res, status, body) => { res.status = status; res.body = body; return true; }, followUpView: row => row, validateIsoDate });
  const request = async (route, user = actor) => { const res = {}; await api.handle({ method: 'GET' }, res, new URL(route, 'http://crm.test'), user); return res; };
  const list = async (options = {}, user = actor, scope = '/my') => {
    const result = await request(`/api/follow-ups${scope}?${query(options)}`, user);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  };
  for (const temperature of TEMPERATURES) {
    const first = await list({ temperature });
    const second = await list({ temperature, page: '2' });
    assert.deepEqual(sortedIds([...first.data, ...second.data]), [...expected.get(temperature)].sort());
    assert.ok([...first.data, ...second.data].every(row => row.lead_temperature === temperature));
    assert.equal(first.meta.total, expected.get(temperature).length);
    assert.equal(first.meta.summary.all, first.meta.total);
    assert.deepEqual(second.meta.summary, first.meta.summary);
    assert.deepEqual(second.meta.facets, first.meta.facets, 'all facets, including recorded task counts, remain stable across pages');
    assert.equal(first.meta.facets.recordedTasks.total, first.meta.total, 'recorded task facet total matches selected temperature');
  }
  const hot = await list({ temperature: 'Hot' });
  assert.equal(hot.data.length, 10);
  assert.equal(hot.meta.totalPages, 2);
  assert.equal(hot.meta.total, 12);
  assert.equal(hot.meta.facets.temperatures.find(facet => facet.value === 'hot').count, 12);
  const all = await list({ temperature: '', pageSize: '25' });
  assert.equal(all.meta.total, 17);
  const { recordedTasks: allRecorded, ...allFacets } = all.meta.facets;
  const { recordedTasks: hotRecorded, ...hotFacets } = hot.meta.facets;
  assert.deepEqual(hotFacets, allFacets, 'existing facets stay authorized across temperatures');
  assert.equal(allRecorded.total, 17);
  assert.equal(hotRecorded.total, 12);
  assert.equal(all.data.find(row => row.id === unset).lead_temperature, null, 'legacy status and duplicate metadata cannot infer temperature');
  assert.equal((await list({ temperature: 'hot', priority: 'High', leadStatus: 'Hot', nextTaskType: 'Call', city: 'Lahore', selectedDate: NEXT.due_date })).meta.total, 12);
  const wrongDate = await list({ temperature: 'hot', date: 'today' });
  assert.equal(wrongDate.meta.total, 0);
  const { recordedTasks: dateRecorded, ...dateFacets } = wrongDate.meta.facets;
  assert.equal(dateRecorded.total, 0);
  assert.deepEqual(dateFacets, hotFacets, 'existing facets stay authorized across date views');
  assert.equal(wrongDate.meta.summary.all, 12);
  assert.equal((await list({ temperature: 'hot', city: 'Karachi' })).meta.total, 0);
  assert.equal((await list({ temperature: 'hot', date: 'overdue' })).meta.total, 0);
  assert.deepEqual(sortedIds((await list({ temperature: 'hot' }, otherActor)).data), [another]);
  assert.equal((await list({ temperature: 'hot' }, admin, '')).meta.total, 13);
  assert.equal((await request('/api/follow-ups/my?temperature=boiling')).status, 400);
  assert.equal((await request('/api/follow-ups?temperature=boiling', admin)).status, 400);
  // The relational API also accepts the screen's non-/my route for a
  // sales agent, but the existing repository scope must still isolate owners.
  assert.equal((await list({ temperature: 'hot' }, actor, '')).meta.total, 12);
  const unpaged = await request('/api/follow-ups/my?temperature=hot');
  assert.equal(unpaged.status, 200);
  assert.deepEqual(sortedIds(unpaged.body.data), [...expected.get('hot')].sort());
  const changed = expected.get('hot')[0];
  await repository.saveFollowUpTaskCentre(ws.id, changed, actor, { recent: RECENT, next: NEXT, temperature: 'Very Cold' });
  assert.equal((await list({ temperature: 'hot' })).meta.total, 11);
  assert.deepEqual(sortedIds((await list({ temperature: 'very_cold', recentTaskType: 'Call', nextTaskType: 'Message' })).data), [changed]);
});
