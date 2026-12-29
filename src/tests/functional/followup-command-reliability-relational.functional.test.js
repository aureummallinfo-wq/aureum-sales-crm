const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { FollowUpDomainError } = require('../../../backend/followup-command-reliability');

async function createFixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8');
  await db.exec(migration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(migration('003_workspace_settings.sql'));
  await db.exec(migration('012_opportunity_closure.sql'));
  await db.exec(migration('014_edit_saved_notes.sql'));
  await db.exec(migration('016_closed_won_followup_lifecycle.sql'));
  await db.exec(migration('040_merge_closed_lost_into_not_interested.sql'));
  await db.exec(migration('043_followup_task_centre_v2.sql'));
  await db.exec(migration('044_followup_command_receipts.sql'));

  const pgStyleRows = rows => rows.map(row => row.updated_at ? { ...row, updated_at: new Date(row.updated_at) } : row);
  const sql = {
    query: async (text, params = []) => pgStyleRows((await db.query(text, params)).rows),
    pool: {
      connect: async () => ({
        query: async (text, params = []) => {
          const result = await db.query(text, params);
          return { ...result, rows: pgStyleRows(result.rows) };
        },
        release() {}
      })
    }
  };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Command reliability','command-reliability') RETURNING id");
  await sql.query(`INSERT INTO crm.lead_statuses (workspace_id,legacy_id,name,slug) VALUES
    ($1,'new','New','new'),($1,'contacted','Contacted','contacted'),
    ($1,'not_interested','Not Interested','not-interested'),($1,'closed_won','Closed Won','closed-won')`, [workspace.id]);
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  const [user] = await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'agent','agent@example.test','Agent','test','sales_agent',$2) RETURNING id", [workspace.id, team.id]);
  const [lead] = await sql.query(`INSERT INTO crm.leads
    (workspace_id,legacy_id,full_name,status_id,assigned_agent_id,assigned_team_id)
    VALUES ($1,'lead','Reliability Customer',
      (SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New' LIMIT 1),$2,$3)
    RETURNING id`, [workspace.id, user.id, team.id]);
  const [customer] = await sql.query(`INSERT INTO crm.customers
    (workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id)
    VALUES ($1,'customer',$2,'Reliability Customer',$3,$4)
    RETURNING id`, [workspace.id, lead.id, user.id, team.id]);
  const [followUp] = await sql.query(`INSERT INTO crm.follow_ups
    (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,
      follow_up_type,due_at,status,notes,created_by,updated_at)
    VALUES ($1,'reliable-followup',$2,$3,$4,$5,'Call','2000-01-01T09:00:00+05:00',
      'Pending','Original reminder.',$4,'2000-01-01T00:00:00.345Z')
    RETURNING id`, [workspace.id, lead.id, customer.id, user.id, team.id]);
  await sql.query(`INSERT INTO crm.notification_definitions (event_key,event_name)
    VALUES ('follow_up_due','Follow-up due') ON CONFLICT (event_key) DO NOTHING`);

  return {
    sql,
    repository,
    workspaceId: workspace.id,
    followUpId: followUp.id,
    actor: { id: 'agent', role: 'sales_agent', team_id: 'team', full_name: 'Agent' }
  };
}

async function sideEffectCounts(sql, workspaceId, followUpId) {
  const [counts] = await sql.query(`SELECT
    (SELECT count(*)::integer FROM crm.follow_up_activities WHERE follow_up_id=$2) AS follow_up_activities,
    (SELECT count(*)::integer FROM crm.lead_activities
      WHERE lead_id=(SELECT lead_id FROM crm.follow_ups WHERE id=$2) AND activity_type<>'Status changed') AS lead_activities,
    (SELECT count(*)::integer FROM crm.customer_activities
      WHERE customer_id=(SELECT customer_id FROM crm.follow_ups WHERE id=$2) AND activity_type<>'Status changed') AS customer_activities,
    (SELECT count(*)::integer FROM crm.audit_events WHERE workspace_id=$1 AND entity_type='follow_up' AND entity_id=$2 AND action='follow_up_task_centre_saved') AS audits,
    (SELECT count(*)::integer FROM crm.outbox_events WHERE workspace_id=$1 AND aggregate_type='follow_up' AND aggregate_id=$2 AND event_type='follow_up_task_centre_saved') AS outbox,
    (SELECT count(*)::integer FROM crm.notifications WHERE related_entity_type='follow_up' AND related_entity_id=$2 AND event_key='follow_up_due') AS notifications`,
  [workspaceId, followUpId]);
  return counts;
}

