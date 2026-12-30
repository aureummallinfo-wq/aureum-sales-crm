const crypto = require('node:crypto');
const { classifyQualifyingResponse } = require('./lead-response-accountability');

const REPORT_TIMEZONE = 'Asia/Karachi';
const RESPONSE_SLA_SECONDS = 24 * 60 * 60;
const WORKING_HOURS = Object.freeze({ start: 11, end: 21 });

const ACTIVITY_KEYS = Object.freeze({
  call: 'Call',
  message: 'Message',
  arrange_meeting: 'Arrange meeting',
  meet_client: 'Meet client',
  follow_ups: 'Follow-ups',
  unmapped: 'Unmapped'
});

const FOLLOW_UP_STATUSES = Object.freeze([
  'Pending',
  'Contacted',
  'Completed',
  'Overdue',
  'Missed',
  'Rescheduled',
  'Cancelled'
]);

const DATE_RANGES = Object.freeze(['all', 'today', 'yesterday', 'tomorrow', 'this_week', 'this_month', 'last_month', 'custom']);
const CLIENT_TYPES = Object.freeze(['all', 'local', 'international', 'unknown']);
const SORT_KEYS = Object.freeze(['overdue', 'assigned', 'contacted', 'artPercent', 'closedWon', 'notInterested', 'lastActivityAt', 'agent']);
const SORT_DIRECTIONS = Object.freeze(['asc', 'desc']);

class ReportFilterError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'ReportFilterError';
    this.code = 'REPORT_FILTER_INVALID';
    this.field = field;
  }
}

