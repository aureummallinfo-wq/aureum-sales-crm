const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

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
  assert.equal(pending.body.data.follow_up_type, 'Meet client');
  const pendingType = pending.body.data.follow_up_type;
  const message = await request(`/api/follow-ups/${row.id}`, 'PATCH', {
    notes: 'WhatsApp result recorded without changing the pending reminder.',
    task_type: 'Message', task_subtype: 'WhatsApp', task_channel: 'WhatsApp', task_outcome: 'Sent',
    follow_up_type: 'WhatsApp'
  });
  assert.equal(message.response.status, 200);
  assert.equal(message.body.data.follow_up_type, pendingType);
  assert.equal(message.body.data.task_channel, 'WhatsApp');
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
