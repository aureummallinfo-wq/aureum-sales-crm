const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

test('Task Centre CORS preflight permits reliability headers', { timeout: 30_000 }, async t => {
  const api = await startApiServer(t);
  const response = await api.request('/api/follow-ups/followup_001/task-centre', {
    method: 'OPTIONS',
    headers: {
      origin: 'http://crm.test',
      host: 'crm.test',
      'access-control-request-method': 'PATCH',
      'access-control-request-headers': 'content-type,idempotency-key,if-match'
    }
  });
  assert.equal(response.response.status, 204, response.text);
  const allowed = String(response.response.headers.get('access-control-allow-headers') || '').toLowerCase();
  assert.match(allowed, /idempotency-key/);
  assert.match(allowed, /if-match/);
});

test('memory Task Centre replays the same key once and rejects a changed payload', { timeout: 30_000 }, async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (route, { method = 'GET', body, idempotencyKey, ifMatch } = {}) => api.request(route, {
    method,
    headers: {
      cookie,
      'content-type': 'application/json',
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      ...(ifMatch ? { 'if-match': `"${ifMatch}"` } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });

  const list = await request('/api/follow-ups/my');
  const row = list.body.data.find(item => item.status === 'Overdue');
  assert.ok(row, 'the memory fixture must expose an overdue follow-up');
  const before = await request(`/api/follow-ups/${row.id}`);
  assert.equal(before.response.status, 200);
  const beforeHistoryLength = before.body.data.metadata?.reschedule_history?.length || 0;
  const payload = {
    recent: {
      task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy',
      notes: 'The customer line was busy.'
    },
    next: {
      task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later',
      notes: 'Try the customer again.', due_date: '2099-12-28', due_time: '14:30'
    }
  };
  const idempotencyKey = 'memory-task-centre-replay-001';
  const requestOptions = {
    method: 'PATCH', body: payload, idempotencyKey, ifMatch: row.updated_at
  };

  const first = await request(`/api/follow-ups/${row.id}/task-centre`, requestOptions);
  assert.equal(first.response.status, 200);
  assert.equal(first.body.data.idempotent_replay, false);
  assert.equal(first.body.meta.idempotentReplay, false);
  assert.ok(first.body.data.command_id);
  assert.equal(first.body.meta.commandId, first.body.data.command_id);
  assert.equal(first.body.data.due_date, '2099-12-28');
  assert.equal(first.body.data.due_time, '14:30');

  const replay = await request(`/api/follow-ups/${row.id}/task-centre`, requestOptions);
  assert.equal(replay.response.status, 200);
  assert.equal(replay.body.data.idempotent_replay, true);
  assert.equal(replay.body.meta.idempotentReplay, true);
  assert.equal(replay.body.data.command_id, first.body.data.command_id);
  assert.equal(replay.body.meta.commandId, first.body.meta.commandId);
  assert.equal(replay.body.data.updated_at, first.body.data.updated_at);
  assert.equal(replay.body.data.due_date, first.body.data.due_date);
  assert.equal(replay.body.data.due_time, first.body.data.due_time);

  const afterReplay = await request(`/api/follow-ups/${row.id}`);
  assert.equal(afterReplay.body.activity.length, before.body.activity.length + 1);
  assert.equal(afterReplay.body.notes.length, before.body.notes.length + 1);
  assert.equal(afterReplay.body.timeline.length, before.body.timeline.length + 1);
  assert.equal(afterReplay.body.data.metadata.reschedule_history.length, beforeHistoryLength + 1);

  const conflict = await request(`/api/follow-ups/${row.id}/task-centre`, {
    ...requestOptions,
    body: {
      ...payload,
      next: { ...payload.next, notes: 'This is a different command payload.' }
    }
  });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.body.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(conflict.body.retryable, false);

  const afterConflict = await request(`/api/follow-ups/${row.id}`);
  assert.equal(afterConflict.body.data.updated_at, afterReplay.body.data.updated_at);
  assert.equal(afterConflict.body.data.due_date, afterReplay.body.data.due_date);
  assert.equal(afterConflict.body.data.due_time, afterReplay.body.data.due_time);
  assert.equal(afterConflict.body.activity.length, afterReplay.body.activity.length);
  assert.equal(afterConflict.body.notes.length, afterReplay.body.notes.length);
  assert.equal(afterConflict.body.timeline.length, afterReplay.body.timeline.length);
  assert.equal(afterConflict.body.data.metadata.reschedule_history.length, afterReplay.body.data.metadata.reschedule_history.length);
});

test('memory Task Centre reactivates the existing due notification when the schedule is unchanged', { timeout: 30_000 }, async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (route, { method = 'GET', body, idempotencyKey, ifMatch } = {}) => api.request(route, {
    method,
    headers: {
      cookie,
      'content-type': 'application/json',
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      ...(ifMatch ? { 'if-match': `"${ifMatch}"` } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });

  const list = await request('/api/follow-ups/my');
  const row = list.body.data.find(item => item.status === 'Overdue');
  assert.ok(row, 'the memory fixture must expose an overdue follow-up');

  const dueDate = '2099-12-29';
  const dueTime = '15:45';
  const payload = {
    recent: {
      task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected',
      notes: 'Reached the customer and confirmed the callback.'
    },
    next: {
      task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later',
      notes: 'Keep the agreed callback.', due_date: dueDate, due_time: dueTime
    }
  };

  const first = await request(`/api/follow-ups/${row.id}/task-centre`, {
    method: 'PATCH', body: payload, idempotencyKey: 'memory-same-schedule-first', ifMatch: row.updated_at
  });
  assert.equal(first.response.status, 200, first.text);

  const dedupeKey = `follow_up_due:${row.id}:${dueDate}:${dueTime}`;
  const afterFirst = await request('/api/notifications');
  const firstMatches = afterFirst.body.data.filter(item => item.dedupe_key === dedupeKey);
  assert.equal(firstMatches.length, 1, 'the first save must create one due notification for the commitment');
  assert.equal(firstMatches[0].is_read, false);

  const markedRead = await request(`/api/notifications/${firstMatches[0].id}/read`, { method: 'PATCH' });
  assert.equal(markedRead.response.status, 200, markedRead.text);
  assert.equal(markedRead.body.data.is_read, true);

  const second = await request(`/api/follow-ups/${row.id}/task-centre`, {
    method: 'PATCH',
    body: {
      ...payload,
      recent: { ...payload.recent, notes: 'Recorded another successful conversation without moving the callback.' }
    },
    idempotencyKey: 'memory-same-schedule-second',
    ifMatch: first.body.data.updated_at
  });
  assert.equal(second.response.status, 200, second.text);

  const afterSecond = await request('/api/notifications');
  const secondMatches = afterSecond.body.data.filter(item => item.dedupe_key === dedupeKey);
  assert.equal(secondMatches.length, 1, 'saving the same commitment must not create a duplicate notification');
  assert.equal(secondMatches[0].is_read, false, 'the same due notification must become unread again');
});
