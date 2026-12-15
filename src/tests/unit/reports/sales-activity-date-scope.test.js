const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function loadWithWebPushStub(request, parent, isMain) {
  if (request === 'web-push') return { setVapidDetails() {}, async sendNotification() {} };
  return originalLoad.call(this, request, parent, isMain);
};
const { createRelationalApi } = require('../../../../backend/db/relational-api');
Module._load = originalLoad;

const manager = { id: 'manager-1', role: 'sales_manager', team_id: 'team-a', workspace_id: 'workspace-1' };
const agent = { id: 'agent-1', role: 'sales_agent', team_id: 'team-a', team_name: 'Team A', full_name: 'Areeb Agent', status: 'active' };
const oldLead = {
  id: 'lead-old',
  assigned_agent_id: agent.id,
  assigned_team_id: agent.team_id,
  received_at: '2026-10-01T05:00:00.000Z',
  created_at: '2026-10-01T05:00:00.000Z',
  updated_at: '2026-10-01T05:00:00.000Z',
  status: 'Hot',
  lead_source: 'Website',
  city: 'Lahore',
  phone: '03000000001',
  full_name: 'Older Lead'
};
const inRangeActivity = {
  id: 'activity-in-range',
  lead_id: oldLead.id,
  agent_id: agent.id,
  activity_type: 'Message',
  description: 'Current-period work on an older lead',
  created_at: '2026-12-11T06:00:00.000Z'
};

function createApi() {
  const listLeadCalls = [];
  const repository = {
    listUsers: async () => [manager, agent],
    listLeads: async params => {
      listLeadCalls.push(params);
      if (params.dateFrom || params.dateTo) return [];
      return [oldLead];
    },
    listCustomers: async () => [],
    listFollowUps: async () => [],
    reportActivities: async () => [inRangeActivity],
    findUser: async (_workspaceId, id) => id === agent.id ? agent : null
  };
  const api = createRelationalApi({
    repository,
    workspaceId: 'workspace-1',
    json: (res, status, payload) => { res.statusCode = status; res.payload = payload; return true; },
    readBody: async () => ({}),
    readBodyLimited: async () => ({}),
    safeText: value => String(value || ''),
    validateEmail: () => true,
    validatePhone: () => true,
    validateIsoDate: () => true,
    passwordHash: async value => value,
    passwordPolicySatisfied: () => true,
    leadView: value => value,
    customerView: value => value,
    followUpView: value => value,
    publicUser: value => value,
    userManagementView: value => value,
    notificationView: value => value,
    rolePermissions: {},
    crmTimezone: 'Asia/Karachi'
  });
  return { api, listLeadCalls };
}

async function request(api, route) {
  const response = {};
  await api.handle({ method: 'GET' }, response, new URL(route, 'https://crm.test'), manager);
  assert.equal(response.statusCode, 200);
  return response.payload.data;
}

test('relational Sales Activity separates intake cohort dates from activity occurrence dates', async () => {
  const { api, listLeadCalls } = createApi();
  const query = 'dateRange=custom&startDate=2026-12-11&endDate=2026-12-11&agentId=agent-1';
  const report = await request(api, `/api/reports/sales-activity?${query}`);
  const row = report.agents.find(item => item.agentId === agent.id);

  assert.equal(listLeadCalls[0].dateFrom, undefined, 'lead lookup must retain older leads needed for activity attribution');
  assert.equal(listLeadCalls[0].dateTo, undefined);
  assert.equal(report.summary.assignedLeads, 0, 'intake metrics still use the lead received date');
  assert.equal(report.summary.contactedLeads, 0);
  assert.equal(report.summary.totalActivities, 1, 'activity metrics use the activity timestamp');
  assert.equal(report.activity.byType.message, 1);
  assert.equal(row.assignedLeads, 0);
  assert.equal(row.totalActivities, 1);

  const detail = await request(api, `/api/reports/agents/${agent.id}?${query}`);
  assert.equal(detail.leads.length, 0);
  assert.deepEqual(detail.activity.map(item => item.id), [inRangeActivity.id]);
});
