const { canonicalTaskType, taskTypeAliases, TASK_OUTCOMES, TASK_CHANNELS, CALL_STATES, RECENT_MEETING_SUBTYPES } = require('./followup-task-contract');
const messageFormat = require('../frontend/shared/followup-message-format');
const { normalizeWorkText, SCHEDULE_ONLY_MEETING_ACTIONS } = require('./lead-new-lifecycle');

const RECENT_TYPES = Object.freeze(['Call', 'Meeting', 'Message', 'Closed Won']);
const NEXT_TYPES = Object.freeze(['Call', 'Meeting', 'Message']);
const TERMINAL_NEXT = ['not interested', 'not interested client', 'closed lost', 'closed won', 'won'];
const normalized = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
const filterType = (value, allowed) => allowed.includes(canonicalTaskType(value)) ? canonicalTaskType(value) : '';
const WORKFLOW_STATUS_LABELS = Object.freeze({
  arrange_meeting: 'Arrange Meeting',
  meet_client: 'Meet Client',
  follow_up: 'Follow-up'
});
const WORKFLOW_STATUS_ALIASES = Object.freeze({
  arrange_meeting: Object.freeze(['arrange meeting', 'meeting scheduled', 'booking follow-up']),
  meet_client: Object.freeze(['meet client', 'client meeting', 'site visit', 'site visit reminder']),
  follow_up: Object.freeze(['followup', 'follow up', 'follow-up', 'follow-ups', 'general follow-up', 'general follow up', 'payment plan follow-up'])
});
const TERMINAL_WORKFLOW = Object.freeze([...TERMINAL_NEXT, 'closed lost / not interested client']);

// The dependent registry filter is the Recent Task Centre choice, not its
// free-text remarks, result, temperature or next scheduled reminder.
const RECENT_SUBTYPES = Object.freeze({
  Call: CALL_STATES, Meeting: RECENT_MEETING_SUBTYPES, Message: TASK_CHANNELS, 'Closed Won': Object.freeze([])
});
const RECORDED_TASK_UNRECORDED = 'Unrecorded';
const RECORDED_TASK_UNSPECIFIED = 'Unspecified';
const RECORDED_TASK_TYPES = Object.freeze([...RECENT_TYPES, RECORDED_TASK_UNRECORDED]);
const RECORDED_TASK_OUTCOMES = Object.freeze({
  Call: TASK_OUTCOMES.Call,
  // The old Meeting contract also allowed these explicit, structured results.
  Meeting: Object.freeze([...TASK_OUTCOMES.Meeting, 'Rescheduled', 'Cancelled', 'Customer unavailable',
    'Visit completed', 'Customer no-show', 'Not Interested']),
  'Closed Won': TASK_OUTCOMES['Closed Won'],
  Message: Object.freeze([...new Set(Object.values(messageFormat.PREFIXES).flatMap(results => Object.keys(results)))])
});
const SCHEDULE_ONLY_TYPES = new Set(['arrange meeting', 'meeting scheduled', 'booking follow-up', 'site visit reminder']);
// Align the genuine recorded task rule with lifetime New for scheduling-only
// actions on imported rows (including legacy separators).
const scheduleOnlyMeetingAction = action => typeof action === 'string' && SCHEDULE_ONLY_MEETING_ACTIONS.includes(normalizeWorkText(action));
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

function recordedTaskSubtypeOptions(type) {
  return RECENT_TYPES.includes(type) ? [...RECENT_SUBTYPES[type], RECORDED_TASK_UNSPECIFIED] : [];
}
function recordedTaskOutcomeOptions(type, subtype = '') {
  if (!RECENT_TYPES.includes(type)) return [];
  const values = type === 'Message' && TASK_CHANNELS.includes(subtype)
    ? Object.keys(messageFormat.PREFIXES[subtype]) : RECORDED_TASK_OUTCOMES[type];
  return [...values, RECORDED_TASK_UNSPECIFIED];
}
function recordedFilterValue(raw, allowed) {
  return typeof raw === 'string' ? (allowed.find(value => normalized(value) === normalized(raw)) || '') : '';
}
function readRecordedTaskFilters(params) {
  const rawType = params.get('recordedTaskType') || '';
  const rawSubtype = params.get('recordedTaskSubtype') || '';
  const rawOutcome = params.get('recordedTaskOutcome') || '';
  const recordedTaskType = recordedFilterValue(rawType, RECORDED_TASK_TYPES);
  if (rawType && !recordedTaskType) throw new Error('Choose a valid recorded task type.');
  if ((rawSubtype || rawOutcome) && !RECENT_TYPES.includes(recordedTaskType)) {
    throw new Error('Choose a recorded task type before selecting a subtype or outcome.');
  }
  const recordedTaskSubtype = recordedFilterValue(rawSubtype, recordedTaskSubtypeOptions(recordedTaskType));
  if (rawSubtype && !recordedTaskSubtype) throw new Error('Choose a valid recorded task subtype for the selected type.');
  const recordedTaskOutcome = recordedFilterValue(rawOutcome, recordedTaskOutcomeOptions(recordedTaskType, recordedTaskSubtype));
  if (rawOutcome && !recordedTaskOutcome) throw new Error('Choose a valid recorded task outcome for the selected type and subtype.');
  return { recordedTaskType, recordedTaskSubtype, recordedTaskOutcome };
}

