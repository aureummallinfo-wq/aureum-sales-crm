const { canonicalTaskType, taskTypeAliases, TASK_OUTCOMES, TASK_CHANNELS, CALL_STATES, RECENT_MEETING_SUBTYPES } = require('./followup-task-contract');

const RECENT_TYPES = Object.freeze(['Call', 'Meeting', 'Message', 'Closed Won']);
const NEXT_TYPES = Object.freeze(['Call', 'Meeting', 'Message']);
const TERMINAL_NEXT = ['not interested', 'not interested client', 'closed lost', 'closed won', 'won'];
const normalized = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
const filterType = (value, allowed) => allowed.includes(canonicalTaskType(value)) ? canonicalTaskType(value) : '';

// The dependent registry filter is the Recent Task Centre choice, not its
// free-text remarks, result, temperature or next scheduled reminder.
const RECENT_SUBTYPES = Object.freeze({
  Call: CALL_STATES, Meeting: RECENT_MEETING_SUBTYPES, Message: TASK_CHANNELS, 'Closed Won': Object.freeze([])
});
const SCHEDULE_ONLY_TYPES = new Set(['arrange meeting', 'meeting scheduled', 'booking follow-up', 'site visit reminder']);
const SCHEDULE_ONLY_MEETING_ACTIONS = ['arrange meeting', 'meeting scheduled', 'booking follow-up'];
const recentLeadTypeAliases = type => taskTypeAliases(type).filter(alias => !SCHEDULE_ONLY_TYPES.has(alias));
const NOT_ANSWERED_RESULTS = ['Not Answered', 'No answer', 'Busy', 'Wrong Number', 'Phone switched off', 'Call rejected'];
const ANSWERED_RESULTS = TASK_OUTCOMES.Call.filter(outcome => !NOT_ANSWERED_RESULTS.includes(outcome));
const MEETING_SUBTYPE_ALIASES = Object.freeze({
  Company: ['company', 'company meeting', 'company/site visit'],
  Outside: ['outside', 'outdoor', 'outdoor visit'],
  'Video Meeting': ['video', 'video call', 'online meeting', 'video meeting']
});
const MESSAGE_SUBTYPE_ALIASES = Object.freeze(Object.fromEntries(TASK_CHANNELS.map(channel => [channel,
  channel === 'Catalogue' ? ['catalogue', 'catalogue sent'] : [channel.toLowerCase()]])));

function readRecentTaskFilters(params) {
  const rawType = params.get('recentTaskType') || '';
  const rawSubtype = params.get('recentTaskSubtype') || '';
  const recentTaskType = RECENT_TYPES.find(type => normalized(type) === normalized(rawType)) || '';
  if (rawType && !recentTaskType) throw new Error('Choose a valid recent task type.');
  const recentTaskSubtype = (RECENT_SUBTYPES[recentTaskType] || []).find(subtype => normalized(subtype) === normalized(rawSubtype)) || '';
  if (rawSubtype && !recentTaskType) throw new Error('Choose a recent task type before selecting a subtask.');
  if (rawSubtype && !recentTaskSubtype) throw new Error('Choose a valid subtask for the selected recent task type.');
  return { recentTaskType, recentTaskSubtype };
}

function recentLeadTaskType(activityType) {
  const raw = normalized(activityType);
  return RECENT_TYPES.find(type => recentLeadTypeAliases(type).includes(raw)) || '';
}
function subtypeFromAliases(aliases, value) {
  return Object.keys(aliases).find(key => aliases[key].includes(normalized(value))) || '';
}
function recentLeadTaskSubtype(activity, type) {
  const metadata = activity.metadata || {};
  if (type === 'Call') {
    const subtype = normalized(metadata.task_subtype);
    const state = CALL_STATES.find(value => normalized(value) === subtype);
    if (state) return state;
    // Legacy Call rows stored the result as task_subtype instead of the
    // Answered/Not answered choice. Only known structured outcomes qualify.
    const result = normalized(metadata.task_outcome) || subtype;
    if (NOT_ANSWERED_RESULTS.some(value => normalized(value) === result)) return 'Not answered';
    if (ANSWERED_RESULTS.some(value => normalized(value) === result)) return 'Answered';
    return '';
  }
  if (type === 'Meeting') return subtypeFromAliases(MEETING_SUBTYPE_ALIASES, metadata.task_subtype);
  if (type === 'Message') {
    return subtypeFromAliases(MESSAGE_SUBTYPE_ALIASES,
      normalized(metadata.task_channel) || normalized(metadata.task_subtype) || activity.activity_type);
  }
  return '';
}

