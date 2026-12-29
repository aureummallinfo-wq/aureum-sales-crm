const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

function json(api, route, cookie, method, body) {
  return api.request(route, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
}

test('goal-based Follow-up task remains coherent in filters, history, and Sales Activity Report', async t => {
  const api = await startApiServer(t);
  const manager = await api.login('dua@aureum.com');
  const agent = await api.login('adan@aureum.com');
  const followUpId = 'followup_001';
  const dueDate = '2099-12-20';
  const dueTime = '15:45';
  const managerRemark = 'Coach the advisor to confirm the customer budget before the meeting.';
  const taskNote = 'WhatsApp message was sent to the customer via WhatsApp.\nSales Remarks: Customer requested the updated payment plan.';

  const seeded = await api.request(`/api/follow-ups/${followUpId}`, { headers: { cookie: agent } });
  assert.equal(seeded.response.status, 200, seeded.text);
  assert.equal(seeded.body.data.lead_id, 'lead_001');
  assert.equal(seeded.body.data.customer_id, 'customer_001');
  assert.equal(seeded.body.data.assigned_agent_id, 'usr_003');
  assert.equal(seeded.body.data.assigned_team_id, 'team_a');

  const deniedRemark = await json(api, `/api/follow-ups/${followUpId}/notes`, agent, 'POST', {
    note: 'An agent must not be able to write a manager-only remark.',
    customer_contacted: 'false',
    next_followup_days: 'none',
    manager_remarks: 'This must not persist.'
  });
  assert.equal(deniedRemark.response.status, 422, deniedRemark.text);
  assert.match(deniedRemark.body.error, /Only managers/i);

  const savedRemark = await json(api, `/api/follow-ups/${followUpId}/notes`, manager, 'POST', {
    note: 'Manager coaching remark recorded.',
    customer_contacted: 'false',
    next_followup_days: 'none',
    manager_remarks: managerRemark
  });
  assert.equal(savedRemark.response.status, 201, savedRemark.text);

  const beforeReport = await api.request('/api/reports/sales-activity?dateRange=all&agentId=usr_003', { headers: { cookie: manager } });
  assert.equal(beforeReport.response.status, 200, beforeReport.text);
  const beforeMessages = beforeReport.body.data.activity.byType.message;
  const beforeContacted = beforeReport.body.data.followUpHealth.Contacted;

  const savedTask = await json(api, `/api/follow-ups/${followUpId}/notes`, agent, 'POST', {
    note: taskNote,
    customer_contacted: 'true',
    next_followup_days: 'custom',
    next_due_date: dueDate,
    next_due_time: dueTime,
    followup_tag: 'Qualified',
    followup_tags: ['Qualified', 'Follow-up'],
    type: 'WhatsApp',
    follow_up_type: 'WhatsApp',
    task_type: 'Message',
    task_subtype: 'WhatsApp',
    task_channel: 'WhatsApp',
    task_outcome: 'Sent',
    next_task_type: 'Message'
  });
  assert.equal(savedTask.response.status, 201, savedTask.text);
  assert.equal(savedTask.body.data.task_type, 'Message');
  assert.equal(savedTask.body.data.task_channel, 'WhatsApp');
  assert.equal(savedTask.body.data.task_outcome, 'Sent');
  assert.equal(savedTask.body.data.follow_up_type, 'Message');
  assert.equal(savedTask.body.data.due_date, dueDate);
  assert.equal(savedTask.body.data.due_time, dueTime);
  assert.equal(savedTask.body.data.manager_remarks, managerRemark);
  assert.deepEqual(savedTask.body.data.followup_tags, ['Qualified', 'Follow-up']);

  const filtered = await api.request(`/api/follow-ups/my?type=Message&date=custom&customStart=${dueDate}&customEnd=${dueDate}`, { headers: { cookie: agent } });
  assert.equal(filtered.response.status, 200, filtered.text);
  assert.ok(filtered.body.data.some(item => item.id === followUpId), 'canonical task must survive the type and due-date filters');

  const detail = await api.request(`/api/follow-ups/${followUpId}`, { headers: { cookie: agent } });
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.body.data.task_type, 'Message');
  assert.equal(detail.body.data.task_subtype, 'WhatsApp');
  assert.equal(detail.body.data.task_channel, 'WhatsApp');
  assert.equal(detail.body.data.follow_up_type, 'Message');
  assert.equal(detail.body.data.due_date, dueDate);
  assert.equal(detail.body.data.due_time, dueTime);
  assert.equal(detail.body.data.manager_remarks, managerRemark);

  const recentTask = detail.body.activity.find(item => item.activity_type === 'Message');
  assert.ok(recentTask, 'recent task activity must be present');
  assert.equal(recentTask.description, taskNote);
  assert.equal(recentTask.metadata.task_type, 'Message');
  assert.equal(recentTask.metadata.task_channel, 'WhatsApp');
  assert.ok(detail.body.activity.some(item => item.metadata?.manager_remarks === managerRemark), 'manager remark must be retained in history');
  assert.ok(detail.body.notes.some(item => item.manager_remarks === managerRemark), 'manager remark note must be retained');
  assert.equal(detail.body.notes.some(item => item.manager_remarks === 'This must not persist.'), false);

  const report = await api.request('/api/reports/sales-activity?dateRange=all&agentId=usr_003&followUpStatus=Contacted', { headers: { cookie: manager } });
  assert.equal(report.response.status, 200, report.text);
  assert.equal(report.body.data.activity.byType.message, beforeMessages + 1);
  assert.equal(report.body.data.followUpHealth.Contacted, beforeContacted + 1);
  assert.ok(report.body.data.agents.some(row => row.agentId === 'usr_003'));

  const drilldown = await api.request('/api/reports/agents/usr_003?dateRange=all&followUpStatus=Contacted', { headers: { cookie: manager } });
  assert.equal(drilldown.response.status, 200, drilldown.text);
  const reportTask = drilldown.body.data.followUps.find(item => item.followUpId === followUpId);
  assert.ok(reportTask, 'agent drill-down must include the updated follow-up');
  assert.equal(reportTask.followUpType, 'Message');
  assert.equal(reportTask.dueDate, dueDate);
  assert.equal(reportTask.dueTime, dueTime);
  assert.ok(drilldown.body.data.activity.some(item => item.activityType === 'Message' && item.description === taskNote), 'agent activity drill-down must include the task');

  const personalReport = await api.request('/api/reports/sales-activity?dateRange=all', { headers: { cookie: agent } });
  assert.equal(personalReport.response.status, 200);
  assert.deepEqual(personalReport.body.data.agents.map(row => row.agentId), ['usr_003']);
});