// Use explicit known aliases accepted by the task contract; arbitrary stored
// result text must remain display-only, never a new facet or query value.
function recordedOutcomeAliases(type, subtype = '') {
  const known = recordedTaskOutcomeOptions(type, subtype).filter(value => value !== RECORDED_TASK_UNSPECIFIED);
  const aliases = Object.fromEntries(known.map(value => [value, [normalized(value)]]));
  if (aliases['Not Interested']) aliases['Not Interested'].push('closed lost', 'not interested client', 'closed lost / not interested client');
  if (type === 'Closed Won' && aliases.Won) aliases.Won.push('closed won');
  return aliases;
}
function recordedTaskFilterTuple(task = {}) {
  const type = recordedFilterValue(task.type, RECENT_TYPES);
  if (!type) return { type: RECORDED_TASK_UNRECORDED, subtype: '', outcome: '' };
  const subtype = recordedFilterValue(task.subtype, RECENT_SUBTYPES[type]) || RECORDED_TASK_UNSPECIFIED;
  const outcome = (typeof task.outcome === 'string' ? subtypeFromAliases(recordedOutcomeAliases(type, subtype), task.outcome) : '') || RECORDED_TASK_UNSPECIFIED;
  return { type, subtype, outcome };
}
function matchesRecordedTaskFilters(tuple, { recordedTaskType = '', recordedTaskSubtype = '', recordedTaskOutcome = '' } = {}) {
  return (!recordedTaskType || tuple.type === recordedTaskType)
    && (!recordedTaskSubtype || tuple.subtype === recordedTaskSubtype)
    && (!recordedTaskOutcome || tuple.outcome === recordedTaskOutcome);
}

