const { canonicalTaskType, taskTypeAliases } = require('./followup-task-contract');

const RECENT_TYPES = Object.freeze(['Call', 'Meeting', 'Message', 'Closed Won']);
const NEXT_TYPES = Object.freeze(['Call', 'Meeting', 'Message']);
const TERMINAL_NEXT = ['not interested', 'not interested client', 'closed lost', 'closed won', 'won'];
const normalized = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
const filterType = (value, allowed) => allowed.includes(canonicalTaskType(value)) ? canonicalTaskType(value) : '';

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

module.exports = { RECENT_TYPES, NEXT_TYPES, readTaskTypeFilters, recentRecordedType, nextPendingType, legacyTaskGroups, sqlRecentType, sqlNextType, sqlLegacyGroup };
