const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApiServer } = require('../helpers/api-test-server');

const nextTask = (date = '2099-12-30') => ({
  task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Asked to call later',
  notes: 'Call again after the client reviews the plan.', due_date: date, due_time: '14:30'
});
const recentTask = { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Spoke with the client about the project.' };

test('first Task Centre save handles an untagged lead, a linked customer, retries, and validation without duplicate tasks', async t => {
  const api = await startApiServer(t);
  const agent = await api.login('adan@aureum.com');
  const other = await api.login('saqib@aureum.com');
  const request = (route, { cookie = agent, method = 'GET', body, key } = {}) => api.request(route, {
    method, headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const newLead = await request('/api/leads', { method: 'POST', body: {
    full_name: 'First task prospect', phone: '+923001231231', interested_in: 'Apartment'
  } });
  assert.equal(newLead.response.status, 201, newLead.text);
  const leadId = newLead.body.data.id;
  assert.equal(newLead.body.data.customer_id, null);
  const endpoint = `/api/leads/${leadId}/task-centre`;
  const payload = { recent: recentTask, next: nextTask(), temperature: 'Hot' };

  const unauthorized = await request(endpoint, { cookie: other, method: 'POST', body: payload, key: 'first-other-agent' });
  assert.equal(unauthorized.response.status, 403);
  const missingKey = await request(endpoint, { method: 'POST', body: payload });
  assert.equal(missingKey.response.status, 422);
  assert.equal(missingKey.body.code, 'IDEMPOTENCY_KEY_REQUIRED');
  const invalidDate = await request(endpoint, { method: 'POST', body: { ...payload, next: nextTask('2000-01-01') }, key: 'first-invalid-date' });
  assert.equal(invalidDate.response.status, 422);
  assert.deepEqual((await request(`/api/leads/${leadId}/follow-ups`)).body.data, []);
  assert.equal((await request(`/api/leads/${leadId}`)).body.data.customer_id, null);

  const key = 'first-lead-save-1';
  const created = await request(endpoint, { method: 'POST', body: payload, key });
  assert.equal(created.response.status, 201, created.text);
  assert.equal(created.body.meta.idempotentReplay, false);
  assert.ok(created.body.meta.commandId);
  assert.equal(created.body.data.due_date, '2099-12-30');
  assert.equal(created.body.data.task_type, 'Call');
  assert.equal(created.body.data.next_task_type, 'Call');
  assert.equal((await request(`/api/leads/${leadId}`)).body.data.lead_temperature, 'hot');
  assert.ok((await request(`/api/leads/${leadId}`)).body.data.customer_id);
  const detail = await request(`/api/follow-ups/${created.body.data.id}`);
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.body.activity.length, 1);
  assert.equal(detail.body.notes.length, 0, 'the Recent task belongs in activity history, not customer notes');

  const replay = await request(endpoint, { method: 'POST', body: payload, key });
  assert.equal(replay.response.status, 201, replay.text);
  assert.equal(replay.body.meta.idempotentReplay, true);
  assert.equal(replay.body.meta.commandId, created.body.meta.commandId);
  assert.equal(replay.body.data.id, created.body.data.id);
  assert.equal((await request(`/api/follow-ups/${created.body.data.id}`)).body.activity.length, 1);
  const changedPayload = await request(endpoint, { method: 'POST', body: { ...payload, next: nextTask('2099-12-31') }, key });
  assert.equal(changedPayload.response.status, 409);
  assert.equal(changedPayload.body.code, 'IDEMPOTENCY_KEY_REUSED');
  const secondKey = await request(endpoint, { method: 'POST', body: payload, key: 'first-lead-save-2' });
  assert.equal(secondKey.response.status, 409);
  assert.equal(secondKey.body.code, 'FOLLOW_UP_CHANGED');
  assert.equal((await request(`/api/leads/${leadId}/follow-ups`)).body.data.length, 1);

  const linkedLead = await request('/api/leads', { method: 'POST', body: {
    full_name: 'Linked customer prospect', phone: '+923001231232', interested_in: 'Shop', tags: ['Contacted']
  } });
  assert.ok(linkedLead.body.data.customer_id);
  const customerEndpoint = `/api/customers/${linkedLead.body.data.customer_id}/task-centre`;
  const customerCreated = await request(customerEndpoint, { method: 'POST', body: payload, key: 'first-customer-save-1' });
  assert.equal(customerCreated.response.status, 201, customerCreated.text);
  assert.equal(customerCreated.body.data.customer_id, linkedLead.body.data.customer_id);
  assert.equal((await request(`/api/leads/${linkedLead.body.data.id}/follow-ups`)).body.data.length, 1);
});

test('terminal first Task Centre action leaves history without an active reminder and replays safely', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (route, { method = 'GET', body, key } = {}) => api.request(route, {
    method, headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const created = await request('/api/leads', { method: 'POST', body: {
    full_name: 'Terminal first task prospect', phone: '+923001231233', interested_in: 'Office',
    lead_source: 'Facebook', tags: ['New', 'Meta Lead']
  } });
  const leadId = created.body.data.id;
  const endpoint = `/api/leads/${leadId}/task-centre`;
  const payload = { recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Not Interested',
    notes: 'Client confirmed there is no interest.' }, next: null, temperature: 'Cold' };
  const first = await request(endpoint, { method: 'POST', body: payload, key: 'terminal-first-1' });
  assert.equal(first.response.status, 200, first.text);
  assert.equal(first.body.data, null);
  assert.equal(first.body.meta.terminalStatus, 'Not Interested');
  const lead = await request(`/api/leads/${leadId}`);
  assert.equal(lead.body.data.status, 'Not Interested');
  assert.ok(!lead.body.data.tags.includes('New'));
  assert.ok(lead.body.data.tags.includes('Meta Lead'));
  assert.equal(lead.body.data.lead_source, 'Facebook');
  assert.equal(lead.body.data.needs_action, false);
  assert.equal(lead.body.data.lead_temperature, 'cold');
  assert.ok(lead.body.data.customer_id);
  const history = await request(`/api/leads/${leadId}/follow-ups`);
  assert.equal(history.body.data.length, 1);
  assert.equal(history.body.data[0].lifecycle_status, 'Cancelled');
  const customerHistory = await request(`/api/customers/${lead.body.data.customer_id}/follow-ups`);
  assert.equal(customerHistory.body.data.length, 1, 'customer task history includes the closed first action');
  const active = await request('/api/follow-ups/my');
  assert.ok(active.body.data.every(item => item.lead_id !== leadId));
  const detail = await request(`/api/follow-ups/${history.body.data[0].id}`);
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.body.activity.length, 1);
  const replay = await request(endpoint, { method: 'POST', body: payload, key: 'terminal-first-1' });
  assert.equal(replay.response.status, 200, replay.text);
  assert.equal(replay.body.meta.idempotentReplay, true);
  assert.equal((await request(`/api/leads/${leadId}/follow-ups`)).body.data.length, 1);
});

test('unanswered first Call removes New while preserving source labels and successful-contact facts', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const admin = await api.login('waqas@aureum.com');
  const request = (route, method = 'GET', body, key) => api.request(route, {
    method, headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const source = await api.request('/api/settings/lead-sources', {
    method: 'POST', headers: { cookie: admin, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Lead Bank' })
  });
  assert.equal(source.response.status, 201, source.text);
  for (const [index, leadSource, sourceTag] of [[0, 'Facebook', 'Meta Lead'], [1, 'Lead Bank', 'Lead Bank']]) {
    const created = await request('/api/leads', 'POST', {
      full_name: `Unanswered first call ${index}`, phone: `+92300123123${7 + index}`,
      interested_in: 'Apartment', lead_source: leadSource, tags: ['New', sourceTag]
    });
    assert.equal(created.response.status, 201, created.text);
    const before = created.body.data;
    assert.equal(before.status, 'New');
    assert.equal(before.needs_action, true);
    assert.ok(before.tags.includes('New'));
    const endpoint = `/api/leads/${before.id}/task-centre`;
    const payload = {
      recent: { task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy', notes: 'Line was busy.' },
      next: nextTask()
    };
    const invalid = await request(endpoint, 'POST', { ...payload, next: nextTask('2000-01-01') }, `invalid-attempt-${index}`);
    assert.equal(invalid.response.status, 422, invalid.text);
    const unchanged = (await request(`/api/leads/${before.id}`)).body.data;
    assert.equal(unchanged.status, 'New');
    assert.equal(unchanged.needs_action, true);
    assert.ok(unchanged.tags.includes('New'));
    assert.equal(unchanged.first_action_at, before.first_action_at);

    const key = `unanswered-first-call-${index}`;
    const saved = await request(endpoint, 'POST', payload, key);
    assert.equal(saved.response.status, 201, saved.text);
    const lead = (await request(`/api/leads/${before.id}`)).body.data;
    assert.equal(lead.status, 'Contacted');
    assert.equal(lead.last_contacted_at, 'Not contacted');
    assert.equal(lead.needs_action, false);
    assert.ok(lead.first_action_at);
    assert.ok(!lead.tags.includes('New'));
    assert.ok(lead.tags.includes(sourceTag));
    assert.equal(lead.lead_source, before.lead_source);
    assert.equal(lead.lead_origin, before.lead_origin);
    assert.equal(saved.body.data.lead_status, 'Contacted');
    assert.equal(saved.body.data.task_subtype, 'Not answered');
    assert.equal(saved.body.data.task_outcome, 'Busy');
    const customer = (await request(`/api/customers/${lead.customer_id}`)).body.data;
    assert.equal(customer.customer_status, 'Contacted');
    assert.ok(!customer.tags.includes('New'));
    const replay = await request(endpoint, 'POST', payload, key);
    assert.equal(replay.response.status, 201, replay.text);
    assert.equal(replay.body.meta.idempotentReplay, true);
    const afterReplay = (await request(`/api/leads/${before.id}`)).body.data;
    assert.equal(afterReplay.status, 'Contacted');
    assert.equal(afterReplay.first_action_at, lead.first_action_at);
    assert.equal(afterReplay.last_contacted_at, 'Not contacted');
    assert.equal((await request(`/api/follow-ups/${saved.body.data.id}`)).body.activity.length, 1);
  }
});

test('legacy unanswered call activity removes New only after a valid save', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (route, method = 'GET', body) => api.request(route, {
    method, headers: { cookie, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const created = await request('/api/leads', 'POST', {
    full_name: 'Saved unanswered call', phone: '+923001231250', interested_in: 'Office',
    lead_source: 'Facebook', tags: ['New', 'Meta Lead']
  });
  assert.equal(created.response.status, 201, created.text);
  const before = created.body.data;
  assert.equal(before.status, 'New');
  assert.equal(before.needs_action, true);
  const route = `/api/leads/${before.id}/notes`;
  const invalid = await request(route, 'POST', { note: '' });
  assert.equal(invalid.response.status, 400, invalid.text);
  const unchanged = (await request(`/api/leads/${before.id}`)).body.data;
  assert.equal(unchanged.status, 'New');
  assert.equal(unchanged.needs_action, true);
  assert.ok(unchanged.tags.includes('New'));
  const saved = await request(route, 'POST', {
    note: 'Attempted the call; the line was busy.', task_type: 'Call', task_subtype: 'Not answered',
    task_outcome: 'Busy', customer_contacted: false, next_followup_days: 'none'
  });
  assert.equal(saved.response.status, 201, saved.text);
  const lead = (await request(`/api/leads/${before.id}`)).body.data;
  assert.equal(lead.status, 'Contacted');
  assert.equal(lead.needs_action, false);
  assert.ok(!lead.tags.includes('New'));
  assert.ok(lead.tags.includes('Meta Lead'));
  assert.equal(lead.lead_source, before.lead_source);
  assert.equal(lead.last_contacted_at, 'Not contacted');
  const customer = (await request(`/api/customers/${lead.customer_id}`)).body.data;
  assert.equal(customer.customer_status, 'Contacted');
  assert.ok(!customer.tags.includes('New'));
});

test('first tasks remove stale New tags without replacing advanced or terminal statuses', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (route, method = 'GET', body, key) => api.request(route, {
    method, headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  for (const [index, initialStatus, finalStatus, recent, next] of [
    [0, 'Qualified', 'Qualified', { task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy', notes: 'Tried the qualified client again.' }, nextTask()],
    [1, 'New', 'Closed Won', { task_type: 'Closed Won', task_outcome: 'Won', notes: 'Client completed the sale.' }, null]
  ]) {
    const created = await request('/api/leads', 'POST', {
      full_name: `Status preservation ${index}`, phone: `+92300123124${index}`,
      interested_in: 'Office', lead_source: 'Facebook', status: initialStatus, tags: ['New', 'Meta Lead']
    });
    assert.equal(created.response.status, 201, created.text);
    const before = created.body.data;
    const saved = await request(`/api/leads/${before.id}/task-centre`, 'POST', { recent, next }, `preserve-status-${index}`);
    assert.equal(saved.response.status, finalStatus === 'Closed Won' ? 200 : 201, saved.text);
    const lead = (await request(`/api/leads/${before.id}`)).body.data;
    assert.equal(lead.status, finalStatus);
    assert.equal(lead.needs_action, false);
    assert.ok(!lead.tags.includes('New'));
    assert.ok(lead.tags.includes('Meta Lead'));
    assert.equal(lead.lead_source, before.lead_source);
    assert.equal(lead.lead_origin, before.lead_origin);
    const customer = (await request(`/api/customers/${lead.customer_id}`)).body.data;
    assert.equal(customer.customer_status, finalStatus);
    assert.ok(!customer.tags.includes('New'));
    assert.ok(customer.tags.includes('Meta Lead'));
    if (finalStatus === 'Closed Won') {
      assert.equal(saved.body.meta.terminalStatus, 'Closed Won');
      assert.equal(saved.body.data, null);
      assert.ok((await request('/api/follow-ups/my')).body.data.every(item => item.lead_id !== before.id));
    }
  }
});

test('lead scoped meeting evidence stages before the first task and attaches to its history', async t => {
  const evidenceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aureum-first-task-evidence-'));
  t.after(() => fs.rmSync(evidenceRoot, { recursive: true, force: true }));
  const api = await startApiServer(t, { env: { AUREUM_FOLLOWUP_EVIDENCE_DIR: evidenceRoot } });
  const cookie = await api.login('adan@aureum.com');
  const request = (route, { method = 'GET', body, key } = {}) => api.request(route, {
    method, headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const lead = await request('/api/leads', { method: 'POST', body: {
    full_name: 'Outside meeting prospect', phone: '+923001231234', interested_in: 'Shop'
  } });
  const leadId = lead.body.data.id;
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
  const upload = await api.request(`/api/leads/${leadId}/task-centre/evidence`, {
    method: 'POST', headers: { cookie, 'content-type': 'image/png', 'x-aureum-file-name': encodeURIComponent('outside meeting.png') }, body: image
  });
  assert.equal(upload.response.status, 201, upload.text);
  const evidenceId = upload.body.data.id;
  const payload = { recent: { task_type: 'Meeting', task_action: 'Meeting', task_subtype: 'Outside',
    task_outcome: 'Done', evidence_ids: [evidenceId], notes: 'Met the client outside the office.' },
  next: { task_type: 'Meeting', task_action: 'Arrange Meeting', task_subtype: 'Follow-up',
    notes: 'Arrange the next conversation.', due_date: '2099-12-30', due_time: '14:30' } };
  const saved = await request(`/api/leads/${leadId}/task-centre`, { method: 'POST', body: payload, key: 'first-meeting-evidence-1' });
  assert.equal(saved.response.status, 201, saved.text);
  const detail = await request(`/api/follow-ups/${saved.body.data.id}`);
  assert.deepEqual(detail.body.activity[0].evidence.map(item => item.id), [evidenceId]);
  assert.equal(fs.readdirSync(evidenceRoot).length, 1);
  const download = await request(`/api/follow-up-evidence/${evidenceId}`);
  assert.equal(download.response.status, 200);
});
