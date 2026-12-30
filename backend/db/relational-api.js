const statusTags = require('../../frontend/shared/crm-status-tags');
const { stripNewTags } = require('../lead-new-lifecycle');
const NEW_STATUS_MESSAGE = 'New is a system-managed status; choose Contacted or another active status.';
const isNewStatusReset = error => error?.message === NEW_STATUS_MESSAGE;
const crypto = require('node:crypto');
const { createKpiReportApi } = require('../kpi-report-api');
const { canViewOwnedRecord, canAccessScreen, canAccessOperationalRequest, hasCompanyDataAccess, normalizeScreenAccess, normalizeScreenAccessForRole, HR_ACCESS_CONTROLLED_SCREENS, isSalesManagerScopeRole } = require('../security-utils');
const { deriveAureumEmail } = require('../user-email');
const { activeFollowUpStatus, notePlan, validateFollowUpSchedule, uniqueFollowUps, isCompletedFollowUp } = require('../followup-workflow');
const { parsePagination, PaginationValidationError } = require('../pagination');
const { canonicalTemperature } = require('../followup-task-contract');
const { readLeadStatusTag } = require('../lead-status-tag-filter');
const { readLeadListFilters } = require('../lead-list-filters');
const { readTaskTypeFilters, readWorkflowStatusFilter, readRecordedTaskFilters, readRecentTaskFilters } = require('../followup-filter-types');
const { CoachingInputError, normalizeCoachingAction, transitionCoachingAction } = require('../manager-coaching');
const { classifyFollowUpError, legacyFollowUpIdempotencyKey, normalizeFollowUpIdempotencyKey } = require('../followup-command-reliability');
const { normalizePhoneEntries } = require('../phone-quality');
const { prepareLeadBankImport, normalizeMembershipNo, validMembershipNo, normalizeBankPhone } = require('../lead-bank-domain');
const {
  ReportFilterError,
  activityMetrics,
  hourlyActivity,
  reportDateBounds,
  snapshotIdentity,
  sortAgentRows,
  workingActivitySnapshot,
  validateReportFilters
} = require('../report-domain');

