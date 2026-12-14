const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApiServer } = require('../helpers/api-test-server');

test('memory evidence upload times out stalled bodies and removes partial files', async t => {
  const evidenceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aureum-api-evidence-timeout-'));
  t.after(() => fs.rmSync(evidenceRoot, { recursive: true, force: true }));
  const api = await startApiServer(t, { env: {
    AUREUM_FOLLOWUP_EVIDENCE_DIR: evidenceRoot,
    AUREUM_FOLLOWUP_EVIDENCE_UPLOAD_DEADLINE_MS: '80'
  } });
  const cookie = await api.login('adan@aureum.com');
  const list = await api.request('/api/follow-ups/my', { headers: { cookie } });
  const row = list.body.data.find(item => item.status === 'Overdue');
  assert.ok(row);

  const result = await new Promise((resolve, reject) => {
    let settled = false;
    const request = api.rawRequest(`/api/follow-ups/${row.id}/evidence`, {
      method: 'POST',
      headers: {
        cookie,
        'content-type': 'image/png',
        'x-aureum-file-name': encodeURIComponent('stalled meeting.png')
      }
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        request.destroy();
        const text = Buffer.concat(chunks).toString();
        resolve({ status: response.statusCode, body: JSON.parse(text) });
      });
    });
    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      request.destroy();
      reject(new Error('Stalled evidence upload did not reach its server deadline.'));
    }, 3000);
    request.once('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      reject(error);
    });
    request.write(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    // Deliberately do not end the body. The server must enforce its own
    // upload deadline instead of inheriting the shorter database deadline.
  });

  assert.equal(result.status, 408);
  assert.equal(result.body.code, 'UPLOAD_TIMEOUT');
  assert.equal(fs.readdirSync(evidenceRoot).some(name => name.endsWith('.part')), false);
  assert.equal(fs.readdirSync(evidenceRoot).length, 0);
});

test('canonical task metadata survives the note API, reminder row, and activity history', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const list = await request('/api/follow-ups/my');
  const row = list.body.data.find(item => item.status === 'Overdue');
  assert.ok(row);

  const payload = {
    note: 'Customer answered and requested another call.\nSale Remarks: Share the revised plan.',
    customer_contacted: 'true',
    next_followup_days: 'custom',
    next_due_date: '2099-11-21',
    next_due_time: '15:30',
    type: 'Call',
    follow_up_type: 'Call',
    task_type: 'Call',
    task_subtype: 'Connected',
    task_outcome: 'Connected'
  };
  const saved = await request(`/api/follow-ups/${row.id}/notes`, 'POST', payload);
  assert.equal(saved.response.status, 201);
  assert.equal(saved.body.data.follow_up_type, 'Call');
  assert.equal(saved.body.data.task_type, 'Call');
  assert.equal(saved.body.data.task_subtype, 'Connected');
  assert.equal(saved.body.data.task_outcome, 'Connected');
  assert.equal(saved.body.data.next_task_type, 'Call');

  const detail = await request(`/api/follow-ups/${row.id}`);
  assert.equal(detail.body.activity[0].activity_type, 'Call');
  assert.equal(detail.body.activity[0].metadata.task_type, 'Call');
  assert.equal(detail.body.activity[0].metadata.task_outcome, 'Connected');
});

test('a legacy pending WhatsApp task survives its first Recent Task edit', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const legacy = (await request('/api/follow-ups/my')).body.data.find(item => item.follow_up_type === 'WhatsApp');
  assert.ok(legacy);
  assert.equal(legacy.next_task_type, 'Message');
  assert.equal(legacy.next_task_channel, 'WhatsApp');

  const updated = await request(`/api/follow-ups/${legacy.id}`, 'PATCH', {
    notes: 'Customer answered the recent call.', task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected'
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.data.task_type, 'Call');
  assert.equal(updated.body.data.task_channel, undefined);
  assert.equal(updated.body.data.next_task_type, 'Message');
  assert.equal(updated.body.data.next_task_channel, 'WhatsApp');
});

