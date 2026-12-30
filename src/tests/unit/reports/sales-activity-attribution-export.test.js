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

function createApi({ users = [manager, agentA], leads = [reassignedLead], activities = [historicalActorActivity], enforceScope = false } = {}) {
  const listLeadCalls = [];
  let requestBody = {};
  const repository = {
    listUsers: async (_workspace, user) => enforceScope && user.role !== 'super_admin'
      ? users.filter(item => user.role === 'sales_agent' ? item.id === user.id : item.team_id === user.team_id)
      : users,
    listLeads: async params => {
      listLeadCalls.push(params);
      if (!enforceScope) return leads;
      return leads.filter(item => (!params.agentId || item.assigned_agent_id === params.agentId)
        && (params.user.role === 'super_admin' || (params.user.role === 'sales_agent' ? item.assigned_agent_id === params.user.id : item.assigned_team_id === params.user.team_id)));
    },
    listCustomers: async () => [],
    listFollowUps: async () => [],
    reportActivities: async () => activities,
    findUser: async (_workspaceId, id) => users.find(item => item.id === id) || null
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
  assert.equal(response.payload.data.summary.contactedLeads, 0);
  assert.equal(response.payload.data.summary.responseSlaRatePercent, null);
  assert.equal(response.payload.data.summary.averageResponseSeconds, null);
  assert.equal(response.payload.data.activity.workingTotal, 1, 'the performed action stays credited to Agent A');
  assert.equal(response.payload.data.activity.byHour[0].call, 1);
});

test('company, team and agent Activity reports keep current-portfolio coverage and historical actor counts distinct', async () => {
  const agentB = { ...agentA, id: 'agent-b', full_name: 'Agent B', team_id: 'team-b', team_name: 'Team B' };
  const admin = { id: 'admin', role: 'super_admin', workspace_id: 'workspace-1' };
  const ownLead = { ...reassignedLead, id: 'owned-by-a', assigned_agent_id: agentA.id, assigned_team_id: agentA.team_id };
  const otherLead = { ...reassignedLead, id: 'owned-by-b' };
  const responseEvent = (id, lead, performer) => ({
    id, lead_id: lead.id, agent_id: performer.id, activity_type: 'Call logged',
    created_at: '2026-12-11T06:00:00Z'
  });
  const { api } = createApi({
    users: [manager, agentA, agentB],
    leads: [ownLead, reassignedLead, otherLead],
    activities: [
      responseEvent('a-owned-work', ownLead, agentA),
      responseEvent('a-transferred-work', reassignedLead, agentA),
      responseEvent('a-other-team-work', otherLead, agentA),
      responseEvent('b-transferred-work', reassignedLead, agentB),
      { ...responseEvent('b-reminder', otherLead, agentB), activity_type: 'Call scheduled' }
    ],
    enforceScope: true
  });
  const query = 'dateRange=custom&startDate=2026-12-01&endDate=2026-12-11';
  async function request(user, suffix = '') {
    const response = {};
    await api.handle({ method: 'GET' }, response, new URL(`/api/reports/sales-activity?${query}${suffix}`, 'https://crm.test'), user);
    assert.equal(response.statusCode, 200);
    return response.payload.data;
  }
  const company = await request(admin);
  const a = company.agents.find(item => item.agentId === agentA.id);
  const b = company.agents.find(item => item.agentId === agentB.id);
  assert.equal(company.summary.contactedLeads, 2);
  assert.equal(company.summary.responseMeasuredCount, 2);
  assert.equal(company.summary.contactedLeads, company.agents.reduce((sum, row) => sum + row.contactedLeads, 0));
  assert.equal(a.assignedLeads, 1);
  assert.equal(a.contactedLeads, 1);
  assert.equal(a.contactCoveragePercent, 100);
  assert.equal(a.totalActivities, 3);
  assert.equal(b.assignedLeads, 2);
  assert.equal(b.contactedLeads, 1);
  assert.equal(b.contactCoveragePercent, 50);
  const team = await request(manager);
  assert.equal(team.summary.assignedLeads, 1);
  assert.equal(team.summary.contactedLeads, 1);
  assert.equal(team.summary.totalActivities, 3, 'historical work is aggregated by in-scope performer, without disclosing transferred lead records');
  assert.ok(team.agents.every(item => item.teamId === manager.team_id));
  const individual = await request({ ...agentA, workspace_id: 'workspace-1' });
  assert.deepEqual(individual.agents.map(row => row.agentId), [agentA.id]);
  assert.equal(individual.summary.contactedLeads, 1);
  assert.equal(individual.summary.totalActivities, 3);
  const otherRequested = await request({ ...agentA, workspace_id: 'workspace-1' }, '&agentId=agent-b');
  assert.deepEqual(otherRequested.agents, []);
  assert.equal(otherRequested.summary.assignedLeads, 0);
  assert.equal(otherRequested.summary.totalActivities, 0);
  assert.equal(otherRequested.summary.responseSlaRatePercent, null);
});

test('legacy summary CSV exports N/A rather than null% or an invented zero response', async () => {
  const { api, setRequestBody } = createApi();
  setRequestBody({ dateRange: 'custom', startDate: '2026-12-11', endDate: '2026-12-11', teamId: 'team-a' });
  const response = {
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = String(body || ''); this.writableEnded = true; }
  };
  await api.handle({ method: 'POST' }, response, new URL('/api/reports/export', 'https://crm.test'), manager);
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /"Agent A","0","0","N\/A"/);
  assert.doesNotMatch(response.body, /null%/);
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
