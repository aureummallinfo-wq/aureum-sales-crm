const TASK_SCHEMA_VERSION = 2;
const TASK_TYPES = Object.freeze(['Call', 'Meeting', 'Message', 'Closed Won']);
const messageFormat = require('../frontend/shared/followup-message-format');

const TASK_TYPE_ALIASES = Object.freeze({
  call: 'Call', 'phone call': 'Call', phone: 'Call',
  whatsapp: 'Message', sms: 'Message', email: 'Message', catalogue: 'Message', 'catalogue sent': 'Message', message: 'Message',
  meeting: 'Meeting', 'arrange meeting': 'Meeting', 'meeting scheduled': 'Meeting', 'booking follow-up': 'Meeting',
  'meet client': 'Meeting', 'site visit': 'Meeting', 'site visit reminder': 'Meeting', visit: 'Meeting',
  'closed won': 'Closed Won', won: 'Closed Won',
  'general follow-up': 'Meeting', 'general follow up': 'Meeting', 'payment plan follow-up': 'Meeting',
  'follow-up': 'Meeting', 'follow up': 'Meeting', 'follow-ups': 'Meeting'
});
const LEGACY_TASK_TYPES = Object.freeze(['Follow-ups']);
const TASK_CHANNELS = Object.freeze(['WhatsApp', 'SMS', 'Email', 'Catalogue']);
const CALL_STATES = Object.freeze(['Answered', 'Not answered']);
const MEETING_ACTIONS = Object.freeze(['Meeting', 'Arrange Meeting']);
const RECENT_MEETING_SUBTYPES = Object.freeze(['Company', 'Outside', 'Video Meeting']);
const NEXT_MEETING_SUBTYPES = Object.freeze(['Arrange Meeting', 'Meet Client', 'Follow-up', 'Not Interested Client']);
const MEETING_RESULTS = Object.freeze(['Done', 'Attempt']);
const LEAD_TEMPERATURES = Object.freeze(['very_cold', 'cold', 'moderate', 'hot', 'very_hot']);
const TEMPERATURE_PRIORITY = Object.freeze({ very_cold: 1, cold: 2, moderate: 3, hot: 4, very_hot: 5 });
const TASK_METADATA_KEYS = Object.freeze([
  'task_schema_version', 'task_type', 'task_action', 'task_subtype', 'task_channel',
  'task_outcome', 'evidence_ids', 'task_evidence_ids', 'temperature_at_event'
]);
const NEXT_TASK_METADATA_KEYS = Object.freeze([
  'next_task_type', 'next_task_action', 'next_task_subtype', 'next_task_channel', 'next_task_outcome'
]);
const TASK_OUTCOMES = Object.freeze({
  Call: ['Connected', 'Interested', 'Needs more details', 'Requested site visit', 'Asked to call later',
    'Payment-plan discussion', 'Not Interested', 'Not Answered', 'No answer', 'Busy', 'Wrong Number',
    'Phone switched off', 'Call rejected'],
  Meeting: MEETING_RESULTS,
  'Closed Won': ['Won']
});
const LEGACY_MEETING_RESULTS = Object.freeze([
  ...MEETING_RESULTS, 'Rescheduled', 'Cancelled', 'Customer unavailable', 'Visit completed',
  'Customer no-show', 'Not Interested'
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function clean(value, limit = 120) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, limit);
}
function cleanMultiline(value, limit = 2000) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trim().replace(/[^\S\n]+/g, ' '))
    .join('\n')
    .trim()
    .slice(0, limit)
    .trimEnd();
}
function lookup(values, value) {
  const normalized = clean(value).toLowerCase();
  return values.find(item => item.toLowerCase() === normalized) || '';
}
function canonicalTaskType(value, fallback = '') {
  const raw = clean(value);
  if (!raw) return fallback;
  return lookup(TASK_TYPES, raw) || TASK_TYPE_ALIASES[raw.toLowerCase()] || lookup(LEGACY_TASK_TYPES, raw) || fallback;
}
function taskTypeAliases(value) {
  const canonical = canonicalTaskType(value);
  if (!canonical) return [];
  return [...new Set([canonical.toLowerCase(), ...Object.entries(TASK_TYPE_ALIASES)
    .filter(([, mapped]) => mapped === canonical).map(([alias]) => alias)])];
}
function canonicalTaskChannel(value) {
  const raw = clean(value);
  if (raw.toLowerCase() === 'catalogue sent') return 'Catalogue';
  return lookup(TASK_CHANNELS, raw);
}
function canonicalTemperature(value) {
  const normalized = clean(value).toLowerCase().replace(/[\s-]+/g, '_');
  return LEAD_TEMPERATURES.includes(normalized) ? normalized : '';
}
function canonicalEvidenceIds(value) {
  const source = Array.isArray(value) ? value : value == null || value === '' ? [] : [value];
  const ids = [...new Set(source.map(item => clean(item, 80)).filter(Boolean))];
  if (ids.length > 5) throw new Error('Attach no more than five meeting images.');
  if (ids.some(id => !UUID_PATTERN.test(id))) throw new Error('Choose valid uploaded meeting evidence.');
  return ids;
}
function canonicalTaskOutcome(value, taskType = '') {
  const raw = clean(value);
  if (!raw) return '';
  const exact = lookup(TASK_OUTCOMES[canonicalTaskType(taskType)] || [], raw);
  if (exact) return exact;
  if (['not interested', 'closed lost', 'closed lost / not interested client', 'not interested client'].includes(raw.toLowerCase())) return 'Not Interested';
  return '';
}
function canonicalMeetingAction(value, fallback = '') {
  const raw = clean(value);
  if (!raw) return fallback;
  if (['arrange meeting', 'meeting scheduled', 'booking follow-up'].includes(raw.toLowerCase())) return 'Arrange Meeting';
  if (['meeting', 'meet client', 'site visit', 'site visit reminder'].includes(raw.toLowerCase())) return 'Meeting';
  return lookup(MEETING_ACTIONS, raw);
}
function recentMeetingSubtype(value) {
  const raw = clean(value);
  const aliases = {
    company: 'Company', 'company meeting': 'Company', 'company/site visit': 'Company',
    outside: 'Outside', outdoor: 'Outside', 'outdoor visit': 'Outside',
    video: 'Video Meeting', 'video call': 'Video Meeting', 'online meeting': 'Video Meeting', 'video meeting': 'Video Meeting'
  };
  return aliases[raw.toLowerCase()] || lookup(RECENT_MEETING_SUBTYPES, raw);
}
function nextMeetingSubtype(value) {
  const raw = clean(value);
  const aliases = {
    'arrange meeting': 'Arrange Meeting', 'meeting scheduled': 'Arrange Meeting', 'booking follow-up': 'Arrange Meeting',
    'meet client': 'Meet Client', 'client meeting': 'Meet Client',
    followup: 'Follow-up', 'follow up': 'Follow-up', 'follow-up': 'Follow-up', 'follow-ups': 'Follow-up',
    'closed lost': 'Not Interested Client', 'not interested': 'Not Interested Client',
    'not interested client': 'Not Interested Client', 'closed lost / not interested client': 'Not Interested Client'
  };
  return aliases[raw.toLowerCase()] || lookup(NEXT_MEETING_SUBTYPES, raw);
}
function requiresMeetingEvidence(context = {}) {
  return context.task_type === 'Meeting' && ['Outside', 'Video Meeting'].includes(context.task_subtype);
}

