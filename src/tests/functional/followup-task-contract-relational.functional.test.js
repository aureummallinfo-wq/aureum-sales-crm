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
  await db.exec(migration('016_closed_won_followup_lifecycle.sql'));
  await db.exec(migration('040_merge_closed_lost_into_not_interested.sql'));
  await db.exec(migration('043_followup_task_centre_v2.sql'));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const repository = createNeonRepository(sql);
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name,legacy_id) VALUES ('Task contract','task-contract') RETURNING id");
  await sql.query(`INSERT INTO crm.lead_statuses (workspace_id,legacy_id,name,slug) VALUES
    ($1,'new','New','new'),($1,'contacted','Contacted','contacted'),
    ($1,'not_interested','Not Interested','not-interested'),($1,'closed_won','Closed Won','closed-won')`, [workspace.id]);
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
  assert.equal(general.task_type, 'Meeting');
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
  const ignoredTags = await repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Customer contacted.' },
    next: { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Schedule this.', due_date: '2099-10-23', due_time: '15:30', followup_tags: ['Invalid'] }
  });
  assert.equal(ignoredTags.next_task_type, 'Message');
  assert.equal((ignoredTags.followup_tags || []).includes('Invalid'), false);
  const beforeRejectedNext = await repository.getFollowUp(workspace.id, created.id);
  await assert.rejects(repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'This must also roll back.' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not interested', notes: 'Do not schedule this.', due_date: '2099-10-24', due_time: '16:30', followup_tags: ['Follow-up'] }
  }), /cannot be scheduled as a future task/i);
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
  assert.deepEqual(compound.followup_tags, ['Contacted']);
  const taggedLead = await repository.getLead(workspace.id, 'lead');
  const taggedCustomer = await repository.getCustomer(workspace.id, 'customer');
  assert.deepEqual(taggedLead.tags, ['Contacted']);
  assert.deepEqual(taggedCustomer.tags, ['Contacted']);
  assert.equal(taggedLead.status, 'Contacted', 'first successful Task Centre save must stop at Contacted');
  assert.equal(taggedCustomer.customer_status, 'Contacted');
  assert.equal(taggedLead.task_channel, undefined, 'Message to Call must clear stale lead task_channel');
  assert.equal(taggedCustomer.task_channel, undefined, 'Message to Call must clear stale customer task_channel');
  assert.equal(taggedLead.next_task_channel, 'SMS');
  assert.equal(taggedCustomer.next_task_channel, 'SMS');
  assert.equal(taggedLead.next_task_notes, 'SMS was delivered to the customer.\nSales Remarks: Saved next reminder.');
  assert.equal(taggedCustomer.next_task_notes, 'SMS was delivered to the customer.\nSales Remarks: Saved next reminder.');

  await sql.query(`INSERT INTO crm.notification_definitions (event_key,event_name) VALUES
    ('follow_up_due','Follow-up due'),('follow_up_overdue','Follow-up overdue')
    ON CONFLICT (event_key) DO NOTHING`);
  const [lifecycleLead] = await sql.query(`INSERT INTO crm.leads
    (workspace_id,legacy_id,full_name,status_id,assigned_agent_id,assigned_team_id)
    VALUES ($1,'lifecycle-contacted-lead','Lifecycle Contacted',
      (SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New' LIMIT 1),$2,$3)
    RETURNING id`, [workspace.id, user.id, team.id]);
  const [lifecycleCustomer] = await sql.query(`INSERT INTO crm.customers
    (workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id)
    VALUES ($1,'lifecycle-contacted-customer',$2,'Lifecycle Contacted',$3,$4)
    RETURNING id`, [workspace.id, lifecycleLead.id, user.id, team.id]);
  const [lifecycleFollowUp] = await sql.query(`INSERT INTO crm.follow_ups
    (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,status,notes,created_by)
    VALUES ($1,'lifecycle-contacted-followup',$2,$3,$4,$5,'Call',now()-interval '1 day','Pending','Overdue contact task.',$4)
    RETURNING id`, [workspace.id, lifecycleLead.id, lifecycleCustomer.id, user.id, team.id]);
  await sql.query(`INSERT INTO crm.notifications
    (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key)
    VALUES
      ($1,'follow_up_due','Follow-up due','Old due reminder.','follow_up',$2,'lifecycle-contacted-due'),
      ($1,'follow_up_overdue','Follow-up overdue','Old overdue reminder.','follow_up',$2,'lifecycle-contacted-overdue')`,
  [user.id, lifecycleFollowUp.id]);

  const contactedLifecycle = await repository.saveFollowUpTaskCentre(workspace.id, 'lifecycle-contacted-followup', actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Reached the overdue customer.' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', notes: 'Call after the customer reviews the plan.', due_date: '2099-11-01', due_time: '11:15' }
  });
  assert.equal(contactedLifecycle.id, 'lifecycle-contacted-followup', 'Task Centre must update the same follow-up row');
  assert.equal(contactedLifecycle.lifecycle_status, 'Rescheduled');
  assert.equal(contactedLifecycle.status, 'Contacted');
  const [storedContactedLifecycle] = await sql.query('SELECT status FROM crm.follow_ups WHERE id=$1', [lifecycleFollowUp.id]);
  assert.equal(storedContactedLifecycle.status, 'Rescheduled', 'Contacted is the public outcome while the future task remains rescheduled');
  assert.ok((await repository.getLead(workspace.id, 'lifecycle-contacted-lead')).last_contacted_at);
  const [contactedNotificationState] = await sql.query(`SELECT
    count(*) FILTER (WHERE NOT is_read)::integer AS unread,
    count(*) FILTER (WHERE is_read)::integer AS read
    FROM crm.notifications
    WHERE related_entity_id=$1 AND event_key IN ('follow_up_due','follow_up_overdue')`, [lifecycleFollowUp.id]);
  assert.deepEqual(contactedNotificationState, { unread: 1, read: 2 }, 'successful recovery must retire both stale reminders and publish exactly one reminder for the new commitment');
  const [activeContactedReminder] = await sql.query(`SELECT dedupe_key FROM crm.notifications
    WHERE related_entity_id=$1 AND event_key='follow_up_due' AND NOT is_read`, [lifecycleFollowUp.id]);
  assert.match(activeContactedReminder.dedupe_key, /2099-11-01:11:15$/, 'the unread reminder must belong to the new future task');
  await repository.saveFollowUpTaskCentre(workspace.id, 'lifecycle-contacted-followup', actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Recorded another conversation without moving the commitment.' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', notes: 'Keep the agreed callback.', due_date: '2099-11-01', due_time: '11:15' }
  });
  const [sameScheduleNotifications] = await sql.query(`SELECT
    count(*)::integer AS total,
    count(*) FILTER (WHERE NOT is_read)::integer AS unread
    FROM crm.notifications
    WHERE related_entity_id=$1 AND event_key IN ('follow_up_due','follow_up_overdue')`, [lifecycleFollowUp.id]);
  assert.deepEqual(sameScheduleNotifications, { total: 3, unread: 1 }, 'keeping the same commitment must reactivate exactly one unread due reminder');

  const [busyLead] = await sql.query(`INSERT INTO crm.leads
    (workspace_id,legacy_id,full_name,status_id,assigned_agent_id,assigned_team_id)
    VALUES ($1,'lifecycle-busy-lead','Lifecycle Busy',
      (SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name='New' LIMIT 1),$2,$3)
    RETURNING id`, [workspace.id, user.id, team.id]);
  const [busyCustomer] = await sql.query(`INSERT INTO crm.customers
    (workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id)
    VALUES ($1,'lifecycle-busy-customer',$2,'Lifecycle Busy',$3,$4)
    RETURNING id`, [workspace.id, busyLead.id, user.id, team.id]);
  await sql.query(`INSERT INTO crm.follow_ups
    (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,status,notes,created_by)
    VALUES ($1,'lifecycle-busy-followup',$2,$3,$4,$5,'Call',now()-interval '1 day','Pending','Overdue busy task.',$4)`,
  [workspace.id, busyLead.id, busyCustomer.id, user.id, team.id]);
  const busyLifecycle = await repository.saveFollowUpTaskCentre(workspace.id, 'lifecycle-busy-followup', actor, {
    recent: { task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy', notes: 'The customer line was busy.' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', notes: 'Try the customer again.', due_date: '2099-11-02', due_time: '12:15' }
  });
  assert.equal(busyLifecycle.id, 'lifecycle-busy-followup');
  assert.equal(busyLifecycle.lifecycle_status, 'Rescheduled');
  assert.equal(busyLifecycle.status, 'Rescheduled', 'a failed contact attempt must not be reported as Contacted');
  assert.equal((await repository.getLead(workspace.id, 'lifecycle-busy-lead')).last_contacted_at, null);

  const evidence = await repository.createFollowUpEvidence(workspace.id, created.id, actor, {
    storage_key: 'outside-meeting.png', original_file_name: 'باہر میٹنگ 📷.png', mime_type: 'image/png',
    byte_size: 8, sha256: 'a'.repeat(64)
  });
  const meeting = await repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: {
      task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside', task_outcome: 'Done',
      evidence_ids: [evidence.id], notes: 'Met the client outside the company.'
    },
    next: {
      task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later',
      notes: 'Call after the client reviews the proposal.', due_date: '2099-10-24', due_time: '16:30'
    },
    temperature: 'Very Hot'
  });
  assert.equal(meeting.lead_temperature, 'very_hot');
  const temperatureLead = await repository.getLead(workspace.id, 'lead');
  assert.equal(temperatureLead.lead_temperature, 'very_hot');
  assert.equal(temperatureLead.status, 'Contacted', 'scheduling Next must not overwrite Contacted with Follow-up');
  const meetingHistory = await repository.listFollowUpActivities(workspace.id, created.id);
  const outsideHistory = meetingHistory.find(item => item.metadata?.task_subtype === 'Outside');
  assert.deepEqual(outsideHistory.metadata.evidence_ids, [evidence.id]);
  assert.equal(outsideHistory.evidence[0].id, evidence.id);
  assert.equal(outsideHistory.evidence[0].file_name, 'باہر میٹنگ 📷.png');
  const [attachedEvidence] = await sql.query('SELECT state,follow_up_activity_id FROM crm.follow_up_evidence WHERE id=$1', [evidence.id]);
  assert.equal(attachedEvidence.state, 'attached');
  assert.ok(attachedEvidence.follow_up_activity_id);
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
  const abandoned = await repository.createFollowUpEvidence(workspace.id, created.id, actor, {
    storage_key: 'abandoned-meeting.webp', original_file_name: 'abandoned.webp', mime_type: 'image/webp',
    byte_size: 12, sha256: 'b'.repeat(64)
  });
  await assert.rejects(repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: {
      task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Video Meeting', task_outcome: 'Attempt',
      evidence_ids: [abandoned.id], notes: 'This invalid save must roll back.'
    },
    next: { task_type: 'Call', notes: 'Invalid past schedule.', due_date: '2000-01-01', due_time: '10:00' }
  }), /later than the current Pakistan time/i);
  const [stillStaged] = await sql.query('SELECT state,follow_up_activity_id FROM crm.follow_up_evidence WHERE id=$1', [abandoned.id]);
  assert.equal(stillStaged.state, 'staged');
  assert.equal(stillStaged.follow_up_activity_id, null);
  await sql.query("UPDATE crm.follow_up_evidence SET expires_at=now()-interval '1 minute' WHERE id=$1", [abandoned.id]);
  const expired = await repository.claimExpiredFollowUpEvidence(workspace.id);
  assert.deepEqual(expired.map(item => item.id), [abandoned.id]);
  await repository.purgeDeletedFollowUpEvidence(workspace.id, [abandoned.id]);
  assert.equal((await sql.query('SELECT id FROM crm.follow_up_evidence WHERE id=$1', [abandoned.id])).length, 0);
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
  const [wonLeadRow] = await sql.query("INSERT INTO crm.leads (workspace_id,legacy_id,full_name,assigned_agent_id,assigned_team_id) VALUES ($1,'won-lead','Won Customer',$2,$3) RETURNING id", [workspace.id, user.id, team.id]);
  await sql.query("INSERT INTO crm.customers (workspace_id,legacy_id,lead_id,full_name,assigned_agent_id,assigned_team_id) VALUES ($1,'won-customer',$2,'Won Customer',$3,$4)", [workspace.id, wonLeadRow.id, user.id, team.id]);
  const wonFollowUp = await repository.createFollowUp(workspace.id, actor, {
    customer_id: 'won-customer', due_date: '2099-10-26', due_time: '11:00', task_type: 'Call', notes: 'Open opportunity.'
  });
  const won = await repository.saveFollowUpTaskCentre(workspace.id, wonFollowUp.id, actor, {
    recent: { task_type: 'Closed Won', task_outcome: 'Won', notes: 'Client confirmed the booking.' },
    next: null, temperature: 'Hot'
  });
  assert.equal(won.lifecycle_status, 'Cancelled');
  const wonLead = await repository.getLead(workspace.id, 'won-lead');
  const wonCustomer = await repository.getCustomer(workspace.id, 'won-customer');
  assert.equal(wonLead.status, 'Closed Won');
  assert.equal(wonCustomer.customer_status, 'Closed Won');
  assert.equal(wonLead.lifecycle_version, 1);
  assert.equal(wonCustomer.lifecycle_version, 1, 'Closed Won compatibility triggers must not double-increment the customer lifecycle');
  assert.equal(wonLead.closure_reason, 'Client confirmed the booking.');
  assert.equal(wonCustomer.closure_reason, 'Client confirmed the booking.');
  assert.ok(wonLead.closed_at);
  assert.ok(wonCustomer.closed_at);
  assert.deepEqual(wonLead.tags, ['Closed Won']);
  assert.equal(wonLead.lead_temperature, 'hot');
  const [wonFollowUpRow] = await sql.query(`SELECT id,status,cancelled_by_closure,metadata
    FROM crm.follow_ups WHERE workspace_id=$1 AND legacy_id=$2`, [workspace.id, wonFollowUp.id]);
  assert.equal(wonFollowUpRow.status, 'Cancelled');
  assert.equal(wonFollowUpRow.cancelled_by_closure, true);
  assert.equal(wonFollowUpRow.metadata.cancellation_reason, 'Opportunity Closed Won');
  const [wonCancellationHistory] = await sql.query(`SELECT count(*)::integer AS count
    FROM crm.follow_up_status_history
    WHERE follow_up_id=$1 AND from_status='Pending' AND to_status='Cancelled'`, [wonFollowUpRow.id]);
  assert.equal(wonCancellationHistory.count, 1);
  const [wonCancellationActivity] = await sql.query(`SELECT count(*)::integer AS count
    FROM crm.follow_up_activities
    WHERE follow_up_id=$1 AND activity_type='Follow-up cancelled' AND description='Opportunity Closed Won'`, [wonFollowUpRow.id]);
  assert.equal(wonCancellationActivity.count, 1);
  const [wonActiveFollowUps] = await sql.query(`SELECT count(*)::integer AS count FROM crm.follow_ups
    WHERE workspace_id=$1 AND (lead_id=$2 OR customer_id IN (
      SELECT id FROM crm.customers WHERE workspace_id=$1 AND lead_id=$2
    )) AND deleted_at IS NULL AND status NOT IN ('Completed','Cancelled')`, [workspace.id, wonLeadRow.id]);
  assert.equal(wonActiveFollowUps.count, 0);
  const [wonCustomerHistory] = await sql.query(`SELECT from_status,to_status
    FROM crm.customer_status_history WHERE customer_id=(
      SELECT id FROM crm.customers WHERE workspace_id=$1 AND legacy_id='won-customer'
    ) ORDER BY created_at DESC LIMIT 1`, [workspace.id]);
  assert.deepEqual(wonCustomerHistory, { from_status: 'Contacted', to_status: 'Closed Won' });
  const [wonAudit] = await sql.query(`SELECT action,after_data FROM crm.audit_events
    WHERE entity_type='lead' AND entity_id=$1 AND action='opportunity_closed_won'
    ORDER BY created_at DESC LIMIT 1`, [wonLeadRow.id]);
  assert.equal(wonAudit.action, 'opportunity_closed_won');
  assert.deepEqual(wonAudit.after_data, {
    status: 'Closed Won', reason: 'Client confirmed the booking.', version: 1
  });
  const terminal = await repository.saveFollowUpTaskCentre(workspace.id, created.id, actor, {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Customer answered the final call.' },
    next: null,
    terminal_disposition: {
      task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Not Interested Client',
      task_outcome: 'Not Interested', notes: '  Client selected another project.\r\n  Sales Remarks: Preserve this salesperson remark.  '
    }
  });
  assert.equal(terminal.lifecycle_status, 'Cancelled');
  assert.equal(terminal.next_task_type, undefined);
  const closedLead = await repository.getLead(workspace.id, 'lead');
  const closedCustomer = await repository.getCustomer(workspace.id, 'customer');
  assert.equal(closedLead.lead_temperature, 'very_hot', 'terminal save must preserve an omitted temperature');
  const terminalHistory = await repository.listFollowUpActivities(workspace.id, created.id);
  const dispositionHistory = terminalHistory.find(item => item.metadata?.task_subtype === 'Not Interested Client');
  assert.equal(dispositionHistory.description, 'Client selected another project.\nSales Remarks: Preserve this salesperson remark.');
  assert.equal(dispositionHistory.metadata.notes, dispositionHistory.description);
  assert.equal(dispositionHistory.metadata.task_action, 'Arrange Meeting');
  assert.doesNotMatch(JSON.stringify(dispositionHistory), /Closed Lost/);
  for (const record of [closedLead, closedCustomer]) {
    assert.equal(record.next_task_type, undefined);
    assert.equal(record.next_task_subtype, undefined);
    assert.equal(record.next_task_channel, undefined);
    assert.equal(record.next_task_outcome, undefined);
    assert.equal(record.next_task_notes, undefined);
    assert.equal(record.terminal_status, 'Not Interested');
  }
});
