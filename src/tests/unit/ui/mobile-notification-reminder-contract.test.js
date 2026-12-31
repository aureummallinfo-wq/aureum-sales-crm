'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../../../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');

test('native reminder routes through the public lead ID, not the internal related entity ID',()=>{
  const source=read('mobile/src/notifications/reminder.ts');
  assert.match(source,/\['lead_response_due_soon', 'lead_response_overdue', 'lead_needs_attention'\]/);
  assert.match(source,/expectedType.*'lead_attention' : 'lead_assignment_response'/);
  assert.match(source,/item\.related_entity_type === expectedType/);
  assert.match(source,/item\.action_required === true/);
  assert.match(source,/if \(isLeadReminderEvent\(item\)\) return isActionableLeadReminder\(item\) \? `\/lead\/\$\{encodeURIComponent\(item\.lead_id\)\}` : null/);
  assert.match(source,/\['notifications', user\?\.id \|\| null, user\?\.role \|\| null\]/);
});

test('native reminder always reauthorizes before routing, including already read reminders',()=>{
  const source=read('mobile/app/notifications.tsx');
  const readPath=source.indexOf('await apiFetch(`/api/notifications/\$\{encodeURIComponent(item.id)\}/read`');
  const detail=source.indexOf('await apiFetch<{ data: Lead }>(`/api/leads/\$\{encodeURIComponent(item.lead_id)\}`');
  const route=source.indexOf('if (route && activeSession.current === owner) router.push');
  assert.ok(readPath>0&&detail>readPath&&route>detail);
  assert.match(source,/if \(!item\.is_read \|\| actionable\)/);
  assert.match(source,/response\.data\?\.id !== item\.lead_id/);
  assert.match(source,/if \(activeSession\.current !== owner\) return/);
  assert.match(source,/if \(isLeadReminderEvent\(item\) && !actionable\) return/);
  assert.match(source,/queryKey: key/);
  assert.match(source,/ACTION PENDING/);
  assert.match(source,/Lead reminders pending/);
});

test('native bell keeps pending unread-independent reminder visibility on only the authorized notification feed',()=>{
  const source=read('mobile/src/components/ui.tsx');
  assert.match(source,/queryKey: notificationQueryKey\(user\)/);
  assert.match(source,/refetchInterval: foreground \? 30_000 : false/);
  assert.match(source,/refetchIntervalInBackground: false/);
  assert.match(source,/user && !notificationsQuery\.isError/);
  assert.match(source,/feed\?\.data\?\.some\(isActionableLeadReminder\)/);
  assert.match(source,/hasActiveReminder \? <View style=\{styles\.notificationReminderIndicator\}/);
  assert.doesNotMatch(source,/api\/leads\/action-(?:states|queue)/);
});
