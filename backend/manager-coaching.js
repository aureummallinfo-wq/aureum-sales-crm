const PRIORITIES = Object.freeze(['low', 'normal', 'high', 'urgent']);
const STATUSES = Object.freeze(['pending', 'in_progress', 'completed', 'overdue']);
const METRICS = Object.freeze([
  'assigned_leads', 'contact_coverage', 'art_percent', 'overdue_follow_ups',
  'closed_won', 'not_interested', 'call', 'message', 'arrange_meeting', 'meet_client', 'follow_ups'
]);

class CoachingInputError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'CoachingInputError';
    this.code = 'COACHING_INPUT_INVALID';
    this.field = field;
  }
}

function normalizeCoachingAction(input = {}) {
  const agentId = String(input.agentId || input.agent_id || '').trim();
  const metricKey = String(input.metricKey || input.metric_key || '').trim();
  const actionText = String(input.actionText || input.action_text || '').trim();
  const priority = String(input.priority || 'normal').toLowerCase();
  const dueDate = String(input.dueDate || input.due_date || '').trim();
  if (!agentId) throw new CoachingInputError('Choose a sales agent.', 'agentId');
  if (!METRICS.includes(metricKey)) throw new CoachingInputError('Choose a supported report metric.', 'metricKey');
  if (!actionText || actionText.length > 2000) throw new CoachingInputError('Action details must be between 1 and 2,000 characters.', 'actionText');
  if (!PRIORITIES.includes(priority)) throw new CoachingInputError('Choose a supported priority.', 'priority');
  const parsedDueDate = /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? new Date(`${dueDate}T00:00:00Z`) : null;
  if (!parsedDueDate || Number.isNaN(parsedDueDate.getTime()) || parsedDueDate.toISOString().slice(0, 10) !== dueDate) {
    throw new CoachingInputError('Choose a valid due date in YYYY-MM-DD format.', 'dueDate');
  }
  return {
    agentId,
    metricKey,
    metricValue: input.metricValue ?? input.metric_value ?? null,
    reportSnapshotId: String(input.reportSnapshotId || input.report_snapshot_id || '').trim() || null,
    actionText,
    priority,
    dueDate
  };
}

function transitionCoachingAction(action, nextStatus, actorRole) {
  const current = String(action?.status || '').toLowerCase();
  const next = String(nextStatus || '').toLowerCase();
  if (!STATUSES.includes(current) || !STATUSES.includes(next)) throw new CoachingInputError('Unsupported coaching action status.', 'status');
  if (current === 'completed' && next !== 'completed' && !['super_admin', 'sales_manager', 'project_manager'].includes(actorRole)) {
    throw new CoachingInputError('Only a manager can reopen a completed action.', 'status');
  }
  const allowed = {
    pending: ['in_progress', 'completed'],
    in_progress: ['completed', 'pending'],
    overdue: ['in_progress', 'completed', 'pending'],
    completed: ['pending']
  };
  if (current !== next && !allowed[current].includes(next)) throw new CoachingInputError('That status change is not allowed.', 'status');
  return next;
}

function effectiveCoachingStatus(action, now = new Date()) {
  if (action?.status === 'completed') return 'completed';
  if (action?.status === 'overdue') return 'overdue';
  const dueDate = String(action?.due_date || action?.dueDate || '');
  const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return dueDate && dueDate < localToday ? 'overdue' : action?.status || 'pending';
}

module.exports = { CoachingInputError, METRICS, PRIORITIES, STATUSES, effectiveCoachingStatus, normalizeCoachingAction, transitionCoachingAction };