function terminalMeetingDisposition(input = {}, { requireNotes = true } = {}) {
  const disposition = taskContext(input, { inferNextTaskType: false, mode: 'next' });
  if (disposition.task_type !== 'Meeting'
    || disposition.task_action !== 'Arrange Meeting'
    || disposition.task_subtype !== 'Not Interested Client'
    || disposition.task_outcome !== 'Not Interested') {
    throw new Error('Choose Meeting, Arrange Meeting, Not Interested Client, and Not Interested for the terminal disposition.');
  }
  const notes = cleanMultiline(input.notes ?? input.note ?? input.next_task_notes, 2000);
  if (requireNotes && !notes) throw new Error('Terminal disposition notes are required.');
  return { ...disposition, ...(notes ? { notes } : {}) };
}

function meetingContext(input, rawType, mode) {
  const rawAction = input.task_action ?? input.action ?? '';
  const rawSubtype = input.task_subtype ?? input.subtask ?? '';
  const rawOutcome = input.task_outcome ?? input.outcome ?? '';
  if (mode === 'recent') {
    if (canonicalMeetingAction(rawAction, 'Meeting') !== 'Meeting') throw new Error('Choose Meeting as the Recent Meeting action.');
    const subtype = recentMeetingSubtype(rawSubtype);
    if (!subtype) throw new Error('Choose Company, Outside, or Video Meeting.');
    const outcome = lookup(MEETING_RESULTS, rawOutcome);
    if (!outcome) throw new Error('Choose Done or Attempt as the Meeting result.');
    return { task_action: 'Meeting', task_subtype: subtype, task_outcome: outcome };
  }
  if (mode === 'next') {
    if (canonicalMeetingAction(rawAction, 'Arrange Meeting') !== 'Arrange Meeting') {
      throw new Error('Choose Arrange Meeting as the Next Pending Meeting task.');
    }
    const subtype = nextMeetingSubtype(rawSubtype || rawOutcome);
    if (!subtype) throw new Error('Choose Arrange Meeting, Meet Client, Follow-up, or Not Interested Client.');
    return { task_action: 'Arrange Meeting', task_subtype: subtype,
      ...(subtype === 'Not Interested Client' ? { task_outcome: 'Not Interested' } : {}) };
  }
  const legacyType = clean(rawType).toLowerCase();
  const action = ['arrange meeting', 'meeting scheduled', 'booking follow-up'].includes(legacyType)
    ? 'Arrange Meeting' : canonicalMeetingAction(rawAction, 'Meeting');
  let subtype = recentMeetingSubtype(rawSubtype) || nextMeetingSubtype(rawSubtype) || clean(rawSubtype);
  if (!subtype && legacyType === 'meet client') subtype = 'Meet Client';
  if (!subtype && action === 'Arrange Meeting') subtype = 'Arrange Meeting';
  const outcome = lookup(LEGACY_MEETING_RESULTS, rawOutcome) || canonicalTaskOutcome(rawOutcome, 'Meeting') || clean(rawOutcome);
  return { task_action: action, ...(subtype ? { task_subtype: subtype } : {}), ...(outcome ? { task_outcome: outcome } : {}) };
}

