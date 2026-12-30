const dates = require('../frontend/features/follow-ups/utils/followup-overdue-utils');
const statusTags = require('../frontend/shared/crm-status-tags');
const { stripNewTags } = require('./lead-new-lifecycle');
const { taskContext, canonicalTemperature } = require('./followup-task-contract');

function validateFollowUpSchedule(dueDate, dueTime, now = new Date()) {
  const instant = dates.toInstant(dueDate, dueTime);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate || '') || !/^([01]\d|2[0-3]):[0-5]\d$/.test(dueTime || '') || !Number.isFinite(instant)) throw new Error('Choose a valid follow-up date and time.');
  const parts = dates.zonedNowParts(new Date(instant));
  if (`${parts.year}-${parts.month}-${parts.day}` !== dueDate) throw new Error('Choose a valid follow-up date.');
  if (instant <= now.getTime()) throw new Error('Choose a follow-up time later than the current Pakistan time.');
  return { due_date: dueDate, due_time: dueTime, due_at: new Date(instant).toISOString() };
}

function notePlan(input = {}, now = new Date()) {
  const contacted = input.customer_contacted === true || input.customer_contacted === 'true';
  const rawTemperature = String(input.temperature ?? '').trim();
  const temperature = canonicalTemperature(rawTemperature);
  if (rawTemperature && !temperature) throw new Error('Choose Very Cold, Cold, Moderate, Hot, or Very Hot.');
  const rawTags = input.followup_tags ?? input.followup_tag;
  const tags = [...new Set(stripNewTags(Array.isArray(rawTags) ? rawTags : rawTags == null || rawTags === '' ? [] : [rawTags]))];
  if (tags.some(tag => !statusTags.isValidTag(tag))) throw new Error('Choose valid CRM status tags.');
  const task = taskContext(input);
  const details = { contacted, ...task, ...(temperature ? { temperature } : {}), ...(tags.length ? { tag: tags[0], tags } : {}) };
  // A terminal outcome is a lifecycle command, not a reminder label. Never
  // validate or carry a next-contact date for a terminal selection.
  const terminalStatus = task.task_outcome === 'Not Interested' ? 'Not Interested' : terminalStatusFromTags(tags);
  if (terminalStatus) return { ...details, terminal_status: terminalStatus, schedule: null };
  const choice = String(input.next_followup_days ?? '2');
  if (choice === 'none') return { ...details, schedule: null };
  if (choice === 'today') {
    const parts = dates.zonedNowParts(now);
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    return { ...details, schedule: validateFollowUpSchedule(date, input.next_due_time, now) };
  }
  if (choice === 'custom') {
    return { ...details, schedule: validateFollowUpSchedule(input.next_due_date, input.next_due_time, now) };
  }
  if (!['1', '2', '3', '5', '7', '10'].includes(choice)) throw new Error('Choose later today, 1, 2, 3, 5, 7, or 10 days, a custom date, or no next follow-up.');
  const due = new Date(now.getTime() + Number(choice) * 86400000);
  due.setUTCSeconds(0, 0);
  const parts = dates.zonedNowParts(due);
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = input.next_due_time || `${parts.hour}:${parts.minute}`;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Choose a valid follow-up time.');
  return { ...details, schedule: { due_date: date, due_time: time, due_at: new Date(dates.toInstant(date,time)).toISOString() } };
}

function terminalStatusFromTags(tags) {
  const normalized = (Array.isArray(tags) ? tags : [])
    .map(tag => String(tag || '').trim().toLowerCase().replaceAll('_', ' '));
  if (normalized.includes('closed won')) return 'Closed Won';
  if (normalized.includes('closed lost') || normalized.includes('not interested')) return 'Not Interested';
  return null;
}

function displayStatus(item, now = new Date()) {
  if (item.outcome === 'Contacted' && ['Completed','Rescheduled'].includes(item.status) && !dates.isFollowUpOverdue(item, now)) return 'Contacted';
  return dates.getComputedFollowUpStatus(item, now);
}

// The active Follow-up list uses two display labels. Keep lifecycle and task
// outcomes unchanged so history and workflow commands retain their meaning.
function activeFollowUpStatus(item, now = new Date()) {
  const lifecycle = item?.lifecycle_status || item?.status;
  if (['Completed', 'Cancelled'].includes(lifecycle)) return lifecycle;
  const due = item?.due_at ? Date.parse(item.due_at) : dates.toInstant(item?.due_date || item?.dueDate, item?.due_time || item?.dueTime);
  return !item?.completed_at && Number.isFinite(due) && due <= now.getTime() ? 'Overdue' : 'Contacted';
}

function activitySummary(type, description, actor, now = new Date()) {
  return { last_activity_at: now.toISOString(), last_activity_type: type, last_activity_description: description, last_activity_by: actor.full_name || actor.id, last_activity_user_id: actor.id };
}

function uniqueFollowUps(items) {
  const groups = new Map();
  const scopeKey = (item, id) => `${item.workspace_id || ''}:${id}`;
  const leadCustomers = new Map(items.filter(item=>item.lead_id && item.customer_id).map(item=>[scopeKey(item,item.lead_id),item.customer_id]));
  for (const item of items) {
    if (item.cancelled_by_closure || item.metadata?.cancelled_by_closure || item.consolidated_into || item.metadata?.consolidated_into
      || statusTags.isTerminal(item.lead_status || item.customer_status, item.followup_tags)) continue;
    const customerId=item.customer_id || leadCustomers.get(scopeKey(item,item.lead_id));
    const key = scopeKey(item, customerId ? `customer:${customerId}` : item.lead_id ? `lead:${item.lead_id}` : `followup:${item.id}`);
    const current = groups.get(key);
    const open = value => !['Completed','Cancelled'].includes(value.lifecycle_status || value.status) && !value.completed_at;
    if (!current || (open(item) && !open(current)) || (open(item) === open(current) && (open(item) ? String(item.due_date || '') + String(item.due_time || '') < String(current.due_date || '') + String(current.due_time || '') : String(item.updated_at || '') > String(current.updated_at || '')))) groups.set(key,item);
  }
  return [...groups.values()];
}

function isCompletedFollowUp(item) { return (item.lifecycle_status || item.status) === 'Completed'; }

module.exports = { activeFollowUpStatus, notePlan, validateFollowUpSchedule, terminalStatusFromTags, displayStatus, activitySummary, uniqueFollowUps, isCompletedFollowUp };
