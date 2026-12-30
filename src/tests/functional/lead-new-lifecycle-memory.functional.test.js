const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');
const { isNewLead, projectNewLead, stripNewTags, isWorkActivity, isLegacyContactTimestamp } = require('../../../backend/lead-new-lifecycle');

test('lifetime New evidence is independent of stored tags, reassignment and admin-only reminders', () => {
  const untouched = { status: 'New', tags: ['New', 'Active', 'Qualified'], last_contacted_at: 'Not contacted', assignment_first_action_at: '2025-01-01' };
  assert.equal(isNewLead(untouched), true);
  assert.deepEqual(projectNewLead(untouched), { is_new: true, status: 'New', tags: ['New', 'Qualified'] });
  assert.deepEqual(stripNewTags(['new', 'Active', 'New', 'Qualified']), ['Qualified']);
  for (const type of ['Lead created', 'Lead assigned', 'Tags updated', 'Follow-up scheduled', 'Follow-up updated', 'Follow-up combined', 'Meeting Scheduled', 'Reminder created']) {
    assert.equal(isWorkActivity({ activity_type: type, metadata: { task_type: 'Call' } }), false, type);
    assert.equal(isNewLead(untouched, { activities: [{ activity_type: type }] }), true, type);
  }
  for (const type of ['Call', 'Meeting', 'Message', 'SMS', 'Site Visit', 'Task created', 'Customer contacted', 'Note added', 'Closed Won']) {
    const projection = projectNewLead(untouched, { activities: [{ activity_type: type, description: 'Recorded by sales' }] });
    assert.equal(projection.is_new, false, type);
    assert.equal(projection.status, 'Contacted');
    assert.deepEqual(projection.tags, ['Qualified']);
  }
  assert.equal(isNewLead(untouched, { activities: [{ activity_type: 'Note added', description: '  ' }] }), true);
  assert.equal(isNewLead({ ...untouched, last_contacted_at: '2025-01-02T09:10:00Z' }), false);
  assert.equal(isNewLead(untouched, { hasWork: true }), false);
  for (const status of ['Contacted', 'Qualified', 'Not Interested', 'Closed Won', 'Invalid', 'Closed Lost']) assert.equal(isNewLead({ ...untouched, status }), false, status);
  assert.equal(isNewLead({ ...untouched, tags: ['New', 'Not Interested'] }), false);
  assert.equal(isNewLead(untouched, { linkedRecords: [{ customer_status: 'Contacted' }] }), false);
  assert.equal(projectNewLead({ ...untouched, status: 'Closed Lost' }).status, 'Not Interested');
});

test('legacy scheduled activities and malformed contact strings do not resolve New', () => {
  const untouched = { status: 'New', tags: ['New','VIP'] };
  for (const action of ['Arrange Meeting','Meeting Scheduled','Booking Follow-up',' arrange_meeting ']) {
    const activity = { activity_type:'Meeting', description:'Future scheduling', metadata:{ task_type:'Meeting', task_action:action } };
    assert.equal(isWorkActivity(activity),false,action);
    assert.equal(isNewLead(untouched,{activities:[activity]}),true,action);
    assert.equal(isWorkActivity({...activity,activity_type:'Note added',description:'Genuine sales note'}),true,action);
  }
  assert.equal(isWorkActivity({activity_type:'Meeting',metadata:{task_action:'Meeting',task_subtype:'Company',task_outcome:'Attempt'}}),true);
  for (const [value,valid] of [
    ['2026-12-30Tinvalid',false], ['2026-02-29',false], ['2025-09-31',false],
    ['0000-01-01',false], ['2024-02-29',true], ['2026-12-30T01:23:00Z',true],
    ['2026-12-30 01:23:00.123456+05:00',true], ['2026-12-30 01:23:00+05',true],
    ['  2026-12-30  ',true], ['2026-12-30T24:00:00Z',false], ['2026-13-30',false],
    ['2026-12-30T10:00:00+0530',true], [new Date('2026-12-30'),true], [new Date('invalid'),false],
  ]) {
    assert.equal(isLegacyContactTimestamp(value),valid,String(value));
    assert.equal(isNewLead({...untouched,metadata:{last_contacted_at:value}}),!valid,String(value));
  }
});

