const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

function requestFor(api, cookie) {
  return route => api.request(route, { headers: { cookie } });
}

test('memory Follow-ups list keeps pagination, summary, facets, validation, and Project Manager access server-authoritative', async t => {
  const api = await startApiServer(t);
  const adminCookie = await api.login('waqas@aureum.com');
  const get = requestFor(api, adminCookie);

  const baseline = await get('/api/follow-ups?page=1&pageSize=10');
  assert.equal(baseline.response.status, 200, baseline.text);
  const baselineTotal = baseline.body.meta.total;
  const agentCookie = await api.login('adan@aureum.com');
  const postAsAgent = (route, body) => api.request(route, {
    method: 'POST',
    headers: { cookie: agentCookie, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const createdCount = 17;
  for (let index = 0; index < createdCount; index += 1) {
    const suffix = String(index).padStart(3, '0');
    const lead = await postAsAgent('/api/leads', {
      full_name: `Pagination customer ${suffix}`,
      phone: `+923101234${suffix}`,
      email: `pagination-${suffix}@example.test`,
      interested_in: 'Commercial',
      city: ['Lahore', 'Karachi', 'Islamabad'][index % 3],
      tags: ['Contacted']
    });
    assert.equal(lead.response.status, 201, lead.text);
    assert.ok(lead.body.data.customer_id, 'fixture lead must auto-link to a customer');

    const scheduled = await postAsAgent('/api/follow-ups', {
      customer_id: lead.body.data.customer_id,
      assigned_agent_id: 'usr_003',
      follow_up_type: 'General Follow-up',
      priority: ['Low', 'Medium', 'High'][index % 3],
      due_date: `2099-01-${String(index + 1).padStart(2, '0')}`,
      due_time: '10:00',
      notes: `Pagination contract ${suffix}`
    });
    assert.equal(scheduled.response.status, 201, scheduled.text);
  }

  const expectedTotal = baselineTotal + createdCount;

  const pageOne = await get('/api/follow-ups?page=1&pageSize=10&sortKey=dueDate&sortDirection=asc');
  const pageTwo = await get('/api/follow-ups?page=2&pageSize=10&sortKey=dueDate&sortDirection=asc');
  const pageThree = await get('/api/follow-ups?page=3&pageSize=10&sortKey=dueDate&sortDirection=asc');

  for (const result of [pageOne, pageTwo, pageThree]) {
    assert.equal(result.response.status, 200, result.text);
    assert.ok(Array.isArray(result.body.data), 'Follow-ups response must expose a data array');
    assert.ok(result.body.meta, 'Follow-ups response must expose pagination metadata');
  }

  assert.equal(pageOne.body.data.length, 10, 'pageSize=10 must cap the first page at ten rows');
  assert.equal(pageTwo.body.data.length, 10, 'pageSize=10 must cap the second page at ten rows');
  assert.equal(pageThree.body.data.length, expectedTotal - 20, 'the final page must contain the remaining rows');
  assert.deepEqual(
    [pageOne.body.meta.page, pageTwo.body.meta.page, pageThree.body.meta.page],
    [1, 2, 3],
    'the API must honor the requested page number'
  );
  assert.deepEqual(
    [pageOne.body.meta.pageSize, pageTwo.body.meta.pageSize, pageThree.body.meta.pageSize],
    [10, 10, 10],
    'the API must echo the effective page size'
  );
  assert.equal(pageOne.body.meta.total, expectedTotal, 'pagination total must describe the full authorized result set');
  assert.equal(pageTwo.body.meta.total, pageOne.body.meta.total);
  assert.equal(pageThree.body.meta.total, pageOne.body.meta.total);
  assert.equal(pageOne.body.meta.totalPages, Math.ceil(expectedTotal / 10));
  assert.equal(pageOne.body.meta.hasNextPage, true);
  assert.equal(pageThree.body.meta.hasNextPage, false);
  assert.equal(pageThree.body.meta.hasPreviousPage, true);

  const ids = [pageOne, pageTwo, pageThree].flatMap(result => result.body.data.map(item => item.id));
  assert.equal(new Set(ids).size, ids.length, 'stable sorting and offsets must not duplicate rows across pages');

  const selectedDate = '2099-01-01';
  const selectedDateView = await get(`/api/follow-ups?page=1&pageSize=10&selectedDate=${encodeURIComponent(selectedDate)}`);
  const overdueView = await get('/api/follow-ups?page=1&pageSize=10&date=overdue');
  for (const result of [selectedDateView, overdueView]) {
    assert.equal(result.response.status, 200, result.text);
    assert.deepEqual(
      result.body.meta.summary,
      pageOne.body.meta.summary,
      'hero summary must be stable across pages and date views'
    );
    const { recordedTasks, ...scopeFacets } = result.body.meta.facets;
    const { recordedTasks: allRecordedTasks, ...allScopeFacets } = pageOne.body.meta.facets;
    assert.deepEqual(scopeFacets, allScopeFacets, 'existing facets retain the full authorized scope rather than the current page/date view');
    assert.equal(recordedTasks.total, result.body.meta.total, 'recorded task facets follow the contextual selected date before pagination');
    assert.equal(allRecordedTasks.total, pageOne.body.meta.total);
  }
  assert.deepEqual(pageTwo.body.meta.summary, pageOne.body.meta.summary, 'hero summary must not change on page 2');
  assert.deepEqual(pageThree.body.meta.summary, pageOne.body.meta.summary, 'hero summary must not change on page 3');
  assert.deepEqual(pageTwo.body.meta.facets, pageOne.body.meta.facets, 'facets must not change on page 2');
  assert.deepEqual(pageThree.body.meta.facets, pageOne.body.meta.facets, 'facets must not change on page 3');

  for (const facet of ['agents', 'cities', 'clientTypes', 'priorities', 'leadStatuses', 'statuses', 'taskGroups']) {
    assert.ok(Array.isArray(pageOne.body.meta.facets[facet]), `meta.facets.${facet} must be an array`);
    assert.ok(pageOne.body.meta.facets[facet].length > 0, `meta.facets.${facet} must contain authorized values`);
  }

  const invalidSelectedDate = await get('/api/follow-ups?page=1&pageSize=10&selectedDate=2026-02-30');
  assert.equal(invalidSelectedDate.response.status, 422, invalidSelectedDate.text);
  assert.match(invalidSelectedDate.body.error, /selectedDate.*YYYY-MM-DD/i);

  const invalidCustomStart = await get('/api/follow-ups?page=1&pageSize=10&date=custom&customStart=not-a-date&customEnd=2026-10-09');
  assert.equal(invalidCustomStart.response.status, 422, invalidCustomStart.text);
  assert.match(invalidCustomStart.body.error, /customStart.*YYYY-MM-DD/i);

  const invalidCustomEnd = await get('/api/follow-ups?page=1&pageSize=10&date=custom&customStart=2026-10-08&customEnd=2026-02-30');
  assert.equal(invalidCustomEnd.response.status, 422, invalidCustomEnd.text);
  assert.match(invalidCustomEnd.body.error, /customEnd.*YYYY-MM-DD/i);

  const createProjectManager = await api.request('/api/users', {
    method: 'POST',
    headers: { cookie: adminCookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Follow-up Contract Project Manager',
      email: 'followup-contract-pm@example.test',
      phone: '03001234569',
      role: 'project_manager',
      teamId: 'team_a',
      status: 'Active',
      sendAccessEmail: false,
      requirePasswordChangeOnFirstLogin: false,
      temporaryPassword: 'FollowupProject1!'
    })
  });
  assert.equal(createProjectManager.response.status, 201, createProjectManager.text);

  const projectManagerCookie = await api.login('followup-contract-pm@example.test', 'FollowupProject1!');
  const projectManagerView = await api.request('/api/follow-ups?page=1&pageSize=10', {
    headers: { cookie: projectManagerCookie }
  });
  assert.equal(projectManagerView.response.status, 200, projectManagerView.text);
  assert.equal(projectManagerView.body.scope, 'team');
  assert.ok(projectManagerView.body.meta.total > 0, 'Project Manager must receive permitted team follow-ups');
  assert.ok(Array.isArray(projectManagerView.body.meta.facets.agents));
});

test('memory task type filters distinguish recorded events from pending reminders and compose independently', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const request = (route, method = 'GET', body) => api.request(route, { method, headers: { cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const lead = await request('/api/leads', 'POST', { full_name: 'Distinct Task Filter Fixture', phone: '+923104298763', city: 'Lahore', interested_in: 'Commercial', tags: ['Contacted'] });
  assert.equal(lead.response.status, 201, lead.text);
  const scheduled = await request('/api/follow-ups', 'POST', { customer_id: lead.body.data.customer_id, assigned_agent_id: 'usr_003', follow_up_type: 'Call', priority: 'Medium', due_date: '2099-12-20', due_time: '12:00', notes: 'Planned only' });
  assert.equal(scheduled.response.status, 201, scheduled.text);
  const id = scheduled.body.data.id;
  const list = async filters => {
    const result = await request('/api/follow-ups/my?page=1&pageSize=10&q=Distinct%20Task%20Filter%20Fixture&' + filters);
    assert.equal(result.response.status, 200, result.text);
    return result.body;
  };
  const planned = await list('nextTaskType=Call');
  assert.deepEqual(planned.data.map(row => [row.id, row.recorded_task_type, row.pending_task_type]), [[id, '', 'Call']]);
  assert.equal((await list('recentTaskType=Call')).meta.total, 0);
  const saved = await request(`/api/follow-ups/${id}/task-centre`, 'PATCH', {
    recent: { task_type: 'Call', task_subtype: 'Answered', task_outcome: 'Connected', notes: 'Recorded call.' },
    next: { task_type: 'Message', task_subtype: 'SMS', task_channel: 'SMS', task_outcome: 'Sent', notes: 'Pending message.', due_date: '2099-12-21', due_time: '14:30' }
  });
  assert.equal(saved.response.status, 200, saved.text);
  const active = await list('activeList=1&status=Contacted');
  assert.equal(active.meta.total, 1);
  assert.equal(active.data[0].status, 'Contacted');
  assert.equal((await list('activeList=1&status=Rescheduled')).meta.total, 0);
  const matched = await list('recentTaskType=Call&nextTaskType=Message');
  assert.deepEqual(matched.data.map(row => [row.id, row.recorded_task_type, row.pending_task_type]), [[id, 'Call', 'Message']]);
  assert.equal(matched.meta.summary.all, 1);
  assert.equal((await list('recentTaskType=Message')).meta.total, 0);
  assert.equal((await list('nextTaskType=Call')).meta.total, 0);
  assert.equal((await list('taskGroup=Call')).meta.total, 1);
  assert.equal((await list('taskGroup=Message')).meta.total, 1);
  assert.equal((await list('recentTaskType=Call&nextTaskType=Message&date=today')).meta.summary.all, 1);
  assert.ok(matched.meta.facets.recentTaskTypes.some(facet => facet.value === 'Call'));
  assert.ok(matched.meta.facets.nextTaskTypes.some(facet => facet.value === 'Message'));
  assert.equal((await request('/api/follow-ups/my?page=1&pageSize=10&nextTaskType=Closed%20Won')).response.status, 422);
  assert.equal((await request('/api/follow-ups/my?page=1&pageSize=10&nextTaskType=SMS')).response.status, 422);
  assert.equal((await request('/api/follow-ups/my?page=1&pageSize=10&recentTaskType=Connected')).response.status, 422);
  const completed = await request(`/api/follow-ups/${id}/complete`, 'PATCH', { completion_note: 'Completed' });
  assert.equal(completed.response.status, 200, completed.text);
  assert.equal((await list('nextTaskType=Message')).meta.total, 0);
  assert.equal((await list('recentTaskType=Call')).meta.total, 1);
  assert.equal((await list('activeList=1')).meta.total, 0, 'completed tasks remain available through history');
});
