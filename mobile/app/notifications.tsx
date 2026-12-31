import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { apiFetch } from '@/api/client';
import { Card, ErrorState, LoadingState, PageTitle, Screen, SecondaryButton, styles } from '@/components/ui';
import { Lead, NotificationItem } from '@/types/api';
import { queryClient } from '@/lib/query-client';

import { useSession } from '@/auth/session';
import { isActionableLeadReminder, isLeadReminderEvent, notificationQueryKey, routeForNotification } from '@/notifications/reminder';

export default function NotificationsScreen() {
  const { user } = useSession();
  const [filter, setFilter] = useState('All');
  const [opening, setOpening] = useState(false);
  const key = notificationQueryKey(user);
  const session = user ? JSON.stringify(key) : null;
  const activeSession = useRef<string | null>(null);
  useEffect(() => {
    activeSession.current = session;
    setOpening(false);
    return () => { activeSession.current = null; };
  }, [session]);
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => apiFetch<{ data: NotificationItem[]; unread?: number }>('/api/notifications', { signal }), enabled: Boolean(user) });
  if (!user) return <Screen><ErrorState message="Sign in to view notifications." /></Screen>;
  if (query.isLoading) return <LoadingState />;
  if (query.isError) return <Screen><ErrorState message="Notifications could not load." onRetry={() => { void query.refetch(); }} /></Screen>;
  const items = query.data?.data || [];
  const visibleItems = items.filter(item => {
    if (filter === 'All') return true;
    if (filter === 'Unread') return !item.is_read;
    if (filter === 'Lead reminders') return isLeadReminderEvent(item);
    const relatedType = String(item.related_entity_type || '').toLowerCase().replace(/-/g, '_');
    const eventType = String(item.event_type || '').toLowerCase().replace(/-/g, '_');
    return filter === 'Follow-ups' && (relatedType === 'follow_up' || eventType.startsWith('follow_up'));
  });
  async function markAllRead() {
    const owner = activeSession.current;
    if (!owner || owner !== session || opening) return;
    setOpening(true);
    try {
      await apiFetch('/api/notifications/read-all', { method: 'PATCH' });
      if (activeSession.current === owner) await queryClient.invalidateQueries({ queryKey: key });
    } catch {
      if (activeSession.current === owner) Alert.alert('Unable to mark notifications as read', 'Please try again.');
    } finally {
      if (activeSession.current === owner) setOpening(false);
    }
  }
  async function openNotification(item: NotificationItem) {
    const owner = activeSession.current;
    if (!owner || owner !== session || opening) return;
    setOpening(true);
    try {
      // Action reminders must be re-authorized even if already marked read.
      const actionable = isActionableLeadReminder(item);
      if (isLeadReminderEvent(item) && !actionable) return;
      if (!item.is_read || actionable) {
        await apiFetch(`/api/notifications/${encodeURIComponent(item.id)}/read`, { method: 'PATCH' });
        if (activeSession.current !== owner) return;
      }
      const route = routeForNotification(item);
      if (actionable) {
        const response = await apiFetch<{ data: Lead }>(`/api/leads/${encodeURIComponent(item.lead_id)}`);
        if (activeSession.current !== owner) return;
        if (response.data?.id !== item.lead_id) throw new Error('Lead unavailable.');
        // Do not open a stale React Query lead from before assignment changes.
        queryClient.setQueryData(['lead', item.lead_id], response);
      }
      if (activeSession.current !== owner) return;
      await queryClient.invalidateQueries({ queryKey: key });
      if (route && activeSession.current === owner) router.push(route as never);
    } catch {
      if (activeSession.current === owner) {
        Alert.alert('Notification unavailable', 'It may have changed. Please try again.');
        void queryClient.invalidateQueries({ queryKey: key });
      }
    } finally {
      if (activeSession.current === owner) setOpening(false);
    }
  }
  return <Screen refreshing={query.isRefetching} onRefresh={() => { void query.refetch(); }}>
    <PageTitle eyebrow="Workspace" title="Notifications" copy={`${query.data?.unread || 0} unread updates${items.some(isActionableLeadReminder) ? " · Lead reminders pending" : ""}`} />
    <View style={styles.filterRow}>{['All', 'Unread', 'Follow-ups', 'Lead reminders'].map(item => <SecondaryButton key={item} label={item} active={filter === item} onPress={() => setFilter(item)} />)}</View>
    {items.length ? <SecondaryButton label="Mark all as read" disabled={opening} onPress={() => { void markAllRead(); }} /> : null}
    <Card>{visibleItems.map(item => <Pressable key={item.id} disabled={opening} onPress={() => { void openNotification(item); }} style={[styles.row, !item.is_read && styles.notificationUnread]}><View style={styles.rowBody}><Text style={styles.rowTitle}>{item.title}</Text><Text style={styles.rowMeta}>{item.message || 'New CRM update'}</Text><Text style={styles.rowMeta}>{item.created_at ? new Date(item.created_at).toLocaleString() : 'Recent'}</Text></View>{isActionableLeadReminder(item) ? <Text style={styles.notificationMarker}>ACTION PENDING</Text> : !item.is_read ? <Text style={styles.notificationMarker}>NEW</Text> : null}</Pressable>)}{!visibleItems.length ? <Text style={styles.copy}>No notifications match this filter.</Text> : null}</Card>
  </Screen>;
}