test('PostgreSQL Task Centre receipts replay once, reject key reuse, and guard stale writes', { timeout: 60_000 }, async t => {
  const { sql, repository, workspaceId, followUpId, actor } = await createFixture(t);
  const before = await repository.getFollowUp(workspaceId, 'reliable-followup');
  const initialUpdatedAt = new Date(before.updated_at).toISOString();
  const payload = {
    recent: {
      task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy',
      notes: 'The customer line was busy.'
    },
    next: {
      task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later',
      notes: 'Try the customer again.', due_date: '2099-11-02', due_time: '12:15'
    }
  };
  const command = { idempotencyKey: 'task-centre-replay-001', expectedUpdatedAt: initialUpdatedAt };

  const first = await repository.saveFollowUpTaskCentre(workspaceId, before.id, actor, payload, command);
  assert.equal(first.idempotent_replay, false);
  assert.ok(first.command_id);
  assert.equal(first.due_date, '2099-11-02');
  assert.equal(first.due_time, '12:15');
  assert.equal(first.reschedule_history.length, 1);

  const afterFirstCounts = await sideEffectCounts(sql, workspaceId, followUpId);
  assert.deepEqual(afterFirstCounts, {
    follow_up_activities: 1,
    lead_activities: 1,
    customer_activities: 1,
    audits: 1,
    outbox: 1,
    notifications: 1
  });
  const [receiptAfterFirst] = await sql.query(`SELECT id,status,replay_count,response_status,response_body
    FROM crm.follow_up_command_receipts
    WHERE workspace_id=$1 AND idempotency_key=$2`, [workspaceId, command.idempotencyKey]);
  assert.equal(receiptAfterFirst.status, 'completed');
  assert.equal(receiptAfterFirst.replay_count, 0);
  assert.equal(receiptAfterFirst.response_status, 200);
  assert.equal(first.command_id, receiptAfterFirst.id);
  const [outboxAfterFirst] = await sql.query(`SELECT idempotency_key,payload
    FROM crm.outbox_events WHERE workspace_id=$1 AND aggregate_id=$2`, [workspaceId, followUpId]);
  assert.equal(outboxAfterFirst.idempotency_key, `task-centre:${followUpId}:${receiptAfterFirst.id}`);
  assert.equal(outboxAfterFirst.payload.command_id, receiptAfterFirst.id);
  const [auditAfterFirst] = await sql.query(`SELECT after_data FROM crm.audit_events
    WHERE workspace_id=$1 AND entity_id=$2 AND action='follow_up_task_centre_saved'`, [workspaceId, followUpId]);
  assert.equal(auditAfterFirst.after_data.command_id, receiptAfterFirst.id);
  const [activityAfterFirst] = await sql.query(`SELECT metadata FROM crm.follow_up_activities
    WHERE follow_up_id=$1`, [followUpId]);
  assert.equal(activityAfterFirst.metadata.command_id, receiptAfterFirst.id);

  const replay = await repository.saveFollowUpTaskCentre(workspaceId, before.id, actor, payload, command);
  assert.equal(replay.idempotent_replay, true);
  assert.equal(replay.command_id, first.command_id);
  assert.equal(new Date(replay.updated_at).toISOString(), new Date(first.updated_at).toISOString());
  assert.equal(replay.due_date, first.due_date);
  assert.equal(replay.due_time, first.due_time);
  assert.equal(replay.reschedule_history.length, 1, 'a replay must not append reschedule history');
  assert.deepEqual(await sideEffectCounts(sql, workspaceId, followUpId), afterFirstCounts,
    'a replay must not duplicate activity, audit, outbox, or notification side effects');
  const [receiptAfterReplay] = await sql.query(`SELECT status,replay_count,last_replayed_at
    FROM crm.follow_up_command_receipts WHERE id=$1`, [receiptAfterFirst.id]);
  assert.equal(receiptAfterReplay.status, 'completed');
  assert.equal(receiptAfterReplay.replay_count, 1);
  assert.ok(receiptAfterReplay.last_replayed_at);

  const differentPayload = {
    ...payload,
    next: { ...payload.next, notes: 'A different retry must be rejected.' }
  };
  await assert.rejects(
    repository.saveFollowUpTaskCentre(workspaceId, before.id, actor, differentPayload, command),
    error => {
      assert.ok(error instanceof FollowUpDomainError);
      assert.equal(error.code, 'IDEMPOTENCY_KEY_REUSED');
      assert.equal(error.status, 409);
      assert.equal(error.retryable, false);
      return true;
    }
  );
  assert.deepEqual(await sideEffectCounts(sql, workspaceId, followUpId), afterFirstCounts);
  const [receiptAfterConflict] = await sql.query('SELECT replay_count FROM crm.follow_up_command_receipts WHERE id=$1', [receiptAfterFirst.id]);
  assert.equal(receiptAfterConflict.replay_count, 1, 'a conflicting payload is not a replay');

  await assert.rejects(
    repository.saveFollowUpTaskCentre(workspaceId, before.id, actor, {
      ...payload,
      next: { ...payload.next, due_date: '2099-11-03' }
    }, { idempotencyKey: 'task-centre-stale-001', expectedUpdatedAt: initialUpdatedAt }),
    error => {
      assert.ok(error instanceof FollowUpDomainError);
      assert.equal(error.code, 'FOLLOW_UP_CHANGED');
      assert.equal(error.status, 409);
      assert.equal(error.retryable, false);
      assert.equal(error.details.current.id, before.id);
      return true;
    }
  );
  assert.deepEqual(await sideEffectCounts(sql, workspaceId, followUpId), afterFirstCounts);
  const [receiptTotal] = await sql.query(`SELECT count(*)::integer AS count
    FROM crm.follow_up_command_receipts WHERE workspace_id=$1`, [workspaceId]);
  assert.equal(receiptTotal.count, 1, 'the stale command receipt must roll back with the rejected transaction');
  const final = await repository.getFollowUp(workspaceId, before.id);
  assert.equal(final.due_date, '2099-11-02');
  assert.equal(final.due_time, '12:15');
  assert.equal(final.reschedule_history.length, 1);
});

