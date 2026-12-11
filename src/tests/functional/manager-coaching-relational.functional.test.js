const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const security = require('../../../backend/security-utils');

test('relational manager coaching persists scope, event history, acknowledgement and notification', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migrations = ['002_production_crm_schema.sql', '003_workspace_settings.sql', '017_staff_positions.sql', '019_mobile_push_notifications.sql', '020_web_push_notifications.sql', '042_manager_coaching_actions.sql'];
  for (const name of migrations) {
    const sqlText = fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
    await db.exec(sqlText);
  }
  let failTransactionQuery = null;
  const sql = {
    query: async (query, params) => (await db.query(query, params)).rows,
    pool: {
      connect: async () => ({
        query: async (query, params) => {
          if (failTransactionQuery?.(query)) {
            failTransactionQuery = null;
            throw new Error('injected coaching transaction failure');
          }
          return db.query(query, params);
        },
        release() {}
      })
    }
  };
  const repository = createNeonRepository(sql);
  async function insert(table, fields) {
    const values = Object.values(fields);
    return (await sql.query(`INSERT INTO crm.${table} (${Object.keys(fields).join(',')}) VALUES (${values.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, values))[0];
  }
  const workspace = await insert('workspaces', { name: 'Lahore', legacy_id: 'lahore' });
  const team = await insert('teams', { workspace_id: workspace.id, legacy_id: 'team_a', name: 'Sales Team A' });
  const otherTeam = await insert('teams', { workspace_id: workspace.id, legacy_id: 'team_b', name: 'Sales Team B' });
  const managerRow = await insert('users', { workspace_id: workspace.id, legacy_id: 'manager', full_name: 'Dua Rana', email: 'dua@example.test', password_hash: 'test', role_key: 'sales_manager', team_id: team.id });
  const projectManagerRow = await insert('users', { workspace_id: workspace.id, legacy_id: 'project-manager', full_name: 'Project Manager', email: 'pm@example.test', password_hash: 'test', role_key: 'project_manager', team_id: team.id });
  await insert('users', { workspace_id: workspace.id, legacy_id: 'hr-user', full_name: 'HR User', email: 'hr@example.test', password_hash: 'test', role_key: 'hr', team_id: team.id });
  const agentRow = await insert('users', { workspace_id: workspace.id, legacy_id: 'agent', full_name: 'Adan', email: 'adan@example.test', password_hash: 'test', role_key: 'sales_agent', team_id: team.id });
  const otherAgentRow = await insert('users', { workspace_id: workspace.id, legacy_id: 'other-agent', full_name: 'Other', email: 'other@example.test', password_hash: 'test', role_key: 'sales_agent', team_id: otherTeam.id });
  const manager = { id: 'manager', role: 'sales_manager', team_id: 'team_a', workspace_id: workspace.id, full_name: 'Dua Rana' };
  const projectManager = { id: 'project-manager', role: 'project_manager', team_id: 'team_a', workspace_id: workspace.id, full_name: 'Project Manager' };
  const hr = { id: 'hr-user', role: 'hr', team_id: 'team_a', workspace_id: workspace.id, full_name: 'HR User' };
  const agent = { id: 'agent', role: 'sales_agent', team_id: 'team_a', workspace_id: workspace.id, full_name: 'Adan' };
  const otherAgent = { id: 'other-agent', role: 'sales_agent', team_id: 'team_b', workspace_id: workspace.id, full_name: 'Other' };
  const response = {};
  const api = createRelationalApi({
    repository, workspaceId: workspace.id,
    json: (_, status, body) => { response.status = status; response.body = body; return true; },
    readBody: async req => req.body,
    leadView: row => row, customerView: row => row, followUpView: row => row,
    notificationView: row => row, rolePermissions: {}, crmTimezone: 'Asia/Karachi', ...security
  });
  const request = (route, method = 'GET', body = {}, actor = manager) => api.handle({ method, body }, {}, new URL(route, 'http://crm.test'), actor);
  const payload = { agentId: 'agent', metricKey: 'art_percent', metricValue: 42, reportSnapshotId: 'snapshot-qa', actionText: 'Contact each new lead within one hour and record the outcome.', priority: 'high', dueDate: '2099-12-20' };

  failTransactionQuery = query => query.includes('event_type,after_data');
  await assert.rejects(repository.createManagerCoachingAction(workspace.id, manager, payload), /injected coaching transaction failure/);
  const [failedCreateActions] = await sql.query('SELECT count(*)::integer AS count FROM crm.manager_coaching_actions');
  const [failedCreateEvents] = await sql.query('SELECT count(*)::integer AS count FROM crm.manager_coaching_action_events');
  const [failedCreateNotifications] = await sql.query("SELECT count(*)::integer AS count FROM crm.notifications WHERE event_key='manager_coaching_action_assigned'");
  assert.deepEqual([failedCreateActions.count, failedCreateEvents.count, failedCreateNotifications.count], [0, 0, 0], 'failed create must roll back action, history, and notification');

  await request('/api/reports/coaching-actions', 'POST', payload);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const id = response.body.data.id;
  const [retriedCreateActions] = await sql.query('SELECT count(*)::integer AS count FROM crm.manager_coaching_actions');
  assert.equal(retriedCreateActions.count, 1, 'retry after rollback must create exactly one action');
  await request('/api/reports/coaching-actions', 'POST', { ...payload, agentId: 'other-agent' });
  assert.equal(response.status, 422);
  await request('/api/reports/coaching-actions', 'GET', {}, otherAgent);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data, []);
  await request('/api/reports/coaching-actions', 'GET', {}, agent);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].report_snapshot_id, 'snapshot-qa');

  failTransactionQuery = query => query.includes('event_type,note,after_data');
  await assert.rejects(repository.updateManagerCoachingAction(workspace.id, agent, id, { acknowledge: true, acknowledgement: 'This write must roll back.' }), /injected coaching transaction failure/);
  const [failedAcknowledgement] = await sql.query('SELECT agent_acknowledged_at,agent_acknowledgement FROM crm.manager_coaching_actions WHERE id=$1', [id]);
  const [eventsAfterFailedAcknowledgement] = await sql.query('SELECT count(*)::integer AS count FROM crm.manager_coaching_action_events WHERE action_id=$1', [id]);
  assert.equal(failedAcknowledgement.agent_acknowledged_at, null);
  assert.equal(failedAcknowledgement.agent_acknowledgement, null);
  assert.equal(eventsAfterFailedAcknowledgement.count, 1, 'failed acknowledgement must retain only the created event');

  await request(`/api/reports/coaching-actions/${id}`, 'PATCH', { acknowledge: true, acknowledgement: 'Understood, I will apply this today.' }, agent);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.agent_acknowledgement, 'Understood, I will apply this today.');

  failTransactionQuery = query => query.includes('event_type,before_data,after_data');
  await assert.rejects(repository.updateManagerCoachingAction(workspace.id, manager, id, { status: 'completed' }), /injected coaching transaction failure/);
  const [failedStatus] = await sql.query('SELECT status,completed_at FROM crm.manager_coaching_actions WHERE id=$1', [id]);
  const [eventsAfterFailedStatus] = await sql.query('SELECT count(*)::integer AS count FROM crm.manager_coaching_action_events WHERE action_id=$1', [id]);
  assert.equal(failedStatus.status, 'pending');
  assert.equal(failedStatus.completed_at, null);
  assert.equal(eventsAfterFailedStatus.count, 2, 'failed status update must not add a history event');

  await request(`/api/reports/coaching-actions/${id}`, 'PATCH', { status: 'completed', currentStatus: 'pending' }, manager);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.ok(response.body.data.completed_at);
  await request(`/api/reports/coaching-actions/${id}`, 'PATCH', { status: 'pending', currentStatus: 'completed' }, manager);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.status, 'pending');

  const actions = await repository.listManagerCoachingActions(workspace.id, manager);
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].history.map(event => event.eventType), ['reopened', 'completed', 'acknowledged', 'created']);
  const notifications = await sql.query("SELECT event_key,related_entity_id FROM crm.notifications WHERE user_id=$1", [agentRow.id]);
  assert.ok(notifications.some(item => item.event_key === 'manager_coaching_action_assigned' && item.related_entity_id === id));
  const [events] = await sql.query('SELECT count(*)::integer AS count FROM crm.manager_coaching_action_events WHERE action_id=$1', [id]);
  assert.equal(events.count, 4);

  await request('/api/reports/coaching-actions', 'POST', { ...payload, actionText: 'Project Manager coaching action.' }, projectManager);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const projectManagerActionId = response.body.data.id;
  await request('/api/reports/coaching-actions', 'POST', { ...payload, agentId: 'other-agent' }, projectManager);
  assert.equal(response.status, 422);
  await request('/api/reports/coaching-actions', 'GET', {}, projectManager);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.ok(response.body.data.some(item => item.id === projectManagerActionId));
  await request(`/api/reports/coaching-actions/${projectManagerActionId}`, 'PATCH', { status: 'completed', currentStatus: 'pending' }, projectManager);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  await request(`/api/reports/coaching-actions/${projectManagerActionId}`, 'PATCH', { status: 'pending', currentStatus: 'completed' }, projectManager);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.status, 'pending');
  await request('/api/reports/coaching-actions', 'GET', {}, hr);
  assert.equal(response.status, 403);
  await request('/api/reports/coaching-actions', 'POST', payload, hr);
  assert.equal(response.status, 403);

  assert.equal(managerRow.team_id, team.id);
  assert.equal(projectManagerRow.team_id, team.id);
  assert.equal(agentRow.team_id, team.id);
  assert.equal(otherAgentRow.team_id, otherTeam.id);
});