function taskContext(input = {}, { inferNextTaskType = true, mode = 'generic' } = {}) {
  const rawType = input.task_type ?? input.activity_type ?? input.current_task_type ?? input.follow_up_type ?? input.type;
  const taskType = canonicalTaskType(rawType);
  if (clean(rawType) && !taskType) throw new Error('Choose a valid task type.');
  if (['recent', 'next'].includes(mode) && taskType === 'Follow-ups') throw new Error('Choose Call, Meeting, Message, or Closed Won.');
  if (mode === 'next' && taskType === 'Closed Won') throw new Error('Closed Won is a Recent Task and cannot be scheduled.');
  const rawNextType = input.next_task_type ?? input.next_follow_up_type
    ?? (inferNextTaskType ? (input.task_type ?? input.follow_up_type ?? input.type) : '');
  const nextTaskType = clean(rawNextType) ? canonicalTaskType(rawNextType) : (inferNextTaskType ? taskType : '');
  if (clean(rawNextType) && !nextTaskType) throw new Error('Choose a valid next task type.');
  const rawChannel = input.task_channel ?? input.channel ?? '';
  const taskChannel = canonicalTaskChannel(rawChannel || (taskType === 'Message' ? rawType : ''));
  if (clean(rawChannel) && !taskChannel) throw new Error('Choose WhatsApp, SMS, Email, or Catalogue as the message channel.');
  if (taskChannel && taskType !== 'Message') throw new Error('A message channel can only be used with the Message task type.');
  if (taskType === 'Message' && !taskChannel) throw new Error('Choose WhatsApp, SMS, Email, or Catalogue as the message channel.');

  const rawSubtype = input.task_subtype ?? '';
  const explicitOutcome = clean(input.task_outcome ?? input.outcome ?? '');
  let detail = {};
  if (taskType === 'Meeting') detail = meetingContext(input, rawType, mode);
  else if (taskType === 'Message') {
    const outcome = explicitOutcome ? messageFormat.canonicalOutcome(taskChannel, explicitOutcome) : messageFormat.defaultOutcome(taskChannel);
    if (explicitOutcome && !outcome) throw new Error(`Choose a valid ${taskChannel} message result.`);
    detail = { task_subtype: taskChannel, task_channel: taskChannel, task_outcome: outcome };
  } else if (taskType === 'Call') {
    const restrictedValue = explicitOutcome || (clean(rawSubtype).toLowerCase() !== 'call' ? clean(rawSubtype) : '');
    const outcome = canonicalTaskOutcome(restrictedValue, 'Call');
    if (restrictedValue && !outcome) throw new Error('Choose a valid Call outcome.');
    const callState = lookup(CALL_STATES, rawSubtype);
    detail = { ...(outcome || rawSubtype ? { task_subtype: explicitOutcome && callState ? callState : (outcome || clean(rawSubtype)) } : {}),
      ...(outcome ? { task_outcome: outcome } : {}) };
  } else if (taskType === 'Closed Won') {
    if (explicitOutcome && !['won', 'closed won'].includes(explicitOutcome.toLowerCase())) throw new Error('Choose Won as the Closed Won result.');
    detail = { task_action: 'Close Opportunity', task_outcome: 'Won' };
  } else {
    detail = { ...(clean(rawSubtype) ? { task_subtype: clean(rawSubtype) } : {}),
      ...(explicitOutcome ? { task_outcome: explicitOutcome } : {}) };
  }

  const evidenceIds = canonicalEvidenceIds(input.evidence_ids ?? input.task_evidence_ids);
  const context = { task_schema_version: TASK_SCHEMA_VERSION, ...(taskType ? { task_type: taskType } : {}), ...detail };
  if (evidenceIds.length) context.evidence_ids = evidenceIds;
  if (nextTaskType) context.next_task_type = nextTaskType;
  if (inferNextTaskType && nextTaskType === taskType) {
    if (detail.task_action) context.next_task_action = detail.task_action;
    if (detail.task_subtype) context.next_task_subtype = detail.task_subtype;
    if (detail.task_channel) context.next_task_channel = detail.task_channel;
    if (detail.task_outcome) context.next_task_outcome = detail.task_outcome;
  }
  const managerRemarks = clean(input.manager_remarks, 2000);
  if (managerRemarks) context.manager_remarks = managerRemarks;
  return context;
}

