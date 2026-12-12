const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createNeonRepository } = require('../../../backend/db/neon-repository');

test('relational follow-up paths persist canonical task data and return activity metadata', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = name => fs.readFileSync(path.join(__dirname, '../../../db/migrations', name), 'utf8');
  await db.exec(migration('002_production_crm_schema.sql').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', ''));
  await db.exec(migration('003_workspace_settings.sql'));
  await db.exec(migration('012_opportunity_closure.sql'));
  await db.exec(migration('014_edit_saved_notes.sql'));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Task contract','task-contract') RETURNING id");
  const [team] = await sql.query("INSERT INTO crm.teams (workspace_id,legacy_id,name) VALUES ($1,'team','Team') RETURNING id", [workspace.id]);
  const [user] = await sql.query("INSERT INTO crm.users (workspace_id,legacy_id,email,full_name,password_hash,role_key,team_id) VALUES ($1,'agent','agent@example.test','Agent','test','sales_agent',$2) RETURNING id", [workspace.id, team.id]);
  const actor = { id: 'agent', role: 'sales_agent', team_id: 'team', full_name: 'Agent' };
  const [lead] = await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id) VALUES ($1,'lead','Customer',$2,$3) RETURNING id", [workspace.id, user.id, team.id]);
  await sql.query("INSERT INTO crm.customers (workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id) VALUES ($1,'customer',$2,'Customer',$3,$4)", [workspace.id, lead.id, user.id, team.id]);

  const created = await repository.createFollowUp(workspace.id, actor, {
    customer_id: 'customer', due_date: '2099-10-20', due_time: '13:30',
    task_type: 'Message', task_subtype: 'email', task_channel: 'email',
    follow_up_type: 'Email', notes: 'Email sent.\nSale Remarks: Requested a callback.'
  });
  assert.equal(created.follow_up_type, 'Message');
  assert.equal(created.task_type, 'Message');
  assert.equal(created.task_subtype, 'Email');
  assert.equal(created.task_channel, 'Email');

  const recent = await repository.updateFollowUp(workspace.id, created.id, actor, {
    notes: 'Customer answered and remains interested.',
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested', follow_up_type: 'Call'
  });
  assert.equal(recent.follow_up_type, 'Message', 'editing Recent Task must preserve the pending reminder type');
  assert.equal(recent.task_type, 'Call');
  assert.equal(recent.task_subtype, 'Answered');
  assert.equal(recent.task_outcome, 'Interested');
  assert.equal(recent.task_channel, undefined, 'changing Message to Call must clear the stale channel');

  const saved = await repository.addFollowUpNote(workspace.id, created.id, actor, 'Customer connected by phone.', {
    customer_contacted: true, next_followup_days: 'custom', next_due_date: '2099-10-21', next_due_time: '14:45',
    task_type: 'Call', task_subtype: 'connected', task_outcome: 'connected', follow_up_type: 'Call'
  });
  assert.equal(saved.follow_up_type, 'Call');
  assert.equal(saved.task_subtype, 'Connected');
  assert.equal(saved.task_outcome, 'Connected');
  const [activity] = await repository.listFollowUpActivities(workspace.id, created.id);
  assert.equal(activity.activity_type, 'Call');
  assert.equal(activity.metadata.task_type, 'Call');
  assert.equal(activity.metadata.task_outcome, 'Connected');

  const filtered = await repository.listFollowUps({ workspaceId: workspace.id, user: actor, taskType: 'Call', notify: false });
  assert.deepEqual(filtered.map(item => item.id), [created.id]);
  await assert.rejects(repository.createFollowUp(workspace.id, actor, {
    customer_id: 'customer', due_date: '2099-10-22', due_time: '15:00', task_type: 'Call',
    manager_remarks: 'Agent must not write this.'
  }), /Only managers/);

  const beforeLead = await repository.getLead(workspace.id, 'lead');
  const beforeCustomer = await repository.getCustomer(workspace.id, 'customer');
  const beforeFollowUp = await repository.getFollowUp(workspace.id, created.id);
  const [beforeNotifications] = await sql.query('SELECT count(*)::integer AS count FROM crm.notifications');
  await assert.rejects(repository.addFollowUpNote(workspace.id, created.id, actor, 'Attempted terminal manager remark.', {
    customer_contacted: true,
    next_followup_days: 'none',
    task_type: 'Meet client',
    task_subtype: 'Not Interested',
    task_outcome: 'Not Interested',
    manager_remarks: 'This protected text must fail before the opportunity closes.'
  }), /Only managers/);
  const afterLead = await repository.getLead(workspace.id, 'lead');
  const afterCustomer = await repository.getCustomer(workspace.id, 'customer');
  const afterFollowUp = await repository.getFollowUp(workspace.id, created.id);
  const [afterNotifications] = await sql.query('SELECT count(*)::integer AS count FROM crm.notifications');
  assert.equal(afterLead.status, beforeLead.status, 'rejected protected remarks must not close the lead');
  assert.equal(afterCustomer.customer_status, beforeCustomer.customer_status, 'rejected protected remarks must not close the customer');
  assert.equal(afterFollowUp.lifecycle_status, beforeFollowUp.lifecycle_status, 'rejected protected remarks must not cancel the reminder');
  assert.equal(afterNotifications.count, beforeNotifications.count, 'rejected protected remarks must not emit a notification');
});