function recentRecordedLeadTask(activities = []) {
  const candidates = activities.filter(activity => {
    const type = recentLeadTaskType(activity.activity_type);
    // A terminal disposition or scheduling command can emit a synthetic
    // Meeting activity alongside the actual recent task. Its explicit
    // arranging action is not a Recent Meeting, even if the type is Meeting.
    return type && !(type === 'Meeting' && SCHEDULE_ONLY_MEETING_ACTIONS.includes(normalized(activity.metadata?.task_action)));
  });
  candidates.sort((left, right) => (Date.parse(right.created_at) || 0) - (Date.parse(left.created_at) || 0) ||
    String(right.id || '').localeCompare(String(left.id || '')));
  const activity = candidates[0];
  if (!activity) return { type: '', subtype: '' };
  const type = recentLeadTaskType(activity.activity_type);
  return { type, subtype: recentLeadTaskSubtype(activity, type) };
}

function readTaskTypeFilters(params) {
  const result = {};
  for (const [key, allowed] of [['recentTaskType', RECENT_TYPES], ['nextTaskType', NEXT_TYPES]]) {
    const value = params.get(key) || '';
    result[key] = allowed.find(type => normalized(type) === normalized(value)) || '';
    if (value && !result[key]) throw new Error(`Choose a valid ${key === 'recentTaskType' ? 'recent' : 'next'} task type.`);
  }
  return result;
}

// Scheduled/updated reminder metadata can contain task_type, so it cannot
// establish that a recent task actually occurred. Use recorded task events.
function recentRecordedType(activities = []) {
  const candidates = activities.filter(activity => filterType(activity.activity_type, RECENT_TYPES));
  candidates.sort((left, right) => String(right.created_at || '').localeCompare(String(left.created_at || '')) ||
    String(right.id || '').localeCompare(String(left.id || '')));
  return filterType(candidates[0]?.activity_type, RECENT_TYPES);
}