const SUCCESSFUL_CALL_OUTCOMES = new Set([
  'connected', 'interested', 'needs more details', 'requested site visit',
  'asked to call later', 'payment-plan discussion'
]);
const SUCCESSFUL_MESSAGE_OUTCOMES = new Set([
  'customer replied', 'customer requested details'
]);

function isSuccessfulContact(context = {}) {
  const taskType = canonicalTaskType(context.task_type ?? context.activity_type ?? context.follow_up_type ?? context.type);
  const outcome = clean(context.task_outcome ?? context.outcome).toLowerCase();
  if (taskType === 'Call') return SUCCESSFUL_CALL_OUTCOMES.has(outcome);
  if (taskType === 'Meeting') return outcome === 'done';
  if (taskType === 'Message') return SUCCESSFUL_MESSAGE_OUTCOMES.has(outcome);
  return false;
}

function taskCentreContext(input = {}) {
  if (!input?.recent || typeof input.recent !== 'object' || Array.isArray(input.recent)) {
    throw new Error('Recent Task details are required.');
  }
  const rawTemperature = input.temperature ?? '';
  const temperature = canonicalTemperature(rawTemperature);
  if (clean(rawTemperature) && !temperature) throw new Error('Choose Very Cold, Cold, Moderate, Hot, or Very Hot.');
  const recent = taskContext(input.recent, { inferNextTaskType: false, mode: 'recent' });
  if (!recent.task_type) throw new Error('Choose a Recent Task type.');
  const successfulContact = isSuccessfulContact(recent);
  if (temperature) recent.temperature_at_event = temperature;
  const evidenceIds = [...(recent.evidence_ids || recent.task_evidence_ids || [])];
  if (requiresMeetingEvidence(recent) && !evidenceIds.length) throw new Error(`${recent.task_subtype} requires at least one meeting image.`);
  const recentTerminal = recent.task_type === 'Closed Won' ? 'Closed Won'
    : recent.task_outcome === 'Not Interested' ? 'Not Interested' : null;
  if (recentTerminal) return { recent, next: {}, selectedNext: {}, terminal: true,
    terminalStatus: recentTerminal, terminalDisposition: null, temperature, evidenceIds, successfulContact };

  if (input.terminal_disposition != null) {
    if (!input.terminal_disposition || typeof input.terminal_disposition !== 'object' || Array.isArray(input.terminal_disposition)) {
      throw new Error('Terminal disposition details must be an object.');
    }
    if (input.next != null) throw new Error('A terminal disposition cannot be combined with a Next Pending Task.');
    const disposition = terminalMeetingDisposition(input.terminal_disposition);
    return { recent, next: {}, selectedNext: disposition, terminal: true,
      terminalStatus: 'Not Interested', terminalDisposition: disposition, temperature, evidenceIds, successfulContact };
  }
  const rawTerminalOutcome = clean(input.terminal_outcome);
  const requestedTerminal = rawTerminalOutcome ? canonicalTaskOutcome(rawTerminalOutcome) : '';
  if (rawTerminalOutcome && requestedTerminal !== 'Not Interested') {
    throw new Error('Not Interested is the only supported terminal outcome for Next Task.');
  }
  if (requestedTerminal === 'Not Interested') {
    const disposition = terminalMeetingDisposition({
      task_type: 'Meeting', task_action: 'Arrange Meeting',
      task_subtype: 'Not Interested Client', task_outcome: 'Not Interested',
      notes: input.terminal_notes ?? input.next?.notes ?? input.next?.note ?? input.next?.next_task_notes
    }, { requireNotes: false });
    return { recent, next: {}, selectedNext: disposition, terminal: true,
      terminalStatus: 'Not Interested', terminalDisposition: disposition, temperature, evidenceIds, successfulContact };
  }
  if (!input?.next || typeof input.next !== 'object' || Array.isArray(input.next)) {
    throw new Error('Next Pending Task details are required.');
  }
  const selectedNext = taskContext(input.next, { inferNextTaskType: false, mode: 'next' });
  if (!selectedNext.task_type) throw new Error('Choose a Next Pending Task type.');
  const nextTerminal = selectedNext.task_type === 'Meeting' && selectedNext.task_subtype === 'Not Interested Client'
    ? 'Not Interested' : null;
  if (selectedNext.task_outcome === 'Not Interested' && !nextTerminal) throw new Error('Not Interested cannot be scheduled as a future task.');
  if (nextTerminal) {
    const disposition = terminalMeetingDisposition(input.next, { requireNotes: false });
    return { recent, next: {}, selectedNext: disposition, terminal: true,
      terminalStatus: nextTerminal, terminalDisposition: disposition, temperature, evidenceIds, successfulContact };
  }
  const next = { next_task_type: selectedNext.task_type };
  for (const [source, target] of [['task_action', 'next_task_action'], ['task_subtype', 'next_task_subtype'],
    ['task_channel', 'next_task_channel'], ['task_outcome', 'next_task_outcome']]) {
    if (selectedNext[source]) next[target] = selectedNext[source];
  }
  return { recent, next, selectedNext, terminal: false, terminalStatus: null,
    terminalDisposition: null, temperature, evidenceIds, successfulContact };
}