// Financial candidate opt-in is a trusted constructor-only QA option; the server does not forward it.
function createRelationalApi({ repository, workspaceId, json, readBody, readBodyLimited, enableVerifiedFinancialCandidates = false, safeText, validateEmail, validatePhone, validateIsoDate, passwordHash, passwordPolicySatisfied, generateTemporaryPassword = () => `Aureum${crypto.randomBytes(8).toString('hex')}!9`, temporaryPasswordExpiry = () => new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(), leadView, customerView, followUpView, publicUser, userManagementView, notificationView, rolePermissions, spreadsheetToCsv, spreadsheetToRows, crmTimezone, appReleaseStorage, followUpEvidenceStorage, createFollowUpEvidenceUploadContext, runWithFreshDatabaseDeadline, appReleaseDownloadSecret = process.env.AUREUM_APP_RELEASE_DOWNLOAD_SECRET || process.env.AUREUM_SESSION_SECRET || process.env.SESSION_SECRET || 'aureum-sales-crm-development-session-secret' }) {
  const kpiReportApi = createKpiReportApi({ repository, workspaceId, json, readBodyLimited, enableVerifiedFinancialCandidates: enableVerifiedFinancialCandidates === true });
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
  const LEAD_BANK_CLAIM_TTL_MS = 10 * 60 * 1000;
  function createLeadBankClaimToken(record) {
    const payload = Buffer.from(JSON.stringify({
      workspaceId,
      recordId: String(record.id),
      version: Number(record.version) || 1,
      matchedPhoneE164: record.matchedPhoneE164 || '',
      sharedPhone: Number(record.sharedPhoneCount || 0) > 1,
      expiresAt: Date.now() + LEAD_BANK_CLAIM_TTL_MS
    }), 'utf8').toString('base64url');
    const signature = crypto.createHmac('sha256', appReleaseDownloadSecret).update(payload).digest('hex');
    return `${payload}.${signature}`;
  }
  function verifyLeadBankClaimToken(token) {
    const [payload, signature] = String(token || '').split('.');
    if (!payload || !/^[a-f0-9]{64}$/.test(signature || '')) return null;
    const expected = crypto.createHmac('sha256', appReleaseDownloadSecret).update(payload).digest('hex');
    const supplied = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (supplied.length !== expectedBuffer.length || !crypto.timingSafeEqual(supplied, expectedBuffer)) return null;
    try {
      const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (decoded.workspaceId !== workspaceId || !Number.isSafeInteger(decoded.expiresAt) || decoded.expiresAt < Date.now()) return null;
      if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(decoded.recordId || ''))) return null;
      if (!Number.isSafeInteger(Number(decoded.version)) || Number(decoded.version) < 1) return null;
      return decoded;
    } catch {
      return null;
    }
  }
  function parseLeadBankWorkbook(body) {
    if (typeof spreadsheetToRows !== 'function') {
      const error = new Error('Lead Bank spreadsheet parsing is unavailable.');
      error.code = 'LEAD_BANK_IMPORT_UNAVAILABLE';
      throw error;
    }
    const fileName = safeText(body?.file_name || body?.fileName, 180);
    const encoded = String(body?.file_base64 || body?.fileBase64 || '').replace(/^data:.*?;base64,/, '');
    if (!fileName || !/\.(xlsx|xls)$/i.test(fileName) || !encoded) {
      const error = new Error('Upload a valid Lead Bank Excel file.');
      error.code = 'LEAD_BANK_FILE_REQUIRED';
      throw error;
    }
    const buffer = Buffer.from(encoded, 'base64');
    if (!buffer.length || buffer.length > 10_000_000) {
      const error = new Error('Lead Bank workbook must be 10 MB or smaller.');
      error.code = 'PAYLOAD_TOO_LARGE';
      throw error;
    }
    const parsed = spreadsheetToRows(buffer, fileName);
    if (!Array.isArray(parsed.rows) || !parsed.rows.length || parsed.rows.length > 5000) {
      const error = new Error('Lead Bank workbook must contain between 1 and 5,000 member rows.');
      error.code = 'LEAD_BANK_ROW_LIMIT';
      throw error;
    }
    return {
      fileName,
      sourceSha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      ...parsed,
      preview: prepareLeadBankImport(parsed.rows)
    };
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
    if (roles.includes(user.role)) return true;
    deny(res); return false;
  }
  function strictRole(user, roles, res, screen = '') {
    if (!user) { unauthenticated(res); return false; }
    if (!roles.includes(user.role) || (screen && !canAccessScreen(user, screen))) {
      deny(res); return false;
    }
    return true;
  }
  async function cleanupExpiredFollowUpEvidence() {
    if (!followUpEvidenceStorage || !repository.claimExpiredFollowUpEvidence || !repository.purgeDeletedFollowUpEvidence) return;
    const expired = await repository.claimExpiredFollowUpEvidence(workspaceId, 100);
    const removed = [];
    for (const evidence of expired) {
      try {
        await followUpEvidenceStorage.remove(evidence.storage_key);
        removed.push(String(evidence.id));
      } catch (error) {
        console.warn('Unable to remove expired meeting evidence file:', error.message);
      }
    }
    if (removed.length) await repository.purgeDeletedFollowUpEvidence(workspaceId, removed);
  }
  function companyScopeUser(user) { return hasCompanyDataAccess(user) ? { ...user, role: 'super_admin' } : user; }
  function hasCompanyReportScope(user) { return ['super_admin', 'hr'].includes(user?.role); }
  function reportAggregateScopeUser(user) { if (user?.role === 'sales_agent') return user; return user?.role === 'hr' ? { ...user, role: 'super_admin' } : companyScopeUser(user); }
  function canManageOperationalData(user) { return Boolean(user && (isSalesManagerScopeRole(user.role) || user.role === 'super_admin' || hasCompanyDataAccess(user))); }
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
  function normalizeRequestedPhoneNumbers(body = {}) {
    if (!Object.prototype.hasOwnProperty.call(body, 'phone_numbers')) return null;
    if (!Array.isArray(body.phone_numbers)) throw new Error('Phone numbers must be provided as a list.');
    const phoneNumbers = normalizePhoneEntries({ phoneNumbers: body.phone_numbers, maxEntries: 5 });
    if (!phoneNumbers.length) throw new Error('Add at least one primary phone number.');
    return phoneNumbers;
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
    const source = stripNewTags(Array.isArray(value) ? value : String(value || '').split(/[|;,]/));
    const seen = new Set();
    return source.map(tag => safeText(tag, 40)).filter(Boolean).filter(tag => { const key = tag.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 20);
  }

  function webhookView(item) {
    if (!item) return null;
    const status = String(item.status || 'inactive').toLowerCase();
    return { id: item.legacy_id || item.id, connectionName: item.connection_name, sourceType: item.source_type || item.source_platform, sourcePlatform: item.source_platform, intakeMode: item.intake_mode === 'staging' ? 'Staging inbox' : 'Direct to CRM', webhookUrl: `/api/webhooks/leads/${item.legacy_id || item.id}`, secretTokenMasked: '••••••••', status: status === 'active' ? 'Active' : 'Inactive', defaultLeadSource: item.default_lead_source || (item.source_platform === 'meta' ? 'Meta Lead Ads' : 'Webhook'), defaultLeadStatus: item.default_lead_status || 'New', defaultTags: item.default_tags || ['Imported Lead', 'Webhook Lead'], defaultAssignedTeam: item.default_assigned_team_id || null, defaultAssignedAgent: item.default_assigned_agent_id || null, autoAssignLead: Boolean(item.auto_assign_lead), duplicateCheckRule: item.duplicate_check_rule || 'externalLeadId', fieldMappings: item.field_mappings || {}, createdBy: item.created_by, createdAt: item.created_at, updatedAt: item.updated_at, lastReceivedAt: item.last_received_at || null, failedAttempts: item.failed_attempts || 0, unauthorizedAttempts: item.unauthorized_attempts || 0, healthStatus: status === 'active' ? (item.last_received_at ? 'Healthy' : 'No Recent Data') : 'Disabled' };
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

  async function reportData(user, params = {}, { dashboard = false } = {}) {
    const bounds = dateBounds(params); const leadStatus = params.leadStatus && params.leadStatus !== 'all' ? params.leadStatus : ''; const leadSource = params.leadSource && params.leadSource !== 'all' ? params.leadSource : ''; const followUpStatus = params.followUpStatus && params.followUpStatus !== 'all' ? params.followUpStatus : ''; const requestedAgent = params.agentId && params.agentId !== 'all' ? params.agentId : ''; const requestedTeam = params.teamId && params.teamId !== 'all' ? params.teamId : '';
    const reportUser = reportAggregateScopeUser(user);
    const [users, rawLeads, rawCustomers, rawFollowUps] = await Promise.all([repository.listUsers(workspaceId, reportUser), repository.listLeads({ workspaceId, user: reportUser, status: leadStatus, source: leadSource, agentId: requestedAgent }), repository.listCustomers({ workspaceId, user: reportUser }), repository.listFollowUps({ workspaceId, user: reportUser, notify: false })]);
    const scopedUsers = users.filter(item => (user.role !== 'sales_agent' || String(item.id) === String(user.id)) && ['sales_agent', 'sales_manager'].includes(item.role) && (!requestedAgent || item.id === requestedAgent) && (!requestedTeam || item.team_id === requestedTeam)); const visibleAgentIds = new Set(scopedUsers.map(item => item.id)); const teamLabels = Object.fromEntries([...new Set(scopedUsers.map(item => item.team_id).filter(Boolean))].map(teamId => [teamId, scopedUsers.find(item => item.team_id === teamId)?.team_name || teamId]));
    const hourlyActivityRows = typeof repository.reportActivityByHour === 'function'
      ? await repository.reportActivityByHour(workspaceId, { startDate: bounds.start, endDate: bounds.end, timezone: crmTimezone, agentIds: scopedUsers.map(item => item.id) })
      : [];
    const hourlyActivityByAgent = scopedUsers.map(agent => {
      const activityByHour = Array(24).fill(0);
      for (const activity of hourlyActivityRows) {
        if (String(activity.agent_id) !== String(agent.id)) continue;
        const hour = Number(activity.hour);
        if (Number.isInteger(hour) && hour >= 0 && hour < 24) activityByHour[hour] = Number(activity.activity_count) || 0;
      }
      return { agentId: agent.id, agentName: agent.full_name, activityByHour, totalActivities: activityByHour.reduce((total, count) => total + count, 0) };
    });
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
    // The dashboard New card drills into the lead registry, which includes
    // unassigned records in permitted admin/team scope. Use the same SQL
    // projected is_new values, received/created date and Karachi calendar.
    // Keep assigned-agent report totals and other dashboard KPIs unchanged.
    const dashboardNewLeads = dashboard ? rawLeads.filter(item => {
      if (!item.is_new || (requestedTeam && item.assigned_team_id !== requestedTeam)) return false;
      if (bounds.range === 'all') return true;
      const value = item.received_at || item.created_at;
      if (!value || !Number.isFinite(new Date(value).getTime())) return false;
      const date = localDate(value);
      return date >= bounds.start && date <= bounds.end;
    }).length : newLeads;
    const followUpsDue = followUps.filter(item => ['Pending', 'Rescheduled', 'Contacted'].includes(item.status) && !item.completed_at).length;
    const overdueFollowUps = followUps.filter(item => item.status === 'Overdue').length;
    const activeCustomers = customers.filter(item => !['Closed Won', 'Not Interested', 'Invalid'].includes(item.customer_status)).length;
    const currentClosedWon = scopedLeads.filter(item => item.status === 'Closed Won').length;
    const currentOverdueFollowUps = scopedFollowUps.filter(item => item.status === 'Overdue').length;
    const summary = { totalAgents: scopedUsers.length, totalLeads: leads.length, assignedLeads: leads.length, newLeads: dashboardNewLeads, contactedLeads: leads.filter(item => item.status !== 'New').length, hotLeads: leads.filter(item => item.status === 'Hot').length, followUpsDue, followUpsCompleted: completed, overdueFollowUps, totalCustomers: customers.length, activeCustomers, closedDeals: closedWon, lostLeads: leads.filter(item => item.status === 'Not Interested').length, conversionRate, myLeads: scopedLeads.length, myHotLeads: scopedLeads.filter(item => item.status === 'Hot').length, myFollowUpsToday: scopedFollowUps.filter(item => item.due_date === localDate()).length, myOverdueFollowUps: currentOverdueFollowUps, myCustomers: scopedCustomers.length, myClosedDeals: currentClosedWon };
    return { role: user.role, scope: hasCompanyReportScope(user) ? 'company' : user.role === 'sales_manager' ? 'team' : 'assigned', dateRange: bounds.range, summary, leadInflow, agentReports, hourlyActivity: { startDate: bounds.start, endDate: bounds.end, timezone: crmTimezone, agents: hourlyActivityByAgent }, followUps: user.role === 'hr' ? [] : followUps, leadReport: { totalLeads: leads.length, newLeads, contactedLeads: leads.filter(item => item.status !== 'New').length, hotLeads: leads.filter(item => item.status === 'Hot').length, warmLeads: leads.filter(item => item.status === 'Contacted').length, coldLeads: leads.filter(item => item.status === 'Cold').length, closedWon, notInterested: leads.filter(item => item.status === 'Not Interested').length, conversionRate }, customerReport: { totalCustomers: customers.length, activeCustomers, hotCustomers: customers.filter(item => item.customer_status === 'Hot').length, bookingInterestedCustomers: customers.filter(item => item.customer_status === 'Hot').length, closedCustomers: customers.filter(item => item.customer_status === 'Closed Won').length, notInterestedCustomers: customers.filter(item => item.customer_status === 'Not Interested').length }, followUpReport: { totalFollowUps: followUps.length, todaysFollowUps: followUps.filter(item => item.due_date === localDate()).length, completedFollowUps: completed, overdueFollowUps, missedFollowUps: followUps.filter(item => item.status === 'Missed').length, rescheduledFollowUps: followUps.filter(item => item.status === 'Rescheduled').length, completionRate: followUps.length ? Number((completed / followUps.length * 100).toFixed(1)) : 0 }, charts: { conversionOverview: ["New","Contacted","Follow-up","Visit Scheduled","Visit Completed","Negotiation","Closed Won"].map(stage => ({ stage, count: leads.filter(item => item.status === stage).length, percentage: leads.length ? Number((leads.filter(item => item.status === stage).length / leads.length * 100).toFixed(1)) : 0 })), leadSourcePerformance, followUpStatusPerformance: ['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'].map(label => ({ label, value: followUps.filter(item => item.status === label).length })), agentConversionPerformance: agentReports.map(row => ({ label: row.agentName, value: row.conversionRate })) }, meta: { generatedAt: new Date().toISOString(), timezone: crmTimezone, currency: 'PKR', ...(dashboard ? { startDate: bounds.start, endDate: bounds.end } : {}) }, filters: { dateRange: bounds.range, teamId: requestedTeam || 'all', agentId: requestedAgent || 'all', leadStatus: leadStatus || 'all', leadSource: leadSource || 'all', followUpStatus: followUpStatus || 'all', startDate: bounds.start, endDate: bounds.end, teams: [...new Set(scopedUsers.map(item => item.team_id).filter(Boolean))], teamLabels, agents: scopedUsers.map(item => ({ id: item.id, name: item.full_name, teamId: item.team_id })) } };
  }

  async function salesActivityReport(user, input = {}) {
    const filters = validateReportFilters(input, { leadStatuses: statusTags.values });
    const bounds = reportDateBounds(filters);
    const requestedAgent = filters.agentId === 'all' ? '' : filters.agentId;
    const requestedTeam = filters.teamId === 'all' ? '' : filters.teamId;
    const reportUser = reportAggregateScopeUser(user);
    const leadStatus = filters.leadStatus === 'all' ? '' : filters.leadStatus;
    const leadSource = filters.leadSource === 'all' ? '' : filters.leadSource;
    const clientType = filters.clientType === 'all' ? '' : filters.clientType;
    const city = filters.city === 'all' ? '' : filters.city;
    const [users, rawLeads, activityDimensionLeads, rawCustomers, rawFollowUps] = await Promise.all([
      repository.listUsers(workspaceId, reportUser),
      repository.listLeads({ workspaceId, user: reportUser, status: leadStatus, source: leadSource, agentId: requestedAgent, clientType, city }),
      requestedAgent
        ? repository.listLeads({ workspaceId, user: reportUser, status: leadStatus, source: leadSource, clientType, city })
        : Promise.resolve(null),
      repository.listCustomers({ workspaceId, user: reportUser }),
      repository.listFollowUps({ workspaceId, user: reportUser, notify: false })
    ]);
    const scopedAgents = users.filter(agent => (user.role !== 'sales_agent' || String(agent.id) === String(user.id)) && ['sales_agent', 'sales_manager'].includes(agent.role)
      && (!requestedAgent || String(agent.id) === requestedAgent)
      && (!requestedTeam || String(agent.team_id || '') === requestedTeam));
    const agentIds = new Set(scopedAgents.map(agent => String(agent.id)));
    const eligibleLeads = rawLeads.filter(lead => agentIds.has(String(lead.assigned_agent_id)));
    const leads = eligibleLeads.filter(lead => inDateRange(lead.received_at || lead.created_at || lead.updated_at, { start: bounds.startDate, end: bounds.endDate }));
    const leadIds = new Set(leads.map(lead => String(lead.id)));
    // Activity credit belongs to the actor who performed the event.  Keep the
    // lead dimension filters, but do not discard an agent's historical work
    // merely because the lead is now assigned to somebody else.
    const activityLeadIds = new Set((activityDimensionLeads || rawLeads).map(lead => String(lead.id)));
    const customers = rawCustomers.filter(customer => agentIds.has(String(customer.assigned_agent_id)) && (!customer.lead_id || leadIds.has(String(customer.lead_id))));
    const followUps = rawFollowUps.filter(item => agentIds.has(String(item.assigned_agent_id))
      && (!item.lead_id || leadIds.has(String(item.lead_id)))
      && inDateRange(item.due_date, { start: bounds.startDate, end: bounds.endDate })
      && (filters.followUpStatus === 'all' || item.status === filters.followUpStatus)
      && (filters.clientType === 'all' || item.client_type === filters.clientType)
      && (filters.city === 'all' || String(item.city || '').trim().toLowerCase() === filters.city.trim().toLowerCase()));
    const rawActivities = typeof repository.reportActivities === 'function'
      ? await repository.reportActivities(workspaceId, { startDate: bounds.startDate, endDate: bounds.endDate, timezone: crmTimezone, agentIds: scopedAgents.map(agent => agent.id) })
      : [];
    const activities = rawActivities.filter(activity => activityLeadIds.has(String(activity.lead_id)) && agentIds.has(String(activity.agent_id)));
    const hasActivityDimensionFilters = [filters.leadStatus, filters.leadSource, filters.clientType, filters.city].some(value => value !== 'all');
    const workingActivities = rawActivities.filter(activity => agentIds.has(String(activity.agent_id))
      && (!hasActivityDimensionFilters || activityLeadIds.has(String(activity.lead_id))));
    const cohortActivities = activities.filter(activity => leadIds.has(String(activity.lead_id)));
    const cohortMetrics = activityMetrics(cohortActivities, leads);
    const periodMetrics = activityMetrics(workingActivities, eligibleLeads);
    const workingActivity = workingActivitySnapshot(workingActivities, { timezone: crmTimezone });
    const followUpHealth = Object.fromEntries(['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'].map(status => [status, followUps.filter(item => item.status === status).length]));
    const leadOverview = {
      total: leads.length,
      New: leads.filter(lead => lead.status === 'New').length,
      Contacted: leads.filter(lead => lead.status === 'Contacted').length,
      Hot: leads.filter(lead => lead.status === 'Hot').length,
      'Follow-up': leads.filter(lead => lead.status === 'Follow-up').length,
      'Closed Won': leads.filter(lead => lead.status === 'Closed Won').length,
      'Not Interested': leads.filter(lead => lead.status === 'Not Interested').length
    };
    const nextContactPerformance = {
      total: followUps.length,
      due: followUpHealth.Pending + followUpHealth.Contacted,
      completed: followUpHealth.Completed,
      overdue: followUpHealth.Overdue,
      missed: followUpHealth.Missed,
      rescheduled: followUpHealth.Rescheduled,
      cancelled: followUpHealth.Cancelled,
      completionRate: followUps.length ? Number(((followUpHealth.Completed / followUps.length) * 100).toFixed(1)) : 0
    };
    const conversionSnapshot = {
      assigned: leads.length,
      contacted: cohortMetrics.contactedLeads,
      closedWon: leadOverview['Closed Won'],
      notInterested: leadOverview['Not Interested'],
      contactRate: cohortMetrics.contactCoveragePercent,
      winRate: leads.length ? Number(((leadOverview['Closed Won'] / leads.length) * 100).toFixed(1)) : 0
    };
    const agentRows = scopedAgents.map(agent => {
      const agentLeads = leads.filter(lead => String(lead.assigned_agent_id) === String(agent.id));
      const agentEligibleLeads = eligibleLeads.filter(lead => String(lead.assigned_agent_id) === String(agent.id));
      const agentFollowUps = followUps.filter(item => String(item.assigned_agent_id) === String(agent.id));
      const agentActivities = workingActivities.filter(activity => String(activity.agent_id) === String(agent.id));
      const agentLeadIds = new Set(agentLeads.map(lead => String(lead.id)));
      const agentCohortActivities = agentActivities.filter(activity => agentLeadIds.has(String(activity.lead_id)));
      const cohort = activityMetrics(agentCohortActivities, agentLeads);
      const period = activityMetrics(agentActivities, agentEligibleLeads);
      return {
        agentId: agent.id,
        agentName: agent.full_name,
        agentRole: agent.role === 'sales_manager' ? 'Sales Manager' : 'Sales Agent',
        teamId: agent.team_id || null,
        teamName: agent.team_name || agent.team_id || 'Unassigned',
        status: agent.status === 'active' ? 'Active' : 'Inactive',
        assignedLeads: agentLeads.length,
        contactedLeads: cohort.contactedLeads,
        contactCoveragePercent: cohort.contactCoveragePercent,
        responseSlaRatePercent: cohort.responseSlaRatePercent,
        averageResponseSeconds: cohort.averageResponseSeconds,
        responseMeasuredCount: cohort.responseMeasuredCount,
        responseWithinSlaCount: cohort.responseWithinSlaCount,
        responseSlaSeconds: cohort.responseSlaSeconds,
        overdueFollowUps: agentFollowUps.filter(item => item.status === 'Overdue').length,
        closedWonCount: agentLeads.filter(lead => lead.status === 'Closed Won').length,
        notInterestedCount: agentLeads.filter(lead => lead.status === 'Not Interested').length,
        totalActivities: period.total,
        lastActivityAt: period.lastActivityAt
      };
    });
    const agents = sortAgentRows(agentRows, filters.sortBy, filters.sortDirection);
    const generatedAt = new Date().toISOString();
    const teamIds = [...new Set(scopedAgents.map(agent => agent.team_id).filter(Boolean))];
    const teamLabels = Object.fromEntries(teamIds.map(teamId => [teamId, scopedAgents.find(agent => agent.team_id === teamId)?.team_name || teamId]));
    const summary = {
      assignedLeads: leads.length,
      contactedLeads: cohortMetrics.contactedLeads,
      contactCoveragePercent: cohortMetrics.contactCoveragePercent,
      responseSlaRatePercent: cohortMetrics.responseSlaRatePercent,
      averageResponseSeconds: cohortMetrics.averageResponseSeconds,
      responseMeasuredCount: cohortMetrics.responseMeasuredCount,
      responseWithinSlaCount: cohortMetrics.responseWithinSlaCount,
      responseSlaSeconds: cohortMetrics.responseSlaSeconds,
      overdueFollowUps: followUpHealth.Overdue,
      closedWonCount: leads.filter(lead => lead.status === 'Closed Won').length,
      notInterestedCount: leads.filter(lead => lead.status === 'Not Interested').length,
      totalActivities: periodMetrics.total,
      completedFollowUps: followUpHealth.Completed,
      missedFollowUps: followUpHealth.Missed,
      rescheduledFollowUps: followUpHealth.Rescheduled
    };
    return {
      reportType: 'sales_activity',
      snapshotId: snapshotIdentity(),
      sequence: Date.now(),
      generatedAt,
      evaluatedAt: generatedAt,
      timezone: crmTimezone,
      filters: { ...filters, startDate: bounds.startDate, endDate: bounds.endDate, teams: teamIds, teamLabels, agents: scopedAgents.map(agent => ({ id: agent.id, name: agent.full_name, teamId: agent.team_id })), cities: [...new Set(leads.map(lead => lead.city).filter(Boolean))].sort() },
      normalizedBounds: { startUtc: bounds.startUtc, endUtcExclusive: bounds.endUtcExclusive },
      scope: { role: user.role, scopeType: hasCompanyReportScope(user) ? 'company' : user.role === 'sales_manager' ? 'team' : 'assigned', teamIds, agentIds: scopedAgents.map(agent => agent.id), label: hasCompanyReportScope(user) ? 'Company report' : user.role === 'sales_agent' ? 'My report' : user.team_name || user.team_id || 'Assigned report' },
      summary,
      agents,
      activity: {
        total: periodMetrics.total,
        byType: periodMetrics.byType,
        byHour: workingActivity.rows,
        workingTotal: workingActivity.workingTotal,
      inputSourceEventTotal: workingActivity.inputSourceEventTotal,
      uniqueSourceEventTotal: workingActivity.uniqueSourceEventTotal,
        rawSourceEventTotal: workingActivity.rawSourceEventTotal,
        mappedSourceEventTotal: workingActivity.mappedSourceEventTotal,
        outsideWorkingHoursTotal: workingActivity.outsideWorkingHoursTotal,
        unmappedTotal: workingActivity.unmappedTotal,
        excludedSystemEventTotal: workingActivity.excludedSystemEventTotal,
        invalidTimestampTotal: workingActivity.invalidTimestampTotal,
      exactDuplicateIdTotal: workingActivity.exactDuplicateIdTotal,
        duplicateSourceEventTotal: workingActivity.duplicateSourceEventTotal,
        workingWindow: workingActivity.workingWindow
      },
      followUpHealth,
      leadOverview,
      nextContactPerformance,
      conversionSnapshot,
      topAgents: [...agents].sort((left, right) => right.totalActivities - left.totalActivities || left.agentName.localeCompare(right.agentName)).slice(0, 5),
      managerRemarks: [],
      source: { type: 'source_query', metricVersion: 'sales-activity-v1', generatedFrom: ['crm.leads', 'crm.follow_ups', 'crm.lead_activities'] }
    };
  }

  async function reportAgentDetail(user, identifier, params = {}) {
    const target = await repository.findUser(workspaceId, identifier); if (!target) return null; if (user.role === 'sales_agent' && String(target.id) !== String(user.id)) return null; if (user.role === 'sales_manager' && target.team_id !== user.team_id) return null;
    const report = await salesActivityReport(user, { ...params, agentId: target.id });
    const row = report.agents.find(item => String(item.agentId) === String(target.id));
    if (!row) return null;
    // Aggregate report metrics may use company scope for HR, but drill-down
    // record lists must continue to use the authenticated user's normal
    // record scope so aggregate access cannot reveal CRM PII.
    const reportUser = user;
    const [rawLeads, rawCustomers, rawFollowUps, rawActivities] = await Promise.all([
      repository.listLeads({ workspaceId, user: reportUser, agentId: target.id, status: report.filters.leadStatus === 'all' ? '' : report.filters.leadStatus, source: report.filters.leadSource === 'all' ? '' : report.filters.leadSource, clientType: report.filters.clientType === 'all' ? '' : report.filters.clientType, city: report.filters.city === 'all' ? '' : report.filters.city }),
      repository.listCustomers({ workspaceId, user: reportUser }),
      repository.listFollowUps({ workspaceId, user: reportUser, notify: false }),
      typeof repository.reportActivities === 'function' ? repository.reportActivities(workspaceId, { startDate: report.filters.startDate, endDate: report.filters.endDate, timezone: crmTimezone, agentIds: [target.id] }) : []
    ]);
    const eligibleAgentLeads = rawLeads.filter(item => String(item.assigned_agent_id) === String(target.id));
    const agentLeads = eligibleAgentLeads.filter(item => inDateRange(item.received_at || item.created_at || item.updated_at, { start: report.filters.startDate, end: report.filters.endDate }));
    const leadIds = new Set(agentLeads.map(item => String(item.id)));
    const activityLeadIds = new Set(eligibleAgentLeads.map(item => String(item.id)));
    const agentCustomers = rawCustomers.filter(item => String(item.assigned_agent_id) === String(target.id) && (!item.lead_id || leadIds.has(String(item.lead_id))));
    const agentFollowUps = rawFollowUps.filter(item => String(item.assigned_agent_id) === String(target.id)
      && (!item.lead_id || leadIds.has(String(item.lead_id)))
      && inDateRange(item.due_date, { start: report.filters.startDate, end: report.filters.endDate })
      && (report.filters.followUpStatus === 'all' || item.status === report.filters.followUpStatus));
    const activity = rawActivities.filter(item => String(item.agent_id) === String(target.id) && activityLeadIds.has(String(item.lead_id)));
    return {
      agent: row,
      overview: {
        assignedLeads: row.assignedLeads,
        contactedLeads: row.contactedLeads,
        hotLeads: agentLeads.filter(item => item.status === 'Hot').length,
        followUpsCompleted: report.nextContactPerformance.completed,
        overdueFollowUps: row.overdueFollowUps,
        customersHandled: agentCustomers.length,
        closedDeals: row.closedWonCount,
        lostLeads: row.notInterestedCount,
        conversionRate: report.conversionSnapshot.winRate
      },
      leads: agentLeads.map(item => ({ ...leadView(item), leadId: item.id, leadName: item.full_name, interestedIn: item.interested_in, leadSource: item.lead_source, createdAt: item.created_at, lastContactedAt: item.last_contacted_at, nextFollowUpAt: item.next_follow_up_at })),
      customers: agentCustomers.map(item => ({ ...customerView(item), customerId: item.id, customerName: item.full_name, interestedIn: item.interested_in, customerStatus: item.customer_status, lastActivityAt: item.updated_at, nextFollowUpAt: item.next_follow_up_at })),
      followUps: agentFollowUps.map(item => ({ ...followUpView(item), followUpId: item.id, customerName: item.customer_name, followUpType: item.follow_up_type, dueDate: item.due_date, dueTime: item.due_time, completedAt: item.completed_at })),
      activity: activity.map(item => ({ ...item, activityType: item.activity_type || item.action, description: item.description || item.notes || 'Recorded CRM activity', createdAt: item.created_at || item.occurred_at })),
      snapshot: { generatedAt: report.generatedAt, filters: report.filters, activity: report.activity, leadOverview: report.leadOverview, nextContactPerformance: report.nextContactPerformance, conversionSnapshot: report.conversionSnapshot }
    };
  }

  async function handle(req, res, url, user) {
    const pathname = url.pathname;
    const authenticatedRole = user?.role;
    if (pathname === '/api/chat' || pathname.startsWith('/api/chat/')) return json(res, 410, { error: 'Team Communication has been removed from this CRM.' });
    // Project Managers use the same operational data contract as Sales
    // Managers: team-scoped leads, customers, follow-ups, Meta intake, and
    // assignment actions. Preserve the authenticated identity and team while
    // normalizing only the policy role used by the repository and route guards.
    const authenticatedUser = user;
    if (user?.role === 'project_manager') user = { ...user, role: 'sales_manager' };
    if (user?.workspace_id && user.workspace_id !== workspaceId) return deny(res,'Access denied - account belongs to another portal.');
    if (user?.must_change_password && !pathname.startsWith('/api/account/') && !pathname.startsWith('/api/auth/')) return json(res, 403, { error: 'Password change required before accessing the workspace.', code: 'PASSWORD_CHANGE_REQUIRED' });
    if (user && !canAccessOperationalRequest(user, pathname, req.method)) return deny(res);
    if (pathname === '/api/reports/kpi' || pathname.startsWith('/api/reports/kpi/')) {
      const handled = await kpiReportApi.handle(req, res, url, authenticatedUser);
      if (handled !== false) return handled;
    }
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
      const updated = await repository.updateLastActivity(workspaceId, authenticatedUser);
      if (!updated) return json(res, 404, { error: 'User not found.' });
      const current = { ...user, ...updated };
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

    if (pathname === '/api/lead-bank/import/preview' && req.method === 'POST') {
      if (!strictRole(user, ['super_admin'], res, 'lead-bank')) return true;
      try {
        const parsed = parseLeadBankWorkbook(await readBodyLimited(req, 15_000_000));
        const reviewRows = parsed.preview.rows
          .filter(row => row.qaStatus !== 'ready')
          .slice(0, 100)
          .map(row => ({ membershipNo: row.membershipNo, fullName: row.fullName, qaStatus: row.qaStatus, qaNotes: row.qaNotes, sourceRowNumber: row.sourceRowNumber }));
        return json(res, 200, {
          data: {
            fileName: parsed.fileName,
            sourceSha256: parsed.sourceSha256,
            sheetName: parsed.sheetName,
            headerRow: parsed.headerRow,
            summary: parsed.preview.summary,
            reviewRows
          }
        });
      } catch (error) {
        const status = error.code === 'PAYLOAD_TOO_LARGE' ? 413 : error.code === 'LEAD_BANK_IMPORT_UNAVAILABLE' ? 503 : 422;
        return json(res, status, { code: error.code || 'LEAD_BANK_IMPORT_INVALID', error: error.message || 'Lead Bank workbook could not be read.' });
      }
    }

    if (pathname === '/api/lead-bank/import/commit' && req.method === 'POST') {
      if (!strictRole(user, ['super_admin'], res, 'lead-bank')) return true;
      if (typeof repository.createLeadBankImportBatch !== 'function') return json(res, 503, { error: 'Lead Bank storage is unavailable.' });
      try {
        const importBody = await readBodyLimited(req, 15_000_000);
        const sourceTagKey = safeText(importBody.source_tag_key || importBody.sourceTagKey, 64);
        if (!['sui_gas_housing_society','bahria_town_lahore'].includes(sourceTagKey)) return json(res, 422, { code: 'LEAD_BANK_SOURCE_REQUIRED', error: 'Choose the source for this import.' });
        const parsed = parseLeadBankWorkbook(importBody);
        const data = await repository.createLeadBankImportBatch(workspaceId, user, {
          sourceName: parsed.fileName,
          sourceSha256: parsed.sourceSha256,
          sourceTagKey,
          sheetName: parsed.sheetName,
          headerRow: parsed.headerRow,
          preview: parsed.preview
        });
        return json(res, data.alreadyExisting ? 200 : 201, { data });
      } catch (error) {
        const status = error.code === 'PAYLOAD_TOO_LARGE' ? 413
          : /FORBIDDEN/.test(error.message || '') ? 403
          : /INVALID|FILE|ROW_LIMIT/.test(error.code || error.message || '') ? 422
          : 422;
        return json(res, status, { code: error.code || error.message || 'LEAD_BANK_IMPORT_FAILED', error: error.message || 'Lead Bank import could not be staged.' });
      }
    }

    if (pathname === '/api/lead-bank/source-tags/summary' && req.method === 'GET') {
      if (authenticatedRole === 'project_manager') return deny(res);
      if (!strictRole(user, ['super_admin', 'sales_manager'], res, 'lead-bank')) return true;
      if (typeof repository.listSocietySourceSummary !== 'function') return json(res, 503, { error: 'Source tag reporting is unavailable.' });
      try {
        const data = await repository.listSocietySourceSummary(workspaceId, user);
        return json(res, 200, { data });
      } catch (error) {
        if (/SOURCE_SUMMARY_FORBIDDEN/.test(error.message || '')) return json(res, 403, { code: 'SOURCE_SUMMARY_FORBIDDEN', error: 'Source counts are unavailable for your account.' });
        throw error;
      }
    }

    if (pathname === '/api/lead-bank/import-batches' && req.method === 'GET') {
      if (!strictRole(user, ['super_admin'], res, 'lead-bank')) return true;
      if (typeof repository.listLeadBankImportBatches !== 'function') return json(res, 503, { error: 'Lead Bank storage is unavailable.' });
      return json(res, 200, { data: await repository.listLeadBankImportBatches(workspaceId) });
    }

    const leadBankPublish = pathname.match(/^\/api\/lead-bank\/import-batches\/([^/]+)\/publish$/);
    if (leadBankPublish && req.method === 'POST') {
      if (!strictRole(user, ['super_admin'], res, 'lead-bank')) return true;
      if (typeof repository.publishLeadBankBatch !== 'function') return json(res, 503, { error: 'Lead Bank storage is unavailable.' });
      try {
        const data = await repository.publishLeadBankBatch(workspaceId, user, leadBankPublish[1]);
        return json(res, 200, { data });
      } catch (error) {
        if (/NOT_FOUND/.test(error.message || '')) return json(res, 404, { code: 'LEAD_BANK_BATCH_NOT_FOUND', error: 'Lead Bank import batch was not found.' });
        if (/FORBIDDEN/.test(error.message || '')) return json(res, 403, { code: 'LEAD_BANK_PUBLISH_FORBIDDEN', error: 'Only Super Admin can publish Lead Bank imports.' });
        if (/ARCHIVED/.test(error.message || '')) return json(res, 409, { code: 'LEAD_BANK_BATCH_ARCHIVED', error: 'Archived Lead Bank imports cannot be published.' });
        throw error;
      }
    }

    if (pathname === '/api/lead-bank/search' && req.method === 'GET') {
      if (!strictRole(user, ['super_admin', 'sales_manager', 'sales_agent', 'project_manager'], res, 'lead-bank')) return true;
      if (typeof repository.searchLeadBank !== 'function') return json(res, 503, { error: 'Lead Bank search is unavailable.' });
      const query = safeText(url.searchParams.get('q'), 80);
      const membershipCandidate = normalizeMembershipNo(query);
      const membershipNo = validMembershipNo(membershipCandidate) ? membershipCandidate : null;
      const phone = membershipNo ? null : normalizeBankPhone(query, 'other');
      if (!membershipNo && !phone?.searchable) {
        return json(res, 422, { code: 'LEAD_BANK_EXACT_SEARCH_REQUIRED', error: 'Enter a complete membership number or a safely normalizable phone number.' });
      }
      const results = await repository.searchLeadBank(workspaceId, user, {
        membershipNo,
        normalizedPhone: phone?.normalizedE164 || null,
        society: safeText(url.searchParams.get('society'), 240)
      });
      const data = results.map(result => ({
        id: result.id,
        membershipNo: result.membershipNo,
        fullName: result.fullName,
        societyArea: result.societyArea,
        plotNo: result.plotNo,
        state: result.state,
        version: result.version,
        sourcePage: result.sourcePage,
        maskedPhone: result.maskedPhone,
        matchedPhoneSource: result.matchedPhoneSource,
        sharedPhone: result.sharedPhoneCount > 1,
        sharedPhoneCount: result.sharedPhoneCount,
        existingCrmContact: Boolean(result.existingCrmContact),
        claimEligible: Boolean(result.claimEligible && user.role === 'sales_agent'),
        assignEligible: Boolean(result.claimEligible && ['super_admin', 'sales_manager'].includes(user.role)),
        ownLeadId: result.ownLeadId,
        claimToken: result.claimEligible && ['sales_agent', 'super_admin', 'sales_manager'].includes(user.role) ? createLeadBankClaimToken(result) : null
      }));
      return json(res, 200, { data, matchType: membershipNo ? 'membership' : 'phone' });
    }

    const leadBankClaim = pathname.match(/^\/api\/lead-bank\/([^/]+)\/claim$/);
    if (leadBankClaim && req.method === 'POST') {
      if (!strictRole(user, ['sales_agent'], res, 'lead-bank')) return true;
      if (typeof repository.claimLeadBankRecord !== 'function') return json(res, 503, { error: 'Lead Bank claiming is unavailable.' });
      const body = await readBody(req);
      const authorization = verifyLeadBankClaimToken(body.claim_token || body.claimToken);
      if (!authorization || authorization.recordId !== leadBankClaim[1]) {
        return json(res, 409, { code: 'LEAD_BANK_SEARCH_EXPIRED', error: 'This Lead Bank result is stale. Search again before assigning it.' });
      }
      const idempotencyKey = safeText(body.idempotency_key || body.idempotencyKey, 128);
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
        return json(res, 422, { code: 'LEAD_BANK_IDEMPOTENCY_REQUIRED', error: 'A valid claim idempotency key is required.' });
      }
      if (authorization.sharedPhone && body.confirm_shared_phone !== true && body.confirmSharedPhone !== true) {
        return json(res, 409, { code: 'LEAD_BANK_SHARED_PHONE_CONFIRMATION_REQUIRED', error: 'This number belongs to multiple Lead Bank members. Confirm the selected member before assigning.' });
      }
      try {
        const lead = await repository.claimLeadBankRecord(workspaceId, user, {
          recordId: authorization.recordId,
          expectedVersion: Number(authorization.version),
          matchedPhoneE164: authorization.matchedPhoneE164 || null,
          allowSharedPhone: Boolean(authorization.sharedPhone && (body.confirm_shared_phone === true || body.confirmSharedPhone === true)),
          idempotencyKey
        });
        return lead ? json(res, 201, { data: leadView(lead), openUrl: '/my-leads' }) : json(res, 409, { code: 'LEAD_BANK_CLAIM_FAILED', error: 'Lead Bank record could not be assigned.' });
      } catch (error) {
        const message = String(error.message || '');
        if (/ALREADY_CLAIMED|STALE_VERSION|RECORD_NOT_AVAILABLE/.test(message)) return json(res, 409, { code: 'LEAD_BANK_CLAIM_CONFLICT', error: 'This Lead Bank member is no longer available. Search again.' });
        if (/SHARED_PHONE_CONFIRMATION_REQUIRED/.test(message)) return json(res, 409, { code: 'LEAD_BANK_SHARED_PHONE_CONFIRMATION_REQUIRED', error: 'Confirm the selected member before assigning this shared number.' });
        if (/EXISTING_CRM_LEAD/.test(message)) return json(res, 409, { code: 'DUPLICATE_CONTACT', error: 'This member already exists in the active CRM.' });
        if (/RECORD_NOT_FOUND/.test(message)) return json(res, 404, { code: 'LEAD_BANK_RECORD_NOT_FOUND', error: 'Lead Bank member was not found.' });
        if (/CLAIM_FORBIDDEN/.test(message)) return json(res, 403, { code: 'LEAD_BANK_CLAIM_FORBIDDEN', error: 'Only Sales Agents can assign Lead Bank members to themselves.' });
        if (/AGENT_TEAM_REQUIRED|IDEMPOTENCY/.test(message)) return json(res, 422, { code: 'LEAD_BANK_CLAIM_INVALID', error: 'Your account or claim request is incomplete.' });
        throw error;
      }
    }

    if (pathname === '/api/lead-bank/assign-count' && req.method === 'POST') {
      if (authenticatedRole === 'project_manager') return deny(res);
      if (!strictRole(user, ['super_admin', 'sales_manager'], res, 'lead-bank')) return true;
      if (typeof repository.assignLeadBankCount !== 'function') return json(res, 503, { error: 'Lead Bank count assignment is unavailable.' });
      const body = await readBody(req);
      const targetAgentId = safeText(body.target_agent_id || body.targetAgentId || body.agent_id || body.agentId, 120);
      const count = Number(body.count ?? body.lead_count ?? body.leadCount);
      const idempotencyKey = safeText(body.idempotency_key || body.idempotencyKey, 128);
      const sourceTagKey = safeText(body.source_tag_key || body.sourceTagKey, 64);
      if (!['sui_gas_housing_society','bahria_town_lahore'].includes(sourceTagKey)) return json(res, 422, { code: 'LEAD_BANK_SOURCE_REQUIRED', error: 'Choose Sui Gas Housing Society or Bahria Town Lahore.' });
      if (!targetAgentId || !Number.isInteger(count) || count < 1 || count > 50) {
        return json(res, 422, { code: 'LEAD_BANK_ASSIGNMENT_INPUT_INVALID', error: 'Choose an active sales agent and a lead count between 1 and 50.' });
      }
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
        return json(res, 422, { code: 'LEAD_BANK_IDEMPOTENCY_REQUIRED', error: 'A valid assignment idempotency key is required.' });
      }
      try {
        const result = await repository.assignLeadBankCount(workspaceId, user, { targetAgentId, count, idempotencyKey, sourceTagKey });
        return result ? json(res, 201, { data: result, openUrl: '/leads' }) : json(res, 409, { code: 'LEAD_BANK_ASSIGNMENT_FAILED', error: 'The requested Lead Bank allocation could not be completed.' });
      } catch (error) {
        const message = String(error.message || '');
        if (/INSUFFICIENT_SAFE_INVENTORY/.test(message)) return json(res, 409, { code: 'LEAD_BANK_INSUFFICIENT_SAFE_INVENTORY', error: 'There are not enough safe Lead Bank members available for that count.' });
        if (/SOURCE_MISMATCH/.test(message)) return json(res, 409, { code: 'LEAD_BANK_SOURCE_MISMATCH', error: 'A selected record no longer matches the requested source; no partial allocation was kept.' });
        if (/EXISTING_CRM_LEAD/.test(message)) return json(res, 409, { code: 'DUPLICATE_CONTACT', error: 'At least one selected member already exists in the active CRM; no partial allocation was kept.' });
        if (/ASSIGNMENT_LOCK_CONFLICT/.test(message)) return json(res, 409, { code: 'LEAD_BANK_ASSIGNMENT_LOCK_CONFLICT', error: 'Inventory changed while assigning. No partial allocation was kept; try the same count again.' });
        if (/IDEMPOTENCY_CONFLICT/.test(message)) return json(res, 409, { code: 'LEAD_BANK_IDEMPOTENCY_CONFLICT', error: 'That assignment request key was already used with different values.' });
        if (/ASSIGN_FORBIDDEN/.test(message)) return json(res, 403, { code: 'LEAD_BANK_ASSIGN_FORBIDDEN', error: 'You do not have permission to allocate Lead Bank members.' });
        if (/TARGET_AGENT_FORBIDDEN/.test(message)) return json(res, 403, { code: 'LEAD_BANK_TARGET_AGENT_FORBIDDEN', error: 'That sales agent is outside your permitted team.' });
        if (/TARGET_AGENT_REQUIRED|AGENT_TEAM_REQUIRED|ASSIGNMENT_COUNT_INVALID|IDEMPOTENCY/.test(message)) return json(res, 422, { code: 'LEAD_BANK_ASSIGNMENT_INPUT_INVALID', error: 'Choose an active sales agent and a lead count between 1 and 50.' });
        throw error;
      }
    }

    if (pathname === '/api/leads/action-queue' || pathname === '/api/leads/action-states') {
      if (req.method !== 'GET') return json(res,405,{error:'Method not allowed.'});
      if (!authenticatedUser) return unauthenticated(res);
      if (!['super_admin','sales_manager','sales_agent'].includes(authenticatedUser.role)) return deny(res);
      const requiredScreen=authenticatedUser.role==='sales_agent'?'my-leads':'leads';
      if (!canAccessScreen(authenticatedUser,requiredScreen)) return deny(res);
      try {
        const request={workspaceId,user:authenticatedUser,filters:url.searchParams};
        const result=pathname.endsWith('/action-states')?await repository.loadLeadActionStates(request):await repository.loadLeadActionQueue(request);
        return json(res,200,result);
      } catch(error) {
        if ([400,403,413,503].includes(error.status)) return json(res,error.status,{error:error.message});
        throw error;
      }
    }
    if (req.method === 'GET' && (pathname === '/api/leads' || pathname === '/api/leads/my')) {
      const requestedScreen = pathname.endsWith('/my') ? 'my-leads' : 'leads';
      if (!role(user, pathname.endsWith('/my') ? ['super_admin', 'sales_manager', 'sales_agent'] : ['super_admin', 'sales_manager', 'project_manager'], res, requestedScreen)) return true;
      const paging = paginationRequest(url, res); if (!paging.ok) return true;
      let filters;
      try { filters = readLeadListFilters(url.searchParams); }
      catch (error) { return json(res, 400, { error: error.message }); }
      // Keep the established repository contract for missing and scalar
      // filters; arrays are passed only when a group has multiple choices.
      const repositoryFilters = Object.fromEntries(Object.entries(filters).map(([key, values]) => [key, values.length > 1 ? values : values[0] || '']));
      const result = await repository.listLeads({ workspaceId, user: pathname.endsWith('/my') ? { ...user, role: 'sales_agent' } : companyScopeUser(user), ...repositoryFilters, search: url.searchParams.get('q') || '', imported: url.searchParams.get('imported') || '', dateFrom: url.searchParams.get('dateFrom') || '', dateTo: url.searchParams.get('dateTo') || '', prioritizeNeedsAction: pathname.endsWith('/my'), pagination: paging.value });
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
      if (!role(user, ['super_admin', 'sales_manager', 'project_manager'], res)) return true;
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
      try {
        const phoneNumbers = normalizeRequestedPhoneNumbers(body);
        if (phoneNumbers) body.phone_numbers = phoneNumbers;
      } catch (error) {
        return json(res, 422, { error: error.message || 'Enter valid phone numbers.' });
      }
      const editable = ['full_name', 'phone', 'whatsapp_number', 'phone_numbers', 'email', 'city', 'area', 'interested_in', 'property_type', 'budget', 'preferred_location', 'purpose', 'buying_timeline', 'lead_source', 'priority', 'next_follow_up_at', 'status', 'financing_required', 'tags', 'closure_reason'];
      if (body.status !== undefined && !statusTags.isValid(body.status)) return json(res,422,{error:'Invalid lead status.'});
      if (body.status === 'New' && current.is_new === false) return json(res,422,{error:NEW_STATUS_MESSAGE});
      const patch = Object.fromEntries(editable.filter(field => body[field] !== undefined).map(field => [field, field === 'financing_required' ? Boolean(body[field]) : field === 'tags' ? normalizeTags(body[field]) : body[field]]));
      try { const lead = await repository.updateLead(workspaceId, current.id, user, patch);
        return json(res, 200, { data: leadView(lead) });
      } catch (error) { if (isNewStatusReset(error)) return json(res,422,{error:NEW_STATUS_MESSAGE}); throw error; }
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

    if (req.method === 'POST' && pathname === '/api/leads/import') {
      if (!role(user, ['super_admin', 'sales_manager', 'sales_agent'], res)) return true;
      const body = await readBodyLimited(req, 500000);
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (!rows.length) return json(res, 400, { error: 'Add at least one CSV row to import.' });
      if (rows.length > 250) return json(res, 413, { error: 'Import up to 250 leads at a time.' });
      const duplicateMode = body.duplicate_mode === 'allow' ? 'allow' : 'skip';
      const created = []; const skipped = []; const failed = []; const seen = new Set();
      const value = (row, ...keys) => { for (const key of keys) { if (row?.[key] !== undefined && row?.[key] !== null && String(row[key]).trim()) return row[key]; } return ''; };
      const allowedStatuses = statusTags.values;
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index] || {}; const rowNumber = Number(row.__row_number) || index + 2;
        const fullName = safeText(value(row, 'full_name', 'fullName', 'name'), 120); const phone = safeText(value(row, 'phone', 'phone_number', 'mobile'), 32); const email = safeText(value(row, 'email'), 160).toLowerCase(); const interestedIn = safeText(value(row, 'interested_in', 'interestedIn', 'interest'), 160);
        if (!fullName || !phone || !interestedIn) { failed.push({ row: rowNumber, error: 'Full name, phone, and interested in are required.' }); continue; }
        if (!validatePhone(phone) || (email && !validateEmail(email))) { failed.push({ row: rowNumber, error: 'Enter a valid phone number and email address.' }); continue; }
        const key = `${phone.replace(/\D/g, '')}|${email}`;
        if (seen.has(key) && duplicateMode === 'skip') { skipped.push({ row: rowNumber, reason: 'Duplicate row in this file.' }); continue; }
        seen.add(key);
        const externalLeadId = safeText(value(row, 'external_lead_id', 'meta_lead_id', 'lead_id', 'id'), 160);
        const duplicate = duplicateMode === 'skip' ? await repository.findLeadDuplicate(workspaceId, { phone, email, externalLeadId }) : null;
        if (duplicate) { skipped.push({ row: rowNumber, reason: `Matches existing lead ${duplicate.full_name || duplicate.id}.` }); continue; }
        const requestedAssignedAgentId = safeText(value(row, 'assigned_agent_id', 'assignedAgentId'), 120);
        // Imports from an advisor account should land in that account's My Leads
        // view when the CSV leaves ownership blank. Managers get the same
        // default, while an administrator can intentionally leave a row
        // unassigned for later routing.
        const assignToImporter = user.role === 'sales_agent' && !requestedAssignedAgentId;
        const assignedAgentId = user.role === 'sales_agent' || assignToImporter ? user.id : requestedAssignedAgentId;
        const assignedAgent = assignedAgentId ? await repository.findUser(workspaceId, assignedAgentId) : null;
        if ((assignToImporter || user.role === 'sales_agent' || requestedAssignedAgentId) && (!assignedAgent || assignedAgent.status !== 'active' || !['sales_agent', 'sales_manager'].includes(assignedAgent.role) || (user.role === 'sales_manager' && assignedAgent.team_id !== user.team_id) || (user.role === 'sales_agent' && assignedAgent.id !== user.id))) { failed.push({ row: rowNumber, error: 'Assigned agent is outside your permitted scope.' }); continue; }
        const rawTags = value(row, 'tags', 'tag'); const tags = [...new Set((Array.isArray(rawTags) ? rawTags : String(rawTags || '').split(/[|;]/)).map(tag => safeText(tag, 40)).filter(Boolean))].slice(0, 20);
        const status = safeText(value(row, 'status') || 'New', 80); const platform = safeText(value(row, 'platform'), 80).toLowerCase(); const lead = { ...row, full_name: fullName, phone, email, whatsapp_number: safeText(value(row, 'whatsapp_number', 'whatsapp') || phone, 32), city: safeText(value(row, 'city'), 80), area: safeText(value(row, 'area'), 80), interested_in: interestedIn, property_type: safeText(value(row, 'property_type', 'propertyType'), 80), budget: safeText(value(row, 'budget'), 80), preferred_location: safeText(value(row, 'preferred_location', 'preferredLocation'), 120), purpose: safeText(value(row, 'purpose'), 80), buying_timeline: safeText(value(row, 'buying_timeline', 'buyingTimeline'), 80), financing_required: ['true', 'yes', '1'].includes(String(value(row, 'financing_required', 'financingRequired')).toLowerCase()), lead_source: safeText(value(row, 'lead_source', 'leadSource') || (platform === 'ig' || platform === 'instagram' ? 'Instagram' : platform === 'fb' || platform === 'facebook' ? 'Facebook' : 'Manual Entry'), 80), status: allowedStatuses.includes(status) ? status : 'New', priority: ['Low', 'Medium', 'High', 'VIP'].includes(value(row, 'priority')) ? value(row, 'priority') : 'Medium', assigned_agent_id: assignedAgent?.id || (assignToImporter ? user.id : null), assigned_team_id: assignedAgent?.team_id || (['sales_agent', 'sales_manager'].includes(user.role) ? user.team_id : null), external_source: externalLeadId ? 'meta' : null, external_lead_id: externalLeadId || null, idempotency_key: externalLeadId || undefined, tags, is_imported: true, imported_from: 'CSV' };
        try { const item = await repository.createLead({ workspaceId, actor: user, lead }); created.push({ row: rowNumber, id: item.legacy_id || item.id, name: item.full_name }); } catch (error) { failed.push({ row: rowNumber, error: error.code === '23505' ? 'Duplicate lead.' : 'Lead could not be created.' }); }
      }
      return json(res, 200, { data: { created, skipped, failed, total: rows.length, imported: created.length, skippedCount: skipped.length, failedCount: failed.length } });
    }

    if (req.method === 'POST' && pathname === '/api/leads') {
      if (!role(user, ['super_admin', 'sales_manager', 'sales_agent'], res, 'add-lead')) return true;
      const body = await readBody(req); const fullName = safeText(body.full_name, 120); const phone = safeText(body.phone, 32); const email = safeText(body.email, 160).toLowerCase();
      if (!fullName || !phone || !safeText(body.interested_in, 160)) return json(res, 400, { error: 'Full name, phone, and interested in are required' });
      if (!validatePhone(phone) || (email && !validateEmail(email))) return json(res, 422, { error: 'Enter a valid phone number and email address.' });
      const existingContact = await repository.findExistingContact(workspaceId, { fullName, phone, whatsapp: safeText(body.whatsapp_number, 32), email, externalLeadId: safeText(body.external_lead_id || body.meta_lead_id, 160), formId: safeText(body.form_id, 160) });
      if (existingContact) {
        return json(res, 409, { code: 'DUPLICATE_CONTACT', error: existingContact.customer ? `This contact already exists as a Customer assigned to ${existingContact.customer.assigned_agent || 'Unassigned'}.` : `This contact already exists as a Lead assigned to ${existingContact.lead?.assigned_agent || 'Unassigned'}.`, existingCustomer: existingContact.customer ? customerView(existingContact.customer) : null, existingLead: existingContact.lead ? leadView(existingContact.lead) : null });
      }
      const requestedAssignedAgentId = safeText(body.assigned_agent_id, 120);
      const assignedAgentId = user.role === 'sales_agent' ? user.id : requestedAssignedAgentId;
      const assignedAgent = assignedAgentId ? await repository.findUser(workspaceId, assignedAgentId) : null;
      if (assignedAgentId && (!assignedAgent || assignedAgent.status !== 'active' || !['sales_agent', 'sales_manager'].includes(assignedAgent.role) || (user.role === 'sales_manager' && assignedAgent.team_id !== user.team_id) || (user.role === 'sales_agent' && assignedAgent.id !== user.id))) return json(res, 422, { error: 'Choose an active advisor from your permitted team.' });
      if (body.status !== undefined && !statusTags.isValid(body.status)) return json(res,422,{error:'Invalid lead status.'});
      const tags = Array.isArray(body.tags) ? [...new Set(body.tags.map(tag => safeText(tag, 40)).filter(Boolean))].slice(0, 20) : [];
      const lead = await repository.createLead({ workspaceId, actor: user, lead: { ...body, full_name: fullName, phone, email, whatsapp_number: safeText(body.whatsapp_number || phone, 32), interested_in: safeText(body.interested_in, 160), lead_source: safeText(body.lead_source || 'Manual Entry', 80), status: safeText(body.status || 'New', 80), priority: ['Low', 'Medium', 'High', 'VIP'].includes(body.priority) ? body.priority : 'Medium', assigned_agent_id: assignedAgent?.id || null, assigned_team_id: assignedAgent?.team_id || (user.role === 'sales_manager' ? user.team_id : null), tags } });
      return json(res, 201, { data: leadView(lead) });
    }

    if (req.method === 'POST' && pathname === '/api/leads/reconcile-customers') {
      if (!role(user, ['super_admin'], res)) return true;
      const body = await readBody(req);
      const mode = body.mode === 'all' ? 'all' : 'tagged';
      const requestedAgents = body.agent_identifiers ?? body.agentIdentifiers ?? null;
      const result = await repository.reconcileTaggedLeadCustomers(workspaceId, user, { mode, dryRun: body.dry_run === true || body.dryRun === true, agentIdentifiers: Array.isArray(requestedAgents) ? requestedAgents : null });
      return json(res, 200, { data: result, message: mode === 'all' ? `${(result.createdCount || 0) + (result.matchedCount || 0)} Customer profile${(result.createdCount || 0) + (result.matchedCount || 0) === 1 ? '' : 's'} matched to Leads; ${(result.assigned?.length || 0)} unassigned Leads routed and ${(result.alignedCount || 0)} existing Customer owner links aligned.` : `${result.createdCount} missing Customer profile${result.createdCount === 1 ? '' : 's'} reconciled.` });
    }

    if (req.method === 'POST' && pathname === '/api/leads/cleanup-unused') {
      if (!role(user, ['super_admin'], res)) return true;
      const body = await readBody(req);
      const result = await repository.cleanupUnusedLeads(workspaceId, user, {
        dryRun: body.dry_run === true || body.dryRun === true,
        targetCount: body.target_count ?? body.targetCount ?? 912,
        candidateIds: body.candidate_ids ?? body.candidateIds ?? [],
        expectedActiveCount: body.expected_active_count ?? body.expectedActiveCount ?? null
      });
      if (result.stale) return json(res, 409, { data: result, error: result.staleReason || 'A fresh cleanup preview is required.' });
      return json(res, 200, { data: result, message: result.dryRun ? `${result.activeCount} active Leads; exactly ${result.excess} verified duplicate non-Meta Leads are selected to reach ${result.targetCount}.` : `${result.deletedCount} verified duplicate non-Meta Leads were archived; ${result.finalActiveCount} active Leads remain.` });
    }

    const leadFollowUps = pathname.match(/^\/api\/leads\/([^/]+)\/follow-ups$/);
    if (leadFollowUps && req.method === 'GET') {
      if (!user) return unauthenticated(res);
      const lead = await repository.getLead(workspaceId, leadFollowUps[1]);
      if (!lead) return json(res, 404, { error: 'Lead not found' });
      if (!canViewLead(user, lead)) return deny(res, 'Access denied - lead is outside your ownership scope');
      const items = await repository.listLeadFollowUpHistory(workspaceId, lead.id, user);
      return json(res, 200, { data: items.map(followUpView) });
    }

    const leadAction = pathname.match(/^\/api\/leads\/([^/]+)\/(assign|status|notes|tags|activity)$/);
    if (leadAction) {
      if (!user) return unauthenticated(res); const current = await repository.getLead(workspaceId, leadAction[1]); if (!current) return json(res, 404, { error: 'Lead not found' }); if (!canViewLead(user, current)) return deny(res, 'Access denied - lead is outside your ownership scope');
      const action = leadAction[2];
      if (req.method === 'GET' && action === 'activity') return json(res, 200, { data: await repository.listLeadActivities(workspaceId, current.id) });
      if (req.method === 'GET' && action === 'notes') return json(res, 200, { data: (await repository.listLeadActivities(workspaceId, current.id)).filter(item => item.activity_type === 'Note added').map(item => ({ ...item, note: item.description, user_name: item.user_name || item.actor_name || 'Aureum teammate' })) });
      if (req.method === 'POST' && action === 'activity') { const body = await readBody(req); const activityType = safeText(body.activity_type || body.type, 80); const description = safeText(body.description || activityType, 500); if (!activityType) return json(res, 400, { error: 'Activity type is required' }); const item = await repository.addLeadActivity(workspaceId, current.id, user, activityType, description, body.metadata && typeof body.metadata === 'object' ? body.metadata : {}); return json(res, 201, { data: item }); }
      if (req.method === 'PATCH' && action === 'assign') { if (!['super_admin', 'sales_manager'].includes(user.role)) return deny(res, 'Only managers can assign leads'); const body = await readBody(req); const lead = await repository.assignLead(workspaceId, current.id, user, body.assigned_agent_id, safeText(body.reassignment_reason || body.reason, 500)); return lead ? json(res, 200, { data: leadView(lead) }) : json(res, 400, { error: 'A valid active advisor from your permitted scope is required' }); }
      if (req.method === 'PATCH' && action === 'status') { const body = await readBody(req); if (body.status === 'New' && current.is_new === false) return json(res,422,{error:NEW_STATUS_MESSAGE}); try { const lead = await repository.changeLeadStatus(workspaceId, current.id, user, body.status || current.status, body.priority, body.closure_reason); return lead ? json(res, 200, { data: leadView(lead) }) : json(res, 422, { error: 'Invalid lead status.' }); } catch(error) { if (isNewStatusReset(error)) return json(res,422,{error:NEW_STATUS_MESSAGE}); throw error; } }
      if (req.method === 'POST' && action === 'notes') { const body = await readBody(req); const note = safeText(body.note, 2000); if (!note) return json(res, 400, { error: 'Note is required' }); try { notePlan(body); } catch(error) { return json(res,422,{error:error.message}); } const item = await repository.addLeadActivity(workspaceId, current.id, user, 'Note added', note, { note_input: body }); return json(res, 201, { data: item }); }
      if (req.method === 'POST' && action === 'tags') { const body = await readBody(req); const tags = body.tags !== undefined ? normalizeTags(body.tags) : body.tag ? normalizeTags([...normalizeTags(current.tags), safeText(body.tag, 40)]) : normalizeTags(current.tags); try { const lead = await repository.updateLead(workspaceId, current.id, user, { tags }); return json(res, 201, { data: leadView(lead) }); } catch (error) { return json(res, 422, { error: error.message || 'Unable to update lead tags' }); } }
      return json(res, 405, { error: 'Method not allowed' });
    }

    if (req.method === 'GET' && pathname === '/api/tasks') {
      if (!role(user, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager'], res, 'tasks')) return true;
      const paging = paginationRequest(url, res); if (!paging.ok) return true;
      const result = await repository.listTasks(workspaceId, companyScopeUser(user), { status: url.searchParams.get('status') || '', priority: url.searchParams.get('priority') || '', assignedTo: url.searchParams.get('assignedTo') || '', search: url.searchParams.get('q') || '', dateFrom: url.searchParams.get('dateFrom') || '', dateTo: url.searchParams.get('dateTo') || '', pagination: paging.value });
      const data = paging.value ? result.rows : result;
      const meta = paging.value ? result.meta : { total: data.length };
      return json(res, 200, { scope: hasCompanyDataAccess(user) ? 'company' : user.role === 'sales_manager' ? 'team' : 'assigned', data: data.map(taskView), meta });
    }

    if (req.method === 'POST' && pathname === '/api/tasks') {
      if (!canAccessScreen(user, 'tasks') || !canManageOperationalData(user)) return deny(res);
      const body = await readBody(req);
      const title = safeText(body.title, 160);
      if (!title) return json(res, 422, { error: 'Task title is required.' });
      if (body.due_at && Number.isNaN(new Date(body.due_at).getTime())) return json(res, 422, { error: 'Enter a valid due date and time.' });
      const task = await repository.createTask(workspaceId, user, { ...body, title, description: safeText(body.description, 5000), assigned_to: safeText(body.assigned_to || body.assigned_agent_id, 120) || user.id });
      return task ? json(res, 201, { data: taskView(task) }) : json(res, 422, { error: 'Choose an active advisor from your permitted scope.' });
    }

    const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (taskMatch && req.method === 'GET') {
      if (!role(user, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager'], res, 'tasks')) return true;
      const task = await repository.getTask(workspaceId, companyScopeUser(user), taskMatch[1]);
      return task ? json(res, 200, { data: taskView(task) }) : json(res, 404, { error: 'Task not found' });
    }
    if (taskMatch && req.method === 'PATCH') {
      if (!role(user, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager'], res, 'tasks')) return true;
      const current = await repository.getTask(workspaceId, companyScopeUser(user), taskMatch[1]);
      if (!current) return json(res, 404, { error: 'Task not found' });
      const body = await readBody(req);
      const allowed = ['title', 'description', 'status', 'priority', 'due_at', 'assigned_to', 'assigned_agent_id', 'lead_id', 'customer_id', 'follow_up_id'];
      const patch = Object.fromEntries(allowed.filter(field => body[field] !== undefined).map(field => [field, field === 'title' ? safeText(body[field], 160) : field === 'description' ? safeText(body[field], 5000) : body[field]]));
      if (user.role === 'sales_agent') {
        const agentPatch = Object.fromEntries(Object.entries(patch).filter(([field]) => ['status', 'description'].includes(field)));
        Object.keys(patch).forEach(field => { if (!['status', 'description'].includes(field)) delete patch[field]; });
        if (!Object.keys(agentPatch).length) return json(res, 422, { error: 'Agents can update task status or add task context.' });
      }
      if (patch.due_at && Number.isNaN(new Date(patch.due_at).getTime())) return json(res, 422, { error: 'Enter a valid due date and time.' });
      const task = await repository.updateTask(workspaceId, companyScopeUser(user), taskMatch[1], patch);
      return task ? json(res, 200, { data: taskView(task) }) : json(res, 422, { error: 'Task update is outside your permitted scope.' });
    }
    if (taskMatch && req.method === 'DELETE') {
      if (!canAccessScreen(user, 'tasks') || !canManageOperationalData(user)) return deny(res);
      const removed = await repository.deleteTask(workspaceId, companyScopeUser(user), taskMatch[1]);
      return removed ? json(res, 200, { deleted: true }) : json(res, 404, { error: 'Task not found' });
    }

    if (req.method === 'GET' && (pathname === '/api/customers' || pathname === '/api/customers/my')) {
      const requestedScreen = 'customers';
      if (!role(user, pathname.endsWith('/my') ? ['super_admin', 'sales_manager', 'sales_agent'] : ['super_admin', 'sales_manager'], res, requestedScreen)) return true;
      const paging = paginationRequest(url, res); if (!paging.ok) return true;
      const rawTemperature = String(url.searchParams.get('temperature') || '').trim();
      const temperature = canonicalTemperature(rawTemperature);
      if (rawTemperature && !temperature) return json(res, 400, { error: 'Choose Very Cold, Cold, Moderate, Hot, or Very Hot.' });
      let taskFilters;
      try { taskFilters = readRecentTaskFilters(url.searchParams); }
      catch (error) { return json(res, 400, { error: error.message }); }
      const quickFilter = url.searchParams.get('quickFilter') || '';
      if (!['', 'needsAction', 'active', 'followUps'].includes(quickFilter)) return json(res, 400, { error: 'Invalid client quick filter.' });
      const result = await repository.listCustomers({ workspaceId, user: pathname.endsWith('/my') ? { ...user, role: 'sales_agent' } : companyScopeUser(user), status: url.searchParams.get('status') || '', source: url.searchParams.get('source') || '', search: url.searchParams.get('q') || '', city: url.searchParams.get('city') || '', interest: url.searchParams.get('interest') || '', priority: url.searchParams.get('priority') || '', temperature, ...taskFilters, quickFilter, agentId: url.searchParams.get('agentId') || '', clientType: url.searchParams.get('clientType') || '', dateFrom: url.searchParams.get('dateFrom') || '', dateTo: url.searchParams.get('dateTo') || '', pagination: paging.value });
      const data = paging.value ? result.rows : result;
      const meta = paging.value ? result.meta : { total: data.length, page: 1, pageSize: data.length || 25, totalPages: data.length ? 1 : 0, hasNextPage: false, hasPreviousPage: false };
      return json(res, 200, { scope: pathname.endsWith('/my') ? 'assigned' : hasCompanyDataAccess(user) ? 'company' : 'team', data: data.map(customerView), meta });
    }

    const customerMatch = pathname.match(/^\/api\/customers\/([^/]+)$/);
    if (customerMatch && req.method === 'GET') { if (!user) return unauthenticated(res); const customer = await repository.getCustomer(workspaceId, customerMatch[1]); if (!customer) return json(res, 404, { error: 'Customer not found' }); if (!canView(user, customer)) return deny(res, 'Access denied - customer is outside your ownership scope'); return json(res, 200, { data: customerView(customer), notes: await repository.listCustomerNotes(workspaceId, customer.id, user), timeline: await repository.listCustomerActivities(workspaceId, customer.id), followUps: (await repository.listCustomerFollowUpHistory(workspaceId, customer.id, user)).map(followUpView) }); }
    if (customerMatch && req.method === 'DELETE') { if (!role(user, ['super_admin'], res)) return true; const customer = await repository.getCustomer(workspaceId, customerMatch[1]); if (!customer) return json(res, 404, { error: 'Customer not found' }); const deleted = await repository.deleteCustomer(workspaceId, customer.id, user); return deleted ? json(res, 200, { deleted: true, id: deleted.id }) : json(res, 404, { error: 'Customer not found' }); }
    if (customerMatch && req.method === 'PATCH') {
      if (!user) return unauthenticated(res);
      const current = await repository.getCustomer(workspaceId, customerMatch[1]);
      if (!current) return json(res, 404, { error: 'Customer not found' });
      if (!canView(user, current)) return deny(res, 'Access denied - customer is outside your ownership scope');
      const body = await readBody(req);
      if (body.email !== undefined && body.email && !validateEmail(String(body.email))) return json(res, 422, { error: 'Enter a valid email address.' });
      if (body.phone !== undefined && !validatePhone(String(body.phone))) return json(res, 422, { error: 'Enter a valid phone number.' });
      try {
        const phoneNumbers = normalizeRequestedPhoneNumbers(body);
        if (phoneNumbers) body.phone_numbers = phoneNumbers;
      } catch (error) {
        return json(res, 422, { error: error.message || 'Enter valid phone numbers.' });
      }
      if (body.customer_status !== undefined && !statusTags.isValid(body.customer_status)) return json(res, 422, { error: 'Invalid customer status.' });
      if (body.customer_status === 'New' && current.is_new === false) return json(res,422,{error:NEW_STATUS_MESSAGE});
      if (body.tags !== undefined) body.tags = normalizeTags(body.tags);
      try { const customer = await repository.updateCustomer(workspaceId, current.id, user, body);
        return json(res, 200, { data: customerView(customer) });
      } catch(error) { if (isNewStatusReset(error)) return json(res,422,{error:NEW_STATUS_MESSAGE}); throw error; }
    }

    const customerStatus = pathname.match(/^\/api\/customers\/([^/]+)\/status$/);
    if (customerStatus && req.method === 'PATCH') { if (!user) return unauthenticated(res); const current = await repository.getCustomer(workspaceId, customerStatus[1]); if (!current) return json(res, 404, { error: 'Customer not found' }); if (!canView(user, current)) return deny(res, 'Access denied - customer is outside your ownership scope'); const body = await readBody(req); const allowed = statusTags.values; if (body.status && (!statusTags.isValid(body.status) || !allowed.includes(body.status))) return json(res, 400, { error: 'Invalid customer status' }); if (body.status === 'New' && current.is_new === false) return json(res,422,{error:NEW_STATUS_MESSAGE}); try { const customer = await repository.changeCustomerStatus(workspaceId, current.id, user, body.status || current.customer_status, body.closure_reason); return json(res, 200, { data: customerView(customer) }); } catch(error) { if (isNewStatusReset(error)) return json(res,422,{error:NEW_STATUS_MESSAGE}); throw error; } }

    const customerAction = pathname.match(/^\/api\/customers\/([^/]+)\/(notes|timeline|follow-ups)$/);
    if (customerAction) { if (!user) return unauthenticated(res); const current = await repository.getCustomer(workspaceId, customerAction[1]); if (!current) return json(res, 404, { error: 'Customer not found' }); if (!canView(user, current)) return deny(res, 'Access denied - customer is outside your ownership scope'); const action = customerAction[2]; if (action === 'timeline' && req.method === 'GET') return json(res, 200, { data: await repository.listCustomerActivities(workspaceId, current.id) }); if (action === 'notes' && req.method === 'GET') return json(res, 200, { data: await repository.listCustomerNotes(workspaceId, current.id) }); if (action === 'notes' && req.method === 'POST') { const body = await readBody(req); const note = safeText(body.note, 2000); if (!note) return json(res, 400, { error: 'Note is required' }); try { notePlan(body); } catch(error) { return json(res,422,{error:error.message}); } return json(res, 201, { data: await repository.addCustomerNote(workspaceId, current.id, user, note, body) }); } if (action === 'follow-ups' && req.method === 'GET') return json(res, 200, { data: (await repository.listCustomerFollowUpHistory(workspaceId, current.id, user)).map(followUpView) }); if (action === 'follow-ups' && req.method === 'POST') { const body = await readBody(req); const raw = String(body.due_date || ''); const date = raw.match(/\d{4}-\d{2}-\d{2}/)?.[0] || new Date().toISOString().slice(0, 10); const time = raw.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i); const dueTime = String(body.due_time || (time ? `${String((Number(time[1]) + (time[3]?.toUpperCase() === 'PM' && Number(time[1]) < 12 ? 12 : 0)).toString().padStart(2, '0'))}:${time[2]}` : '10:00')); if (!validateIsoDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(dueTime)) return json(res, 422, { error: 'A valid due date and time are required.' }); try { validateFollowUpSchedule(date, dueTime); } catch (error) { return json(res, 422, { error: error.message }); } const followUp = await repository.createFollowUp(workspaceId, user, { customer_id: current.id, lead_id: current.lead_id, follow_up_type: body.type || 'General Follow-up', due_date: date, due_time: dueTime, priority: body.priority || 'Medium', notes: body.note || '' }); return json(res, 201, { data: { id: followUp.id, type: body.type || 'Phone call', due_date: body.due_date || date, due_time: dueTime, agent: followUp.assigned_agent, status: followUp.status, note: body.note || '' }, followUp: followUpView(followUp) }); } return json(res, 405, { error: 'Method not allowed' }); }

    if (pathname === '/api/follow-ups/workload-exceptions') {
      if (req.method !== 'GET') return json(res,405,{error:'Method not allowed.'});
      if (!authenticatedUser) return unauthenticated(res);
      if (!['super_admin','sales_manager','sales_agent'].includes(authenticatedUser.role)) return deny(res);
      const requiredScreen=authenticatedUser.role==='sales_agent'?'my-leads':'leads';
      if (!canAccessScreen(authenticatedUser,requiredScreen)||!canAccessScreen(authenticatedUser,'follow-ups')) return deny(res);
      try {
        return json(res,200,await repository.loadFollowUpWorkload({workspaceId,user:authenticatedUser,filters:url.searchParams}));
      } catch(error) {
        if ([400,403,413,503].includes(error.status)) return json(res,error.status,{error:error.message});
        throw error;
      }
    }

    if (req.method === 'GET' && (pathname === '/api/follow-ups' || pathname === '/api/follow-ups/my')) {
      if (!role(user, pathname.endsWith('/my') ? ['super_admin', 'sales_manager', 'project_manager', 'sales_agent'] : ['super_admin', 'sales_manager', 'project_manager', 'hr'], res, 'follow-ups')) return true;
      const paging = paginationRequest(url, res); if (!paging.ok) return true;
      const requestedDates = ['customStart', 'customEnd', 'selectedDate'].map(name => [name, url.searchParams.get(name) || '']);
      const invalidDate = requestedDates.find(([, value]) => value && !validateIsoDate(value));
      if (invalidDate) return json(res, 422, { error: `${invalidDate[0]} must use YYYY-MM-DD.` });
      const requestedDateFilter = url.searchParams.get('date') || '';
      if (requestedDateFilter && !['all', 'today', 'yesterday', 'tomorrow', 'week', 'month', 'overdue', 'custom'].includes(requestedDateFilter)) return json(res, 422, { error: 'Choose a valid follow-up date filter.' });
      const rawTemperature = String(url.searchParams.get('temperature') || '').trim();
      const temperature = canonicalTemperature(rawTemperature);
      if (rawTemperature && !temperature) return json(res, 400, { error: 'Choose Very Cold, Cold, Moderate, Hot, or Very Hot.' });
      let taskTypeFilters;
      try { taskTypeFilters = { ...readTaskTypeFilters(url.searchParams), ...readRecordedTaskFilters(url.searchParams), workflowStatus: readWorkflowStatusFilter(url.searchParams) }; }
      catch (error) { return json(res, 422, { error: error.message }); }
      const requestedSortKey = url.searchParams.get('sortKey') || 'dueDate';
      const sortKey = ['dueDate', 'lastActivityDate', 'status', 'assignedAgent', 'name'].includes(requestedSortKey) ? requestedSortKey : 'dueDate';
      const sortDirection = url.searchParams.get('sortDirection') === 'desc' ? 'desc' : 'asc';
      const activeList = url.searchParams.get('activeList') === '1';
      const result = await repository.listFollowUps({
        workspaceId, user: pathname.endsWith('/my') ? { ...user, role: 'sales_agent' } : companyScopeUser(user), includeCompleted: !activeList, activeList, notify: true,
        search: url.searchParams.get('q') || '', status: url.searchParams.get('status') || '', dateFilter: requestedDateFilter,
        customStart: url.searchParams.get('customStart') || '', customEnd: url.searchParams.get('customEnd') || '', selectedDate: url.searchParams.get('selectedDate') || '',
        agentId: url.searchParams.get('agentId') || '', type: url.searchParams.get('type') || '', taskType: url.searchParams.get('taskType') || '', taskGroup: url.searchParams.get('taskGroup') || '', overdueTask: url.searchParams.get('overdueTask') || '', leadStatus: url.searchParams.get('leadStatus') || '',
        priority: url.searchParams.get('priority') || '', temperature, clientType: url.searchParams.get('clientType') || '', city: url.searchParams.get('city') || '',
        ...taskTypeFilters, sortKey, sortDirection, pagination: paging.value
      });
      const data = paging.value ? result.rows : uniqueFollowUps(result);
      return json(res, 200, { scope: pathname.endsWith('/my') ? 'assigned' : hasCompanyDataAccess(user) ? 'company' : 'team', data: data.map(item => ({ ...followUpView(item), ...(activeList ? { status: activeFollowUpStatus(item) } : {}) })), ...(paging.value ? { meta: result.meta } : {}) });
    }
    if (req.method === 'POST' && pathname === '/api/follow-ups') { if (!user) return unauthenticated(res); if (!canAccessScreen(user, 'follow-ups')) return deny(res); const body = await readBody(req); if (!body.due_date || !body.due_time || !validateIsoDate(body.due_date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.due_time))) return json(res, 400, { error: 'A valid due date and time are required' }); try { validateFollowUpSchedule(body.due_date, body.due_time); } catch (error) { return json(res, 422, { error: error.message }); } const customer=body.customer_id ? await repository.getCustomer(workspaceId,body.customer_id) : null; const lead=body.lead_id ? await repository.getLead(workspaceId,body.lead_id) : null;
      if ((body.customer_id && !customer) || (body.lead_id && !lead) || (!customer && !lead)) return json(res,400,{error:'A valid customer or lead is required'});
      if (customer && lead && customer.lead_id !== lead.id) return json(res,422,{error:'The follow-up lead must belong to the selected customer.'});
      const owner = customer || lead;
      if (body.assigned_agent_id && body.assigned_agent_id !== owner.assigned_agent_id) return json(res,422,{error:"Follow-ups must belong to the customer's current advisor."});
      if ((customer && !canView(user,customer)) || (lead && !canViewLead(user,lead))) return deny(res,'Access denied - record is outside your ownership scope');
      const assigned=await repository.findUser(workspaceId,user.role==='sales_agent' ? user.id : body.assigned_agent_id || customer?.assigned_agent_id || lead?.assigned_agent_id || user.id);
      if (!assigned || assigned.status!=='active' || (user.role==='sales_manager' && assigned.team_id!==user.team_id)) return json(res,422,{error:'Choose an active advisor from your permitted scope.'});
      let item; try { item = await repository.createFollowUp(workspaceId, user, {...body,assigned_agent_id:assigned.id,assigned_team_id:assigned.team_id}); } catch (error) { return json(res,/closed opportunity/i.test(error.message) ? 409 : 422,{error:error.message}); } return item ? json(res, 201, { data: followUpView(item) }) : json(res, 400, { error: 'A valid customer or lead is required' }); }
    const firstTaskCommand = pathname.match(/^\/api\/(leads|customers)\/([^/]+)\/task-centre$/);
    if (firstTaskCommand && req.method === 'POST') {
      if (!user) return unauthenticated(res);
      if (!canAccessScreen(user, 'follow-ups')) return deny(res);
      const kind = firstTaskCommand[1] === 'leads' ? 'lead' : 'customer';
      const record = kind === 'lead'
        ? await repository.getLead(workspaceId, firstTaskCommand[2])
        : await repository.getCustomer(workspaceId, firstTaskCommand[2]);
      if (!record) return json(res, 404, { error: `${kind === 'lead' ? 'Lead' : 'Customer'} not found.` });
      if (!canView(user, record)) return deny(res, 'Access denied - record is outside your ownership scope');
      const body = await readBody(req);
      try {
        const idempotencyKey = normalizeFollowUpIdempotencyKey(req.headers?.['idempotency-key'] || body.idempotency_key);
        const updated = await repository.saveFirstTaskCentre(workspaceId, kind, record.id, user, body, { idempotencyKey });
        if (!updated) return json(res, 404, { error: 'Lead or customer not found.' });
        return json(res, updated.terminal ? 200 : 201, {
          data: updated.terminal ? null : followUpView(updated),
          meta: { terminal: Boolean(updated.terminal), terminalStatus: updated.terminal_status || null,
            idempotentReplay: Boolean(updated.idempotent_replay), commandId: updated.command_id || null }
        });
      } catch (error) {
        const failure = classifyFollowUpError(error);
        if (failure.retryable) res.setHeader?.('Retry-After', '2');
        return json(res, failure.status, failure.toResponse());
      }
    }
    const evidenceDownload = pathname.match(/^\/api\/follow-up-evidence\/([^/]+)$/);
    if (evidenceDownload && req.method === 'GET') {
      if (!user) return unauthenticated(res);
      if (!canAccessScreen(user, 'follow-ups')) return deny(res);
      const evidence = await repository.getFollowUpEvidence(workspaceId, evidenceDownload[1]);
      if (!evidence) return json(res, 404, { error: 'Meeting evidence not found.' });
      if (!['staged', 'attached'].includes(evidence.state)) return json(res, 404, { error: 'Meeting evidence not found.' });
      if (evidence.state === 'staged') {
        if (!evidence.expires_at || Date.parse(evidence.expires_at) <= Date.now()) {
          try { await cleanupExpiredFollowUpEvidence(); } catch { /* Best-effort expiration cleanup. */ }
          return json(res, 404, { error: 'Meeting evidence not found.' });
        }
        if (String(evidence.uploaded_by_legacy || '') !== String(user.id || '')) {
          return deny(res, 'Access denied - staged meeting evidence belongs to another user');
        }
      }
      const evidenceRecord = evidence.follow_up_id
        ? await repository.getFollowUp(workspaceId, evidence.follow_up_id)
        : evidence.lead_id ? await repository.getLead(workspaceId, evidence.lead_id) : null;
      if (!evidenceRecord || !canView(user, evidenceRecord)) return deny(res, 'Access denied - meeting evidence is outside your ownership scope');
      if (!followUpEvidenceStorage?.fileExists(evidence.storage_key)) return json(res, 404, { error: 'Meeting evidence file is unavailable.' });
      const downloadName = String(evidence.original_file_name || 'meeting-evidence').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180);
      res.writeHead(200, { 'Content-Type': evidence.mime_type, 'Content-Length': String(evidence.byte_size), 'Content-Disposition': `inline; filename="${downloadName}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      followUpEvidenceStorage.createReadStream(evidence.storage_key).on('error', error => { console.error('Meeting evidence download failed:', error.message); if (!res.headersSent) res.writeHead(500); res.end(); }).pipe(res);
      return true;
    }
    const evidenceUpload = pathname.match(/^\/api\/follow-ups\/([^/]+)\/evidence$/);
    const firstEvidenceUpload = pathname.match(/^\/api\/(leads|customers)\/([^/]+)\/task-centre\/evidence$/);
    if ((evidenceUpload || firstEvidenceUpload) && req.method === 'POST') {
      if (!user) return unauthenticated(res);
      if (!canAccessScreen(user, 'follow-ups')) return deny(res);
      const recordKind = firstEvidenceUpload ? (firstEvidenceUpload[1] === 'leads' ? 'lead' : 'customer') : 'follow-up';
      const recordId = firstEvidenceUpload ? firstEvidenceUpload[2] : evidenceUpload[1];
      const evidenceRecord = recordKind === 'lead' ? await repository.getLead(workspaceId, recordId)
        : recordKind === 'customer' ? await repository.getCustomer(workspaceId, recordId)
          : await repository.getFollowUp(workspaceId, recordId);
      if (!evidenceRecord) return json(res, 404, { error: `${recordKind} not found` });
      if (!canView(user, evidenceRecord)) return deny(res, 'Access denied - evidence is outside your ownership scope');
      if (!followUpEvidenceStorage) return json(res, 503, { error: 'Meeting evidence storage is unavailable.' });
      try { await cleanupExpiredFollowUpEvidence(); }
      catch (error) { console.warn('Meeting evidence cleanup failed:', error.message); }
      const contentType = String(req.headers['content-type'] || '');
      const extension = contentType.toLowerCase().startsWith('image/png') ? '.png' : contentType.toLowerCase().startsWith('image/webp') ? '.webp' : '.jpg';
      const storageKey = `${crypto.randomUUID()}${extension}`;
      const originalFileName = followUpEvidenceStorage.originalFileName
        ? followUpEvidenceStorage.originalFileName(req.headers['x-aureum-file-name'], `meeting-evidence${extension}`)
        : safeText(req.headers['x-aureum-file-name'] || `meeting-evidence${extension}`, 180).replace(/[\\/\0]/g, '_');
      const uploadContext = typeof createFollowUpEvidenceUploadContext === 'function'
        ? createFollowUpEvidenceUploadContext(req)
        : { signal: undefined, dispose() {} };
      try {
        let stored;
        try {
          stored = await followUpEvidenceStorage.writeImageRequest(req, storageKey, contentType, { signal: uploadContext.signal });
        } finally {
          uploadContext.dispose();
        }
        try {
          const persistEvidence = async () => {
            const evidence = await (firstEvidenceUpload
              ? repository.createInitialTaskEvidence(workspaceId, recordKind, evidenceRecord.id, user, {
                storage_key: stored.storageKey, original_file_name: originalFileName, mime_type: stored.mimeType,
                byte_size: stored.byteSize, sha256: stored.sha256
              })
              : repository.createFollowUpEvidence(workspaceId, evidenceRecord.id, user, {
              storage_key: stored.storageKey, original_file_name: originalFileName, mime_type: stored.mimeType,
              byte_size: stored.byteSize, sha256: stored.sha256
              }));
            try { await cleanupExpiredFollowUpEvidence(); }
            catch (error) { console.warn('Meeting evidence cleanup failed:', error.message); }
            return evidence;
          };
          const evidence = typeof runWithFreshDatabaseDeadline === 'function'
            ? await runWithFreshDatabaseDeadline(persistEvidence)
            : await persistEvidence();
          return json(res, 201, { data: { id: evidence.id, file_name: evidence.original_file_name, mime_type: evidence.mime_type, byte_size: Number(evidence.byte_size) } });
        } catch (error) {
          await followUpEvidenceStorage.remove(stored.storageKey).catch(() => undefined);
          throw error;
        }
      } catch (error) {
        const status = error.code === 'PAYLOAD_TOO_LARGE' ? 413
          : error.code === 'UNSUPPORTED_MEDIA_TYPE' ? 415
            : ['UPLOAD_TIMEOUT', 'UPLOAD_ABORTED'].includes(error.code) ? 408 : 422;
        return json(res, status, { error: error.message || 'Meeting evidence upload failed.', code: error.code });
      }
    }
    const followUp = pathname.match(/^\/api\/follow-ups\/([^/]+)$/); const followUpAction = pathname.match(/^\/api\/follow-ups\/([^/]+)\/(reschedule|complete|missed|cancel|notes|activity|task-centre)$/);
    if (followUp || followUpAction) { if (!user) return unauthenticated(res); if (!canAccessScreen(user, 'follow-ups')) return deny(res); const identifier = (followUp || followUpAction)[1]; const item = await repository.getFollowUp(workspaceId, identifier); if (!item) return json(res, 404, { error: 'Follow-up not found' }); if (followUp && req.method === 'DELETE') { if (!role(user, ['super_admin'], res)) return true; const deleted = await repository.deleteFollowUp(workspaceId, item.id, user); return deleted ? json(res, 200, { deleted: true, id: deleted.id }) : json(res, 404, { error: 'Follow-up not found' }); } if (!canView(user, item)) return deny(res, 'Access denied - follow-up is outside your ownership scope'); if (followUp && req.method === 'GET') { const [activity, notes, timeline, followUps, leadSourceContext] = await Promise.all([repository.listFollowUpActivities(workspaceId, item.id), item.customer_id ? repository.listCustomerNotes(workspaceId, item.customer_id) : Promise.resolve([]), item.customer_id ? repository.listCustomerActivities(workspaceId, item.customer_id) : Promise.resolve([]), item.customer_id && repository.listCustomerFollowUpHistory ? repository.listCustomerFollowUpHistory(workspaceId, item.customer_id, user) : Promise.resolve([]), typeof repository.getFollowUpLeadSourceContext === 'function' ? repository.getFollowUpLeadSourceContext(workspaceId, item, user) : Promise.resolve(null)]); return json(res, 200, { data: followUpView(item), activity, notes, timeline, followUps: followUps.map(followUpView), lead_source_context: leadSourceContext }); } if (followUp && req.method === 'PATCH') { const body = await readBody(req); if (body.due_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.due_time))) return json(res,422,{error:'Choose a valid time.'}); if (body.due_date !== undefined && !validateIsoDate(body.due_date)) return json(res, 422, { error: 'Due date must use YYYY-MM-DD.' }); return json(res, 200, { data: followUpView(await repository.updateFollowUp(workspaceId, item.id, user, body)) }); } const action = followUpAction[2]; if (action === 'activity' && req.method === 'GET') return json(res, 200, { data: await repository.listFollowUpActivities(workspaceId, item.id) }); const body = await readBody(req); if (action === 'task-centre' && req.method === 'PATCH') {
      try {
        const suppliedKey = req.headers?.['idempotency-key'] || body.idempotency_key || '';
        const idempotencyKey = normalizeFollowUpIdempotencyKey(suppliedKey || legacyFollowUpIdempotencyKey(item.id, body));
        const rawIfMatch = String(req.headers?.['if-match'] || body.expected_updated_at || item.updated_at || '').trim();
        const expectedUpdatedAt = rawIfMatch.replace(/^W\//i, '').replace(/^"|"$/g, '');
        const updated = await repository.saveFollowUpTaskCentre(workspaceId, item.id, user, body, { idempotencyKey, expectedUpdatedAt });
        return updated ? json(res, 200, { data: followUpView(updated), meta: { idempotentReplay: Boolean(updated.idempotent_replay), commandId: updated.command_id || null } }) : json(res, 404, { error: 'Follow-up not found' });
      } catch (error) {
        const failure = classifyFollowUpError(error);
        if (failure.retryable) res.setHeader?.('Retry-After', '2');
        return json(res, failure.status, failure.toResponse());
      }
    } if (action === 'notes' && req.method === 'POST') {
      const note=safeText(body.note,2000); if(!note)return json(res,400,{error:'Note is required'});
      try { notePlan(body); } catch(error) { return json(res,422,{error:error.message}); }
      if ((body.customer_contacted === true || body.customer_contacted === 'true') && ['Completed','Cancelled'].includes(item.lifecycle_status || item.status)) return json(res,422,{error:'This follow-up is closed.'});
      return json(res,201,{data:followUpView(await repository.addFollowUpNote(workspaceId,item.id,user,note,body))});
    } if (action === 'reschedule' && req.method === 'PATCH') { if (!validateIsoDate(body.due_date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.due_time))) return json(res,422,{error:'Choose a valid date and time.'}); try { validateFollowUpSchedule(body.due_date, body.due_time); } catch (error) { return json(res, 422, { error: error.message }); } return json(res, 200, { data: followUpView(await repository.updateFollowUp(workspaceId, item.id, user, { due_date: body.due_date, due_time: body.due_time, reason: safeText(body.reason,500) })) }); } const statusMap = { complete: 'Completed', missed: 'Missed', cancel: 'Cancelled' }; if (req.method === 'PATCH' && statusMap[action]) return json(res, 200, { data: followUpView(await repository.transitionFollowUp(workspaceId, item.id, user, statusMap[action], body)) }); return json(res, 405, { error: 'Method not allowed' }); }

    if (pathname === '/api/mobile/push-tokens' && (req.method === 'POST' || req.method === 'DELETE')) {
      if (!user) return unauthenticated(res);
      const body = await readBody(req);
      if (req.method === 'POST') {
        const token = String(body.token || '').trim();
        if (!token || token.length > 512) return json(res, 422, { error: 'A valid mobile push token is required.' });
        const device = await repository.registerMobilePushToken(workspaceId, user.id, body);
        return device ? json(res, 200, { data: device }) : json(res, 422, { error: 'The mobile push token could not be registered.' });
      }
      await repository.removeMobilePushToken(workspaceId, user.id, body.token);
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && pathname === '/api/web-push/public-key') return json(res, 200, { publicKey: webPushPublicKey || null });
    if (pathname === '/api/web-push/subscription' && (req.method === 'POST' || req.method === 'DELETE')) {
      if (!user) return unauthenticated(res);
      const body = await readBody(req);
      const subscription = body.subscription || body;
      if (req.method === 'POST') {
        if (!validSubscription(subscription)) return json(res, 422, { error: 'A valid browser push subscription is required.' });
        const saved = await repository.registerWebPushSubscription(workspaceId, user.id, { subscription, user_agent: req.headers['user-agent'] });
        return saved ? json(res, 200, { data: saved }) : json(res, 422, { error: 'The browser push subscription could not be saved.' });
      }
      await repository.removeWebPushSubscription(workspaceId, user.id, subscription.endpoint);
      return json(res, 200, { ok: true });
    }
    if (req.method === 'GET' && pathname === '/api/notifications') { if (!user) return unauthenticated(res); const data = await repository.listNotifications(workspaceId, user.id); return json(res, 200, { data: data.map(notificationView), unread: data.filter(item => !item.is_read).length }); }
    const notification = pathname.match(/^\/api\/notifications\/([^/]+)\/read$/); if (notification && req.method === 'PATCH') { if (!user) return unauthenticated(res); if (await repository.markNotificationRead(workspaceId, user.id, notification[1]) !== true) return json(res, 404, { error: 'Notification not found.' }); return json(res, 200, { ok: true }); }
    if (req.method === 'PATCH' && pathname === '/api/notifications/read-all') { if (!user) return unauthenticated(res); await repository.markAllNotificationsRead(workspaceId, user.id); return json(res, 200, { ok: true }); }

    if (req.method === 'GET' && pathname === '/api/account/login-activity') { if (!user) return unauthenticated(res); const data = await repository.loginActivity(workspaceId, user.id); return json(res, 200, { data, timezone: crmTimezone }); }
    if (req.method === 'POST' && pathname === '/api/account/change-password') {
      if (!user) return unauthenticated(res);
      const body = await readBody(req); const current = String(body.currentPassword || body.current_password || ''); const next = String(body.newPassword || body.new_password || ''); const confirm = String(body.confirmPassword || body.confirm_password || '');
      if (passwordHash(current) !== user.password_hash) return json(res, 400, { error: 'Current password is incorrect.' });
      if (!passwordPolicySatisfied(next)) return json(res, 400, { error: 'Password does not meet the configured password policy.' });
      if (next !== confirm) return json(res, 400, { error: 'Passwords do not match.' });
      if (next === current) return json(res, 400, { error: 'New password must be different from current password.' });
      const updated = await repository.changePassword(workspaceId, user.id, passwordHash(next));
      return json(res, 200, { success: true, message: 'Password changed successfully.', mustChangePassword: false, user: userManagementView(updated, updated) });
    }
    if (req.method === 'POST' && pathname === '/api/account/force-change-password') { if (!user) return unauthenticated(res); const updated=await repository.updateUser(workspaceId,user.id,{must_change_password:true}); return json(res,200,{success:true,mustChangePassword:true,user:userManagementView(user,updated||user)}); }

    if ((req.method === 'GET' || req.method === 'PATCH') && (pathname === '/api/account/me/profile' || pathname === '/api/account/me')) {
      if (!user) return unauthenticated(res);
      if (req.method === 'PATCH') {
        const body = await readBody(req); const fullName = body.fullName ?? body.full_name; const patch = {};
        if (fullName !== undefined) patch.full_name = safeText(fullName, 120);
        if (body.phone !== undefined) { if (!validatePhone(String(body.phone || ''))) return json(res, 422, { error: 'Enter a valid phone number.' }); patch.phone = String(body.phone || '').trim(); }
        if (!patch.full_name && fullName !== undefined) return json(res, 422, { error: 'Full name is required.' });
        user = await repository.updateUser(workspaceId, user.id, patch);
      }
      return json(res, 200, { user: userManagementView(user, user), timezone: crmTimezone });
    }

    if (pathname === '/api/goals/people' && req.method === 'GET') {
      if (!user) return unauthenticated(res);
      if (!canAccessScreen(user, 'goals') || !canManageOperationalData(user)) return deny(res);
      const people = await repository.listUsers(workspaceId, companyScopeUser(user));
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
    if (managedRead && req.method === 'GET') {
      if (!role(user, ['super_admin', 'sales_manager'], res)) return true;
      const target = await repository.findUser(workspaceId, managedRead[2]);
      if (!target) return json(res, 404, { error: 'User not found' });
      if (isSalesManagerScopeRole(user.role) && (!user.team_id || target.team_id !== user.team_id || target.role !== 'sales_agent')) return deny(res, 'Managers can only view sales agents in their own team.');
      const tab = managedRead[3];
      if (tab === 'leads') return json(res, 200, { data: (await repository.listLeads({ workspaceId, user: { role: 'super_admin' } })).filter(item => item.assigned_agent_id === target.id).map(leadView) });
      if (tab === 'follow-ups') return json(res, 200, { data: (await repository.listFollowUps({ workspaceId, user: { role: 'super_admin' }, notify: false })).filter(item => item.assigned_agent_id === target.id).map(followUpView) });
      if (tab === 'customers') return json(res, 200, { data: (await repository.listCustomers({ workspaceId, user: { role: 'super_admin' } })).filter(item => item.assigned_agent_id === target.id).map(customerView) });
      const activity = await repository.userActivity(workspaceId, target.id);
      if (tab === 'activity') return json(res, 200, { data: activity });
      if (tab === 'audit-log') return json(res, 200, { data: activity, auditLogs: activity });
      const management = userManagementView(user, target);
      const auditLogs = activity.map(item => ({ ...item, createdAt: item.created_at, actorUserId: item.actor_user_id || null, actorName: item.actor_name || 'Aureum workspace', action: item.action || item.activity_type, description: item.description || item.action || item.activity_type }));
      if (managedRead[1] === 'agents') {
        const row = (await repository.reportRows(workspaceId, user)).find(item => item.agentId === target.id) || {};
        return json(res, 200, { user: management, data: { ...publicUser(target), ...row, full_name: target.full_name, team: target.team_id || 'Unassigned', status: target.status } });
      }
      return json(res, 200, { user: management, auditLogs, data: management });
    }
    const screenAccessRoute = pathname.match(/^\/api\/users\/([^/]+)\/screen-access$/);
    if (screenAccessRoute && req.method === 'PATCH') {
      if (!role(user, ['super_admin'], res)) return true;
      const target = await repository.findUser(workspaceId, screenAccessRoute[1]);
      if (!target) return json(res, 404, { error: 'User not found.' });
      if (target.role === 'super_admin') return json(res, 422, { error: 'Super Admin access is always enabled and cannot be changed here.' });
      const body = await readBody(req);
      const requestedScreenAccess = normalizeScreenAccess(body.screenAccess ?? body.screen_access);
      if (String(target.role || '').toLowerCase() !== 'hr' && requestedScreenAccess?.some(screen => HR_ACCESS_CONTROLLED_SCREENS.includes(screen))) {
        return json(res, 422, { error: 'HR Portal access can only be assigned to HR users.' });
      }
      const screenAccess = normalizeScreenAccessForRole(requestedScreenAccess, target.role);
      if (!screenAccess?.length) return json(res, 422, { error: 'Choose at least one screen before saving access.' });
      const updated = await repository.setUserScreenAccess(workspaceId, user, target.id, screenAccess);
      return updated ? json(res, 200, { user: userManagementView(user, updated), data: userManagementView(user, updated) }) : json(res, 404, { error: 'User not found.' });
    }
    if (req.method === 'POST' && (pathname === '/api/users' || pathname === '/api/agents')) {
      if (!role(user, ['super_admin', 'sales_manager'], res)) return true;
      const body = await readBody(req);
      if (body.screen_access !== undefined || body.screenAccess !== undefined) return json(res, 422, { error: 'Configure screen access separately through Access Control.' });
      const roleKey = body.role || 'sales_agent';
      const fullName = safeText(body.fullName || body.full_name, 120);
      const email = safeText(body.email || deriveAureumEmail(fullName), 160).toLowerCase();
      const phone = safeText(body.phone, 32);
      const temporaryPassword = String(body.temporaryPassword || body.password || `Aureum${crypto.randomBytes(4).toString('hex').toUpperCase()}!9`);
      const status = String(body.status || 'pending').toLowerCase().replace(/\s+/g, '_');
      const managerScoped = isSalesManagerScopeRole(user.role);
      const explicitTeamIds = [body.teamId, body.team_id].filter(value => value !== undefined && value !== null && String(value).trim());
      if (managerScoped && (!user.team_id || roleKey !== 'sales_agent')) return deny(res, 'Managers can only create sales agents in their own team.');
      if (managerScoped && explicitTeamIds.some(teamId => String(teamId) !== String(user.team_id))) return deny(res, 'Managers can only create sales agents in their own team.');
      const teamId = managerScoped ? user.team_id : (body.teamId || body.team_id || null);
      if (!fullName || !validateEmail(email) || !['sales_agent', 'sales_manager', 'hr', 'project_manager'].includes(roleKey)) return json(res, 400, { error: 'Name and a valid email are required' });
      if (phone && !validatePhone(phone)) return json(res, 422, { error: 'Enter a valid phone number.' });
      if (!passwordPolicySatisfied(temporaryPassword)) return json(res, 422, { error: 'Temporary password does not meet the password policy.' });
      try {
        const created = await repository.createUser(workspaceId, user, { ...body, full_name: fullName, email, phone, team_id: teamId, role: roleKey, password_hash: passwordHash(temporaryPassword), status: ['active', 'inactive', 'pending', 'suspended'].includes(status) ? status : 'pending', must_change_password: body.requirePasswordChangeOnFirstLogin !== false });
        return json(res, 201, { user: userManagementView(user, created), data: created, email: { success: false, status: 'draft', message: 'Email delivery is not configured; connect an email provider before sending access credentials.' } });
      } catch (error) {
        if (error.code === '23505') return json(res, 409, { error: 'Email already exists' });
        throw error;
      }
    }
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
    if (managedUser && req.method === 'PATCH' && ['users', 'agents'].includes(managedUser[1])) {
      if (!role(user, ['super_admin', 'sales_manager'], res)) return true;
      const target = await repository.findUser(workspaceId, managedUser[2]);
      if (!target) return json(res, 404, { error: 'User not found' });
      const managerScoped = isSalesManagerScopeRole(user.role);
      if (managerScoped && (!user.team_id || target.team_id !== user.team_id || target.role !== 'sales_agent')) return deny(res, 'Managers can only edit sales agents in their own team.');
      if (managedUser[3] === 'status' && target.id === user.id) return deny(res, 'You cannot change your own account status.');
      const body = await readBody(req);
      if (body.screen_access !== undefined || body.screenAccess !== undefined) return json(res, 422, { error: 'Configure screen access separately through Access Control.' });
      const explicitTeamIds = [body.teamId, body.team_id].filter(value => value !== undefined && value !== null && String(value).trim());
      if (managerScoped && body.role !== undefined && body.role !== 'sales_agent') return deny(res, 'Managers cannot change a sales agent to another role.');
      if (managerScoped && explicitTeamIds.some(teamId => String(teamId) !== String(user.team_id))) return deny(res, 'Managers cannot move sales agents outside their own team.');
      const patch = { ...body };
      if (body.fullName !== undefined) patch.full_name = body.fullName;
      if (body.teamId !== undefined) patch.team_id = body.teamId;
      if (body.password) patch.password_hash = passwordHash(body.password);
      if (body.status !== undefined) patch.status = String(body.status).toLowerCase().replace(/\s+/g, '_');
      if (managerScoped) { patch.role = 'sales_agent'; patch.team_id = user.team_id; }
      delete patch.fullName;
      delete patch.teamId;
      const updated = await repository.updateUser(workspaceId, managedUser[2], patch, user);
      return updated ? json(res, 200, { user: userManagementView(user, updated), data: updated }) : json(res, 404, { error: 'User not found' });
    }

    const pref = pathname.match(/^\/api\/account\/preferences\/(notifications|appearance|display)$/); if (pref && (req.method === 'GET' || req.method === 'PATCH')) { if (!user) return unauthenticated(res); const key=pref[1]; if(req.method==='PATCH'){const body=await readBody(req);if(key==='appearance'&&body.theme&&!['light','dark','system'].includes(body.theme))return json(res,422,{error:'Unsupported appearance theme.'});if(key==='display'&&body.date_format&&!['DD MMM YYYY','MMM DD, YYYY','YYYY-MM-DD'].includes(body.date_format))return json(res,422,{error:'Unsupported date format.'});if(key==='display'&&body.time_format&&!['12-hour','24-hour'].includes(body.time_format))return json(res,422,{error:'Unsupported time format.'});const current=await repository.accountPreferences(workspaceId,user.id);await repository.updateAccountPreferences(workspaceId,user.id,key,{...(current[key]||{}),...body});}const current=await repository.accountPreferences(workspaceId,user.id);return json(res,200,{data:{...(current[key]||{}),...(key==='display'?{timezone:crmTimezone}:{})}}); }

    if (req.method === 'GET' && pathname === '/api/search') { if (!user) return unauthenticated(res); const query=String(url.searchParams.get('q')||'').trim(); if(query.length<2)return json(res,200,{data:{leads:[],customers:[],followUps:[]}}); return json(res,200,{data:searchView(await repository.search(workspaceId,user,query))}); }
    if (req.method === 'GET' && pathname === '/api/activity-logs') { if (!user) return unauthenticated(res); return json(res,200,{data:await repository.auditEvents(workspaceId)}); }

    if (req.method === 'GET' && pathname === '/api/dashboard/initial') {
      if (!user) return unauthenticated(res);
      const params = Object.fromEntries(url.searchParams.entries());
      const report = await reportData(user, params, { dashboard: true });
      const reportUser = user;
      const recentAgentId = String(url.searchParams.get('assignedAgentId') || '');
      const recent = await repository.listLeads({ workspaceId, user: reportUser, agentId: recentAgentId || undefined, pagination: { page: 1, pageSize: 8, offset: 0 }, includeMeta: false });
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
     if (req.method === 'GET' && dashboardRoutes.has(pathname)) { if (!user) return unauthenticated(res); if (pathname === '/api/dashboard/agent-performance' && !role(user, ['super_admin', 'sales_manager', 'project_manager'], res)) return true; const params=Object.fromEntries(url.searchParams.entries()); const report=await reportData(user,params,{dashboard:pathname==='/api/dashboard/summary'}); const key=pathname.split('/').pop(); const selectedAgentId = String(url.searchParams.get('assignedAgentId') || ''); const data=key==='summary'?report.summary:key==='lead-inflow'?report.leadInflow:key==='lead-sources'?report.charts.leadSourcePerformance.map(item=>({ name:item.label, source:item.label, value:item.value, count:item.value, percentage:report.leadReport.totalLeads ? Number((item.value / report.leadReport.totalLeads * 100).toFixed(1)) : 0 })):key==='follow-up-performance'?report.charts.followUpStatusPerformance.map(item=>({ name:item.label, status:item.label, value:item.value, count:item.value })):key==='conversion-overview'?report.charts.conversionOverview:key==='recent-leads'?(await repository.listLeads({workspaceId,user})).filter(item => !selectedAgentId || item.assigned_agent_id === selectedAgentId).filter(item => { const range = String(url.searchParams.get('recentDateRange') || params.dateRange || 'all'); if (range === 'all') return true; return inDateRange(item.received_at || item.created_at || item.updated_at, dateBounds({ ...params, dateRange: range })); }).slice(0,10).map(leadView):key==='today-follow-ups'?report.followUps.map(followUpView):report.agentReports.filter(item => item.agentRole === 'Sales Executive'); return json(res,200,{scope:report.scope,data}); }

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
      const cardFilter = url.searchParams.get('cardFilter') || '';
      if (cardFilter && !['pending', 'sent', 'ready', 'duplicate'].includes(cardFilter)) return json(res, 400, { error: 'Invalid Meta Intake card filter.', code: 'INVALID_CARD_FILTER' });
      const metaFilters = { cardFilter, status: url.searchParams.get('status') || '', formId: url.searchParams.get('formId') || '', source: url.searchParams.get('source') || '', interest: url.searchParams.get('interest') || '', quality: url.searchParams.get('quality') || '', clientType: url.searchParams.get('clientType') || '', city: url.searchParams.get('city') || '', search: url.searchParams.get('q') || '', dateFrom: url.searchParams.get('dateFrom') || '', dateTo: url.searchParams.get('dateTo') || '' };
      if (req.method === 'GET' && pathname === '/api/meta/staging/version') return json(res, 200, { data: await repository.getMetaLeadStagingVersion(workspaceId, metaFilters) });
      if (req.method === 'GET' && pathname === '/api/meta/staging') {
        const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const pageSize = Math.min(100, Math.max(10, Number.parseInt(url.searchParams.get('pageSize') || '25', 10) || 25));
        const filters = { ...metaFilters, page, pageSize };
        const [data, summary] = await Promise.all([repository.listMetaLeadStaging(workspaceId, filters), repository.getMetaLeadStagingSummary(workspaceId, filters)]);
        const total = summary.matchingTotal ?? summary.total;
        return json(res, 200, { data, summary, meta: { total, page, pageSize, totalPages: Math.ceil(total / pageSize), version: summary.version } });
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
    if (req.method === 'GET' && pathname === '/api/reports/sales-activity') {
      if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res, 'reports')) return true;
      try {
        const data = await salesActivityReport(user, Object.fromEntries(url.searchParams.entries()));
        return json(res, 200, { data, meta: { apiVersion: '1', requestId: crypto.randomUUID(), source: 'source_query', isStale: false } });
      } catch (error) {
        if (error instanceof ReportFilterError) return json(res, 400, { error: { code: error.code, message: error.message, field: error.field, requestId: crypto.randomUUID() } });
        throw error;
      }
    }
    if (pathname === '/api/reports/coaching-actions') {
      if (req.method === 'GET') {
        if (!strictRole(user, ['super_admin', 'sales_manager', 'project_manager', 'sales_agent'], res)) return true;
        const data = await repository.listManagerCoachingActions(workspaceId, user, {
          agentId: url.searchParams.get('agentId') || '',
          status: url.searchParams.get('status') || ''
        });
        return json(res, 200, { data, timezone: crmTimezone });
      }
      if (req.method === 'POST') {
        if (!strictRole(user, ['super_admin', 'sales_manager', 'project_manager'], res)) return true;
        try {
          const input = normalizeCoachingAction(await readBody(req));
          const data = await repository.createManagerCoachingAction(workspaceId, user, input);
          return json(res, 201, { data });
        } catch (error) {
          if (error instanceof CoachingInputError) return json(res, 422, { error: { code: error.code, message: error.message, field: error.field } });
          if (/outside your permitted team|was not found|inactive/i.test(error.message || '')) return json(res, 422, { error: { code: 'COACHING_AGENT_INVALID', message: error.message } });
          throw error;
        }
      }
      return json(res, 405, { error: 'Method not allowed' });
    }
    const coachingAction = pathname.match(/^\/api\/reports\/coaching-actions\/([^/]+)$/);
    if (coachingAction && req.method === 'PATCH') {
      if (!strictRole(user, ['super_admin', 'sales_manager', 'project_manager', 'sales_agent'], res)) return true;
      const body = await readBody(req);
      try {
        let update;
        if (body.acknowledge === true) {
          const acknowledgement = safeText(body.acknowledgement || '', 1000);
          update = { acknowledge: true, acknowledgement };
        } else {
          if (!strictRole(user, ['super_admin', 'sales_manager', 'project_manager'], res)) return true;
          const status = transitionCoachingAction({ status: body.currentStatus || 'pending' }, body.status, user.role);
          update = { status };
        }
        const data = await repository.updateManagerCoachingAction(workspaceId, user, coachingAction[1], update);
        return data ? json(res, 200, { data }) : json(res, 404, { error: 'Coaching action not found in your permitted scope.' });
      } catch (error) {
        if (error instanceof CoachingInputError) return json(res, 422, { error: { code: error.code, message: error.message, field: error.field } });
        if (/Only the assigned agent|Only a manager/i.test(error.message || '')) return json(res, 403, { error: error.message });
        throw error;
      }
    }
    const reportAgent = pathname.match(/^\/api\/reports\/agents\/([^/]+)(?:\/(leads|follow-ups|customers|activity))?$/);
    if (req.method === 'GET' && reportAgent) { if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res, 'reports')) return true; const tab=reportAgent[2];if(user.role==='hr'&&['leads','customers','follow-ups','activity'].includes(tab))return deny(res,'HR reports provide aggregate activity only.');const detail=await reportAgentDetail(user,reportAgent[1],Object.fromEntries(url.searchParams.entries()));if(!detail)return json(res,404,{error:'Agent report not found in your permitted scope'});if(tab==='leads')return json(res,200,{data:detail.leads});if(tab==='follow-ups')return json(res,200,{data:detail.followUps});if(tab==='customers')return json(res,200,{data:detail.customers});if(tab==='activity')return json(res,200,{data:detail.activity});return json(res,200,{data:detail}); }
    if (req.method === 'GET' && ['/api/reports','/api/reports/summary','/api/reports/agents','/api/reports/leads','/api/reports/customers','/api/reports/follow-ups','/api/reports/conversion-overview'].includes(pathname)) { if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res, 'reports')) return true; const report=await reportData(user,Object.fromEntries(url.searchParams.entries())); if(pathname==='/api/reports/summary')return json(res,200,{scope:report.scope,data:report.summary,meta:report.meta}); if(pathname==='/api/reports/agents')return json(res,200,{data:report.agentReports,meta:report.meta}); if(pathname==='/api/reports/leads')return json(res,200,{data:report.leadReport}); if(pathname==='/api/reports/customers')return json(res,200,{data:report.customerReport}); if(pathname==='/api/reports/follow-ups')return json(res,200,{data:report.followUpReport}); if(pathname==='/api/reports/conversion-overview')return json(res,200,{data:report.charts.conversionOverview}); return json(res,200,{requestedBy:user.role,data:report}); }
    if (req.method === 'POST' && pathname === '/api/reports/export') {
      if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res, 'reports')) return true;
      const body = await readBody(req);
      if ([body?.reportSection, ...url.searchParams.getAll('reportSection')].some(section => typeof section === 'string' && section.trim().toLowerCase() === 'kpi')) {
        return json(res, 400, { error: { code: 'KPI_SNAPSHOT_REQUIRED', message: 'Use the dedicated KPI snapshot and /api/reports/kpi/export endpoint.' } });
      }
      try {
        const activityExport = body.reportSection === 'activity';
        const combinedInput = { ...Object.fromEntries(url.searchParams.entries()), ...body };
        const reportInput = activityExport
          ? Object.fromEntries(['dateRange', 'teamId', 'agentId', 'startDate', 'endDate'].filter(key => combinedInput[key] != null).map(key => [key, combinedInput[key]]))
          : combinedInput;
        const report = await salesActivityReport(user, reportInput);
        const csvCell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
        let csv;
        let fileName;
        if (activityExport) {
          const totals = (report.activity.byHour || []).reduce((sum, row) => ({ call: sum.call + Number(row.call || 0), meeting: sum.meeting + Number(row.meeting || 0), message: sum.message + Number(row.message || 0), visit: sum.visit + Number(row.visit || 0), followUps: sum.followUps + Number(row.followUps || 0), total: sum.total + Number(row.total || 0) }), { call: 0, meeting: 0, message: 0, visit: 0, followUps: 0, total: 0 });
          const hourLabel = hour => `${Number(hour) % 12 || 12} ${Number(hour) < 12 ? 'AM' : 'PM'}`;
          csv = [
            'Hour,Calls,Meetings,Messages,Visits,Follow-ups,Total',
            ...(report.activity.byHour || []).map(row => [hourLabel(row.hour), row.call || 0, row.meeting || 0, row.message || 0, row.visit || 0, row.followUps || 0, row.total || 0].map(csvCell).join(',')),
            ['Working-day total', totals.call, totals.meeting, totals.message, totals.visit, totals.followUps, totals.total].map(csvCell).join(',')
          ].join('\n');
          fileName = 'aureum-activity-report.csv';
        } else {
          csv = [
            'Agent,Assigned,Contacted,ART %,Overdue,Closed Won,Not Interested,Last Activity',
            ...report.agents.map(row => [row.agentName, row.assignedLeads, row.contactedLeads, row.responseSlaRatePercent == null ? 'N/A' : `${row.responseSlaRatePercent}%`, row.overdueFollowUps, row.closedWonCount, row.notInterestedCount, row.lastActivityAt || ''].map(csvCell).join(','))
          ].join('\n');
          fileName = 'aureum-kpi-report.csv';
        }
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${fileName}"`, 'X-Report-Snapshot-Id': report.snapshotId });
        res.end(csv);
        return true;
      } catch (error) {
        if (error instanceof ReportFilterError) return json(res, 400, { error: { code: error.code, message: error.message, field: error.field, requestId: crypto.randomUUID() } });
        throw error;
      }
    }
     if (req.method === 'GET' && /^\/api\/reports\/export\/(pdf|excel)$/.test(pathname)) { if (!role(user, ['super_admin', 'sales_manager', 'hr', 'project_manager'], res, 'reports')) return true; const report=await reportData(user); const csv=['Agent,Role,Assigned Leads,Follow-ups Completed,Overdue Follow-ups,Closed Deals,Conversion Rate',...report.agentReports.map(row=>[row.agentName,row.agentRole,row.assignedLeads,row.followUpsCompleted,row.overdueFollowUps,row.closedDeals,`${row.conversionRate}%`].join(','))].join('\n');res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="aureum-agent-report.csv"'});res.end(csv);return true; }

    if (pathname === '/api/settings/customer-statuses' && req.method === 'GET') { if (!user) return unauthenticated(res); return json(res, 200, { data: await repository.listLeadConfiguration(workspaceId, 'customer-statuses') }); }

    if ((pathname === '/api/settings' || pathname.startsWith('/api/settings/')) && !pathname.startsWith('/api/settings/webhooks')) {
      if (!role(user, ['super_admin'], res)) return true;
      const settings = await repository.workspaceSettings(workspaceId);
      if (req.method === 'GET' && pathname === '/api/settings') return json(res, 200, { requestedBy: user.role, data: { company: settings.company || {}, preferences: settings.preferences || {}, security: settings.security || {}, emailAccess: settings.email_access || {} } });
      const settingRoute = pathname.match(/^\/api\/settings\/(company|preferences|security|email-access)$/);
      if (settingRoute && req.method === 'GET') { const key=settingRoute[1].replace('-', '_'); return json(res,200,{data:settings[key]||{}}); }
      if (settingRoute && req.method === 'PATCH') { const body=await readBody(req); const key=settingRoute[1].replace('-', '_'); const merged={...(settings[key]||{}),...body}; await repository.updateWorkspaceSetting(workspaceId,key,merged); return json(res,200,{data:merged}); }
      if (pathname === '/api/settings/notifications' && req.method === 'GET') return json(res,200,{data:await repository.listNotificationSettings(workspaceId,user.id)});
      if (pathname === '/api/settings/notifications' && req.method === 'PATCH') { const body=await readBody(req); const updates=Array.isArray(body.notifications)?body.notifications:[body]; return json(res,200,{data:await repository.updateNotificationSettings(workspaceId,user.id,updates)}); }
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

