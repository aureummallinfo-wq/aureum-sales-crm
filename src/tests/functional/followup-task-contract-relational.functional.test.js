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
  await sql.query("INSERT INTO crm.lead_statuses (workspace_id,legacy_id,name,slug) VALUES ($1,'closed_lost','Closed Lost','closed-lost')", [workspace.id]);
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
  assert.equal(created.task_outcome, 'Sent');
  assert.equal(created.next_task_type, 'Message');
  assert.equal(created.next_task_subtype, 'Email');
  assert.equal(created.next_task_channel, 'Email');
  assert.equal(created.next_task_outcome, 'Sent');
  assert.equal(created.notes, 'Email was sent to the customer.\nSales Remarks: Requested a callback.');

  await sql.query("UPDATE crm.follow_ups SET follow_up_type='Email', metadata=metadata-'next_task_type'-'next_task_subtype'-'next_task_channel'-'next_task_outcome' WHERE workspace_id=$1 AND legacy_id=$2", [workspace.id, created.id]);
  const recoveredLegacy = await repository.getFollowUp(workspace.id, created.id);
  assert.equal(recoveredLegacy.follow_up_type, 'Message');
  assert.equal(recoveredLegacy.next_task_type, 'Message');
  assert.equal(recoveredLegacy.next_task_subtype, 'Email');
  assert.equal(recoveredLegacy.next_task_channel, 'Email');
  assert.equal(recoveredLegacy.next_task_outcome, 'Sent');

  const recent = await repository.updateFollowUp(workspace.id, created.id, actor, {
    notes: 'Customer answered and remains interested.',
    task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Interested', follow_up_type: 'Call'
  });
  assert.equal(recent.follow_up_type, 'Message', 'editing Recent Task must preserve the pending reminder type');
  assert.equal(recent.task_type, 'Call');
  assert.equal(recent.task_subtype, 'Answered');
  assert.equal(recent.task_outcome, 'Interested');
  assert.equal(recent.task_channel, undefined, 'changing Message to Call must clear the stale channel');
  assert.equal(recent.next_task_channel, 'Email', 'editing Recent Task must preserve the pending Email channel');
  assert.equal(recent.next_task_outcome, 'Sent');

  await sql.query("UPDATE crm.follow_ups SET metadata=metadata-'next_task_type'-'next_task_subtype'-'next_task_channel'-'next_task_outcome' WHERE workspace_id=$1 AND legacy_id=$2", [workspace.id, created.id]);
  const recoveredAfterOldRecentEdit = await repository.getFollowUp(workspace.id, created.id);
  assert.equal(recoveredAfterOldRecentEdit.task_type, 'Call');
  assert.equal(recoveredAfterOldRecentEdit.next_task_type, 'Message');
  assert.equal(recoveredAfterOldRecentEdit.next_task_channel, 'Email');

  const general = await repository.updateFollowUp(workspace.id, created.id, actor, {
    notes: 'Continue the customer conversation.', task_type: 'Follow-ups', follow_up_type: 'General Follow-up'
  });
  assert.equal(general.task_type, 'Follow-ups');
  assert.equal(general.task_subtype, undefined);
  assert.equal(general.task_outcome, undefined);
  assert.equal(general.task_channel, undefined);
  assert.equal(general.next_task_channel, 'Email');
  assert.equal(general.next_task_outcome, 'Sent');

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
  const beforeRejectedNext = await repository.getFollowUp(workspace.id, created.id);
  await assert.rejects(repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'This must roll back.' },
    next: { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Do not schedule this.', due_date: '2099-10-23', due_time: '15:30', followup_tags: ['Invalid'] }
  }), /terminal status/i);
  const afterRejectedNext = await repository.getFollowUp(workspace.id, created.id);
  assert.equal(afterRejectedNext.task_type, beforeRejectedNext.task_type);
  assert.equal(afterRejectedNext.next_task_type, beforeRejectedNext.next_task_type);
  assert.equal(afterRejectedNext.due_date, beforeRejectedNext.due_date);
  assert.equal(afterRejectedNext.due_time, beforeRejectedNext.due_time);
  assert.equal(afterRejectedNext.notes, beforeRejectedNext.notes);
  await assert.rejects(repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'This must also roll back.' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not interested', notes: 'Do not schedule this.', due_date: '2099-10-24', due_time: '16:30', followup_tags: ['Follow-up'] }
  }), /cannot be scheduled as a Next Pending Task/i);
  const afterRejectedOutcome = await repository.getFollowUp(workspace.id, created.id);
  assert.equal(afterRejectedOutcome.task_type, beforeRejectedNext.task_type);
  assert.equal(afterRejectedOutcome.next_task_type, beforeRejectedNext.next_task_type);
  assert.equal(afterRejectedOutcome.due_date, beforeRejectedNext.due_date);
  assert.equal(afterRejectedOutcome.due_time, beforeRejectedNext.due_time);
  assert.equal(afterRejectedOutcome.notes, beforeRejectedNext.notes);
  await sql.query(`UPDATE crm.leads SET metadata=metadata || '{"task_type":"Message","task_channel":"Email","next_task_type":"Message","next_task_channel":"Email","next_task_notes":"Stale next note"}'::jsonb WHERE workspace_id=$1 AND legacy_id='lead'`, [workspace.id]);
  await sql.query(`UPDATE crm.customers SET metadata=metadata || '{"task_type":"Message","task_channel":"Email","next_task_type":"Message","next_task_channel":"Email","next_task_notes":"Stale next note"}'::jsonb WHERE workspace_id=$1 AND legacy_id='customer'`, [workspace.id]);
  await sql.query('UPDATE crm.follow_ups SET lead_id=NULL WHERE workspace_id=$1 AND legacy_id=$2', [workspace.id, created.id]);
  const compound = await repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Customer answered the call.' },
    next: { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Delivered', notes: 'Saved next reminder.', due_date: '2099-10-23', due_time: '15:30', followup_tags: ['Qualified'] }
  });
  assert.equal(compound.next_task_channel, 'SMS');
  assert.equal(compound.next_task_notes, 'SMS was delivered to the customer.\nSales Remarks: Saved next reminder.');
  assert.deepEqual(compound.followup_tags, ['Qualified']);
  const taggedLead = await repository.getLead(workspace.id, 'lead');
  const taggedCustomer = await repository.getCustomer(workspace.id, 'customer');
  assert.deepEqual(taggedLead.tags, ['Qualified']);
  assert.deepEqual(taggedCustomer.tags, ['Qualified']);
  assert.equal(taggedLead.task_channel, undefined, 'Message to Call must clear stale lead task_channel');
  assert.equal(taggedCustomer.task_channel, undefined, 'Message to Call must clear stale customer task_channel');
  assert.equal(taggedLead.next_task_channel, 'SMS');
  assert.equal(taggedCustomer.next_task_channel, 'SMS');
  assert.equal(taggedLead.next_task_notes, 'SMS was delivered to the customer.\nSales Remarks: Saved next reminder.');
  assert.equal(taggedCustomer.next_task_notes, 'SMS was delivered to the customer.\nSales Remarks: Saved next reminder.');
  await repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Customer answered again.' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', notes: 'Call the customer again.', due_date: '2099-10-24', due_time: '16:30', followup_tags: ['Follow-up'] }
  });
  const callLead = await repository.getLead(workspace.id, 'lead');
  const callCustomer = await repository.getCustomer(workspace.id, 'customer');
  assert.equal(callLead.next_task_channel, undefined, 'Message to Call must clear stale lead next_task_channel');
  assert.equal(callCustomer.next_task_channel, undefined, 'Message to Call must clear stale customer next_task_channel');
  assert.equal(callLead.next_task_outcome, 'Asked to call later');
  assert.equal(callCustomer.next_task_outcome, 'Asked to call later');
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
  const [closedLeadRow] = await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id) VALUES ($1,'closed-lead','Closed Customer',$2,$3) RETURNING id", [workspace.id, user.id, team.id]);
  await sql.query("INSERT INTO crm.customers (workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id) VALUES ($1,'closed-customer',$2,'Closed Customer',$3,$4)", [workspace.id, closedLeadRow.id, user.id, team.id]);
  const closedFollowUp = await repository.createFollowUp(workspace.id, actor, {
    customer_id: 'closed-customer', due_date: '2099-10-25', due_time: '10:30', task_type: 'Call', notes: 'Original closed record.'
  });
  await repository.transitionFollowUp(workspace.id, closedFollowUp.id, actor, 'Completed', { completion_note: 'Completed safely.' });
  const closedBefore = await repository.getFollowUp(workspace.id, closedFollowUp.id);
  await assert.rejects(repository.saveFollowUpTaskCentre(workspace.id, closedFollowUp.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not Interested', notes: 'This terminal write must be rejected.' },
    next: null
  }), /follow-up is closed/i);
  const closedAfter = await repository.getFollowUp(workspace.id, closedFollowUp.id);
  assert.equal(closedAfter.lifecycle_status, 'Completed');
  assert.equal(closedAfter.notes, closedBefore.notes);
  assert.equal(closedAfter.task_outcome, closedBefore.task_outcome);
  const closedLeadAfter = await repository.getLead(workspace.id, 'closed-lead');
  assert.notEqual(closedLeadAfter.status, 'Not Interested');
  const terminal = await repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not Interested', notes: 'Customer confirmed they are not interested.' },
    next: null
  });
  assert.equal(terminal.lifecycle_status, 'Cancelled');
  assert.equal(terminal.next_task_type, undefined);
  const closedLead = await repository.getLead(workspace.id, 'lead');
  const closedCustomer = await repository.getCustomer(workspace.id, 'customer');
  for (const record of [closedLead, closedCustomer]) {
    assert.equal(record.next_task_type, undefined);
    assert.equal(record.next_task_subtype, undefined);
    assert.equal(record.next_task_channel, undefined);
    assert.equal(record.next_task_outcome, undefined);
    assert.equal(record.next_task_notes, undefined);
    assert.equal(record.terminal_status, 'Not Interested');
  }
});
