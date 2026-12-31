import type { NotificationItem, User } from '@/types/api';

export function notificationQueryKey(user: User | null) {
  return ['notifications', user?.id || null, user?.role || null] as const;
}

export function isLeadReminderEvent(item: NotificationItem) {
  return ['lead_response_due_soon', 'lead_response_overdue', 'lead_needs_attention'].includes(item.event_type || '');
}

export function isActionableLeadReminder(item: NotificationItem): item is NotificationItem & { lead_id: string } {
  const expectedType = item.event_type === 'lead_needs_attention' ? 'lead_attention' : 'lead_assignment_response';
  return isLeadReminderEvent(item) && item.related_entity_type === expectedType &&
    item.action_required === true && typeof item.lead_id === 'string' && item.lead_id.length > 0;
}

export function routeForNotification(item: NotificationItem) {
  // Reminder related_entity_id is the internal assignment/lead UUID, not the public route ID.
  if (isLeadReminderEvent(item)) return isActionableLeadReminder(item) ? `/lead/${encodeURIComponent(item.lead_id)}` : null;
  if (!item.related_entity_id) return null;
  const id = encodeURIComponent(item.related_entity_id);
  if (item.related_entity_type === 'lead') return `/lead/${id}`;
  if (item.related_entity_type === 'customer') return `/customer/${id}`;
  if (item.related_entity_type === 'follow_up') return `/follow-up/${id}`;
  if (item.related_entity_type === 'task') return '/(tabs)/tasks';
  return null;
}
