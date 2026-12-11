const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const security = require('../../../backend/security-utils');

test('follow-up pagination uses one global server-side ordering', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8');
  await db.exec(migration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(migration('003_workspace_settings.sql'));
  await db.exec(migration('012_opportunity_closure.sql'));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Sorting','sorting') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  const [user] = await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'agent','agent@example.test','Agent','test','sales_agent',$2) RETURNING id", [workspace.id, team.id]);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team' };
  const rows = [
    ['Zulu', '2099-01-01T10:00:00+05:00'],
    ['Alpha', '2099-01-04T10:00:00+05:00'],
    ['Mike', '2099-01-02T10:00:00+05:00'],
    ['Bravo', '2099-01-03T10:00:00+05:00']
  ];
  for (const [index, [name, dueAt]] of rows.entries()) {
    const [lead] = await sql.query('INSERT INTO crm.leads (workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id) VALUES ($1,$2,$3,$4,$5) RETURNING id', [workspace.id, `lead-${index}`, name, user.id, team.id]);
    const [customer] = await sql.query('INSERT INTO crm.customers (workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [workspace.id, `customer-${index}`, lead.id, name, user.id, team.id]);
    await sql.query('INSERT INTO crm.follow_ups (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [workspace.id, `followup-${index}`, lead.id, customer.id, user.id, team.id, 'Call', dueAt]);
  }

  const firstPage = await repository.listFollowUps({ workspaceId: workspace.id, user: actor, notify: false, sortKey: 'name', sortDirection: 'asc', pagination: { page: 1, pageSize: 2, offset: 0 } });
  const secondPage = await repository.listFollowUps({ workspaceId: workspace.id, user: actor, notify: false, sortKey: 'name', sortDirection: 'asc', pagination: { page: 2, pageSize: 2, offset: 2 } });
  assert.deepEqual(firstPage.rows.map(item => item.customer_name), ['Alpha', 'Bravo']);
  assert.deepEqual(secondPage.rows.map(item => item.customer_name), ['Mike', 'Zulu']);
  assert.equal(firstPage.meta.total, 4);

  const invalid = await repository.listFollowUps({ workspaceId: workspace.id, user: actor, notify: false, sortKey: "name; DROP TABLE crm.workspaces; --", sortDirection: 'sideways', pagination: { page: 1, pageSize: 4, offset: 0 } });
  assert.deepEqual(invalid.rows.map(item => item.customer_name), ['Zulu', 'Mike', 'Bravo', 'Alpha'], 'invalid sort values must fall back to due date ascending');
  const [workspaceCount] = await sql.query('SELECT count(*)::integer AS count FROM crm.workspaces');
  assert.equal(workspaceCount.count, 1);

  let capturedOptions;
  const apiRepository = {
    ...repository,
    listFollowUps: async options => {
      capturedOptions = options;
      return repository.listFollowUps(options);
    }
  };
  const response = {};
  const api = createRelationalApi({
    repository: apiRepository,
    workspaceId: workspace.id,
    json: (_, status, body) => { response.status = status; response.body = body; return true; },
    readBody: async () => ({}),
    leadView: row => row,
    customerView: row => row,
    followUpView: row => row,
    ...security
  });
  await api.handle({ method: 'GET' }, {}, new URL('http://crm.test/api/follow-ups/my?page=1&pageSize=10&sortKey=name&sortDirection=asc'), actor);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data.map(item => item.customer_name), ['Alpha', 'Bravo', 'Mike', 'Zulu']);
  assert.equal(capturedOptions.sortKey, 'name');
  assert.equal(capturedOptions.sortDirection, 'asc');

  await api.handle({ method: 'GET' }, {}, new URL('http://crm.test/api/follow-ups/my?page=1&pageSize=10&sortKey=name%3B%20DROP%20TABLE%20crm.workspaces&sortDirection=sideways'), actor);
  assert.equal(capturedOptions.sortKey, 'dueDate');
  assert.equal(capturedOptions.sortDirection, 'asc');
});