test('relational Task Centre API hides internal database details and marks only transient failures retryable', async () => {
  const followUp = {
    id: 'followup-db-id',
    legacy_id: 'followup-api-error',
    assigned_agent_id: 'admin-id',
    assigned_team_id: 'team-id',
    updated_at: '2026-12-15T10:00:00.345Z'
  };
  let failure = new Error('private database table and stack detail');
  const repository = {
    getFollowUp: async () => followUp,
    saveFollowUpTaskCentre: async () => { throw failure; }
  };
  const api = createRelationalApi({
    repository,
    workspaceId: 'workspace-id',
    json: (res, status, body) => Object.assign(res, { status, body }),
    readBody: async req => req.body,
    followUpView: value => value
  });
  const actor = {
    id: 'admin-id',
    role: 'super_admin',
    team_id: 'team-id',
    screen_access: ['follow-ups']
  };
  const request = async () => {
    const headers = {};
    const response = { setHeader: (name, value) => { headers[String(name).toLowerCase()] = String(value); } };
    await api.handle({
      method: 'PATCH',
      headers: { 'idempotency-key': 'api-error-classification-001', 'if-match': `"${followUp.updated_at}"` },
      body: { recent: { task_type: 'Call' }, next: { task_type: 'Call' } }
    }, response, new URL('http://crm.test/api/follow-ups/followup-api-error/task-centre'), actor);
    return { ...response, headers };
  };

  const internal = await request();
  assert.equal(internal.status, 500);
  assert.equal(internal.body.code, 'FOLLOW_UP_INTERNAL_ERROR');
  assert.equal(internal.body.retryable, false);
  assert.doesNotMatch(JSON.stringify(internal.body), /private database table|stack detail/i);
  assert.equal(internal.headers['retry-after'], undefined);

  failure = Object.assign(new Error('private connection detail'), { code: '57P03' });
  const transient = await request();
  assert.equal(transient.status, 503);
  assert.equal(transient.body.code, 'TEMPORARY_DATABASE_ERROR');
  assert.equal(transient.body.retryable, true);
  assert.doesNotMatch(JSON.stringify(transient.body), /private connection detail/i);
  assert.equal(transient.headers['retry-after'], '2');
});
