'use strict';
const tags = require('../frontend/shared/crm-status-tags');

// Lifetime work evidence, not the latest assignment's acknowledgement or
// a manually editable tag. Only explicitly recorded work counts; ingestion,
// owner handoffs, profile updates and reminders are not contact history.
const normalizeWorkText = value => String(value ?? '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
const WORK_ACTIVITY_TYPES = Object.freeze([
  'call','phone','phone call','call attempt','call initiated','answered call','meeting','message','whatsapp','sms','email',
  'catalogue','catalog','catalogue sent','catalogue shared','company meeting','outside meeting','video meeting',
  'site visit','client visit','outdoor visit','company visit','visit completed','follow up','follow ups',
  'follow up completed','payment plan follow up','payment plan discussion','customer contacted','closed won','task created','note added'
]);
// A Meeting row can represent a future scheduling command. Treat the
// action, not the display title, as authoritative: an actual recent Meeting
// always has action Meeting (legacy rows may omit it), never Arrange Meeting.
const SCHEDULE_ONLY_MEETING_ACTIONS = Object.freeze(['arrange meeting','meeting scheduled','booking follow up']);
const MEETING_WORK_TYPES = Object.freeze(['meeting','company meeting','outside meeting','video meeting','site visit','client visit','outdoor visit','company visit','visit completed','follow up','follow ups','follow up completed','payment plan follow up']);
// Legacy text may contain an ISO date, ISO datetime or PostgreSQL-style
// datetime. Require a complete recognized shape, then validate the calendar
// date separately in both JS and SQL; never interpret malformed date prefixes.
const LEGACY_CONTACT_TIMESTAMP_PATTERN = '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])([Tt ]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]{1,9})?)?([Zz]|[+-]([01][0-9]|2[0-3])(:?[0-5][0-9])?)?)?$';
const legacyContactTimestampRegex = new RegExp(LEGACY_CONTACT_TIMESTAMP_PATTERN);
const asTags = value => Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[|;,]/) : [];
const isStoredNewTag = value => ['new','active'].includes(normalizeWorkText(value));
const stripNewTags = value => asTags(value).filter(tag => !isStoredNewTag(tag));
function isScheduleOnlyMeeting(activity) {
  const type = normalizeWorkText(activity?.activity_type ?? activity?.activityType ?? activity?.type);
  const action = activity?.metadata?.task_action;
  return MEETING_WORK_TYPES.includes(type) && typeof action === 'string' && SCHEDULE_ONLY_MEETING_ACTIONS.includes(normalizeWorkText(action));
}
function isWorkActivity(activity) {
  const type = normalizeWorkText(activity?.activity_type ?? activity?.activityType ?? activity?.type);
  return WORK_ACTIVITY_TYPES.includes(type) && !isScheduleOnlyMeeting(activity)
    && (type !== 'note added' || Boolean(String(activity?.description ?? activity?.note ?? '').trim()));
}
function isLegacyContactTimestamp(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!legacyContactTimestampRegex.test(text)) return false;
  const year = Number(text.slice(0,4));
  const month = Number(text.slice(5,7));
  const day = Number(text.slice(8,10));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const maxDay = month === 2 ? (leap ? 29 : 28) : [4,6,9,11].includes(month) ? 30 : 31;
  return year > 0 && day <= maxDay;
}
function hasContactEvidence(record = {}) {
  return [record.last_contacted_at, record.metadata?.last_contacted_at].some(isLegacyContactTimestamp);
}
const statusOf = record => tags.normalize(record?.customer_status ?? record?.status);
const terminalTag = record => [record?.customer_status ?? record?.status, ...asTags(record?.tags)].map(normalizeWorkText).find(value => ['closed won','closed lost','not interested','invalid'].includes(value));
function isNewLead(record, { linkedRecords = [], activities = [], hasWork = false } = {}) {
  if (!record) return false;
  const records = [record, ...linkedRecords.filter(Boolean)];
  return !hasWork && !activities.some(isWorkActivity) && records.every(row => statusOf(row) === 'New' && !terminalTag(row) && !hasContactEvidence(row));
}
function projectNewLead(record, options = {}) {
  const is_new = isNewLead(record, options);
  const linked = options.linkedRecords || [];
  const priorStatus = statusOf(record);
  const closure = terminalTag(record) || linked.map(terminalTag).find(Boolean);
  const linkedStatus = linked.map(statusOf).find(status => status !== 'New');
  const projectedStatus = priorStatus !== 'New' ? priorStatus : is_new ? 'New' : closure ? tags.normalize(closure, 'Contacted') : linkedStatus || 'Contacted';
  const currentTags = stripNewTags(record.tags);
  const nextTags = tags.withStatus(currentTags, currentTags);
  if (is_new) nextTags.unshift('New');
  return { is_new, status: projectedStatus, tags: nextTags };
}
module.exports = { normalizeWorkText, WORK_ACTIVITY_TYPES, MEETING_WORK_TYPES, SCHEDULE_ONLY_MEETING_ACTIONS, LEGACY_CONTACT_TIMESTAMP_PATTERN, isStoredNewTag, stripNewTags, isScheduleOnlyMeeting, isWorkActivity, isLegacyContactTimestamp, hasContactEvidence, isNewLead, projectNewLead };