// Accept one canonical tuple per reminder (memory) or grouped, count-weighted
// tuples (SQL). Each client contributes to exactly one type/subtype/result.
function recordedTaskFacets(groups, { recordedTaskType = '', recordedTaskSubtype = '' } = {}) {
  const zeroes = options => Object.fromEntries(options.map(value => [value, 0]));
  const types = zeroes(RECORDED_TASK_TYPES);
  const subtypes = zeroes(recordedTaskSubtypeOptions(recordedTaskType));
  const outcomes = zeroes(recordedTaskOutcomeOptions(recordedTaskType, recordedTaskSubtype));
  let total = 0;
  const own = (map, key) => Object.prototype.hasOwnProperty.call(map, key);
  for (const group of groups) {
    if (!own(types, group.type)) continue;
    const count = Number(group.count ?? 1);
    if (!Number.isSafeInteger(count) || count < 0) continue;
    total += count;
    types[group.type] += count;
    if (group.type !== recordedTaskType) continue;
    if (own(subtypes, group.subtype)) subtypes[group.subtype] += count;
    if ((!recordedTaskSubtype || group.subtype === recordedTaskSubtype) && own(outcomes, group.outcome)) outcomes[group.outcome] += count;
  }
  return { total, types, subtypes, outcomes };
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
    return type && !(type === 'Meeting' && scheduleOnlyMeetingAction(activity.metadata?.task_action));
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

function readWorkflowStatusFilter(params) {
  const raw = params.get('workflowStatus') || '';
  const workflowStatus = normalized(raw);
  if (workflowStatus && !Object.prototype.hasOwnProperty.call(WORKFLOW_STATUS_LABELS, workflowStatus)) {
    throw new Error('Choose a valid follow-up workflow status.');
  }
  return workflowStatus;
}

// Scheduled/updated reminder metadata can contain task_type, so it cannot
// establish that a recent task actually occurred. Use recorded task events.
function recentRecordedFollowUpTask(activities = []) {
  // Select the latest actual event as a unit. Never borrow details from the
  // reminder's mutable task/next-task metadata, or from another history row.
  // Structured task fields must be strings; arrays/objects must not become
  // valid choices by accidental JavaScript string coercion.
  const metadataForRecordedEvent = activity => Object.fromEntries(
    ['task_action', 'task_subtype', 'task_channel', 'task_outcome']
      .filter(key => typeof activity.metadata?.[key] === 'string')
      .map(key => [key, activity.metadata[key]]));
  const candidates = activities.filter(activity => {
    const type = recentLeadTaskType(activity.activity_type);
    return type && !(type === 'Meeting' && scheduleOnlyMeetingAction(metadataForRecordedEvent(activity).task_action));
  });
  candidates.sort((left, right) => (Date.parse(right.created_at) || 0) - (Date.parse(left.created_at) || 0) ||
    String(right.id || '').localeCompare(String(left.id || '')));
  const activity = candidates[0];
  if (!activity) return { type: '', subtype: '', outcome: '' };
  const type = recentLeadTaskType(activity.activity_type);
  const metadata = metadataForRecordedEvent(activity);
  // Old call records sometimes placed the actual result in task_subtype.
  // Report only known stored results in that case, never infer one from notes.
  const legacyOutcome = type === 'Call' ? TASK_OUTCOMES.Call.find(value => normalized(value) === normalized(metadata.task_subtype)) : '';
  return { type, subtype: recentLeadTaskSubtype({ ...activity, metadata }, type),
    outcome: typeof metadata.task_outcome === 'string' && metadata.task_outcome.trim() ? metadata.task_outcome.trim() : (legacyOutcome || '') };
}

function recentRecordedType(activities = []) {
  return recentRecordedFollowUpTask(activities).type;
}

function nextPendingType(item = {}) {
  const metadata = item.metadata || {};
  if (item.cancelled_by_closure || metadata.cancelled_by_closure || item.completed_at ||
    ['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) ||
    [item.next_task_subtype, item.next_task_outcome, metadata.next_task_subtype, metadata.next_task_outcome]
      .some(value => TERMINAL_NEXT.includes(normalized(value)))) return '';
  return filterType(item.next_task_type || metadata.next_task_type || item.follow_up_type, NEXT_TYPES);
}

// The status describes the current pending meeting workflow only, never the
// recorded activity or the generic task_action (which may be Arrange Meeting
// for all three next meeting choices). Explicit pending subtype wins; known
// legacy reminder aliases are used only when the pending subtype is absent.
function workflowStatusForFollowUp(item = {}) {
  const metadata = item.metadata || {};
  if ([item.cancelled_by_closure, metadata.cancelled_by_closure].some(value => normalized(value) === 'true') || item.completed_at ||
    ['completed', 'cancelled'].includes(normalized(item.lifecycle_status || item.status)) ||
    [item.next_task_subtype, item.next_task_outcome, metadata.next_task_subtype, metadata.next_task_outcome]
      .some(value => TERMINAL_WORKFLOW.includes(normalized(value)))) return '';
  const type = normalized(item.next_task_type) || normalized(metadata.next_task_type) || normalized(item.follow_up_type);
  if (filterType(type, NEXT_TYPES) !== 'Meeting' && !subtypeFromAliases(WORKFLOW_STATUS_ALIASES, type)) return '';
  const subtype = normalized(item.next_task_subtype) || normalized(metadata.next_task_subtype);
  if (subtype) return subtypeFromAliases(WORKFLOW_STATUS_ALIASES, subtype);
  return subtypeFromAliases(WORKFLOW_STATUS_ALIASES, type)
    || subtypeFromAliases(WORKFLOW_STATUS_ALIASES, item.follow_up_type);
}

function legacyTaskGroups(item = {}) {
  return [...new Set([item.task_type || item.metadata?.task_type, item.follow_up_type]
    .map(value => filterType(value, NEXT_TYPES)).filter(Boolean))];
}

// Every SQL literal here is a fixed task-contract constant, never user input.
function sqlLiteral(value) { return "'" + value.replaceAll("'", "''") + "'"; }
function sqlNormalized(expression) { return `lower(btrim(regexp_replace(coalesce(${expression},''),'[[:space:]]+',' ','g')))`; }
function sqlScheduleOnlyMeetingAction(metadata) {
  const action = `CASE WHEN jsonb_typeof(${metadata}->'task_action')='string' THEN lower(btrim(regexp_replace(${metadata}->>'task_action','[[:space:]_-]+',' ','g'))) ELSE '' END`;
  return `(${action}) IN (${SCHEDULE_ONLY_MEETING_ACTIONS.map(sqlLiteral).join(',')})`;
}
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
  const select = `SELECT ${type} AS task_type${subtypeParameter ? `,${subtype} AS task_subtype` : ''} FROM ${source} act WHERE ${condition} AND (${type}) IS NOT NULL AND NOT ((${type})='Meeting' AND ${sqlScheduleOnlyMeetingAction('act.metadata')}) ORDER BY act.created_at DESC,act.id DESC LIMIT 1`;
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
function sqlRecentFollowUpEvent(alias, projection) {
  const type = sqlAliases(sqlNormalized('act.activity_type'), Object.fromEntries(RECENT_TYPES.map(value => [value, recentLeadTypeAliases(value)])));
  return `(SELECT ${projection || type} FROM crm.follow_up_activities act WHERE act.follow_up_id=${alias}.id AND (${type}) IS NOT NULL
    AND NOT ((${type})='Meeting' AND ${sqlScheduleOnlyMeetingAction('act.metadata')}) ORDER BY act.created_at DESC,act.id DESC LIMIT 1)`;
}
function sqlRecentType(alias) {
  return sqlRecentFollowUpEvent(alias);
}
function sqlRecentRecordedActivity(alias) {
  // One correlated projection returns the same event used by the type filter.
  return sqlRecentFollowUpEvent(alias, "jsonb_build_object('activity_type',act.activity_type,'metadata',act.metadata)");
}
// Every additional filter/facet uses a single correlated latest real event.
// Unlike independent EXISTS conditions, this cannot match the subtype/result
// of an older activity or count one reminder twice.
function sqlRecordedTaskTuple(alias) {
  const type = sqlAliases(sqlNormalized('act.activity_type'), Object.fromEntries(RECENT_TYPES.map(value => [value, recentLeadTypeAliases(value)])));
  const structured = key => `CASE WHEN jsonb_typeof(act.metadata->'${key}')='string' THEN ${sqlNormalized(`act.metadata->>'${key}'`)} ELSE '' END`;
  const rawSubtype = structured('task_subtype');
  const rawOutcome = structured('task_outcome');
  const rawChannel = structured('task_channel');
  const callSubtype = `CASE WHEN ${rawSubtype}='answered' THEN 'Answered' WHEN ${rawSubtype}='not answered' THEN 'Not answered' ELSE ${sqlAliases(`coalesce(nullif(${rawOutcome},''),${rawSubtype})`, {
    Answered: ANSWERED_RESULTS.map(normalized), 'Not answered': NOT_ANSWERED_RESULTS.map(normalized)
  })} END`;
  const messageSubtype = sqlAliases(`coalesce(nullif(${rawChannel},''),nullif(${rawSubtype},''),${sqlNormalized('act.activity_type')})`, MESSAGE_SUBTYPE_ALIASES);
  const subtype = `CASE (${type}) WHEN 'Call' THEN ${callSubtype} WHEN 'Meeting' THEN ${sqlAliases(rawSubtype, MEETING_SUBTYPE_ALIASES)} WHEN 'Message' THEN ${messageSubtype} ELSE NULL END`;
  // The authoritative row projection exposes a known legacy Call subtype as
  // the result only when no explicit string outcome was recorded.
  const explicit = `nullif((${rawOutcome}),'')`;
  const callLegacy = sqlAliases(rawSubtype, Object.fromEntries(TASK_OUTCOMES.Call.map(value => [normalized(value), [normalized(value)]])));
  const callOutcome = sqlAliases(`coalesce((${explicit}),(${callLegacy}))`, recordedOutcomeAliases('Call'));
  const messageOutcome = `CASE (${messageSubtype}) ${TASK_CHANNELS.map(channel => `WHEN ${sqlLiteral(channel)} THEN ${sqlAliases(explicit, recordedOutcomeAliases('Message', channel))}`).join(' ')} ELSE ${sqlAliases(explicit, recordedOutcomeAliases('Message'))} END`;
  const outcome = `CASE (${type}) WHEN 'Call' THEN ${callOutcome} WHEN 'Meeting' THEN ${sqlAliases(explicit, recordedOutcomeAliases('Meeting'))} WHEN 'Message' THEN ${messageOutcome} WHEN 'Closed Won' THEN ${sqlAliases(explicit, recordedOutcomeAliases('Closed Won'))} ELSE NULL END`;
  const projection = `jsonb_build_object('type',${type},'subtype',coalesce((${subtype}),'Unspecified'),'outcome',coalesce((${outcome}),'Unspecified'))`;
  return `coalesce(${sqlRecentFollowUpEvent(alias, projection)},jsonb_build_object('type','Unrecorded','subtype','','outcome',''))`;
}
function sqlRecordedTaskFilterMatch(alias, typeParameter, subtypeParameter = '', outcomeParameter = '') {
  const conditions = [typeParameter && `tuple->>'type'=${typeParameter}`,
    subtypeParameter && `tuple->>'subtype'=${subtypeParameter}`, outcomeParameter && `tuple->>'outcome'=${outcomeParameter}`].filter(Boolean);
  return conditions.length ? `EXISTS (SELECT 1 FROM (SELECT ${sqlRecordedTaskTuple(alias)} AS tuple) recorded WHERE ${conditions.join(' AND ')})` : 'TRUE';
}
function sqlNextType(alias) {
  const terminal = TERMINAL_NEXT.map(sqlLiteral).join(',');
  return `CASE WHEN ${alias}.cancelled_by_closure OR ${alias}.completed_at IS NOT NULL OR ${alias}.status IN ('Completed','Cancelled')
    OR ${sqlNormalized(`${alias}.metadata->>'next_task_subtype'`)} IN (${terminal})
    OR ${sqlNormalized(`${alias}.metadata->>'next_task_outcome'`)} IN (${terminal})
    THEN NULL ELSE ${sqlType(`coalesce(nullif(${alias}.metadata->>'next_task_type',''),${alias}.follow_up_type)`, NEXT_TYPES)} END`;
}
function sqlWorkflowStatus(alias) {
  const terminal = TERMINAL_WORKFLOW.map(sqlLiteral).join(',');
  const nextSubtype = sqlNormalized(`${alias}.metadata->>'next_task_subtype'`);
  const nextType = `coalesce(nullif(${sqlNormalized(`${alias}.metadata->>'next_task_type'`)},''),${sqlNormalized(`${alias}.follow_up_type`)})`;
  const typeStatus = sqlAliases(nextType, WORKFLOW_STATUS_ALIASES);
  const subtypeStatus = sqlAliases(nextSubtype, WORKFLOW_STATUS_ALIASES);
  const legacyStatus = sqlAliases(sqlNormalized(`${alias}.follow_up_type`), WORKFLOW_STATUS_ALIASES);
  return `CASE WHEN ${alias}.cancelled_by_closure OR ${alias}.completed_at IS NOT NULL OR ${sqlNormalized(`${alias}.status`)} IN ('completed','cancelled')
    OR ${sqlNormalized(`${alias}.metadata->>'cancelled_by_closure'`)}='true'
    OR ${nextSubtype} IN (${terminal}) OR ${sqlNormalized(`${alias}.metadata->>'next_task_outcome'`)} IN (${terminal}) THEN NULL
    WHEN (${sqlType(nextType, NEXT_TYPES)})='Meeting' OR (${typeStatus}) IS NOT NULL THEN
      CASE WHEN ${nextSubtype}<>'' THEN ${subtypeStatus} ELSE coalesce(${typeStatus},${legacyStatus}) END
    ELSE NULL END`;
}
function sqlWorkflowStatusLabel(expression) {
  return `CASE ${Object.entries(WORKFLOW_STATUS_LABELS).map(([value, label]) => `WHEN ${expression}=${sqlLiteral(value)} THEN ${sqlLiteral(label)}`).join(' ')} ELSE NULL END`;
}
function sqlLegacyGroup(alias, value) {
  return `(${sqlType(`${alias}.metadata->>'task_type'`, NEXT_TYPES)} = ${value} OR ${sqlType(`${alias}.follow_up_type`, NEXT_TYPES)} = ${value})`;
}

module.exports = { RECENT_TYPES, NEXT_TYPES, RECENT_SUBTYPES, RECORDED_TASK_TYPES, RECORDED_TASK_OUTCOMES, recordedTaskSubtypeOptions, recordedTaskOutcomeOptions, readRecordedTaskFilters, recordedTaskFilterTuple, matchesRecordedTaskFilters, recordedTaskFacets, sqlRecordedTaskTuple, sqlRecordedTaskFilterMatch, WORKFLOW_STATUS_LABELS, readRecentTaskFilters, recentRecordedLeadTask, sqlRecentLeadTask, sqlRecentCustomerTask, readTaskTypeFilters, readWorkflowStatusFilter, recentRecordedFollowUpTask, recentRecordedType, nextPendingType, workflowStatusForFollowUp, legacyTaskGroups, sqlRecentType, sqlRecentRecordedActivity, sqlNextType, sqlWorkflowStatus, sqlWorkflowStatusLabel, sqlLegacyGroup };
