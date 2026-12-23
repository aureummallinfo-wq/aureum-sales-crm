const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { startApiServer } = require('../helpers/api-test-server');

// The unpaged list is also the filtered CSV source: it must contain exactly
// the same rows, in the same order, as traversing the paginated registry.
async function assertRegistryPages(request, route, query, expected, owner) {
  const first = await request(`${route}?${query}&page=1&pageSize=10`);
  const second = await request(`${route}?${query}&page=2&pageSize=10`);
  const exportRows = await request(`${route}?${query}`);
  assert.equal(first.meta.total, expected);
  assert.equal(second.meta.total, expected);
  assert.equal(first.data.length, 10);
  assert.equal(second.data.length, expected - 10);
  assert.equal(first.meta.hasNextPage, true);
  assert.equal(second.meta.hasNextPage, false);
  assert.ok(first.meta.filters.cities.includes('Lahore'));
  const ids = first.data.concat(second.data).map(row => row.id);
  assert.equal(new Set(ids).size, expected);
  assert.deepEqual(ids, exportRows.data.map(row => row.id));
  assert.deepEqual(ids.slice(0, 10), (await request(`${route}?${query}&page=1&pageSize=10`)).data.map(row => row.id));
  assert.ok(exportRows.data.every(row => row.lead_temperature === 'hot'));
  if (owner) assert.ok(exportRows.data.every(row => row.assigned_agent_id === owner));
}

const filters = new URLSearchParams({ q: 'Registry QA', interest: 'Commercial Shop', priority: 'High', city: 'lahore', temperature: 'Hot', clientType: 'local' }).toString();