test('Task Centre saves Recent and Next sections together with independent metadata', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const row = (await request('/api/follow-ups/my')).body.data.find(item => item.status === 'Overdue');
  const saved = await request(`/api/follow-ups/${row.id}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Customer answered the recent call.' },
    next: { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Delivered', notes: 'Send the revised installment reminder.', due_date: '2099-12-21', due_time: '14:30', followup_tags: ['Follow-up'] }
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.body.data.task_type, 'Call');
  assert.equal(saved.body.data.task_outcome, 'Connected');
  assert.equal(saved.body.data.next_task_type, 'Message');
  assert.equal(saved.body.data.next_task_channel, 'SMS');
  assert.equal(saved.body.data.next_task_outcome, 'Delivered');
  assert.equal(saved.body.data.next_task_notes, 'SMS was delivered to the customer.\nSales Remarks: Send the revised installment reminder.');
  assert.equal(saved.body.data.due_date, '2099-12-21');
  assert.equal(saved.body.data.due_time, '14:30');
});

test('Task Centre ignores retired user followup_tags while saving the Next Task', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const before = (await request('/api/follow-ups/my')).body.data.find(item => item.status === 'Overdue');
  const saved = await request(`/api/follow-ups/${before.id}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Customer contacted.' },
    next: { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Send this reminder.', due_date: '2099-12-21', due_time: '14:30', followup_tags: ['Invalid'] }
  });
  assert.equal(saved.response.status, 200);
  const after = (await request(`/api/follow-ups/${before.id}`)).body.data;
  assert.equal(after.next_task_type, 'Message');
  assert.equal(after.due_date, '2099-12-21');
  assert.equal(after.due_time, '14:30');
  assert.equal((after.followup_tags || []).includes('Invalid'), false);
});

test('Task Centre rejects a terminal future outcome from a stale client without a partial save', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const before = (await request('/api/follow-ups/my')).body.data.find(item => item.status === 'Overdue');
  const rejected = await request(`/api/follow-ups/${before.id}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'This must roll back.' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not interested', notes: 'Do not schedule this.', due_date: '2099-12-22', due_time: '15:45', followup_tags: ['Follow-up'] }
  });
  assert.equal(rejected.response.status, 422);
  assert.match(rejected.body.error, /cannot be scheduled as a future task/i);
  const after = (await request(`/api/follow-ups/${before.id}`)).body.data;
  assert.equal(after.task_type, before.task_type);
  assert.equal(after.next_task_type, before.next_task_type);
  assert.equal(after.due_date, before.due_date);
  assert.equal(after.due_time, before.due_time);
  assert.equal(after.notes, before.notes);
});

test('Task Centre Not Interested saves Recent history and atomically cancels Next', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const row = (await request('/api/follow-ups/my')).body.data.find(item => item.status === 'Overdue');
  const saved = await request(`/api/follow-ups/${row.id}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not Interested', notes: 'Customer confirmed they are not interested.' },
    next: null
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.body.data.lifecycle_status, 'Cancelled');
  assert.equal(saved.body.data.task_outcome, 'Not Interested');
  assert.equal(saved.body.data.next_task_type, undefined);
  assert.equal(saved.body.data.next_task_notes, undefined);
  const customer = await request(`/api/customers/${row.customer_id}`);
  const lead = await request(`/api/leads/${row.lead_id}`);
  assert.equal(customer.body.data.customer_status, 'Not Interested');
  assert.equal(lead.body.data.status, 'Not Interested');
});

