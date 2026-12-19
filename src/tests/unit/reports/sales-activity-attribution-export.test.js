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

const manager = { id: 'manager-a', role: 'sales_manager', team_id: 'team-a', workspace_id: 'workspace-1' };
const agentA = { id: 'agent-a', role: 'sales_agent', team_id: 'team-a', team_name: 'Team A', full_name: 'Agent A', status: 'active' };
const reassignedLead = {
  id: 'lead-reassigned',
  assigned_agent_id: 'agent-b',
  assigned_team_id: 'team-b',
  received_at: '2026-12-01T06:00:00.000Z',
  created_at: '2026-12-01T06:00:00.000Z',
  updated_at: '2026-12-10T06:00:00.000Z',
  status: 'Moderate',
  lead_source: 'Meta',
  city: 'Lahore',
  phone: '03000000001',
  full_name: 'Reassigned Lead'
};
const historicalActorActivity = {
  id: 'activity-agent-a',
  lead_id: reassignedLead.id,
  agent_id: agentA.id,
  activity_type: 'Call',
  description: 'Completed by Agent A before reassignment',
  created_at: '2026-12-11T06:15:00.000Z'
};

function createApi() {
  const listLeadCalls = [];
  let requestBody = {};
  const repository = {
    listUsers: async () => [manager, agentA],
    listLeads: async params => { listLeadCalls.push(params); return [reassignedLead]; },
    listCustomers: async () => [],
    listFollowUps: async () => [],
    reportActivities: async () => [historicalActorActivity],
    findUser: async (_workspaceId, id) => id === agentA.id ? agentA : null
  };
  const api = createRelationalApi({
    repository,
    workspaceId: 'workspace-1',
    json: (res, status, payload) => { res.statusCode = status; res.payload = payload; return true; },
    readBody: async () => requestBody,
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
  return { api, listLeadCalls, setRequestBody: value => { requestBody = value; } };
}

test('Activity Report credits the actual team actor after the lead is reassigned to another team', async () => {
  const { api } = createApi();
  const response = {};
  const query = 'dateRange=custom&startDate=2026-12-11&endDate=2026-12-11&teamId=team-a';
  await api.handle({ method: 'GET' }, response, new URL(`/api/reports/sales-activity?${query}`, 'https://crm.test'), manager);
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.data.summary.assignedLeads, 0, 'current-owner lead KPIs stay outside Team A');
  assert.equal(response.payload.data.activity.workingTotal, 1, 'the performed action stays credited to Agent A');
  assert.equal(response.payload.data.activity.byHour[0].call, 1);
});

test('Activity CSV ignores hidden KPI filters and exports the same hourly matrix contract', async () => {
  const { api, listLeadCalls, setRequestBody } = createApi();
  setRequestBody({
    reportSection: 'activity',
    dateRange: 'custom',
    startDate: '2026-12-11',
    endDate: '2026-12-11',
    teamId: 'team-a',
    leadStatus: 'Hot',
    leadSource: 'Website',
    clientType: 'international',
    city: 'Karachi'
  });
  const response = {
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = String(body || ''); this.writableEnded = true; }
  };
  await api.handle({ method: 'POST' }, response, new URL('/api/reports/export', 'https://crm.test'), manager);
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['Content-Disposition'], /aureum-activity-report\.csv/);
  assert.match(response.body, /^Hour,Calls,Meetings,Messages,Visits,Follow-ups,Total/m);
  assert.match(response.body, /"11 AM","1","0","0","0","0","1"/);
  assert.match(response.body, /"Working-day total","1","0","0","0","0","1"/);
  assert.ok(listLeadCalls.every(call => !call.status && !call.source && !call.city && !call.clientType), 'hidden KPI dimensions must not reach the Activity export query');
});