function assertManagerRemarksAccess(context, actor = {}) {
  if (context?.manager_remarks && !['super_admin', 'sales_manager'].includes(actor.role)) {
    throw new Error('Only managers can add manager remarks.');
  }
}
function activityTypeForTask(context, contacted) {
  return context?.task_type || (contacted ? 'Customer contacted' : 'Note added');
}
function metadataForTask(context = {}) {
  return Object.fromEntries(Object.entries(context)
    .filter(([key]) => key.startsWith('task_') || key.startsWith('next_task_') || key === 'evidence_ids' || key === 'manager_remarks' || key === 'temperature_at_event')
    .filter(([, value]) => value !== '' && value != null));
}
function replaceTaskMetadata(target = {}, context = {}) {
  const result = { ...target };
  if (context.task_type) TASK_METADATA_KEYS.forEach(key => { delete result[key]; });
  if (context.next_task_type) NEXT_TASK_METADATA_KEYS.forEach(key => { delete result[key]; });
  return { ...result, ...metadataForTask(context) };
}

module.exports = {
  TASK_SCHEMA_VERSION, TASK_TYPES, TASK_CHANNELS, CALL_STATES, MEETING_ACTIONS,
  RECENT_MEETING_SUBTYPES, NEXT_MEETING_SUBTYPES, MEETING_RESULTS,
  LEAD_TEMPERATURES, TEMPERATURE_PRIORITY, TASK_METADATA_KEYS, NEXT_TASK_METADATA_KEYS, TASK_OUTCOMES,
  canonicalTaskType, taskTypeAliases, canonicalTaskChannel, canonicalTaskOutcome,
  canonicalTemperature, canonicalEvidenceIds, requiresMeetingEvidence, terminalMeetingDisposition,
  taskContext, taskCentreContext, isSuccessfulContact, assertManagerRemarksAccess, activityTypeForTask,
  metadataForTask, replaceTaskMetadata
};