test('completed and cancelled follow-ups reject every Task Centre mutation without changing closed records', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const rows = (await request('/api/follow-ups/my')).body.data.filter(item => item.status === 'Overdue');
  const row = rows[0];
  const completed = await request(`/api/follow-ups/${row.id}/complete`, 'PATCH', { completion_note: 'Completed before the stale save.' });
  assert.equal(completed.response.status, 200);
  const closedBefore = (await request(`/api/follow-ups/${row.id}`)).body.data;
  const rejected = await request(`/api/follow-ups/${row.id}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Do not overwrite the closed record.' },
    next: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later', notes: 'Do not schedule this.', due_date: '2099-12-23', due_time: '15:45', followup_tags: ['Follow-up'] }
  });
  assert.equal(rejected.response.status, 409);
  assert.match(rejected.body.error, /follow-up is closed/i);
  const rejectedTerminal = await request(`/api/follow-ups/${row.id}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not Interested', notes: 'Do not close the relationship from a completed record.' },
    next: null
  });
  assert.equal(rejectedTerminal.response.status, 409);
  assert.match(rejectedTerminal.body.error, /follow-up is closed/i);
  const after = (await request(`/api/follow-ups/${row.id}`)).body.data;
  assert.equal(after.lifecycle_status, 'Completed');
  assert.equal(after.notes, closedBefore.notes);
  assert.equal(after.due_date, closedBefore.due_date);
  assert.equal(after.due_time, closedBefore.due_time);

  const cancelledRow = rows[1];
  assert.ok(cancelledRow, 'fixture must expose a second follow-up for the Cancelled guard');
  const cancelled = await request(`/api/follow-ups/${cancelledRow.id}/cancel`, 'PATCH', { reason: 'Cancelled before the stale save.' });
  assert.equal(cancelled.response.status, 200);
  const cancelledBefore = (await request(`/api/follow-ups/${cancelledRow.id}`)).body.data;
  const cancelledTerminal = await request(`/api/follow-ups/${cancelledRow.id}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not Interested', notes: 'Do not close the relationship from a cancelled record.' },
    next: null
  });
  assert.equal(cancelledTerminal.response.status, 409);
  assert.match(cancelledTerminal.body.error, /follow-up is closed/i);
  const cancelledAfter = (await request(`/api/follow-ups/${cancelledRow.id}`)).body.data;
  assert.equal(cancelledAfter.lifecycle_status, 'Cancelled');
  assert.equal(cancelledAfter.notes, cancelledBefore.notes);
  assert.equal(cancelledAfter.task_outcome, cancelledBefore.task_outcome);
});

test('recent task PATCH preserves call state and detailed result without completing the reminder', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const row = (await request('/api/follow-ups/my')).body.data.find(item => item.status === 'Overdue');
  assert.ok(row);
  const pending = await request(`/api/follow-ups/${row.id}`, 'PATCH', { next_task_type: 'Meet client' });
  assert.equal(pending.response.status, 200);
  assert.equal(pending.body.data.follow_up_type, 'Meeting');
  const pendingType = pending.body.data.follow_up_type;
  const invalidMessage = await request(`/api/follow-ups/${row.id}`, 'PATCH', {
    notes: 'This invalid result must not be saved.',
    task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Opened'
  });
  assert.equal(invalidMessage.response.status, 422);
  assert.match(invalidMessage.body.error, /valid SMS message result/);
  const messageNote = 'WhatsApp message was sent to the customer via WhatsApp.\nSales Remarks: Payment plan shared.';
  const message = await request(`/api/follow-ups/${row.id}`, 'PATCH', {
    notes: 'Payment plan shared.',
    task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Sent',
    follow_up_type: 'WhatsApp'
  });
  assert.equal(message.response.status, 200);
  assert.equal(message.body.data.follow_up_type, pendingType);
  assert.equal(message.body.data.task_channel, 'WhatsApp');
  assert.equal(message.body.data.notes, messageNote);
  const response = await request(`/api/follow-ups/${row.id}`, 'PATCH', {
    notes: 'Customer answered and requested the revised payment plan.',
    task_type: 'Call',
    task_subtype: 'Answered',
    task_outcome: 'Payment-plan discussion',
    follow_up_type: 'Call'
  });
  assert.equal(response.response.status, 200);
  assert.equal(response.body.data.task_type, 'Call');
  assert.equal(response.body.data.task_subtype, 'Answered');
  assert.equal(response.body.data.task_outcome, 'Payment-plan discussion');
  assert.equal(response.body.data.task_channel, undefined);
  assert.equal(response.body.data.follow_up_type, pendingType);
  assert.equal(response.body.data.lifecycle_status, 'Overdue');
  const detail = await request(`/api/follow-ups/${row.id}`);
  assert.equal(detail.body.activity[0].activity_type, 'Follow-up updated');
  assert.equal(detail.body.activity[0].metadata.task_subtype, 'Answered');
  assert.equal(detail.body.activity[0].metadata.task_outcome, 'Payment-plan discussion');
  assert.equal(detail.body.activity[0].metadata.task_channel, undefined);
  const messageActivity = detail.body.activity.find(item => item.metadata?.task_channel === 'WhatsApp');
  assert.equal(messageActivity.description, messageNote);

  const pendingSms = await request(`/api/follow-ups/${row.id}/notes`, 'POST', {
    note: 'Send the installment reminder.', customer_contacted: 'true', next_followup_days: 'custom',
    next_due_date: '2099-11-22', next_due_time: '16:00', task_type: 'Message', task_subtype: 'SMS',
    task_channel: 'SMS', task_outcome: 'Delivered', type: 'SMS', follow_up_type: 'SMS'
  });
  assert.equal(pendingSms.response.status, 201);
  assert.equal(pendingSms.body.data.next_task_channel, 'SMS');
  assert.equal(pendingSms.body.data.next_task_outcome, 'Delivered');
  const recentCall = await request(`/api/follow-ups/${row.id}`, 'PATCH', {
    notes: 'Customer answered the recent call.', task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected'
  });
  assert.equal(recentCall.response.status, 200);
  assert.equal(recentCall.body.data.task_type, 'Call');
  assert.equal(recentCall.body.data.task_channel, undefined);
  assert.equal(recentCall.body.data.follow_up_type, 'Message');
  assert.equal(recentCall.body.data.next_task_channel, 'SMS');
  assert.equal(recentCall.body.data.next_task_outcome, 'Delivered');
});

test('sales agents cannot write protected manager remarks', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const row = (await request('/api/follow-ups/my')).body.data.find(item => item.status === 'Overdue');
  const response = await request(`/api/follow-ups/${row.id}/notes`, 'POST', {
    note: 'Attempted protected remark.',
    customer_contacted: 'false',
    next_followup_days: 'none',
    manager_remarks: 'This must not be accepted from an agent.'
  });
  assert.equal(response.response.status, 422);
  assert.match(response.body.error, /Only managers/);
});

test('Not Interested visit outcome completes atomically and returns success', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const row = (await request('/api/follow-ups/my')).body.data.find(item => item.status === 'Overdue');
  const response = await request(`/api/follow-ups/${row.id}/notes`, 'POST', {
    note: 'Customer confirmed they are not interested.',
    customer_contacted: 'true',
    next_followup_days: 'custom',
    next_due_date: '2000-01-01',
    next_due_time: '00:00',
    task_type: 'Meet client',
    task_subtype: 'Not Interested',
    task_outcome: 'Not Interested',
    follow_up_type: 'Site Visit Reminder'
  });
  assert.equal(response.response.status, 201);
  assert.equal(response.body.data.lifecycle_status, 'Cancelled');
  assert.equal(response.body.data.task_outcome, 'Not Interested');
  const customer = await request(`/api/customers/${row.customer_id}`);
  const lead = await request(`/api/leads/${row.lead_id}`);
  assert.equal(customer.body.data.customer_status, 'Not Interested');
  assert.equal(lead.body.data.status, 'Not Interested');
});

test('sales agents cannot write manager remarks when creating the next task', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (url, method = 'GET', body) => api.request(url, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const row = (await request('/api/follow-ups/my')).body.data[0];
  const before = await request(`/api/follow-ups/${row.id}`);
  const response = await request('/api/follow-ups', 'POST', {
    customer_id: row.customer_id,
    due_date: '2099-12-20', due_time: '10:30',
    task_type: 'Call', task_subtype: 'Connected', task_outcome: 'Connected',
    follow_up_type: 'Call', note: 'Next call.', manager_remarks: 'Protected manager text.'
  });
  assert.equal(response.response.status, 422);
  assert.match(response.body.error, /Only managers/);
  const after = await request(`/api/follow-ups/${row.id}`);
  assert.equal(after.body.data.due_date, before.body.data.due_date);
  assert.equal(after.body.data.due_time, before.body.data.due_time);
});
