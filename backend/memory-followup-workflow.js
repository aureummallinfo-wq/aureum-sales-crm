const crypto = require('node:crypto');
const dates = require('../frontend/features/follow-ups/utils/followup-overdue-utils');
const { notePlan, activitySummary, uniqueFollowUps } = require('./followup-workflow');
const statusTags = require('../frontend/shared/crm-status-tags');
const { TASK_METADATA_KEYS, NEXT_TASK_METADATA_KEYS, taskContext, assertManagerRemarksAccess, activityTypeForTask, metadataForTask, replaceTaskMetadata } = require('./followup-task-contract');
const messageFormat = require('../frontend/shared/followup-message-format');

function createMemoryFollowUpWorkflow({ leads, customers, followUps, users, notifications, customerNotes, addLeadActivity, addCustomerActivity, addFollowUpActivity, canViewFollowUp }) {
  function touch(leadId, customerId, userId, type, description) {
    const customer = customers.find(item => item.id === customerId || (leadId && item.lead_id === leadId));
    const lead = leads.find(item => item.id === (leadId || customer?.lead_id));
    const summary = activitySummary(type, description, users.find(item => item.id === userId) || { id: userId });
    for (const record of [lead, customer].filter(Boolean)) Object.assign(record, summary, { updated_at: summary.last_activity_at });
  }

  function refresh(leadId, customerId) {
    const customer = customers.find(item => item.id === customerId || (leadId && item.lead_id === leadId));
    const lead = leads.find(item => item.id === (leadId || customer?.lead_id));
    const items = followUps.filter(item => ((customer && item.customer_id === customer.id) || (lead && item.lead_id === lead.id)) && !['Completed','Cancelled','Missed'].includes(item.status));
    items.sort((a,b) => dates.toInstant(a.due_date,a.due_time)-dates.toInstant(b.due_date,b.due_time));
    const next = items[0] ? `${items[0].due_date}T${items[0].due_time}:00+05:00` : null;
    for (const record of [lead,customer].filter(Boolean)) record.next_follow_up_at = next;
  }

  function clearNotifications(ids) {
    for (const list of notifications.values()) for (const item of list) if (ids.includes(item.related_entity_id) && ['follow_up_due', 'follow_up_overdue'].includes(item.event_type)) item.is_read = true;
  }

  function schedule(user, customer, input) {
    if (statusTags.isTerminal(customer.customer_status, customer.tags)) throw new Error('Closed opportunity cannot have active follow-ups');
    const task = taskContext(input);
    assertManagerRemarksAccess(task, user);
    const requestedNote = input.notes ?? input.note;
    const normalizedNote = requestedNote === undefined ? undefined : messageFormat.normalizeTaskNote(task, requestedNote);
    const related = followUps.filter(item => (item.customer_id === customer.id || (!item.customer_id && item.lead_id === customer.lead_id)) && canViewFollowUp(user,item));
    let item = uniqueFollowUps(related)[0];
    const created = !item;
    const now = new Date().toISOString();
    if (!item) {
      item = { id: followUps.some(f=>f.customer_id===customer.id && f.cancelled_by_closure) ? `followup_${crypto.randomUUID()}` : `followup_customer_${customer.id}`, customer_id: customer.id, lead_id: customer.lead_id,
        assigned_agent_id: customer.assigned_agent_id, assigned_agent: customer.assigned_agent, assigned_team_id: customer.assigned_team_id,
        customer_name: customer.full_name, customer_phone: customer.phone, created_by: user.id, created_at: now, status: 'Pending' };
      followUps.unshift(item);
    } else {
      item.reschedule_history = [...(item.reschedule_history || []), { fromDate:item.due_date, fromTime:item.due_time,
        toDate:input.due_date, toTime:input.due_time, reason:'Schedule updated.', changedBy:user.id, createdAt:now }];
      item.status = 'Rescheduled'; item.completed_at = null;
      item.customer_id = customer.id; item.lead_id = customer.lead_id;
    }
    Object.assign(item, { due_date:input.due_date, due_time:input.due_time, follow_up_type:task.next_task_type || item.follow_up_type || 'Follow-ups',
      priority:input.priority || item.priority || 'Medium', notes:normalizedNote ?? item.notes ?? '', updated_at:now });
    if (task.task_type) TASK_METADATA_KEYS.forEach(key => { delete item[key]; });
    if (task.next_task_type) NEXT_TASK_METADATA_KEYS.forEach(key => { delete item[key]; });
    Object.assign(item, metadataForTask(task));
    item.metadata = replaceTaskMetadata(item.metadata, task);
    if (input.followup_tag) { item.followup_tag = input.followup_tag; item.followup_tags = input.followup_tags || [input.followup_tag]; }
    for (const duplicate of related) if (duplicate !== item && !['Completed','Cancelled'].includes(duplicate.status)) {
      duplicate.status = 'Cancelled'; duplicate.consolidated_into = item.id;
      addFollowUpActivity(duplicate,user.id,'Follow-up combined','Combined into the customer follow-up.');
    }
    addFollowUpActivity(item,user.id,'Follow-up scheduled',item.notes || `Next contact: ${item.due_date} at ${item.due_time}.`,metadataForTask(task));
    refresh(customer.lead_id,customer.id);
    clearNotifications(related.map(record => record.id));
    return { item, created };
  }

  function saveNote(user, { leadId, customerId, followUpId, note, input = {} }) {
    let plan = notePlan(input);
    note = messageFormat.normalizeTaskNote(plan, note);
    const terminalCommand = Boolean(plan.terminal_status);
    assertManagerRemarksAccess(plan, user);
    const taskMetadata = metadataForTask(plan);
    const customer = customers.find(item => item.id === customerId || (leadId && item.lead_id === leadId));
    const lead = leads.find(item => item.id === (leadId || customer?.lead_id));
    const terminalTarget = terminalCommand ? followUps.find(item => item.id === followUpId) : null;
    if (plan.terminal_status) {
      const canonicalStatus = plan.terminal_status === 'Closed Lost' ? 'Not Interested' : plan.terminal_status;
      for (const record of [lead, customer].filter(Boolean)) {
        if (record === lead) record.status = canonicalStatus;
        else record.customer_status = canonicalStatus;
        record.lifecycle_version = Math.max(Number(record.lifecycle_version || 0), 1);
        record.next_follow_up_at = null;
        record.tags = statusTags.withStatus(record.tags, [canonicalStatus]);
      }
      for (const item of followUps.filter(item => !['Completed','Cancelled'].includes(item.status)
        && ((customer && item.customer_id === customer.id) || (lead && item.lead_id === lead.id)))) {
        const previous = item.status;
        item.status = 'Cancelled';
        item.cancelled_by_closure = true;
        item.metadata = { ...(item.metadata || {}), cancellation_reason: `Opportunity ${canonicalStatus}`, cancelled_at: new Date().toISOString() };
        addFollowUpActivity(item, user.id, 'Follow-up cancelled', `Opportunity ${canonicalStatus}`);
        item.previous_status = previous;
      }
      plan = { ...plan, tag: undefined, tags: [], schedule: null };
    }
    if (!plan.terminal_status && statusTags.isTerminal(lead?.status || customer?.customer_status, lead?.tags || customer?.tags)) {
      if(input.next_followup_days && input.next_followup_days!=='none') throw new Error('Reactivate this opportunity before scheduling a follow-up.');
      plan={...plan,schedule:null};
    }
    const related = followUps.filter(item => !item.cancelled_by_closure && ((customer && item.customer_id === customer.id) || (lead && item.lead_id === lead.id)) && canViewFollowUp(user,item));
    const noteOnly = Boolean(followUpId && !plan.contacted && !plan.schedule);
    const candidates = related.filter(item => (!followUpId || item.id === followUpId) && (noteOnly || !['Completed','Cancelled'].includes(item.status) || (plan.contacted && plan.schedule && !item.consolidated_into)) && (noteOnly || plan.contacted || (plan.schedule && dates.isFollowUpOverdue(item))));
    candidates.sort((a,b) => { const closed=item=>['Completed','Cancelled'].includes(item.status); if(closed(a)!==closed(b))return closed(a)?1:-1; return closed(a) ? String(b.updated_at||'').localeCompare(a.updated_at||'') : dates.toInstant(a.due_date,a.due_time)-dates.toInstant(b.due_date,b.due_time); });
    let target = terminalCommand ? terminalTarget : candidates[0];
    if (plan.contacted && followUpId && !target && !terminalCommand) throw new Error('This follow-up is closed.');
    const entry = { id: crypto.randomUUID(), note, user_id:user.id, user_name:user.full_name, created_at:new Date().toISOString(), ...taskMetadata };
    if (target) {
      if (terminalCommand) {
        target.notes=note;
      } else if (plan.schedule) {
        target.reschedule_history = [...(target.reschedule_history || []), { fromDate:target.due_date,fromTime:target.due_time,toDate:plan.schedule.due_date,toTime:plan.schedule.due_time,reason:'Next contact scheduled after a note.',changedBy:user.id,createdAt:entry.created_at }];
        target.rescheduled_from_date=target.due_date;target.rescheduled_from_time=target.due_time;
        target.due_date=plan.schedule.due_date;target.due_time=plan.schedule.due_time;
        target.follow_up_type=plan.next_task_type || target.follow_up_type || 'Follow-ups';
        target.status='Rescheduled';target.completed_at=null;target.snoozed_until=plan.schedule.due_at;
      } else if (plan.contacted) { target.status='Completed';target.completed_at=entry.created_at; }
      target.notes=note;
      if (plan.task_type) TASK_METADATA_KEYS.forEach(key => { delete target[key]; });
      if (plan.next_task_type) NEXT_TASK_METADATA_KEYS.forEach(key => { delete target[key]; });
      Object.assign(target,taskMetadata);
      target.metadata=replaceTaskMetadata(target.metadata, plan);
    } else if (plan.contacted && plan.schedule) {
      target = { id:`followup_${crypto.randomUUID()}`, customer_id:customer?.id,lead_id:lead?.id,customer_name:customer?.full_name || lead?.full_name,customer_phone:customer?.phone || lead?.phone,assigned_agent_id:customer?.assigned_agent_id || lead?.assigned_agent_id || user.id,assigned_agent:customer?.assigned_agent || lead?.assigned_agent || user.full_name,assigned_team_id:customer?.assigned_team_id || lead?.assigned_team_id || user.team_id,created_by:user.id,follow_up_type:plan.next_task_type || 'Follow-ups',due_date:plan.schedule.due_date,due_time:plan.schedule.due_time,status:'Rescheduled',priority:'Medium',notes:note,created_at:entry.created_at,metadata:{...taskMetadata},...taskMetadata };
      followUps.unshift(target);
    }
    if (!plan.contacted && plan.schedule && target) delete target.outcome;
    if (plan.tag) {
      for (const record of [lead, customer, target].filter(Boolean)) {
        record.followup_tag = plan.tag;
        record.followup_tags = plan.tags;
        if (record !== target) record.tags = statusTags.withStatus(record.tags, plan.tags);
      }
    }
    if (plan.contacted) {
      for (const record of [lead,customer].filter(Boolean)) record.last_contacted_at=entry.created_at;
      if (target) { target.outcome=terminalCommand ? plan.terminal_status : 'Contacted';target.contacted_at=entry.created_at; }
    }
    if (plan.temperature && lead) {
      lead.lead_temperature = plan.temperature;
      if (customer) customer.lead_temperature = plan.temperature;
      if (target) target.lead_temperature = plan.temperature;
    }
    if (target && !terminalCommand && (plan.contacted || plan.schedule)) {
      for (const item of related) if (item !== target && !['Completed','Cancelled'].includes(item.status)) {
        item.status='Cancelled';item.consolidated_into=target?.id;item.consolidation_reason='Combined into the customer follow-up.';
        addFollowUpActivity(item,user.id,'Follow-up combined',item.consolidation_reason);
      }
    }
    if (customer && (customerId || followUpId)) customerNotes.set(customer.id,[entry,...(customerNotes.get(customer.id)||[])]);
    const type=activityTypeForTask(plan,plan.contacted);
    if (target) { target.updated_at=entry.created_at;Object.assign(target,activitySummary(type,note,user));addFollowUpActivity(target,user.id,type,note,taskMetadata); }
    else { if (lead) addLeadActivity(lead.id,user.id,type,note); if (customer) addCustomerActivity(customer.id,user.id,type,note); }
    touch(lead?.id,customer?.id,user.id,type,note);
    if (plan.contacted || plan.schedule) clearNotifications(target ? [target.id,...related.filter(item=>item.consolidated_into===target.id).map(item=>item.id)] : []);
    refresh(lead?.id,customer?.id);
    return { entry, target };
  }
  return { touch, refresh, saveNote, clearNotifications, schedule };
}

module.exports = { createMemoryFollowUpWorkflow };