function normalizeText(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

function canonicalActivityKey(value) {
  const text = normalizeText(value);
  if (!text) return 'unmapped';
  if (/\b(call|phone)\b/.test(text)) return 'call';
  if (/\b(message|whatsapp|sms|email|catalog|catalogue)\b/.test(text)) return 'message';
  if (/\b(arrange|booking)\b.*\b(meeting|follow up|followup)\b|\bmeeting scheduled\b/.test(text)) return 'arrange_meeting';
  if (/\b(meet client|site visit|client visit|outdoor visit|company visit|visit completed)\b/.test(text)) return 'meet_client';
  if (/\b(follow up|followup|payment plan)\b/.test(text)) return 'follow_ups';
  return 'unmapped';
}

function activityMetadata(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value.metadata : null;
  if (!source) return {};
  if (typeof source === 'object' && !Array.isArray(source)) return source;
  try {
    const parsed = JSON.parse(String(source));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function workingActivityClassification(value) {
  const activity = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const rawType = activity.activity_type || activity.activityType || value;
  const type = normalizeText(rawType);
  const metadata = activityMetadata(activity);
  const taskType = normalizeText(metadata.task_type);
  const action = normalizeText(metadata.task_action);
  const subtype = normalizeText(metadata.task_subtype);
  const outcome = normalizeText(metadata.task_outcome);
  const terminal = normalizeText(metadata.terminal_status);

  const administrativeEvent = /\b(profile created|lead created|lead assigned|assigned|reassigned|status|tags? updated|import(?:ed)?|sync(?:ed)?|note added|scheduled|reminder|booking|duplicate webhook received)\b/.test(type)
    || /^(?:follow up|followup) (?:created|updated|rescheduled|combined|cancelled|canceled|missed|overdue|due|deleted|restored)$/.test(type)
    || /^(?:lead|customer) (?:updated|imported|merged|deleted)$/.test(type);
  if (administrativeEvent) {
    return { key: 'excluded', reason: 'system_or_scheduled' };
  }
  if (terminal || taskType === 'closed won' || type === 'closed won') return { key: 'excluded', reason: 'terminal' };
  if (taskType === 'call') return { key: 'call', reason: 'task_metadata' };
  if (taskType === 'message') return { key: 'message', reason: 'task_metadata' };
  if (['follow up', 'follow ups', 'followup'].includes(taskType)) return { key: 'follow_ups', reason: 'task_metadata' };
  if (taskType === 'meeting') {
    if (action === 'arrange meeting' || subtype === 'not interested client' || outcome === 'not interested') {
      return { key: 'excluded', reason: 'scheduled_or_terminal_meeting' };
    }
    if (/\b(outside|outdoor|site visit|client visit|meet client|visit completed)\b/.test(subtype)) {
      return { key: 'meet_client', reason: 'task_metadata' };
    }
    return { key: 'arrange_meeting', reason: 'task_metadata' };
  }

  if (/\bcustomer contacted\b/.test(type)) return { key: 'follow_ups', reason: 'legacy_contact' };
  if (/\b(call|phone)\b/.test(type)) return { key: 'call', reason: 'legacy_type' };
  if (/\b(message|whatsapp|sms|email|catalog|catalogue)\b/.test(type)) return { key: 'message', reason: 'legacy_type' };
  if (/\b(outside|outdoor|site visit|client visit|meet client|visit completed)\b/.test(type)) return { key: 'meet_client', reason: 'legacy_type' };
  if (/\b(meeting|meet)\b/.test(type)) return { key: 'arrange_meeting', reason: 'legacy_type' };
  if (/\b(follow up|followup|payment plan)\b/.test(type)) return { key: 'follow_ups', reason: 'legacy_type' };
  return { key: 'unmapped', reason: 'unknown' };
}

function canonicalWorkingActivityKey(value) {
  const key = workingActivityClassification(value).key;
  return ['call', 'message', 'arrange_meeting', 'meet_client', 'follow_ups'].includes(key) ? key : 'unmapped';
}

function uniqueSourceActivities(activities = []) {
  const seen = new Set();
  return activities.filter((activity, index) => {
    const id = String(activity?.id || '').trim();
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function qualifyingContactActivity(value) {
  return Boolean(classifyQualifyingResponse(typeof value === 'string' ? { activity_type: value } : value));
}

function roundPercent(numerator, denominator) {
  return denominator > 0 ? Number(((Number(numerator) / Number(denominator)) * 100).toFixed(1)) : 0;
}

function dateParts(value = new Date(), timezone = REPORT_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(value);
  const map = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function addDays(date, amount) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

function monthEnd(firstDay) {
  const value = new Date(`${firstDay}T00:00:00Z`);
  value.setUTCMonth(value.getUTCMonth() + 1);
  value.setUTCDate(0);
  return value.toISOString().slice(0, 10);
}

function reportDateBounds(filters = {}, now = new Date()) {
  const dateRange = String(filters.dateRange || 'this_month');
  if (!DATE_RANGES.includes(dateRange)) throw new ReportFilterError('Unknown report date range', 'dateRange');
  const today = dateParts(now);
  let startDate = today;
  let endDate = today;
  if (dateRange === 'all') {
    startDate = '1970-01-01';
    endDate = '2999-12-31';
  } else if (dateRange === 'yesterday') {
    startDate = endDate = addDays(today, -1);
  } else if (dateRange === 'tomorrow') {
    startDate = endDate = addDays(today, 1);
  } else if (dateRange === 'this_week') {
    const value = new Date(`${today}T00:00:00Z`);
    startDate = addDays(today, -((value.getUTCDay() + 6) % 7));
    endDate = addDays(startDate, 6);
  } else if (dateRange === 'this_month') {
    startDate = `${today.slice(0, 7)}-01`;
    endDate = monthEnd(startDate);
  } else if (dateRange === 'last_month') {
    const currentFirst = `${today.slice(0, 7)}-01`;
    const previousLast = addDays(currentFirst, -1);
    startDate = `${previousLast.slice(0, 7)}-01`;
    endDate = previousLast;
  } else if (dateRange === 'custom') {
    const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
    if (!valid(filters.startDate)) throw new ReportFilterError('startDate is required for a custom range', 'startDate');
    if (!valid(filters.endDate)) throw new ReportFilterError('endDate is required for a custom range', 'endDate');
    if (filters.endDate < filters.startDate) throw new ReportFilterError('endDate must be on or after startDate', 'endDate');
    startDate = filters.startDate;
    endDate = filters.endDate;
  }
  return {
    dateRange,
    startDate,
    endDate,
    startUtc: new Date(`${startDate}T00:00:00.000+05:00`).toISOString(),
    endUtcExclusive: new Date(`${addDays(endDate, 1)}T00:00:00.000+05:00`).toISOString(),
    timezone: REPORT_TIMEZONE
  };
}

function validateReportFilters(input = {}, { leadStatuses = [], leadSources = [] } = {}) {
  const filters = {
    dateRange: String(input.dateRange || 'this_month'),
    startDate: String(input.startDate || ''),
    endDate: String(input.endDate || ''),
    teamId: String(input.teamId || 'all'),
    agentId: String(input.agentId || 'all'),
    leadStatus: String(input.leadStatus || 'all'),
    leadSource: String(input.leadSource || 'all'),
    followUpStatus: String(input.followUpStatus || 'all'),
    clientType: String(input.clientType || 'all').toLowerCase(),
    city: String(input.city || 'all'),
    sortBy: String(input.sortBy || 'overdue'),
    sortDirection: String(input.sortDirection || 'desc').toLowerCase()
  };
  reportDateBounds(filters);
  if (!CLIENT_TYPES.includes(filters.clientType)) throw new ReportFilterError('Unknown client type', 'clientType');
  if (!SORT_KEYS.includes(filters.sortBy)) throw new ReportFilterError('Unknown report sort key', 'sortBy');
  if (!SORT_DIRECTIONS.includes(filters.sortDirection)) throw new ReportFilterError('Unknown report sort direction', 'sortDirection');
  if (filters.followUpStatus !== 'all' && !FOLLOW_UP_STATUSES.includes(filters.followUpStatus)) throw new ReportFilterError('Unknown follow-up status', 'followUpStatus');
  if (filters.leadStatus !== 'all' && leadStatuses.length && !leadStatuses.includes(filters.leadStatus)) throw new ReportFilterError('Unknown lead status', 'leadStatus');
  if (filters.leadSource !== 'all' && leadSources.length && !leadSources.includes(filters.leadSource)) throw new ReportFilterError('Unknown lead source', 'leadSource');
  return filters;
}

function activityMetrics(activities = [], leads = [], { slaSeconds = RESPONSE_SLA_SECONDS } = {}) {
  const byType = Object.fromEntries(Object.keys(ACTIVITY_KEYS).map(key => [key, 0]));
  const leadById = new Map(leads.flatMap(lead => {
    const id = String(lead.id || lead.lead_id || lead.leadId || '');
    return id ? [[id, lead]] : [];
  }));
  const qualifyingByLead = new Map();
  let lastActivityAt = null;
  for (const activity of activities) {
    // Performer activity remains independent of the current-owner cohort.
    // Use the same recorded-work taxonomy as the hourly Working report (not
    // legacy text matching of scheduled actions to performed categories).
    const key = canonicalWorkingActivityKey(activity);
    byType[key] += 1;
    const occurredAt = activity.created_at || activity.createdAt || activity.occurredAt;
    const occurredMs = Date.parse(occurredAt);
    if (!Number.isFinite(occurredMs)) continue;
    if (!lastActivityAt || occurredMs > Date.parse(lastActivityAt)) lastActivityAt = occurredAt;
    if (!qualifyingContactActivity(activity)) continue;
    const leadId = String(activity.lead_id || activity.leadId || '');
    const lead = leadById.get(leadId);
    if (!lead) continue;
    // Coverage is a numerator within the current-owner intake cohort, not
    // a performer total. A past owner's work does not establish this owner's
    // response. Without a proven assignment event we cannot infer an epoch;
    // these historical receipt-date metrics deliberately remain distinct
    // from assignment-response accountability.
    const ownerId = String(lead.assigned_agent_id || lead.assignedAgentId || '');
    const actorId = String(activity.agent_id || activity.agentId || activity.actor_user_id || activity.actorUserId || '');
    if (ownerId && ownerId !== actorId) continue;
    const receivedAt = lead.received_at || lead.receivedAt || lead.created_at || lead.createdAt;
    const receivedMs = Date.parse(receivedAt);
    if (Number.isFinite(receivedMs) && occurredMs < receivedMs) continue;
    const current = qualifyingByLead.get(leadId);
    if (!current || occurredMs < Date.parse(current)) qualifyingByLead.set(leadId, occurredAt);
  }
  const responseSeconds = [];
  for (const [leadId, firstContact] of qualifyingByLead) {
    const lead = leadById.get(leadId);
    const receivedAt = lead?.received_at || lead?.receivedAt || lead?.created_at || lead?.createdAt;
    const seconds = (Date.parse(firstContact) - Date.parse(receivedAt)) / 1000;
    if (Number.isFinite(seconds) && seconds >= 0) responseSeconds.push(seconds);
  }
  const withinSla = responseSeconds.filter(seconds => seconds <= slaSeconds).length;
  return {
    total: activities.length,
    byType,
    contactedLeadIds: [...qualifyingByLead.keys()],
    contactedLeads: qualifyingByLead.size,
    contactCoveragePercent: roundPercent(qualifyingByLead.size, leadById.size),
    // The legacy receipt-based SLA numerator/denominator measure only leads
    // with an observed response. Missing samples are not zero seconds or 0%.
    // These fields must not be used as all-assignment SLA compliance.
    responseMeasuredCount: responseSeconds.length,
    responseWithinSlaCount: withinSla,
    responseSlaRatePercent: responseSeconds.length ? roundPercent(withinSla, responseSeconds.length) : null,
    averageResponseSeconds: responseSeconds.length ? Math.round(responseSeconds.reduce((sum, value) => sum + value, 0) / responseSeconds.length) : null,
    responseSlaSeconds: slaSeconds,
    lastActivityAt
  };
}

function hourlyActivity(activities = [], { timezone = REPORT_TIMEZONE, startHour = WORKING_HOURS.start, endHour = WORKING_HOURS.end } = {}) {
  return workingActivitySnapshot(activities, { timezone, startHour, endHour }).rows;
}

function workingActivitySnapshot(activities = [], { timezone = REPORT_TIMEZONE, startHour = WORKING_HOURS.start, endHour = WORKING_HOURS.end } = {}) {
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' });
  const rows = Array.from({ length: endHour - startHour }, (_, index) => ({ hour: startHour + index, call: 0, meeting: 0, message: 0, visit: 0, followUps: 0, total: 0 }));
  const sourceActivities = uniqueSourceActivities(activities);
  let outsideWorkingHoursTotal = 0;
  let unmappedTotal = 0;
  let excludedSystemEventTotal = 0;
  let invalidTimestampTotal = 0;
  for (const activity of sourceActivities) {
    const classification = workingActivityClassification(activity);
    if (classification.key === 'excluded') {
      excludedSystemEventTotal += 1;
      continue;
    }
    if (classification.key === 'unmapped') {
      unmappedTotal += 1;
      continue;
    }
    const occurredAt = activity.created_at || activity.createdAt || activity.occurredAt;
    const date = new Date(occurredAt);
    if (!Number.isFinite(date.getTime())) {
      invalidTimestampTotal += 1;
      continue;
    }
    const hour = Number(formatter.formatToParts(date).find(part => part.type === 'hour')?.value);
    const row = rows.find(item => item.hour === hour);
    if (!row) {
      outsideWorkingHoursTotal += 1;
      continue;
    }
    const key = classification.key;
    if (key === 'call') row.call += 1;
    else if (key === 'message') row.message += 1;
    else if (key === 'arrange_meeting') row.meeting += 1;
    else if (key === 'meet_client') row.visit += 1;
    else if (key === 'follow_ups') row.followUps += 1;
    else continue;
    row.total += 1;
  }
  const workingTotal = rows.reduce((sum, row) => sum + row.total, 0);
  return {
    rows,
    workingTotal,
    inputSourceEventTotal: activities.length,
    uniqueSourceEventTotal: sourceActivities.length,
    rawSourceEventTotal: activities.length,
    mappedSourceEventTotal: workingTotal + outsideWorkingHoursTotal,
    outsideWorkingHoursTotal,
    unmappedTotal,
    excludedSystemEventTotal,
    invalidTimestampTotal,
    exactDuplicateIdTotal: Math.max(0, activities.length - sourceActivities.length),
    duplicateSourceEventTotal: Math.max(0, activities.length - sourceActivities.length),
    workingWindow: { timezone, startHour, endHour, startLocal: `${String(startHour).padStart(2, '0')}:00`, endLocal: `${String(endHour).padStart(2, '0')}:00` }
  };
}

function sortAgentRows(rows = [], sortBy = 'overdue', direction = 'desc') {
  const keyMap = {
    overdue: 'overdueFollowUps',
    assigned: 'assignedLeads',
    contacted: 'contactedLeads',
    artPercent: 'responseSlaRatePercent',
    closedWon: 'closedWonCount',
    notInterested: 'notInterestedCount',
    lastActivityAt: 'lastActivityAt',
    agent: 'agentName'
  };
  const key = keyMap[sortBy] || keyMap.overdue;
  const factor = direction === 'asc' ? 1 : -1;
  return [...rows].sort((left, right) => {
    if (key === 'responseSlaRatePercent' && (left[key] == null || right[key] == null)) {
      if (left[key] == null && right[key] != null) return 1;
      if (right[key] == null && left[key] != null) return -1;
    }
    const a = left[key] ?? '';
    const b = right[key] ?? '';
    const primary = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
    if (primary) return primary * factor;
    return String(left.agentName || '').localeCompare(String(right.agentName || ''));
  });
}

function snapshotIdentity() {
  return `sales-report-${crypto.randomUUID()}`;
}

module.exports = {
  ACTIVITY_KEYS,
  CLIENT_TYPES,
  DATE_RANGES,
  FOLLOW_UP_STATUSES,
  REPORT_TIMEZONE,
  RESPONSE_SLA_SECONDS,
  SORT_DIRECTIONS,
  SORT_KEYS,
  WORKING_HOURS,
  ReportFilterError,
  activityMetrics,
  canonicalActivityKey,
  canonicalWorkingActivityKey,
  hourlyActivity,
  qualifyingContactActivity,
  reportDateBounds,
  roundPercent,
  snapshotIdentity,
  sortAgentRows,
  workingActivitySnapshot,
  validateReportFilters
};
