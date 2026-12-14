const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const migrations = path.join(__dirname, '../../../db/migrations');
const load = file => fs.readFileSync(path.join(migrations, file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');

test('Task Centre v2 migration is additive, idempotent, and enforces temperature and evidence invariants', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(load('002_production_crm_schema.sql'));
  await db.exec(load('012_opportunity_closure.sql'));
  await db.exec(load('016_closed_won_followup_lifecycle.sql'));
  await db.exec(load('040_merge_closed_lost_into_not_interested.sql'));

  const [workspace] = (await db.query("INSERT INTO crm.workspaces(name,legacy_id) VALUES('Task Centre v2','task-centre-v2') RETURNING id")).rows;
  const [user] = (await db.query("INSERT INTO crm.users(workspace_id,email,full_name,password_hash,role_key) VALUES($1,'agent@example.test','Agent','fixture','sales_agent') RETURNING id", [workspace.id])).rows;
  await db.query(`INSERT INTO crm.lead_statuses(workspace_id,legacy_id,name,slug) VALUES
    ($1,'new','New','new'),
    ($1,'not-interested','Not Interested','not-interested'),
    ($1,'closed-won','Closed Won','closed-won')`, [workspace.id]);
  const [lead] = (await db.query(`INSERT INTO crm.leads(workspace_id,legacy_id,full_name,assigned_agent_id,status_id)
    VALUES($1,'lead-v2','Existing lead',$2,(SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New'))
    RETURNING id,updated_at`, [workspace.id, user.id])).rows;
  const [customer] = (await db.query(`INSERT INTO crm.customers(workspace_id,legacy_id,lead_id,full_name,customer_status,assigned_agent_id)
    VALUES($1,'customer-v2',$2,'Existing customer','New',$3) RETURNING id`, [workspace.id, lead.id, user.id])).rows;
  const [followUp] = (await db.query("INSERT INTO crm.follow_ups(workspace_id,legacy_id,lead_id,assigned_agent_id,follow_up_type,due_at) VALUES($1,'follow-v2',$2,$3,'Meeting',now()) RETURNING id", [workspace.id, lead.id, user.id])).rows;
  const [activity] = (await db.query("INSERT INTO crm.follow_up_activities(follow_up_id,actor_user_id,activity_type,description,metadata) VALUES($1,$2,'Meeting','Completed outside meeting','{\"task_type\":\"Meeting\",\"task_action\":\"Meeting\",\"task_subtype\":\"Outside\",\"task_outcome\":\"Done\"}') RETURNING id", [followUp.id, user.id])).rows;
  const [pendingOutbox] = (await db.query(`INSERT INTO crm.outbox_events
    (workspace_id,event_type,aggregate_type,aggregate_id,payload,idempotency_key)
    VALUES($1,'follow_up_due','follow_up',$2,'{}'::jsonb,'fixture-follow-up-due') RETURNING id`, [workspace.id, followUp.id])).rows;
  await db.query("INSERT INTO crm.notification_definitions(event_key,event_name) VALUES('follow_up_due','Follow-up due') ON CONFLICT DO NOTHING");
  const [pendingNotification] = (await db.query(`INSERT INTO crm.notifications
    (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key)
    VALUES($1,'follow_up_due','Due','Follow-up is due','follow_up',$2,'fixture-follow-up-due') RETURNING id`, [user.id, followUp.id])).rows;

  await db.exec(load('043_followup_task_centre_v2.sql'));
  await db.exec(load('043_followup_task_centre_v2.sql'));

  const migratedLead = (await db.query('SELECT lead_temperature,lead_temperature_rank,updated_at FROM crm.leads WHERE id=$1', [lead.id])).rows[0];
  assert.equal(migratedLead.lead_temperature, null);
  assert.equal(migratedLead.lead_temperature_rank, null);
  assert.equal(migratedLead.updated_at.toISOString(), lead.updated_at.toISOString());

  for (const temperature of ['very_cold', 'cold', 'moderate', 'hot', 'very_hot']) {
    await db.query('UPDATE crm.leads SET lead_temperature=$1 WHERE id=$2', [temperature, lead.id]);
  }
  assert.equal((await db.query('SELECT lead_temperature_rank FROM crm.leads WHERE id=$1', [lead.id])).rows[0].lead_temperature_rank, 5);
  await assert.rejects(
    db.query("UPDATE crm.leads SET lead_temperature='boiling' WHERE id=$1", [lead.id]),
    /leads_lead_temperature_check/i
  );

  await db.query(`INSERT INTO crm.lead_temperature_history
    (workspace_id,lead_id,from_temperature,to_temperature,changed_by,source_follow_up_id)
    VALUES($1,$2,'hot','very_hot',$3,$4)`, [workspace.id, lead.id, user.id, followUp.id]);
  await assert.rejects(
    db.query(`INSERT INTO crm.lead_temperature_history
      (workspace_id,lead_id,to_temperature) VALUES($1,$2,'boiling')`, [workspace.id, lead.id]),
    /lead_temperature_history_to_check/i
  );

  const sha256 = 'a'.repeat(64);
  const [evidence] = (await db.query(`INSERT INTO crm.follow_up_evidence
    (workspace_id,follow_up_id,uploaded_by,storage_key,original_file_name,mime_type,byte_size,sha256,state,expires_at)
    VALUES($1,$2,$3,'fixture.webp','outside.webp','image/webp',128,$4,'staged',now() + interval '1 hour')
    RETURNING id`, [workspace.id, followUp.id, user.id, sha256])).rows;

  await assert.rejects(
    db.query(`INSERT INTO crm.follow_up_evidence
      (workspace_id,follow_up_id,uploaded_by,storage_key,original_file_name,mime_type,byte_size,sha256,state,expires_at)
      VALUES($1,$2,$3,'invalid.exe','invalid.exe','application/octet-stream',1,$4,'staged',now() + interval '1 hour')`, [workspace.id, followUp.id, user.id, sha256]),
    /follow_up_evidence_mime_type_check/i
  );
  await assert.rejects(
    db.query("UPDATE crm.follow_up_evidence SET state='attached' WHERE id=$1", [evidence.id]),
    /follow_up_evidence_lifecycle_check/i
  );

  await db.query(`UPDATE crm.follow_up_evidence
    SET state='attached',follow_up_activity_id=$1,attached_at=now(),expires_at=NULL
    WHERE id=$2`, [activity.id, evidence.id]);
  assert.equal((await db.query('SELECT state FROM crm.follow_up_evidence WHERE id=$1', [evidence.id])).rows[0].state, 'attached');

  const indexes = (await db.query("SELECT indexname FROM pg_indexes WHERE schemaname='crm'")).rows.map(row => row.indexname);
  for (const expected of [
    'idx_lead_temperature_history_lead_created',
    'idx_leads_temperature_priority',
    'idx_follow_up_evidence_follow_up_created',
    'idx_follow_up_evidence_activity',
    'idx_follow_up_evidence_staged_expiry',
    'idx_follow_up_activities_task_history'
  ]) assert.ok(indexes.includes(expected), `${expected} should exist`);

  const transition = (await db.query(`SELECT crm.transition_opportunity(
    $1,$2,$3,'Closed Won','Client confirmed the booking.','{"tags":["Follow-up"]}'::jsonb,'lead'
  ) AS changed`, [workspace.id, lead.id, user.id])).rows[0];
  assert.equal(transition.changed, true);

  const terminalLead = (await db.query(`SELECT ls.name AS status,l.lifecycle_version,l.next_follow_up_at,l.metadata
    FROM crm.leads l LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id WHERE l.id=$1`, [lead.id])).rows[0];
  assert.equal(terminalLead.status, 'Closed Won');
  assert.equal(terminalLead.lifecycle_version, 1);
  assert.equal(terminalLead.next_follow_up_at, null);
  assert.equal(terminalLead.metadata.closure_reason, 'Client confirmed the booking.');
  assert.ok(terminalLead.metadata.closed_at);
  assert.equal(terminalLead.metadata.lifecycle_changed_by, user.id);
  assert.deepEqual(terminalLead.metadata.tags, ['Closed Won']);

  const terminalCustomer = (await db.query(`SELECT customer_status,lifecycle_version,metadata
    FROM crm.customers WHERE id=$1`, [customer.id])).rows[0];
  assert.equal(terminalCustomer.customer_status, 'Closed Won');
  assert.equal(terminalCustomer.lifecycle_version, 1, 'Closed Won compatibility triggers must not double-increment the customer lifecycle');
  assert.equal(terminalCustomer.metadata.closure_reason, 'Client confirmed the booking.');
  assert.ok(terminalCustomer.metadata.closed_at);
  assert.equal(terminalCustomer.metadata.lifecycle_changed_by, user.id);
  assert.deepEqual(terminalCustomer.metadata.tags, ['Closed Won']);

  const terminalFollowUp = (await db.query(`SELECT status,cancelled_by_closure,metadata
    FROM crm.follow_ups WHERE id=$1`, [followUp.id])).rows[0];
  assert.equal(terminalFollowUp.status, 'Cancelled');
  assert.equal(terminalFollowUp.cancelled_by_closure, true);
  assert.equal(terminalFollowUp.metadata.cancellation_reason, 'Opportunity Closed Won');
  assert.equal((await db.query(`SELECT count(*)::integer AS count FROM crm.follow_up_status_history
    WHERE follow_up_id=$1 AND from_status='Pending' AND to_status='Cancelled'`, [followUp.id])).rows[0].count, 1);
  assert.equal((await db.query(`SELECT count(*)::integer AS count FROM crm.follow_up_activities
    WHERE follow_up_id=$1 AND activity_type='Follow-up cancelled' AND description='Opportunity Closed Won'`, [followUp.id])).rows[0].count, 1);
  assert.equal((await db.query('SELECT cancelled_at IS NOT NULL AS cancelled FROM crm.outbox_events WHERE id=$1', [pendingOutbox.id])).rows[0].cancelled, true);
  const terminalNotification = (await db.query('SELECT is_read,read_at IS NOT NULL AS has_read_at FROM crm.notifications WHERE id=$1', [pendingNotification.id])).rows[0];
  assert.equal(terminalNotification.is_read, true);
  assert.equal(terminalNotification.has_read_at, true);

  const customerHistory = (await db.query(`SELECT from_status,to_status FROM crm.customer_status_history
    WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 1`, [customer.id])).rows[0];
  assert.deepEqual(customerHistory, { from_status: 'New', to_status: 'Closed Won' });
  const audit = (await db.query(`SELECT action,after_data FROM crm.audit_events
    WHERE entity_id=$1 AND action='opportunity_closed_won' ORDER BY created_at DESC LIMIT 1`, [lead.id])).rows[0];
  assert.equal(audit.action, 'opportunity_closed_won');
  assert.deepEqual(audit.after_data, {
    status: 'Closed Won', reason: 'Client confirmed the booking.', version: 1
  });

  const duplicateTransition = (await db.query(`SELECT crm.transition_opportunity(
    $1,$2,$3,'Closed Won','Duplicate close','{}'::jsonb,'lead'
  ) AS changed`, [workspace.id, lead.id, user.id])).rows[0];
  assert.equal(duplicateTransition.changed, false);
  assert.equal((await db.query('SELECT lifecycle_version FROM crm.leads WHERE id=$1', [lead.id])).rows[0].lifecycle_version, 1);
  assert.equal((await db.query('SELECT lifecycle_version FROM crm.customers WHERE id=$1', [customer.id])).rows[0].lifecycle_version, 1);
});