test('memory Leads and Clients apply combined filters before paging and export within owner scope', async t => {
  const api = await startApiServer(t, { env: { DATABASE_URL_UNPOOLED: '', EXPO_PUSH_ENABLED: 'false', CRM_READINESS: '0' } });
  const agent = await api.login('adan@aureum.com');
  const other = await api.login('saqib@aureum.com');
  const admin = await api.login('waqas@aureum.com');
  const send = (route, cookie, method = 'GET', data) => api.request(route, { method, headers: { cookie, 'content-type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) });
  const get = cookie => async route => { const result = await send(route, cookie); assert.equal(result.response.status, 200, result.text); return result.body; };
  async function create(index, cookie, overrides = {}, temperature = 'hot') {
    const lead = await send('/api/leads', cookie, 'POST', { full_name: `Registry QA ${index}`, phone: `+92303456${String(index).padStart(4, '0')}`, interested_in: index % 2 ? 'Commercial' : 'Commercial Shop', city: 'Lahore', priority: 'High', ...overrides });
    assert.equal(lead.response.status, 201, lead.text);
    const note = await send(`/api/leads/${lead.body.data.id}/notes`, cookie, 'POST', { note: 'Schedule Registry QA task', customer_contacted: true, next_followup_days: 'custom', next_due_date: '2099-10-20', next_due_time: '13:00', temperature });
    assert.equal(note.response.status, 201, note.text);
    return lead.body.data;
  }
  let owner;
  for (let i = 1; i <= 12; i++) owner = (await create(i, agent)).assigned_agent_id;
  await create(13, agent, { city: 'Karachi' });
  await create(14, agent, {}, 'cold');
  const otherOwner = (await create(15, other)).assigned_agent_id;
  for (const route of ['/api/leads/my', '/api/customers/my']) {
    await assertRegistryPages(get(agent), route, filters, 12, owner);
    const onlyOther = await get(other)(`${route}?${filters}&page=1&pageSize=10`);
    assert.equal(onlyOther.meta.total, 1);
    assert.equal(onlyOther.data[0].assigned_agent_id, otherOwner);
    assert.equal((await get(agent)(`${route}?${filters}&agentId=${encodeURIComponent(otherOwner)}&page=1&pageSize=10`)).meta.total, 0);
    assert.equal((await send(`${route}?temperature=boiling`, agent)).response.status, 400);
    assert.equal((await send(`${route}?page=1&pageSize=11`, agent)).response.status, 400);
  }
  for (const route of ['/api/leads', '/api/customers']) {
    await assertRegistryPages(get(admin), route, filters, 13);
    assert.equal((await send(`${route}?${filters}`, agent)).response.status, 403);
  }
  const scopedAgents = (await get(agent)(`/api/customers/my?${filters}&agentId=${encodeURIComponent(otherOwner)}&page=2&pageSize=10`)).meta.facets.agents;
  assert.deepEqual(scopedAgents.map(item => item.id), [owner]);
  const companyAgents = (await get(admin)(`/api/customers?${filters}&agentId=${encodeURIComponent(owner)}&page=2&pageSize=10`)).meta.facets.agents;
  assert.ok(companyAgents.some(item => item.id === owner && item.name));
  assert.ok(companyAgents.some(item => item.id === otherOwner && item.name));
  assert.equal((await get(agent)(`/api/leads/my?${filters}&origin=manual&page=1&pageSize=10`)).meta.total, 12);
  assert.equal((await get(agent)(`/api/leads/my?${filters}&origin=meta&page=1&pageSize=10`)).meta.total, 0);
  // The single and bulk assignment routes must feed the reassignment filter,
  // and only the current owner can acknowledge a waiting handoff.
  const leads = (await get(agent)(`/api/leads/my?${filters}`)).data;
  const reassigned = await send(`/api/leads/${leads[0].id}/assign`, admin, 'PATCH', { assigned_agent_id: otherOwner, reassignment_reason: 'QA reassignment' });
  assert.equal(reassigned.response.status, 200, reassigned.text);
  assert.equal(reassigned.body.data.previous_assigned_agent_id, owner);
  assert.equal(reassigned.body.data.reassignment_pending, true);
  const bulk = await send('/api/leads/bulk-assign', admin, 'PATCH', { lead_ids: [leads[1].id], assigned_agent_id: otherOwner });
  assert.equal(bulk.response.status, 200, bulk.text);
  assert.equal(bulk.body.data[0].reassignment_pending, true);
  const pendingQuery = `/api/leads/my?${filters}&assignment=reassigned&page=1&pageSize=10`;
  assert.equal((await get(agent)(pendingQuery)).meta.total, 0);
  assert.equal((await get(other)(pendingQuery)).meta.total, 2);
  const acknowledgeRoute = `/api/leads/${leads[0].id}/reassignment/acknowledge`;
  assert.equal((await send(acknowledgeRoute, agent, 'POST')).response.status, 403);
  assert.equal((await send(acknowledgeRoute, admin, 'POST')).body.data.acknowledged, false);
  assert.equal((await send(acknowledgeRoute, other, 'POST')).body.data.acknowledged, true);
  assert.equal((await send(acknowledgeRoute, other, 'POST')).body.data.acknowledged, false);
  assert.deepEqual((await get(other)(pendingQuery)).data.map(row => row.id), [leads[1].id]);
  const cleared = await send('/api/leads/bulk-assign', admin, 'PATCH', { lead_ids: [leads[1].id], clear_agent: true });
  assert.equal(cleared.response.status, 200, cleared.text);
  assert.ok((await get(admin)(`/api/customers?${filters}&page=1&pageSize=10`)).meta.facets.agents.some(item => item.id === '__unassigned__' && item.name === 'Unassigned'));
});

test('PGlite registry queries filter before paging, retain owner scoping, and check exact Client screen ACL', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const migration of ['002_production_crm_schema.sql', '003_workspace_settings.sql', '012_opportunity_closure.sql', '014_edit_saved_notes.sql', '036_lead_reassignment_acknowledgement.sql', '037_meta_assignment_needs_action.sql', '043_followup_task_centre_v2.sql', '045_lead_multi_phone_storage.sql']) {
    await db.exec(fs.readFileSync(path.join(__dirname, '../../../db/migrations', migration), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  }
  const sql = { query: async (query, params) => (await db.query(query, params)).rows };
  const repository = createNeonRepository(sql);
  const [ws] = await sql.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Registry QA','registry-qa') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams(workspace_id,legacy_id,name) VALUES($1,'team','Sales') RETURNING id", [ws.id]);
  async function makeUser(id) { return (await sql.query("INSERT INTO crm.users(workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES($1,$2,$3,$2,'test','sales_agent',$4) RETURNING id", [ws.id, id, `${id}@example.test`, team.id]))[0]; }
  const agent = await makeUser('agent'); const other = await makeUser('other');
  async function makePair(i, owner, city = 'Lahore', temperature = 'hot', priority = 'High') {
    const interest = i % 2 ? 'Commercial' : 'Commercial Shop';
    // Identical timestamps intentionally exercise deterministic ties across pages.
    const [lead] = await sql.query("INSERT INTO crm.leads(workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id,city,interested_in,priority,lead_temperature,phone,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'2025-01-02T00:00:00Z') RETURNING id", [ws.id, `lead-${i}`, `Registry QA ${i}`, owner.id, team.id, city, interest, priority, temperature, `+92303456${String(i).padStart(4, '0')}`]);
    await sql.query("INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id,phone,created_at,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,'2025-01-02T00:00:00Z',$8::jsonb)", [ws.id, `customer-${i}`, lead.id, `Registry QA ${i}`, owner.id, team.id, `+92303456${String(i).padStart(4, '0')}`, JSON.stringify({ city, interested_in: interest, priority, lead_temperature: 'stale' })]);
  }
  for (let i = 1; i <= 12; i++) await makePair(i, agent);
  await makePair(13, agent, 'Karachi'); await makePair(14, agent, 'Lahore', 'cold'); await makePair(15, other);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team', workspace_id: ws.id };
  const otherActor = { ...actor, id: 'other' }; const admin = { ...actor, role: 'super_admin' };
  const api = createRelationalApi({ repository, workspaceId: ws.id, json: (res, status, body) => { res.status = status; res.body = body; return true; }, leadView: row => row, customerView: row => row });
  async function send(route, user) { const res = {}; await api.handle({ method: 'GET' }, res, new URL(route, 'http://crm.test'), user); return res; }
  const get = user => async route => { const res = await send(route, user); assert.equal(res.status, 200, JSON.stringify(res.body)); return res.body; };
  for (const route of ['/api/leads/my', '/api/customers/my']) {
    await assertRegistryPages(get(actor), route, filters, 12, 'agent');
    assert.equal((await get(otherActor)(`${route}?${filters}&page=1&pageSize=10`)).meta.total, 1);
    assert.equal((await get(actor)(`${route}?${filters}&agentId=other&page=1&pageSize=10`)).meta.total, 0);
    assert.equal((await send(`${route}?temperature=boiling`, actor)).status, 400);
    assert.equal((await send(`${route}?page=1&pageSize=11`, actor)).status, 400);
  }
  for (const route of ['/api/leads', '/api/customers']) await assertRegistryPages(get(admin), route, filters, 13);
  const scopedAgents = (await get(actor)(`/api/customers/my?${filters}&agentId=other&page=2&pageSize=10`)).meta.facets.agents;
  assert.deepEqual(scopedAgents, [{ id: 'agent', name: 'agent' }]);
  const companyAgents = (await get(admin)(`/api/customers?${filters}&agentId=agent&page=2&pageSize=10`)).meta.facets.agents;
  assert.ok(companyAgents.some(item => item.id === 'agent' && item.name === 'agent'));
  assert.ok(companyAgents.some(item => item.id === 'other' && item.name === 'other'));
  await sql.query("UPDATE crm.customers SET assigned_agent_id=NULL WHERE legacy_id='customer-13'");
  assert.ok((await get(admin)(`/api/customers?${filters}&page=1&pageSize=10`)).meta.facets.agents.some(item => item.id === '__unassigned__' && item.name === 'Unassigned'));
  const dateFilter = '&dateFrom=2025-01-02&dateTo=2025-01-02&page=1&pageSize=10';
  for (const route of ['/api/leads/my', '/api/customers/my']) {
    assert.equal((await get(actor)(`${route}?${filters}${dateFilter}`)).meta.total, 12);
    assert.equal((await get(actor)(`${route}?${filters}&dateFrom=2025-01-03&page=1&pageSize=10`)).meta.total, 0);
  }
  // Exercise missing/empty attribution and both positive origin branches.
  await sql.query("UPDATE crm.leads SET external_source='meta',metadata='{\"form_id\":\"qa-form\"}'::jsonb WHERE legacy_id='lead-1'");
  await sql.query("UPDATE crm.leads SET external_source='partner-import' WHERE legacy_id='lead-2'");
  await sql.query("UPDATE crm.leads SET metadata='{\"meta_attribution\": {}, \"form_id\":null}'::jsonb WHERE legacy_id='lead-3'");
  for (const [origin, expected] of [['manual', 10], ['meta', 1], ['other', 1]]) {
    const rows = await get(actor)(`/api/leads/my?${filters}&origin=${origin}&page=1&pageSize=10`);
    assert.equal(rows.meta.total, expected);
    assert.ok(rows.data.every(row => row.lead_origin === origin));
  }
  // A Client-only custom ACL must not require My Leads, and My Leads alone
  // must not permit access to the assigned Client registry.
  const clientsOnly = { ...actor, screen_access: ['customers'] };
  const leadsOnly = { ...actor, screen_access: ['my-leads'] };
  assert.equal((await send(`/api/customers/my?${filters}`, clientsOnly)).status, 200);
  assert.equal((await send(`/api/leads/my?${filters}`, clientsOnly)).status, 403);
  assert.equal((await send(`/api/customers/my?${filters}`, leadsOnly)).status, 403);
});