test('memory API: New facet, card and actual filtered records agree; saving work and stale writes cannot restore New', async t => {
  const api = await startApiServer(t);
  const agent = await api.login('adan@aureum.com'), other = await api.login('saqib@aureum.com'), admin = await api.login('waqas@aureum.com');
  const call = (route, cookie = agent, method = 'GET', body) => api.request(route, { method, headers: { cookie, 'content-type': 'application/json', ...(route.endsWith('/task-centre') ? { 'idempotency-key': 'new-lifecycle-' + route.split('/').at(-2) } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  async function create(i, options = {}, cookie = agent) {
    const res = await call('/api/leads', cookie, 'POST', { full_name: `New Lifecycle QA ${i}`, phone: `+92308754${String(i).padStart(4, '0')}`, interested_in: 'Apartment', lead_source: 'Manual Entry', ...options });
    assert.equal(res.response.status, 201, res.text);
    return res.body.data;
  }
  const manual = await create(1, { tags: ['New', 'Qualified'] });
  const noted = await create(2, { tags: ['New'] });
  const untreated = await create(3, { lead_source: 'Facebook' });
  await create(4, { status: 'Not Interested', tags: ['New', 'Not Interested'] });
  await create(5, { status: 'Contacted', tags: ['New', 'Contacted'] });
  const otherLead = await create(6, {}, other);
  assert.equal(manual.is_new, true);
  const list = async (extra = '', cookie = agent, route = '/api/leads/my') => {
    const res = await call(`${route}?q=New+Lifecycle+QA&page=1&pageSize=10${extra}`, cookie);
    assert.equal(res.response.status, 200, res.text);
    return res.body;
  };
  const expectNew = async ids => {
    const result = await list('&statusTag=New');
    assert.deepEqual(new Set(result.data.map(row => row.id)), new Set(ids));
    assert.equal(result.meta.total, ids.length);
    assert.equal(result.meta.newCount, ids.length);
    assert.equal(result.meta.statusTagCounts.New, ids.length);
    result.data.forEach(row => { assert.equal(row.is_new, true); assert.ok(row.tags.includes('New')); });
    const byStatus = await list('&status=New');
    assert.deepEqual(new Set(byStatus.data.map(row => row.id)), new Set(ids));
  };
  await expectNew([manual.id, noted.id, untreated.id]);
  const adminNew = await list('&statusTag=New', admin, '/api/leads');
  assert.ok(adminNew.data.some(row => row.id === otherLead.id));
  const task = await call(`/api/leads/${manual.id}/task-centre`, agent, 'POST', {
    recent: { task_type: 'Call', task_subtype: 'Not answered', task_outcome: 'Busy', notes: 'Attempted contact; phone busy.' },
    next: { task_type: 'Meeting', task_subtype: 'Follow-up', task_action: 'Arrange Meeting', notes: 'Future reminder.', due_date: '2099-12-30', due_time: '14:30' }
  });
  assert.ok([200,201].includes(task.response.status), task.text);
  await expectNew([noted.id, untreated.id]);
  const edited = await call(`/api/leads/${manual.id}`, agent, 'PATCH', { tags: ['New', 'Active', 'Qualified'] });
  assert.equal(edited.response.status, 200, edited.text);
  assert.equal(edited.body.data.is_new, false);
  assert.ok(!edited.body.data.tags.includes('New'));
  assert.ok(edited.body.data.tags.includes('Qualified'));
  assert.equal(edited.body.data.status, 'Contacted');
  const reset = await call(`/api/leads/${manual.id}/status`, agent, 'PATCH', { status: 'New' });
  assert.equal(reset.response.status, 422, reset.text);
  const note = await call(`/api/leads/${noted.id}/notes`, agent, 'POST', { note: 'Genuine previous sales discussion.', next_followup_days: 'none' });
  assert.equal(note.response.status, 201, note.text);
  await expectNew([untreated.id]);
  const normal = await list();
  assert.equal(normal.meta.newCount, 1);
  assert.equal(normal.meta.statusTagCounts.New, 1);
  const adminAfter = await list('&statusTag=New', admin, '/api/leads');
  assert.deepEqual(new Set(adminAfter.data.map(row => row.id)), new Set([untreated.id, otherLead.id]));

  // Dashboard New and registry include the same authorized scope and date
  // range; the selected recent-list agent is not a KPI filter.
  const date = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  for (const [cookie,route] of [[agent,'/api/leads/my'],[admin,'/api/leads']]) {
    const registry = await call(route+'?statusTag=New&dateFrom='+date+'&dateTo='+date+'&page=1&pageSize=10',cookie);
    assert.equal(registry.response.status,200,registry.text);
    const range='?dateRange=custom&startDate='+date+'&endDate='+date;
    const summary=await call('/api/dashboard/summary'+range,cookie);
    assert.equal(summary.response.status,200,summary.text);
    assert.equal(summary.body.data.newLeads,registry.body.meta.total);
    const initial=await call('/api/dashboard/initial'+range+'&assignedAgentId=not-a-kpi-filter',cookie);
    assert.equal(initial.response.status,200,initial.text);
    assert.equal(initial.body.data.summary.newLeads,registry.body.meta.total);
  }
});