function nextPendingType(item = {}) {
  const metadata = item.metadata || {};
  if (item.cancelled_by_closure || metadata.cancelled_by_closure || item.completed_at ||
    ['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) ||
    [item.next_task_subtype, item.next_task_outcome, metadata.next_task_subtype, metadata.next_task_outcome]
      .some(value => TERMINAL_NEXT.includes(normalized(value)))) return '';
  return filterType(item.next_task_type || metadata.next_task_type || item.follow_up_type, NEXT_TYPES);
}

function legacyTaskGroups(item = {}) {
  return [...new Set([item.task_type || item.metadata?.task_type, item.follow_up_type]
    .map(value => filterType(value, NEXT_TYPES)).filter(Boolean))];
}

// Every SQL literal here is a fixed task-contract constant, never user input.
function sqlLiteral(value) { return "'" + value.replaceAll("'", "''") + "'"; }
function sqlNormalized(expression) { return `lower(btrim(regexp_replace(coalesce(${expression},''),'[[:space:]]+',' ','g')))`; }
function sqlType(expression, allowed) {
  return `CASE ${allowed.map(type => `WHEN ${sqlNormalized(expression)} IN (${taskTypeAliases(type).map(sqlLiteral).join(',')}) THEN ${sqlLiteral(type)}`).join(' ')} ELSE NULL END`;
}

function sqlAliases(expression, aliases) {
  return `CASE ${Object.entries(aliases).map(([value, valid]) => `WHEN ${expression} IN (${valid.map(sqlLiteral).join(',')}) THEN ${sqlLiteral(value)}`).join(' ')} ELSE NULL END`;
}

// The latest real activity is selected FIRST by timestamp/id. Both type and
// subtask must match that same row; old task history must not match instead.
// Parent aliases/column expressions are fixed by repository code and the only
// user-provided values are bound SQL parameters.
function sqlRecentRecordedTaskMatch(source, condition, typeParameter, subtypeParameter = '') {
  const type = sqlAliases(sqlNormalized('act.activity_type'), Object.fromEntries(RECENT_TYPES.map(value => [value, recentLeadTypeAliases(value)])));
  const rawSubtype = sqlNormalized("act.metadata->>'task_subtype'");
  const rawOutcome = sqlNormalized("act.metadata->>'task_outcome'");
  const rawChannel = sqlNormalized("act.metadata->>'task_channel'");
  const call = `CASE WHEN ${rawSubtype}='answered' THEN 'Answered' WHEN ${rawSubtype}='not answered' THEN 'Not answered' ELSE ${sqlAliases(`coalesce(nullif(${rawOutcome},''),${rawSubtype})`, {
    Answered: ANSWERED_RESULTS.map(normalized), 'Not answered': NOT_ANSWERED_RESULTS.map(normalized)
  })} END`;
  const subtype = `CASE (${type}) WHEN 'Call' THEN ${call} WHEN 'Meeting' THEN ${sqlAliases(rawSubtype, MEETING_SUBTYPE_ALIASES)} WHEN 'Message' THEN ${sqlAliases(`coalesce(nullif(${rawChannel},''),nullif(${rawSubtype},''),${sqlNormalized('act.activity_type')})`, MESSAGE_SUBTYPE_ALIASES)} ELSE NULL END`;
  const arranging = SCHEDULE_ONLY_MEETING_ACTIONS.map(sqlLiteral).join(',');
  const select = `SELECT ${type} AS task_type${subtypeParameter ? `,${subtype} AS task_subtype` : ''} FROM ${source} act WHERE ${condition} AND (${type}) IS NOT NULL AND NOT ((${type})='Meeting' AND ${sqlNormalized("act.metadata->>'task_action'")} IN (${arranging})) ORDER BY act.created_at DESC,act.id DESC LIMIT 1`;
  return `EXISTS (SELECT 1 FROM (${select}) last_rec_task WHERE last_rec_task.task_type=${typeParameter}${subtypeParameter ? ` AND last_rec_task.task_subtype=${subtypeParameter}` : ''})`;
}

function sqlRecentLeadTask(alias, typeParameter, subtypeParameter = '') {
  return sqlRecentRecordedTaskMatch('crm.lead_activities', `act.lead_id=${alias}.id`, typeParameter, subtypeParameter);
}

// Linked opportunities can contain work recorded before the Client profile was
// created, while older imports may have customer-only history. Select the
// latest actual event across both sources, not an arbitrary latest match from
// either. Mirrored writes cannot increase the number of matching clients.
// Never inherit activity from a deleted, cross-workspace, or stale-owner link.
function sqlRecentCustomerTask(alias, typeParameter, subtypeParameter = '') {
  const source = `(
    SELECT ca.id,ca.activity_type,ca.metadata,ca.created_at FROM crm.customer_activities ca
      WHERE ca.customer_id=${alias}.id
    UNION ALL
    SELECT la.id,la.activity_type,la.metadata,la.created_at FROM crm.lead_activities la
      JOIN crm.leads linked ON linked.id=la.lead_id AND linked.workspace_id=${alias}.workspace_id
      WHERE linked.id=${alias}.lead_id AND linked.deleted_at IS NULL
        AND linked.assigned_agent_id IS NOT DISTINCT FROM ${alias}.assigned_agent_id
        AND linked.assigned_team_id IS NOT DISTINCT FROM ${alias}.assigned_team_id
  )`;
  return sqlRecentRecordedTaskMatch(source, 'TRUE', typeParameter, subtypeParameter);
}
function sqlRecentType(alias) {
  const type = sqlType('act.activity_type', RECENT_TYPES);
  return `(SELECT ${type} FROM crm.follow_up_activities act WHERE act.follow_up_id=${alias}.id AND (${type}) IS NOT NULL ORDER BY act.created_at DESC,act.id DESC LIMIT 1)`;
}
function sqlNextType(alias) {
  const terminal = TERMINAL_NEXT.map(sqlLiteral).join(',');
  return `CASE WHEN ${alias}.cancelled_by_closure OR ${alias}.completed_at IS NOT NULL OR ${alias}.status IN ('Completed','Cancelled')
    OR ${sqlNormalized(`${alias}.metadata->>'next_task_subtype'`)} IN (${terminal})
    OR ${sqlNormalized(`${alias}.metadata->>'next_task_outcome'`)} IN (${terminal})
    THEN NULL ELSE ${sqlType(`coalesce(nullif(${alias}.metadata->>'next_task_type',''),${alias}.follow_up_type)`, NEXT_TYPES)} END`;
}
function sqlLegacyGroup(alias, value) {
  return `(${sqlType(`${alias}.metadata->>'task_type'`, NEXT_TYPES)} = ${value} OR ${sqlType(`${alias}.follow_up_type`, NEXT_TYPES)} = ${value})`;
}

module.exports = { RECENT_TYPES, NEXT_TYPES, RECENT_SUBTYPES, readRecentTaskFilters, recentRecordedLeadTask, sqlRecentLeadTask, sqlRecentCustomerTask, readTaskTypeFilters, recentRecordedType, nextPendingType, legacyTaskGroups, sqlRecentType, sqlNextType, sqlLegacyGroup };
