const dates = require('../frontend/features/follow-ups/utils/followup-overdue-utils');

// The command cards describe actionable reminders in Pakistan time.
function followUpDateBucket(item, now = new Date()) {
  const status = item.lifecycle_status || item.status || 'Pending';
  if (['Completed', 'Cancelled'].includes(status) || item.completed_at) return '';
  const storedInstant = item.due_at ? Date.parse(item.due_at) : NaN;
  const instant = Number.isFinite(storedInstant) ? storedInstant : dates.toInstant(item.due_date, item.due_time);
  if (!Number.isFinite(instant)) return '';
  if (instant <= now.getTime()) return 'overdue';
  const today = dates.todayInTimezone(now);
  const tomorrow = dates.todayInTimezone(new Date(now.getTime() + 86400000));
  const dueDay = dates.todayInTimezone(new Date(instant));
  if (dueDay === today) return 'today';
  if (dueDay === tomorrow) return 'tomorrow';
  return '';
}

module.exports = { followUpDateBucket };
