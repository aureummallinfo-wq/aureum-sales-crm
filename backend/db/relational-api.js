Warning: truncated output (original token count: 31639)
Total output lines: 854

const statusTags = require('../../frontend/shared/crm-status-tags');
const crypto = require('node:crypto');
const { canViewOwnedRecord, canAccessScreen, canAccessOperationalRequest, hasCompanyDataAccess, normalizeScreenAccess } = require('../security-utils');
const { deriveAureumEmail } = require('../user-email');
const { notePlan, validateFollowUpSchedule, uniqueFollowUps, isCompletedFollowUp } = require('../followup-workflow');
const { parsePagination, PaginationValidationError } = require('../pagination');

function createRelationalApi({ repository, workspaceId, json, readBody, readBodyLimited, safeText, validateEmail, validatePhone, validateIsoDate, passwordHash, passwordPolicySatisfied, generateTemporaryPassword = () => `Aureum${crypto.randomBytes(8).toString('hex')}!9`, temporaryPasswordExpiry = () => new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(), leadView, customerView, followUpView, publicUser, userManagementView, notificationView, rolePermissions, spreadsheetToCsv, crmTimezone, appReleaseStorage, appReleaseDownloadSecret = process.env.AUREUM_APP_RELEASE_DOWNLOAD_SECRET || process.env.AUREUM_SESSION_SECRET || process.env.SESSION_SECRET || 'aureum-sales-crm-development-session-secret' }) {
  const teamCommunicationEnabled = String(process.env.AUREUM_TEAM_COMMUNICATION || (String(process.env.NODE_ENV || 'development').toLowerCase() === 'production' ? 'false' : 'true')).trim().toLowerCase() !== 'false';
  const APP_RELEASE_DOWNLOAD_TTL_MS = 15 * 60 * 1000;
  function createAppReleaseDownloadToken(release) {
    const expiresAt = Date.now() + APP_RELEASE_DOWNLOAD_TTL_MS;
    const payload = `${workspaceId}:${release.id}:${expiresAt}`;
    const signature = crypto.createHmac('sha256', appReleaseDownloadSecret).update(payload).digest('hex');
    return `${expiresAt}.${signature}`;
  }
  function validAppReleaseDownloadToken(release, token) {
    const [expiresAtText, signature] = String(token || '').split('.');
    const expiresAt = Number(expiresAtText);
    if (!Number.isSafeInteger(expiresAt) || expiresAt < Date.now() || !/^[a-f0-9]{64}$/.test(signature || '')) return false;
    const payload = `${workspaceId}:${release.id}:${expiresAt}`;
    const expected = crypto.createHmac('sha256', appReleaseDownloadSecret).update(payload).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'));
  }
  function deny(res, message = 'Access denied - insufficient permission') { json(res, 403, { error: message }); return true; }
  function unauthenticated(res) { json(res, 401, { error: 'Authentication required' }); return true; }
  function role(user, roles, res, screen = '') {
    if (!user) { unauthenticated(res); return false; }
    // Screen-specific routes must use the same effective access decision as
    // the SPA. This keeps retired screens blocked even when an old role list
    // or saved screen_access value still contains the route.
    if (screen) {
      if (canAccessScreen(user, screen)) return true;
      deny(res); return false;
    }
    if (roles.includes(user.role) || (user.role === 'hr' && roles.includes('project_manager')) || (screen && canAccessScreen(user, screen))) return true;
    deny(res); return false;
  }
  function companyScopeUser(user) { return hasCompanyDataAccess(user) ? { ...user, role: 'super_admin' } : user; }
  function canManageOperationalData(user) { return Boolean(user && (['super_admin', 'sales_manager'].includes(user.role) || hasCompanyDataAccess(user))); }
  function dateInRange(value, dateFrom, dateTo) {
    const raw = String(value || '');
    const valid = item => /^\d{4}-\d{2}-\d{2}$/.test(String(item || ''));
    const date = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : (() => { const parsed = new Date(raw); return Number.isNaN(parsed.getTime()) ? '' : new Intl.DateTimeFormat('en-CA', { timeZone: crmTimezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(parsed); })();
    if (!valid(dateFrom) && !valid(dateTo)) return true;
    return Boolean(date && (!valid(dateFrom) || date >= dateFrom) && (!valid(dateTo) || date <= dateTo));
  }
  function paginationRequest(url, res) {
    try { return { ok: true, value: parsePagination(url.searchParams) }; }
    catch (error) {
      if (error instanceof PaginationValidationError) { json(res, 400, { error: error.message }); return { ok: false, value: null }; }
      throw error;
    }
  }
  const PRESENCE_ONLINE_WINDOW_MS = 2 * 60 * 1000;
  const PRESENCE_AWAY_WINDOW_MS = 15 * 60 * 1000;
  function presenceStatus(user, now = Date.now()) {
    if (!user || user.status !== 'active') return 'Offline';
    const manual = String(user.presence_status || '').trim().toLowerCase();
    if (['online', 'away', 'offline'].includes(manual)) return manual[0].toUpperCase() + manual.slice(1);
    if (!user.last_login_at) return 'Offline';
    const lastActivity = Date.parse(user.last_activity_at || user.last_login_at || '');
    if (!Number.isFinite(lastActivity)) return 'Offline';
    const age = Math.max(0, now - lastActivity);
    if (age <= PRESENCE_ONLINE_WINDOW_MS) return 'Online';
    if (age <= PRESENCE_AWAY_WINDOW_MS) return 'Away';
    return 'Offline';
  }
  function canView(user, item) {
    return canViewOwnedRecord(user,item);
  }
  function canViewLead(user, lead) { return canView(user, lead); }
  function normalizeTags(value) {
    const source = Array.isArray(value) ? value : String(value || '').split(/[|;,]/);
    const seen = new Set();
    return source.map(tag => safeText(tag, 40)).filter(Boolean).filter(tag => { const key = tag.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 20);
  }

  function webhookView(item) {
    if (!item) return null;
    const status = String(item.status || 'inactive').toLowerCase();
    return { id: item.legacy_id || item.id, connectionName: item.connection_name, sourceType: item.source_type || item.source_platform, sourcePlatform: item.source_platform, intakeMode: item.intake_mode === 'staging' ? 'Staging inbox' : 'Direct to CRM', webhookUrl: `/api/webhooks/leads/${item.legacy_id || item.id}`, secretTokenMasked: '', status: status === 'active' ? 'Active' : 'Inactive', defaultLeadSource: item.default_lead_source || (item.source_platform === 'meta' ? 'Meta Lead Ads' : 'Webhook'), defaultLeadStatus: item.default_lead_status || 'New', defaultTags: item.default_tags || ['Imported Lead', 'Webhook Lead'], defaultAssignedTeam: item.default_assigned_team_id || null, defaultAssignedAgent: item.default_assigned_agent_id || null, autoAssignLead: Boolean(item.auto_assign_lead), duplicateCheckRule: item.duplicate_check_rule || 'externalLeadId', fieldMappings: item.field_mappings || {}, createdBy: item.created_by, createdAt: item.created_at, updatedAt: item.updated_at, lastReceivedAt: item.last_received_at || null, failedAttempts: item.failed_attempts || 0, unauthorizedAttempts: item.unauthorized_attempts || 0, healthStatus: status === 'active' ? (item.last_received_at ? 'Healthy' : 'No Recent Data') : 'Disabled' };
  }

  function taskView(item) {
    if (!item) return null;
    return {
      id: item.id,
      title: item.title,
      description: item.description || '',
      status: item.status,
      priority: item.priority,
      dueAt: item.due_at || null,
      completedAt: item.completed_at || null,
      assignedTo: item.assigned_to || null,
      assignedAgentId: item.assigned_agent_id || null,
      assignedAgent: item.assigned_agent || 'Unassigned',
      assignedAgentEmail: item.assigned_agent_email || null,
      assignedTeamId: item.assigned_team_id || null,
      createdBy: item.created_by || null,
      createdByName: item.created_by_name || null,
      leadId: item.lead_id || null,
      leadName: item.lead_name || null,
      customerId: item.customer_id || null,
      customerName: item.customer_name || null,
      followUpId: item.follow_up_id || null,
      createdAt: item.created_at,
      updatedAt: item.updated_at
    };
  }

  function searchView(result) { return { leads: result.leads.map(leadView), customers: result.customers.map(customerView), followUps: result.followUps.map(followUpView) }; }

  function localDate(value = new Date()) { const parts = new Intl.DateTimeFormat('en-US', { timeZone: crmTimezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value)); const map = Object.fromEntries(parts.map(part => [part.type, part.value])); return `${map.year}-${map.month}-${map.day}`; }
  function dateBounds(params = {}) { const today = localDate(); const range = params.dateRange || 'this_month'; let start = today; let end = today; const asDate = value => new Date(`${value}T00:00:00Z`); const iso = value => value.toISOString().slice(0, 10); if (range === 'yesterday') { const date = asDate(today); date.setUTCDate(date.getUTCDate() - 1); start = end = iso(date); } else if (range === 'this_week') { const date = asDate(today); date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7)); start = iso(date); date.setUTCDate(date.getUTCDate() + 6); end = iso(date); } else if (range === 'last_month') { const first = asDate(`${today.slice(0, 7)}-01`); first.setUTCMonth(first.getUTCMonth() - 1); start = iso(first); const last = asDate(`${today.slice(0, 7)}-01`); last.setUTCDate(0); end = iso(last); } else if (range === 'custom') { start = /^\d{4}-\d{2}-\d{2}$/.test(params.startDate || '') ? params.startDate : today; end = /^\d{4}-\d{2}-\d{2}$/.test(params.endDate || '') ? params.endDate : start; if (end < start) [start, end] = [end, start]; } else if (range === 'today') { start = end = today; } else if (range === 'all') { start = '1970-01-01'; end = '2999-12-31'; } else { start = `${today.slice(0, 7)}-01`; const next = asDate(start); next.setUTCMonth(next.getUTCMonth() + 1); next.setUTCDate(0); end = iso(next); } return { start, end, range }; }
  function recordDate(value) { if (!value) return ''; const text = String(value); if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10); return localDate(value); }
  function inDateRange(value, bounds) { const date = recordDate(value); return Boolean(date && date >= bounds.start && date <= bounds.end); }
  function isoDate(value) { return value.toISOString().slice(0, 10); }
  function addIsoDays(value, amount) { const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + amount); return isoDate(date); }
  function dateSpanDays(start, end) { return Math.floor((new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / 86400000) + 1; }
  function hasTimeComponent(value) { return /(?:T|\s)\d{2}:\d{2}/.test(String(value || '')); }
  function localHourBucket(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: crmTimezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(date);
    const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${map.year}-${map.month}-${map.day}T${map.hour}:00`;
  }
  function isoWeekStart(value) { const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7)); return isoDate(date); }
  function leadInflowGranularity(bounds, leads) {
    if (bounds.range === 'today' && leads.some(item => hasTimeComponent(item.received_at || item.created_at || item.updated_at))) return 'hour';
    const span = dateSpanDays(bounds.start, bounds.end);
    if (span <= 31) return 'day';
    if (span <= 366) return 'week';
    return 'month';
  }
  function leadInflowKey(value, granularity) {
    const date = recordDate(value);
    if (!date) return '';
    if (granularity === 'hour' && hasTimeComponent(value)) return localHourBucket(value) || date;
    if (granularity === 'week') return isoWeekStart(date);
    if (granularity === 'month') return date.slice(0, 7);
    return date;
  }
  function leadInflowBuckets(bounds, granularity) {
    if (granularity === 'hour') return Array.from({ length: 24 }, (_, hour) => `${bounds.start}T${String(hour).padStart(2, '0')}:00`);
    if (granularity === 'day') return Array.from({ length: dateSpanDays(bounds.start, bounds.end) }, (_, index) => addIsoDays(bounds.start, index));
    const buckets = new Set();
    for (let index = 0; index < dateSpanDays(bounds.start, bounds.end); index += 1) buckets.add(leadInflowKey(addIsoDays(bounds.start, index), granularity));
    return [...buckets];
  }
  function leadInflowData(leads, bounds) {
    const granularity = leadInflowGranularity(bounds, leads);
    const counts = new Map();
    for (const lead of leads) { const value = lead.received_at || lead.created_at || lead.updated_at; const key = leadInflowKey(value, granularity); if (key) counts.set(key, (counts.get(key) || 0) + 1); }
    return leadInflowBuckets(bounds, granularity).map(label => ({ label, leads: counts.get(label) || 0 }));
  }
  function reportRows(users, leads, customers, followUps) { return users.filter(item => ['sales_agent', 'sales_manager'].includes(item.role)).map(agent => { const assignedLeads = leads.filter(item => item.assigned_agent_id === agent.id); const assignedCustomers = customers.filter(item => item.assigned_agent_id === agent.id); const assignedFollowUps = followUps.filter(item => item.assigned_agent_id === agent.id); const closedDeals = assignedLeads.filter(item => item.status === 'Closed Won').length; const overdue = assignedFollowUps.filter(item => item.status === 'Overdue').length; const conversion = assignedLeads.length ? Number((closedDeals / assignedLeads.length * 100).toFixed(1)) : 0; return { agentId: agent.id, agentName: agent.full_name, agentRole: agent.role === 'sales_manager' ? 'Sales Manager' : 'Sales Executive', teamId: agent.team_id, teamName: agent.team_name || agent.team_id || 'Unassigned', status: agent.status === 'active' ? 'Active' : 'Inactive', presenceStatus: presenceStatus(agent), assignedLeads: assignedLeads.length, contactedLeads: assignedLeads.filter(item => item.status !== 'New').length, hotLeads: assignedLeads.filter(item => ['Hot', 'Negotiation'].includes(item.status)).length, followUpsAssigned: assignedFollowUps.length, followUpsCompleted: assignedFollowUps.filter(item => isCompletedFollowUp(item)).length, overdueFollowUps: overdue, closedDeals, lostLeads: assignedLeads.filter(item => ['Not Interested', 'Invalid'].includes(item.status)).length, totalCustomers: assignedCustomers.length, conversionRate: conversion, lastActivityAt: agent.last_activity_at || agent.last_login_at || agent.updated_at }; }); }

  async function reportData(user, params = {}) {
    const bounds = dateBounds(params); const leadStatus = params.leadStatus && params.leadStatus !== 'all' ? params.leadStatus : ''; const leadSource = params.leadSource && params.leadSource !== 'all' ? params.leadSource : ''; const followUpStatus = params.followUpStatus && params.followUpStatus !== 'all' ? params.followUpStatus : ''; const requestedAgent = params.agentId && params.agentId !== 'all' ? params.agentId : ''; const requestedTeam = params.teamId && params.teamId !== 'all' ? params.teamId : '';
    const reportUser = companyScopeUser(user);
    const [users, rawLeads, rawCustomers, rawFollowUps] = await Promise.all([repository.listUsers(workspaceId, reportUser), repository.listLeads({ workspaceId, user: reportUser, status: leadStatus, source: leadSource, agentId: requestedAgent }), repository.listCustomers({ workspaceId, user: reportUser }), repository.listFollowUps({ workspaceId, user: reportUser })]);
    const scopedUsers = users.filter(item => ['sales_agent', 'sales_manager'].includes(item.role) && (!requestedAgent || item.id === requestedAgent) && (!requestedTeam || item.team_id === requestedTeam)); const visibleAgentIds = new Set(scopedUsers.map(item => item.id)); const teamLabels = Object.fromEntries([...new Set(scopedUsers.map(item => item.team_id).filter(Boolean))].map(teamId => [teamId, scopedUsers.find(item => item.team_id === teamId)?.team_name || teamId]));
    // Keep current-state ownership cards aligned with the corresponding list
    // screens. The selected date range applies to report metrics and charts,
    // while the "My ..." cards represent the complete active assigned scope.
    const scopedLeads = rawLeads.filter(item => visibleAgentIds.has(item.assigned_agent_id));
    const scopedCustomers = rawCustomers.filter(item => visibleAgentIds.has(item.assigned_agent_id));
    const scopedFollowUps = rawFollowUps.filter(item => visibleAgentIds.has(item.assigned_agent_id));
    const leads = scopedLeads.filter(item => inDateRange(item.received_at || item.created_at || item.updated_at, bounds)); const customers = scopedCustomers.filter(item => inDateRange(item.lead_received_at || item.lead_created_at || item.created_at || item.updated_at, bounds)); const followUps = scopedFollowUps.filter(item => inDateRange(item.due_date, bounds) && (!followUpStatus || item.status === followUpStatus));
    const closedWon = leads.filter(item => item.status === 'Closed Won').length; const completed = followUps.filter(item => isCompletedFollowUp(item)).length; const conversionRate = leads.length ? Number((closedWon / leads.length * 100).toFixed(1)) : 0;
    const agentReports = reportRows(scopedUsers, leads, customers, followUps);
    const leadSourcePerformance = [...new Set(leads.map(item => item.lead_source).filter(Boolean))].map(label => ({ label, value: leads.filter(item => item.lead_source === label).length }));
    const leadInflow = leadInflowData(leads, bounds);
    const newLeads = leads.filter(item => item.status === 'New').length;
    const followUpsDue = followUps.filter(item => ['Pending', 'Rescheduled', 'Contacted'].includes(item.status) && !item.completed_at).length;
    const overdueFollowUps = followUps.filter(item => item.status === 'Overdue').length;
    const activeCustomers = customers.filter(item => !['Closed Won', 'Closed Lost', 'Not Interested', 'Invalid'].includes(item.customer_status)).length;
    const currentClosedWon = scopedLeads.filter(item => item.status === 'Closed Won').length;
    const currentOverdueFollowUps = scopedFollowUps.filter(item => item.status === 'Overdue').length;
    const summary = { totalAgents: scopedUsers.length, totalLeads: leads.length, assignedLeads: leads.length, newLeads, contactedLeads: leads.filter(item => item.status !== 'New').length, hotLeads: leads.filter(item => item.status === 'Hot').length, followUpsDue, followUpsCompleted: completed, overdueFollowUps, totalCustomers: customers.length, activeCustomers, closedDeals: closedWon, lostLeads: leads.filter(item => ['Closed Lost','Not Interested'].includes(item.status)).length, conversionRate, myLeads: scopedLeads.length, myHotLeads: scopedLeads.filter(item => item.status === 'Hot').length, myFollowUpsToday: scopedFollowUps.filter(item => item.due_date === localDate()).length, myOverdueFollowUps: currentOverdueFollowUps, myCustomers: scopedCustomers.length, myClosedDeals: currentClosedWon };
    return { role: user.role, scope: hasCompanyDataAccess(user) ? 'company' : user.role === 'sales_manager' ? 'team' : 'assigned', dateRange: bounds.range, summary, leadInflow, agentReports, followUps, leadReport: { totalLeads: leads.length, newLeads, contactedLeads: leads.filter(item => item.status !== 'New').length, hotLeads: leads.filter(item => item.status === 'Hot').length, warmLeads: leads.filter(item => item.status === 'Contacted').length, coldLeads: leads.filter(item => item.status === 'Cold').length, closedWon, closedLost: leads.filter(item => ['Closed Lost','Not Interested'].includes(item.status)).length, conversionRate }, customerReport: { totalCustomers: customers.length, activeCustomers, hotCustomers: customers.filter(item => item.customer_status === 'Hot').length, bookingInterestedCustomers: customers.filter(item => item.customer_status === 'Hot').length, closedCustomers: customers.filter(item => item.customer_status === 'Closed Won').length, lostCustomers: customers.filter(item => ['Closed Lost','Not Interested'].includes(item.customer_status)).length }, followUpReport: { totalFollowUps: followUps.length, todaysFollowUps: followUps.filter(item => item.due_date === localDate()).length, completedFollowUps: completed, overdueFollowUps, missedFollowUps: followUps.filter(item => item.status === 'Missed').length, rescheduledFollowUps: followUps.filter(item => item.status === 'Rescheduled').length, completionRate: followUps.length ? Number((completed / followUps.length * 100).toFixed(1)) : 0 }, charts: { conversionOverview: ["New","Contacted","Follow-up","Visit Scheduled","Visit Completed","Negotiation","Closed Won"].map(stage => ({ stage, count: leads.filter(item => item.status === stage).length, percentage: leads.length ? Number((leads.filter(item => item.status === stage).length / leads.length * 100).toFixed(1)) : 0 })), leadSourcePerformance, followUpStatusPerformance: ['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'].map(label => ({ label, value: followUps.filter(item => item.status === label).length })), agentConversionPerformance: agentReports.map(row => ({ label: row.agentName, value: row.conversionRate })) }, meta: { generatedAt: new Date().toISOString(), timezone: crmTimezone, currency: 'PKR' }, filters: { dateRange: bounds.range, teamId: requestedTeam || 'all', agentId: requestedAgent || 'all', leadStatus: leadStatus || 'all', leadSource: leadSource || 'all', followUpStatus: followUpStatus || 'all', startDate: bounds.start, endDate: bounds.end, teams: [...new Set(scopedUsers.map(item => item.team_id).filter(Boolean))], teamLabels, agents: scopedUsers.map(item => ({ id: item.id, name: item.full_name, teamId: item.team_id })) } };
  }

  async function reportAgentDetail(user, identifier, params = {}) {
    const target = await repository.findUser(workspaceId, identifier); if (!target) return null; if (user.role === 'sales_manager' && target.team_id !== user.team_id) return null;
    const [report, leads, customers, followUps, activity] = await Promise.all([reportData(user, { ...params, agentId: target.id }), repository.listLeads({ workspaceId, user: { ...user, role: 'super_admin' }, agentId: target.id }), repository.listCustomers({ workspaceId, user: { ...user, role: 'super_admin' } }), repository.listFollowUps({ workspaceId, user: { ...user, role: 'super_admin' } }), repository.userActivity(workspaceId, target.id)]);
    const row = report.agentReports.find(item => item.agentId === target.id) || { agentId: target.id, agentName: target.full_name, agentRole: target.role === 'sales_manager' ? 'Sales Manager' : 'Sales Executive', teamName: target.team_name || target.team_id || 'Unassigned', status: target.status === 'active' ? 'Active' : 'Inactive', assignedLeads: 0, contactedLeads: 0, hotLeads: 0, followUpsCompleted: 0, overdueFollowUps: 0, totalCustomers: 0, closedDeals: 0, lostLeads: 0, conversionRate: 0 };
    const agentLeads = leads.filter(item => item.assigned_agent_id === target.id); const agentCustomers = customers.filter(item => item.assigned_agent_id === target.id); const agentFollowUps = followUps.filter(item => item.assigned_agent_id === target.id);
    return { agent: row, overview: { assignedLeads: row.assignedLeads, contactedLeads: row.contactedLeads, hotLeads: row.hotLeads, followUpsCompleted: row.followUpsCompleted, overdueFollowUps: row.overdueFollowUps, customersHandled: row.totalCustomers, closedDeals: row.closedDeals, lostLeads: row.lostLeads, conversionRate: row.conversionRate }, leads: agentLeads.map(item => ({ ...leadView(item), leadId: item.id, leadName: item.full_name, interestedIn: item.interested_in, leadSource: item.lead_source, createdAt: item.created_at, lastContactedAt: item.last_contacted_at, nextFollowUpAt: item.next_follow_up_at })), customers: agentCustomers.map(item => ({ ...customerView(item), customerId: item.id, customerName: item.full_name, interestedIn: item.interested_in, customerStatus: item.customer_status, lastActivityAt: item.updated_at, nextFollowUpAt: item.next_follow_up_at })), followUps: agentFollowUps.map(item => ({ ...followUpView(item), followUpId: item.id, customerName: item.customer_name, followUpType: item.follow_up_type, dueDate: item.due_date, dueTime: item.due_time, completedAt: item.completed_at })), activity: activity.map(item => ({ ...item, activityType: item.activity_type || item.action, createdAt: item.created_at })) };
  }

  async function handle(req, res, url, user) {
    const pathname = url.pathname;
    if (user?.workspace_id && user.workspace_id !== workspaceId) return deny(res,'Access denied - account belongs to another portal.');
    if (user?.must_change_password && !pathname.startsWith('/api/account/') && !pathname.startsWith('/api/auth/')) return json(res, 403, { error: 'Password change required before accessing the workspace.', code: 'PASSWORD_CHANGE_REQUIRED' });
    if (user && !canAccessOperationalRequest(user, pathname, req.method)) return deny(res);
    if (!teamCommunicationEnabled && (pathname === '/api/chat' || pathname.startsWith('/api/chat/'))) return json(res, 410, { error: 'Team Communication has been removed from this CRM.' });

    const releaseDownload = pathname.match(/^\/api\/app\/releases\/([^/]+)\/download$/);
    if (releaseDownload && req.method === 'GET') {
      const release = await repository.getAppRelease(workspaceId, releaseDownload[1]);
      if (!release || !release.isPublished || !appReleaseStorage?.fileExists(release.storageKey)) return json(res, 404, { error: 'Published Android release not found.' });
      const hasSignedDownload = validAppReleaseDownloadToken(release, url.searchParams.get('token'));
      if (!user && !hasSignedDownload) return unauthenticated(res);
      await repository.recordAppReleaseDownload(workspaceId, release.id);
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': String(release.fileSize), 'Content-Disposition': `attachment; filename="${release.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      appReleaseStorage.createReadStream(release.storageKey).on('error', error => { console.error('APK download failed:', error.message); if (!res.headersSent) res.writeHead(500); res.end(); }).pipe(res);
      return true;
    }
    if (req.method === 'GET' && pathname === '/api/app/releases/latest') {
      if (!user) return unauthenticated(res);
      const release = await repository.getLatestAppRelease(workspaceId);
      if (!release) return json(res, 200, { data: null });
      const { storageKey, ...publicRelease } = release;
      return json(res, 200, { data: { ...publicRelease, downloadUrl: `/api/app/releases/${release.id}/download?token=${encodeURIComponent(createAppReleaseDownloadToken(release))}` } });
    }
    if (req.method === 'GET' && pathname === '/api/app/releases') {
      if (!role(user, ['super_admin'], res)) return true;
      return json(res, 200, { data: await repository.listAppReleases(workspaceId) });
    }
    const releaseAction = pathname.match(/^\/api\/app\/releases\/([^/]+)\/(publish|unpublish)$/);
    if (releaseAction && req.method === 'POST') {
      if (!role(user, ['super_admin'], res)) return true;
      const result = releaseAction[2] === 'publish' ? await repository.publishAppRelease(workspaceId, releaseAction[1]) : await repository.unpublishAppRelease(workspaceId, releaseAction[1]);
      return result ? json(res, 200, { data: result }) : json(res, 404, { error: 'Android release not found.' });
    }
    if (req.method === 'POST' && pathname === '/api/app/releases') {
      if (!role(user, ['super_admin'], res)) return true;
      if (!appReleaseStorage) return json(res, 503, { error: 'Android release storage is not configured.' });
      const contentLength = Number(req.headers['content-length'] || 0);
      if (contentLength > appReleaseStorage.MAX_APK_BYTES) return json(res, 413, { error: 'APK file is too large.' });
      const versionName = String(url.searchParams.get('versionName') || '').trim();
      const versionCode = Number(url.searchParams.get('versionCode') || 0);
      const minimumVersionCode = Number(url.searchParams.get('minimumVersionCode') || 1);
      const fileName = String(url.searchParams.get('fileName') || 'aureum-crm.apk');
      const releaseNotes = String(url.searchParams.get('releaseNotes') || '');
      if (!versionName || !Number.isInteger(versionCode) || versionCode < 1 || !Number.isInteger(minimumVersionCode) || minimumVersionCode < 1) return json(res, 422, { error: 'Version name and positive version codes are required.' });
      const storageKey = `android-${crypto.randomUUID()}.apk`;
      let uploaded;
      try { uploaded = await appReleaseStorage.writeApkRequest(req, storageKey); const release = await repository.createAppRelease(workspaceId, user, { versionName, versionCode, minimumVersionCode, fileName, releaseNotes, ...uploaded }); return release ? json(res, 201, { data: release }) : json(res, 422, { error: 'Android release could not be saved.' }); }
      catch (error) { await appReleaseStorage.remove(storageKey).catch(() => undefined); if (error.code === '23505') return json(res, 409, { error: 'That Android version code already exists.' }); if (error.code === 'PAYLOAD_TOO_LARGE') return json(res, 413, { error: error.message }); if (error.code === 'INVALID_APK') return json(res, 422, { error: error.message }); throw error; }
    }

    if (req.method === 'POST' && pathname === '/api/presence/heartbeat') {
      if (!user) return unauthenticated(res);
      const updated = await repository.updateLastActivity(user.id);
      const current = { ...user, ...(updated || {}) };
      return json(res, 200, { data: { userId: current.id, presenceStatus: presenceStatus(current), lastActivityAt: current.last_activity_at || new Date().toISOString() } });
    }

    if (req.method === 'PATCH' && pathname === '/api/presence/status') {
      if (!user) return unauthenticated(res);
      const body = await readBody(req);
      const requested = String(body.status || '').trim();
      if (!['Online', 'Away', 'Offline'].includes(requested)) return json(res, 422, { error: 'Choose Online, Away, or Offline.' });
      const updated = await repository.updatePresenceStatus(workspaceId, user.id, requested);
      if (!updated) return json(res, 404, { error: 'User not found.' });
      return json(res, 200, { data: { userId: updated.id, presenceStatus: requested, presenceMode: 'manual', lastActivityAt: updated.last_activity_at || null } });
    }

    if (req.method === 'GET' && (pathname === '/api/leads' || pathname === '/api/leads/my')) {
      const requestedScreen = pathname.endsWith('/my') ? 'my-leads' : 'leads';
      if (!role(user, pathname.endsWith('/my') ? ['super_admin', 'sales_manager', 'sales_agent'] : ['super_admin', 'sales_manager'], res, requestedScreen)) return true;
      const paging = paginationRequest(url, res); if (!paging.ok) return true;
      const result = await repository.listLeads({ workspaceId, user: pathname.endsWith('/my') ? { ...user, role: 'sales_agent' } : companyScopeUser(user), status: url.searchParams.get('status') || '', search: url.searchParams.get('q') || '', source: url.searchParams.get('source') || '', origin: url.searchParams.get('origin') || '', interest: url.searchParams.get('interest') || '', priority: url.searchParams.get('priority') || '', assignment: url.searchParams.get('assignment') || '', agentId: url.searchParams.get('agentId') || '', imported: url.searchParams.get('imported') || '', dateFrom: url.searchParams.get('dateFrom') || '', dateTo: url.searchParams.get('dateTo') || '', pagination: paging.value });
      const data = paging.value ? result.rows : result;
      return json(res, 200, { scope: pathname.endsWith('/my') ? 'my' : 'all', requestedBy: user.role, data: data.map(leadView), ...(paging.value ? { meta: result.meta } : {}) });
    }

    const savedNote = pathname.match(/^\/api\/(leads|customers)\/([^/]+)\/notes(?:\/([^/]+)(\/history)?)?$/);
    if (savedNote && (req.method==='PATCH' || req.method==='GET')) {
      if (!user) return unauthenticated(res);
      const [,entity,id,noteId,history]=savedNote; const kind=entity==='leads'?'lead':'customer';
      const parent=kind==='lead'?await repository.getLead(workspaceId,id):await repository.getCustomer(workspaceId,id);
      if(!parent)return json(res,404,{error:'Record not found'});
      if(!canView(user,parent))return deny(res);
      if(req.method==='GET' && !noteId)return json(res,200,{data:await repository.listSavedNotes(workspaceId,kind,id,user)});
      if(req.method==='GET' && history) { const data=await repository.noteHistory(workspaceId,kind,id,noteId,user); return data?json(res,200,{data}):deny(res); }
      if(req.method!=='PATCH' || !noteId || history)return json(res,405,{error:'Method not allowed'});
      if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(noteId))return json(res,404,{error:'Note not found'});
      const body=await readBody(req);
      if(typeof body.note!=='string' || !body.note.trim() || body.note.length>2000 || !Number.isSafeInteger(body.version) || body.version<1)return json(res,422,{error:'Enter 1-2000 characters and a valid note version.'});
      const result=await repository.editSavedNote(workspaceId,kind,id,noteId,user,{note:body.note,version:body.version});
      return json(res,result.status,result);
    }

    if (req.method === 'PATCH' && pathname === '/api/leads/bulk-assign') {
      if (!role(user, ['super_admin', 'sales_manager'], res)) return true;
      const body = await readBodyLimited(req, 100000);
      const leadIds = [...new Set((Array.isArray(body.lead_ids) ? body.lead_ids : []).map(value => safeText(value, 120)).filter(Boolean))];
      const assignedAgent = safeText(body.assigned_agent_id, 120);
      const assignedTeam = safeText(body.assigned_team_id, 120);
      const reassignmentReason = safeText(body.reassignment_reason || body.reason, 500);
      const clearAgent = body.clear_agent === true;
      if (!leadIds.length) return json(res, 422, { error: 'Select at least one lead.' });
      if (leadIds.length > 250) return json(res, 413, { error: 'Assign up to 250 leads at a time.' });
      if (!assignedAgent && !assignedTeam && !clearAgent) return json(res, 422, { error: 'Choose a team, an agent, or clear the current agent assignment.' });
      const updated = await repository.bulkAssignLeads(workspaceId, leadIds, user, { assignedAgent, assignedTeam, clearAgent, reassignmentReason });
      if (!updated) return json(res, 422, { error: 'The selected leads or assignment target is outside your permitted scope.' });
      return json(res, 200, { data: updated.map(leadView), meta: { updated: updated.length } });
    }

    if (req.method === 'DELETE' && pathname === '/api/leads/bulk-delete') {
      return json(res, 409, { error: 'Lead records are protected and cannot be deleted. Use assignment, status, or archive workflow instead.' });
    }

    if (req.method === 'DELETE' && pathname === '/api/leads/bulk-delete-unassigned') {
      return json(res, 409, { error: 'Lead records are protected and cannot be deleted. Use assignment, status, or archive workflow instead.' });
    }

    const leadMatch = pathname.match(/^\/api\/leads\/([^/]+)$/);
    if (req.method === 'GET' && leadMatch) {
      if (!user) return unauthenticated(res);
      const lead = await repository.getLead(workspaceId, leadMatch[1]);
      if (!lead) return json(res, 404, { error: 'Lead not found' });
      if (!canViewLead(user, lead)) return deny(res, 'Access denied - lead is outside your ownership scope');
      return json(res, 200, { data: leadView(lead) });
    }

    if (req.method === 'DELETE' && leadMatch) {
      return json(res, 409, { error: 'Lead records are protected and cannot be deleted. Use assignment, status, or archive workflow instead.' });
    }

    const leadCustomerMatch = pathname.match(/^\/api\/leads\/([^/]+)\/customer$/);
    if (req.method === 'POST' && leadCustomerMatch) {
      if (!user) return unauthenticated(res);
      const lead = await repository.getLead(workspaceId, leadCustomerMatch[1]);
      if (!lead) return json(res, 404, { error: 'Lead not found' });
      if (!canViewLead(user, lead)) return deny(res, 'Access denied - lead is outside your ownership scope');
      const body = await readBody(req);
      try {
        const result = await repository.createCustomerFromLead(workspaceId, lead.id, user, body);
        return json(res, result.created ? 201 : 200, { data: customerView(result.customer), created: result.created, follow_up_id: result.follow_up_id });
      } catch (error) { return json(res, 422, { error: error.message }); }
    }

    const reassignmentAcknowledge = pathname.match(/^\/api\/leads\/([^/]+)\/reassignment\/acknowledge$/);
    if (req.method === 'POST' && reassignmentAcknowledge) {
      if (!user) return unauthenticated(res);
      const lead = await repository.getLead(workspaceId, reassignmentAcknowledge[1]);
      if (!lead) return json(res, 404, { error: 'Lead not found' });
      if (!canViewLead(user, lead)) return deny(res, 'Access denied - lead is outside your ownership scope');
      const acknowledged = await repository.acknowledgeLeadReassignment(workspaceId, lead.id, user);
      return json(res, 200, { data: { acknowledged } });
    }

    if (req.method === 'PATCH' && leadMatch) {
      if (!user) return unauthenticated(res);
      const current = await repository.getLead(workspaceId, leadMatch[1]);
      if (!current) return json(res, 404, { error: 'Lead not found' });
      if (!canViewLead(user, current)) return deny(res, 'Access denied - lead is outside your ownership scope');
      const body = await readBody(req);
      if (body.email !== undefined && body.email && !validateEmail(body.email)) return json(res, 422, { error: 'Enter a valid email address.' });
      if (body.phone !== undefined && !validatePhone(body.phone)) return json(res, 422, { error: 'Enter a valid phone number.' });
      const editable = ['full_name', 'phone', 'whatsapp_number', 'email', 'city', 'area', 'interested_in', 'property_type', 'budget', 'preferred_location', 'purpose', 'buying_timeline', 'lead_source', 'priority', 'next_follow_up_at', 'status', 'financing_required', 'tags', 'closure_reason'];
      if (body.status !== undefined && !statusTags.isValid(body.status)) return json(res,422,{error:'Invalid lead status.'});
      const patch = Object.fromEntries(editable.filter(field => body[field] !== undefined).map(field => [field, field === 'financing_required' ? Boolean(body[field]) : field === 'tags' ? normalizeTags(body[field]) : body[field]]));
      const lead = await repository.updateLead(workspaceId, current.id, user, patch);
      return json(res, 200, { data: leadView(lead) });
    }

    if (req.method === 'POST' && pathname === '/api/leads/import/parse') {
      if (!role(user, ['super_admin', 'sales_manager', 'sales_agent'], res)) return true;
      const body = await readBodyLimited(req, 10000000);
      const fileName = safeText(body.file_name, 180);
      const encoded = String(body.file_base64 || '').replace(/^data:.*?;base64,/, '');
      if (!fileName || !/\.(xlsx|xls)$/i.test(fileName) || !encoded) return json(res, 422, { error: 'Upload a valid Excel file.' });
      if (typeof spreadsheetToCsv !== 'function') return json(res, 503, { error: 'Excel import is unavailable on this server.' });
      try {
        const csv = spreadsheetToCsv(Buffer.from(encoded, 'base64'), fileName);
        return json(res, 200, { data: { csv, fileName } });
      } catch (error) {
        return json(res, 422, { error: error.message || 'The Excel file could not be read.' });
      }
    }

    if (req.method === 'POST' && pathname === '/api/leads/import') …11639 tokens truncated…panyScopeUser(user));
      return json(res, 200, { data: people.filter(person => person.status === 'active').map(person => ({ id: person.id, fullName: person.full_name, role: person.role })) });
    }
    if (pathname === '/api/goals' && req.method === 'GET') {
      if (!user) return unauthenticated(res);
      if (!canAccessScreen(user, 'goals')) return deny(res);
      const data = await repository.listGoals(workspaceId, user, { status: String(url.searchParams.get('status') || '').toLowerCase() });
      return json(res, 200, { scope: hasCompanyDataAccess(user) ? 'company' : 'assigned', data });
    }
    if (pathname === '/api/goals' && req.method === 'POST') {
      if (!user) return unauthenticated(res);
      if (!canAccessScreen(user, 'goals') || !canManageOperationalData(user)) return deny(res);
      const body = await readBody(req);
      const title = safeText(body.title, 160);
      const targetValue = Number(body.targetValue ?? body.target_value);
      const currentValue = Number(body.currentValue ?? body.current_value ?? 0);
      if (!title) return json(res, 422, { error: 'Goal title is required.' });
      if (!Number.isFinite(targetValue) || targetValue <= 0 || !Number.isFinite(currentValue) || currentValue < 0) return json(res, 422, { error: 'Enter a target greater than zero and a valid current value.' });
      if (body.startDate && !validateIsoDate(body.startDate)) return json(res, 422, { error: 'Start date must use YYYY-MM-DD.' });
      if (body.dueDate && !validateIsoDate(body.dueDate)) return json(res, 422, { error: 'Due date must use YYYY-MM-DD.' });
      if (body.startDate && body.dueDate && body.dueDate < body.startDate) return json(res, 422, { error: 'Due date cannot be before the start date.' });
      const goal = await repository.createGoal(workspaceId, user, { ...body, title, description: safeText(body.description, 5000), metric: safeText(body.metric || 'Completed tasks', 120), targetValue, currentValue });
      return goal ? json(res, 201, { data: goal }) : json(res, 422, { error: 'Goal could not be created. Check the assigned user.' });
    }
    const goalMatch = pathname.match(/^\/api\/goals\/([^/]+)$/);
    if (goalMatch && req.method === 'GET') {
      if (!user) return unauthenticated(res);
      if (!canAccessScreen(user, 'goals')) return deny(res);
      const goal = await repository.getGoal(workspaceId, user, goalMatch[1]);
      return goal ? json(res, 200, { data: goal }) : json(res, 404, { error: 'Goal not found.' });
    }
    if (goalMatch && req.method === 'PATCH') {
      if (!user) return unauthenticated(res);
      if (!canAccessScreen(user, 'goals') || !canManageOperationalData(user)) return deny(res);
      const body = await readBody(req);
      const patch = {};
      if (body.title !== undefined) patch.title = safeText(body.title, 160);
      if (body.description !== undefined) patch.description = safeText(body.description, 5000);
      if (body.metric !== undefined) patch.metric = safeText(body.metric, 120);
      if (body.targetValue !== undefined || body.target_value !== undefined) { const value = Number(body.targetValue ?? body.target_value); if (!Number.isFinite(value) || value <= 0) return json(res, 422, { error: 'Target must be greater than zero.' }); patch.targetValue = value; }
      if (body.currentValue !== undefined || body.current_value !== undefined) { const value = Number(body.currentValue ?? body.current_value); if (!Number.isFinite(value) || value < 0) return json(res, 422, { error: 'Current value must be zero or more.' }); patch.currentValue = value; }
      if (body.status !== undefined) { const value = String(body.status).toLowerCase(); if (!['active', 'at_risk', 'complete', 'paused', 'cancelled'].includes(value)) return json(res, 422, { error: 'Choose a valid goal status.' }); patch.status = value; }
      if (body.startDate !== undefined) { if (body.startDate && !validateIsoDate(body.startDate)) return json(res, 422, { error: 'Start date must use YYYY-MM-DD.' }); patch.startDate = body.startDate || null; }
      if (body.dueDate !== undefined) { if (body.dueDate && !validateIsoDate(body.dueDate)) return json(res, 422, { error: 'Due date must use YYYY-MM-DD.' }); patch.dueDate = body.dueDate || null; }
      if (body.assignedTo !== undefined || body.assigned_to !== undefined) patch.assignedTo = safeText(body.assignedTo ?? body.assigned_to, 120) || null;
      const goal = await repository.updateGoal(workspaceId, user, goalMatch[1], patch);
      return goal ? json(res, 200, { data: goal }) : json(res, 404, { error: 'Goal not found or assigned user is unavailable.' });
    }

    if (req.method === 'GET' && pathname === '/api/users/teams') { if (!user) return unauthenticated(res); const data=(await repository.listTeams(workspaceId)).map(team=>({...team,id:team.legacy_id||team.id})); return json(res, 200, { data }); }
    if (req.method === 'GET' && pathname === '/api/users/me') { if (!user) return unauthenticated(res); return json(res, 200, { user: publicUser(user) }); }
    if (req.method === 'GET' && pathname === '/api/users') { if (!role(user, ['super_admin', 'sales_manager'], res)) return true; const query=String(url.searchParams.get('search')||'').toLowerCase();const roleFilter=url.searchParams.get('role')||'';const statusFilter=String(url.searchParams.get('status')||'').toLowerCase();const inviteStatusFilter=String(url.searchParams.get('inviteStatus')||'').toLowerCase();const teamFilter=url.searchParams.get('teamId')||'';const dateFrom=url.searchParams.get('dateFrom')||'';const dateTo=url.searchParams.get('dateTo')||'';let data=await repository.listUsers(workspaceId,user);data=data.filter(item=>(!query||[item.full_name,item.email,item.phone].some(value=>String(value||'').toLowerCase().includes(query)))&&(!roleFilter||item.role===roleFilter)&&(!statusFilter||item.status===statusFilter||item.status===statusFilter.replace(/\s+/g,'_'))&&(!inviteStatusFilter||String(item.invite_status||'Not Sent').toLowerCase()===inviteStatusFilter)&&(!teamFilter||item.team_id===teamFilter)&&dateInRange(item.created_at,dateFrom,dateTo));return json(res, 200, { data: data.map(item => userManagementView(user, item)), teams:(await repository.listTeams(workspaceId)).map(team=>({...team,id:team.legacy_id||team.id})), meta:{total:data.length,page:1,pageSize:data.length||25,totalPages:data.length?1:0}, timezone:crmTimezone }); }
    if (req.method === 'GET' && pathname === '/api/agents') { if (!role(user, ['super_admin', 'sales_manager'], res)) return true; const dateFrom=url.searchParams.get('dateFrom')||'';const dateTo=url.searchParams.get('dateTo')||''; const data = (await repository.listUsers(workspaceId, user)).filter(item => ['sales_agent', 'sales_manager'].includes(item.role) && dateInRange(item.created_at,dateFrom,dateTo)); const rows = await repository.reportRows(workspaceId, user); return json(res, 200, { data: data.map(item => ({ ...publicUser(item), ...(rows.find(row => row.agentId === item.id) || {}), teamId: item.team_id })), timezone:crmTimezone }); }
    const managedRead = pathname.match(/^\/api\/(users|agents)\/([^/]+)(?:\/(leads|follow-ups|customers|activity|audit-log))?$/);
    if (managedRead && req.method === 'GET') { if (!role(user, ['super_admin', 'sales_manager'], res)) return true; const target=await repository.findUser(workspaceId,managedRead[2]);if(!target)return json(res,404,{error:'User not found'});if(user.role==='sales_manager'&&target.team_id!==user.team_id)return deny(res,'Access denied - user is outside your team');const tab=managedRead[3];if(tab==='leads')return json(res,200,{data:(await repository.listLeads({workspaceId,user:{role:'super_admin'}})).filter(item=>item.assigned_agent_id===target.id).map(leadView)});if(tab==='follow-ups')return json(res,200,{data:(await repository.listFollowUps({workspaceId,user:{role:'super_admin'}})).filter(item=>item.assigned_agent_id===target.id).map(followUpView)});if(tab==='customers')return json(res,200,{data:(await repository.listCustomers({workspaceId,user:{role:'super_admin'}})).filter(item=>item.assigned_agent_id===target.id).map(customerView)});const activity=await repository.userActivity(workspaceId,target.id);if(tab==='activity')return json(res,200,{data:activity});if(tab==='audit-log')return json(res,200,{data:activity,auditLogs:activity});const management=userManagementView(user,target);const auditLogs=activity.map(item=>({...item,createdAt:item.created_at,actorUserId:item.actor_user_id||null,actorName:item.actor_name||'Aureum workspace',action:item.action||item.activity_type,description:item.description||item.action||item.activity_type}));if(managedRead[1]==='agents'){const row=(await repository.reportRows(workspaceId,user)).find(item=>item.agentId===target.id)||{};return json(res,200,{user:management,data:{...publicUser(target),...row,full_name:target.full_name,team:target.team_id||'Unassigned',status:target.status}});}return json(res,200,{user:management,auditLogs,data:management}); }
    const screenAccessRoute = pathname.match(/^\/api\/users\/([^/]+)\/screen-access$/);
    if (screenAccessRoute && req.method === 'PATCH') {
      if (!role(user, ['super_admin'], res)) return true;
      const target = await repository.findUser(workspaceId, screenAccessRoute[1]);
      if (!target) return json(res, 404, { error: 'User not found.' });
      if (target.role === 'super_admin') return json(res, 422, { error: 'Super Admin access is always enabled and cannot be changed here.' });
      const body = await readBody(req);
      const screenAccess = normalizeScreenAccess(body.screenAccess ?? body.screen_access);
      if (!screenAccess?.length) return json(res, 422, { error: 'Choose at least one screen before saving access.' });
      const updated = await repository.setUserScreenAccess(workspaceId, user, target.id, screenAccess);
      return updated ? json(res, 200, { user: userManagementView(user, updated), data: userManagementView(user, updated) }) : json(res, 404, { error: 'User not found.' });
    }
    if (req.method === 'POST' && (pathname === '/api/users' || pathname === '/api/agents')) { if (!role(user, ['super_admin', 'sales_manager'], res)) return true; const body=await readBody(req);const roleKey=body.role||'sales_agent';const fullName=safeText(body.fullName||body.full_name,120);const email=safeText(body.email||deriveAureumEmail(fullName),160).toLowerCase();const phone=safeText(body.phone,32);const temporaryPassword=String(body.temporaryPassword||body.password||`Aureum${crypto.randomBytes(4).toString('hex').toUpperCase()}!9`);const status=String(body.status||'pending').toLowerCase().replace(/\s+/g,'_');const teamId=body.teamId||body.team_id||(user.role==='sales_manager'?user.team_id:null);if(!fullName||!validateEmail(email)||!['sales_agent','sales_manager','hr','project_manager'].includes(roleKey)||(user.role==='sales_manager'&&roleKey!=='sales_agent'))return json(res,400,{error:'Name and a valid email are required'});if(phone&&!validatePhone(phone))return json(res,422,{error:'Enter a valid phone number.'});if(!passwordPolicySatisfied(temporaryPassword))return json(res,422,{error:'Temporary password does not meet the password policy.'});try{const created=await repository.createUser(workspaceId,user,{...body,full_name:fullName,email,phone,team_id:teamId,role:roleKey,password_hash:passwordHash(temporaryPassword),status:['active','inactive','pending','suspended'].includes(status)?status:'pending',must_change_password:body.requirePasswordChangeOnFirstLogin!==false});return json(res,201,{user:userManagementView(user,created),data:created,email:{success:false,status:'draft',message:'Email delivery is not configured; connect an email provider before sending access credentials.'}});}catch(error){if(error.code==='23505')return json(res,409,{error:'Email already exists'});throw error;} }
    const resetPassword = pathname.match(/^\/api\/users\/([^/]+)\/reset-password$/);
    if (resetPassword && req.method === 'POST') {
      if (!role(user, ['super_admin', 'sales_manager'], res)) return true;
      const target = await repository.findUser(workspaceId, resetPassword[1]);
      if (!target) return json(res, 404, { error: 'User not found' });
      if (user.role === 'sales_manager' && (!user.team_id || target.team_id !== user.team_id || target.role !== 'sales_agent')) return deny(res, 'Managers can only reset passwords for team sales agents.');
      if (target.id === user.id) return json(res, 400, { error: 'Use My Account to change your own password.' });
      if (target.status !== 'active') return json(res, 409, { error: 'Activate this user before resetting their password.' });
      const temporaryPassword = generateTemporaryPassword();
      if (!passwordPolicySatisfied(temporaryPassword)) return json(res, 422, { error: 'Generated password does not meet the configured password policy.' });
      const expiresAt = temporaryPasswordExpiry();
      const updated = await repository.resetTemporaryPassword(workspaceId, user, target.id, passwordHash(temporaryPassword), crypto.createHash('sha256').update(temporaryPassword).digest('hex'), expiresAt);
      if (!updated) return json(res, 409, { error: 'User access changed. Refresh and try again.' });
      return json(res, 200, { success: true, message: 'Temporary password created. Share it securely with the user.', user: userManagementView(user, updated), credentials: { userId: target.id, email: target.email, temporaryPassword, expiresAt } });
    }
    const managedAction = pathname.match(/^\/api\/users\/([^/]+)\/(send-access-email|resend-access-email|change-password)$/);
    if (managedAction && req.method === 'POST') { if (!role(user, ['super_admin', 'sales_manager'], res)) return true; const target=await repository.findUser(workspaceId,managedAction[1]);if(!target)return json(res,404,{error:'User not found'});if(user.role==='sales_manager'&&(target.team_id!==user.team_id||target.role!=='sales_agent'))return deny(res,'Managers can only change passwords for team sales agents');if(managedAction[2]==='change-password'){if(target.id===user.id)return json(res,400,{error:'Use My Account to change your own password.'});const body=await readBody(req);const next=String(body.newPassword||body.new_password||'');const confirm=String(body.confirmPassword||body.confirm_password||'');if(!passwordPolicySatisfied(next))return json(res,422,{error:'Password does not meet the configured password policy.'});if(next!==confirm)return json(res,400,{error:'Passwords do not match.'});const updated=await repository.changePassword(workspaceId,target.id,passwordHash(next));return json(res,200,{success:true,message:'Password changed successfully.',user:userManagementView(user,updated||target)});}const temporary=`Aureum${crypto.randomBytes(4).toString('hex').toUpperCase()}!9`;const expiresAt=new Date(Date.now()+72*60*60*1000).toISOString();const updated=await repository.updateUser(workspaceId,target.id,{password_hash:passwordHash(temporary),status:'active',must_change_password:true});const invited=await repository.issueUserInvite(workspaceId,user,target.id,crypto.createHash('sha256').update(temporary).digest('hex'),expiresAt);return json(res,200,{user:userManagementView(user,invited||updated),email:{success:false,status:'draft',message:'Email delivery is not configured; connect an email provider before sending access credentials.'}}); }
    const managedUser = pathname.match(/^\/api\/(users|agents)\/([^/]+)(?:\/(status|team|leads|follow-ups|customers|activity))?$/);
    if (managedUser && req.method === 'DELETE' && managedUser[1] === 'users') { if (!role(user, ['super_admin'], res)) return true; const target = await repository.findUser(workspaceId, managedUser[2]); if (!target) return json(res, 404, { error: 'User not found' }); if (target.id === user.id) return deny(res, 'You cannot delete your own account.'); if (target.role === 'super_admin') return deny(res, 'Super Admin accounts cannot be deleted.'); const deleted = await repository.deleteUser(workspaceId, target.id, user); return deleted ? json(res, 200, { deleted: true, user: { id: deleted.id, fullName: deleted.full_name, email: deleted.email } }) : json(res, 404, { error: 'User not found' }); }
    if (managedUser && req.method === 'PATCH' && ['users','agents'].includes(managedUser[1])) { if (!role(user, ['super_admin','sales_manager'], res)) return true; const target=await repository.findUser(workspaceId,managedUser[2]);if(!target)return json(res,404,{error:'User not found'});if(user.role==='sales_manager'&&(target.team_id!==user.team_id||target.role!=='sales_agent'))return deny(res,'Managers can only edit team sales agents');if(managedUser[3]==='status'&&target.id===user.id)return deny(res,'You cannot change your own account status.');const body=await readBody(req);if(user.role==='sales_manager'&&body.role==='super_admin')return deny(res,'Managers cannot promote users to Super Admin');const patch={...body};if(body.fullName!==undefined)patch.full_name=body.fullName;if(body.teamId!==undefined)patch.team_id=body.teamId;if(body.password)patch.password_hash=passwordHash(body.password);if(body.status!==undefined)patch.status=String(body.status).toLowerCase().replace(/\s+/g,'_');delete patch.fullName;delete patch.teamId;const updated=await repository.updateUser(workspaceId,managedUser[2],patch,user);return updated?json(res,200,{user:userManagementView(user,updated),data:updated}):json(res,404,{error:'User not found'}); }

    const pref = pathname.match(/^\/api\/account\/preferences\/(notifications|appearance|display)$/); if (pref && (req.method === 'GET' || req.method === 'PATCH')) { if (!user) return unauthenticated(res); const key=pref[1]; if(req.method==='PATCH'){const body=await readBody(req);if(key==='appearance'&&body.theme&&!['light','dark','system'].includes(body.theme))return json(res,422,{error:'Unsupported appearance theme.'});if(key==='display'&&body.date_format&&!['DD MMM YYYY','MMM DD, YYYY','YYYY-MM-DD'].includes(body.date_format))return json(res,422,{error:'Unsupported date format.'});if(key==='display'&&body.time_format&&!['12-hour','24-hour'].includes(body.time_format))return json(res,422,{error:'Unsupported time format.'});const current=await repository.accountPreferences(workspaceId,user.id);await repository.updateAccountPreferences(workspaceId,user.id,key,{...(current[key]||{}),...body});}const current=await repository.accountPreferences(workspaceId,user.id);return json(res,200,{data:{...(current[key]||{}),...(key==='display'?{timezone:crmTimezone}:{})}}); }

    if (req.method === 'GET' && pathname === '/api/search') { if (!user) return unauthenticated(res); const query=String(url.searchParams.get('q')||'').trim(); if(query.length<2)return json(res,200,{data:{leads:[],customers:[],followUps:[]}}); return json(res,200,{data:searchView(await repository.search(workspaceId,user,query))}); }
    if (req.method === 'GET' && pathname === '/api/activity-logs') { if (!user) return unauthenticated(res); return json(res,200,{data:await repository.auditEvents(workspaceId)}); }

    if (req.method === 'GET' && pathname === '/api/dashboard/initial') {
      if (!user) return unauthenticated(res);
      const params = Object.fromEntries(url.searchParams.entries());
      const report = await reportData(user, params);
      const reportUser = ['project_manager', 'hr'].includes(user.role) ? { ...user, role: 'super_admin' } : user;
      const recentAgentId = String(url.searchParams.get('assignedAgentId') || '');
      const recent = await repository.listLeads({ workspaceId, user: reportUser, agentId: recentAgentId || undefined, pagination: { page: 1, pageSize: 8, offset: 0 } });
      const recentRows = Array.isArray(recent) ? recent : recent.rows;
      return json(res, 200, { scope: report.scope, data: {
        summary: report.summary,
        leadInflow: report.leadInflow,
        leadSources: report.charts.leadSourcePerformance.map(item => ({ name: item.label, value: item.value, count: item.value })),
        followUpPerformance: report.charts.followUpStatusPerformance,
        conversionOverview: report.charts.conversionOverview,
        recentLeads: recentRows.slice(0, 8).map(leadView),
        // reportData has already applied the selected dashboard date range.
        // Keep the card aligned with that range instead of narrowing it back
        // to today's date here.
        todayFollowUps: report.followUps.slice(0, 8).map(followUpView),
        agentPerformance: report.agentReports,
        meta: report.meta
      } });
    }
    const dashboardRoutes = new Set(['/api/dashboard/summary','/api/dashboard/lead-inflow','/api/dashboard/lead-sources','/api/dashboard/follow-up-performance','/api/dashboard/conversion-overview','/api/dashboard/recent-leads','/api/dashboard/today-follow-ups','/api/dashboard/agent-performance']);
     if (req.method === 'GET' && dashboardRoutes.has(pathname)) { if (!user) return unauthenticated(res); if (pathname === '/api/dashboard/agent-performance' && !role(user, ['super_admin', 'sales_manager', 'project_manager'], res)) return true; const params=Object.fromEntries(url.searchParams.entries()); const report=await reportData(user,params); const key=pathname.split('/').pop(); const selectedAgentId = String(url.searchParams.get('assignedAgentId') || ''); const data=key==='summary'?report.summary:key==='lead-inflow'?report.leadInflow:key==='lead-sources'?report.charts.leadSourcePerformance.map(item=>({ name:item.label, source:item.label, value:item.value, count:item.value, percentage:report.leadReport.totalLeads ? Number((item.value / report.leadReport.totalLeads * 100).toFixed(1)) : 0 })):key==='follow-up-performance'?report.charts.followUpStatusPerformance.map(item=>({ name:item.label, status:item.label, value:item.value, count:item.value })):key==='conversion-overview'?report.charts.conversionOverview:key==='recent-leads'?(await repository.listLeads({workspaceId,user: user.role === 'project_manager' ? { ...user, role: 'super_admin' } : user})).filter(item => !selectedAgentId || item.assigned_agent_id === selectedAgentId).filter(item => { const range = String(url.searchParams.get('recentDateRange') || params.dateRange || 'all'); if (range === 'all') return true; return inDateRange(item.received_at || item.created_at || item.updated_at, dateBounds({ ...params, dateRange: range })); }).slice(0,10).map(leadView):key==='today-follow-ups'?report.followUps.map(followUpView):report.agentReports.filter(item => item.agentRole === 'Sales Executive'); return json(res,200,{scope:report.scope,data}); }

    if (pathname === '/api/settings/webhooks' || pathname.startsWith('/api/settings/webhooks/')) {
      if (!role(user, ['super_admin'], res)) return true;
      if (req.method === 'GET' && pathname === '/api/settings/webhooks') { const data=(await repository.listWebhookConnections(workspaceId)).map(webhookView); return json(res,200,{data,meta:{total:data.length}}); }
      if (req.method === 'POST' && pathname === '/api/settings/webhooks') { const body=await readBody(req); if(!safeText(body.connectionName||body.connection_name,120))return json(res,422,{error:'Connection name is required'}); const secret=`aureum_wh_${require('node:crypto').randomBytes(24).toString('hex')}`;const created=await repository.createWebhookConnection(workspaceId,user,{...body,secret,secret_hash:require('node:crypto').createHash('sha256').update(secret).digest('hex')});return json(res,201,{data:webhookView(created),secretToken:secret,message:'Copy this secret now. It will not be shown again.'}); }
      const failedPath=pathname==='/api/settings/webhooks/failed-leads'; if(failedPath&&req.method==='GET')return json(res,200,{data:await repository.listFailedWebhookLeads(workspaceId)});
      const failedMatch=pathname.match(/^\/api\/settings\/webhooks\/failed-leads\/([^/]+)\/convert$/); if(failedMatch&&req.method==='POST'){const item=await repository.convertFailedWebhookLead(workspaceId,failedMatch[1],user);return item?json(res,200,{data:leadView(item)}):json(res,404,{error:'Failed webhook lead could not be converted.'});}
      const detail=pathname.match(/^\/api\/settings\/webhooks\/([^/]+)$/); if(detail&&req.method==='GET'){const item=await repository.getWebhookConnection(workspaceId,detail[1]);return item?json(res,200,{data:webhookView(item)}):json(res,404,{error:'Webhook connection not found.'});}
      if(detail&&req.method==='PATCH'){const body=await readBody(req);const updated=await repository.updateWebhookConnection(workspaceId,detail[1],body);return updated?json(res,200,{data:webhookView(updated)}):json(res,404,{error:'Webhook connection not found.'});}
      const logs=pathname.match(/^\/api\/settings\/webhooks\/([^/]+)\/logs$/); if(logs&&req.method==='GET')return json(res,200,{data:await repository.listWebhookLogs(workspaceId,logs[1])});
      const mappings=pathname.match(/^\/api\/settings\/webhooks\/([^/]+)\/field-mappings$/); if(mappings){if(req.method==='GET'){const item=await repository.getWebhookConnection(workspaceId,mappings[1]);return item?json(res,200,{data:item.field_mappings||{}}):json(res,404,{error:'Webhook connection not found.'});}if(req.method==='PATCH'){const body=await readBody(req);const updated=await repository.updateWebhookConnection(workspaceId,mappings[1],{fieldMappings:body.mappings||{}});return updated?json(res,200,{data:updated.field_mappings||{}}):json(res,404,{error:'Webhook connection not found.'});}}
      const action=pathname.match(/^\/api\/settings\/webhooks\/([^/]+)\/(enable|disable|regenerate-secret|test|test-payload)$/); if(action){const id=action[1],kind=action[2];if(kind==='enable'||kind==='disable'){const updated=await repository.updateWebhookConnection(workspaceId,id,{status:kind==='enable'?'active':'inactive'});return updated?json(res,200,{data:webhookView(updated)}):json(res,404,{error:'Webhook connection not found.'});}if(kind==='regenerate-secret'){const secret=`aureum_wh_${require('node:crypto').randomBytes(24).toString('hex')}`;const updated=await repository.updateWebhookConnection(workspaceId,id,{secret_hash:require('node:crypto').createHash('sha256').update(secret).digest('hex')});return updated?json(res,200,{data:webhookView(updated),secretToken:secret,message:'Copy this secret now. The previous secret is invalid.'}):json(res,404,{error:'Webhook connection not found.'});}if(kind==='test-payload'){const body=await readBody(req);const preview=await repository.previewWebhookLead(workspaceId,id,body.payload||body);return preview.ok?json(res,200,{data:{normalizedLead:preview.normalizedLead,duplicate:Boolean(preview.duplicate),existingLead:preview.existingLead||null}}):json(res,preview.status||422,{error:preview.error});}if(kind==='test'){const updated=await repository.updateWebhookConnection(workspaceId,id,{status:'active'});return updated?json(res,200,{data:{success:true,message:'Connection test passed. The connection is active.'}}):json(res,404,{error:'Webhook connection not found.'});}}
      return json(res,404,{error:'Webhook route not found.'});
    }
    if (pathname === '/api/meta/staging' || pathname.startsWith('/api/meta/staging/')) {
      if (!role(user, ['super_admin', 'sales_manager'], res, 'meta-inbox')) return true;
      const metaFilters = { status: url.searchParams.get('status') || '', formId: url.searchParams.get('formId') || '', source: url.searchParams.get('source') || '', interest: url.searchParams.get('interest') || '', quality: url.searchParams.get('quality') || '', search: url.searchParams.get('q') || '', dateFrom: url.searchParams.get('dateFrom') || '', dateTo: url.searchParams.get('dateTo') || '' };
      if (req.method === 'GET' && pathname === '/api/meta/staging/version') return json(res, 200, { data: await repository.getMetaLeadStagingVersion(workspaceId, metaFilters) });
      if (req.method === 'GET' && pathname === '/api/meta/staging') {
        const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const pageSize = Math.min(100, Math.max(10, Number.parseInt(url.searchParams.get('pageSize') || '25', 10) || 25));
        const filters = { ...metaFilters, page, pageSize };
        const [data, summary] = await Promise.all([repository.listMetaLeadStaging(workspaceId, filters), repository.getMetaLeadStagingSummary(workspaceId, filters)]);
        return json(res, 200, { data, summary, meta: { total: summary.total, page, pageSize, totalPages: Math.ceil(summary.total / pageSize), version: summary.version } });
      }
      if (req.method === 'POST' && pathname === '/api/meta/staging') { const body = await readBody(req); const item = await repository.createMetaLeadStaging(workspaceId, body.payload || body); return json(res, 201, { data: item }); }
      if (req.method === 'POST' && pathname === '/api/meta/staging/bulk-import') {
        const body = await readBodyLimited(req, 500000);
        const records = Array.isArray(body.records) ? body.records : [];
        if (!records.length) return json(res, 422, { error: 'Add at least one Meta lead record.' });
        if (records.length > 100) return json(res, 413, { error: 'Import up to 100 Meta leads per batch.' });
        const ids = [];
        const failures = [];
        for (let index = 0; index < records.length; index += 1) {
          const payload = records[index];
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            failures.push({ index, error: 'Record must be an object.' });
            continue;
          }
          try {
            const item = await repository.createMetaLeadStaging(workspaceId, payload);
            if (item?.id) ids.push(String(item.id));
            else failures.push({ index, error: 'Record could not be staged.' });
          } catch (error) {
            failures.push({ index, error: String(error?.message || 'Record could not be staged.').slice(0, 240) });
          }
        }
        return json(res, 200, { data: ids, meta: { requested: records.length, staged: ids.length, failed: failures.length, failures } });
      }
      if (req.method === 'POST' && pathname === '/api/meta/staging/bulk-delete') {
        if (!role(user, ['super_admin'], res)) return true;
        const body = await readBodyLimited(req, 100000);
        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(value => safeText(value, 120)).filter(Boolean))];
        if (!ids.length) return json(res, 422, { error: 'Select at least one Meta lead.' });
        if (ids.length > 250) return json(res, 413, { error: 'Delete up to 250 Meta leads at a time.' });
        const result = await repository.bulkDeleteMetaLeadStaging(workspaceId, ids, user);
        return json(res, 200, { data: result.deleted, meta: { requested: ids.length, deleted: result.deleted.length, skipped: result.skipped.length } });
      }
      const stagingItem = pathname.match(/^\/api\/meta\/staging\/([^/]+)$/);
      if (stagingItem && req.method === 'GET') { const item = await repository.getMetaLeadStaging(workspaceId, stagingItem[1]); return item ? json(res, 200, { data: item }) : json(res, 404, { error: 'Meta intake record not found.' }); }
      if (stagingItem && req.method === 'PATCH') { try { const item = await repository.updateMetaLeadStaging(workspaceId, stagingItem[1], user, await readBody(req)); return item ? json(res, 200, { data: item }) : json(res, 404, { error: 'Meta intake record not found.' }); } catch (error) { return json(res, 422, { error: error.message || 'Meta intake record could not be updated.' }); } }
      const sendStaging = pathname.match(/^\/api\/meta\/staging\/([^/]+)\/send-to-crm$/);
      if (sendStaging && req.method === 'POST') { const body = await readBody(req); try { const item = await repository.promoteMetaLeadStaging(workspaceId, sendStaging[1], user, { bulk_approve: Boolean(body.bulk_approve || body.auto_approve), outcome: body.outcome, assigned_agent_id: body.assigned_agent_id, assigned_team_id: body.assigned_team_id }); return item ? json(res, 200, { data: item }) : json(res, 404, { error: 'Meta intake record could not be sent to CRM.' }); } catch (error) { return json(res, 422, { error: error.message || 'Meta intake record could not be sent to CRM.' }); } }
      return json(res, 404, { error: 'Meta intake route not found.' });
    }
    const reportAgent = pathname.match(/^\/api\/reports\/agents\/([^/]+)(?:\/(leads|follow-ups|customers|activity))?$/);
    if (req.method === 'GET' && reportAgent) { if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res, 'reports')) return true; const detail=await reportAgentDetail(user,reportAgent[1],Object.fromEntries(url.searchParams.entries()));if(!detail)return json(res,404,{error:'Agent report not found in your permitted scope'});const tab=reportAgent[2];if(tab==='leads')return json(res,200,{data:detail.leads});if(tab==='follow-ups')return json(res,200,{data:detail.followUps});if(tab==='customers')return json(res,200,{data:detail.customers});if(tab==='activity')return json(res,200,{data:detail.activity});return json(res,200,{data:detail}); }
    if (req.method === 'GET' && ['/api/reports','/api/reports/summary','/api/reports/agents','/api/reports/leads','/api/reports/customers','/api/reports/follow-ups','/api/reports/conversion-overview'].includes(pathname)) { if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res, 'reports')) return true; const report=await reportData(user,Object.fromEntries(url.searchParams.entries())); if(pathname==='/api/reports/summary')return json(res,200,{scope:report.scope,data:report.summary,meta:report.meta}); if(pathname==='/api/reports/agents')return json(res,200,{data:report.agentReports,meta:report.meta}); if(pathname==='/api/reports/leads')return json(res,200,{data:report.leadReport}); if(pathname==='/api/reports/customers')return json(res,200,{data:report.customerReport}); if(pathname==='/api/reports/follow-ups')return json(res,200,{data:report.followUpReport}); if(pathname==='/api/reports/conversion-overview')return json(res,200,{data:report.charts.conversionOverview}); return json(res,200,{requestedBy:user.role,data:report}); }
    if (req.method === 'POST' && pathname === '/api/reports/export') { if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res, 'reports')) return true; const body=await readBody(req); const report=await reportData(user,{...Object.fromEntries(url.searchParams.entries()),...body}); const csv=['Agent,Role,Assigned Leads,Follow-ups Completed,Overdue Follow-ups,Closed Deals,Conversion Rate',...report.agentReports.map(row=>[row.agentName,row.agentRole,row.assignedLeads,row.followUpsCompleted,row.overdueFollowUps,row.closedDeals,`${row.conversionRate}%`].map(value=>`"${String(value??'').replace(/"/g,'""')}"`).join(','))].join('\n'); res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="aureum-agent-report.csv"'});res.end(csv);return true; }
     if (req.method === 'GET' && /^\/api\/reports\/export\/(pdf|excel)$/.test(pathname)) { if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res)) return true; const report=await reportData(user); const csv=['Agent,Role,Assigned Leads,Follow-ups Completed,Overdue Follow-ups,Closed Deals,Conversion Rate',...report.agentReports.map(row=>[row.agentName,row.agentRole,row.assignedLeads,row.followUpsCompleted,row.overdueFollowUps,row.closedDeals,`${row.conversionRate}%`].join(','))].join('\n');res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="aureum-agent-report.csv"'});res.end(csv);return true; }

    if (pathname === '/api/settings/customer-statuses' && req.method === 'GET') { if (!user) return unauthenticated(res); return json(res, 200, { data: await repository.listLeadConfiguration(workspaceId, 'customer-statuses') }); }

    if ((pathname === '/api/settings' || pathname.startsWith('/api/settings/')) && !pathname.startsWith('/api/settings/webhooks')) {
      if (!role(user, ['super_admin'], res)) return true;
      const settings = await repository.workspaceSettings(workspaceId);
      if (req.method === 'GET' && pathname === '/api/settings') return json(res, 200, { requestedBy: user.role, data: { company: settings.company || {}, preferences: settings.preferences || {}, security: settings.security || {}, emailAccess: settings.email_access || {} } });
      const settingRoute = pathname.match(/^\/api\/settings\/(company|preferences|security|email-access)$/);
      if (settingRoute && req.method === 'GET') { const key=settingRoute[1].replace('-', '_'); return json(res,200,{data:settings[key]||{}}); }
      if (settingRoute && req.method === 'PATCH') { const body=await readBody(req); const key=settingRoute[1].replace('-', '_'); const merged={...(settings[key]||{}),...body}; await repository.updateWorkspaceSetting(workspaceId,key,merged); return json(res,200,{data:merged}); }
      if (pathname === '/api/settings/notifications' && req.method === 'GET') return json(res,200,{data:await repository.listNotificationSettings(workspaceId,user.id)});
      if (pathname === '/api/settings/notifications' && req.method === 'PATCH') { const body=await readBody(req); const updates=(Array.isArray(body.notifications)?body.notifications:[body]).filter(item => item?.event_key !== 'team_chat_message'); return json(res,200,{data:await repository.updateNotificationSettings(workspaceId,user.id,updates)}); }
       if (pathname === '/api/settings/permissions' && req.method === 'GET') { const roles={super_admin:'SUPER_ADMIN',sales_manager:'SALES_MANAGER',sales_agent:'SALES_AGENT',hr:'HR',project_manager:'PROJECT_MANAGER'}; const permissions=Object.entries(rolePermissions).flatMap(([roleKey,items])=>(Array.isArray(items)?items:Object.keys(items||{})).map(key=>({key,role:roleKey,allowed:true}))); return json(res,200,{roles,data:permissions}); }
      if (pathname === '/api/settings/activities' && req.method === 'GET') return json(res,200,{data:await repository.settingsActivities(workspaceId)});
      const configuration = pathname.match(/^\/api\/settings\/(lead-statuses|customer-statuses|lead-tags|lead-sources)$/);
      if (configuration && req.method === 'GET') return json(res,200,{data:await repository.listLeadConfiguration(workspaceId,configuration[1])});
      if (configuration && req.method === 'POST') { const body=await readBody(req); if(!safeText(body.name,120))return json(res,422,{error:'Name is required'}); const validSettingName = configuration[1] === 'lead-tags' ? statusTags.isValidTag(body.name) : statusTags.isValid(body.name); if(configuration[1] !== 'lead-sources' && !validSettingName) return json(res,422,{error:'Choose an approved CRM status or tag.'}); try { const item=await repository.createLeadConfiguration(workspaceId,configuration[1],body); return json(res,201,{data:item}); } catch(error) { if(error.code==='23505')return json(res,409,{error:'That name already exists'}); throw error; } }
      const configurationItem = pathname.match(/^\/api\/settings\/(lead-statuses|customer-statuses|lead-tags|lead-sources)\/([^/]+)(?:\/status)?$/);
      if (configurationItem && req.method === 'PATCH') { const body=await readBody(req); const validSettingName = configurationItem[1] === 'lead-tags' ? statusTags.isValidTag(body.name) : statusTags.isValid(body.name); if(configurationItem[1] !== 'lead-sources' && body.name !== undefined && !validSettingName) return json(res,422,{error:'Choose an approved CRM status or tag.'}); const item=await repository.updateLeadConfiguration(workspaceId,configurationItem[1],configurationItem[2],body); return item?json(res,200,{data:item}):json(res,404,{error:'Setting item not found'}); }
      return json(res, 404, { error: 'Settings route not found' });
    }
    return false;
  }

  return { handle };
}

module.exports = { createRelationalApi };
const { publicKey: webPushPublicKey, validSubscription } = require('../web-push-notifications');

