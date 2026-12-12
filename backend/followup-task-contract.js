const TASK_TYPES = Object.freeze(['Call', 'Message', 'Arrange meeting', 'Meet client', 'Follow-ups']);

const TASK_TYPE_ALIASES = Object.freeze({
  call: 'Call',
  'phone call': 'Call',
  phone: 'Call',
  whatsapp: 'Message',
  sms: 'Message',
  email: 'Message',
  catalogue: 'Message',
  'catalogue sent': 'Message',
  message: 'Message',
  meeting: 'Arrange meeting',
  'arrange meeting': 'Arrange meeting',
  'meeting scheduled': 'Arrange meeting',
  'booking follow-up': 'Arrange meeting',
  'meet client': 'Meet client',
  'site visit': 'Meet client',
  'site visit reminder': 'Meet client',
  visit: 'Meet client',
  'general follow-up': 'Follow-ups',
  'general follow up': 'Follow-ups',
  'payment plan follow-up': 'Follow-ups',
  'follow-up': 'Follow-ups',
  'follow up': 'Follow-ups',
  'follow-ups': 'Follow-ups'
});

const TASK_CHANNELS = Object.freeze(['WhatsApp', 'SMS', 'Email', 'Catalogue']);
const CALL_STATES = Object.freeze(['Answered', 'Not answered']);
const TASK_OUTCOMES = Object.freeze({
  Call: [
    'Connected',
    'Interested',
    'Needs more details',
    'Requested site visit',
    'Asked to call later',
    'Payment-plan discussion',
    'Not Interested',
    'Not Answered',
    'No answer',
    'Busy',
    'Wrong Number',
    'Phone switched off',
    'Call rejected'
  ],
  'Meet client': ['Customer unavailable', 'Visit completed', 'Customer no-show', 'Not Interested']
});

function clean(value, limit = 120) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, limit);
}

function lookup(values, value) {
  const normalized = clean(value).toLowerCase();
  return values.find(item => item.toLowerCase() === normalized) || '';
}

function canonicalTaskType(value, fallback = '') {
  const raw = clean(value);
  if (!raw) return fallback;
  return lookup(TASK_TYPES, raw) || TASK_TYPE_ALIASES[raw.toLowerCase()] || fallback;
}

function taskTypeAliases(value) {
  const canonical = canonicalTaskType(value);
  if (!canonical) return [];
  return [...new Set([
    canonical.toLowerCase(),
    ...Object.entries(TASK_TYPE_ALIASES).filter(([, mapped]) => mapped === canonical).map(([alias]) => alias)
  ])];
}

function canonicalTaskChannel(value) {
  const raw = clean(value);
  if (raw.toLowerCase() === 'catalogue sent') return 'Catalogue';
  return lookup(TASK_CHANNELS, raw);
}

function canonicalTaskOutcome(value, taskType = '') {
  const raw = clean(value);
  if (!raw) return '';
  const allowed = TASK_OUTCOMES[canonicalTaskType(taskType)] || [];
  const exact = lookup(allowed, raw);
  if (exact) return exact;
  if (allowed.includes('Not Interested') && ['not interested', 'closed lost'].includes(raw.toLowerCase())) return 'Not Interested';
  return '';
}

function taskContext(input = {}, { inferNextTaskType = true } = {}) {
  const rawType = input.task_type ?? input.activity_type ?? input.current_task_type ?? input.follow_up_type ?? input.type;
  const taskType = canonicalTaskType(rawType);
  if (clean(rawType) && !taskType) throw new Error('Choose a valid task type.');

  // Scheduling commands infer the pending reminder type from the selected
  // task. Editing a completed/recent activity opts out of that inference so
  // its task metadata cannot silently rewrite the pending reminder.
  const rawNextType = input.next_task_type ?? input.next_follow_up_type ?? (inferNextTaskType ? (input.task_type ?? input.follow_up_type ?? input.type) : '');
  const nextTaskType = clean(rawNextType) ? canonicalTaskType(rawNextType) : (inferNextTaskType ? taskType : '');
  if (clean(rawNextType) && !nextTaskType) throw new Error('Choose a valid next task type.');

  const rawChannel = input.task_channel ?? input.channel ?? '';
  const taskChannel = canonicalTaskChannel(rawChannel || (taskType === 'Message' ? rawType : ''));
  if (clean(rawChannel) && !taskChannel) throw new Error('Choose WhatsApp, SMS, Email, or Catalogue as the message channel.');
  if (taskChannel && taskType && taskType !== 'Message') throw new Error('A message channel can only be used with the Message task type.');
  if (taskType === 'Message' && !taskChannel) throw new Error('Choose WhatsApp, SMS, Email, or Catalogue as the message channel.');

  const rawSubtype = input.task_subtype ?? '';
  const rawOutcome = input.task_outcome ?? input.outcome ?? '';
  const restrictedOutcomes = TASK_OUTCOMES[taskType];
  const explicitOutcome = clean(rawOutcome);
  const restrictedValue = explicitOutcome || (clean(rawSubtype).toLowerCase() !== String(taskType).toLowerCase() ? clean(rawSubtype) : '');
  const canonicalRestricted = restrictedOutcomes ? canonicalTaskOutcome(restrictedValue, taskType) : '';
  if (restrictedValue && restrictedOutcomes && !canonicalRestricted) throw new Error(`Choose a valid ${taskType} outcome.`);
  const taskOutcome = restrictedOutcomes ? canonicalRestricted : clean(rawOutcome);
  const callState = taskType === 'Call' ? lookup(CALL_STATES, rawSubtype) : '';
  const taskSubtype = taskType === 'Message'
    ? taskChannel
    : taskType === 'Call' && explicitOutcome && callState
      ? callState
      : (canonicalRestricted || clean(rawSubtype));

  const managerRemarks = clean(input.manager_remarks, 2000);
  const context = {};
  if (taskType) context.task_type = taskType;
  if (taskSubtype) context.task_subtype = taskSubtype;
  if (taskChannel) context.task_channel = taskChannel;
  if (taskOutcome) context.task_outcome = taskOutcome;
  if (nextTaskType) context.next_task_type = nextTaskType;
  if (managerRemarks) context.manager_remarks = managerRemarks;
  return context;
}

function assertManagerRemarksAccess(context, actor = {}) {
  if (!context?.manager_remarks) return;
  if (!['super_admin', 'sales_manager'].includes(actor.role)) {
    throw new Error('Only managers can add manager remarks.');
  }
}

function activityTypeForTask(context, contacted) {
  if (context?.task_type) return context.task_type;
  return contacted ? 'Customer contacted' : 'Note added';
}

function metadataForTask(context = {}) {
  return Object.fromEntries(Object.entries(context).filter(([key, value]) => key.startsWith('task_') || key === 'next_task_type' || key === 'manager_remarks').filter(([, value]) => value !== ''));
}

module.exports = {
  TASK_TYPES,
  TASK_CHANNELS,
  CALL_STATES,
  TASK_OUTCOMES,
  canonicalTaskType,
  taskTypeAliases,
  canonicalTaskChannel,
  canonicalTaskOutcome,
  taskContext,
  assertManagerRemarksAccess,
  activityTypeForTask,
  metadataForTask
};
