const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const { createPostgresSql } = require('./db/sql-client');
const { databaseContext, positiveInteger, createDatabaseFetch, isDatabaseUnavailable, clientAddress, hashKey, createMemoryRateStore, createNeonRateStore, ratePolicy } = require('./request-protection');
const { canViewOwnedRecord, validateEmail, validatePhone, validateIsoDate, safeText, effectiveScreenAccess, hasCustomScreenAccess, hasCompanyDataAccess, isSalesManagerScopeRole, canAccessScreen, canAccessOperationalRequest, normalizeScreenAccess, normalizeScreenAccessForRole, HR_ACCESS_CONTROLLED_SCREENS } = require('./security-utils');
const { syncCrmSnapshot } = require('./db/neon-state-sync');
const { createNeonRepository } = require('./db/neon-repository');
const { createRelationalApi } = require('./db/relational-api');
const { createHrApi, createMemoryHrStore, createSqlHrStore, isIclockPath } = require('./hr-attendance');
const { spreadsheetToCsv, spreadsheetToRows } = require('./spreadsheet-parser');
const followUpDates = require('../frontend/features/follow-ups/utils/followup-overdue-utils');
const { followUpDateBucket } = require('./followup-date-buckets');
const { normalizeFollowUpSearch, matchesFollowUpSearch } = require('./followup-search');
const { leadOriginRecord } = require('./lead-origin');
const { readLeadStatusTag, matchesLeadStatusTag } = require('./lead-status-tag-filter');
const { isWorkActivity, stripNewTags, projectNewLead, normalizeWorkText, hasContactEvidence } = require('./lead-new-lifecycle');
const { readLeadListFilters, leadSourceOptions, validSocietySourceKey, leadSocietySourceOptions } = require('./lead-list-filters');
const { TAGS: MEMORY_SOCIETY_CATALOG } = require('./society-source-rules');
const { leadCityDisplay, cityOptions: leadCityOptions, cityFilter: leadCityFilter, matchesLeadCity } = require('./lead-city-filter');
const { readTaskTypeFilters, readWorkflowStatusFilter, readRecordedTaskFilters, recordedTaskFilterTuple, matchesRecordedTaskFilters, recordedTaskFacets, WORKFLOW_STATUS_LABELS, workflowStatusForFollowUp, readRecentTaskFilters, recentRecordedLeadTask, recentRecordedFollowUpTask, nextPendingType, legacyTaskGroups } = require('./followup-filter-types');
const { activeFollowUpStatus, notePlan, validateFollowUpSchedule, displayStatus, uniqueFollowUps, isCompletedFollowUp, activitySummary } = require('./followup-workflow');
const { createMemoryFollowUpWorkflow } = require('./memory-followup-workflow');
const { TASK_METADATA_KEYS, NEXT_TASK_METADATA_KEYS, canonicalTaskType, canonicalTemperature, taskContext, taskCentreContext, assertManagerRemarksAccess, metadataForTask, replaceTaskMetadata } = require('./followup-task-contract');
const { FollowUpDomainError, createFollowUpDomainError, classifyFollowUpError, hashFollowUpCommandRequest, legacyFollowUpIdempotencyKey, normalizeFollowUpIdempotencyKey } = require('./followup-command-reliability');
const messageFormat = require('../frontend/shared/followup-message-format');
const { customerCreationPlan } = require('./customer-creation');
const statusTags = require('../frontend/shared/crm-status-tags');
const { createMemoryTaskRepository } = require('./memory-task-repository');
const { clientTypeForPhone, normalizePhoneEntries } = require('./phone-quality');
const contactGeo = require('../frontend/shared/contact-geo');
const { CoachingInputError, effectiveCoachingStatus, normalizeCoachingAction, transitionCoachingAction } = require('./manager-coaching');
const { deriveAureumEmail } = require('./user-email');
const { parsePagination, paginationMeta, PaginationValidationError } = require('./pagination');
const { sendExpoPushMessages } = require('./push-notifications');
const { publicKey: webPushPublicKey, validSubscription, sendWebPushMessages } = require('./web-push-notifications');
const appReleaseStorage = require('./app-release-storage');
const followUpEvidenceStorage = require('./followup-evidence-storage');
const {
  ReportFilterError,
  activityMetrics,
  hourlyActivity,
  reportDateBounds: salesReportDateBounds,
  snapshotIdentity,
  sortAgentRows,
  workingActivitySnapshot,
  validateReportFilters
} = require('./report-domain');

const PORT = Number(process.env.PORT || 4173);
const ROOT = path.resolve(__dirname, '..');
const API_DEADLINE_MS = positiveInteger(process.env.AUREUM_API_DEADLINE_MS, 18000, 55000);
const DATABASE_TIMEOUT_MS = Math.min(API_DEADLINE_MS, positiveInteger(process.env.AUREUM_DATABASE_TIMEOUT_MS, 10000, 30000));
const FOLLOWUP_EVIDENCE_UPLOAD_DEADLINE_MS = positiveInteger(process.env.AUREUM_FOLLOWUP_EVIDENCE_UPLOAD_DEADLINE_MS, 130000, 300000);
const DATABASE_URL = String(process.env.DATABASE_URL || '').trim();
const NODE_ENV = String(process.env.NODE_ENV || 'development').trim().toLowerCase();
const IS_VERCEL_PREVIEW = String(process.env.VERCEL_ENV || '').trim().toLowerCase() === 'preview';
const IS_PRODUCTION_RUNTIME = NODE_ENV === 'production' && !IS_VERCEL_PREVIEW;
const DATABASE_DRIVER = String(process.env.AUREUM_DATABASE_DRIVER || (NODE_ENV === 'production' ? 'postgres' : 'neon')).trim().toLowerCase();
const USING_NEON = DATABASE_DRIVER === 'neon';
let neon;
let neonConfig;
let databaseConnectionError;
if (!['postgres', 'neon'].includes(DATABASE_DRIVER)) databaseConnectionError = new Error(`Unsupported AUREUM_DATABASE_DRIVER: ${DATABASE_DRIVER || '(empty)'}. Use postgres or neon.`);
if (IS_PRODUCTION_RUNTIME && DATABASE_DRIVER !== 'postgres') databaseConnectionError = new Error('Production requires AUREUM_DATABASE_DRIVER=postgres. Neon is development-only.');
if ((IS_PRODUCTION_RUNTIME || IS_VERCEL_PREVIEW) && !DATABASE_URL) databaseConnectionError = new Error('A deployed runtime requires DATABASE_URL for its configured PostgreSQL service.');
if (IS_PRODUCTION_RUNTIME && DATABASE_URL) {
  try {
    const databaseHost = new URL(DATABASE_URL).hostname.toLowerCase();
    if (databaseHost === 'neon.tech' || databaseHost.endsWith('.neon.tech')) databaseConnectionError = new Error('Production DATABASE_URL must point to the VPS PostgreSQL service, not Neon.');
  } catch {
    // The PostgreSQL client reports malformed connection strings during readiness.
  }
}
if (USING_NEON && !databaseConnectionError) {
  ({ neon, neonConfig } = require('@neondatabase/serverless'));
  if (DATABASE_URL && neonConfig) neonConfig.fetchFunction = createDatabaseFetch(neonConfig.fetchFunction || globalThis.fetch, DATABASE_TIMEOUT_MS);
}
const NEON_SQL = (() => {
  try {
    if (databaseConnectionError) return null;
    if (!DATABASE_URL) return null;
    return USING_NEON ? neon(DATABASE_URL) : createPostgresSql(DATABASE_URL, { workload: 'crm-oltp' });
  } catch (error) {
    databaseConnectionError = error;
    return null;
  }
})();
const NEON_REPOSITORY = NEON_SQL ? createNeonRepository(NEON_SQL) : null;
const LOCAL_REQUEST_BUDGETS = createMemoryRateStore();
const REQUEST_BUDGETS = NEON_SQL ? createNeonRateStore(NEON_SQL, { onCleanupError: error => console.error('CRM rate-limit cleanup failed:', error.code || error.name) }) : createMemoryRateStore();
const RATE_LIMITS = Object.fromEntries(['login', 'read', 'write', 'bulk', 'webhook'].map(name => [name, positiveInteger(process.env[`AUREUM_RATE_${name.toUpperCase()}_PER_MINUTE`], { login: 30, read: 300, write: 60, bulk: 10, webhook: 120 }[name], 100000)]));
const MAX_ACTIVE_API_REQUESTS = positiveInteger(process.env.AUREUM_MAX_ACTIVE_REQUESTS, 40, 1000);
let activeApiRequests = 0;
let NEON_WORKSPACE_ID = null;
let RELATIONAL_API = null;
let HR_API = null;
let MEMORY_HR_API = null;
function memoryCrmUserDirectory() {
  return users.map(user => ({
    id: user.id,
    full_name: user.full_name,
    role: user.role,
    team_name: userTeamName(user.team_id),
    status: user.status
  }));
}
function getMemoryHrApi() {
  if (!MEMORY_HR_API) {
    MEMORY_HR_API = createHrApi({
      store: createMemoryHrStore({ seedDemo: true }),
      json,
      readBody,
      sendText,
      listCrmUsers: async () => memoryCrmUserDirectory()
    });
  }
  return MEMORY_HR_API;
}
const NEON_STATE_ID = 'default';
const NEON_WORKSPACE_LEGACY_ID = String(process.env.AUREUM_WORKSPACE_ID || 'workspace_default').trim();
// Local development can run as a single API process with a small atomic JSON
// store. Test servers use random ports and remain in-memory; production always
// requires the configured relational database.
const RUNNING_LOCAL_SERVER = require.main === module;
const PERSISTENCE_ENABLED = NODE_ENV !== 'test' && NODE_ENV !== 'production' && (process.env.AUREUM_PERSISTENCE === '1' || (RUNNING_LOCAL_SERVER && PORT === 4173));
const PERSISTENCE_FILE = process.env.AUREUM_PERSISTENCE_FILE || path.join(ROOT, 'backend', '.data', 'crm-persistence.json');
const SESSION_TTL = 8 * 60 * 60 * 1000;
const LOGIN_MAX_FAILED_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
const SESSION_SECRET = String(process.env.AUREUM_SESSION_SECRET || process.env.SESSION_SECRET || 'aureum-sales-crm-development-session-secret');
const DEFAULT_FRONTEND_ORIGINS = [
  'http://127.0.0.1:4173',
  'http://localhost:4173',
  'https://aureum-sales-crm.vercel.app',
  'https://aureum-sales-crm-frontend.vercel.app',
  'https://aureum-sales-crm-aureummallinfo-6133.vercel.app',
  'https://aureum-sales-crm-frontend-aureummallinfo-6133.vercel.app',
  'https://aureum-sales-crm-git-main-aureummallinfo-6133.vercel.app',
  'https://aureum-sales-crm-frontend-git-main-aureummallinfo-6133.vercel.app'
];
const ALLOWED_FRONTEND_ORIGINS = new Set([
  ...DEFAULT_FRONTEND_ORIGINS,
  ...String(process.env.AUREUM_FRONTEND_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)
]);
const loginAttempts = new Map();
const revokedSessions = new Map();
const tasks = [];
const goals = [];
const managerCoachingActions = [];
const webhookConnections = [];
const webhookLogs = [];
const failedWebhookLeads = [];

const rolePermissions = {
  super_admin: ['dashboard', 'leads', 'add-lead', 'customers', 'follow-ups', 'reports', 'goals', 'agents', 'users', 'my-account', 'change-password', 'settings'],
  sales_manager: ['dashboard', 'leads', 'add-lead', 'customers', 'follow-ups', 'reports', 'agents', 'users', 'my-account', 'change-password'],
  sales_agent: ['dashboard', 'my-leads', 'add-lead', 'customers', 'follow-ups', 'tasks', 'my-account', 'change-password'],
  hr: ['dashboard', 'follow-ups', 'tasks', 'reports', 'my-account', 'change-password'],
  // Project Managers use the same operational workspace as Sales Managers;
  // their identity remains distinct, but screens and team data scope match.
  project_manager: ['dashboard', 'leads', 'add-lead', 'customers', 'follow-ups', 'reports', 'agents', 'users', 'my-account', 'change-password']
};

const dashboardByRole = {
  super_admin: {
    scopeLabel: 'Company-wide overview',
    summary: { totalLeads: 1248, newLeads: 320, hotLeads: 86, followUpsDue: 42, overdueFollowUps: 14, activeCustomers: 684, closedDeals: 48, conversionRate: 18.5, bookingVolume: 'PKR 385M' },
    leadInflow: [58, 72, 45, 66, 80, 55, 65, 75, 84, 100, 72, 88],
    leadSources: [{ name: 'Website', value: 35 }, { name: 'WhatsApp', value: 28 }, { name: 'Facebook', value: 18 }, { name: 'Sales Partners', value: 12 }, { name: 'Walk-in', value: 7 }],
    followUpPerformance: [{ name: 'Completed', value: 184 }, { name: 'Pending', value: 56 }, { name: 'Rescheduled', value: 28 }, { name: 'Overdue', value: 14 }],
    conversionOverview: [{ name: 'New leads', value: 1248 }, { name: 'Contacted', value: 892 }, { name: 'Qualified', value: 540 }, { name: 'Follow-up', value: 320 }, { name: 'Negotiation', value: 146 }, { name: 'Booking', value: 96 }, { name: 'Closed won', value: 48 }],
    agentPerformance: [{ name: 'Ali Raza', initials: 'AR', assigned: 180, completed: 120, closed: 12, conversion: '22.2%' }, { name: 'Hamza Khan', initials: 'HK', assigned: 160, completed: 104, closed: 9, conversion: '18.0%' }, { name: 'Sara Ahmed', initials: 'SA', assigned: 145, completed: 96, closed: 8, conversion: '19.0%' }, { name: 'Ayesha Noor', initials: 'AN', assigned: 132, completed: 88, closed: 6, conversion: '15.0%' }],
    recentLeads: [{ name: 'Ahmed Khan', initials: 'AK', source: 'Website', interest: '1 Bed Apartment', agent: 'Ali Raza', status: 'Hot', created: 'Today' }, { name: 'Sara Malik', initials: 'SM', source: 'WhatsApp', interest: 'Commercial Shop', agent: 'Hamza Khan', status: 'New', created: 'Today' }, { name: 'Usman Ali', initials: 'UA', source: 'Partner', interest: 'Corporate Office', agent: 'Sara Ahmed', status: 'Follow-up', created: 'Yesterday' }, { name: 'Fatima Ahmed', initials: 'FA', source: 'Facebook', interest: '2 Bed Apartment', agent: 'Ayesha Noor', status: 'Visit', created: 'Yesterday' }],
    todayFollowUps: [{ time: '10:00 AM', customer: 'Ahmed Khan', type: 'Phone call', agent: 'Ali Raza', status: 'Pending' }, { time: '12:30 PM', customer: 'Sara Malik', type: 'WhatsApp', agent: 'Hamza Khan', status: 'Pending' }, { time: '03:00 PM', customer: 'Usman Ali', type: 'Plan review', agent: 'Sara Ahmed', status: 'Overdue' }, { time: '05:00 PM', customer: 'Fatima Ahmed', type: 'Confirmation', agent: 'Ayesha Noor', status: 'Completed' }]
  },
  sales_manager: {
    scopeLabel: 'Sales Team A · Team overview',
    summary: { totalLeads: 486, newLeads: 118, hotLeads: 34, followUpsDue: 19, overdueFollowUps: 6, activeCustomers: 242, closedDeals: 18, conversionRate: 16.8, bookingVolume: 'PKR 146M' },
    leadInflow: [34, 46, 40, 52, 48, 61, 55, 63, 70, 76, 64, 82],
    leadSources: [{ name: 'Website', value: 38 }, { name: 'WhatsApp', value: 31 }, { name: 'Partners', value: 17 }, { name: 'Walk-in', value: 9 }, { name: 'Referral', value: 5 }],
    followUpPerformance: [{ name: 'Completed', value: 92 }, { name: 'Pending', value: 28 }, { name: 'Rescheduled', value: 14 }, { name: 'Overdue', value: 6 }],
    conversionOverview: [{ name: 'New leads', value: 486 }, { name: 'Contacted', value: 354 }, { name: 'Qualified', value: 214 }, { name: 'Follow-up', value: 132 }, { name: 'Negotiation', value: 62 }, { name: 'Booking', value: 36 }, { name: 'Closed won', value: 18 }],
    agentPerformance: [{ name: 'Ali Raza', initials: 'AR', assigned: 180, completed: 120, closed: 12, conversion: '22.2%' }, { name: 'Hamza Khan', initials: 'HK', assigned: 160, completed: 104, closed: 9, conversion: '18.0%' }, { name: 'Sara Ahmed', initials: 'SA', assigned: 146, completed: 92, closed: 7, conversion: '17.1%' }],
    recentLeads: [{ name: 'Ahmed Khan', initials: 'AK', source: 'Website', interest: '1 Bed Apartment', agent: 'Ali Raza', status: 'Hot', created: 'Today' }, { name: 'Sara Malik', initials: 'SM', source: 'WhatsApp', interest: 'Commercial Shop', agent: 'Hamza Khan', status: 'New', created: 'Today' }, { name: 'Usman Ali', initials: 'UA', source: 'Partner', interest: 'Corporate Office', agent: 'Sara Ahmed', status: 'Follow-up', created: 'Yesterday' }],
    todayFollowUps: [{ time: '10:00 AM', customer: 'Ahmed Khan', type: 'Phone call', agent: 'Ali Raza', status: 'Pending' }, { time: '12:30 PM', customer: 'Sara Malik', type: 'WhatsApp', agent: 'Hamza Khan', status: 'Pending' }, { time: '03:00 PM', customer: 'Usman Ali', type: 'Plan review', agent: 'Sara Ahmed', status: 'Overdue' }]
  },
  sales_agent: {
    scopeLabel: 'My workspace · Personal overview',
    summary: { totalLeads: 42, newLeads: 8, hotLeads: 6, followUpsDue: 5, overdueFollowUps: 2, activeCustomers: 26, closedDeals: 3, conversionRate: 12.5, bookingVolume: 'PKR 18M' },
    leadInflow: [18, 22, 14, 26, 30, 28, 34, 31, 38, 42, 36, 46],
    leadSources: [{ name: 'Website', value: 42 }, { name: 'WhatsApp', value: 28 }, { name: 'Walk-in', value: 17 }, { name: 'Referral', value: 13 }],
    followUpPerformance: [{ name: 'Completed', value: 24 }, { name: 'Pending', value: 5 }, { name: 'Rescheduled', value: 3 }, { name: 'Overdue', value: 2 }],
    conversionOverview: [{ name: 'My leads', value: 42 }, { name: 'Contacted', value: 31 }, { name: 'Qualified', value: 18 }, { name: 'Follow-up', value: 12 }, { name: 'Negotiation', value: 7 }, { name: 'Booking', value: 5 }, { name: 'Closed won', value: 3 }],
    agentPerformance: null,
    recentLeads: [{ name: 'Ahmed Khan', initials: 'AK', source: 'Website', interest: '1 Bed Apartment', agent: 'Ali Raza', status: 'Hot', created: 'Today' }, { name: 'Zoya Tariq', initials: 'ZT', source: 'Walk-in', interest: 'Food Court Space', agent: 'Ali Raza', status: 'Contacted', created: 'Yesterday' }, { name: 'Hira Malik', initials: 'HM', source: 'Referral', interest: '2 Bed Apartment', agent: 'Ali Raza', status: 'Follow-up', created: 'Oct 06' }],
    todayFollowUps: [{ time: '10:00 AM', customer: 'Ahmed Khan', type: 'Phone call', agent: 'Ali Raza', status: 'Pending' }, { time: '03:00 PM', customer: 'Zoya Tariq', type: 'Plan review', agent: 'Ali Raza', status: 'Overdue' }, { time: '05:00 PM', customer: 'Hira Malik', type: 'WhatsApp', agent: 'Ali Raza', status: 'Completed' }]
  }
};
dashboardByRole.hr = { ...dashboardByRole.sales_agent, scopeLabel: 'People operations overview' };
dashboardByRole.project_manager = { ...dashboardByRole.sales_manager, scopeLabel: 'Sales team operations' };

function passwordHash(password, salt = 'aureum-local-demo') {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

const users = [
  { id: 'usr_001', full_name: 'Mian Waqas Ashraf', email: 'waqas@aureum.com', phone: '0300-0000001', password_hash: passwordHash('Waqas@123'), role: 'super_admin', team_id: null, status: 'active' },
  { id: 'usr_002', full_name: 'Dua Rana', email: 'dua@aureum.com', phone: '0300-0000002', password_hash: passwordHash('Rana@123'), role: 'sales_manager', team_id: 'team_a', status: 'active' },
  { id: 'usr_003', full_name: 'Adan Abdul Rehman', email: 'adan@aureum.com', phone: '0300-0000003', password_hash: passwordHash('Rehman@123'), role: 'sales_agent', team_id: 'team_a', status: 'active' },
  { id: 'usr_004', full_name: 'Saqib Ali Rao', email: 'saqib@aureum.com', phone: '0300-0000004', password_hash: passwordHash('Rao@1234'), role: 'sales_agent', team_id: 'team_a', status: 'active' },
  { id: 'usr_005', full_name: 'Haris Ali', email: 'haris@aureum.com', phone: '0300-0000005', password_hash: passwordHash('Ali@1234'), role: 'sales_agent', team_id: 'team_a', status: 'active' },
  { id: 'usr_006', full_name: 'Umaimah Ahsan', email: 'umaimah@aureum.com', phone: '0300-0000006', password_hash: passwordHash('Ahsan@123'), role: 'sales_agent', team_id: 'team_a', status: 'active' },
  { id: 'usr_007', full_name: 'Rimsha Khan', email: 'rimsha@aureum.com', phone: '0300-0000007', password_hash: passwordHash('Khan@123'), role: 'sales_agent', team_id: 'team_a', status: 'active' },
  { id: 'usr_008', full_name: 'Muhammad Saqlain', email: 'muhammad.saqlain@aureum.com', phone: '0300-0000008', password_hash: passwordHash('Saqlain@123'), role: 'sales_agent', team_id: 'team_a', status: 'active' }
];

const CRM_TIMEZONE = 'Asia/Karachi';
const USER_INVITE_STATUSES = ['Not Sent', 'Pending', 'Sent', 'Accepted', 'Expired', 'Failed'];
const USER_ACTIVITY_STATUSES = ['Online', 'Offline', 'Away'];
const USER_STATUS_LABELS = { active: 'Active', inactive: 'Inactive', pending: 'Pending', suspended: 'Suspended' };
const USER_ROLE_LABELS = { super_admin: 'Super Admin', sales_manager: 'Sales Manager', sales_agent: 'Sales Executive', hr: 'HR', project_manager: 'Project Manager' };
USER_ROLE_LABELS.sales_agent = 'Sales Executive';
const teams = [
  { id: 'team_a', name: 'Sales Team A', description: 'Primary Lahore sales desk', manager_id: 'usr_002' }
];
const userInvites = new Map();
const userAuditLogs = new Map();
users.forEach((user, index) => {
  const createdAt = user.created_at || '2026-10-01T08:00:00.000Z';
  user.created_at = createdAt;
  user.updated_at = user.updated_at || createdAt;
  user.invite_status = user.id === 'usr_006' ? 'Expired' : user.id === 'usr_008' ? 'Pending' : index === 1 ? 'Sent' : 'Accepted';
  user.activity_status = index < 3 ? 'Online' : index === 3 ? 'Away' : 'Offline';
  user.must_change_password = Boolean(user.must_change_password);
  user.has_temporary_password = Boolean(user.has_temporary_password);
  user.temporary_password_expires_at = user.temporary_password_expires_at || undefined;
  user.access_email_sent_at = user.access_email_sent_at || (user.invite_status === 'Sent' ? '2026-10-08T08:15:00.000Z' : undefined);
  user.invite_accepted_at = user.invite_status === 'Accepted' ? '2026-10-02T09:00:00.000Z' : undefined;
  user.last_login_at = user.last_login_at || (index < 5 ? '2026-10-09T07:30:00.000Z' : undefined);
  user.last_activity_at = user.last_activity_at || user.last_login_at || user.updated_at;
  user.created_by = user.created_by || 'usr_001';
  user.created_by_name = user.created_by_name || 'Waqas';
});

let leads = [
  { id: 'lead_001', full_name: 'Ahmed Khan', initials: 'AK', phone: '0321-4829100', whatsapp_number: '0321-4829100', email: 'ahmed@example.com', city: 'Lahore', area: 'Bahria Town', interested_in: '1 Bed Apartment', property_type: 'Apartment', budget: 'PKR 25M', preferred_location: 'Sector C', purpose: 'Investment', buying_timeline: 'Within 30 days', financing_required: false, lead_source: 'Website', status: 'Hot', priority: 'High', tags: ['High Intent', 'Apartment Buyer'], assigned_agent_id: 'usr_003', assigned_agent: 'Ali Raza', assigned_team_id: 'team_a', created_by: 'usr_002', last_contacted_at: 'Today', next_follow_up_at: 'Today · 4:00 PM', created_at: '2026-10-08', updated_at: '2026-10-08' },
  { id: 'lead_002', full_name: 'Sara Malik', initials: 'SM', phone: '0300-8458921', whatsapp_number: '0300-8458921', email: 'sara@example.com', city: 'Lahore', area: 'Gulberg', interested_in: 'Commercial Shop', property_type: 'Commercial', budget: 'PKR 35M', preferred_location: 'Mall Commercial Hub', purpose: 'Business', buying_timeline: '1–3 months', financing_required: false, lead_source: 'WhatsApp', status: 'New', priority: 'Medium', tags: ['Commercial Interest'], assigned_agent_id: 'usr_003', assigned_agent: 'Ali Raza', assigned_team_id: 'team_a', created_by: 'usr_002', last_contacted_at: 'Not contacted', next_follow_up_at: 'Tomorrow · 11:00 AM', created_at: '2026-10-08', updated_at: '2026-10-08' },
  { id: 'lead_003', full_name: 'Usman Ali', initials: 'UA', phone: '0333-7192834', whatsapp_number: '0333-7192834', email: 'usman@example.com', city: 'Islamabad', area: 'F-8', interested_in: 'Corporate Office', property_type: 'Commercial', budget: 'PKR 40M', preferred_location: 'Business District', purpose: 'Business', buying_timeline: '1–3 months', financing_required: true, lead_source: 'Sales Partner', status: 'Follow-up', priority: 'High', tags: ['High Budget', 'Follow-up Needed'], assigned_agent_id: 'usr_002', assigned_agent: 'Sales Manager', assigned_team_id: 'team_a', created_by: 'usr_002', last_contacted_at: 'Yesterday', next_follow_up_at: 'Oct 10 · 10:30 AM', created_at: '2026-10-07', updated_at: '2026-10-08' },
  { id: 'lead_004', full_name: 'Fatima Ahmed', initials: 'FA', phone: '0345-6291045', whatsapp_number: '0345-6291045', email: 'fatima@example.com', city: 'Lahore', area: 'DHA', interested_in: '2 Bed Apartment', property_type: 'Apartment', budget: 'PKR 32M', preferred_location: 'Sector C', purpose: 'End use', buying_timeline: 'Within 30 days', financing_required: false, lead_source: 'Facebook', status: 'Visit Scheduled', priority: 'VIP', tags: ['VIP', 'Family Buyer'], assigned_agent_id: 'usr_002', assigned_agent: 'Sales Manager', assigned_team_id: 'team_a', created_by: 'usr_002', last_contacted_at: 'Today', next_follow_up_at: 'Today · 6:00 PM', created_at: '2026-10-07', updated_at: '2026-10-08' },
  { id: 'lead_005', full_name: 'Bilal Hussain', initials: 'BH', phone: '0312-9012384', whatsapp_number: '0312-9012384', email: 'bilal@example.com', city: 'Faisalabad', area: 'Canal Road', interested_in: 'Hotel Room', property_type: 'Hospitality', budget: 'PKR 50M', preferred_location: 'Hospitality Wing', purpose: 'Investment', buying_timeline: 'Exploring', financing_required: false, lead_source: 'Website', status: 'Negotiation', priority: 'High', tags: ['Investor', 'High Budget'], assigned_agent_id: 'usr_002', assigned_agent: 'Sales Manager', assigned_team_id: 'team_a', created_by: 'usr_002', last_contacted_at: 'Yesterday', next_follow_up_at: 'Oct 09 · 2:00 PM', created_at: '2026-10-06', updated_at: '2026-10-08' },
  { id: 'lead_006', full_name: 'Zoya Tariq', initials: 'ZT', phone: '0322-1144789', whatsapp_number: '0322-1144789', email: 'zoya.t@example.com', city: 'Lahore', area: 'Model Town', interested_in: 'Food Court Space', property_type: 'Commercial', budget: 'PKR 28M', preferred_location: 'Food Court', purpose: 'Business', buying_timeline: '1–3 months', financing_required: false, lead_source: 'Walk-in', status: 'Contacted', priority: 'Medium', tags: ['Retail VIP'], assigned_agent_id: 'usr_003', assigned_agent: 'Ali Raza', assigned_team_id: 'team_a', created_by: 'usr_003', last_contacted_at: '2 days ago', next_follow_up_at: 'Oct 11 · 12:00 PM', created_at: '2026-10-05', updated_at: '2026-10-08' }
];
const leadActivities = new Map(leads.map(lead => [lead.id, [{ id: `${lead.id}_activity_1`, activity_type: 'Lead created', description: `Lead created from ${lead.lead_source}`, user_id: lead.created_by, created_at: lead.created_at }]]));

let customers = leads.slice(0, 5).map((lead, index) => ({
  id: `customer_${String(index + 1).padStart(3, '0')}`,
  lead_id: lead.id,
  full_name: lead.full_name,
  phone: lead.phone,
  whatsapp_number: lead.whatsapp_number,
  email: lead.email,
  city: lead.city,
  area: lead.area,
  preferred_contact_method: index % 2 ? 'WhatsApp' : 'Phone call',
  interested_in: lead.interested_in,
  property_type: lead.property_type,
  budget: lead.budget,
  preferred_location: lead.preferred_location,
  purpose: lead.purpose,
  buying_timeline: lead.buying_timeline,
  financing_required: lead.financing_required,
  customer_status: statusTags.normalize(lead.status),
  lead_source: lead.lead_source,
  priority: lead.priority,
  tags: lead.tags,
  assigned_agent_id: lead.assigned_agent_id,
  assigned_agent: lead.assigned_agent,
  assigned_team_id: lead.assigned_team_id,
  created_by: lead.created_by,
  last_contacted_at: lead.last_contacted_at,
  next_follow_up_at: lead.next_follow_up_at,
  created_at: lead.created_at,
  updated_at: lead.updated_at
}));
const customerActivities = new Map(customers.map(customer => [customer.id, [{ id: `${customer.id}_activity_1`, activity_type: 'Customer profile created', description: `Profile linked from ${customer.lead_id}`, user_id: customer.created_by, created_at: customer.created_at }]]));
const customerNotes = new Map(customers.map(customer => [customer.id, [{ id: `${customer.id}_note_1`, note: 'Initial inquiry captured and routed for a timely follow-up.', user_id: customer.assigned_agent_id, created_at: customer.created_at }]]));
const customerFollowUps = new Map(customers.map(customer => [customer.id, [{ id: `${customer.id}_followup_1`, type: 'Phone call', due_date: customer.next_follow_up_at, agent: customer.assigned_agent, status: customer.customer_status === 'Follow-up' ? 'Pending' : 'Completed', note: 'Review the latest payment plan and next steps.' }]]));

const followUpSeed = [
  { id: 'followup_001', customer_id: 'customer_001', lead_id: 'lead_001', follow_up_type: 'Phone call', due_date: '2026-10-08', due_time: '10:00', priority: 'High', status: 'Pending', notes: 'Discuss Floor 4 suite booking and payment plan.' },
  { id: 'followup_002', customer_id: 'customer_002', lead_id: 'lead_002', follow_up_type: 'WhatsApp', due_date: '2026-10-09', due_time: '12:30', priority: 'Medium', status: 'Pending', notes: 'Send the commercial payment schedule.' },
  { id: 'followup_003', customer_id: 'customer_003', lead_id: 'lead_003', follow_up_type: 'Payment Plan Follow-up', due_date: '2026-10-07', due_time: '15:00', priority: 'High', status: 'Overdue', notes: 'Confirm escrow installment milestone.' },
  { id: 'followup_004', customer_id: 'customer_004', lead_id: 'lead_004', follow_up_type: 'Site Visit Reminder', due_date: '2026-10-08', due_time: '17:00', priority: 'Medium', status: 'Completed', notes: 'On-site gallery booking confirmed.' },
  { id: 'followup_005', customer_id: 'customer_005', lead_id: 'lead_005', follow_up_type: 'Booking Follow-up', due_date: '2026-10-11', due_time: '11:00', priority: 'Low', status: 'Rescheduled', notes: 'Review hotel room investment documents.' }
];
let followUps = followUpSeed.map(item => {
  const customer = customers.find(entry => entry.id === item.customer_id);
  return { ...item, customer_name: customer?.full_name || 'Unknown customer', customer_phone: customer?.phone || '', assigned_agent_id: customer?.assigned_agent_id || null, assigned_agent: customer?.assigned_agent || 'Unassigned', assigned_team_id: customer?.assigned_team_id || null, lead_status: customer?.customer_status || 'Active', last_activity: customer?.last_contacted_at || 'Not contacted', created_by: customer?.created_by || customer?.assigned_agent_id || null, created_at: '2026-10-08T08:00:00.000Z', updated_at: '2026-10-08T08:00:00.000Z', reschedule_history: [] };
});
const followUpActivities = new Map(followUps.map(item => [item.id, [{ id: `${item.id}_activity_1`, activity_type: 'Follow-up scheduled', description: `${item.follow_up_type} scheduled for ${item.due_date} at ${item.due_time}`, user_id: item.assigned_agent_id, created_at: item.created_at }]]));
const followUpEvidence = new Map();
const followUpCommandReceipts = new Map();

function publicUser(user) {
  const { password_hash, screen_access, screenAccess, ...safe } = user;
  const presence = accountPreferences.get(user.id)?.presence_status || {};
  const presenceStatus = userActivityStatus(user);
  return { ...safe, screenAccess: effectiveScreenAccess(user), hasCustomScreenAccess: hasCustomScreenAccess(user), companyDataAccess: hasCompanyDataAccess(user), presence_status: safe.presence_status || presence.status || null, presence_mode: safe.presence_mode || presence.mode || null, presenceStatus };
}

function removeIneligibleHrGrants(user) {
  if (String(user.role || '').toLowerCase() === 'hr') return;
  const stored = normalizeScreenAccess(user.screen_access ?? user.screenAccess);
  if (!stored?.some(screen => HR_ACCESS_CONTROLLED_SCREENS.includes(screen))) return;
  user.screen_access = normalizeScreenAccessForRole(stored, user.role);
  delete user.screenAccess;
}

function userTeamName(teamId) { return teamId === 'team_a' || teamId === 'team_b' ? 'Sales Team A' : teams.find(team => team.id === teamId)?.name || ''; }
function userScopedTo(actor, target) { return Boolean(actor && target && (actor.role === 'super_admin' || (isSalesManagerScopeRole(actor.role) && actor.team_id && target.role === 'sales_agent' && target.team_id === actor.team_id))); }
const PRESENCE_ONLINE_WINDOW_MS = 2 * 60 * 1000;
const PRESENCE_AWAY_WINDOW_MS = 15 * 60 * 1000;
function userActivityStatus(user, now = Date.now()) {
  if (!user || user.status !== 'active') return 'Offline';
  const manual = String(user.presence_status || accountPreferences.get(user.id)?.presence_status?.status || '').trim().toLowerCase();
  if (['online', 'away', 'offline'].includes(manual)) return `${manual.slice(0, 1).toUpperCase()}${manual.slice(1)}`;
  if (!user.last_login_at) return 'Offline';
  const lastActivity = Date.parse(user.last_activity_at || user.last_login_at || '');
  if (!Number.isFinite(lastActivity)) return 'Offline';
  const age = Math.max(0, now - lastActivity);
  if (age <= PRESENCE_ONLINE_WINDOW_MS) return 'Online';
  if (age <= PRESENCE_AWAY_WINDOW_MS) return 'Away';
  return 'Offline';
}
function userManagementView(actor, target) {
  const safe = publicUser(target);
  return { ...safe, fullName: target.full_name, avatarUrl: target.avatar_url, roleLabel: USER_ROLE_LABELS[target.role] || target.role, teamId: target.team_id || undefined, teamName: userTeamName(target.team_id) || target.team_name || '', status: USER_STATUS_LABELS[target.status] || target.status, inviteStatus: target.invite_status || 'Not Sent', activityStatus: userActivityStatus(target), mustChangePassword: Boolean(target.must_change_password), hasTemporaryPassword: Boolean(target.has_temporary_password), temporaryPasswordExpiresAt: target.temporary_password_expires_at, accessEmailSentAt: target.access_email_sent_at, inviteAcceptedAt: target.invite_accepted_at, lastLoginAt: target.last_login_at, lastActivityAt: target.last_activity_at, createdBy: target.created_by || 'usr_001', createdByName: target.created_by_name || 'Mian Waqas Ashraf', createdAt: target.created_at, updatedAt: target.updated_at, canManage: userScopedTo(actor, target), canDelete: actor?.role === 'super_admin' && target.role !== 'super_admin' && target.id !== actor.id, reportPath: `/reports/kpi?report_agentId=${encodeURIComponent(target.id)}` };
}
function userManagementTeams(actor) { return teams.filter(team => actor.role === 'super_admin' || team.id === actor.team_id).map(team => ({ id: team.id, name: team.name, description: team.description, managerId: team.manager_id, managerName: users.find(user => user.id === team.manager_id)?.full_name || '', memberCount: users.filter(user => user.team_id === team.id).length })); }
function generateTemporaryPassword() { return `Aureum${crypto.randomBytes(Math.max(8, Math.ceil((Number(systemSettings.security?.minimum_password_length) || 8) / 2))).toString('hex')}!9`; }
function temporaryPasswordExpiry() { return new Date(Date.now() + (Number(systemSettings.security?.temporary_password_expiry_hours) || 72) * 60 * 60 * 1000).toISOString(); }
function passwordPolicySatisfied(password) { const policy = systemSettings.security || {}; const value = String(password || ''); return value.length >= Math.max(8, Number(policy.minimum_password_length) || 8) && (!policy.require_uppercase || /[A-Z]/.test(value)) && (!policy.require_lowercase || /[a-z]/.test(value)) && (!policy.require_number || /[0-9]/.test(value)) && (!policy.require_special_character || /[^A-Za-z0-9]/.test(value)); }
function userAuditView(item) { return { ...item, createdAt: item.created_at, actorUserId: item.actor_user_id, actorName: users.find(user => user.id === item.actor_user_id)?.full_name || item.actor_name || 'Aureum workspace' }; }

function reportingScopeUser(user) { return hasCompanyDataAccess(user) ? { ...user, role: 'super_admin' } : user; }
function canViewLead(user, lead) {
  return canViewOwnedRecord(reportingScopeUser(user), lead, 'assigned_agent_id', 'assigned_team_id');
}

function normalizeMemoryContact(input = {}, fallback = {}) {
  const owns = key => Object.prototype.hasOwnProperty.call(input, key);
  const explicitPhoneNumbers = Array.isArray(input.phone_numbers);
  let phoneNumbers = (explicitPhoneNumbers
    ? input.phone_numbers
    : Array.isArray(fallback.phone_numbers) ? fallback.phone_numbers : [])
    .map(entry => typeof entry === 'string' ? { number: entry } : { ...entry });
  if (!phoneNumbers.length && !explicitPhoneNumbers) {
    if (fallback.phone) phoneNumbers.push({ number: fallback.phone, label: 'Primary', is_primary: true });
    if (fallback.whatsapp_number) phoneNumbers.push({ number: fallback.whatsapp_number, label: 'WhatsApp', is_whatsapp: true });
  }
  if (owns('phone')) {
    const requested = String(input.phone || '').trim();
    if (explicitPhoneNumbers) {
      phoneNumbers.forEach(entry => { entry.is_primary = false; });
      if (requested) phoneNumbers.unshift({ number: requested, label: 'Primary', is_primary: true });
    } else {
      const primaryIndex = Math.max(0, phoneNumbers.findIndex(entry => entry.is_primary));
      if (requested) {
        const replacement = { ...(phoneNumbers[primaryIndex] || {}), number: requested, label: phoneNumbers[primaryIndex]?.label || 'Primary', is_primary: true };
        if (phoneNumbers.length) phoneNumbers.splice(primaryIndex, 1, replacement); else phoneNumbers.push(replacement);
      } else if (phoneNumbers.length) phoneNumbers.splice(primaryIndex, 1);
    }
  }
  if (owns('whatsapp_number')) {
    phoneNumbers.forEach(entry => { entry.is_whatsapp = false; });
    const requested = String(input.whatsapp_number || '').trim();
    if (requested) phoneNumbers.push({ number: requested, label: 'WhatsApp', is_whatsapp: true });
  }
  const entries = normalizePhoneEntries({ phoneNumbers, maxEntries: 5 });
  const primary = entries.find(entry => entry.is_primary) || entries[0] || null;
  const whatsapp = entries.find(entry => entry.is_whatsapp) || null;
  const authoritativeCollection = explicitPhoneNumbers || (Array.isArray(fallback.phone_numbers) && fallback.phone_numbers.length > 0);
  const countryCode = primary?.country_code || fallback.phone_country_code || input.country_code || fallback.country_code || 'PK';
  const city = contactGeo.normalizeCity(input.city !== undefined ? input.city : fallback.city, { countryCode });
  return {
    phone_numbers: entries,
    phone: primary?.normalized_number || '',
    whatsapp_number: whatsapp?.normalized_number || (authoritativeCollection ? null : primary?.normalized_number || ''),
    phone_country_code: primary?.country_code || null,
    phone_country_name: primary?.country_name || null,
    phone_dial_code: primary?.dial_code || null,
    city: city.canonical,
    city_key: city.key,
    city_province: city.province
  };
}

function memoryContactView(record = {}) {
  try {
    return normalizeMemoryContact({}, record);
  } catch {
    const city = contactGeo.normalizeCity(record.city, { countryCode: record.phone_country_code || 'PK' });
    const number = String(record.phone || record.whatsapp_number || '').trim();
    return {
      phone_numbers: Array.isArray(record.phone_numbers) ? record.phone_numbers : number ? [{ number, normalized_number: number, label: 'Primary', is_primary: true, is_whatsapp: number === record.whatsapp_number, sort_order: 0 }] : [],
      phone: record.phone || number,
      whatsapp_number: record.whatsapp_number || number,
      phone_country_code: record.phone_country_code || null,
      phone_country_name: record.phone_country_name || null,
      phone_dial_code: record.phone_dial_code || null,
      city: city.canonical,
      city_key: city.key,
      city_province: city.province
    };
  }
}


function memoryNeedsAction(record) {
  if (!record) return false;
  if (record.needs_action !== undefined) return Boolean(record.needs_action);
  return statusTags.normalize(record.customer_status || record.status) === 'New'
    && Boolean(record.assigned_agent_id)
    && String(record.last_contacted_at || '').toLowerCase() === 'not contacted';
}
// Memory mode mirrors the current relational assignment event projection;
// the activity metadata preserves earlier handoffs for owner acknowledgement.
function memoryAssignmentEvent(lead, actor, agent, reason) {
  const event = {
    event_type: agent ? (lead.assigned_agent_id ? 'reassigned' : 'initial_assignment') : 'unassigned',
    from_agent_id: lead.assigned_agent_id || null,
    from_agent_name: lead.assigned_agent_id ? lead.assigned_agent : null,
    to_agent_id: agent?.id || null,
    acknowledged_at: null,
    created_at: new Date().toISOString()
  };
  Object.assign(lead, {
    assignment_event_type: event.event_type, reassignment_pending: event.event_type === 'reassigned',
    assignment_acknowledged_at: null, assignment_source: 'manual', assignment_requires_action: false,
    needs_action: false, needs_action_since: null, first_action_at: null, assignment_first_action_at: null,
    last_assignment_at: event.created_at, previous_assigned_agent_id: event.from_agent_id,
    previous_assigned_agent: event.from_agent_name, assignment_changed_by_id: actor.id,
    assignment_changed_by: actor.full_name, reassignment_reason: safeText(reason || '', 500) || null
  });
  return event;
}
// Evidence must belong to this opportunity, never merely the same phone or client identity.
function memoryNewProjection(record, lead = record?.customer_status !== undefined ? findLead(record.lead_id) : record) {
  const linked = lead ? customers.filter(item => item.lead_id === lead.id) : record?.customer_status !== undefined ? [record] : [];
  const related = [lead, ...linked.filter(item => !item.deleted_at)].filter(Boolean);
  const linkedRecords = related.filter(item => item !== record);
  const linkedIds = new Set(linked.map(item => item.id));
  const reminders = followUps.filter(item => (lead && item.lead_id === lead.id) || (!item.lead_id && linkedIds.has(item.customer_id)));
  const reminderIds = new Set(reminders.map(item => item.id));
  const activities = [ ...(leadActivities.get(lead?.id) || []),
    ...linked.flatMap(item => customerActivities.get(item.id) || []),
    ...reminders.flatMap(item => followUpActivities.get(item.id) || []) ];
  const hasWork = linked.some(hasContactEvidence) || linked.some(item => (customerNotes.get(item.id) || []).some(note => String(note.note || '').trim()))
    || tasks.some(task => (lead && task.lead_id === lead.id) || (!task.lead_id && (linkedIds.has(task.customer_id) || reminderIds.has(task.follow_up_id))));
  return projectNewLead(record, { linkedRecords, activities, hasWork });
}
function markMemoryOpportunityWorked(user, lead, customer = null, { transitionStatus = true } = {}) {
  if (!lead) return;
  const now = new Date().toISOString();
  for (const record of [lead, customer].filter(Boolean)) {
    const key = record === lead ? 'status' : 'customer_status';
    const existing = stripNewTags(record.tags);
    if (transitionStatus && !statusTags.isTerminal(record[key], existing) && statusTags.normalize(record[key]) === 'New') {
      record[key] = 'Contacted';
      record.tags = [...new Set([...existing, 'Contacted'])];
    } else record.tags = existing;
    record.needs_action = false;
    record.first_action_at ||= now;
    record.updated_at = now;
  }
  lead.assignment_first_action_at ||= now;
}
function leadView(lead) {
  const projected = typeof lead.is_new === 'boolean' && NEON_REPOSITORY ? { is_new: lead.is_new, status: lead.status, tags: lead.tags } : memoryNewProjection(lead);
  lead.needs_action = memoryNeedsAction(lead);
  const customerId = NEON_SQL ? lead.customer_id : customers.find(item => item.lead_id === lead.id && item.assigned_agent_id === lead.assigned_agent_id && item.assigned_team_id === lead.assigned_team_id)?.id;
  const city = leadCityDisplay(lead.city);
  Object.assign(lead, memoryContactView(lead), memoryLeadOrigin(lead), { city });
  const assignedTeamName = lead.assigned_team_name || teams.find(team => team.id === lead.assigned_team_id)?.name || '';
  return { ...lead, ...projected, assigned_team_name: assignedTeamName, customer_id: customerId || null, meta: `${lead.phone} · ${lead.city}`, interest: lead.interested_in, budget: lead.budget, source: lead.lead_source, agent: lead.assigned_agent || 'Unassigned', tag: projected.tags[0] || '', next: lead.next_follow_up_at, contacted: lead.last_contacted_at };
}

function memoryLeadOrigin(lead) {
  const metadata = lead.metadata || {};
  const evidence = { ...metadata, ...lead };
  const external = String(lead.external_source || metadata.external_source || '').trim().toLowerCase();
  return leadOriginRecord({
    metadata: evidence,
    externalSource: external,
    metaAttribution: evidence.meta_attribution || (evidence.is_meta_lead ? true : null)
  });
}

// The memory adapter has no classification tables; use the trusted projected
// classification fields on a Lead Bank row, not its generic source label.
function memoryLeadSocietySource(lead) {
  if (memoryLeadOrigin(lead).lead_origin !== 'lead_bank' || !validSocietySourceKey(lead.society_source_tag_key)) return null;
  return { key: lead.society_source_tag_key, label: lead.society_source_tag };
}

function memoryLeadInterest(value) {
  const text = String(value || '').trim();
  return text === 'Commercial Shop' ? 'Commercial' : text === 'Corporate Office' ? 'Office' : text;
}

// Apply every list filter after the ownership scope, before sorting and paging.
// Keep unpaged callers compatible (e.g. global list badges).
function memoryLeadCalendarDate(lead) {
  const raw = String(lead.received_at || lead.created_at || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? '' : reportCalendarDate(parsed);
}
function memoryLeadList(scoped, searchParams, paging, { my = false, filters } = {}) {
  const get = key => searchParams.get(key) || '';
  const normalizeSearch = value => String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const compact = value => normalizeSearch(value).replace(/[\s().-]/g, '');
  const q = normalizeSearch(get('q'));
  const tokens = q.split(' ').filter(Boolean);
  const { status, statusTag, source, origin, societySource, interest, priority, temperature, recentTaskType, recentTaskSubtype, assignment, clientType, city, agentId } = filters;
  const selectedOrigins = origin.length ? origin : societySource.length ? ['lead_bank'] : [];
  const cityFilters = city.map(leadCityFilter);
  const imported = get('imported');
  let dateFrom = get('dateFrom'); let dateTo = get('dateTo');
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (validDate(dateFrom) && validDate(dateTo) && dateTo < dateFrom) [dateFrom, dateTo] = [dateTo, dateFrom];
  const projections = new Map(scoped.map(lead => [lead.id, memoryNewProjection(lead)]));
  let data = scoped.filter(lead => {
    if (q) {
      const extraPhones = Array.isArray(lead.phone_numbers) ? lead.phone_numbers.map(entry => entry?.number || entry?.normalized_number || '').join(' ') : '';
      const activities = (leadActivities.get(lead.id) || []).map(entry => entry.description || '').join(' ');
      const haystack = normalizeSearch([lead.full_name, lead.phone, lead.whatsapp_number, extraPhones, lead.email, lead.city, lead.area, lead.interested_in, lead.property_type, lead.assigned_agent, lead.lead_source, lead.status, lead.external_lead_id, lead.idempotency_key, activities].join(' '));
      if (!tokens.every(token => haystack.includes(token)) && !compact(haystack).includes(compact(q))) return false;
    }
    if (status.length && !status.includes(projections.get(lead.id).status)) return false;
    if (source.length && !source.includes(lead.lead_source)) return false;
    if (selectedOrigins.length) {
      const leadOrigin = memoryLeadOrigin(lead).lead_origin;
      if (!selectedOrigins.includes(leadOrigin)) return false;
      // A society refines only the Lead Bank branch (Meta OR selected Bank
      // societies), rather than intersecting every other origin with Bank.
      if (leadOrigin === 'lead_bank' && societySource.length && !societySource.includes(memoryLeadSocietySource(lead)?.key)) return false;
    }
    if (interest.length && !interest.some(value => memoryLeadInterest(lead.interested_in) === memoryLeadInterest(value))) return false;
    if (priority.length && !priority.includes(lead.priority)) return false;
    if (temperature.length && !temperature.includes(canonicalTemperature(lead.lead_temperature))) return false;
    if (recentTaskType.length) {
      const recorded = recentRecordedLeadTask(leadActivities.get(lead.id) || []);
      if (!recentTaskType.includes(recorded.type) || (recentTaskSubtype.length && !recentTaskSubtype.includes(recorded.subtype))) return false;
    }
    if (clientType.length && !clientType.includes(clientTypeForPhone(lead.phone || lead.whatsapp_number))) return false;
    if (cityFilters.length && !cityFilters.some(value => matchesLeadCity(lead.city, value))) return false;
    if (agentId.length && !agentId.includes(lead.assigned_agent_id)) return false;
    if (assignment.length && !assignment.some(value => value === 'assigned' ? !!lead.assigned_agent_id : value === 'unassigned' ? !lead.assigned_agent_id : value === 'reassigned' ? !!(lead.assigned_agent_id && (lead.reassignment_pending || (lead.assignment_event_type === 'reassigned' && !lead.assignment_acknowledged_at))) : memoryNeedsAction(lead))) return false;
    if (['true', 'imported', 'unassigned', 'webhook'].includes(imported) && !lead.is_imported) return false;
    if (imported === 'unassigned' && lead.assigned_agent_id) return false;
    if (imported === 'webhook' && !lead.webhook_connection_id) return false;
    if ((validDate(dateFrom) || validDate(dateTo)) && !filterDateInRange(memoryLeadCalendarDate(lead), dateFrom, dateTo)) return false;
    return true;
  });
  // Tag facets are computed from the permitted, otherwise-filtered leads;
  // each lead contributes at most once to each tag.
  const statusTagCounts = Object.fromEntries(statusTags.tagValues.map(tag => [tag, 0]));
  if (paging) for (const lead of data) {
    const rawTags = projections.get(lead.id).tags;
    const tags = new Set(rawTags.map(value => {
      const text = String(value || '').trim();
      return text.toLowerCase().replaceAll('_', ' ') === 'closed lost' ? 'Not Interested' : statusTags.normalize(text, '');
    }).filter(statusTags.isValidTag));
    for (const tag of tags) statusTagCounts[tag]++;
  }
  if (statusTag.length) data = data.filter(lead => statusTag.some(tag => matchesLeadStatusTag({ ...lead, ...projections.get(lead.id) }, tag)));
  data.sort((left, right) => {
    if (my && memoryNeedsAction(left) !== memoryNeedsAction(right)) return memoryNeedsAction(left) ? -1 : 1;
    const byDate = (Date.parse(right.received_at || right.created_at || '') || 0) - (Date.parse(left.received_at || left.created_at || '') || 0);
    return byDate || String(right.id).localeCompare(String(left.id));
  });
  if (!paging) return { data: data.map(leadView) };
  const meta = paginationMeta(paging, data.length);
  meta.newCount = data.filter(lead => projections.get(lead.id).is_new).length;
  meta.assignedCount = data.filter(lead => Boolean(lead.assigned_agent_id)).length;
  meta.statusTagCounts = statusTagCounts;
  const scopeStatuses = new Set(scoped.map(lead => projections.get(lead.id).status));
  meta.filters = {
    cities: leadCityOptions(scoped.map(lead => lead.city)),
    statuses: statusTags.values.filter(status => scopeStatuses.has(status)),
    sources: leadSourceOptions(scoped.map(lead => lead.lead_source)),
    // The single-workspace memory/demo adapter has no registration tables.
    // Expose its approved fixture catalog even with zero matching CRM leads;
    // retain scoped projected options, and never broaden the row predicate.
    societySources: leadSocietySourceOptions([...scoped.map(memoryLeadSocietySource), ...MEMORY_SOCIETY_CATALOG]),
    clientTypes: ['local', 'international', 'unknown']
  };
  data = data.slice(paging.offset, paging.offset + paging.pageSize);
  return { data: data.map(leadView), meta };
}

function addLeadActivity(leadId, userId, activityType, description, metadata = {}) {
  const entries = leadActivities.get(leadId) || [];
  entries.unshift({ id: crypto.randomUUID(), lead_id: leadId, user_id: userId, activity_type: activityType, description, metadata, created_at: new Date().toISOString() });
  leadActivities.set(leadId, entries);
  const lead = leads.find(item => item.id === leadId);
  const customer = customers.find(item => item.lead_id === leadId) || null;
  const user = users.find(item => item.id === userId);
  if (lead && user && isWorkActivity({ activity_type: activityType, description, metadata })) {
    markMemoryOpportunityWorked(user, lead, customer);
    if (!customer) ensureCustomerForLead(user, lead);
  }
  memoryFollowUpWorkflow().touch(leadId,null,userId,activityType,description);
}

function findLead(id) { return leads.find(lead => lead.id === id); }

function findExistingMemoryContact({ fullName = '', phone = '', whatsapp = '', email = '', externalLeadId = '', formId = '' } = {}) {
  const digits = value => String(value || '').replace(/\D/g, '');
  const normalizedName = String(fullName || '').trim().toLowerCase();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const normalizedExternalId = String(externalLeadId || '').trim();
  const normalizedFormId = String(formId || '').trim();
  const hasStrongIdentity = Boolean(digits(phone) || digits(whatsapp) || normalizedEmail || normalizedExternalId || normalizedFormId);
  const matches = item => {
    const phoneValues = [phone, whatsapp].map(digits).filter(Boolean);
    const itemPhones = [item.phone, item.whatsapp_number, ...(Array.isArray(item.phone_numbers) ? item.phone_numbers.map(entry => entry?.normalized_number || entry?.number || entry) : [])].map(digits).filter(Boolean);
    return ((!hasStrongIdentity && normalizedName) && String(item.full_name || '').trim().toLowerCase() === normalizedName)
      || (normalizedEmail && String(item.email || '').trim().toLowerCase() === normalizedEmail)
      || phoneValues.some(value => itemPhones.includes(value))
      || (normalizedExternalId && String(item.external_lead_id || '').trim() === normalizedExternalId)
      || (normalizedFormId && String(item.source_form_id || item.form_id || '').trim() === normalizedFormId);
  };
  const customer = customers.find(item => matches(item));
  if (customer) return { type: 'customer', customer, lead: findLead(customer.lead_id) || null };
  const lead = leads.find(item => matches(item));
  return lead ? { type: 'lead', customer: customers.find(item => item.lead_id === lead.id) || null, lead } : null;
}

function ensureCustomerForLead(user, lead, { scheduledTask = false } = {}) {
  if (!lead || statusTags.isTerminal(lead.status, lead.tags)) return null;
  if (!lead.assigned_agent_id) return null;
  if (!scheduledTask && !hasActiveMemoryCustomerTag(lead.tags)) return null;
  const existing = customers.find(item => item.lead_id === lead.id);
  if (existing) return existing;
  const now = new Date().toISOString();
  const customer = {
    id: `customer_${String(customers.length + 1).padStart(3, '0')}`,
    lead_id: lead.id,
    full_name: lead.full_name,
    phone: lead.phone,
    whatsapp_number: lead.whatsapp_number || lead.phone,
    phone_numbers: Array.isArray(lead.phone_numbers) ? lead.phone_numbers.map(entry => ({ ...entry })) : [],
    phone_country_code: lead.phone_country_code || null,
    phone_country_name: lead.phone_country_name || null,
    phone_dial_code: lead.phone_dial_code || null,
    email: lead.email,
    city: lead.city,
    city_key: lead.city_key || '',
    city_province: lead.city_province || null,
    area: lead.area,
    preferred_contact_method: lead.preferred_contact_method || 'Phone call',
    interested_in: lead.interested_in,
    property_type: lead.property_type,
    budget: lead.budget,
    preferred_location: lead.preferred_location,
    purpose: lead.purpose,
    buying_timeline: lead.buying_timeline,
    financing_required: Boolean(lead.financing_required),
    customer_status: statusTags.normalize(lead.status),
    lead_temperature: lead.lead_temperature || null,
    lead_source: lead.lead_source,
    priority: lead.priority,
    tags: [...(lead.tags || [])],
    assigned_agent_id: lead.assigned_agent_id,
    assigned_agent: lead.assigned_agent || 'Unassigned',
    assigned_team_id: lead.assigned_team_id || user.team_id || null,
    created_by: user.id,
    last_contacted_at: lead.last_contacted_at || 'Not contacted',
    next_follow_up_at: lead.next_follow_up_at || 'Not scheduled',
    created_at: now,
    updated_at: now
  };
  customers.push(customer);
  customerActivities.set(customer.id, [{ id: `${customer.id}_activity_1`, activity_type: 'Customer profile created', description: `Profile created from lead ${lead.id}`, user_id: user.id, created_at: now }]);
  customerNotes.set(customer.id, []);
  customerFollowUps.set(customer.id, []);
  addLeadActivity(lead.id, user.id, 'Customer profile created', `Customer profile created from ${lead.full_name}`);
  return customer;
}

function hasActiveMemoryCustomerTag(tags) {
  const valid = new Set([
    ...statusTags.tagValues,
    ...leadTags.filter(item => item.is_active !== false).map(item => item.name)
  ].map(tag => String(tag || '').trim().toLowerCase()).filter(Boolean));
  return (Array.isArray(tags) ? tags : []).some(tag => valid.has(String(tag || '').trim().toLowerCase()));
}

function syncTaggedLeadFollowUp(user, lead) {
  if (!lead || statusTags.isTerminal(lead.status, lead.tags)) return;
  const tagged = (lead.tags || []).some(tag => String(tag).trim().toLowerCase() === 'follow-up' || String(tag).trim().toLowerCase() === 'follow-up needed');
  const existing = followUps.find(item => item.lead_id === lead.id && !item.consolidated_into);
  if (!tagged) return;
  const customer = ensureCustomerForLead(user, lead);
  if (!customer || existing) return;
  const raw = String(lead.next_follow_up_at || '');
  const dueDate = raw.match(/\d{4}-\d{2}-\d{2}/)?.[0] || new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const clock = raw.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  let dueTime = '10:00';
  if (clock) { let hour = Number(clock[1]); if (clock[3]?.toUpperCase() === 'PM' && hour < 12) hour += 12; if (clock[3]?.toUpperCase() === 'AM' && hour === 12) hour = 0; dueTime = `${String(hour).padStart(2, '0')}:${clock[2]}`; }
  const now = new Date().toISOString();
  const item = { id: `followup_tag_${lead.id}`, customer_id: customer.id, lead_id: lead.id, created_by: user.id, follow_up_type: 'General Follow-up', due_date: dueDate, due_time: dueTime, priority: lead.priority || 'Medium', status: 'Pending', notes: 'Created automatically from the Follow-up status tag.', customer_name: customer.full_name, customer_phone: customer.phone, assigned_agent_id: customer.assigned_agent_id, assigned_agent: customer.assigned_agent, assigned_team_id: customer.assigned_team_id, lead_status: lead.status, last_activity: lead.last_contacted_at || 'Not contacted', metadata: { source: 'follow-up-tag' }, created_at: now, updated_at: now };
  followUps.unshift(item); followUpActivities.set(item.id, []); addFollowUpActivity(item, user.id, 'Follow-up scheduled', `${item.follow_up_type} scheduled from the Follow-up status tag.`); addFollowUpNotification(item, 'follow_up_due'); customer.next_follow_up_at = `${dueDate} · ${dueTime}`; customerFollowUps.set(customer.id, [{ id: item.id, type: item.follow_up_type, due_date: `${dueDate} · ${dueTime}`, agent: item.assigned_agent, status: 'Pending', note: item.notes }, ...(customerFollowUps.get(customer.id) || [])]);
}

function canViewCustomer(user, customer) { return canViewOwnedRecord(reportingScopeUser(user), customer); }

function customerView(customer) {
  const projected = typeof customer.is_new === 'boolean' && NEON_REPOSITORY ? { is_new: customer.is_new, status: customer.customer_status, tags: customer.tags } : memoryNewProjection(customer);
  Object.assign(customer, memoryContactView(customer));
  const linkedLead = findLead(customer.lead_id);
  customer.needs_action = memoryNeedsAction(customer) || memoryNeedsAction(linkedLead);
  return { ...customer, ...projected, customer_status: projected.status, priority: customer.priority ?? linkedLead?.priority ?? '', lead_temperature: canonicalTemperature(linkedLead?.lead_temperature) || null, lead_received_at: linkedLead?.received_at || null, lead_created_at: linkedLead?.created_at || null, meta: `${customer.phone} · ${customer.city}`, interest: customer.interested_in, budget: customer.budget, status: projected.status, source: customer.lead_source, agent: customer.assigned_agent, next: customer.next_follow_up_at, last_activity: customer.last_activity_description || '', last_activity_at: customer.last_activity_at || customer.updated_at };
}

// Match the existing Client filter vocabulary before slicing. A missing linked
// temperature is not equivalent to a lifecycle status such as Hot or Cold.
function memoryCustomerList(user, searchParams, { assignedOnly = false, temperature = '', recentTaskType = '', recentTaskSubtype = '', paging = null } = {}) {
  const clean = value => String(value ?? '').trim();
  const q = clean(searchParams.get('q')).toLowerCase();
  const queryDigits = q.replace(/\D/g, '');
  const status = clean(searchParams.get('status'));
  const source = clean(searchParams.get('source'));
  const city = clean(searchParams.get('city')).toLowerCase();
  const clientType = clean(searchParams.get('clientType')).toLowerCase();
  const agentId = clean(searchParams.get('agentId'));
  const priority = clean(searchParams.get('priority'));
  const canonicalInterest = value => memoryLeadInterest(clean(value));
  const interest = canonicalInterest(searchParams.get('interest'));
  let dateFrom = clean(searchParams.get('dateFrom'));
  let dateTo = clean(searchParams.get('dateTo'));
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom) && /^\d{4}-\d{2}-\d{2}$/.test(dateTo) && dateTo < dateFrom) [dateFrom, dateTo] = [dateTo, dateFrom];
  const linkedLeads = new Map(leads.map(lead => [lead.id, lead]));
  const authorized = customers.filter(customer => !customer.deleted_at && (assignedOnly ? customer.assigned_agent_id === user.id : canViewCustomer(user, customer)));
  const contacts = new Map(authorized.map(customer => [customer.id, memoryContactView(customer)]));
  const dateValue = customer => {
    const lead = linkedLeads.get(customer.lead_id);
    const value = lead?.received_at || lead?.created_at || customer.created_at;
    const raw = clean(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const parsed = new Date(raw);
    return Number.isFinite(parsed.getTime()) ? reportCalendarDate(parsed) : '';
  };
  const data = authorized.filter(customer => {
    const lead = linkedLeads.get(customer.lead_id);
    const contact = contacts.get(customer.id);
    if (status && memoryNewProjection(customer).status !== status) return false;
    if (source && customer.lead_source !== source) return false;
    if (city && clean(contact.city).toLowerCase() !== city) return false;
    if (interest && canonicalInterest(customer.interested_in) !== interest) return false;
    if (priority && clean(customer.priority ?? lead?.priority) !== priority) return false;
    if (temperature && canonicalTemperature(lead?.lead_temperature) !== temperature) return false;
    if (recentTaskType) {
      // Older events may predate the Client profile; other events may only
      // exist on it. A stale ownership link must not disclose lead history.
      const validLead = lead && !lead.deleted_at
        && (lead.workspace_id ?? null) === (customer.workspace_id ?? null)
        && (lead.assigned_agent_id ?? null) === (customer.assigned_agent_id ?? null)
        && (lead.assigned_team_id ?? null) === (customer.assigned_team_id ?? null);
      const recorded = recentRecordedLeadTask([
        ...(customerActivities.get(customer.id) || []),
        ...(validLead ? leadActivities.get(lead.id) || [] : [])
      ]);
      if (recorded.type !== recentTaskType || (recentTaskSubtype && recorded.subtype !== recentTaskSubtype)) return false;
    }
    if (['local', 'international', 'unknown'].includes(clientType) && clientTypeForPhone(contact.phone || contact.whatsapp_number) !== clientType) return false;
    if (agentId && (agentId === '__unassigned__' ? Boolean(customer.assigned_agent_id) : customer.assigned_agent_id !== agentId)) return false;
    if ((dateFrom || dateTo) && !filterDateInRange(dateValue(customer), dateFrom, dateTo)) return false;
    if (!q) return true;
    const phoneValues = [contact.phone, contact.whatsapp_number,
      ...(Array.isArray(contact.phone_numbers) ? contact.phone_numbers : []).flatMap(entry => [entry?.number, entry?.normalized_number]),
      ...(Array.isArray(lead?.phone_numbers) ? lead.phone_numbers : []).flatMap(entry => [entry?.number, entry?.normalized_number])];
    const values = [customer.full_name, customer.email, contact.city, customer.interested_in, customer.assigned_agent, ...phoneValues,
      ...(customerNotes.get(customer.id) || []).filter(note => !note.deleted_at).map(note => note.note),
      ...(customerActivities.get(customer.id) || []).map(activity => activity.description)];
    return values.some(value => clean(value).toLowerCase().includes(q)) ||
      (queryDigits.length >= 3 && phoneValues.some(value => clean(value).replace(/\D/g, '').includes(queryDigits)));
  });
  data.sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || String(b.id).localeCompare(String(a.id)));
  const total = data.length;
  const rows = paging ? data.slice(paging.offset, paging.offset + paging.pageSize) : data;
  const meta = paging ? paginationMeta(paging, total) : { total, page: 1, pageSize: total || 25, totalPages: total ? 1 : 0, hasNextPage: false, hasPreviousPage: false };
  if (paging) {
    meta.filters = { cities: [...new Set(authorized.map(customer => clean(contacts.get(customer.id).city)).filter(Boolean))].sort(), clientTypes: ['local', 'international', 'unknown'] };
    const agents = new Map(authorized.map(customer => [customer.assigned_agent_id || '__unassigned__', customer.assigned_agent_id ? (clean(customer.assigned_agent) || customer.assigned_agent_id) : 'Unassigned']));
    meta.facets = { agents: [...agents].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) };
  }
  return { data: rows.map(customerView), meta };
}

function addCustomerActivity(customerId, userId, activityType, description, metadata = {}) {
  const entries = customerActivities.get(customerId) || [];
  entries.unshift({ id: crypto.randomUUID(), customer_id: customerId, user_id: userId, activity_type: activityType, description, metadata, created_at: new Date().toISOString() });
  customerActivities.set(customerId, entries);
  memoryFollowUpWorkflow().touch(null,customerId,userId,activityType,description);
}

function applyMemoryLifecycle(user, lead, patch) {
  if (!lead) return false;
  const requested=patch.status || patch.customer_status;
  const target=requested || statusTags.closingStatusFromTags(patch.tags);
  if (!target) return false;
  const closing=statusTags.isClosingStatus(target);
  const wasClosed=statusTags.isClosingStatus(lead.status);
  if (!closing && !wasClosed) return false;
  if (['Low', 'Medium', 'High', 'VIP'].includes(patch.priority)) lead.priority=patch.priority;
  if (lead.status===target && lead.lifecycle_version>0) return true;
  const reason=closing ? String(patch.closure_reason || '').trim() || target : null;
  const now=new Date().toISOString();
  const related=customers.filter(item=>item.lead_id===lead.id);
  const lifecycleTags = tags => [...new Set([...stripNewTags(tags).filter(tag => !statusTags.isClosingStatus(tag) && !['follow-up', 'follow up', 'follow-up needed', 'follow up needed'].includes(String(tag).toLowerCase().replaceAll('_', ' '))), target])];
  for (const item of [lead,...related]) Object.assign(item,{status:target,...(item===lead ? {} : {customer_status:target}),tags:lifecycleTags(patch.tags || item.tags),closure_reason:reason,lifecycle_version:(item.lifecycle_version || 0)+1,next_follow_up_at:null,updated_at:now});
  if (closing) {
    const ids=[];
    for (const item of followUps) if ((item.lead_id===lead.id || related.some(c=>c.id===item.customer_id)) && !['Completed','Cancelled'].includes(item.status)) {
      item.status='Cancelled';item.cancelled_by_closure=true;item.cancellation_reason=`Opportunity ${target}`;item.updated_at=now;ids.push(item.id);
      addFollowUpActivity(item,user.id,'Follow-up cancelled',`Opportunity ${target}`);
    }
    for(const list of notifications.values()) for(const n of list) if(ids.includes(n.related_entity_id) && ['follow_up_due','follow_up_overdue'].includes(n.event_type)) {n.is_read=true;n.cancelled_by_closure=true;}
  }
  addLeadActivity(lead.id,user.id,'Status changed',target + (closing ? ': ' + reason : ' (reactivated)'));
  for(const c of related) addCustomerActivity(c.id,user.id,'Status changed',target);
  addActivityLog(user.id,'lead',lead.id,closing ? (target === 'Closed Won' ? 'opportunity_closed_won' : 'opportunity_not_interested') : 'opportunity_reactivated',target);
  if (target === 'Not Interested') addOpportunityNotInterestedNotification(lead, user);
  persistState();
  return true;
}

function memoryFollowUpWorkflow() { return createMemoryFollowUpWorkflow({ leads, customers, followUps, users, notifications, customerNotes, addLeadActivity, addCustomerActivity, addFollowUpActivity, canViewFollowUp }); }

function canViewFollowUp(user, item, includeClosed = false) {
  const customer = customers.find(record => record.id === item.customer_id || (!item.customer_id && record.lead_id === item.lead_id));
  if (!customer || (item.lead_id && item.lead_id !== customer.lead_id)
    || item.assigned_agent_id !== customer.assigned_agent_id || item.assigned_team_id !== customer.assigned_team_id) return false;
  const lead = leads.find(record => record.id === customer.lead_id);
  const isTerminal = (status, tags) => statusTags.isTerminal(status, stripNewTags(tags).map(normalizeWorkText));
  if (!includeClosed && (isTerminal(customer.customer_status, customer.tags) || isTerminal(lead?.status, lead?.tags))) return false;
  return canViewOwnedRecord(reportingScopeUser(user),item) && canViewCustomer(user,customer);
}

function refreshFollowUpStatuses() {
  const now = Date.now();
  followUps.forEach(item => {
    const customer = customers.find(record => record.id === item.customer_id || (!item.customer_id && record.lead_id === item.lead_id));
    const lead = customer ? leads.find(record => record.id === customer.lead_id) : leads.find(record => record.id === item.lead_id);
    const closing = statusTags.isClosingStatus(customer?.customer_status) || statusTags.isClosingStatus(lead?.status)
      || statusTags.closingStatusFromTags(customer?.tags) || statusTags.closingStatusFromTags(lead?.tags);
    if (closing && !['Completed','Cancelled'].includes(item.status)) {
      item.status = 'Cancelled'; item.cancelled_by_closure = true; item.cancellation_reason = 'Opportunity closed'; item.updated_at = new Date().toISOString();
    }
    // Invalid suppresses active work without performing opportunity closure.
    // In particular, reading the registry must not cancel its stored reminder.
    if (statusTags.isTerminal(customer?.customer_status, customer?.tags) || statusTags.isTerminal(lead?.status, lead?.tags)) return;
    if (!['Pending','Rescheduled','Overdue'].includes(item.status) || item.cancelled_by_closure) return;
    const due = followUpDates.toInstant(item.due_date,item.due_time);
    if (!Number.isNaN(due) && due <= now && item.status !== 'Overdue') { item.status = 'Overdue'; addFollowUpNotification(item, 'follow_up_overdue'); }
  });
}

// The lead, not legacy reminder/customer copies or priority, owns temperature.
// Match the same relationship/ownership constraints as the relational registry.
function memoryFollowUpTemperature(item) {
  const customer = customers.find(record => record.id === item.customer_id || (!item.customer_id && record.lead_id === item.lead_id));
  if (!customer || customer.deleted_at || (item.lead_id && item.lead_id !== customer.lead_id)) return '';
  const lead = leads.find(record => record.id === customer.lead_id && !record.deleted_at
    && (record.workspace_id ?? null) === (customer.workspace_id ?? null)
    && (record.assigned_agent_id ?? null) === (customer.assigned_agent_id ?? null)
    && (record.assigned_team_id ?? null) === (customer.assigned_team_id ?? null));
  return canonicalTemperature(lead?.lead_temperature);
}

function memoryFollowUpRelatedRecord(item) {
  return customers.find(record=>record.id===item.customer_id) || leads.find(record=>record.id===item.lead_id) || {};
}
function followUpView(item) {
  const related=NEON_REPOSITORY ? {} : memoryFollowUpRelatedRecord(item);
  const projected = related.id ? memoryNewProjection(related) : null;
  const contact = memoryContactView({ ...related, phone: related.phone || item.customer_phone, city: related.city || item.city });
  Object.assign(item, {
    customer_phone: contact.phone || item.customer_phone,
    phone_numbers: contact.phone_numbers,
    phone_country_code: contact.phone_country_code,
    phone_country_name: contact.phone_country_name,
    phone_dial_code: contact.phone_dial_code,
    city: contact.city,
    city_key: contact.city_key,
    city_province: contact.city_province
  });
  item.needs_action = memoryNeedsAction(related);
  return { ...item, ...pendingTaskMetadata(item), lead_temperature: (NEON_REPOSITORY ? canonicalTemperature(item.lead_temperature) : memoryFollowUpTemperature(item)) || null, needs_action: Boolean(related.needs_action || item.needs_action), followup_tags: projected ? projected.tags.filter(statusTags.isValidTag) : item.followup_tags || (item.followup_tag ? [item.followup_tag] : []), lead_status: projected?.status || statusTags.normalize(item.lead_status), lifecycle_status:item.lifecycle_status || item.status, status:displayStatus(item), last_activity:related.last_activity_description || item.last_activity_description || '', last_activity_description:related.last_activity_description || item.last_activity_description || '', last_activity_at:related.last_activity_at || item.last_activity_at || item.updated_at, last_activity_by:related.last_activity_by || item.last_activity_by || '', due_at: `${item.due_date} at ${item.due_time}`, type: item.follow_up_type, customer: item.customer_name, phone: item.customer_phone, agent: item.assigned_agent };
}
function memoryFollowUpLeadSourceContext(item) {
  const customer = customers.find(record => record.id === item.customer_id || (!item.customer_id && record.lead_id === item.lead_id)) || {};
  const lead = leads.find(record => record.id === (item.lead_id || customer.lead_id)) || {};
  const projected = lead.id ? memoryNewProjection(lead) : customer.id ? memoryNewProjection(customer) : null;
  const metadata = { ...(lead.metadata && typeof lead.metadata === 'object' ? lead.metadata : {}), ...(customer.metadata && typeof customer.metadata === 'object' ? customer.metadata : {}) };
  const rawSource = String(lead.external_source || metadata.external_source || lead.lead_source || customer.lead_source || 'Manual / CRM').trim();
  const normalizedSource = rawSource.toLowerCase();
  const isMeta = Boolean(lead.external_lead_id || metadata.external_lead_id || metadata.meta_staging_id || /meta|facebook|instagram/.test(normalizedSource));
  const isWebsite = !isMeta && /website|web form/.test(normalizedSource);
  const pick = (...values) => values.find(value => value !== undefined && value !== null && String(value).trim() !== '') ?? null;
  return {
    origin: isMeta ? 'meta' : isWebsite ? 'website' : normalizedSource ? 'other' : 'manual',
    origin_label: isMeta ? 'Meta - Lead Ads' : (lead.lead_source || customer.lead_source || (isWebsite ? 'Website enquiry' : 'Manual / CRM')),
    availability: Object.keys(lead).length ? 'available' : 'not_captured',
    lead_and_contact: { internal_crm_id: lead.id || null, meta_lead_id: pick(lead.external_lead_id, metadata.external_lead_id), full_name: pick(lead.full_name, customer.full_name), phone: pick(lead.phone, customer.phone), whatsapp_number: pick(lead.whatsapp_number, customer.whatsapp_number), email: pick(lead.email, customer.email), city: pick(lead.city, customer.city), country: pick(metadata.country), area: pick(lead.area, customer.area), active_contact: pick(metadata.active_contact), consent_status: pick(metadata.consent_status) },
    data_quality: { original_phone: pick(lead.phone, customer.phone), normalized_phone: pick(metadata.normalized_phone), phone_validation_status: pick(metadata.phone_validation_status), phone_validation_reason: pick(metadata.phone_validation_reason), duplicate_status: pick(metadata.duplicate_status), duplicate_review_status: pick(metadata.duplicate_review_status), matching_record: pick(metadata.duplicate_match_name), duplicate_reason: pick(metadata.duplicate_reason) },
    qualification: { interested_in: pick(lead.interested_in, customer.interested_in, metadata.interested_in), property_type: pick(lead.property_type, metadata.property_type), residential_property_type: pick(metadata.residential_property_type), commercial_property_type: pick(metadata.commercial_property_type), residential_budget: pick(metadata.residential_budget), commercial_budget: pick(metadata.commercial_budget), budget: pick(lead.budget, metadata.budget), purpose: pick(lead.purpose, metadata.purpose), investment_type: pick(metadata.investment_type), down_payment: pick(metadata.down_payment), preferred_contact_method: pick(metadata.preferred_contact_method), payment_preference: pick(metadata.payment_preference), buying_timeline: pick(lead.buying_timeline, metadata.buying_timeline), site_visit_interest: pick(metadata.site_visit_interest) },
    attribution: { source_channel: pick(metadata.source_channel), source_medium: pick(metadata.source_medium), platform: pick(metadata.platform), form_name: pick(metadata.form_name), form_id: pick(metadata.form_id), campaign_name: pick(metadata.campaign_name), campaign_id: pick(metadata.campaign_id), adset_name: pick(metadata.adset_name), adset_id: pick(metadata.adset_id), ad_name: pick(metadata.ad_name), ad_id: pick(metadata.ad_id), page_id: pick(metadata.page_id), ingested_via: pick(metadata.ingested_via) },
    crm_processing: { review_status: pick(metadata.review_status), crm_delivery: lead.id ? 'Sent to CRM' : 'Not sent', crm_lead_id: lead.id || null, assigned_sales_agent: lead.assigned_agent || item.assigned_agent || 'Unassigned', assigned_team: lead.assigned_team || item.assigned_team || 'Not assigned', crm_status: projected?.status || item.lead_status || 'Not set', crm_priority: lead.priority || 'Not set', crm_tags: projected?.tags || [], received_at: pick(metadata.received_at, lead.created_at), reviewed_by: pick(metadata.reviewer_name), reviewed_at: pick(metadata.reviewed_at), crm_sent_at: pick(metadata.crm_sent_at), last_updated: lead.updated_at || null },
    original_payload: null,
    capabilities: { has_payload: false, can_view_payload: false, payload_redacted: true }
  };
}
function pendingTaskMetadata(item = {}) {
  if (item.cancelled_by_closure) return {};
  const pendingType = canonicalTaskType(item.next_task_type || item.follow_up_type || item.type, item.next_task_type || item.follow_up_type || 'Follow-ups');
  const recentType = canonicalTaskType(item.task_type || item.follow_up_type || item.type, pendingType);
  const pendingLegacyChannel = pendingType === 'Message' ? messageFormat.canonicalChannel(item.follow_up_type || item.type) : '';
  const legacyChannel = recentType === 'Message' ? messageFormat.canonicalChannel(item.task_channel || item.task_subtype || (pendingType === recentType ? item.follow_up_type || item.type : '')) : '';
  const result = { next_task_type: item.next_task_type || pendingType };
  if (item.next_task_subtype) result.next_task_subtype = item.next_task_subtype;
  if (item.next_task_channel) result.next_task_channel = item.next_task_channel;
  if (item.next_task_outcome) result.next_task_outcome = item.next_task_outcome;
  if (pendingLegacyChannel) {
    if (!result.next_task_subtype) result.next_task_subtype = pendingLegacyChannel;
    if (!result.next_task_channel) result.next_task_channel = pendingLegacyChannel;
  }
  if (pendingType === recentType) {
    if (!result.next_task_subtype && (item.task_subtype || legacyChannel)) result.next_task_subtype = item.task_subtype || legacyChannel;
    if (!result.next_task_channel && (item.task_channel || legacyChannel)) result.next_task_channel = item.task_channel || legacyChannel;
    if (!result.next_task_outcome && item.task_outcome) result.next_task_outcome = item.task_outcome;
  }
  return result;
}

function findFollowUp(id) { return followUps.find(item => item.id === id); }

function addFollowUpActivity(item, userId, activityType, description, metadata = {}) {
  const entries = followUpActivities.get(item.id) || [];
  const activity = { id: crypto.randomUUID(), follow_up_id: item.id, user_id: userId, activity_type: activityType, description, metadata, evidence: [], created_at: new Date().toISOString() };
  entries.unshift(activity);
  followUpActivities.set(item.id, entries);
  addCustomerActivity(item.customer_id, userId, activityType, description, metadata);
  const customer = customers.find(entry => entry.id === item.customer_id);
  if (customer?.lead_id) addLeadActivity(customer.lead_id, userId, activityType, description, metadata);
  return activity;
}

function memoryFollowUpActivityView(activity) {
  const evidence = [...followUpEvidence.values()]
    .filter(item => item.state === 'attached' && item.follow_up_activity_id === activity.id)
    .map(item => ({ id: item.id, file_name: item.original_file_name, mime_type: item.mime_type, byte_size: item.byte_size }));
  return { ...activity, evidence };
}

function activeMemoryTaskForLead(user, lead, linkedCustomer) {
  return followUps.find(item => !item.cancelled_by_closure && !item.consolidated_into
    && !['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) && !item.completed_at
    && (item.lead_id === lead.id || (linkedCustomer && item.customer_id === linkedCustomer.id))
    && canViewFollowUp(user, item, true));
}

async function purgeExpiredMemoryEvidence() {
  for (const [evidenceId, evidence] of followUpEvidence) {
    if (evidence.state !== 'staged' || Date.parse(evidence.expires_at || '') > Date.now()) continue;
    try {
      await followUpEvidenceStorage.remove(evidence.storage_key);
      followUpEvidence.delete(evidenceId);
    } catch (error) { console.warn('Unable to remove expired meeting evidence file:', error.message); }
  }
}

function saveMemoryFirstTaskCentre(user, lead, linkedCustomer, input = {}, command = {}) {
  const idempotencyKey = normalizeFollowUpIdempotencyKey(command.idempotencyKey);
  const requestHash = hashFollowUpCommandRequest(input);
  const receiptKey = `${user.id}:task_centre_create:${idempotencyKey}`;
  const existingReceipt = followUpCommandReceipts.get(receiptKey);
  if (existingReceipt) {
    if (existingReceipt.leadId !== lead.id || existingReceipt.requestHash !== requestHash) {
      throw createFollowUpDomainError('IDEMPOTENCY_KEY_REUSED');
    }
    existingReceipt.replayCount += 1;
    existingReceipt.lastReplayedAt = new Date().toISOString();
    return { ...JSON.parse(JSON.stringify(existingReceipt.response)), idempotentReplay: true, commandId: existingReceipt.id };
  }

  const { recent, next, selectedNext, terminal, terminalStatus, terminalDisposition, temperature, evidenceIds, successfulContact } = taskCentreContext(input);
  assertManagerRemarksAccess(recent, user);
  if (!terminal) assertManagerRemarksAccess(selectedNext, user);
  const recentRawNote = input.recent.notes ?? input.recent.note ?? '';
  const nextInput = terminal ? {} : input.next;
  const nextRawNote = nextInput.notes ?? nextInput.note ?? nextInput.next_task_notes ?? '';
  if (!String(recentRawNote).trim() && recent.task_type !== 'Message') throw new Error('Recent Task notes are required.');
  if (!terminal && !String(nextRawNote).trim() && selectedNext.task_type !== 'Message') throw new Error('Next Pending Task notes are required.');
  const recentNote = messageFormat.normalizeTaskNote(recent, safeText(recentRawNote, 2000));
  const nextNote = terminal ? '' : messageFormat.normalizeTaskNote(selectedNext, safeText(nextRawNote, 2000));
  const dueDate = String(nextInput.due_date ?? nextInput.next_due_date ?? '').trim();
  const dueTime = String(nextInput.due_time ?? nextInput.next_due_time ?? '').trim();
  const schedule = terminal ? null : validateFollowUpSchedule(dueDate, dueTime);
  if (statusTags.isTerminal(lead.status, lead.tags) || (linkedCustomer && statusTags.isTerminal(linkedCustomer.customer_status, linkedCustomer.tags))) {
    throw createFollowUpDomainError('FOLLOW_UP_CLOSED', 'Reactivate this opportunity before adding another task.');
  }
  if (!lead.assigned_agent_id || !users.some(agent => agent.id === lead.assigned_agent_id && agent.status === 'active')) {
    throw new Error('Assign this lead to an active advisor before adding a task.');
  }
  const active = activeMemoryTaskForLead(user, lead, linkedCustomer);
  if (active) throw createFollowUpDomainError('FOLLOW_UP_CHANGED', 'A task already exists for this lead. Open its Task Centre to continue.', { details: { current: followUpView(active) } });

  const stagedEvidence = evidenceIds.map(id => followUpEvidence.get(id));
  if (stagedEvidence.some(evidence => !evidence || evidence.follow_up_id || evidence.lead_id !== lead.id
    || evidence.uploaded_by !== user.id || evidence.state !== 'staged'
    || !evidence.expires_at || Date.parse(evidence.expires_at) <= Date.now())) {
    throw new Error('Meeting evidence is missing, expired, already used, or outside your access scope.');
  }

  // Every validation above finishes before a customer, reminder, history, or
  // notification is changed. The in-memory server handles this commit without awaits.
  const customer = linkedCustomer || ensureCustomerForLead(user, lead, { scheduledTask: true });
  if (!customer) throw new Error('A linked customer profile is required for task history.');
  const now = new Date().toISOString();
  const local = followUpDates.zonedNowParts(new Date(now));
  const recentMetadata = metadataForTask(recent);
  const dispositionMetadata = terminalDisposition ? metadataForTask(terminalDisposition) : null;
  const commandId = crypto.randomUUID();
  const combinedMetadata = { ...recentMetadata, ...(terminal ? {} : next), command_id: commandId };
  const item = {
    id: `followup_${crypto.randomUUID()}`,
    lead_id: lead.id, customer_id: customer.id,
    customer_name: customer.full_name, customer_phone: customer.phone,
    assigned_agent_id: customer.assigned_agent_id, assigned_agent: customer.assigned_agent,
    assigned_team_id: customer.assigned_team_id, created_by: user.id,
    follow_up_type: terminal ? recent.task_type : selectedNext.task_type,
    due_date: schedule?.due_date || `${local.year}-${local.month}-${local.day}`,
    due_time: schedule?.due_time || `${local.hour}:${local.minute}`,
    status: terminal ? 'Cancelled' : 'Pending',
    cancelled_by_closure: terminal,
    priority: nextInput.priority || lead.priority || 'Medium',
    notes: recentNote, created_at: now, updated_at: now,
    ...(terminal ? {} : { ...next, next_task_notes: nextNote }),
    ...recentMetadata,
    metadata: { ...combinedMetadata, ...(terminal
      ? { terminal_status: terminalStatus, cancellation_reason: `Opportunity ${terminalStatus}`, cancelled_at: now }
      : { next_task_notes: nextNote, due_date: schedule.due_date, due_time: schedule.due_time }) }
  };
  followUps.unshift(item);
  followUpActivities.set(item.id, []);
  const activity = addFollowUpActivity(item, user.id, recent.task_type, recentNote, combinedMetadata);
  if (stagedEvidence.length) {
    activity.evidence = stagedEvidence.map(evidence => {
      Object.assign(evidence, { follow_up_id: item.id, state: 'attached', follow_up_activity_id: activity.id, attached_at: now, expires_at: null });
      return { id: evidence.id, file_name: evidence.original_file_name, mime_type: evidence.mime_type, byte_size: evidence.byte_size };
    });
  }
  if (dispositionMetadata) addFollowUpActivity(item, user.id, 'Meeting',
    terminalDisposition.notes || 'Arrange Meeting - Not Interested Client - Not Interested',
    { ...dispositionMetadata, terminal_status: 'Not Interested' });
  if (successfulContact) {
    lead.last_contacted_at = now;
    customer.last_contacted_at = now;
    item.outcome = 'Contacted';
  }
  if (temperature) {
    lead.lead_temperature = temperature;
    customer.lead_temperature = temperature;
  }
  if (lead.lead_temperature) item.lead_temperature = lead.lead_temperature;
  if (terminal) {
    lead.status = terminalStatus;
    customer.customer_status = terminalStatus;
    for (const record of [lead, customer]) {
      record.lifecycle_version = Math.max(Number(record.lifecycle_version || 0), 1);
      record.tags = statusTags.withStatus(record.tags, [terminalStatus]);
      record.next_follow_up_at = null;
    }
    if (terminalStatus === 'Not Interested') addOpportunityNotInterestedNotification(lead, user);
  }
  // A saved attempt is work even when no conversation took place. Contact
  // timestamps above still depend on the actual task outcome.
  markMemoryOpportunityWorked(user, lead, customer);
  Object.assign(item, activitySummary(recent.task_type, recentNote, user), { lead_status: lead.status });
  item.metadata = { ...item.metadata, ...activitySummary(recent.task_type, recentNote, user) };
  memoryFollowUpWorkflow().refresh(lead.id, customer.id);
  if (!terminal) addFollowUpNotification(item, 'follow_up_due');
  const data = terminal ? null : followUpView(item);
  const response = { data, terminal, terminalStatus: terminalStatus || null };
  followUpCommandReceipts.set(receiptKey, { id: commandId, leadId: lead.id, requestHash,
    response: JSON.parse(JSON.stringify(response)), replayCount: 0, createdAt: now });
  persistState();
  return { ...response, idempotentReplay: false, commandId };
}

function saveMemoryTaskCentre(user, item, input = {}, command = {}) {
  const idempotencyKey = normalizeFollowUpIdempotencyKey(command.idempotencyKey, { required: false });
  const requestHash = idempotencyKey ? hashFollowUpCommandRequest(input) : '';
  const receiptKey = idempotencyKey ? `${user.id}:task_centre_save:${idempotencyKey}` : '';
  const existingReceipt = receiptKey ? followUpCommandReceipts.get(receiptKey) : null;
  if (existingReceipt) {
    if (existingReceipt.followUpId !== item.id || existingReceipt.requestHash !== requestHash) throw createFollowUpDomainError('IDEMPOTENCY_KEY_REUSED');
    existingReceipt.replayCount += 1;
    existingReceipt.lastReplayedAt = new Date().toISOString();
    return { ...JSON.parse(JSON.stringify(existingReceipt.response)), idempotent_replay: true, command_id: existingReceipt.id };
  }
  const expectedUpdatedAt = String(command.expectedUpdatedAt || input.expected_updated_at || '').trim();
  if (expectedUpdatedAt && Number.isNaN(Date.parse(expectedUpdatedAt))) throw createFollowUpDomainError('FOLLOW_UP_VALIDATION_FAILED', 'expected_updated_at must be a valid timestamp.');
  if (expectedUpdatedAt && Date.parse(item.updated_at) !== Date.parse(expectedUpdatedAt)) {
    throw createFollowUpDomainError('FOLLOW_UP_CHANGED', undefined, { details: { current: followUpView(item) } });
  }
  const commandId = idempotencyKey ? crypto.randomUUID() : null;
  const { recent, next, selectedNext, terminal, terminalStatus, terminalDisposition, temperature, evidenceIds, successfulContact } = taskCentreContext(input);
  assertManagerRemarksAccess(recent, user);
  if (!terminal) assertManagerRemarksAccess(selectedNext, user);
  const recentInput = input.recent;
  const nextInput = terminal ? {} : input.next;
  const recentRawNote = recentInput.notes ?? recentInput.note ?? '';
  const nextRawNote = nextInput.notes ?? nextInput.note ?? nextInput.next_task_notes ?? '';
  if (!String(recentRawNote).trim() && recent.task_type !== 'Message') throw new Error('Recent Task notes are required.');
  if (!terminal && !String(nextRawNote).trim() && selectedNext.task_type !== 'Message') throw new Error('Next Pending Task notes are required.');
  const recentNote = messageFormat.normalizeTaskNote(recent, safeText(recentRawNote, 2000));
  const nextNote = terminal ? '' : messageFormat.normalizeTaskNote(selectedNext, safeText(nextRawNote, 2000));
  const dueDate = String(nextInput.due_date ?? nextInput.next_due_date ?? '').trim();
  const dueTime = String(nextInput.due_time ?? nextInput.next_due_time ?? '').trim();
  const schedule = terminal ? null : validateFollowUpSchedule(dueDate, dueTime);
  if (['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) || Boolean(item.completed_at)) throw createFollowUpDomainError('FOLLOW_UP_CLOSED', 'This follow-up is closed. Schedule a new follow-up from the customer profile.');
  if (item.cancelled_by_closure) throw createFollowUpDomainError('FOLLOW_UP_CLOSED', 'Cancelled follow-up cannot be restored; create a new follow-up.');

  const customer = customers.find(record => record.id === item.customer_id || (!item.customer_id && record.lead_id === item.lead_id));
  const lead = leads.find(record => record.id === (item.lead_id || customer?.lead_id));
  const now = new Date().toISOString();
  const stagedEvidence = evidenceIds.map(id => followUpEvidence.get(id));
  if (stagedEvidence.some(evidence => !evidence
    || evidence.follow_up_id !== item.id
    || evidence.uploaded_by !== user.id
    || evidence.state !== 'staged'
    || Number.isNaN(Date.parse(evidence.expires_at || ''))
    || Date.parse(evidence.expires_at) <= Date.now())) {
    throw new Error('Meeting evidence is missing, expired, already used, or outside your access scope.');
  }

  const recentMetadata = metadataForTask(recent);
  const terminalDispositionMetadata = terminalDisposition ? metadataForTask(terminalDisposition) : null;
  const terminalDispositionNote = terminalDisposition?.notes || '';
  const combinedTaskMetadata = { ...recentMetadata, ...(terminal ? {} : next), ...(commandId ? { command_id: commandId } : {}) };
  let metadata = replaceTaskMetadata(item.metadata || {}, recent);
  delete metadata.outcome;
  delete metadata.contacted_at;
  delete item.outcome;
  TASK_METADATA_KEYS.forEach(key => { delete item[key]; });
  Object.assign(item, recentMetadata);

  if (terminal) {
    NEXT_TASK_METADATA_KEYS.forEach(key => { delete item[key]; delete metadata[key]; });
    delete item.next_task_notes;
    delete metadata.next_task_notes;
    metadata = { ...metadata, ...recentMetadata, terminal_status: terminalStatus };
    item.notes = recentNote;
    item.metadata = metadata;
    const related = followUps.filter(record => !['Completed', 'Cancelled'].includes(record.status)
      && ((customer && record.customer_id === customer.id) || (lead && record.lead_id === lead.id)));
    for (const record of [lead, customer].filter(Boolean)) {
      if (record === lead) record.status = terminalStatus;
      else record.customer_status = terminalStatus;
      record.lifecycle_version = Math.max(Number(record.lifecycle_version || 0), 1);
      record.next_follow_up_at = null;
      record.tags = statusTags.withStatus(record.tags, [terminalStatus]);
      record.updated_at = now;
    }
    for (const record of related) {
      record.status = 'Cancelled';
      record.cancelled_by_closure = true;
      record.completed_at = null;
      record.updated_at = now;
      record.metadata = { ...(record.metadata || {}), cancellation_reason: `Opportunity ${terminalStatus}`, cancelled_at: now };
      if (record !== item) addFollowUpActivity(record, user.id, 'Follow-up cancelled', `Opportunity ${terminalStatus}`);
    }
    if (terminalStatus === 'Not Interested') addOpportunityNotInterestedNotification(lead, user);
  } else {
    NEXT_TASK_METADATA_KEYS.forEach(key => { delete item[key]; });
    Object.assign(item, next);
    item.next_task_notes = nextNote;
    metadata = replaceTaskMetadata(metadata, next);
    metadata = {
      ...metadata,
      ...combinedTaskMetadata,
      next_task_notes: nextNote,
      due_date: dueDate,
      due_time: dueTime,
      rescheduled_from_date: item.due_date,
      rescheduled_from_time: item.due_time,
      reschedule_reason: 'Task Centre updated.',
      reschedule_history: [...(item.reschedule_history || []), { fromDate: item.due_date, fromTime: item.due_time, toDate: dueDate, toTime: dueTime, reason: 'Task Centre updated.', changedBy: user.id, createdAt: now }]
    };
    if (successfulContact) {
      metadata.outcome = 'Contacted';
      metadata.contacted_at = now;
      item.outcome = 'Contacted';
    }
    Object.assign(item, {
      follow_up_type: selectedNext.task_type,
      due_date: schedule.due_date,
      due_time: schedule.due_time,
      priority: nextInput.priority || item.priority || 'Medium',
      status: 'Rescheduled',
      completed_at: null,
      notes: recentNote,
      metadata
    });

  }

  if (successfulContact) {
    if (lead) {
      lead.last_contacted_at = now;
      lead.metadata = { ...(lead.metadata || {}), last_contacted_at: now };
    }
    if (customer) {
      customer.last_contacted_at = now;
      customer.metadata = { ...(customer.metadata || {}), last_contacted_at: now };
    }
  }

  markMemoryOpportunityWorked(user, lead, customer);
  if (temperature && lead) {
    lead.lead_temperature = temperature;
    if (customer) customer.lead_temperature = temperature;
  }
  if (lead?.lead_temperature) item.lead_temperature = lead.lead_temperature;
  item.lead_status = lead?.status || customer?.customer_status || item.lead_status;

  const summary = { last_activity_at: now, last_activity_type: recent.task_type, last_activity_description: recentNote, last_activity_by: user.full_name || user.id, last_activity_user_id: user.id };
  Object.assign(item, summary, { updated_at: now });
  item.metadata = { ...(item.metadata || {}), ...summary };
  if (customer) customerNotes.set(customer.id, [{ id: crypto.randomUUID(), note: recentNote, user_id: user.id, user_name: user.full_name, created_at: now, ...combinedTaskMetadata }, ...(customerNotes.get(customer.id) || [])]);
  const activity = addFollowUpActivity(item, user.id, recent.task_type, recentNote, combinedTaskMetadata);
  if (stagedEvidence.length) {
    const attached = stagedEvidence.map(evidence => {
      Object.assign(evidence, { state: 'attached', follow_up_activity_id: activity.id, attached_at: now, expires_at: null });
      return { id: evidence.id, file_name: evidence.original_file_name, mime_type: evidence.mime_type, byte_size: evidence.byte_size };
    });
    activity.evidence = attached;
  }
  if (terminalDispositionMetadata) {
    addFollowUpActivity(item, user.id, 'Meeting',
      terminalDispositionNote || 'Arrange Meeting · Not Interested Client · Not Interested',
      { ...terminalDispositionMetadata, ...(terminalDispositionNote ? { notes: terminalDispositionNote } : {}), terminal_status: 'Not Interested' });
  }
  memoryFollowUpWorkflow().clearNotifications([item.id]);
  memoryFollowUpWorkflow().refresh(lead?.id, customer?.id);
  if (!terminal) addFollowUpNotification(item, 'follow_up_due');
  persistState();
  const response = followUpView(item);
  if (receiptKey) followUpCommandReceipts.set(receiptKey, { id: commandId, followUpId: item.id, requestHash, response: JSON.parse(JSON.stringify(response)), replayCount: 0, createdAt: now });
  return { ...response, idempotent_replay: false, command_id: commandId };
}

function addFollowUpNotification(item, eventKey = 'follow_up_due') {
  const userId = item?.assigned_agent_id;
  if (!userId) return;
  const setting = (notificationSettings.get(userId) || []).find(entry => entry.event_key === eventKey);
  if (setting && setting.in_app_enabled === false) return;
  if (accountPreferences.get(userId)?.notifications?.[eventKey] === false) return;
  const list = notifications.get(userId) || [];
  const dedupeKey = `${eventKey}:${item.id}:${item.due_date}:${item.due_time}`;
  const customer = item.customer_name || 'Customer';
  const type = item.follow_up_type || item.type || 'Follow-up';
  const due = item.due_date ? ` due ${item.due_date}${item.due_time ? ` at ${item.due_time}` : ''}` : '';
  const title = eventKey === 'follow_up_overdue' ? 'Follow-up overdue' : eventKey === 'follow_up_completed' ? 'Follow-up completed' : 'Follow-up scheduled';
  const message = eventKey === 'follow_up_overdue' ? `${customer} — ${type} is overdue.` : eventKey === 'follow_up_completed' ? `${customer} — ${type} was completed.` : `${customer} — ${type} scheduled${due}.`;
  const existing = list.find(entry => entry.dedupe_key === dedupeKey);
  if (existing) {
    const changed = existing.is_read || existing.title !== title || existing.message !== message;
    Object.assign(existing, { event_type: eventKey, title, message, related_entity_type: 'follow_up', related_entity_id: item.id, is_read: false, read_at: null, ...(changed ? { created_at: new Date().toISOString() } : {}) });
    if (changed) sendMemoryPush(userId, existing, '/(tabs)/follow-ups', item.id);
    return;
  }
  const notification = { id: `${userId}_${dedupeKey}`, dedupe_key: dedupeKey, event_type: eventKey, title, message, related_entity_type: 'follow_up', related_entity_id: item.id, is_read: false, created_at: new Date().toISOString() };
  list.unshift(notification);
  notifications.set(userId, list.slice(0, 100));
  sendMemoryPush(userId, notification, '/(tabs)/follow-ups', item.id);
}

function addNewLeadNotifications(lead, source = 'Meta Lead Ads', relatedEntityType = 'lead') {
  if (!lead?.id) return;
  const recipients = lead.assigned_agent_id ? [lead.assigned_agent_id] : users.filter(user => user.status === 'active' && (user.role === 'super_admin' || isSalesManagerScopeRole(user.role)) && (!lead.assigned_team_id || user.role === 'super_admin' || user.team_id === lead.assigned_team_id)).map(user => user.id);
  const dedupeKey = `new_lead_received:${lead.id}`;
  recipients.forEach(userId => {
    const setting = (notificationSettings.get(userId) || []).find(entry => entry.event_key === 'new_lead_received');
    if (setting && setting.in_app_enabled === false) return;
    if (accountPreferences.get(userId)?.notifications?.new_lead_received === false) return;
    const list = notifications.get(userId) || [];
    if (list.some(entry => entry.dedupe_key === dedupeKey)) return;
    const assignment = lead.assigned_agent_id ? `assigned to ${lead.assigned_agent || 'an advisor'}` : 'currently unassigned';
    const notification = { id: `${userId}_${dedupeKey}`, dedupe_key: dedupeKey, event_type: 'new_lead_received', title: 'New lead received', message: `${lead.full_name || 'A new lead'} received from ${source}; ${assignment}.`, related_entity_type: relatedEntityType, related_entity_id: lead.id, is_read: false, created_at: new Date().toISOString() };
    list.unshift(notification);
    notifications.set(userId, list.slice(0, 100));
    sendMemoryPush(userId, notification, relatedEntityType === 'meta_lead_staging' ? 'meta-inbox' : 'leads', lead.id);
  });
}

function addOpportunityNotInterestedNotification(lead, actor) {
  if (!lead?.id) return;
  const recipients = new Set();
  if (lead.assigned_agent_id) recipients.add(lead.assigned_agent_id);
  users.filter(user => user.status === 'active' && (user.role === 'super_admin' || (isSalesManagerScopeRole(user.role) && (!lead.assigned_team_id || user.team_id === lead.assigned_team_id)))).forEach(user => recipients.add(user.id));
  const dedupeKey = `opportunity_not_interested:${lead.id}:${lead.lifecycle_version || 1}`;
  recipients.forEach(userId => {
    const setting = (notificationSettings.get(userId) || []).find(entry => entry.event_key === 'opportunity_not_interested');
    if (setting?.in_app_enabled === false || accountPreferences.get(userId)?.notifications?.opportunity_not_interested === false) return;
    const list = notifications.get(userId) || [];
    if (list.some(entry => entry.dedupe_key === dedupeKey)) return;
    const notification = { id: `${userId}_${dedupeKey}`, dedupe_key: dedupeKey, event_type: 'opportunity_not_interested', title: 'Lead marked Not Interested', message: `${lead.full_name || 'A lead'} was marked Not Interested${actor?.full_name ? ` by ${actor.full_name}` : ''}.`, related_entity_type: 'lead', related_entity_id: lead.id, is_read: false, created_at: new Date().toISOString() };
    list.unshift(notification);
    notifications.set(userId, list.slice(0, 100));
    sendMemoryPush(userId, notification, 'leads', lead.id);
  });
}

function sendMemoryPush(userId, notification, route, entityId) {
  const devices = mobilePushTokens.get(userId) || [];
  sendExpoPushMessages(devices.map(device => ({ to: device.token, title: notification.title, body: notification.message, data: { route, notificationId: notification.id, entityId } }))).catch(error => console.error('Mobile push delivery failed:', error.message));
  const subscriptions = webPushSubscriptions.get(userId) || [];
  sendWebPushMessages(subscriptions, { title: notification.title, body: notification.message, priority: 'high', data: { route: `/${route.replace(/^\/+/, '')}`, notificationId: notification.id, entityId } }).catch(error => console.error('Browser push delivery failed:', error.message));
}

function dashboardBudgetMillions(value) {
  const match = String(value || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*M/i);
  return match ? Number(match[1]) : 0;
}

function dashboardBookingVolume(visibleLeads) {
  const total = visibleLeads.filter(item => ['Negotiation', 'Closed Won'].includes(item.status)).reduce((sum, item) => sum + dashboardBudgetMillions(item.budget), 0);
  return `PKR ${Number(total.toFixed(1))}M`;
}

function dashboardDateBuckets(bounds) {
  const start = new Date(`${bounds.startDate}T00:00:00Z`);
  const end = new Date(`${bounds.endDate}T00:00:00Z`);
  const days = Math.round((end - start) / 86400000) + 1;
  if (days > 45) {
    const buckets = [];
    const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    while (cursor <= end) {
      const monthStart = new Date(cursor);
      const monthEnd = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0));
      buckets.push({ label: cursor.toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }), start: monthStart, end: monthEnd > end ? end : monthEnd });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return buckets;
  }
  if (days > 14) {
    const buckets = [];
    const cursor = new Date(start);
    while (cursor <= end) {
      const bucketStart = new Date(cursor);
      const bucketEnd = new Date(cursor);
      bucketEnd.setUTCDate(bucketEnd.getUTCDate() + 6);
      if (bucketEnd > end) bucketEnd.setTime(end.getTime());
      const startLabel = bucketStart.toLocaleDateString('en-US', { month: 'short', day: '2-digit', timeZone: 'UTC' });
      const endLabel = bucketEnd.toLocaleDateString('en-US', { month: 'short', day: '2-digit', timeZone: 'UTC' });
      buckets.push({ label: startLabel.slice(0, 4) === endLabel.slice(0, 4) ? `${startLabel}–${endLabel.slice(4)}` : `${startLabel}–${endLabel}`, start: bucketStart, end: bucketEnd });
      cursor.setUTCDate(cursor.getUTCDate() + 7);
    }
    return buckets;
  }
  return Array.from({ length: Math.max(days, 1) }, (_, index) => {
    const date = new Date(start);
    date.setUTCDate(start.getUTCDate() + index);
    return { label: days === 1 ? 'Today' : date.toLocaleDateString('en-US', { weekday: 'short', day: '2-digit', timeZone: 'UTC' }), start: date, end: date };
  });
}

function dashboardLeadInflow(visibleLeads, bounds) {
  return dashboardDateBuckets(bounds).map(bucket => ({
    label: bucket.label,
    leads: visibleLeads.filter(item => {
      const date = reportValueDate(item.created_at || item.updated_at);
      const calendarDate = date ? reportCalendarDate(date) : '';
      return calendarDate >= bucket.start.toISOString().slice(0, 10) && calendarDate <= bucket.end.toISOString().slice(0, 10);
    }).length
  }));
}

function dashboardAgentPerformance(user, bounds) {
  const scopedAgents = users.filter(agent => agent.role === 'sales_agent' && (user.role === 'super_admin' || agent.team_id === user.team_id));
  return scopedAgents.map(agent => {
    const agentLeads = leads.filter(item => item.assigned_agent_id === agent.id && reportInRange(item.created_at || item.updated_at, bounds));
    const agentFollowUps = uniqueFollowUps(followUps.map(followUpView)).filter(item => item.assigned_agent_id === agent.id && reportInRange(`${item.due_date}T${item.due_time || '00:00'}:00+05:00`, bounds));
    const closedDeals = agentLeads.filter(item => item.status === 'Closed Won').length;
    const conversionRate = agentLeads.length ? Number(((closedDeals / agentLeads.length) * 100).toFixed(1)) : 0;
    return { agentId: agent.id, agentName: agent.full_name, teamName: userTeamName(agent.team_id), assignedLeads: agentLeads.length, contactedLeads: agentLeads.filter(item => REPORT_CONTACTED_STATUSES.includes(item.status) || item.last_contacted_at !== 'Not contacted').length, completedFollowUps: agentFollowUps.filter(item => isCompletedFollowUp(item)).length, overdueFollowUps: agentFollowUps.filter(item => item.status === 'Overdue').length, closedDeals, conversionRate, presenceStatus: userActivityStatus(agent), lastActivityAt: agent.last_activity_at || agent.last_login_at || null };
  });
}

function dashboardForUser(user, searchParams = new URLSearchParams()) {
  refreshFollowUpStatuses();
  const bounds = reportDateBounds(Object.fromEntries(searchParams.entries()));
  // HR receives company-level dashboard aggregates, but the record cards
  // below remain redacted so lead/customer/follow-up PII is never returned.
  const dashboardScopeUser = user.role === 'hr' ? { ...user, role: 'super_admin' } : user;
  const visibleLeads = leads.filter(item => canViewLead(dashboardScopeUser, item) && reportInRange(item.created_at || item.updated_at, bounds));
  const visibleCustomers = customers.filter(item => canViewCustomer(dashboardScopeUser, item) && reportInRange(item.created_at || item.updated_at, bounds));
  const visibleFollowUps = uniqueFollowUps(followUps.map(followUpView)).filter(item => canViewFollowUp(dashboardScopeUser, item) && reportInRange(`${item.due_date}T${item.due_time || '00:00'}:00+05:00`, bounds));
  const completed = visibleFollowUps.filter(item => isCompletedFollowUp(item)).length;
  const overdue = visibleFollowUps.filter(item => item.status === 'Overdue').length;
  const pending = visibleFollowUps.filter(item => ['Pending', 'Rescheduled', 'Contacted'].includes(item.status) && !item.completed_at).length;
  const closed = visibleLeads.filter(item => item.status === 'Closed Won').length;
  const sourceCounts = new Map();
  visibleLeads.forEach(item => sourceCounts.set(item.lead_source || 'Manual Entry', (sourceCounts.get(item.lead_source || 'Manual Entry') || 0) + 1));
  const totalLeads = visibleLeads.length;
  const leadSources = [...sourceCounts.entries()].sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ name, value, count: value, percentage: totalLeads ? Number(((value / totalLeads) * 100).toFixed(1)) : 0 }));
  const conversionOverview = REPORT_CONVERSION_STAGES.map(name => { const value = visibleLeads.filter(item => memoryNewProjection(item).status === name).length; return { name, value, stage: name, count: value, percentage: totalLeads ? Number(((value / totalLeads) * 100).toFixed(1)) : 0 }; });
  const todayFollowUps = user.role === 'hr' ? [] : [...visibleFollowUps].sort((a, b) => `${a.due_date} ${a.due_time}`.localeCompare(`${b.due_date} ${b.due_time}`)).slice(0, 8).map(item => ({ id: item.id, time: item.due_time, dueDate: item.due_date, customer: item.customer_name, type: item.follow_up_type, agent: item.assigned_agent, status: item.status }));
  const assignedAgentId = searchParams.get('assignedAgentId') || '';
  const recentLeads = user.role === 'hr' ? [] : [...visibleLeads].filter(item => !assignedAgentId || item.assigned_agent_id === assignedAgentId).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 8).map(item => ({ id: item.id, name: item.full_name, initials: item.initials, phone: item.phone, source: item.lead_source, interest: item.interested_in, assignedAgentId: item.assigned_agent_id, agent: item.assigned_agent, status: memoryNewProjection(item).status, created: item.created_at }));
  const base = dashboardByRole[user.role] || dashboardByRole.sales_agent;
  // The New KPI opens the lead registry, so match its received/created
  // calendar date and ownership scope (recent-list assignment is independent).
  const requestedAgent = searchParams.get('agentId') || 'all';
  const requestedTeam = searchParams.get('teamId') || 'all';
  const newLeads = leads.filter(item => canViewLead(dashboardScopeUser,item)
    && (requestedAgent === 'all' || item.assigned_agent_id === requestedAgent)
    && (requestedTeam === 'all' || item.assigned_team_id === requestedTeam)
    && (bounds.dateRange === 'all' || filterDateInRange(memoryLeadCalendarDate(item),bounds.startDate,bounds.endDate))
    && memoryNewProjection(item).is_new).length;
  const summary = { totalLeads, newLeads, hotLeads: visibleLeads.filter(item => ['Hot', 'Negotiation'].includes(item.status)).length, followUpsDue: pending, overdueFollowUps: overdue, activeCustomers: visibleCustomers.filter(item => !['Closed Won', 'Not Interested', 'Invalid'].includes(item.customer_status)).length, closedDeals: closed, conversionRate: totalLeads ? Number(((closed / totalLeads) * 100).toFixed(1)) : 0, bookingVolume: dashboardBookingVolume(visibleLeads) };
  return { ...base, scopeLabel: user.role === 'super_admin' ? 'Company-wide data' : isSalesManagerScopeRole(user.role) ? `${userTeamName(user.team_id) || 'Sales team'} · Team data` : user.role === 'hr' ? 'People operations overview' : 'My data only', summary, leadInflow: dashboardLeadInflow(visibleLeads, bounds), leadSources, conversionOverview, agentPerformance: ['sales_agent', 'hr'].includes(user.role) ? null : dashboardAgentPerformance(dashboardScopeUser, bounds), todayFollowUps, recentLeads, followUpPerformance: [{ name: 'Completed', value: completed }, { name: 'Pending', value: pending }, { name: 'Overdue', value: overdue }, { name: 'Missed', value: visibleFollowUps.filter(item => item.status === 'Missed').length }, { name: 'Rescheduled', value: visibleFollowUps.filter(item => item.status === 'Rescheduled').length }], dateRange: bounds.dateRange, meta: { generatedAt: new Date().toISOString(), timezone: REPORT_TIMEZONE, startDate: bounds.startDate, endDate: bounds.endDate } };
}

function persistenceSnapshot() {
  return {
    version: 2,
    users,
    tasks,
    goals,
    revokedSessions: [...revokedSessions.entries()],
    teams,
    userInvites: [...userInvites.entries()],
    userAuditLogs: [...userAuditLogs.entries()],
    leads,
    leadActivities: [...leadActivities.entries()],
    customers,
    customerActivities: [...customerActivities.entries()],
    customerNotes: [...customerNotes.entries()],
    customerFollowUps: [...customerFollowUps.entries()],
    followUps,
    followUpActivities: [...followUpActivities.entries()],
    followUpEvidence: [...followUpEvidence.entries()],
    followUpCommandReceipts: [...followUpCommandReceipts.entries()],
    userActivities: [...userActivities.entries()],
    systemSettings,
    accountPreferences: [...accountPreferences.entries()],
    leadStatuses,
    leadTags,
    leadSources,
    notificationDefinitions,
    notificationSettings: [...notificationSettings.entries()],
    notifications: [...notifications.entries()],
    mobilePushTokens: [...mobilePushTokens.entries()],
    webPushSubscriptions: [...webPushSubscriptions.entries()],
    activityLogs,
    webhookConnections,
    webhookLogs,
    failedWebhookLeads
  };
}

let neonSchemaPromise;
let relationalSyncQueue = Promise.resolve();
let relationalSyncQueued = false;
let relationalSyncLastQueuedAt = 0;

function queueRelationalSync() {
  if (!NEON_SQL) return;
  if (relationalSyncQueued || Date.now() - relationalSyncLastQueuedAt < 5000) return;
  relationalSyncQueued = true;
  relationalSyncLastQueuedAt = Date.now();
  relationalSyncQueue = relationalSyncQueue
    .catch(() => undefined)
    .then(() => syncCrmSnapshot(NEON_SQL, persistenceSnapshot()))
    .catch(error => console.error('CRM relational reconciliation failed:', error.message))
    .finally(() => { relationalSyncQueued = false; });
}

function ensureNeonSchema() {
  if (!NEON_SQL) return Promise.resolve();
  if (!neonSchemaPromise) {
    neonSchemaPromise = NEON_SQL`CREATE TABLE IF NOT EXISTS aureum_crm_state (id text PRIMARY KEY, version integer NOT NULL, state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`;
  }
  return neonSchemaPromise;
}

async function persistNeonState() {
  await ensureNeonSchema();
  const snapshot = JSON.stringify(persistenceSnapshot());
  await NEON_SQL`INSERT INTO aureum_crm_state (id, version, state, updated_at) VALUES (${NEON_STATE_ID}, 2, ${snapshot}::jsonb, now()) ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, state = EXCLUDED.state, updated_at = EXCLUDED.updated_at`;
}

function replaceArray(target, source) {
  if (Array.isArray(source)) target.splice(0, target.length, ...source);
}

function replaceMap(target, entries) {
  if (!Array.isArray(entries)) return;
  target.clear();
  entries.forEach(([id, value]) => target.set(id, value));
}

function applyStoredState(saved) {
  if (!saved || typeof saved !== 'object') return;
  replaceArray(users, saved.users);
  replaceArray(tasks, saved.tasks);
  replaceArray(goals, saved.goals);
  replaceMap(revokedSessions, saved.revokedSessions);
  replaceArray(teams, saved.teams);
  replaceMap(userInvites, saved.userInvites);
  replaceMap(userAuditLogs, saved.userAuditLogs);
  if (Array.isArray(saved.leads)) leads = saved.leads.map(lead => ({ ...lead, status: statusTags.normalize(lead.status) }));
  replaceMap(leadActivities, saved.leadActivities);
  if (Array.isArray(saved.customers)) customers = saved.customers.map(customer => ({ ...customer, customer_status: statusTags.normalize(customer.customer_status) }));
  replaceMap(customerActivities, saved.customerActivities);
  replaceMap(customerNotes, saved.customerNotes);
  replaceMap(customerFollowUps, saved.customerFollowUps);
  if (Array.isArray(saved.followUps)) followUps = saved.followUps;
  replaceMap(followUpActivities, saved.followUpActivities);
  replaceMap(followUpEvidence, saved.followUpEvidence);
  replaceMap(followUpCommandReceipts, saved.followUpCommandReceipts);
  replaceMap(userActivities, saved.userActivities);
  if (saved.systemSettings && typeof saved.systemSettings === 'object') {
    Object.keys(systemSettings).forEach(key => {
      if (saved.systemSettings[key] !== undefined) systemSettings[key] = saved.systemSettings[key];
    });
  }
  replaceMap(accountPreferences, saved.accountPreferences);
  const allowedAccountNotifications = new Set(ACCOUNT_NOTIFICATION_KEYS);
  for (const preferences of accountPreferences.values()) {
    if (!preferences?.notifications || typeof preferences.notifications !== 'object') continue;
    preferences.notifications = Object.fromEntries(Object.entries(preferences.notifications).filter(([key]) => allowedAccountNotifications.has(key)));
  }
  // leadStatuses uses the shared CRM status tags.
  // leadTags uses the shared CRM status tags.
  replaceArray(leadSources, saved.leadSources);
  replaceMap(notificationSettings, saved.notificationSettings);
  const activeNotificationEvents = new Set(notificationDefinitions.map(item => item.event_key));
  for (const [userId, settings] of notificationSettings) notificationSettings.set(userId, (Array.isArray(settings) ? settings : []).filter(item => activeNotificationEvents.has(item.event_key)));
  const inboundLeadDefinition = notificationDefinitions.find(item => item.event_key === 'new_lead_received');
  if (inboundLeadDefinition) users.forEach(user => { const settings = notificationSettings.get(user.id) || []; if (!settings.some(item => item.event_key === inboundLeadDefinition.event_key)) settings.push({ ...inboundLeadDefinition }); notificationSettings.set(user.id, settings); });
  replaceMap(notifications, saved.notifications);
  for (const [userId, entries] of notifications) notifications.set(userId, (Array.isArray(entries) ? entries : []).filter(item => activeNotificationEvents.has(item.event_type)));
  replaceMap(mobilePushTokens, saved.mobilePushTokens);
  replaceMap(webPushSubscriptions, saved.webPushSubscriptions);
  replaceArray(activityLogs, saved.activityLogs);
  replaceArray(webhookConnections, saved.webhookConnections);
  replaceArray(webhookLogs, saved.webhookLogs);
  replaceArray(failedWebhookLeads, saved.failedWebhookLeads);
}

function persistState() {
  if (NEON_SQL) {
    persistNeonState().catch(error => console.error('Database persistence write failed:', error.message));
    return;
  }
  if (!PERSISTENCE_ENABLED) return;
  try {
    fs.mkdirSync(path.dirname(PERSISTENCE_FILE), { recursive: true });
    const temporaryFile = `${PERSISTENCE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify(persistenceSnapshot(), null, 2), 'utf8');
    fs.renameSync(temporaryFile, PERSISTENCE_FILE);
  } catch (error) { console.error('CRM persistence write failed:', error.message); }
}
function hydratePersistentState() {
  if (NEON_SQL || !PERSISTENCE_ENABLED || !fs.existsSync(PERSISTENCE_FILE)) return;
  try {
    const saved = JSON.parse(fs.readFileSync(PERSISTENCE_FILE, 'utf8'));
    applyStoredState(saved);
  } catch (error) { console.error('CRM persistence load failed:', error.message); }
}
const userActivities = new Map(users.map(user => [user.id, [{ id: `${user.id}_activity_1`, activity_type: 'User profile active', description: `${user.full_name} is available in the Aureum workspace.`, created_at: '2026-10-08T08:00:00.000Z' }]]));

const systemSettings = {
  company: { company_name: 'Aureum Mall & Residences', crm_name: 'Aureum Sales CRM', logo_url: '', email: 'hello@aureum.com', phone: '0300-0000000', address: 'Aureum Mall & Residences, Lahore', timezone: 'Asia/Karachi', currency: 'PKR' },
  preferences: { default_lead_status: 'New', default_lead_source: 'Manual Entry', default_dashboard_range: 'This month', default_timezone: 'Asia/Karachi', default_currency: 'PKR', default_table_page_size: 25, default_follow_up_reminder_minutes: 30 },
  security: { temporary_password_expiry_hours: 72, force_password_change_first_login: true, minimum_password_length: 8, require_uppercase: true, require_lowercase: true, require_number: true, require_special_character: true, block_inactive_suspended_login: true },
  email_access: { sender_name: 'Aureum Sales CRM', sender_email: 'noreply@aureum.com', access_email_subject: 'Your Aureum CRM access', access_email_template: 'Welcome to the Aureum Sales CRM workspace. Use the secure access details provided by your administrator.', password_reset_subject: 'Your Aureum CRM password was reset', password_reset_template: 'Your temporary password has been reset. Sign in and change it immediately.', email_enabled: true }
};
const ACCOUNT_NOTIFICATION_KEYS = Object.freeze(['new_lead_assigned', 'new_lead_received', 'follow_up_due', 'follow_up_overdue', 'follow_up_completed', 'task_assigned', 'daily_digest']);
const accountPreferences = new Map(users.map(user => [user.id, {
  notifications: { new_lead_assigned: true, new_lead_received: true, follow_up_due: true, follow_up_overdue: true, follow_up_completed: true, opportunity_not_interested: true, daily_digest: false },
  appearance: { theme: 'light', compact_mode: false, sidebar_collapsed: false },
  display: { language: 'English', timezone: 'Asia/Karachi', date_format: 'DD MMM YYYY', time_format: '12-hour' }
}]));
const leadStatuses = statusTags.values.map(name => [name, statusTags.colors[name]]).map((item, index) => ({ id: `status_${String(index + 1).padStart(3, '0')}`, name: item[0], slug: item[0].toLowerCase().replace(/[^a-z0-9]+/g, '-'), color: item[1], sort_order: index + 1, is_active: true, is_default: item[0] === 'New', created_at: '2026-10-08T08:00:00.000Z', updated_at: '2026-10-08T08:00:00.000Z' }));
const customerStatuses = statusTags.values.map(name => [name, statusTags.colors[name]]).map((item, index) => ({ id: `customer_status_${String(index + 1).padStart(3, '0')}`, name: item[0], slug: item[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), color: item[1], sort_order: index + 1, is_active: true, is_default: true, created_at: '2026-10-18T00:00:00.000Z', updated_at: '2026-10-18T00:00:00.000Z' }));
const leadTags = statusTags.tagValues.map((name, index) => ({ id: `tag_${String(index + 1).padStart(3, '0')}`, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), color: index % 2 ? '#b6904f' : '#8d7658', tag_type: 'lead', is_active: true, created_at: '2026-10-08T08:00:00.000Z', updated_at: '2026-10-08T08:00:00.000Z' }));
const leadSources = ['Website', 'WhatsApp', 'Facebook', 'Sales Partner', 'Walk-in', 'Referral', 'Manual Entry'].map((name, index) => ({ id: `source_${String(index + 1).padStart(3, '0')}`, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), is_active: true, is_default: name === 'Manual Entry', created_at: '2026-10-08T08:00:00.000Z', updated_at: '2026-10-08T08:00:00.000Z' }));
const notificationDefinitions = [
  ['new_lead_assigned', 'New lead assigned'], ['new_lead_received', 'New lead received'], ['follow_up_due', 'Follow-up due'], ['follow_up_overdue', 'Follow-up overdue'], ['follow_up_completed', 'Follow-up completed'], ['task_assigned', 'Task assigned'], ['lead_status_changed', 'Lead status changed'], ['customer_note_added', 'Customer note added'], ['user_added', 'User added'], ['deal_closed_won', 'Deal closed won'], ['opportunity_not_interested', 'Not Interested outcome']
].map(([event_key, event_name]) => ({ event_key, event_name, in_app_enabled: true, email_enabled: false, whatsapp_enabled: false, sms_enabled: false }));
const notificationSettings = new Map(users.map(user => [user.id, notificationDefinitions.map(item => ({ ...item }))]));
const mobilePushTokens = new Map();
const webPushSubscriptions = new Map();
const notifications = new Map(users.map(user => [user.id, [
  { id: `${user.id}_notification_1`, event_type: 'follow_up_due', title: 'Follow-up due today', message: 'Review the next promised customer touchpoint in your workspace.', related_entity_type: 'follow_up', related_entity_id: 'followup_001', is_read: false, created_at: '2026-10-08T08:30:00.000Z' }
]]));
const activityLogs = [{ id: 'audit_001', actor_user_id: 'usr_001', entity_type: 'system', entity_id: 'settings', action_type: 'Workspace initialized', description: 'Aureum Sales CRM workspace initialized.', metadata: {}, created_at: '2026-10-08T08:00:00.000Z' }];
const permissionCatalog = [
  ['dashboard.view', 'View dashboard'], ['leads.view_all', 'View all leads'], ['leads.view_own', 'View own leads'], ['leads.create', 'Add new lead'], ['leads.assign', 'Assign leads'], ['customers.view', 'View customers'], ['followups.manage', 'Manage follow-ups'], ['reports.view', 'View reports'], ['agents.manage', 'Manage agents'], ['settings.manage', 'Access settings']
];

function addActivityLog(actorUserId, entityType, entityId, actionType, description, metadata = {}) {
  activityLogs.unshift({ id: crypto.randomUUID(), actor_user_id: actorUserId, entity_type: entityType, entity_id: entityId, action_type: actionType, description, metadata, created_at: new Date().toISOString() });
}
function addUserAudit(targetId, actorId, action, description) { const entry = { id: crypto.randomUUID(), user_id: targetId, action, description, actor_user_id: actorId, actor_name: users.find(user => user.id === actorId)?.full_name || 'Aureum workspace', created_at: new Date().toISOString() }; userAuditLogs.set(targetId, [entry, ...(userAuditLogs.get(targetId) || [])]); addActivityLog(actorId, 'user', targetId, action, description); return entry; }
function userDetailPayload(actor, target) { return { user: userManagementView(actor, target), auditLogs: (userAuditLogs.get(target.id) || []).map(userAuditView).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) }; }
function normalizeUserStatus(value) { const raw = String(value || '').trim(); return ({ Active: 'active', Inactive: 'inactive', Pending: 'pending', Suspended: 'suspended', active: 'active', inactive: 'inactive', pending: 'pending', suspended: 'suspended' })[raw] || 'active'; }
function canCreateManagedUser(actor, role) { return Boolean(actor && ['sales_manager', 'sales_agent', 'hr', 'project_manager'].includes(role) && (actor.role === 'super_admin' || (isSalesManagerScopeRole(actor.role) && role === 'sales_agent'))); }
function canManageTeam(actor, teamId) { return Boolean(actor?.role === 'super_admin' || (isSalesManagerScopeRole(actor?.role) && (!teamId || teamId === actor.team_id))); }
function sendUserAccessEmail(actor, target, action = 'access_email_sent') { const temporaryPassword = generateTemporaryPassword(); target.password_hash = passwordHash(temporaryPassword); target.must_change_password = true; target.has_temporary_password = true; target.temporary_password_expires_at = temporaryPasswordExpiry(); target.invite_status = 'Sent'; target.access_email_sent_at = new Date().toISOString(); target.updated_at = new Date().toISOString(); loginAttempts.delete(`user:${target.id}`); userInvites.set(target.id, { userId: target.id, passwordHash: target.password_hash, sentAt: target.access_email_sent_at, status: 'sent', expiresAt: target.temporary_password_expires_at }); addUserAudit(target.id, actor.id, action, `${action === 'password_reset' ? 'Temporary password reset' : 'Access email sent'} for ${target.full_name}.`); return { success: true, status: 'sent', message: 'Access email sent successfully.', sentAt: target.access_email_sent_at }; }
function settingsView() { return { company: { ...systemSettings.company }, preferences: { ...systemSettings.preferences }, security: { ...systemSettings.security }, emailAccess: { ...systemSettings.email_access } }; }
function settingSlug(name) { return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
function notificationView(item) {
  if (item?.related_entity_type === 'lead_assignment_response' &&
      ['lead_response_due_soon','lead_response_overdue'].includes(item.event_type)) {
    // Explicit allowlist for the current-authorized notification projection.
    // Never spread raw audit, customer/contact or activity details into a feed.
    const { id,event_type,title,message,related_entity_type,related_entity_id,dedupe_key,is_read,read_at,created_at,
      assignment_id,lead_id,deadline_at,assigned_at,response_state,action_required } = item;
    return { id,event_type,title,message,related_entity_type,related_entity_id,dedupe_key,is_read,read_at,created_at,
      assignment_id,lead_id,deadline_at,assigned_at,response_state,action_required:action_required===true,actor:'Aureum workspace' };
  }
  if(item?.related_entity_type==='lead_attention' && item.event_type==='lead_needs_attention'){
    // Operational legacy reminder: no assignment timestamp, guessed deadline,
    // ART response state, customer details or actor metadata in its payload.
    const {id,event_type,title,message,related_entity_type,related_entity_id,dedupe_key,is_read,read_at,created_at,lead_id,action_required}=item;
    return {id,event_type,title,message,related_entity_type,related_entity_id,dedupe_key,is_read,read_at,created_at,
      lead_id,action_required:action_required===true,actor:'Aureum workspace'};
  }
  const legacyOutcome = ['deal_closed_lost', 'opportunity_closed_lost'].includes(item?.event_type);
  if (!legacyOutcome) return { ...item, actor: users.find(user => user.id === item.actor_user_id)?.full_name || 'Aureum workspace' };
  return { ...item, event_type: 'opportunity_not_interested', title: 'Lead marked Not Interested', message: String(item.message || '').replace(/closed lost/gi, 'Not Interested'), actor: users.find(user => user.id === item.actor_user_id)?.full_name || 'Aureum workspace' };
}

const WEBHOOK_SOURCE_TYPES = ['meta_lead_ads', 'facebook_form', 'instagram_form', 'website_form', 'n8n', 'zapier_placeholder', 'make_placeholder', 'custom_webhook'];
const WEBHOOK_PLATFORMS = ['meta', 'facebook', 'instagram', 'website', 'n8n', 'zapier', 'make', 'custom'];
const WEBHOOK_STATUSES = ['Active', 'Inactive', 'Testing', 'Failed'];
const WEBHOOK_LOG_STATUSES = ['Success', 'Duplicate', 'Failed', 'Rejected', 'Unauthorized'];
const WEBHOOK_DUPLICATE_RULES = ['externalLeadId', 'idempotencyKey', 'payloadHash', 'phone', 'whatsapp', 'email'];
function webhookHash(value) { return crypto.createHash('sha256').update(String(value || '')).digest('hex'); }
function normalizeWebhookContact(value) { return String(value ?? '').trim().replace(/^=/, '').replace(/^p:/i, '').replace(/\.00$/, '').trim(); }
function canonicalWebhookSourceName(raw, connection) { const channel = String(raw.source_channel || raw.channel || '').trim().toLowerCase(); const platform = String(raw.platform || connection?.source_platform || '').trim().toLowerCase(); const requested = String(raw.lead_source || raw.source || connection?.default_lead_source || 'Webhook').trim(); if (channel.includes('instagram') || ['ig', 'instagram'].includes(platform)) return 'Instagram'; if (channel.includes('facebook') || ['fb', 'facebook', 'meta'].includes(platform) || requested.toLowerCase() === 'meta lead ads') return 'Facebook'; return requested || 'Webhook'; }
function webhookSecret() { return `aureum_wh_${crypto.randomBytes(24).toString('hex')}`; }
function maskSensitiveContact(value) { const raw = String(value || ''); if (!raw) return ''; return raw.length <= 4 ? '••••' : `${raw.slice(0, 2)}••••${raw.slice(-2)}`; }
function stableJson(value) { if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`; if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`; return JSON.stringify(value); }
function safePayloadPreview(payload) { const allowed = ['source', 'platform', 'form_name', 'form_id', 'external_lead_id', 'meta_lead_id', 'idempotency_key', 'full_name', 'name', 'city', 'area', 'interested_in', 'property_type', 'budget', 'purpose', 'buying_timeline', 'campaign_name', 'ad_name']; return Object.fromEntries(allowed.filter(key => payload?.[key] !== undefined).map(key => [key, safeText(payload[key], 240)])); }
function webhookConnectionView(connection) {
  const { secret_hash, ...safe } = connection;
  return { ...safe, connectionName: connection.connection_name, sourceType: connection.source_type, sourcePlatform: connection.source_platform, webhookUrl: connection.webhook_url, secretTokenMasked: connection.secret_token_masked || '••••••••', defaultLeadSource: connection.default_lead_source, defaultLeadStatus: connection.default_lead_status, defaultTags: connection.default_tags, defaultAssignedTeam: connection.default_assigned_team, defaultAssignedAgent: connection.default_assigned_agent, autoAssignLead: connection.auto_assign_lead, duplicateCheckRule: connection.duplicate_check_rule, fieldMappings: connection.field_mappings || {}, createdBy: connection.created_by, createdAt: connection.created_at, updatedAt: connection.updated_at, lastReceivedAt: connection.last_received_at || null, healthStatus: webhookHealth(connection) };
}
function webhookHealth(connection) { if (connection.status === 'Inactive') return 'Disabled'; if (connection.failed_attempts >= 3) return 'Failing'; if (connection.unauthorized_attempts >= 3) return 'Unauthorized Attempts Detected'; if (!connection.last_received_at) return 'No Recent Data'; return Date.now() - new Date(connection.last_received_at).getTime() <= 7 * 24 * 60 * 60 * 1000 ? 'Healthy' : 'No Recent Data'; }
function webhookConnectionById(id) { return webhookConnections.find(item => item.id === id); }
function webhookTokenMatches(connection, token) { const supplied = Buffer.from(webhookHash(token)); const expected = Buffer.from(connection?.secret_hash || ''); return Boolean(connection && token && supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected)); }
function webhookLogView(item) { return { ...item, leadName: item.lead_name || null, leadPhone: maskSensitiveContact(item.lead_phone), leadEmail: maskSensitiveContact(item.lead_email), receivedAt: item.received_at, connectionName: item.connection_name, externalLeadId: item.external_lead_id || null, sourceFormName: item.source_form_name || null, payloadPreview: item.payload_preview || {}, errorMessage: item.error_message || null, attemptNumber: item.attempt_number || 1, lastAttemptAt: item.last_attempt_at || item.received_at, retryStatus: item.retry_status || 'not_required' }; }
function webhookPayloadFields(connection, payload) {
  const raw = payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object' ? { ...payload, ...payload.data } : payload || {};
  const fullName = safeText(raw.full_name || raw.name || raw.fullName, 120);
  const phone = safeText(normalizeWebhookContact(raw.phone || raw.phone_number || raw.mobile), 32);
  const whatsapp = safeText(normalizeWebhookContact(raw.whatsapp || raw.whatsapp_number || raw.whatsapp_phone || phone), 32);
  const email = safeText(raw.email, 160).toLowerCase();
  const externalLeadId = safeText(raw.external_lead_id || raw.meta_lead_id || raw.lead_id || raw.id, 160);
  const idempotencyKey = safeText(raw.idempotency_key || raw.idempotencyKey || raw.event_id, 160);
  const payloadHash = safeText(raw.payload_hash, 160) || webhookHash(stableJson(raw));
  const sourceFormName = safeText(raw.source_form || raw.source_form_name || raw.form_name || raw.formName, 160);
  return { raw, fullName, phone, whatsapp, email, externalLeadId, idempotencyKey, payloadHash, sourceFormName, sourcePlatform: safeText(raw.platform || connection.source_platform, 40), city: safeText(raw.city, 80), area: safeText(raw.area, 80), interestedIn: safeText(raw.interested_in || raw.interest, 160), propertyType: safeText(raw.property_type, 80), budget: safeText(raw.budget, 80), purpose: safeText(raw.purpose, 80), buyingTimeline: safeText(raw.buying_timeline, 80), notes: safeText(raw.message || raw.notes, 2000), campaignName: safeText(raw.campaign_name || raw.campaign, 160), formId: safeText(raw.form_id, 160), receivedAt: raw.received_at || raw.created_time || new Date().toISOString() };
}
function findWebhookDuplicate(fields) {
  const matches = (lead, field, value) => Boolean(value && String(lead[field] || '').toLowerCase() === String(value).toLowerCase());
  return leads.find(lead => matches(lead, 'external_lead_id', fields.externalLeadId) || matches(lead, 'idempotency_key', fields.idempotencyKey) || matches(lead, 'payload_hash', fields.payloadHash) || matches(lead, 'phone', fields.phone) || matches(lead, 'whatsapp_number', fields.whatsapp) || matches(lead, 'email', fields.email));
}
function createWebhookLog(connection, status, result, fields, errorMessage = '', lead = null, actorId = 'system') {
  const entry = { id: `whlog_${crypto.randomUUID().slice(0, 10)}`, connection_id: connection?.id || null, connection_name: connection?.connection_name || 'Unknown connection', source: connection?.default_lead_source || fields?.sourcePlatform || 'Webhook', platform: connection?.source_platform || fields?.sourcePlatform || 'custom', received_at: new Date().toISOString(), lead_id: lead?.id || null, lead_name: lead?.full_name || fields?.fullName || null, lead_phone: lead?.phone || fields?.phone || null, lead_email: lead?.email || fields?.email || null, status, result: safeText(result, 240), error_message: safeText(errorMessage, 500), external_lead_id: fields?.externalLeadId || null, source_form_name: fields?.sourceFormName || null, payload_preview: safePayloadPreview(fields?.raw || {}), attempt_number: 1, last_attempt_at: new Date().toISOString(), retry_status: status === 'Failed' ? 'eligible' : 'not_required', actor_id: actorId };
  webhookLogs.unshift(entry);
  if (connection) { connection.last_received_at = entry.received_at; if (status === 'Failed') connection.failed_attempts = (connection.failed_attempts || 0) + 1; if (status === 'Unauthorized') connection.unauthorized_attempts = (connection.unauthorized_attempts || 0) + 1; if (status === 'Success' || status === 'Duplicate') connection.failed_attempts = 0; connection.updated_at = entry.received_at; }
  return entry;
}
function saveFailedWebhook(connection, payload, fields, reason) { const item = { id: `failed_wh_${crypto.randomUUID().slice(0, 10)}`, connection_id: connection?.id || null, connection_name: connection?.connection_name || 'Unknown connection', received_at: new Date().toISOString(), reason: safeText(reason, 500), normalized_preview: { fullName: fields?.fullName || '', phone: fields?.phone || '', email: fields?.email || '', source: connection?.default_lead_source || 'Webhook' }, payload_preview: safePayloadPreview(payload), payload: payload && typeof payload === 'object' ? JSON.parse(JSON.stringify(payload)) : {}, converted: false, converted_lead_id: null }; failedWebhookLeads.unshift(item); return item; }
function ingestWebhookLead(connection, payload, options = {}) {
  const fields = webhookPayloadFields(connection, payload);
  if (!fields.fullName && !fields.phone && !fields.email) { const failed = saveFailedWebhook(connection, payload, fields, 'Payload must include a name, phone, or email.'); createWebhookLog(connection, 'Rejected', 'Payload missing contact identity', fields, 'Missing contact identity', null, options.actorId); return { ok: false, statusCode: 422, error: 'Payload does not contain a usable lead identity.', fields, failed }; }
  const duplicate = findWebhookDuplicate(fields);
  if (duplicate) { if (!options.dryRun) addLeadActivity(duplicate.id, options.actorId || 'system', 'Duplicate webhook received', `Duplicate inbound lead matched existing record ${duplicate.id}.`, { connection_id: connection.id, external_lead_id: fields.externalLeadId || undefined }); createWebhookLog(connection, 'Duplicate', 'Matched existing lead; no duplicate created', fields, '', duplicate, options.actorId); return { ok: true, duplicate: true, lead: leadView(duplicate), fields }; }
  if (options.dryRun) return { ok: true, duplicate: false, fields, preview: { full_name: fields.fullName || 'Inbound lead', phone: fields.phone, email: fields.email, source: connection.default_lead_source, status: connection.default_lead_status, tags: connection.default_tags } };
  const assigned = connection.auto_assign_lead ? users.find(item => item.id === connection.default_assigned_agent && item.status === 'active' && ['sales_agent', 'sales_manager'].includes(item.role)) : null;
  const tags = stripNewTags([...new Set([...(connection.default_tags || []), 'Imported Lead', 'Webhook Lead', connection.source_platform === 'meta' ? 'Meta Lead' : ''].filter(Boolean))].slice(0, 20));
  const lead = { id: `lead_${String(leads.length + 1).padStart(3, '0')}`, full_name: fields.fullName || 'Inbound lead', initials: (fields.fullName || 'Inbound lead').split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase(), phone: fields.phone || fields.whatsapp || '', whatsapp_number: fields.whatsapp || fields.phone || '', email: fields.email, city: fields.city, area: fields.area, interested_in: fields.interestedIn || 'Not specified', property_type: fields.propertyType || 'Not specified', budget: fields.budget || 'Not specified', preferred_location: '', purpose: fields.purpose || 'Not specified', buying_timeline: fields.buyingTimeline || 'Not specified', financing_required: false, lead_source: canonicalWebhookSourceName(fields.raw, connection), status: connection.default_lead_status || 'New', priority: 'Medium', tags, assigned_agent_id: assigned?.id || null, assigned_agent: assigned?.full_name || 'Unassigned', assigned_team_id: assigned?.team_id || null, created_by: 'system', last_contacted_at: 'Not contacted', next_follow_up_at: 'Not scheduled', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), is_imported: true, imported_from: connection.source_platform, webhook_connection_id: connection.id, external_lead_id: fields.externalLeadId || null, idempotency_key: fields.idempotencyKey || null, payload_hash: fields.payloadHash, source_platform: fields.sourcePlatform, source_form_id: fields.formId || null, source_form_name: fields.sourceFormName || null, source_form: fields.sourceFormName || null, campaign_name: fields.campaignName || null, webhook_received_at: new Date().toISOString(), duplicate_checked: true };
  leads.unshift(lead); leadActivities.set(lead.id, []); addLeadActivity(lead.id, options.actorId || 'system', 'Webhook lead created', `Lead imported from ${connection.connection_name}.`, { connection_id: connection.id, source_form_name: fields.sourceFormName || undefined }); addNewLeadNotifications(lead, connection.source_platform === 'meta' ? 'Meta Lead Ads' : connection.connection_name); persistState(); createWebhookLog(connection, 'Success', 'Lead created from webhook payload', fields, '', lead, options.actorId); return { ok: true, duplicate: false, lead: leadView(lead), fields };
}

const demoWebhookSecretHash = webhookHash('aureum-demo-webhook-secret');
webhookConnections.push({ id: 'wh_demo_meta', connection_name: 'Meta Lead Ads · Demo intake', source_type: 'meta_lead_ads', source_platform: 'meta', webhook_url: '/api/webhooks/leads/wh_demo_meta', secret_hash: demoWebhookSecretHash, secret_token_masked: '••••••••', status: 'Inactive', default_lead_source: 'Meta Lead Ads', default_lead_status: 'New', default_tags: ['Meta Lead', 'Imported Lead'], default_assigned_team: null, default_assigned_agent: null, auto_assign_lead: false, duplicate_check_rule: 'externalLeadId', field_mappings: {}, failed_attempts: 0, unauthorized_attempts: 0, created_by: 'usr_001', created_at: '2026-10-08T08:00:00.000Z', updated_at: '2026-10-08T08:00:00.000Z' });

function reportUsersFor(user) { const companyScope = ['super_admin', 'hr'].includes(user.role); return users.filter(item => ['sales_agent', 'sales_manager'].includes(item.role) && (user.role === 'sales_agent' ? String(item.id) === String(user.id) : companyScope || item.team_id === user.team_id)); }
function reportRowsFor(user) {
  return reportUsersFor(user).map(agent => {
    const agentLeads = leads.filter(lead => lead.assigned_agent_id === agent.id);
    const agentFollowUps = uniqueFollowUps(followUps.map(followUpView)).filter(item => item.assigned_agent_id === agent.id);
    const closed = agentLeads.filter(lead => lead.status === 'Closed Won').length;
    const contacted = agentLeads.filter(lead => !['New', 'Not contacted'].includes(lead.status) && lead.last_contacted_at !== 'Not contacted').length;
    const overdue = agentFollowUps.filter(item => item.status === 'Overdue').length;
    const completed = agentFollowUps.filter(item => isCompletedFollowUp(item)).length;
    const conversion = agentLeads.length ? Number(((closed / agentLeads.length) * 100).toFixed(1)) : 0;
    const performance = conversion >= 20 && overdue <= 1 ? 'Excellent' : conversion >= 12 && overdue <= 2 ? 'Good' : conversion > 0 ? 'Average' : 'Needs Attention';
    return { id: agent.id, name: agent.full_name, initials: agent.full_name.split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase(), email: agent.email, phone: agent.phone, role: agent.role, team: agent.team_id || 'Unassigned', status: agent.status, assignedLeads: agentLeads.length, activeLeads: agentLeads.filter(lead => !['Closed Won', 'Not Interested', 'Invalid'].includes(lead.status)).length, contactedLeads: contacted, hotLeads: agentLeads.filter(lead => ['Hot', 'Negotiation'].includes(lead.status)).length, followUpsCompleted: completed, followUpsDue: agentFollowUps.filter(item => ['Pending', 'Rescheduled', 'Contacted'].includes(item.status) && !item.completed_at).length, overdueFollowUps: overdue, closedDeals: closed, lostLeads: agentLeads.filter(lead => ['Not Interested', 'Invalid'].includes(lead.status)).length, conversionRate: `${conversion}%`, performance, lastActivity: agent.last_login_at || 'Today' };
  });
}

function agentInScope(actor, target) { return Boolean(actor && target && (['super_admin', 'hr'].includes(actor.role) || ['sales_manager', 'project_manager'].includes(actor.role) && target.team_id === actor.team_id)); }
function agentView(actor, target) { const row = reportRowsFor(actor).find(item => item.id === target.id) || {}; return { ...publicUser(target), ...row }; }

const REPORT_TIMEZONE = 'Asia/Karachi';
const REPORT_LEAD_STATUSES = statusTags.values;
const REPORT_CUSTOMER_STATUSES = statusTags.values;
const REPORT_FOLLOWUP_STATUSES = ['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'];
const REPORT_CONTACTED_STATUSES = statusTags.values.filter(status => !['New', 'No Response', 'Invalid'].includes(status));
const REPORT_ACTIVE_CUSTOMER_STATUSES = ["New","Contacted","Hot","Cold","Follow-up","Visit Scheduled","Visit Completed","Negotiation","No Response"];
const REPORT_CONVERSION_STAGES = ["New","Contacted","Follow-up","Visit Scheduled","Visit Completed","Negotiation","Closed Won"];
function reportRound(value) { return Number(Number(value || 0).toFixed(1)); }
function reportDateParts(value = new Date()) { const parts = new Intl.DateTimeFormat('en-US', { timeZone: REPORT_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value); return Object.fromEntries(parts.filter(item => item.type !== 'literal').map(item => [item.type, item.value])); }
function reportCalendarDate(value) { const testDate = process.env.NODE_ENV === 'test' && /^\d{4}-\d{2}-\d{2}$/.test(String(process.env.AUREUM_TEST_REPORT_DATE || '')) ? new Date(`${process.env.AUREUM_TEST_REPORT_DATE}T12:00:00+05:00`) : new Date(); const parts = reportDateParts(value || testDate); return `${parts.year}-${parts.month}-${parts.day}`; }
function reportLocalDateTime(date, endOfDay = false) { return new Date(`${date}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:00`); }
function reportDateBounds(params = {}) { const range = params.dateRange || 'this_month'; const today = reportCalendarDate(); const todayDate = new Date(`${today}T00:00:00Z`); let start = today; let end = today; if (range === 'yesterday') { const previous = new Date(todayDate); previous.setUTCDate(previous.getUTCDate() - 1); start = end = previous.toISOString().slice(0, 10); } else if (range === 'this_week') { const mondayOffset = (todayDate.getUTCDay() + 6) % 7; const monday = new Date(todayDate); monday.setUTCDate(monday.getUTCDate() - mondayOffset); const sunday = new Date(monday); sunday.setUTCDate(sunday.getUTCDate() + 6); start = monday.toISOString().slice(0, 10); end = sunday.toISOString().slice(0, 10); } else if (range === 'all') { start = '1970-01-01'; end = '2999-12-31'; } else if (range === 'this_month' || !['today', 'last_month', 'custom'].includes(range)) { start = `${today.slice(0, 7)}-01`; const next = new Date(`${start}T00:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 1); next.setUTCDate(0); end = next.toISOString().slice(0, 10); } else if (range === 'last_month') { const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); first.setUTCMonth(first.getUTCMonth() - 1); const last = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); last.setUTCDate(0); start = first.toISOString().slice(0, 10); end = last.toISOString().slice(0, 10); } else if (range === 'custom') { start = /^\d{4}-\d{2}-\d{2}$/.test(params.startDate || '') ? params.startDate : today; end = /^\d{4}-\d{2}-\d{2}$/.test(params.endDate || '') ? params.endDate : start; if (end < start) [start, end] = [end, start]; } return { startDateTime: reportLocalDateTime(start), endDateTime: reportLocalDateTime(end, true), startDate: start, endDate: end, timezone: REPORT_TIMEZONE, dateRange: range }; }
function reportValueDate(value, fallbackTime = '00:00') { if (!value) return null; const raw = String(value); if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return reportLocalDateTime(raw); if (/^\d{4}-\d{2}-\d{2} · \d{2}:\d{2}$/.test(raw)) return reportLocalDateTime(raw.slice(0, 10), false); if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) return new Date(raw); const iso = new Date(raw); return Number.isNaN(iso.getTime()) ? null : iso; }
function reportInRange(value, bounds) { const date = reportValueDate(value); return Boolean(date && date >= bounds.startDateTime && date <= bounds.endDateTime); }
function filterRecordDate(value) { const raw = String(value || ''); if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10); const date = new Date(raw); return Number.isNaN(date.getTime()) ? '' : reportCalendarDate(date); }
function filterDateInRange(value, dateFrom, dateTo) { const date = filterRecordDate(value); const valid = item => /^\d{4}-\d{2}-\d{2}$/.test(String(item || '')); const hasStart = valid(dateFrom); const hasEnd = valid(dateTo); if (!hasStart && !hasEnd) return true; if (!date || (hasStart && date < dateFrom) || (hasEnd && date > dateTo)) return false; return true; }
function hasCompanyReportScope(user) { return ['super_admin', 'hr'].includes(user?.role); }
function reportAggregateScopeUser(user) { return user?.role === 'hr' ? { ...user, role: 'super_admin' } : user; }
function reportScopedAgents(user, params) { const teamId = ['sales_manager', 'project_manager'].includes(user.role) ? user.team_id : (params.teamId && params.teamId !== 'all' ? params.teamId : ''); const requestedAgent = params.agentId && params.agentId !== 'all' ? params.agentId : ''; return reportUsersFor(user).filter(agent => (!teamId || agent.team_id === teamId) && (!requestedAgent || agent.id === requestedAgent)); }
function reportAgentRow(user, agent, bounds, params = {}) {
  const leadStatus = params.leadStatus && params.leadStatus !== 'all' ? params.leadStatus : '';
  const leadSource = params.leadSource && params.leadSource !== 'all' ? params.leadSource : '';
  const followUpStatus = params.followUpStatus && params.followUpStatus !== 'all' ? params.followUpStatus : '';
  const agentLeads = leads.filter(item => item.assigned_agent_id === agent.id && reportInRange(item.created_at || item.updated_at, bounds) && (!leadStatus || memoryNewProjection(item).status === leadStatus) && (!leadSource || item.lead_source === leadSource)); const agentCustomers = customers.filter(item => item.assigned_agent_id === agent.id && reportInRange(item.created_at || item.updated_at, bounds)); const agentFollowUps = uniqueFollowUps(followUps.map(followUpView)).filter(item => item.assigned_agent_id === agent.id && reportInRange(`${item.due_date}T${item.due_time || '00:00'}:00+05:00`, bounds) && (!followUpStatus || item.status === followUpStatus)); const closed = agentLeads.filter(item => item.status === 'Closed Won').length; const contacted = agentLeads.filter(item => Boolean(item.last_contacted_at && item.last_contacted_at !== 'Not contacted') || REPORT_CONTACTED_STATUSES.includes(item.status)).length; return { agentId: agent.id, agentName: agent.full_name, agentRole: agent.role === 'sales_manager' ? 'Sales Manager' : 'Sales Executive', teamId: agent.team_id || undefined, teamName: agent.team_id === 'team_a' || agent.team_id === 'team_b' ? 'Sales Team A' : 'Leadership', status: agent.status === 'active' ? 'Active' : 'Inactive', assignedLeads: agentLeads.length, contactedLeads: contacted, hotLeads: agentLeads.filter(item => item.status === 'Hot').length, warmLeads: agentLeads.filter(item => item.status === 'Contacted').length, coldLeads: agentLeads.filter(item => item.status === 'Cold').length, followUpsAssigned: agentFollowUps.length, followUpsCompleted: agentFollowUps.filter(item => isCompletedFollowUp(item)).length, overdueFollowUps: agentFollowUps.filter(item => item.status === 'Overdue').length, missedFollowUps: agentFollowUps.filter(item => item.status === 'Missed').length, totalCustomers: agentCustomers.length, activeCustomers: agentCustomers.filter(item => REPORT_ACTIVE_CUSTOMER_STATUSES.includes(item.customer_status)).length, bookingInterestedCustomers: agentCustomers.filter(item => item.customer_status === 'Hot').length, closedDeals: closed, lostLeads: agentLeads.filter(item => item.status === 'Not Interested').length, conversionRate: agentLeads.length ? reportRound((closed / agentLeads.length) * 100) : 0, lastActivityAt: agent.updated_at || agent.created_at || new Date().toISOString() };
}
function reportHourlyActivityFor(scopedAgents, bounds) {
  const agentIds = new Set(scopedAgents.map(agent => agent.id));
  const counts = new Map(scopedAgents.map(agent => [agent.id, Array(24).fill(0)]));
  const hourFormatter = new Intl.DateTimeFormat('en-US', { timeZone: REPORT_TIMEZONE, hour: '2-digit', hourCycle: 'h23' });
  for (const entries of leadActivities.values()) {
    for (const activity of entries || []) {
      const agentId = activity.user_id || activity.actor_user_id;
      if (!agentIds.has(agentId) || !reportInRange(activity.created_at, bounds)) continue;
      const hour = Number(hourFormatter.formatToParts(new Date(activity.created_at)).find(part => part.type === 'hour')?.value);
      if (Number.isInteger(hour) && hour >= 0 && hour < 24) counts.get(agentId)[hour] += 1;
    }
  }
  return {
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    timezone: REPORT_TIMEZONE,
    agents: scopedAgents.map(agent => ({ agentId: agent.id, agentName: agent.full_name, activityByHour: counts.get(agent.id), totalActivities: counts.get(agent.id).reduce((total, count) => total + count, 0) }))
  };
}
function reportResponseFor(user, searchParams = new URLSearchParams()) {
  refreshFollowUpStatuses(); const params = Object.fromEntries(searchParams.entries()); const bounds = reportDateBounds(params); const reportUser = reportAggregateScopeUser(user); const scopedAgents = reportScopedAgents(user, params); const agentIds = new Set(scopedAgents.map(item => item.id)); const visibleLeads = leads.filter(item => canViewLead(reportUser, item) && agentIds.has(item.assigned_agent_id) && reportInRange(item.created_at || item.updated_at, bounds)); const visibleCustomers = customers.filter(item => canViewCustomer(reportUser, item) && agentIds.has(item.assigned_agent_id) && reportInRange(item.created_at || item.updated_at, bounds)); const visibleFollowUps = uniqueFollowUps(followUps.map(followUpView)).filter(item => canViewFollowUp(reportUser, item) && agentIds.has(item.assigned_agent_id) && reportInRange(`${item.due_date}T${item.due_time || '00:00'}:00+05:00`, bounds)); const rows = scopedAgents.map(agent => reportAgentRow(user, agent, bounds)); const total = key => rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0); const closedWon = visibleLeads.filter(item => item.status === 'Closed Won').length; const leadSummary = { totalLeads: visibleLeads.length, newLeads: visibleLeads.filter(item => memoryNewProjection(item).is_new).length, contactedLeads: visibleLeads.filter(item => Boolean(item.last_contacted_at && item.last_contacted_at !== 'Not contacted') || REPORT_CONTACTED_STATUSES.includes(item.status)).length, hotLeads: visibleLeads.filter(item => item.status === 'Hot').length, warmLeads: visibleLeads.filter(item => item.status === 'Contacted').length, coldLeads: visibleLeads.filter(item => item.status === 'Cold').length, closedWon, notInterested: visibleLeads.filter(item => item.status === 'Not Interested').length, conversionRate: visibleLeads.length ? reportRound((closedWon / visibleLeads.length) * 100) : 0 }; const customerSummary = { totalCustomers: visibleCustomers.length, activeCustomers: visibleCustomers.filter(item => REPORT_ACTIVE_CUSTOMER_STATUSES.includes(item.customer_status)).length, hotCustomers: visibleCustomers.filter(item => item.customer_status === 'Hot').length, bookingInterestedCustomers: visibleCustomers.filter(item => item.customer_status === 'Hot').length, closedCustomers: visibleCustomers.filter(item => item.customer_status === 'Closed Won').length, notInterestedCustomers: visibleCustomers.filter(item => item.customer_status === 'Not Interested').length }; const followUpSummary = { totalFollowUps: visibleFollowUps.length, todaysFollowUps: visibleFollowUps.filter(item => item.due_date === reportCalendarDate()).length, completedFollowUps: visibleFollowUps.filter(item => isCompletedFollowUp(item)).length, overdueFollowUps: visibleFollowUps.filter(item => item.status === 'Overdue').length, missedFollowUps: visibleFollowUps.filter(item => item.status === 'Missed').length, rescheduledFollowUps: visibleFollowUps.filter(item => item.status === 'Rescheduled').length, completionRate: visibleFollowUps.length ? reportRound((visibleFollowUps.filter(item => isCompletedFollowUp(item)).length / visibleFollowUps.length) * 100) : 0 }; const summary = { totalAgents: rows.length, assignedLeads: total('assignedLeads'), contactedLeads: total('contactedLeads'), hotLeads: total('hotLeads'), followUpsCompleted: total('followUpsCompleted'), overdueFollowUps: total('overdueFollowUps'), closedDeals: total('closedDeals'), lostLeads: total('lostLeads'), conversionRate: total('assignedLeads') ? reportRound((total('closedDeals') / total('assignedLeads')) * 100) : 0 }; const chart = (items, value) => items.map(item => ({ label: item, value: visibleLeads.filter(lead => value(lead) === item).length })); const conversionOverview = REPORT_CONVERSION_STAGES.map(stage => ({ stage, count: visibleLeads.filter(item => memoryNewProjection(item).status === stage).length, percentage: visibleLeads.length ? reportRound((visibleLeads.filter(item => memoryNewProjection(item).status === stage).length / visibleLeads.length) * 100) : 0 })); return { role: user.role, scope: hasCompanyReportScope(user) ? 'company' : 'team', dateRange: bounds.dateRange, summary, agentReports: rows, hourlyActivity: reportHourlyActivityFor(scopedAgents, bounds), leadReport: leadSummary, customerReport: customerSummary, followUpReport: followUpSummary, charts: { conversionOverview, leadSourcePerformance: chart([...new Set(visibleLeads.map(item => item.lead_source))], item => item.lead_source), followUpStatusPerformance: REPORT_FOLLOWUP_STATUSES.map(status => ({ label: status, value: visibleFollowUps.filter(item => item.status === status).length })), agentConversionPerformance: rows.map(row => ({ label: row.agentName, value: row.conversionRate })) }, meta: { generatedAt: new Date().toISOString(), timezone: REPORT_TIMEZONE, currency: 'PKR' }, filters: { teams: [...new Set(scopedAgents.map(item => item.teamId).filter(Boolean))], agents: scopedAgents.map(item => ({ id: item.id, name: item.full_name, teamId: item.team_id })) } };
}

function salesActivityResponseFor(user, searchParams = new URLSearchParams()) {
  refreshFollowUpStatuses();
  const filters = validateReportFilters(Object.fromEntries(searchParams.entries()), { leadStatuses: statusTags.values });
  const bounds = salesReportDateBounds(filters);
  const insideRange = value => {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && timestamp >= Date.parse(bounds.startUtc) && timestamp < Date.parse(bounds.endUtcExclusive);
  };
  const reportUser = reportAggregateScopeUser(user);
  const scopedAgents = reportScopedAgents(user, filters);
  const agentIds = new Set(scopedAgents.map(agent => String(agent.id)));
  const eligibleLeads = leads.filter(lead => canViewLead(reportUser, lead)
    && agentIds.has(String(lead.assigned_agent_id))
    && (filters.leadStatus === 'all' || memoryNewProjection(lead).status === filters.leadStatus)
    && (filters.leadSource === 'all' || lead.lead_source === filters.leadSource)
    && (filters.clientType === 'all' || clientTypeForPhone(lead.phone || lead.whatsapp_number) === filters.clientType)
    && (filters.city === 'all' || String(lead.city || '').trim().toLowerCase() === filters.city.trim().toLowerCase()));
  const activityEligibleLeads = leads.filter(lead => canViewLead(reportUser, lead)
    && (filters.leadStatus === 'all' || memoryNewProjection(lead).status === filters.leadStatus)
    && (filters.leadSource === 'all' || lead.lead_source === filters.leadSource)
    && (filters.clientType === 'all' || clientTypeForPhone(lead.phone || lead.whatsapp_number) === filters.clientType)
    && (filters.city === 'all' || String(lead.city || '').trim().toLowerCase() === filters.city.trim().toLowerCase()));
  const visibleLeads = eligibleLeads.filter(lead => insideRange(lead.received_at || lead.created_at || lead.updated_at));
  const leadIds = new Set(visibleLeads.map(lead => String(lead.id)));
  const activityLeadIds = new Set(activityEligibleLeads.map(lead => String(lead.id)));
  const visibleFollowUps = uniqueFollowUps(followUps.map(followUpView)).filter(item => canViewFollowUp(reportUser, item)
    && agentIds.has(String(item.assigned_agent_id))
    && (!item.lead_id || leadIds.has(String(item.lead_id)))
    && insideRange(`${item.due_date}T${item.due_time || '00:00'}:00+05:00`)
    && (filters.followUpStatus === 'all' || item.status === filters.followUpStatus));
  const activities = [];
  const workingActivities = [];
  const hasActivityDimensionFilters = [filters.leadStatus, filters.leadSource, filters.clientType, filters.city].some(value => value !== 'all');
  for (const [leadId, entries] of leadActivities.entries()) {
    for (const activity of entries || []) {
      const agentId = String(activity.user_id || activity.actor_user_id || '');
      if (!agentIds.has(agentId) || !insideRange(activity.created_at)) continue;
      const attributed = { ...activity, lead_id: leadId, agent_id: agentId };
      if (!hasActivityDimensionFilters || activityLeadIds.has(String(leadId))) workingActivities.push(attributed);
      if (activityLeadIds.has(String(leadId))) activities.push(attributed);
    }
  }
  const cohortActivities = activities.filter(activity => leadIds.has(String(activity.lead_id)));
  const cohortMetrics = activityMetrics(cohortActivities, visibleLeads);
  const periodMetrics = activityMetrics(activities, eligibleLeads);
  const workingActivity = workingActivitySnapshot(workingActivities, { timezone: REPORT_TIMEZONE });
  const statuses = ['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'];
  const followUpHealth = Object.fromEntries(statuses.map(status => [status, visibleFollowUps.filter(item => item.status === status).length]));
  const leadOverview = {
    total: visibleLeads.length,
    New: visibleLeads.filter(lead => memoryNewProjection(lead).is_new).length,
    Contacted: visibleLeads.filter(lead => lead.status === 'Contacted').length,
    Hot: visibleLeads.filter(lead => lead.status === 'Hot').length,
    'Follow-up': visibleLeads.filter(lead => lead.status === 'Follow-up').length,
    'Closed Won': visibleLeads.filter(lead => lead.status === 'Closed Won').length,
    'Not Interested': visibleLeads.filter(lead => lead.status === 'Not Interested').length
  };
  const nextContactPerformance = {
    total: visibleFollowUps.length,
    due: followUpHealth.Pending + followUpHealth.Contacted,
    completed: followUpHealth.Completed,
    overdue: followUpHealth.Overdue,
    missed: followUpHealth.Missed,
    rescheduled: followUpHealth.Rescheduled,
    cancelled: followUpHealth.Cancelled,
    completionRate: visibleFollowUps.length ? Number(((followUpHealth.Completed / visibleFollowUps.length) * 100).toFixed(1)) : 0
  };
  const conversionSnapshot = {
    assigned: visibleLeads.length,
    contacted: cohortMetrics.contactedLeads,
    closedWon: leadOverview['Closed Won'],
    notInterested: leadOverview['Not Interested'],
    contactRate: cohortMetrics.contactCoveragePercent,
    winRate: visibleLeads.length ? Number(((leadOverview['Closed Won'] / visibleLeads.length) * 100).toFixed(1)) : 0
  };
  const rows = scopedAgents.map(agent => {
    const agentLeads = visibleLeads.filter(lead => String(lead.assigned_agent_id) === String(agent.id));
    const agentEligibleLeads = eligibleLeads.filter(lead => String(lead.assigned_agent_id) === String(agent.id));
    const agentFollowUps = visibleFollowUps.filter(item => String(item.assigned_agent_id) === String(agent.id));
    const agentActivities = activities.filter(activity => String(activity.agent_id) === String(agent.id));
    const agentCohortActivities = agentActivities.filter(activity => leadIds.has(String(activity.lead_id)));
    const agentCohortMetrics = activityMetrics(agentCohortActivities, agentLeads);
    const agentPeriodMetrics = activityMetrics(agentActivities, agentEligibleLeads);
    return {
      agentId: agent.id,
      agentName: agent.full_name,
      agentRole: agent.role === 'sales_manager' ? 'Sales Manager' : 'Sales Agent',
      teamId: agent.team_id || null,
      teamName: agent.team_id === 'team_a' || agent.team_id === 'team_b' ? 'Sales Team A' : agent.team_id || 'Unassigned',
      status: agent.status === 'active' ? 'Active' : 'Inactive',
      assignedLeads: agentLeads.length,
      contactedLeads: agentCohortMetrics.contactedLeads,
      contactCoveragePercent: agentCohortMetrics.contactCoveragePercent,
      responseSlaRatePercent: agentCohortMetrics.responseSlaRatePercent,
      averageResponseSeconds: agentCohortMetrics.averageResponseSeconds,
      responseSlaSeconds: agentCohortMetrics.responseSlaSeconds,
      overdueFollowUps: agentFollowUps.filter(item => item.status === 'Overdue').length,
      closedWonCount: agentLeads.filter(lead => lead.status === 'Closed Won').length,
      notInterestedCount: agentLeads.filter(lead => lead.status === 'Not Interested').length,
      totalActivities: agentPeriodMetrics.total,
      lastActivityAt: agentPeriodMetrics.lastActivityAt
    };
  });
  const agents = sortAgentRows(rows, filters.sortBy, filters.sortDirection);
  const teamIds = [...new Set(scopedAgents.map(agent => agent.team_id).filter(Boolean))];
  const generatedAt = new Date().toISOString();
  return {
    reportType: 'sales_activity',
    snapshotId: snapshotIdentity(),
    sequence: Date.now(),
    generatedAt,
    evaluatedAt: generatedAt,
    timezone: REPORT_TIMEZONE,
    filters: { ...filters, startDate: bounds.startDate, endDate: bounds.endDate, teams: teamIds, teamLabels: Object.fromEntries(teamIds.map(teamId => [teamId, teamId === 'team_a' || teamId === 'team_b' ? 'Sales Team A' : teamId])), agents: scopedAgents.map(agent => ({ id: agent.id, name: agent.full_name, teamId: agent.team_id })), cities: [...new Set(visibleLeads.map(lead => lead.city).filter(Boolean))].sort() },
    normalizedBounds: { startUtc: bounds.startUtc, endUtcExclusive: bounds.endUtcExclusive },
    scope: { role: user.role, scopeType: hasCompanyReportScope(user) ? 'company' : user.role === 'sales_agent' ? 'assigned' : 'team', teamIds, agentIds: scopedAgents.map(agent => agent.id), label: hasCompanyReportScope(user) ? 'Company report' : user.role === 'sales_agent' ? 'My report' : 'Sales team report' },
    summary: { assignedLeads: visibleLeads.length, contactedLeads: cohortMetrics.contactedLeads, contactCoveragePercent: cohortMetrics.contactCoveragePercent, responseSlaRatePercent: cohortMetrics.responseSlaRatePercent, averageResponseSeconds: cohortMetrics.averageResponseSeconds, responseSlaSeconds: cohortMetrics.responseSlaSeconds, overdueFollowUps: followUpHealth.Overdue, closedWonCount: visibleLeads.filter(lead => lead.status === 'Closed Won').length, notInterestedCount: visibleLeads.filter(lead => lead.status === 'Not Interested').length, totalActivities: periodMetrics.total, completedFollowUps: followUpHealth.Completed, missedFollowUps: followUpHealth.Missed, rescheduledFollowUps: followUpHealth.Rescheduled },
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
    source: { type: 'source_query', metricVersion: 'sales-activity-v1', generatedFrom: ['leads', 'followUps', 'leadActivities'] }
  };
}
function reportAgentDetailFor(user, agentId, searchParams) {
  const scopedParams = new URLSearchParams(searchParams);
  scopedParams.set('agentId', agentId);
  const report = salesActivityResponseFor(user, scopedParams);
  const agent = report.agents.find(item => String(item.agentId) === String(agentId));
  if (!agent) return null;
  const bounds = salesReportDateBounds(report.filters);
  const insideRange = value => {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && timestamp >= Date.parse(bounds.startUtc) && timestamp < Date.parse(bounds.endUtcExclusive);
  };
  const eligibleLeadRows = leads.filter(item => canViewLead(user, item)
    && String(item.assigned_agent_id) === String(agentId)
    && (report.filters.leadStatus === 'all' || memoryNewProjection(item).status === report.filters.leadStatus)
    && (report.filters.leadSource === 'all' || item.lead_source === report.filters.leadSource)
    && (report.filters.clientType === 'all' || clientTypeForPhone(item.phone || item.whatsapp_number) === report.filters.clientType)
    && (report.filters.city === 'all' || String(item.city || '').trim().toLowerCase() === report.filters.city.trim().toLowerCase()));
  const leadRows = eligibleLeadRows.filter(item => insideRange(item.received_at || item.created_at || item.updated_at));
  const leadIds = new Set(leadRows.map(item => String(item.id)));
  const activityLeadIds = new Set(eligibleLeadRows.map(item => String(item.id)));
  const customerRows = customers.filter(item => String(item.assigned_agent_id) === String(agentId) && (!item.lead_id || leadIds.has(String(item.lead_id))));
  const followUpRows = uniqueFollowUps(followUps.map(followUpView)).filter(item => String(item.assigned_agent_id) === String(agentId)
    && (!item.lead_id || leadIds.has(String(item.lead_id)))
    && insideRange(`${item.due_date}T${item.due_time || '00:00'}:00+05:00`)
    && (report.filters.followUpStatus === 'all' || item.status === report.filters.followUpStatus));
  const activity = [];
  for (const [leadId, entries] of leadActivities.entries()) {
    if (!activityLeadIds.has(String(leadId))) continue;
    for (const item of entries || []) {
      if (String(item.user_id || item.actor_user_id || '') !== String(agentId) || !insideRange(item.created_at)) continue;
      activity.push({ id: item.id, agentId, leadId, activityType: item.activity_type || item.action || 'Activity', description: item.description || item.notes || 'Recorded CRM activity', createdAt: item.created_at });
    }
  }
  return {
    agent,
    overview: {
      assignedLeads: agent.assignedLeads,
      contactedLeads: agent.contactedLeads,
      hotLeads: leadRows.filter(item => item.status === 'Hot').length,
      followUpsCompleted: report.nextContactPerformance.completed,
      overdueFollowUps: agent.overdueFollowUps,
      customersHandled: customerRows.length,
      closedDeals: agent.closedWonCount,
      lostLeads: agent.notInterestedCount,
      conversionRate: report.conversionSnapshot.winRate
    },
    leads: leadRows.map(item => ({ leadId: item.id, leadName: item.full_name, phone: item.phone, interestedIn: item.interested_in, leadSource: item.lead_source, status: item.status, createdAt: item.created_at, lastContactedAt: item.last_contacted_at, nextFollowUpAt: item.next_follow_up_at })),
    customers: customerRows.map(item => ({ customerId: item.id, customerName: item.full_name, phone: item.phone, interestedIn: item.interested_in, customerStatus: item.customer_status, budget: item.budget, lastActivityAt: item.updated_at, nextFollowUpAt: item.next_follow_up_at })),
    followUps: followUpRows.map(item => ({ followUpId: item.id, customerName: item.customer_name, followUpType: item.follow_up_type, dueDate: item.due_date, dueTime: item.due_time, priority: item.priority, status: item.status, completedAt: item.completed_at })),
    activity,
    snapshot: { generatedAt: report.generatedAt, filters: report.filters, activity: report.activity, leadOverview: report.leadOverview, nextContactPerformance: report.nextContactPerformance, conversionSnapshot: report.conversionSnapshot }
  };
}

function json(res, status, payload, headers = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'", ...corsHeaders(res.__aureumRequest), ...headers });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, body, headers = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function reportCsvFor(user, searchParams = new URLSearchParams(), reportType = 'agent_report') {
  const report = reportResponseFor(user, searchParams);
  let headers = ['Agent', 'Role', 'Assigned Leads', 'Contacted Leads', 'Follow-ups Assigned', 'Follow-ups Completed', 'Overdue Follow-ups', 'Closed Deals', 'Conversion Rate'];
  let rows = report.agentReports.map(row => [row.agentName, row.agentRole, row.assignedLeads, row.contactedLeads, row.followUpsAssigned, row.followUpsCompleted, row.overdueFollowUps, row.closedDeals, `${row.conversionRate}%`]);
  if (reportType === 'lead_report') { headers = Object.keys(report.leadReport); rows = [Object.values(report.leadReport)]; }
  if (reportType === 'customer_report') { headers = Object.keys(report.customerReport); rows = [Object.values(report.customerReport)]; }
  if (reportType === 'followup_report') { headers = Object.keys(report.followUpReport); rows = [Object.values(report.followUpReport)]; }
  if (reportType === 'conversion_report') { headers = ['Stage', 'Count', 'Percentage']; rows = (report.charts.conversionOverview || []).map(item => [item.stage, item.count, `${item.percentage}%`]); }
  return [headers.map(csvCell).join(','), ...rows.map(row => row.map(csvCell).join(','))].join('\n');
}

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map(pair => {
    const index = pair.indexOf('=');
    return [pair.slice(0, index).trim(), decodeURIComponent(pair.slice(index + 1).trim())];
  }));
}

function authorizationToken(req) {
  const header = String(req.headers.authorization || '');
  return /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, '').trim() : '';
}

function sessionCookie(req, token, maxAge) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const secure = req.socket.encrypted || forwardedProto === 'https';
  const requestOrigin = String(req.headers.origin || '');
  const requestProtocol = forwardedProto || (req.socket.encrypted ? 'https' : 'http');
  const requestHostOrigin = `${requestProtocol}://${req.headers.host || 'localhost'}`;
  const crossOrigin = Boolean(requestOrigin && requestOrigin !== requestHostOrigin);
  const sameSite = crossOrigin ? 'None' : 'Lax';
  return `aureum_session=${encodeURIComponent(token)}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${maxAge}${secure || crossOrigin ? '; Secure' : ''}`;
}

function createSessionToken(userId) {
  const expiresAt = Date.now() + SESSION_TTL;
  const payload = `${userId}.${expiresAt}.${crypto.randomBytes(16).toString('hex')}`;
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${payload}.${signature}`;
}

function sessionFromToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 4) return null;
  const [userId, expiresAtText, nonce, signature] = parts;
  const payload = `${userId}.${expiresAtText}.${nonce}`;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  const suppliedBuffer = Buffer.from(signature, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  if (suppliedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)) return null;
  const expiresAt = Number(expiresAtText);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return null;
  if (revokedSessions.has(crypto.createHash('sha256').update(token).digest('hex'))) return null;
  return { userId, expiresAt };
}

function currentUser(req) {
  if (NEON_REPOSITORY) return req.__aureumUser || null;
  const token = req.__aureumToken || parseCookies(req).aureum_session;
  const session = token ? sessionFromToken(token) : null;
  if (!session) return null;
  return users.find(user => user.id === session.userId && (!user.password_reset_at || session.expiresAt - SESSION_TTL >= user.password_reset_at)) || null;
}

function isAllowedFrontendOrigin(origin, req) {
  if (!origin) return true;
  const value = String(origin);
  if (ALLOWED_FRONTEND_ORIGINS.has(value)) return true;
  // Each Vercel preview gets its own hostname. Same-origin requests from the
  // current deployment are safe even when that hostname is not known ahead of time.
  try {
    const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
    const protocol = forwardedProto || (req?.socket?.encrypted ? 'https' : 'http');
    return new URL(value).origin === `${protocol}://${req?.headers?.host || ''}`;
  } catch {
    return false;
  }
}

function corsHeaders(req) {
  const origin = String(req?.headers?.origin || '');
  if (!origin || !isAllowedFrontendOrigin(origin, req)) return {};
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Expose-Headers': 'Retry-After, X-Request-Id', Vary: 'Origin' };
}

// Allowlisted separate frontends need to read the exact snapshot header on
// the binary KPI response. Unlike JSON responses, CSV bypasses json().
function applyKpiSnapshotExportCors(req, res, url) {
  if (req.method !== 'POST' || url.pathname !== '/api/reports/kpi/export') return;
  const headers = corsHeaders(req);
  if (!headers['Access-Control-Allow-Origin']) return;
  headers['Access-Control-Expose-Headers'] += ', X-Report-Snapshot-Id';
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
}

function requireAuth(req, res) {
  const user = currentUser(req);
  if (!user) { json(res, 401, { error: 'Authentication required' }); return null; }
  const passwordChangeExempt = req.url.startsWith('/api/auth/') || req.url.startsWith('/api/account/');
  if (user.must_change_password && !passwordChangeExempt) { addActivityLog(user.id, 'security', req.url.split('?')[0], 'password_change_required', 'Workspace access was blocked until the account password is changed.'); json(res, 403, { error: 'Password change required before accessing the workspace.', code: 'PASSWORD_CHANGE_REQUIRED' }); return null; }
  // Operational routes use the Sales Manager policy for Project Managers.
  // Keep the authenticated session/user payload unchanged; only this local
  // policy view is normalized for legacy in-memory handlers.
  return user.role === 'project_manager' ? { ...user, role: 'sales_manager' } : user;
}

function requireRole(req, res, allowedRoles) {
  const user = requireAuth(req, res);
  if (!user) return null;
  if (!allowedRoles.includes(user.role)) { addActivityLog(user.id, 'security', req.url.split('?')[0], 'access_denied', 'A role-restricted API request was denied.'); json(res, 403, { error: 'Access denied — insufficient permission' }); return null; }
  return user;
}

function readBody(req) {
  return readBodyLimited(req);
}

function createFollowUpEvidenceUploadContext(req) {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    const error = new Error('Evidence upload timed out.');
    error.code = 'UPLOAD_TIMEOUT';
    controller.abort(error);
  }, FOLLOWUP_EVIDENCE_UPLOAD_DEADLINE_MS);
  timeout.unref?.();
  const abortFromRequest = () => {
    if (controller.signal.aborted) return;
    const error = new Error('Evidence upload was interrupted.');
    error.code = 'UPLOAD_ABORTED';
    controller.abort(error);
  };
  const abortFromSignal = () => {
    if (controller.signal.aborted) return;
    const source = req.signal?.reason;
    const error = source instanceof Error ? source : new Error('Evidence upload was interrupted.');
    if (!error.code) error.code = 'UPLOAD_ABORTED';
    controller.abort(error);
  };
  req.once('aborted', abortFromRequest);
  req.signal?.addEventListener('abort', abortFromSignal, { once: true });
  if (req.signal?.aborted) abortFromSignal();
  return {
    signal: controller.signal,
    deadlineMs: FOLLOWUP_EVIDENCE_UPLOAD_DEADLINE_MS,
    dispose() {
      clearTimeout(timeout);
      req.removeListener('aborted', abortFromRequest);
      req.signal?.removeEventListener('abort', abortFromSignal);
    }
  };
}

function runWithFreshDatabaseDeadline(work) {
  return databaseContext.run({ signal: AbortSignal.timeout(API_DEADLINE_MS) }, work);
}
function readBodyLimited(req, limit = 100_000) {
  return new Promise((resolve, reject) => {
    let chunks = []; let size = 0; let settled = false;
    const signal = databaseContext.getStore()?.signal;
    const abort = () => { const error = new Error('Request body timed out'); error.code = 'REQUEST_BODY_TIMEOUT'; finish(error); };
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); chunks = []; error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { const error = new Error('Request body timed out'); error.code = 'REQUEST_BODY_TIMEOUT'; finish(error); }, API_DEADLINE_MS);
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    req.on('data', chunk => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > limit) { const error = new Error('Payload too large'); error.code = 'PAYLOAD_TOO_LARGE'; finish(error); return; }
      chunks.push(buffer);
    });
    req.on('end', () => { if (settled) return; try { const raw = Buffer.concat(chunks).toString('utf8'); finish(null, raw ? JSON.parse(raw) : {}); } catch { const error = new Error('Invalid JSON'); error.code = 'INVALID_JSON'; finish(error); } });
    req.on('error', finish);
    req.on('aborted', () => { const error = new Error('Request body interrupted'); error.code = 'INVALID_JSON'; finish(error); });
  });
}

async function enforceRequestBudget(req, res, url, user) {
  const policy = ratePolicy(req, url.pathname, user, RATE_LIMITS);
  const identity = policy.identity === 'user' ? user.id : clientAddress(req, process.env.VERCEL === '1');
  let budget;
  try {
    budget = await REQUEST_BUDGETS.consume(hashKey([NEON_WORKSPACE_LEGACY_ID, policy.name, identity]), policy.limit);
  } catch (error) {
    console.error('CRM shared request budget failed:', { code: error.code || error.name, requestId: req.__aureumRequestId });
    json(res, 503, { error: 'The service is temporarily unavailable. Please try again shortly.', code: 'REQUEST_PROTECTION_UNAVAILABLE' }, { 'Retry-After': '5' });
    return false;
  }
  if (budget.allowed) return true;
  json(res, 429, { error: 'Too many requests. Please wait before trying again.', code: 'RATE_LIMITED', retryAfter: budget.retryAfter }, { 'Retry-After': String(budget.retryAfter) });
  return false;
}

function staticFile(res, pathname) {
  const requestedPath = pathname.replace(/^\/+/, '');
  const normalizedRequestPath = requestedPath.replace(/[\\/]+/g, path.sep);
  const relative = pathname === '/' ? path.join('frontend', 'index.html') : (normalizedRequestPath.startsWith(`frontend${path.sep}`) ? normalizedRequestPath : path.join('frontend', normalizedRequestPath));
  const normalizedRelative = relative.replace(/[\\/]+/g, path.sep);
  const filePath = path.resolve(ROOT, normalizedRelative);
  const relativeToRoot = path.relative(ROOT, filePath);
  if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) { res.writeHead(403); res.end('Forbidden'); return; }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (!path.extname(filePath)) {
      const shell = path.join(ROOT, 'frontend', 'index.html');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" });
      fs.createReadStream(shell).pipe(res);
      return;
    }
    res.writeHead(404); res.end('Not found'); return;
  }
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
  const cacheControl = path.extname(filePath) === '.html' ? 'no-store' : 'public, max-age=3600, stale-while-revalidate=86400';
  res.writeHead(200, { 'Content-Type': types[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" });
  fs.createReadStream(filePath).pipe(res);
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  res.__aureumRequest = req;
  if (req.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
    if (!isAllowedFrontendOrigin(req.headers.origin, req)) { json(res, 403, { error: 'Request origin is not allowed.' }); return; }
    res.writeHead(204, { ...corsHeaders(req), 'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key, If-Match, X-Aureum-Webhook-Secret, X-Aureum-Portal-Scope, X-Aureum-File-Name', 'Access-Control-Max-Age': '600' });
    res.end();
    return;
  }
  if (isIclockPath(url.pathname)) {
    try {
      await ensureDatabaseReady();
      const iclockApi = HR_API || getMemoryHrApi();
      // Read the body as raw text (ATTLOG is not JSON)
      const rawBody = await new Promise((resolve, reject) => { const chunks = []; let size = 0; req.on('data', chunk => { size += chunk.length; if (size > 500000) { req.destroy(); reject(new Error('body too large')); } else chunks.push(chunk); }); req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); req.on('error', reject); });
      const readRawBody = () => Promise.resolve(rawBody);
      await iclockApi.handleIclock(req, res, url, NEON_WORKSPACE_ID || 'local', { readRawBody, clientIp: clientAddress(req, process.env.VERCEL === '1') });
    } catch (error) {
      if (!res.writableEnded) { res.writeHead(500); res.end('ERROR: internal'); }
      console.error('iclock error:', error.message);
    }
    return;
  }
  if (!url.pathname.startsWith('/api/')) { staticFile(res, url.pathname); return; }
  if (url.pathname === '/api/health/live' && req.method === 'GET') { json(res, 200, { status: 'ok' }); return; }
  if (url.pathname === '/api/chat' || url.pathname.startsWith('/api/chat/')) { json(res, 410, { error: 'Team Communication has been removed from this CRM.' }); return; }
  const localBudget = await LOCAL_REQUEST_BUDGETS.consume(hashKey(['ingress', clientAddress(req, process.env.VERCEL === '1')]), 3000);
  if (!localBudget.allowed) { json(res, 429, { error: 'Too many requests. Please wait before trying again.', code: 'RATE_LIMITED' }, { 'Retry-After': String(localBudget.retryAfter) }); return; }
  // Pages and assets must stay available while the database is unavailable. Only API
  // requests depend on database initialization, including session validation.
  try {
    await ensureDatabaseReady();
  } catch {
    const retryAfter = Math.max(1, Math.ceil((databaseRetryAt - Date.now()) / 1000));
    json(res, 503, { error: 'The database is temporarily unavailable. Please try again shortly.', code: 'DATABASE_UNAVAILABLE' }, { 'Retry-After': String(retryAfter) });
    return;
  }
  const isPublicWebhook = req.method === 'POST' && /^\/api\/webhooks\/leads\/[^/]+$/.test(url.pathname);
  const isPublicWebhookVerification = req.method === 'GET' && /^\/api\/webhooks\/leads\/[^/]+\/verify$/.test(url.pathname);
  if (!isPublicWebhook && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && req.headers.origin) {
    if (!isAllowedFrontendOrigin(req.headers.origin, req)) { json(res, 403, { error: 'Request origin is not allowed.' }); return; }
  }

  if (isPublicWebhook) {
    if (!await enforceRequestBudget(req, res, url, null)) return;
    const connectionId = url.pathname.split('/').pop();
    if (NEON_REPOSITORY && NEON_WORKSPACE_ID) {
      try { const payload = await readBodyLimited(req, 100_000); const result = await NEON_REPOSITORY.ingestWebhookLead(NEON_WORKSPACE_ID, connectionId, String(req.headers['x-aureum-webhook-secret'] || ''), payload); if (result.ok) { json(res, 200, { ok: true, duplicate: Boolean(result.duplicate), leadId: result.lead?.id || null, message: result.duplicate ? 'Existing lead matched; no duplicate created.' : 'Lead accepted.' }); } else json(res, result.status || 400, { error: result.error }); } catch (error) { console.error('Public webhook failed:', { requestId: req.id, connectionId, code: error?.code || error?.name, message: error?.message, stack: error?.stack }); if (!['PAYLOAD_TOO_LARGE', 'INVALID_JSON'].includes(error.code)) throw error; json(res, error.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: error.code === 'PAYLOAD_TOO_LARGE' ? 'Webhook payload is too large.' : 'Webhook payload is invalid.' }); }
      req.__aureumRelationalHandled = true;
      return;
    }
    const connection = webhookConnectionById(connectionId);
    if (!connection) { json(res, 404, { error: 'Webhook connection not found.' }); return; }
    const suppliedSecret = String(req.headers['x-aureum-webhook-secret'] || '');
    if (connection.status !== 'Active') { createWebhookLog(connection, 'Rejected', 'Inactive connection rejected request', null, 'Connection inactive'); json(res, 403, { error: 'Webhook connection is inactive.' }); return; }
    if (!webhookTokenMatches(connection, suppliedSecret)) { createWebhookLog(connection, 'Unauthorized', 'Webhook authentication failed', null, 'Invalid webhook secret'); json(res, 401, { error: 'Webhook authentication failed.' }); return; }
    try { const payload = await readBodyLimited(req, 100_000); const result = ingestWebhookLead(connection, payload, { actorId: 'system' }); if (!result.ok) { json(res, result.statusCode || 400, { error: result.error, failedLeadId: result.failed?.id }); return; } json(res, 200, { ok: true, duplicate: Boolean(result.duplicate), leadId: result.lead.id, message: result.duplicate ? 'Existing lead matched; no duplicate created.' : 'Lead accepted.' }); } catch (error) { const fields = {}; createWebhookLog(connection, error.code === 'PAYLOAD_TOO_LARGE' ? 'Rejected' : 'Failed', 'Webhook payload could not be processed', fields, error.code === 'PAYLOAD_TOO_LARGE' ? 'Payload too large' : 'Malformed JSON'); if (error.code === 'PAYLOAD_TOO_LARGE') { json(res, 413, { error: 'Webhook payload is too large.' }); return; } json(res, 400, { error: 'Webhook payload is invalid.' }); }
    return;
  }

  if (isPublicWebhookVerification) {
    if (!await enforceRequestBudget(req, res, url, null)) return;
    const connectionId = url.pathname.split('/')[4];
    const suppliedSecret = String(req.headers['x-aureum-webhook-secret'] || '');
    if (NEON_REPOSITORY && NEON_WORKSPACE_ID) {
      const result = await NEON_REPOSITORY.verifyWebhookLead(NEON_WORKSPACE_ID, connectionId, suppliedSecret, Object.fromEntries(url.searchParams.entries()));
      if (result.ok) json(res, 200, { ok: true, confirmed: true, leadId: result.lead.id, externalLeadId: result.lead.external_lead_id || null });
      else json(res, result.status || 400, { ok: false, confirmed: false, error: result.error });
      return;
    }
    const connection = webhookConnectionById(connectionId);
    if (!connection) { json(res, 404, { ok: false, confirmed: false, error: 'Webhook connection not found.' }); return; }
    if (connection.status !== 'Active') { json(res, 403, { ok: false, confirmed: false, error: 'Webhook connection is inactive.' }); return; }
    if (!webhookTokenMatches(connection, suppliedSecret)) { json(res, 401, { ok: false, confirmed: false, error: 'Webhook authentication failed.' }); return; }
    const externalId = String(url.searchParams.get('external_lead_id') || url.searchParams.get('meta_lead_id') || '').trim();
    const idempotency = String(url.searchParams.get('idempotency_key') || '').trim();
    const lead = [...leads.values()].find(item => (externalId && item.external_lead_id === externalId) || (idempotency && item.idempotency_key === idempotency));
    if (!lead) { json(res, 404, { ok: false, confirmed: false, error: 'Lead has not been persisted in the CRM yet.' }); return; }
    json(res, 200, { ok: true, confirmed: true, leadId: lead.id, externalLeadId: lead.external_lead_id || null });
    return;
  }

  if (NEON_REPOSITORY && NEON_WORKSPACE_ID) {
    const token = authorizationToken(req) || parseCookies(req).aureum_session;
    req.__aureumToken = token || null;
    req.__aureumUser = token ? await NEON_REPOSITORY.findSession(token, NEON_WORKSPACE_ID) : null;
  } else {
    req.__aureumToken = authorizationToken(req) || parseCookies(req).aureum_session || null;
  }

  if (!await enforceRequestBudget(req, res, url, currentUser(req))) return;
  if (url.pathname === '/api/health/ready' && req.method === 'GET') {
    if (NEON_SQL) await NEON_SQL.query('SELECT 1 AS ready');
    json(res, 200, { status: 'ready', database: NEON_SQL ? 'connected' : 'local' });
    return;
  }

  // Cookies are shared between tabs. Reject a tab whose displayed account no
  // longer matches the authenticated session before serving data or any writes.
  const expectedScope = req.headers['x-aureum-portal-scope'];
  if (expectedScope && url.pathname.startsWith('/api/') && url.pathname !== '/api/auth/login') {
    const scopedUser = currentUser(req);
    if (scopedUser) {
      const actualScope = JSON.stringify([scopedUser.workspace_id || '', scopedUser.id, scopedUser.role, scopedUser.team_id || '']);
      if (expectedScope !== actualScope) {
        json(res, 409, { error: 'The account for this tab changed. Please sign in again.', code: 'PORTAL_SESSION_CHANGED' });
        return;
      }
    }
  }

  if (req.method === 'POST' && ['/api/auth/login', '/api/auth/mobile/login'].includes(url.pathname)) {
    const mobileLogin = url.pathname === '/api/auth/mobile/login';
    try {
      if (NEON_REPOSITORY && NEON_WORKSPACE_ID) {
        const ip = req.socket.remoteAddress || 'local';
        const body = await readBody(req);
        const identifier = String(body.identifier || '').trim().toLowerCase();
        const user = await NEON_REPOSITORY.findUserByIdentifier(NEON_WORKSPACE_ID, identifier);
        const lock = user ? await NEON_REPOSITORY.loginLockStatus(user.db_id) : null;
        if (lock?.locked_until && new Date(lock.locked_until).getTime() > Date.now()) {
          const retryAfter = Math.max(1, Math.ceil((new Date(lock.locked_until).getTime() - Date.now()) / 1000));
          json(res, 429, { error: 'Account temporarily locked after too many failed password attempts. Please try again later.', retryAfter }); return;
        }
        const supplied = passwordHash(String(body.password || ''));
        const valid = user && crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(user.password_hash, 'hex'));
        if (user?.has_temporary_password && user.temporary_password_expires_at && new Date(user.temporary_password_expires_at).getTime() <= Date.now()) {
          json(res, 401, { error: 'Temporary password has expired. Please request new access.' }); return;
        }
        if (!valid || user.status !== 'active') {
          const failure = user ? await NEON_REPOSITORY.recordLoginFailure(user.db_id) : null;
          await NEON_REPOSITORY.recordLogin({ userId: user?.db_id, email: user?.email || identifier, eventType: 'login_failed', ipAddress: ip, userAgent: req.headers['user-agent'], metadata: { failedAttempts: failure?.failed_login_attempts || null, lockedUntil: failure?.locked_until || null } });
          if (failure?.locked_until && new Date(failure.locked_until).getTime() > Date.now()) { const retryAfter = Math.max(1, Math.ceil((new Date(failure.locked_until).getTime() - Date.now()) / 1000)); json(res, 429, { error: 'Account temporarily locked after too many failed password attempts. Please try again later.', retryAfter }); return; }
          json(res, 401, { error: 'Invalid email/phone or password' }); return;
        }
        await NEON_REPOSITORY.clearLoginFailures(user.db_id);
        const token = createSessionToken(user.id);
        await NEON_REPOSITORY.createSession({ userId: user.db_id, token, expiresAt: new Date(Date.now() + SESSION_TTL).toISOString(), ipAddress: ip, userAgent: req.headers['user-agent'] });
        await NEON_REPOSITORY.updateLastLogin(user.db_id);
        await NEON_REPOSITORY.clearPresenceStatus(NEON_WORKSPACE_ID, user.id);
        const signedInUser = await NEON_REPOSITORY.findUserByIdentifier(NEON_WORKSPACE_ID, identifier);
        await NEON_REPOSITORY.recordLogin({ userId: user.db_id, email: user.email, eventType: 'login_success', ipAddress: ip, userAgent: req.headers['user-agent'] });
        req.__aureumRelationalHandled = true;
        json(res, 200, { accessToken: mobileLogin ? token : undefined, tokenType: mobileLogin ? 'Bearer' : undefined, expiresIn: mobileLogin ? Math.floor(SESSION_TTL / 1000) : undefined, user: publicUser(signedInUser || user), permissions: effectiveScreenAccess(signedInUser || user) }, { 'Set-Cookie': sessionCookie(req, token, SESSION_TTL / 1000) });
        return;
      }
      const ip = req.socket.remoteAddress || 'local';
      const body = await readBody(req);
      const identifier = String(body.identifier || '').trim().toLowerCase();
      const user = users.find(item => item.email.toLowerCase() === identifier || item.phone === identifier || (identifier === 'agent@aureum.com' && item.id === 'usr_003'));
      const attemptKey = user ? `user:${user.id}` : `identifier:${identifier}|ip:${ip}`;
      const attempt = loginAttempts.get(attemptKey) || { count: 0, firstAt: Date.now(), lockedUntil: 0 };
      if (attempt.lockedUntil && attempt.lockedUntil > Date.now()) { const retryAfter = Math.max(1, Math.ceil((attempt.lockedUntil - Date.now()) / 1000)); json(res, 429, { error: 'Account temporarily locked after too many failed password attempts. Please try again later.', retryAfter }); return; }
      if (Date.now() - attempt.firstAt > LOGIN_LOCKOUT_MS) { attempt.count = 0; attempt.firstAt = Date.now(); attempt.lockedUntil = 0; }
      const supplied = passwordHash(String(body.password || ''));
      const valid = user && crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(user.password_hash, 'hex'));
      if (user?.has_temporary_password && user.temporary_password_expires_at && new Date(user.temporary_password_expires_at).getTime() < Date.now()) { user.invite_status = 'Expired'; addActivityLog(user.id, 'security', user.id, 'temporary_password_expired', 'A temporary password login attempt was rejected after expiry.'); json(res, 401, { error: 'Temporary password has expired. Please request new access.' }); return; }
      if (!valid || user.status !== 'active') { attempt.count += 1; if (attempt.count >= LOGIN_MAX_FAILED_ATTEMPTS) attempt.lockedUntil = Date.now() + LOGIN_LOCKOUT_MS; loginAttempts.set(attemptKey, attempt); addActivityLog(user?.id || 'anonymous', 'security', 'auth', 'failed_login', 'A sign-in attempt was rejected.'); if (attempt.lockedUntil) { json(res, 429, { error: 'Account temporarily locked after too many failed password attempts. Please try again later.', retryAfter: Math.ceil(LOGIN_LOCKOUT_MS / 1000) }); return; } json(res, 401, { error: 'Invalid email/phone or password' }); return; }
      loginAttempts.delete(attemptKey);
      const token = createSessionToken(user.id);
      const currentPreferences = accountPreferences.get(user.id);
      if (currentPreferences) { delete currentPreferences.presence_status; accountPreferences.set(user.id, currentPreferences); }
      user.last_login_at = new Date().toISOString(); user.last_activity_at = user.last_login_at; addActivityLog(user.id, 'user', user.id, 'login_success', `${user.full_name} logged in to the workspace.`);
      json(res, 200, { accessToken: mobileLogin ? token : undefined, tokenType: mobileLogin ? 'Bearer' : undefined, expiresIn: mobileLogin ? Math.floor(SESSION_TTL / 1000) : undefined, user: publicUser(user), permissions: effectiveScreenAccess(user) }, { 'Set-Cookie': sessionCookie(req, token, SESSION_TTL / 1000) });
    } catch (error) { if (NEON_SQL || error.code) throw error; json(res, 400, { error: error.message }); }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/mobile/refresh') {
    const user = currentUser(req);
    if (!user || !req.__aureumToken) { json(res, 401, { error: 'Your mobile session has expired. Please sign in again.' }); return; }
    const previousToken = req.__aureumToken;
    const token = createSessionToken(user.id);
    if (NEON_REPOSITORY && NEON_WORKSPACE_ID) {
      await NEON_REPOSITORY.revokeSession(previousToken, NEON_WORKSPACE_ID);
      await NEON_REPOSITORY.createSession({ userId: user.db_id, token, expiresAt: new Date(Date.now() + SESSION_TTL).toISOString(), ipAddress: req.socket.remoteAddress || 'local', userAgent: req.headers['user-agent'] });
      req.__aureumRelationalHandled = true;
    } else {
      const previousSession = sessionFromToken(previousToken);
      if (previousSession) revokedSessions.set(crypto.createHash('sha256').update(previousToken).digest('hex'), previousSession.expiresAt);
    }
    json(res, 200, { accessToken: token, tokenType: 'Bearer', expiresIn: Math.floor(SESSION_TTL / 1000), user: publicUser(user), permissions: effectiveScreenAccess(user) });
    return;
  }

  if (req.method === 'POST' && ['/api/auth/logout', '/api/auth/mobile/logout'].includes(url.pathname)) {
    if (NEON_REPOSITORY && NEON_WORKSPACE_ID) {
      const token = req.__aureumToken || parseCookies(req).aureum_session;
      if (req.__aureumUser) await NEON_REPOSITORY.updatePresenceStatus(NEON_WORKSPACE_ID, req.__aureumUser.id, 'Offline');
      if (token) { await NEON_REPOSITORY.revokeSession(token, NEON_WORKSPACE_ID); if (req.__aureumUser) await NEON_REPOSITORY.recordLogin({ userId: req.__aureumUser.db_id, email: req.__aureumUser.email, eventType: 'logout', ipAddress: req.socket.remoteAddress || 'local', userAgent: req.headers['user-agent'] }); }
      req.__aureumRelationalHandled = true;
    } else {
      const user = currentUser(req);
      if (user) {
        const token = req.__aureumToken || parseCookies(req).aureum_session;
        const session = sessionFromToken(token);
        for (const [key, expiresAt] of revokedSessions) if (expiresAt <= Date.now()) revokedSessions.delete(key);
        if (session) revokedSessions.set(crypto.createHash('sha256').update(token).digest('hex'), session.expiresAt);
        const current = accountPreferences.get(user.id) || {};
        current.presence_status = { status: 'Offline', mode: 'manual' };
        accountPreferences.set(user.id, current);
        persistState();
      }
    }
    json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/me') {
    // Keep the canonical role in the session response. Project Manager policy
    // normalization is only for legacy operational handlers below; the SPA
    // must still know that this is a Project Manager account.
    const user = currentUser(req) || requireAuth(req, res);
    if (user) json(res, 200, { user: publicUser(user), permissions: effectiveScreenAccess(user) });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/presence/heartbeat') {
    // This endpoint is handled by the authoritative relational store when
    // configured, including denied/missing sessions. Never queue a legacy
    // compatibility snapshot sync as a side effect of a heartbeat.
    if (NEON_REPOSITORY && NEON_WORKSPACE_ID) req.__aureumRelationalHandled = true;
    const user = requireAuth(req, res);
    if (user) {
      if (NEON_REPOSITORY && NEON_WORKSPACE_ID) {
        const updated = await NEON_REPOSITORY.updateLastActivity(NEON_WORKSPACE_ID, user);
        if (!updated) { json(res, 404, { error: 'User not found.' }); return; }
        const current = { ...user, ...updated };
        const manual = String(current.presence_status || '').trim().toLowerCase();
        const presenceStatus = ['online', 'away', 'offline'].includes(manual)
          ? `${manual.slice(0, 1).toUpperCase()}${manual.slice(1)}`
          : 'Online';
        json(res, 200, { data: { userId: current.id, presenceStatus, lastActivityAt: current.last_activity_at || new Date().toISOString() } });
      } else {
        user.last_activity_at = new Date().toISOString();
        user.activity_status = 'Online';
        json(res, 200, { data: { userId: user.id, presenceStatus: 'Online', lastActivityAt: user.last_activity_at } });
      }
    }
    return;
  }

  if (req.method === 'PATCH' && url.pathname === '/api/presence/status' && !NEON_REPOSITORY) {
    const user = requireAuth(req, res);
    if (user) {
      const body = await readBody(req);
      const requested = String(body.status || '').trim();
      if (!['Online', 'Away', 'Offline'].includes(requested)) { json(res, 422, { error: 'Choose Online, Away, or Offline.' }); return; }
      const current = accountPreferences.get(user.id) || {};
      current.presence_status = { status: requested, mode: 'manual' };
      accountPreferences.set(user.id, current);
      json(res, 200, { data: { userId: user.id, presenceStatus: requested, presenceMode: 'manual', lastActivityAt: user.last_activity_at || null } });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/permissions') {
    const user = requireAuth(req, res);
    if (user) json(res, 200, { role: user.role, permissions: effectiveScreenAccess(user) });
    return;
  }

  if (url.pathname === '/api/hr' || url.pathname.startsWith('/api/hr/')) {
    const hrApi = HR_API || getMemoryHrApi();
    await hrApi.handle(req, res, url, currentUser(req), NEON_WORKSPACE_ID || 'local');
    req.__aureumRelationalHandled = true;
    return;
  }

  const operationalUser = currentUser(req);
  if (operationalUser && !canAccessOperationalRequest(operationalUser, url.pathname, req.method)) {
    json(res, 403, { error: 'Access denied — insufficient permission' });
    return;
  }

  if (RELATIONAL_API && url.pathname.startsWith('/api/')) {
    applyKpiSnapshotExportCors(req, res, url);
    const handled = await RELATIONAL_API.handle(req, res, url, req.__aureumUser);
    if (handled !== false) { req.__aureumRelationalHandled = true; return; }
  }

  // The relational database is the system of record. If a request reaches this point
  // mode, never fall through to the legacy in-memory compatibility routes.
  // A missing migration must be visible as an API error rather than returning
  // stale seed data that looks like a successful database response.
  if (NEON_REPOSITORY && NEON_WORKSPACE_ID && url.pathname.startsWith('/api/')) {
    json(res, 501, { error: 'This CRM endpoint has not been migrated to the Neon repository yet.' });
    return;
  }

  // KPI reports require authoritative relational facts. Never display seed/demo totals.
  if (url.pathname === '/api/reports/kpi' || url.pathname.startsWith('/api/reports/kpi/')) {
    const user = requireAuth(req, res); if (!user) return;
    if (!['super_admin', 'sales_manager', 'project_manager', 'hr'].includes(user.role) || !canAccessScreen(user, 'reports')) {
      json(res, 403, { error: { code: 'KPI_FORBIDDEN', message: 'Access denied.' } }); return;
    }
    json(res, 503, { error: { code: 'KPI_SOURCE_UNAVAILABLE', message: 'The relational KPI source is not available.' } });
    return;
  }
  if (/^\/api\/tasks(?:\/[^/]+)?$/.test(url.pathname)) {
    const user = requireAuth(req, res); if (!user) return;
    const repository = createMemoryTaskRepository({ tasks, users,
      records: key => key === 'lead_id' ? leads : key === 'customer_id' ? customers : followUps,
      onChange: (task, actor, action) => {
        addActivityLog(actor.id, 'task', task.id, action, task.title);
        if (action === 'task_created') {
          const followUp = task.follow_up_id ? findFollowUp(task.follow_up_id) : null;
          const customer = customers.find(item => item.id === (task.customer_id || followUp?.customer_id));
          const leadId = task.lead_id || customer?.lead_id || followUp?.lead_id;
          if (leadId) addLeadActivity(leadId, actor.id, 'Task created', task.title, { task_id: task.id });
        }
        persistState();
      },
      notify: (userId, task, actor) => {
        const list = notifications.get(userId) || [];
        const notification = { id: crypto.randomUUID(), event_type: 'task_assigned', title: 'New task assigned', message: `${actor.full_name} assigned you: ${task.title}`, related_entity_type: 'task', related_entity_id: task.id, is_read: false, created_at: new Date().toISOString() };
        list.unshift(notification);
        notifications.set(userId, list);
        sendMemoryPush(userId, notification, '/(tabs)/tasks', task.id);
      }
    });
    const handled = await createRelationalApi({ repository, workspaceId: user.workspace_id || 'local', json, readBody, readBodyLimited, safeText, spreadsheetToCsv, spreadsheetToRows, followUpEvidenceStorage, createFollowUpEvidenceUploadContext, runWithFreshDatabaseDeadline, appReleaseDownloadSecret: SESSION_SECRET }).handle(req, res, url, user);
    if (handled === false) json(res, 405, { error: 'Method not allowed' });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/users/me') {
    const user = requireAuth(req, res);
    if (user) json(res, 200, { user: publicUser(user) });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/account/me') {
    const user = requireAuth(req, res);
    if (user) json(res, 200, { user: userManagementView(user, user), timezone: CRM_TIMEZONE });
    return;
  }

  if ((req.method === 'GET' || req.method === 'PATCH') && (url.pathname === '/api/account/me/profile' || req.method === 'PATCH' && url.pathname === '/api/account/me')) {
    const user = requireAuth(req, res);
    if (user) {
      if (req.method === 'PATCH') {
        const body = await readBody(req);
        const patch = {};
        if (body.fullName !== undefined || body.full_name !== undefined) patch.full_name = safeText(body.fullName ?? body.full_name, 120);
        if (body.phone !== undefined) patch.phone = String(body.phone || '').trim();
        if (body.avatarUrl !== undefined || body.avatar_url !== undefined) patch.avatar_url = String((body.avatarUrl ?? body.avatar_url) || '').trim();
        if (patch.full_name === '') { json(res, 422, { error: 'Full name is required.' }); return; }
        if (patch.phone !== undefined && !validatePhone(patch.phone)) { json(res, 422, { error: 'Enter a valid phone number.' }); return; }
        Object.assign(user, patch);
        user.updated_at = new Date().toISOString(); user.last_activity_at = user.updated_at;
        addUserAudit(user.id, user.id, 'user_updated', 'Personal profile details updated.');
        persistState();
      }
      json(res, 200, { user: userManagementView(user, user) });
    }
    return;
  }

  const accountPreferenceMatch = url.pathname.match(/^\/api\/account\/preferences\/(notifications|appearance|display)$/);
  if (accountPreferenceMatch && (req.method === 'GET' || req.method === 'PATCH')) {
    const user = requireAuth(req, res);
    if (user) {
      const key = accountPreferenceMatch[1];
      const current = accountPreferences.get(user.id) || {};
      if (req.method === 'PATCH') {
        const body = await readBody(req);
        const allowed = key === 'notifications'
          ? ACCOUNT_NOTIFICATION_KEYS
          : key === 'appearance' ? ['theme', 'compact_mode', 'sidebar_collapsed'] : ['language', 'date_format', 'time_format'];
        const next = { ...(current[key] || {}) };
        allowed.forEach(field => { if (body[field] !== undefined) next[field] = key === 'notifications' || key === 'appearance' && ['compact_mode', 'sidebar_collapsed'].includes(field) ? Boolean(body[field]) : String(body[field]); });
        if (key === 'appearance' && !['light', 'dark', 'system'].includes(next.theme)) { json(res, 422, { error: 'Unsupported appearance theme.' }); return; }
        if (key === 'display' && next.date_format && !['DD MMM YYYY', 'MMM DD, YYYY', 'YYYY-MM-DD'].includes(next.date_format)) { json(res, 422, { error: 'Unsupported date format.' }); return; }
        if (key === 'display' && next.time_format && !['12-hour', '24-hour'].includes(next.time_format)) { json(res, 422, { error: 'Unsupported time format.' }); return; }
        current[key] = next; accountPreferences.set(user.id, current);
        addActivityLog(user.id, 'account', user.id, 'account_preferences_updated', `Personal ${key} preferences updated.`);
      }
      const data = accountPreferences.get(user.id) || {};
      json(res, 200, { data: { ...(data[key] || {}), ...(key === 'display' ? { timezone: CRM_TIMEZONE } : {}) } });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/account/login-activity') {
    const user = requireAuth(req, res);
    if (user) {
      const events = [
        { id: `${user.id}_login_current`, type: 'Successful sign-in', description: 'Current browser session', ipAddress: 'Local development session', createdAt: user.last_login_at || user.updated_at },
        ...(userActivities.get(user.id) || []).map(item => ({ id: item.id, type: item.activity_type, description: item.description, ipAddress: 'Workspace activity', createdAt: item.created_at }))
      ];
      json(res, 200, { data: events.slice(0, 20), timezone: CRM_TIMEZONE });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/account/change-password') {
    const user = requireAuth(req, res);
    if (user) { const body = await readBody(req); const current = String(body.currentPassword || body.current_password || ''); const next = String(body.newPassword || body.new_password || ''); const confirm = String(body.confirmPassword || body.confirm_password || ''); if (passwordHash(current) !== user.password_hash) { json(res, 400, { error: 'Current password is incorrect.' }); return; } if (!passwordPolicySatisfied(next)) { json(res, 400, { error: 'Password does not meet the configured password policy.' }); return; } if (next !== confirm) { json(res, 400, { error: 'Passwords do not match.' }); return; } if (next === current) { json(res, 400, { error: 'New password must be different from current password.' }); return; } user.password_hash = passwordHash(next); user.must_change_password = false; user.has_temporary_password = false; user.temporary_password_expires_at = undefined; user.invite_status = 'Accepted'; user.invite_accepted_at = new Date().toISOString(); user.status = 'active'; loginAttempts.delete(`user:${user.id}`); user.updated_at = new Date().toISOString(); addUserAudit(user.id, user.id, 'password_changed', 'Password changed successfully.'); json(res, 200, { success: true, message: 'Password changed successfully.', mustChangePassword: false, user: userManagementView(user, user) }); }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/account/force-change-password') {
    const user = requireAuth(req, res);
    if (user) { user.must_change_password = true; user.has_temporary_password = true; addUserAudit(user.id, user.id, 'password_reset', 'Password change was required for the current account.'); json(res, 200, { success: true, mustChangePassword: true }); }
    return;
  }

  const goalView = goal => {
    const targetValue = Number(goal.target_value || 0); const currentValue = Number(goal.current_value || 0);
    const assignee = users.find(item => item.id === goal.assigned_to);
    const creator = users.find(item => item.id === goal.created_by);
    return { id: goal.id, title: goal.title, description: goal.description || '', metric: goal.metric || 'Completed tasks', targetValue, currentValue, progress: targetValue ? Math.min(100, Math.round(currentValue / targetValue * 100)) : 0, status: goal.status, startDate: goal.start_date || null, dueDate: goal.due_date || null, assignedTo: goal.assigned_to || null, assignedToName: assignee?.full_name || 'Unassigned', createdBy: goal.created_by || null, createdByName: creator?.full_name || 'Aureum workspace', createdAt: goal.created_at, updatedAt: goal.updated_at };
  };
  const canManageGoals = user => Boolean(user && (user.role === 'super_admin' || hasCompanyDataAccess(user)));
  const canViewGoal = (user, goal) => Boolean(user && goal && (hasCompanyDataAccess(user) || goal.assigned_to === user.id || goal.created_by === user.id));
  if (req.method === 'GET' && url.pathname === '/api/goals/people') {
    const user = requireAuth(req, res);
    if (!user) return;
    if (!canAccessScreen(user, 'goals') || !canManageGoals(user)) { json(res, 403, { error: 'Access denied — insufficient permission' }); return; }
    json(res, 200, { data: users.filter(item => item.status === 'active').map(item => ({ id: item.id, fullName: item.full_name, role: item.role })) });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/goals') {
    const user = requireAuth(req, res);
    if (!user) return;
    if (!canAccessScreen(user, 'goals')) { json(res, 403, { error: 'Access denied — insufficient permission' }); return; }
    const status = String(url.searchParams.get('status') || '').toLowerCase();
    json(res, 200, { scope: hasCompanyDataAccess(user) ? 'company' : 'assigned', data: goals.filter(goal => canViewGoal(user, goal) && (!status || status === 'all' || goal.status === status)).map(goalView) });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/goals') {
    const user = requireAuth(req, res);
    if (!user) return;
    if (!canAccessScreen(user, 'goals') || !canManageGoals(user)) { json(res, 403, { error: 'Access denied — insufficient permission' }); return; }
    const body = await readBody(req); const title = safeText(body.title, 160); const targetValue = Number(body.targetValue ?? body.target_value); const currentValue = Number(body.currentValue ?? body.current_value ?? 0);
    if (!title || !Number.isFinite(targetValue) || targetValue <= 0 || !Number.isFinite(currentValue) || currentValue < 0) { json(res, 422, { error: 'A title, target greater than zero, and valid current value are required.' }); return; }
    const assignedTo = safeText(body.assignedTo ?? body.assigned_to, 120) || user.id;
    if (!users.some(item => item.id === assignedTo && item.status === 'active')) { json(res, 422, { error: 'Choose an active user for this goal.' }); return; }
    const now = new Date().toISOString(); const goal = { id: `goal_${crypto.randomUUID().slice(0, 12)}`, title, description: safeText(body.description, 5000), metric: safeText(body.metric || 'Completed tasks', 120), target_value: targetValue, current_value: currentValue, status: ['active', 'at_risk', 'complete', 'paused', 'cancelled'].includes(String(body.status || '').toLowerCase()) ? String(body.status).toLowerCase() : 'active', start_date: body.startDate || null, due_date: body.dueDate || null, assigned_to: assignedTo, created_by: user.id, created_at: now, updated_at: now };
    goals.unshift(goal); addActivityLog(user.id, 'goal', goal.id, 'goal_created', `Created goal: ${goal.title}`); persistState(); json(res, 201, { data: goalView(goal) }); return;
  }
  const goalMatch = url.pathname.match(/^\/api\/goals\/([^/]+)$/);
  if (goalMatch && (req.method === 'GET' || req.method === 'PATCH')) {
    const user = requireAuth(req, res); const goal = goals.find(item => item.id === goalMatch[1]);
    if (!user) return;
    if (!canAccessScreen(user, 'goals') || !goal || !canViewGoal(user, goal)) { json(res, goal ? 403 : 404, { error: goal ? 'Access denied — insufficient permission' : 'Goal not found.' }); return; }
    if (req.method === 'GET') { json(res, 200, { data: goalView(goal) }); return; }
    if (!canManageGoals(user)) { json(res, 403, { error: 'Access denied — insufficient permission' }); return; }
    const body = await readBody(req);
    if (body.title !== undefined) goal.title = safeText(body.title, 160);
    if (body.description !== undefined) goal.description = safeText(body.description, 5000);
    if (body.metric !== undefined) goal.metric = safeText(body.metric, 120);
    if (body.targetValue !== undefined || body.target_value !== undefined) goal.target_value = Math.max(0, Number(body.targetValue ?? body.target_value) || 0);
    if (body.currentValue !== undefined || body.current_value !== undefined) goal.current_value = Math.max(0, Number(body.currentValue ?? body.current_value) || 0);
    if (body.status !== undefined && ['active', 'at_risk', 'complete', 'paused', 'cancelled'].includes(String(body.status).toLowerCase())) goal.status = String(body.status).toLowerCase();
    if (body.startDate !== undefined) goal.start_date = body.startDate || null;
    if (body.dueDate !== undefined) goal.due_date = body.dueDate || null;
    if (body.assignedTo !== undefined || body.assigned_to !== undefined) { const assignedTo = safeText(body.assignedTo ?? body.assigned_to, 120); if (assignedTo && users.some(item => item.id === assignedTo && item.status === 'active')) goal.assigned_to = assignedTo; }
    goal.updated_at = new Date().toISOString(); addActivityLog(user.id, 'goal', goal.id, 'goal_updated', `Updated goal: ${goal.title}`); persistState(); json(res, 200, { data: goalView(goal) }); return;
  }

  if (req.method === 'GET' && url.pathname === '/api/users/teams') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager']);
    if (user) json(res, 200, { data: userManagementTeams(user), timezone: CRM_TIMEZONE });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/users') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager']);
    if (user) { const query = String(url.searchParams.get('search') || '').toLowerCase(); const role = url.searchParams.get('role') || ''; const status = url.searchParams.get('status') || ''; const inviteStatus = url.searchParams.get('inviteStatus') || ''; const activityStatus = url.searchParams.get('activityStatus') || ''; const teamId = url.searchParams.get('teamId') || ''; const dateFrom = url.searchParams.get('dateFrom') || ''; const dateTo = url.searchParams.get('dateTo') || ''; const scoped = users.filter(target => userScopedTo(user, target)); const filtered = scoped.filter(target => (!query || [target.full_name, target.email, target.phone].some(value => String(value || '').toLowerCase().includes(query))) && (!role || target.role === role) && (!status || USER_STATUS_LABELS[target.status] === status || target.status === status.toLowerCase()) && (!inviteStatus || target.invite_status === inviteStatus) && (!activityStatus || userActivityStatus(target) === activityStatus) && (!teamId || target.team_id === teamId) && filterDateInRange(target.created_at, dateFrom, dateTo)); json(res, 200, { data: filtered.map(target => userManagementView(user, target)), teams: userManagementTeams(user), meta: { total: filtered.length, page: 1, pageSize: filtered.length || 25, totalPages: 1 }, timezone: CRM_TIMEZONE }); }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/users') {
    const actor = requireRole(req, res, ['super_admin', 'sales_manager']);
    if (actor) { const body = await readBody(req);
      if (body.screen_access !== undefined || body.screenAccess !== undefined) { json(res, 422, { error: 'Configure screen access separately through Access Control.' }); return; }
      const role = String(body.role || 'sales_agent'); const teamId = body.teamId || body.team_id || (isSalesManagerScopeRole(actor.role) ? actor.team_id : ''); const fullName = safeText(body.fullName || body.full_name, 120); const email = safeText(body.email || deriveAureumEmail(fullName), 160).toLowerCase(); const phone = safeText(body.phone, 32); const suppliedPassword = String(body.temporaryPassword || body.password || ''); if (!canCreateManagedUser(actor, role)) { json(res, 403, { error: 'You do not have permission to create this user.' }); return; } if (!canManageTeam(actor, teamId)) { json(res, 403, { error: 'Managers can only assign users to their own team.' }); return; } if (!fullName || !validateEmail(email)) { json(res, 400, { error: 'A valid name and email are required.' }); return; } if (!validatePhone(phone)) { json(res, 422, { error: 'Enter a valid phone number.' }); return; } if (suppliedPassword && !passwordPolicySatisfied(suppliedPassword)) { json(res, 422, { error: 'Temporary password does not meet the password policy.' }); return; } if (users.some(item => item.email === email)) { json(res, 409, { error: 'Email already exists.' }); return; } const now = new Date().toISOString(); const created = { id: `usr_${String(users.length + 1).padStart(3, '0')}`, full_name: fullName, email, phone, password_hash: passwordHash(suppliedPassword || generateTemporaryPassword()), role, team_id: teamId || null, status: normalizeUserStatus(body.status || 'Pending'), invite_status: 'Pending', activity_status: 'Offline', must_change_password: body.requirePasswordChangeOnFirstLogin !== false, has_temporary_password: true, temporary_password_expires_at: temporaryPasswordExpiry(), created_by: actor.id, created_by_name: actor.full_name, created_at: now, updated_at: now, last_activity_at: now }; users.push(created); addUserAudit(created.id, actor.id, 'user_created', `${created.full_name} was added to the workspace.`); let emailResult; if (body.sendAccessEmail !== false) emailResult = sendUserAccessEmail(actor, created); json(res, 201, { user: userManagementView(actor, created), email: emailResult || { success: false, status: 'draft', message: 'Access email not requested.' } }); }
    return;
  }

  const screenAccessMatch = url.pathname.match(/^\/api\/users\/([^/]+)\/screen-access$/);
  if (screenAccessMatch && req.method === 'PATCH') {
    const actor = requireRole(req, res, ['super_admin']);
    if (!actor) return;
    const target = users.find(item => item.id === screenAccessMatch[1]);
    if (!target) { json(res, 404, { error: 'User not found.' }); return; }
    if (target.role === 'super_admin') { json(res, 422, { error: 'Super Admin access is always enabled and cannot be changed here.' }); return; }
    const body = await readBody(req);
    const requestedScreenAccess = normalizeScreenAccess(body.screenAccess ?? body.screen_access);
    if (String(target.role || '').toLowerCase() !== 'hr' && requestedScreenAccess?.some(screen => HR_ACCESS_CONTROLLED_SCREENS.includes(screen))) {
      json(res, 422, { error: 'HR Portal access can only be assigned to HR users.' }); return;
    }
    const screenAccess = normalizeScreenAccessForRole(requestedScreenAccess, target.role);
    if (!screenAccess?.length) { json(res, 422, { error: 'Choose at least one screen before saving access.' }); return; }
    target.screen_access = screenAccess;
    target.updated_at = new Date().toISOString();
    addUserAudit(target.id, actor.id, 'screen_access_updated', 'Screen access was updated by Super Admin.', { screen_access: screenAccess });
    persistState();
    json(res, 200, { user: userManagementView(actor, target), data: userManagementView(actor, target) });
    return;
  }

  const managedUserMatch = url.pathname.match(/^\/api\/users\/([^/]+)(?:\/(status|send-access-email|resend-access-email|reset-password|change-password|audit-log))?$/);
  if (managedUserMatch) {
    const actor = requireRole(req, res, ['super_admin', 'sales_manager']); const target = users.find(item => item.id === managedUserMatch[1]); const action = managedUserMatch[2];
    if (!actor) return;
    if (!target) { json(res, 404, { error: 'User not found.' }); return; }
    if (!userScopedTo(actor, target)) { json(res, 403, { error: 'You do not have permission to manage this user.' }); return; }
    if (req.method === 'GET' && action === 'audit-log') { json(res, 200, { data: (userAuditLogs.get(target.id) || []).map(userAuditView).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) }); return; }
    if (req.method === 'GET' && !action) { json(res, 200, userDetailPayload(actor, target)); return; }
    if (req.method === 'POST' && action === 'change-password') { const body = await readBody(req); const next = String(body.newPassword || body.new_password || ''); const confirm = String(body.confirmPassword || body.confirm_password || ''); if (target.id === actor.id) { json(res, 400, { error: 'Use My Account to change your own password.' }); return; } if (!passwordPolicySatisfied(next)) { json(res, 422, { error: 'Password does not meet the configured password policy.' }); return; } if (next !== confirm) { json(res, 400, { error: 'Passwords do not match.' }); return; } target.password_hash = passwordHash(next); target.must_change_password = false; target.has_temporary_password = false; target.temporary_password_expires_at = undefined; target.status = 'active'; target.updated_at = new Date().toISOString(); loginAttempts.delete(`user:${target.id}`); addUserAudit(target.id, actor.id, 'password_changed_by_admin', `Password changed by ${actor.full_name}.`); json(res, 200, { success: true, message: 'Password changed successfully.', user: userManagementView(actor, target) }); return; }
    if (req.method === 'POST' && action === 'reset-password') {
      if (target.id === actor.id) { json(res, 400, { error: 'Use My Account to change your own password.' }); return; }
      if (target.status !== 'active') { json(res, 409, { error: 'Activate this user before resetting their password.' }); return; }
      const temporaryPassword = generateTemporaryPassword();
      const expiresAt = temporaryPasswordExpiry();
      target.password_hash = passwordHash(temporaryPassword);
      target.password_reset_at = Date.now();
      target.must_change_password = true;
      target.has_temporary_password = true;
      target.temporary_password_expires_at = expiresAt;
      target.invite_status = 'Pending';
      target.updated_at = new Date().toISOString();
      loginAttempts.delete(`user:${target.id}`);
      userInvites.set(target.id, { userId: target.id, passwordHash: target.password_hash, status: 'pending', expiresAt });
      addUserAudit(target.id, actor.id, 'password_reset', `Temporary password issued by ${actor.full_name} for secure manual sharing.`);
      json(res, 200, { success: true, message: 'Temporary password created. Share it securely with the user.', user: userManagementView(actor, target), credentials: { userId: target.id, email: target.email, temporaryPassword, expiresAt } });
      return;
    }
    if (req.method === 'POST' && ['send-access-email', 'resend-access-email'].includes(action)) { const email = sendUserAccessEmail(actor, target); json(res, 200, { user: userManagementView(actor, target), email }); return; }
    if (req.method === 'PATCH' && action === 'status') { const body = await readBody(req); const nextStatus = normalizeUserStatus(body.status); target.status = nextStatus; target.updated_at = new Date().toISOString(); addUserAudit(target.id, actor.id, 'status_changed', `${target.full_name} status changed to ${USER_STATUS_LABELS[nextStatus]}.`); json(res, 200, { user: userManagementView(actor, target) }); return; }
    if (req.method === 'PATCH' && !action) {
      const body = await readBody(req);
      if (body.screen_access !== undefined || body.screenAccess !== undefined) { json(res, 422, { error: 'Configure screen access separately through Access Control.' }); return; }
      const previousRole = target.role; const previousTeam = target.team_id; const nextRole = body.role || target.role; const nextTeam = body.teamId || body.team_id || target.team_id;
      if (!canCreateManagedUser(actor, nextRole) || !canManageTeam(actor, nextTeam)) { json(res, 403, { error: 'You do not have permission to apply these user changes.' }); return; }
      ['fullName', 'full_name', 'phone'].forEach(field => { if (body[field] !== undefined) target[field === 'fullName' ? 'full_name' : field] = String(body[field] || '').trim(); });
      target.role = nextRole; removeIneligibleHrGrants(target); target.team_id = nextTeam || null;
      if (body.status !== undefined) target.status = normalizeUserStatus(body.status);
      target.updated_at = new Date().toISOString();
      if (previousRole !== target.role) addUserAudit(target.id, actor.id, 'role_changed', `${target.full_name} role changed to ${USER_ROLE_LABELS[target.role]}.`);
      if (previousTeam !== target.team_id) addUserAudit(target.id, actor.id, 'team_changed', `${target.full_name} team assignment changed.`);
      addUserAudit(target.id, actor.id, 'user_updated', `${target.full_name} profile was updated.`); json(res, 200, { user: userManagementView(actor, target) }); return;
    }
    json(res, 405, { error: 'Method not allowed.' }); return;
  }

  if (req.method === 'GET' && (url.pathname === '/api/leads' || url.pathname === '/api/leads/my')) {
    const my = url.pathname.endsWith('/my');
    const user = requireRole(req, res, my ? ['sales_agent'] : ['super_admin', 'sales_manager']);
    if (user) {
      let paging;
      try { paging = parsePagination(url.searchParams); }
      catch (error) {
        if (error instanceof PaginationValidationError) { json(res, 400, { error: error.message }); return; }
        throw error;
      }
      let filters;
      try { filters = readLeadListFilters(url.searchParams); }
      catch (error) { json(res, 400, { error: error.message }); return; }
      const scoped = leads.filter(lead => my ? lead.assigned_agent_id === user.id : canViewLead(user, lead));
      json(res, 200, { scope: my ? 'my' : 'all', requestedBy: user.role, ...memoryLeadList(scoped, url.searchParams, paging, { my, filters }) });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/leads/import/parse') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent']);
    if (user) {
      try {
        const body = await readBodyLimited(req, 10_000_000);
        const fileName = safeText(body.file_name, 180);
        const encoded = String(body.file_base64 || '').replace(/^data:.*?;base64,/, '');
        if (!fileName || !/\.(xlsx|xls)$/i.test(fileName) || !encoded) { json(res, 422, { error: 'Upload a valid Excel file.' }); return; }
        const csv = spreadsheetToCsv(Buffer.from(encoded, 'base64'), fileName);
        json(res, 200, { data: { csv, fileName } });
      } catch (error) { json(res, 422, { error: error.message || 'The Excel file could not be read.' }); }
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/leads/import') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent']);
    if (user) {
      try {
        const body = await readBodyLimited(req, 500_000);
        const rows = Array.isArray(body.rows) ? body.rows : [];
        if (!rows.length) { json(res, 400, { error: 'Add at least one CSV row to import.' }); return; }
        if (rows.length > 250) { json(res, 413, { error: 'Import up to 250 leads at a time.' }); return; }
        const duplicateMode = body.duplicate_mode === 'allow' ? 'allow' : 'skip';
        const created = []; const skipped = []; const failed = []; const seen = new Set();
        const value = (row, ...keys) => { for (const key of keys) { if (row?.[key] !== undefined && row?.[key] !== null && String(row[key]).trim()) return row[key]; } return ''; };
        for (let index = 0; index < rows.length; index += 1) {
          const row = rows[index] || {}; const rowNumber = Number(row.__row_number) || index + 2;
          const fullName = safeText(value(row, 'full_name', 'fullName', 'name'), 120); const phone = safeText(value(row, 'phone', 'phone_number', 'mobile'), 32); const email = safeText(value(row, 'email'), 160).toLowerCase(); const interestedIn = safeText(value(row, 'interested_in', 'interestedIn', 'interest'), 160);
          if (!fullName || !phone || !interestedIn) { failed.push({ row: rowNumber, error: 'Full name, phone, and interested in are required.' }); continue; }
          if (!validatePhone(phone) || (email && !validateEmail(email))) { failed.push({ row: rowNumber, error: 'Enter a valid phone number and email address.' }); continue; }
          let contact;
          try { contact = normalizeMemoryContact({ phone, whatsapp_number: value(row, 'whatsapp_number', 'whatsapp') || phone, city: value(row, 'city') }); } catch (error) { failed.push({ row: rowNumber, error: error.message || 'Enter valid phone numbers.' }); continue; }
          const key = `${contact.phone.replace(/\D/g, '')}|${email}`;
          if (seen.has(key) && duplicateMode === 'skip') { skipped.push({ row: rowNumber, reason: 'Duplicate row in this file.' }); continue; }
          seen.add(key);
          const duplicate = duplicateMode === 'skip' ? leads.find(item => (contact.phone && memoryContactView(item).phone === contact.phone) || (email && item.email && item.email.toLowerCase() === email)) : null;
          if (duplicate) { skipped.push({ row: rowNumber, reason: `Matches existing lead ${duplicate.full_name || duplicate.id}.` }); continue; }
          const requestedAssignedAgentId = safeText(value(row, 'assigned_agent_id', 'assignedAgentId'), 120);
          const assignToImporter = ['sales_agent', 'sales_manager'].includes(user.role) && !requestedAssignedAgentId;
          const assignedAgentId = user.role === 'sales_agent' || assignToImporter ? user.id : requestedAssignedAgentId;
          const assigned = assignedAgentId ? users.find(item => item.id === assignedAgentId && item.status === 'active' && ['sales_agent', 'sales_manager'].includes(item.role) && (user.role === 'super_admin' || item.team_id === user.team_id) && (user.role !== 'sales_agent' || item.id === user.id)) : null;
          if ((assignToImporter || user.role === 'sales_agent' || requestedAssignedAgentId) && !assigned) { failed.push({ row: rowNumber, error: 'Assigned agent is outside your permitted scope.' }); continue; }
          const source = safeText(value(row, 'lead_source', 'leadSource') || 'Manual Entry', 80); const status = safeText(value(row, 'status') || 'New', 80);
          if (!leadSources.some(item => item.name === source && item.is_active !== false) || !leadStatuses.some(item => item.name === status && item.is_active !== false)) { failed.push({ row: rowNumber, error: 'Lead source or status is not valid.' }); continue; }
          const rawTags = value(row, 'tags', 'tag'); const tags = stripNewTags([...new Set(String(rawTags || '').split(/[|;]/).map(tag => safeText(tag, 40)).filter(Boolean))].slice(0, 20));
          const lead = { id: `lead_${String(leads.length + 1).padStart(3, '0')}`, full_name: fullName, initials: fullName.split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase(), ...contact, email, area: safeText(value(row, 'area'), 80), interested_in: interestedIn, property_type: safeText(value(row, 'property_type', 'propertyType'), 80), budget: safeText(value(row, 'budget'), 80), preferred_location: safeText(value(row, 'preferred_location', 'preferredLocation'), 120), purpose: safeText(value(row, 'purpose'), 80), buying_timeline: safeText(value(row, 'buying_timeline', 'buyingTimeline'), 80), financing_required: ['true', 'yes', '1'].includes(String(value(row, 'financing_required', 'financingRequired')).toLowerCase()), lead_source: source, status, priority: ['Low', 'Medium', 'High', 'VIP'].includes(value(row, 'priority')) ? value(row, 'priority') : 'Medium', tags, assigned_agent_id: assigned?.id || null, assigned_agent: assigned?.full_name || 'Unassigned', assigned_team_id: assigned?.team_id || (['sales_agent', 'sales_manager'].includes(user.role) ? user.team_id : null), created_by: user.id, last_contacted_at: 'Not contacted', next_follow_up_at: 'Not scheduled', created_at: new Date().toISOString().slice(0, 10), updated_at: new Date().toISOString().slice(0, 10), is_imported: true, imported_from: 'CSV' };
          leads.unshift(lead); leadActivities.set(lead.id, []); addLeadActivity(lead.id, user.id, 'Lead imported', `Lead imported by ${user.full_name}`); if (hasActiveMemoryCustomerTag(lead.tags) && !statusTags.isTerminal(lead.status, lead.tags)) ensureCustomerForLead(user, lead); syncTaggedLeadFollowUp(user, lead); created.push({ row: rowNumber, id: lead.id, name: lead.full_name });
        }
        if (created.length) persistState();
        json(res, 200, { data: { created, skipped, failed, total: rows.length, imported: created.length, skippedCount: skipped.length, failedCount: failed.length } });
      } catch (error) { json(res, 400, { error: error.message || 'Leads could not be imported.' }); }
    }
    return;
  }

  if (req.method === 'PATCH' && url.pathname === '/api/leads/bulk-assign') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager']);
    if (user) {
      const body = await readBody(req);
      const leadIds = [...new Set((Array.isArray(body.lead_ids) ? body.lead_ids : []).map(value => safeText(value, 120)).filter(Boolean))];
      const assignedAgentId = safeText(body.assigned_agent_id, 120);
      const requestedTeamId = safeText(body.assigned_team_id, 120);
      const clearAgent = body.clear_agent === true;
      if (!leadIds.length) { json(res, 422, { error: 'Select at least one lead.' }); return; }
      if (leadIds.length > 250) { json(res, 413, { error: 'Assign up to 250 leads at a time.' }); return; }
      const assigned = assignedAgentId ? users.find(item => item.id === assignedAgentId && item.status === 'active' && ['sales_agent', 'sales_manager'].includes(item.role)) : null;
      if (assignedAgentId && (!assigned || (isSalesManagerScopeRole(user.role) && assigned.team_id !== user.team_id))) { json(res, 422, { error: 'Choose an active advisor from your permitted team.' }); return; }
      const teamId = assigned?.team_id || requestedTeamId || (clearAgent ? null : isSalesManagerScopeRole(user.role) ? user.team_id : null);
      const team = teamId ? teams.find(item => item.id === teamId) : null;
      if (teamId && !team) { json(res, 422, { error: 'Choose a valid team.' }); return; }
      if (isSalesManagerScopeRole(user.role) && teamId !== user.team_id) { json(res, 403, { error: 'You can only assign leads within your team.' }); return; }
      if (!assigned && !teamId && !clearAgent) { json(res, 422, { error: 'Choose a team, an agent, or clear the current agent assignment.' }); return; }
      const selected = leadIds.map(id => findLead(id));
      if (selected.some(lead => !lead || !canViewLead(user, lead))) { json(res, 403, { error: 'One or more selected leads are outside your permitted scope.' }); return; }
      const changed = [];
      for (const lead of selected) {
        const linkedCustomers = customers.filter(item => item.lead_id === lead.id);
        const assignmentEvent = memoryAssignmentEvent(lead, user, assigned, body.reassignment_reason || body.reason);
        const nextTeam = teamId || (clearAgent ? lead.assigned_team_id : null);
        for (const item of [lead, ...linkedCustomers, ...followUps.filter(item => linkedCustomers.some(customer => customer.id === item.customer_id) || (!item.customer_id && item.lead_id === lead.id))]) {
          item.assigned_agent_id = assigned?.id || null;
          item.assigned_agent = assigned?.full_name || 'Unassigned';
          item.assigned_team_id = nextTeam;
          item.updated_at = new Date().toISOString();
        }
        addLeadActivity(lead.id, user.id, 'Lead assigned', assigned ? `Assigned to ${assigned.full_name}` : team ? `Assigned to ${team.name} queue` : 'Agent assignment cleared', { assignment_event: assignmentEvent });
        addActivityLog(user.id, 'lead', lead.id, 'lead_bulk_assigned', assigned ? `Lead assigned to ${assigned.full_name}.` : team ? `Lead assigned to ${team.name}.` : 'Lead agent assignment cleared.', { assigned_agent_id: assigned?.id || null, assigned_team_id: nextTeam, bulk_count: selected.length });
        if (assigned) {
          ensureCustomerForLead(user, lead);
          syncTaggedLeadFollowUp(user, lead);
        }
        changed.push(leadView(lead));
      }
      persistState();
      json(res, 200, { data: changed, meta: { updated: changed.length } });
    }
    return;
  }

  const memoryReassignmentAcknowledge = url.pathname.match(/^\/api\/leads\/([^/]+)\/reassignment\/acknowledge$/);
  if (req.method === 'POST' && memoryReassignmentAcknowledge) {
    const user = requireAuth(req, res);
    if (!user) return;
    const lead = findLead(memoryReassignmentAcknowledge[1]);
    if (!lead) { json(res, 404, { error: 'Lead not found' }); return; }
    if (!canViewLead(user, lead)) { json(res, 403, { error: 'Access denied - lead is outside your ownership scope' }); return; }
    let acknowledged = false;
    if (lead.assigned_agent_id === user.id) {
      const events = (leadActivities.get(lead.id) || []).map(entry => entry.metadata?.assignment_event).filter(Boolean);
      const pending = events.find(event => event.event_type === 'reassigned' && event.to_agent_id === user.id && !event.acknowledged_at);
      if (pending) {
        pending.acknowledged_at = new Date().toISOString();
        if (events[0] === pending) {
          lead.assignment_acknowledged_at = pending.acknowledged_at;
          lead.reassignment_pending = false;
        }
        acknowledged = true;
      } else if (!events.length && lead.reassignment_pending && !lead.assignment_acknowledged_at) {
        lead.assignment_acknowledged_at = new Date().toISOString();
        lead.reassignment_pending = false;
        acknowledged = true;
      }
      if (acknowledged) persistState();
    }
    json(res, 200, { data: { acknowledged } }); return;
  }
  const leadMatch = url.pathname.match(/^\/api\/leads\/([^/]+)$/);
  if (req.method === 'GET' && leadMatch) {
    const user = requireAuth(req, res);
    const lead = findLead(leadMatch[1]);
    if (!lead) { json(res, 404, { error: 'Lead not found' }); return; }
    if (user && canViewLead(user, lead)) json(res, 200, { data: leadView(lead) });
    else if (user) json(res, 403, { error: 'Access denied — lead is outside your ownership scope' });
    return;
  }

  const leadCustomerMatch = url.pathname.match(/^\/api\/leads\/([^/]+)\/customer$/);
  if (leadCustomerMatch && req.method === 'POST') {
    const user = requireAuth(req, res); const lead = findLead(leadCustomerMatch[1]);
    if (!user) return;
    if (!lead) { json(res, 404, { error: 'Lead not found' }); return; }
    if (!canViewLead(user, lead)) { json(res, 403, { error: 'Access denied — lead is outside your ownership scope' }); return; }
    const body = await readBody(req);
    let plan;
    try { plan = customerCreationPlan(body, lead); } catch (error) { json(res, 422, { error: error.message }); return; }
    const existing = customers.find(item => item.lead_id === lead.id);
    if (existing) {
      if (!canViewCustomer(user, existing)) { json(res, 403, { error: 'Linked customer is outside your ownership scope' }); return; }
      let reminder = null;
      if (plan.schedule) {
        const now = new Date().toISOString();
        const scheduled = memoryFollowUpWorkflow().schedule(user, existing, { ...plan.schedule, notes: plan.note, priority: lead.priority || 'Medium', followup_tag: plan.tag, followup_tags: plan.tags });
        reminder = scheduled.item;
        // A lead may already have a profile because non-terminal leads are
        // auto-linked. Scheduling from that lead must still persist the note,
        // status tag, and reminder without creating a second profile.
        if (scheduled.created && plan.note) customerNotes.set(existing.id, [{ id: crypto.randomUUID(), note: plan.note, user_id: user.id, user_name: user.full_name, created_at: now }, ...(customerNotes.get(existing.id) || [])]);
        lead.tags = statusTags.withStatus(lead.tags, plan.tags);
        existing.tags = statusTags.withStatus(existing.tags, plan.tags);
        memoryFollowUpWorkflow().refresh(lead.id, existing.id);
        persistState();
      }
      json(res, 200, { data: customerView(existing), created: false, follow_up_id: reminder?.id || null }); return;
    }
    if (statusTags.isTerminal(lead.status, lead.tags)) { json(res, 422, { error: 'Closed opportunities do not create customer profiles.' }); return; }
    const customer = ensureCustomerForLead(user, lead);
    if (!customer) { json(res, 422, { error: 'Closed opportunities do not create customer profiles.' }); return; }
    // Creation inherits the lead's ownership; the caller cannot reassign it through this form.
    Object.assign(customer, plan.profile, { assigned_agent_id: lead.assigned_agent_id, assigned_agent: lead.assigned_agent, assigned_team_id: lead.assigned_team_id });
    try { Object.assign(customer, normalizeMemoryContact(customer, lead)); } catch (error) { json(res, 422, { error: error.message || 'Enter valid phone numbers.' }); return; }
    let reminder = null;
    if (plan.schedule) {
      const now = new Date().toISOString();
      reminder = memoryFollowUpWorkflow().schedule(user,customer,{ ...plan.schedule,notes:plan.note,priority:lead.priority || 'Medium',followup_tag:plan.tag,followup_tags:plan.tags }).item;
      customerNotes.set(customer.id, [{ id: crypto.randomUUID(), note: plan.note, user_id: user.id, user_name: user.full_name, created_at: now }]);
      lead.tags = statusTags.withStatus(lead.tags, plan.tags);
      memoryFollowUpWorkflow().refresh(lead.id, customer.id);
    }
    persistState();
    json(res, 201, { data: customerView(customer), created: true, follow_up_id: reminder?.id || null }); return;
  }

  if (req.method === 'PATCH' && leadMatch) {
    const user = requireAuth(req, res);
    const lead = findLead(leadMatch[1]);
    if (!lead) { json(res, 404, { error: 'Lead not found' }); return; }
    if (!user || !canViewLead(user, lead)) { if (user) json(res, 403, { error: 'Access denied — lead is outside your ownership scope' }); return; }
    const body = await readBody(req);
    if (body.email !== undefined && body.email && !validateEmail(body.email)) { json(res, 422, { error: 'Enter a valid email address.' }); return; }
    const contactFieldsTouched = ['phone', 'whatsapp_number', 'phone_numbers', 'city'].some(field => body[field] !== undefined);
    let contactPatch = null;
    if (contactFieldsTouched) {
      try { contactPatch = normalizeMemoryContact(body, lead); } catch (error) { json(res, 422, { error: error.message || 'Enter valid phone numbers.' }); return; }
      if (!contactPatch.phone) { json(res, 422, { error: 'A primary phone number is required.' }); return; }
    }
    if (body.lead_source !== undefined && !leadSources.some(item => item.name === body.lead_source && item.is_active !== false)) { json(res, 422, { error: 'Invalid lead source.' }); return; }
    if (body.status !== undefined && !leadStatuses.some(item => item.name === body.status && item.is_active !== false)) { json(res, 422, { error: 'Invalid lead status.' }); return; }
    if (body.status === 'New' && !memoryNewProjection(lead).is_new) { json(res,422,{error:'New is system-managed and cannot be restored to a worked lead.'}); return; }
    if (applyMemoryLifecycle(user,lead,body)) { ensureCustomerForLead(user, lead); persistState(); json(res,200,{data:leadView(lead)}); return; }
    const editable = ['full_name', 'email', 'area', 'interested_in', 'property_type', 'budget', 'preferred_location', 'purpose', 'buying_timeline', 'lead_source', 'priority', 'next_follow_up_at'];
    editable.forEach(field => { if (body[field] !== undefined) lead[field] = typeof body[field] === 'string' ? safeText(body[field], 240) : body[field]; });
    if (contactPatch) {
      Object.assign(lead, contactPatch);
      const linkedContact = customers.find(item => item.lead_id === lead.id);
      if (linkedContact) Object.assign(linkedContact, contactPatch, { updated_at: new Date().toISOString() });
    }
    if (body.financing_required !== undefined) lead.financing_required = Boolean(body.financing_required);
    if (body.status !== undefined) { lead.status = body.status; const linked = customers.find(item => item.lead_id === lead.id); if (linked) linked.customer_status = body.status; }
    if (body.tags !== undefined) { lead.tags = stripNewTags(Array.isArray(body.tags) ? body.tags.map(tag => safeText(tag, 40)).filter(Boolean).slice(0, 20) : lead.tags); const linkedForTags = customers.find(item => item.lead_id === lead.id); if (linkedForTags) linkedForTags.tags = [...lead.tags]; if (!statusTags.isTerminal(lead.status, lead.tags)) ensureCustomerForLead(user, lead); }
    lead.updated_at = new Date().toISOString().slice(0, 10); addLeadActivity(lead.id, user.id, body.tags !== undefined ? 'Tags updated' : 'Lead updated', body.tags !== undefined ? `Tags: ${lead.tags.join(', ') || 'None'}` : 'Lead details updated'); syncTaggedLeadFollowUp(user, lead); persistState(); json(res, 200, { data: leadView(lead) }); return;
  }

  if (req.method === 'POST' && url.pathname === '/api/leads') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent']);
    if (user) {
      try {
        const body = await readBody(req);
        const fullName = safeText(body.full_name, 120); const email = safeText(body.email, 160).toLowerCase();
        let contact;
        try { contact = normalizeMemoryContact(body); } catch (error) { json(res, 422, { error: error.message || 'Enter valid phone numbers.' }); return; }
        const phone = contact.phone;
        if (!fullName || !phone || !safeText(body.interested_in, 160)) { json(res, 400, { error: 'Full name, phone, and interested in are required' }); return; }
        if (!validatePhone(phone) || (email && !validateEmail(email))) { json(res, 422, { error: 'Enter a valid phone number and email address.' }); return; }
         const existingContact = findExistingMemoryContact({ fullName, phone, whatsapp: contact.whatsapp_number, email, externalLeadId: safeText(body.external_lead_id || body.meta_lead_id, 160), formId: safeText(body.form_id, 160) });
         if (existingContact) { json(res, 409, { code: 'DUPLICATE_CONTACT', error: existingContact.customer ? `This contact already exists as a Customer assigned to ${existingContact.customer.assigned_agent || 'Unassigned'}.` : `This contact already exists as a Lead assigned to ${existingContact.lead?.assigned_agent || 'Unassigned'}.`, existingCustomer: existingContact.customer ? customerView(existingContact.customer) : null, existingLead: existingContact.lead ? leadView(existingContact.lead) : null }); return; }
        const requestedAssignedAgentId = user.role === 'sales_agent' ? user.id : body.assigned_agent_id;
        const assigned = users.find(item => item.id === requestedAssignedAgentId && item.status === 'active' && ['sales_agent', 'sales_manager'].includes(item.role) && (user.role === 'super_admin' || item.team_id === user.team_id));
        const source = safeText(body.lead_source || 'Manual Entry', 80); const status = safeText(body.status || 'New', 80);
        if (!leadSources.some(item => item.name === source && item.is_active !== false) || !leadStatuses.some(item => item.name === status && item.is_active !== false)) { json(res, 422, { error: 'Lead source or status is not valid.' }); return; }
        const lead = { id: `lead_${String(leads.length + 1).padStart(3, '0')}`, full_name: fullName, initials: fullName.split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase(), ...contact, email, area: safeText(body.area, 80), interested_in: safeText(body.interested_in, 160), property_type: safeText(body.property_type, 80), budget: safeText(body.budget, 80), preferred_location: safeText(body.preferred_location, 120), purpose: safeText(body.purpose, 80), buying_timeline: safeText(body.buying_timeline, 80), financing_required: Boolean(body.financing_required), lead_source: source, status, priority: ['Low', 'Medium', 'High', 'VIP'].includes(body.priority) ? body.priority : 'Medium', tags: stripNewTags(Array.isArray(body.tags) ? body.tags.map(tag => safeText(tag, 40)).filter(Boolean).slice(0, 20) : []), assigned_agent_id: assigned?.id || null, assigned_agent: assigned?.full_name || 'Unassigned', assigned_team_id: assigned?.team_id || user.team_id || null, created_by: user.id, last_contacted_at: 'Not contacted', next_follow_up_at: safeText(body.next_follow_up_at || 'Not scheduled', 80), created_at: new Date().toISOString().slice(0, 10), updated_at: new Date().toISOString().slice(0, 10) };
        leads.unshift(lead); leadActivities.set(lead.id, []); addLeadActivity(lead.id, user.id, 'Lead created', `Lead created by ${user.full_name}`); if (hasActiveMemoryCustomerTag(lead.tags) && !statusTags.isTerminal(lead.status, lead.tags)) ensureCustomerForLead(user, lead); syncTaggedLeadFollowUp(user, lead); persistState(); json(res, 201, { data: leadView(lead) });
      } catch (error) { json(res, 400, { error: error.message }); }
    }
    return;
  }

  const leadFollowUpsMatch = url.pathname.match(/^\/api\/leads\/([^/]+)\/follow-ups$/);
  if (leadFollowUpsMatch && req.method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    const lead = findLead(leadFollowUpsMatch[1]);
    if (!lead) { json(res, 404, { error: 'Lead not found' }); return; }
    if (!canViewLead(user, lead)) { json(res, 403, { error: 'Access denied - lead is outside your ownership scope' }); return; }
    const linkedCustomers = new Set(customers.filter(customer => customer.lead_id === lead.id).map(customer => customer.id));
    const items = followUps.filter(item => (item.lead_id === lead.id || linkedCustomers.has(item.customer_id))
      && canViewFollowUp(user, item, true));
    json(res, 200, { data: items.map(followUpView) }); return;
  }

  const leadActionMatch = url.pathname.match(/^\/api\/leads\/([^/]+)\/(assign|status|notes|tags|activity)$/);
  if (leadActionMatch) {
    const user = requireAuth(req, res);
    const lead = findLead(leadActionMatch[1]);
    const action = leadActionMatch[2];
    if (!lead) { json(res, 404, { error: 'Lead not found' }); return; }
    if (!user || !canViewLead(user, lead)) { if (user) json(res, 403, { error: 'Access denied — lead is outside your ownership scope' }); return; }
    if (req.method === 'GET' && action === 'activity') { json(res, 200, { data: leadActivities.get(lead.id) || [] }); return; }
    // Local fixture mode is read-only for saved note editing; mutations use Neon.
    if (req.method === 'GET' && action === 'notes') { json(res,200,{data:(leadActivities.get(lead.id)||[]).filter(n=>n.activity_type==='Note added').map(n=>({...n,note:n.description,version:1,can_edit:false,user_name:users.find(u=>u.id===n.user_id)?.full_name || 'Aureum teammate'}))});return; }
    if (req.method === 'PATCH' && action === 'assign') {
      if (user.role !== 'super_admin' && !isSalesManagerScopeRole(user.role)) { json(res, 403, { error: 'Only managers can assign leads' }); return; }
      const body = await readBody(req); const assigned = users.find(item => item.id === body.assigned_agent_id && ['sales_agent', 'sales_manager'].includes(item.role) && item.status === 'active' && (user.role === 'super_admin' || item.team_id === user.team_id));
      if (!assigned) { json(res, 400, { error: 'A valid active advisor from your permitted scope is required' }); return; }
      const linkedCustomers = customers.filter(item => item.lead_id === lead.id);
      const assignmentEvent = memoryAssignmentEvent(lead, user, assigned, body.reassignment_reason || body.reason);
      for (const item of [lead,...linkedCustomers,...followUps.filter(item => linkedCustomers.some(customer => customer.id === item.customer_id) || (!item.customer_id && item.lead_id === lead.id))]) {
        item.assigned_agent_id = assigned.id; item.assigned_agent = assigned.full_name; item.assigned_team_id = assigned.team_id;
      }
      lead.updated_at = new Date().toISOString().slice(0, 10); addLeadActivity(lead.id, user.id, 'Lead assigned', `Lead assigned to ${assigned.full_name}`, { assignment_event: assignmentEvent }); ensureCustomerForLead(user, lead); syncTaggedLeadFollowUp(user, lead); persistState(); json(res, 200, { data: leadView(lead) }); return;
    }
    if (req.method === 'PATCH' && action === 'status') {
      const body = await readBody(req); if (body.status === 'New' && !memoryNewProjection(lead).is_new) { json(res,422,{error:'New is system-managed and cannot be restored to a worked lead.'}); return; } const nextStatus = body.status || lead.status; if (!leadStatuses.some(item => item.name === nextStatus && item.is_active !== false)) { json(res, 422, { error: 'Invalid lead status.' }); return; } if(applyMemoryLifecycle(user,lead,body)) {ensureCustomerForLead(user, lead);persistState();json(res,200,{data:leadView(lead)});return;} const oldStatus = lead.status; lead.status = nextStatus; const linkedCustomer = customers.find(item => item.lead_id === lead.id); if (linkedCustomer) linkedCustomer.customer_status = nextStatus; lead.priority = ['Low', 'Medium', 'High', 'VIP'].includes(body.priority) ? body.priority : lead.priority; lead.updated_at = new Date().toISOString().slice(0, 10); if (oldStatus !== lead.status) addLeadActivity(lead.id, user.id, 'Status changed', `${oldStatus} → ${lead.status}`); ensureCustomerForLead(user, lead); persistState(); json(res, 200, { data: leadView(lead) }); return;
    }
    if (req.method === 'POST' && action === 'notes') {
      const body = await readBody(req); const note = safeText(body.note, 2000); if (!note) { json(res, 400, { error: 'Note is required' }); return; } let saved;try { saved=memoryFollowUpWorkflow().saveNote(user,{leadId:lead.id,note,input:body}); } catch(error) { json(res,422,{error:error.message});return; }
      if (saved.target && !saved.target.customer_id && lead.assigned_agent_id) {
        const customer = ensureCustomerForLead(user, lead, { scheduledTask: true });
        if (customer) saved.target.customer_id = customer.id;
      }
      persistState(); json(res, 201, { data: saved.entry }); return;
    }
    if (req.method === 'POST' && action === 'tags') {
      const body = await readBody(req); const incoming = Array.isArray(body.tags) ? body.tags : body.tag ? [...(lead.tags || []), body.tag] : (lead.tags || []); const uniqueTags = []; const seen = new Set(); for (const value of stripNewTags(incoming)) { const tag = safeText(value, 40); const key = tag.toLowerCase(); if (tag && !seen.has(key)) { seen.add(key); uniqueTags.push(tag); } } if (applyMemoryLifecycle(user,lead,{...body,tags:uniqueTags})) { ensureCustomerForLead(user, lead); persistState(); json(res,201,{data:leadView(lead)}); return; } lead.tags = uniqueTags.slice(0,20); const linked = customers.find(item => item.lead_id === lead.id); if (linked) linked.tags = [...lead.tags]; if (!statusTags.isTerminal(lead.status, lead.tags) && hasActiveMemoryCustomerTag(lead.tags)) ensureCustomerForLead(user, lead); addLeadActivity(lead.id, user.id, 'Tags updated', lead.tags.join(', ') || 'None'); persistState(); json(res, 201, { data: leadView(lead) }); return;
    }
    json(res, 405, { error: 'Method not allowed' }); return;
  }

  if (req.method === 'GET' && ['/api/customers', '/api/customers/my'].includes(url.pathname)) {
    const assignedOnly = url.pathname.endsWith('/my');
    const user = assignedOnly ? requireAuth(req, res) : requireRole(req, res, ['super_admin', 'sales_manager']);
    if (!user) return;
    let paging;
    try { paging = parsePagination(url.searchParams); }
    catch (error) { if (!(error instanceof PaginationValidationError)) throw error; json(res, 400, { error: error.message }); return; }
    const rawTemperature = String(url.searchParams.get('temperature') || '').trim();
    const temperature = canonicalTemperature(rawTemperature);
    if (rawTemperature && !temperature) { json(res, 400, { error: 'Choose Very Cold, Cold, Moderate, Hot, or Very Hot.' }); return; }
    let taskFilters;
    try { taskFilters = readRecentTaskFilters(url.searchParams); }
    catch (error) { json(res, 400, { error: error.message }); return; }
    const result = memoryCustomerList(user, url.searchParams, { assignedOnly, temperature, paging, ...taskFilters });
    json(res, 200, { scope: assignedOnly ? 'assigned' : hasCompanyDataAccess(user) ? 'company' : 'team', ...result });
    return;
  }

  const customerMatch = url.pathname.match(/^\/api\/customers\/([^/]+)$/);
  if (customerMatch && req.method === 'GET') {
    const user = requireAuth(req, res); const customer = customers.find(item => item.id === customerMatch[1]);
    if (!customer) { json(res, 404, { error: 'Customer not found' }); return; }
    if (!canViewCustomer(user, customer)) { json(res, 403, { error: 'Access denied — customer is outside your ownership scope' }); return; }
    json(res, 200, { data: customerView(customer), notes: customerNotes.get(customer.id) || [], timeline: customerActivities.get(customer.id) || [], followUps: followUps.filter(item=>item.customer_id===customer.id && canViewFollowUp(user,item,true)).map(followUpView) }); return;
  }

  if (customerMatch && req.method === 'PATCH') {
    const user = requireAuth(req, res); const customer = customers.find(item => item.id === customerMatch[1]);
    if (!customer) { json(res, 404, { error: 'Customer not found' }); return; }
    if (!canViewCustomer(user, customer)) { json(res, 403, { error: 'Access denied — customer is outside your ownership scope' }); return; }
    const body = await readBody(req);
    if (body.customer_status !== undefined && !statusTags.isValid(body.customer_status)) { json(res,422,{error:'Invalid customer status.'}); return; }
    if (body.customer_status === 'New' && !memoryNewProjection(customer).is_new) { json(res,422,{error:'New is system-managed and cannot be restored to a worked client.'}); return; }
    if (body.email !== undefined && body.email && !validateEmail(String(body.email))) { json(res, 422, { error: 'Enter a valid email address.' }); return; }
    const contactFieldsTouched = ['phone', 'whatsapp_number', 'phone_numbers', 'city'].some(field => body[field] !== undefined);
    let contactPatch = null;
    if (contactFieldsTouched) {
      try { contactPatch = normalizeMemoryContact(body, customer); } catch (error) { json(res, 422, { error: error.message || 'Enter valid phone numbers.' }); return; }
      if (!contactPatch.phone) { json(res, 422, { error: 'A primary phone number is required.' }); return; }
    }
    if(applyMemoryLifecycle(user,findLead(customer.lead_id),body)) {json(res,200,{data:customerView(customer)});return;}
    const textFields = ['full_name', 'email', 'area', 'preferred_contact_method', 'interested_in', 'property_type', 'budget', 'preferred_location', 'purpose', 'buying_timeline'];
    textFields.forEach(field => { if (body[field] !== undefined) customer[field] = safeText(body[field], field === 'full_name' ? 120 : 240); });
    if (contactPatch) {
      Object.assign(customer, contactPatch);
      const linkedContact = findLead(customer.lead_id);
      if (linkedContact) Object.assign(linkedContact, contactPatch, { updated_at: new Date().toISOString() });
    }
    if (body.financing_required !== undefined) customer.financing_required = Boolean(body.financing_required);
    if (body.customer_status !== undefined) { customer.customer_status = body.customer_status; const linked = findLead(customer.lead_id); if (linked) linked.status = body.customer_status; }
    if (Array.isArray(body.tags)) { customer.tags = stripNewTags(body.tags.map(tag => safeText(tag, 60)).filter(Boolean).slice(0, 20)); const linked = findLead(customer.lead_id); if (linked) linked.tags = [...customer.tags]; }
    customer.updated_at = new Date().toISOString();
    addCustomerActivity(customer.id,user.id,body.tags !== undefined ? 'Tags updated' : 'Customer updated',body.tags !== undefined ? `Tags: ${customer.tags.join(', ') || 'None'}` : 'Customer profile details were updated.');
    json(res, 200, { data: customerView(customer) }); return;
  }

  const customerStatusMatch = url.pathname.match(/^\/api\/customers\/([^/]+)\/status$/);
  if (customerStatusMatch && req.method === 'PATCH') {
    const user = requireAuth(req, res); const customer = customers.find(item => item.id === customerStatusMatch[1]);
    if (!customer) { json(res, 404, { error: 'Customer not found' }); return; }
    if (!canViewCustomer(user, customer)) { json(res, 403, { error: 'Access denied — customer is outside your ownership scope' }); return; }
    const body = await readBody(req); if (body.status === 'New' && !memoryNewProjection(customer).is_new) {json(res,422,{error:'New is system-managed and cannot be restored to a worked client.'});return;} const allowedStatuses = customerStatuses.filter(item => item.is_active !== false).map(item => item.name); if (body.status && (!statusTags.isValid(body.status) || !allowedStatuses.includes(body.status))) { json(res, 400, { error: 'Invalid customer status' }); return; } if(applyMemoryLifecycle(user,findLead(customer.lead_id),body)) {json(res,200,{data:customerView(customer)});return;} const previous = customer.customer_status; customer.customer_status = body.status || previous; const linkedLead = findLead(customer.lead_id); if (linkedLead) linkedLead.status = customer.customer_status; addCustomerActivity(customer.id, user.id, 'Status changed', `${previous} → ${customer.customer_status}`); json(res, 200, { data: customerView(customer) }); return;
  }

  const customerActionMatch = url.pathname.match(/^\/api\/customers\/([^/]+)\/(notes|timeline|follow-ups)$/);
  if (customerActionMatch) {
    const user = requireAuth(req, res); const customer = customers.find(item => item.id === customerActionMatch[1]); const action = customerActionMatch[2];
    if (!customer) { json(res, 404, { error: 'Customer not found' }); return; }
    if (!canViewCustomer(user, customer)) { json(res, 403, { error: 'Access denied — customer is outside your ownership scope' }); return; }
    if (action === 'timeline' && req.method === 'GET') { json(res, 200, { data: customerActivities.get(customer.id) || [] }); return; }
    if (action === 'notes' && req.method === 'GET') { json(res, 200, { data: customerNotes.get(customer.id) || [] }); return; }
    if (action === 'notes' && req.method === 'POST') { const body=await readBody(req);const noteText=safeText(body.note,2000);if(!noteText){json(res,400,{error:'Note is required'});return;}let saved;try{saved=memoryFollowUpWorkflow().saveNote(user,{customerId:customer.id,note:noteText,input:body});}catch(error){json(res,422,{error:error.message});return;}json(res,201,{data:saved.entry});return; }
    if (action === 'follow-ups' && req.method === 'GET') { json(res, 200, { data: followUps.filter(item => (item.customer_id===customer.id || (!item.customer_id && item.lead_id===customer.lead_id)) && canViewFollowUp(user,item,true)).map(followUpView) }); return; }
    if (action === 'follow-ups' && req.method === 'POST') {
      const body = await readBody(req);
      const raw = String(body.due_date || '');
      const date = raw.match(/\d{4}-\d{2}-\d{2}/)?.[0] || followUpDates.todayInTimezone(new Date(Date.now() + (/tomorrow/i.test(raw) ? 86400000 : 0)));
      const clock = raw.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
      let hour = Number(clock?.[1] || 10);
      if (clock?.[3]?.toUpperCase() === 'PM' && hour < 12) hour += 12;
      if (clock?.[3]?.toUpperCase() === 'AM' && hour === 12) hour = 0;
      const time = body.due_time || (clock ? `${String(hour).padStart(2,'0')}:${clock[2]}` : '10:00');
      if (!validateIsoDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) { json(res,400,{error:'A valid due date and time are required'}); return; }
      const result = memoryFollowUpWorkflow().schedule(user,customer,{ due_date:date,due_time:time,follow_up_type:safeText(body.type || 'General Follow-up',80),notes:safeText(body.note,2000),priority:['Low','Medium','High','VIP'].includes(body.priority) ? body.priority : undefined });
      addFollowUpNotification(result.item,'follow_up_due'); persistState();
      json(res,result.created ? 201 : 200,{data:followUpView(result.item),followUp:followUpView(result.item)}); return;
    }
    json(res, 405, { error: 'Method not allowed' }); return;
  }

  if (url.pathname === '/api/reports/coaching-actions') {
    if (req.method === 'GET') {
      const actor = requireRole(req, res, ['super_admin', 'sales_manager', 'project_manager', 'sales_agent']);
      if (!actor) return;
      const agentId = url.searchParams.get('agentId') || '';
      const status = url.searchParams.get('status') || '';
      const data = managerCoachingActions.filter(item => {
        const target = users.find(candidate => candidate.id === item.agent_id);
        return target && !item.deleted_at && (!agentId || target.id === agentId)
          && (actor.role === 'super_admin' || ['sales_manager', 'project_manager'].includes(actor.role) && target.team_id === actor.team_id || actor.role === 'sales_agent' && target.id === actor.id)
          && (!status || effectiveCoachingStatus(item) === status);
      }).map(item => ({ ...item, status: effectiveCoachingStatus(item) }));
      json(res, 200, { data, timezone: CRM_TIMEZONE });
      return;
    }
    if (req.method === 'POST') {
      const actor = requireRole(req, res, ['super_admin', 'sales_manager', 'project_manager']);
      if (!actor) return;
      const body = await readBody(req);
      try {
        const input = normalizeCoachingAction(body);
        const target = users.find(candidate => candidate.id === input.agentId && ['sales_agent', 'sales_manager'].includes(candidate.role) && candidate.status === 'active');
        if (!target || actor.role !== 'super_admin' && target.team_id !== actor.team_id) { json(res, 422, { error: { code: 'COACHING_AGENT_INVALID', message: 'Agent is outside your permitted team or is inactive.' } }); return; }
        const now = new Date().toISOString();
        const action = { id: crypto.randomUUID(), ...input, manager_id: actor.id, manager_name: actor.full_name, agent_id: target.id, agent_name: target.full_name, status: 'pending', agent_acknowledged_at: null, agent_acknowledgement: null, completed_at: null, created_at: now, updated_at: now, history: [{ eventType: 'created', actorName: actor.full_name, createdAt: now }] };
        managerCoachingActions.unshift(action);
        if (!notifications.has(target.id)) notifications.set(target.id, []);
        notifications.get(target.id).unshift({ id: crypto.randomUUID(), event_type: 'manager_coaching_action_assigned', title: 'New manager coaching action', message: `${actor.full_name} assigned a ${input.priority} priority action due ${input.dueDate}.`, related_entity_type: 'manager_coaching_action', related_entity_id: action.id, is_read: false, created_at: now });
        json(res, 201, { data: action });
      } catch (error) {
        if (error instanceof CoachingInputError) { json(res, 422, { error: { code: error.code, message: error.message, field: error.field } }); return; }
        throw error;
      }
      return;
    }
    json(res, 405, { error: 'Method not allowed' });
    return;
  }
  const coachingActionMatch = url.pathname.match(/^\/api\/reports\/coaching-actions\/([^/]+)$/);
  if (coachingActionMatch && req.method === 'PATCH') {
    const actor = requireRole(req, res, ['super_admin', 'sales_manager', 'project_manager', 'sales_agent']);
    if (!actor) return;
    const action = managerCoachingActions.find(item => item.id === coachingActionMatch[1] && !item.deleted_at);
    if (!action) { json(res, 404, { error: 'Coaching action not found in your permitted scope.' }); return; }
    const target = users.find(candidate => candidate.id === action.agent_id);
    const isAgent = actor.role === 'sales_agent' && actor.id === action.agent_id;
    const isManager = actor.role === 'super_admin' || ['sales_manager', 'project_manager'].includes(actor.role) && target?.team_id === actor.team_id;
    if (!isAgent && !isManager) { json(res, 404, { error: 'Coaching action not found in your permitted scope.' }); return; }
    const body = await readBody(req);
    if (body.acknowledge === true) {
      if (!isAgent) { json(res, 403, { error: 'Only the assigned agent can acknowledge this action.' }); return; }
      action.agent_acknowledged_at ||= new Date().toISOString();
      action.agent_acknowledgement = safeText(body.acknowledgement || '', 1000) || null;
      action.history.unshift({ eventType: 'acknowledged', actorName: actor.full_name, note: action.agent_acknowledgement, createdAt: action.agent_acknowledged_at });
    } else {
      if (!isManager) { json(res, 403, { error: 'Only a manager can change coaching action status.' }); return; }
      try {
        const nextStatus = transitionCoachingAction(action, body.status, actor.role);
        const now = new Date().toISOString();
        action.status = nextStatus;
        action.completed_at = nextStatus === 'completed' ? action.completed_at || now : null;
        action.updated_at = now;
        action.history.unshift({ eventType: nextStatus === 'completed' ? 'completed' : nextStatus === 'in_progress' ? 'started' : 'edited', actorName: actor.full_name, createdAt: now });
      } catch (error) {
        if (error instanceof CoachingInputError) { json(res, 422, { error: { code: error.code, message: error.message, field: error.field } }); return; }
        throw error;
      }
    }
    json(res, 200, { data: { ...action, status: effectiveCoachingStatus(action) } });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/reports/sales-activity') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']);
    if (user) {
      try {
        const data = salesActivityResponseFor(user, url.searchParams);
        json(res, 200, { data, meta: { apiVersion: '1', requestId: crypto.randomUUID(), source: 'source_query', isStale: false } });
      } catch (error) {
        if (error instanceof ReportFilterError) json(res, 400, { error: { code: error.code, message: error.message, field: error.field, requestId: crypto.randomUUID() } });
        else throw error;
      }
    }
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/reports/summary') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']); if (user) { const report = reportResponseFor(user, url.searchParams); json(res, 200, { scope: report.scope, data: report.summary, meta: report.meta }); } return;
  }
  if (req.method === 'GET' && url.pathname === '/api/reports/agents') { const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']); if (user) { const report = reportResponseFor(user, url.searchParams); json(res, 200, { data: report.agentReports, meta: report.meta }); } return; }
  const reportAgentDetailMatch = url.pathname.match(/^\/api\/reports\/agents\/([^/]+)$/);
  if (reportAgentDetailMatch && req.method === 'GET') { const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']); if (user) { const detail = reportAgentDetailFor(user, reportAgentDetailMatch[1], url.searchParams); if (!detail) { json(res, 404, { error: 'Agent report not found in your permitted scope' }); return; } json(res, 200, { data: detail }); } return; }
  const reportAgentMatch = url.pathname.match(/^\/api\/reports\/agents\/([^/]+)(?:\/(leads|follow-ups|customers|activity))?$/);
  if (reportAgentMatch && req.method === 'GET') { const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']); const target = users.find(item => item.id === reportAgentMatch[1]); if (!target) { json(res, 404, { error: 'Agent not found' }); return; } if (!user) return; if (user.role === 'sales_agent' ? String(target.id) !== String(user.id) : !agentInScope(user, target)) { json(res, 403, { error: 'Access denied - agent is outside your reporting scope' }); return; } const tab = reportAgentMatch[2]; if (user.role === 'hr' && ['leads', 'customers', 'follow-ups', 'activity'].includes(tab)) { json(res, 403, { error: 'HR reports provide aggregate activity only.' }); return; } if (tab === 'leads') { json(res, 200, { data: leads.filter(item => item.assigned_agent_id === target.id).map(leadView) }); return; } if (tab === 'follow-ups') { json(res, 200, { data: followUps.filter(item => item.assigned_agent_id === target.id).map(followUpView) }); return; } if (tab === 'customers') { json(res, 200, { data: customers.filter(item => item.assigned_agent_id === target.id).map(customerView) }); return; } if (tab === 'activity') { json(res, 200, { data: userActivities.get(target.id) || [] }); return; } json(res, 200, { data: agentView(user, target) }); return; }
  if (req.method === 'POST' && url.pathname === '/api/reports/export') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']);
    if (user) {
      const body = await readBody(req);
      if ([body?.reportSection, ...url.searchParams.getAll('reportSection')].some(section => typeof section === 'string' && section.trim().toLowerCase() === 'kpi')) {
        return json(res, 400, { error: { code: 'KPI_SNAPSHOT_REQUIRED', message: 'Use the dedicated KPI snapshot and /api/reports/kpi/export endpoint.' } });
      }
      const params = new URLSearchParams();
      const activityExport = body.reportSection === 'activity';
      const exportFilterKeys = activityExport
        ? ['dateRange', 'teamId', 'agentId', 'startDate', 'endDate']
        : ['dateRange', 'teamId', 'agentId', 'leadStatus', 'leadSource', 'followUpStatus', 'clientType', 'city', 'sortBy', 'sortDirection', 'startDate', 'endDate'];
      exportFilterKeys.forEach(key => { if (body[key] && body[key] !== 'all') params.set(key, String(body[key])); });
      const report = salesActivityResponseFor(user, params);
      let csv;
      if (activityExport) {
        const totals = (report.activity.byHour || []).reduce((sum, row) => ({ call: sum.call + Number(row.call || 0), meeting: sum.meeting + Number(row.meeting || 0), message: sum.message + Number(row.message || 0), visit: sum.visit + Number(row.visit || 0), followUps: sum.followUps + Number(row.followUps || 0), total: sum.total + Number(row.total || 0) }), { call: 0, meeting: 0, message: 0, visit: 0, followUps: 0, total: 0 });
        const hourLabel = hour => `${Number(hour) % 12 || 12} ${Number(hour) < 12 ? 'AM' : 'PM'}`;
        csv = ['Hour,Calls,Meetings,Messages,Visits,Follow-ups,Total', ...(report.activity.byHour || []).map(row => [hourLabel(row.hour), row.call || 0, row.meeting || 0, row.message || 0, row.visit || 0, row.followUps || 0, row.total || 0].map(csvCell).join(',')), ['Working-day total', totals.call, totals.meeting, totals.message, totals.visit, totals.followUps, totals.total].map(csvCell).join(',')].join('\n');
      } else {
        csv = ['Agent,Assigned,Contacted,ART %,Overdue,Closed Won,Not Interested,Last Activity', ...report.agents.map(row => [row.agentName, row.assignedLeads, row.contactedLeads, `${row.responseSlaRatePercent}%`, row.overdueFollowUps, row.closedWonCount, row.notInterestedCount, row.lastActivityAt || ''].map(csvCell).join(','))].join('\n');
      }
      const stamp = new Date().toISOString().slice(0, 10);
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${activityExport ? 'aureum-activity-report' : 'aureum-kpi-report'}-${stamp}.csv"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Report-Snapshot-Id': report.snapshotId });
      res.end(csv);
    }
    return;
  }
  if (req.method === 'GET' && url.pathname.match(/^\/api\/reports\/export\/(pdf|excel)$/)) { const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'project_manager']); if (user) { const rows = reportRowsFor(user); const csv = ['Agent,Role,Assigned Leads,Follow-ups Completed,Overdue Follow-ups,Closed Deals,Conversion Rate', ...rows.map(row => [row.name, row.role, row.assignedLeads, row.followUpsCompleted, row.overdueFollowUps, row.closedDeals, row.conversionRate].join(','))].join('\n'); res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="aureum-agent-report.csv"' }); res.end(csv); } return; }

  if (req.method === 'GET' && url.pathname === '/api/agents') { const user = requireRole(req, res, ['super_admin', 'sales_manager']); if (user) { const dateFrom = url.searchParams.get('dateFrom') || ''; const dateTo = url.searchParams.get('dateTo') || ''; const scoped = reportUsersFor(user).filter(target => filterDateInRange(target.created_at, dateFrom, dateTo)); json(res, 200, { data: scoped.map(target => agentView(user, target)), timezone: CRM_TIMEZONE }); } return; }
  if (req.method === 'POST' && url.pathname === '/api/agents') { const actor = requireRole(req, res, ['super_admin', 'sales_manager']); if (actor) { const body = await readBody(req);
    if (body.screen_access !== undefined || body.screenAccess !== undefined) { json(res, 422, { error: 'Configure screen access separately through Access Control.' }); return; }
    const role = body.role || 'sales_agent'; if (!body.full_name || !body.email || !body.password || !['sales_agent', 'sales_manager', 'hr', 'project_manager'].includes(role) || (isSalesManagerScopeRole(actor.role) && role !== 'sales_agent')) { json(res, 400, { error: 'Name, email, password, and an allowed role are required' }); return; } if (users.some(item => item.email === String(body.email).toLowerCase())) { json(res, 409, { error: 'Email already exists' }); return; } const created = { id: `usr_${String(users.length + 1).padStart(3, '0')}`, full_name: body.full_name, email: String(body.email).toLowerCase(), phone: body.phone || '', password_hash: passwordHash(body.password), role, team_id: isSalesManagerScopeRole(actor.role) ? actor.team_id : body.team_id || null, status: body.status || 'active', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }; users.push(created); userActivities.set(created.id, [{ id: crypto.randomUUID(), activity_type: 'Staff user created', description: `${created.full_name} added to the workspace as ${USER_ROLE_LABELS[created.role]}.`, created_at: new Date().toISOString() }]); json(res, 201, { data: agentView(actor, created) }); } return; }
  const agentMatch = url.pathname.match(/^\/api\/agents\/([^/]+)(?:\/(status|team|leads|follow-ups|customers|activity))?$/);
  if (agentMatch) {
    const actor = requireRole(req, res, ['super_admin', 'sales_manager']);
    if (!actor) return;
    const target = users.find(item => item.id === agentMatch[1]);
    if (!target) { json(res, 404, { error: 'Agent not found' }); return; }
    if (isSalesManagerScopeRole(actor.role) && (!actor.team_id || target.team_id !== actor.team_id || target.role !== 'sales_agent')) { json(res, 403, { error: 'Managers can only access sales agents in their own team' }); return; }
    if (!agentInScope(actor, target)) { json(res, 403, { error: 'Access denied — agent is outside your management scope' }); return; }
    const action = agentMatch[2];
    if (req.method === 'GET') {
      if (action === 'leads') { json(res, 200, { data: leads.filter(item => item.assigned_agent_id === target.id).map(leadView) }); return; }
      if (action === 'follow-ups') { json(res, 200, { data: followUps.filter(item => item.assigned_agent_id === target.id).map(followUpView) }); return; }
      if (action === 'customers') { json(res, 200, { data: customers.filter(item => item.assigned_agent_id === target.id).map(customerView) }); return; }
      if (action === 'activity') { json(res, 200, { data: userActivities.get(target.id) || [] }); return; }
      json(res, 200, { data: agentView(actor, target) }); return;
    }
    if (req.method === 'PATCH') {
      const body = await readBody(req);
      if (action === 'status') target.status = body.status || target.status;
      else if (action === 'team') {
        if (actor.role !== 'super_admin') { json(res, 403, { error: 'Only Super Admin can change teams' }); return; }
        target.team_id = body.team_id || null;
      } else {
        if (isSalesManagerScopeRole(actor.role)) {
          const nextRole = body.role ?? target.role;
          const nextTeamId = body.team_id ?? target.team_id;
          if (target.role !== 'sales_agent' || nextRole !== 'sales_agent' || nextTeamId !== actor.team_id) { json(res, 403, { error: 'Managers can only edit sales agents in their own team' }); return; }
        }
        if (body.screen_access !== undefined || body.screenAccess !== undefined) { json(res, 422, { error: 'Configure screen access separately through Access Control.' }); return; }
        ['full_name', 'email', 'phone', 'role', 'team_id', 'status'].forEach(field => { if (body[field] !== undefined) target[field] = body[field]; });
        removeIneligibleHrGrants(target);
        if (body.password) target.password_hash = passwordHash(body.password);
      }
      target.updated_at = new Date().toISOString();
      userActivities.set(target.id, [{ id: crypto.randomUUID(), activity_type: 'Agent updated', description: `${target.full_name} profile was updated.`, created_at: new Date().toISOString() }, ...(userActivities.get(target.id) || [])]);
      json(res, 200, { data: agentView(actor, target) }); return;
    }
    json(res, 405, { error: 'Method not allowed' }); return;
  }

  if (req.method === 'GET' && url.pathname === '/api/search') {
    const user = requireAuth(req, res);
    if (user) {
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      if (!q) { json(res, 200, { data: { leads: [], customers: [], agents: [], followUps: [] }, total: 0 }); return; }
      const matches = (value) => String(value || '').toLowerCase().includes(q);
      const scopedLeads = leads.filter(item => canViewLead(user, item)).filter(item => [item.full_name, item.phone, item.email, item.interested_in, item.lead_source].some(matches)).slice(0, 8).map(leadView);
      const scopedCustomers = customers.filter(item => canViewCustomer(user, item)).filter(item => [item.full_name, item.phone, item.email, item.interested_in, item.city].some(matches)).slice(0, 8).map(customerView);
      const scopedFollowUps = followUps.filter(item => canViewFollowUp(user, item)).filter(item => [item.customer_name, item.customer_phone, item.assigned_agent, item.follow_up_type, item.notes].some(matches)).slice(0, 8).map(followUpView);
      const scopedAgents = user.role === 'super_admin' || isSalesManagerScopeRole(user.role) ? reportUsersFor(user).filter(item => [item.full_name, item.email, item.phone, item.role].some(matches)).slice(0, 8).map(item => agentView(user, item)) : [];
      const data = { leads: scopedLeads, customers: scopedCustomers, agents: scopedAgents, followUps: scopedFollowUps };
      addActivityLog(user.id, 'search', q, 'Global search', `Global search performed for “${q}”.`);
      json(res, 200, { data, total: Object.values(data).reduce((sum, items) => sum + items.length, 0) });
    }
    return;
  }

  if (url.pathname === '/api/mobile/push-tokens' && (req.method === 'POST' || req.method === 'DELETE')) {
    const user = requireAuth(req, res);
    if (!user) return;
    const body = await readBody(req);
    const token = String(body.token || '').trim();
    if (!token || token.length > 512) { json(res, 422, { error: 'A valid mobile push token is required.' }); return; }
    const existing = mobilePushTokens.get(user.id) || [];
    if (req.method === 'POST') {
      const next = existing.filter(item => item.token !== token);
      next.unshift({ token, platform: String(body.platform || 'android'), device_name: safeText(body.device_name, 160), app_version: safeText(body.app_version, 40), updated_at: new Date().toISOString() });
      mobilePushTokens.set(user.id, next.slice(0, 5));
      persistState();
      json(res, 200, { data: { registered: true, platform: next[0].platform } });
      return;
    }
    mobilePushTokens.set(user.id, existing.filter(item => item.token !== token));
    persistState();
    json(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/web-push/public-key') { json(res, 200, { publicKey: webPushPublicKey || null }); return; }
  if (url.pathname === '/api/web-push/subscription' && (req.method === 'POST' || req.method === 'DELETE')) {
    const user = requireAuth(req, res);
    if (!user) return;
    const body = await readBody(req);
    const subscription = body.subscription || body;
    if (req.method === 'POST') {
      if (!validSubscription(subscription)) { json(res, 422, { error: 'A valid browser push subscription is required.' }); return; }
      const existing = webPushSubscriptions.get(user.id) || [];
      const next = existing.filter(item => item.endpoint !== subscription.endpoint);
      next.unshift({ endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth }, user_agent: safeText(req.headers['user-agent'], 500), updated_at: new Date().toISOString() });
      webPushSubscriptions.set(user.id, next.slice(0, 5));
      persistState();
      json(res, 200, { data: { registered: true } });
      return;
    }
    const existing = webPushSubscriptions.get(user.id) || [];
    webPushSubscriptions.set(user.id, existing.filter(item => item.endpoint !== subscription.endpoint));
    persistState();
    json(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/notifications') {
    const user = requireAuth(req, res);
    if (user) { const items = (notifications.get(user.id) || []).filter(item=>!item.cancelled_by_closure).sort((a, b) => b.created_at.localeCompare(a.created_at)); json(res, 200, { data: items.map(notificationView), unread: items.filter(item => !item.is_read).length }); }
    return;
  }
  const notificationMatch = url.pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
  if (notificationMatch && req.method === 'PATCH') {
    const user = requireAuth(req, res); const item = (notifications.get(user?.id) || []).find(entry => entry.id === notificationMatch[1]);
    if (!item) { json(res, 404, { error: 'Notification not found' }); return; }
    item.is_read = true; item.read_at = new Date().toISOString(); json(res, 200, { data: notificationView(item) }); return;
  }
  if (req.method === 'PATCH' && url.pathname === '/api/notifications/read-all') {
    const user = requireAuth(req, res); if (user) { (notifications.get(user.id) || []).forEach(item => { item.is_read = true; item.read_at = new Date().toISOString(); }); json(res, 200, { ok: true }); } return;
  }

  if (req.method === 'GET' && url.pathname === '/api/activity-logs') {
    const user = requireAuth(req, res);
    if (user) {
      const visible = activityLogs.filter(item => user.role === 'super_admin' || item.actor_user_id === user.id || (isSalesManagerScopeRole(user.role) && users.find(actor => actor.id === item.actor_user_id)?.team_id === user.team_id)).slice(0, 100);
      json(res, 200, { data: visible });
    }
    return;
  }

  if (url.pathname === '/api/settings/webhooks' || url.pathname.startsWith('/api/settings/webhooks/')) {
    const user = requireRole(req, res, ['super_admin']);
    if (!user) return;
    if (req.method === 'GET' && url.pathname === '/api/settings/webhooks') { json(res, 200, { data: webhookConnections.map(webhookConnectionView), meta: { total: webhookConnections.length } }); return; }
    if (req.method === 'POST' && url.pathname === '/api/settings/webhooks') {
      const body = await readBody(req); const connectionName = safeText(body.connectionName || body.connection_name, 120); const sourceType = safeText(body.sourceType || body.source_type, 60); const sourcePlatform = safeText(body.sourcePlatform || body.source_platform, 40);
      if (!connectionName || !WEBHOOK_SOURCE_TYPES.includes(sourceType) || !WEBHOOK_PLATFORMS.includes(sourcePlatform)) { json(res, 422, { error: 'Connection name, source type, and platform are required.' }); return; }
      const assignedAgent = users.find(item => item.id === (body.defaultAssignedAgent || body.default_assigned_agent) && item.status === 'active' && ['sales_agent', 'sales_manager'].includes(item.role)); const now = new Date().toISOString(); const id = `wh_${crypto.randomUUID().slice(0, 10)}`; const secret = webhookSecret();
      const created = { id, connection_name: connectionName, source_type: sourceType, source_platform: sourcePlatform, webhook_url: `/api/webhooks/leads/${id}`, secret_hash: webhookHash(secret), secret_token_masked: '••••••••', status: 'Inactive', default_lead_source: safeText(body.defaultLeadSource || body.default_lead_source || (sourcePlatform === 'meta' ? 'Meta Lead Ads' : 'Webhook'), 80), default_lead_status: WEBHOOK_STATUSES.includes(body.defaultLeadStatus) ? body.defaultLeadStatus : safeText(body.defaultLeadStatus || body.default_lead_status || 'New', 80), default_tags: (Array.isArray(body.defaultTags || body.default_tags) ? (body.defaultTags || body.default_tags) : ['Imported Lead', 'Webhook Lead']).map(tag => safeText(tag, 40)).filter(Boolean).slice(0, 20), default_assigned_team: safeText(body.defaultAssignedTeam || body.default_assigned_team, 80) || null, default_assigned_agent: assignedAgent?.id || null, auto_assign_lead: Boolean(body.autoAssignLead || body.auto_assign_lead) && Boolean(assignedAgent), duplicate_check_rule: WEBHOOK_DUPLICATE_RULES.includes(body.duplicateCheckRule || body.duplicate_check_rule) ? (body.duplicateCheckRule || body.duplicate_check_rule) : 'externalLeadId', field_mappings: {}, failed_attempts: 0, unauthorized_attempts: 0, created_by: user.id, created_at: now, updated_at: now };
      webhookConnections.unshift(created); addActivityLog(user.id, 'settings', id, 'webhook_connection_created', `${connectionName} webhook connection was created.`); json(res, 201, { data: webhookConnectionView(created), secretToken: secret, message: 'Copy this secret now. It will not be shown again.' }); return;
    }
    const failedPath = url.pathname === '/api/settings/webhooks/failed-leads';
    if (failedPath && req.method === 'GET') { json(res, 200, { data: failedWebhookLeads.map(item => ({ ...item, payload: undefined })), meta: { total: failedWebhookLeads.length } }); return; }
    const convertMatch = url.pathname.match(/^\/api\/settings\/webhooks\/failed-leads\/([^/]+)\/convert$/);
    if (convertMatch && req.method === 'POST') { const item = failedWebhookLeads.find(entry => entry.id === convertMatch[1]); const connection = webhookConnectionById(item?.connection_id); if (!item || !connection) { json(res, 404, { error: 'Failed webhook lead not found.' }); return; } const result = ingestWebhookLead(connection, item.payload, { actorId: user.id }); if (!result.ok) { json(res, 422, { error: result.error }); return; } item.converted = true; item.converted_lead_id = result.lead.id; json(res, 200, { data: result.lead }); return; }
    const detailMatch = url.pathname.match(/^\/api\/settings\/webhooks\/([^/]+)$/);
    if (detailMatch && req.method === 'GET') { const item = webhookConnectionById(detailMatch[1]); if (!item) { json(res, 404, { error: 'Webhook connection not found.' }); return; } json(res, 200, { data: webhookConnectionView(item) }); return; }
    const logsMatch = url.pathname.match(/^\/api\/settings\/webhooks\/([^/]+)\/logs$/);
    if (logsMatch && req.method === 'GET') { const connection = webhookConnectionById(logsMatch[1]); if (!connection) { json(res, 404, { error: 'Webhook connection not found.' }); return; } let data = webhookLogs.filter(item => item.connection_id === connection.id); const status = url.searchParams.get('status'); if (status) data = data.filter(item => item.status === status); json(res, 200, { data: data.slice(0, 200).map(webhookLogView), meta: { total: data.length } }); return; }
    const mappingsMatch = url.pathname.match(/^\/api\/settings\/webhooks\/([^/]+)\/field-mappings$/);
    if (mappingsMatch) { const connection = webhookConnectionById(mappingsMatch[1]); if (!connection) { json(res, 404, { error: 'Webhook connection not found.' }); return; } if (req.method === 'GET') { json(res, 200, { data: connection.field_mappings || {} }); return; } if (req.method === 'PATCH') { const body = await readBody(req); if (!body.mappings || typeof body.mappings !== 'object' || Array.isArray(body.mappings)) { json(res, 422, { error: 'Mappings must be an object.' }); return; } connection.field_mappings = Object.fromEntries(Object.entries(body.mappings).slice(0, 50).map(([key, value]) => [safeText(key, 80), safeText(value, 160)])); connection.updated_at = new Date().toISOString(); addActivityLog(user.id, 'settings', connection.id, 'webhook_field_mappings_updated', `${connection.connection_name} field mappings were updated.`); json(res, 200, { data: connection.field_mappings }); return; } }
    const actionMatch = url.pathname.match(/^\/api\/settings\/webhooks\/([^/]+)\/(enable|disable|regenerate-secret|test|test-payload)$/);
    if (actionMatch) { const connection = webhookConnectionById(actionMatch[1]); const action = actionMatch[2]; if (!connection) { json(res, 404, { error: 'Webhook connection not found.' }); return; }
      if (action === 'enable' || action === 'disable') { if (req.method !== 'PATCH') { json(res, 405, { error: 'Method not allowed.' }); return; } connection.status = action === 'enable' ? 'Active' : 'Inactive'; connection.updated_at = new Date().toISOString(); addActivityLog(user.id, 'settings', connection.id, `webhook_${action}d`, `${connection.connection_name} was ${action}d.`); json(res, 200, { data: webhookConnectionView(connection) }); return; }
      if (action === 'regenerate-secret') { if (req.method !== 'POST') { json(res, 405, { error: 'Method not allowed.' }); return; } const secret = webhookSecret(); connection.secret_hash = webhookHash(secret); connection.secret_token_masked = '••••••••'; connection.updated_at = new Date().toISOString(); addActivityLog(user.id, 'settings', connection.id, 'webhook_secret_regenerated', `${connection.connection_name} secret was regenerated.`); json(res, 200, { data: webhookConnectionView(connection), secretToken: secret, message: 'Copy this secret now. The previous secret is invalid.' }); return; }
      if (action === 'test' || action === 'test-payload') { if (req.method !== 'POST') { json(res, 405, { error: 'Method not allowed.' }); return; } const body = await readBody(req); if (action === 'test') { connection.status = 'Active'; createWebhookLog(connection, 'Success', 'Connection test passed', { raw: { source: 'connection_test', platform: connection.source_platform } }, '', null, user.id); json(res, 200, { data: { success: true, message: 'Connection test passed. The connection is active.' } }); return; } const result = ingestWebhookLead(connection, body.payload || body, { dryRun: true, actorId: user.id }); if (!result.ok) { json(res, 422, { error: result.error, preview: result.fields }); return; } json(res, 200, { data: { normalizedLead: result.preview, duplicate: Boolean(result.duplicate), existingLead: result.duplicate ? result.lead : null } }); return; }
    }
    if (detailMatch && req.method === 'PATCH') { const connection = webhookConnectionById(detailMatch[1]); if (!connection) { json(res, 404, { error: 'Webhook connection not found.' }); return; } const body = await readBody(req); const nextName = safeText(body.connectionName || body.connection_name, 120); if (nextName) connection.connection_name = nextName; if (body.status !== undefined && WEBHOOK_STATUSES.includes(body.status)) connection.status = body.status; if (body.defaultLeadSource || body.default_lead_source) connection.default_lead_source = safeText(body.defaultLeadSource || body.default_lead_source, 80); if (body.defaultLeadStatus || body.default_lead_status) connection.default_lead_status = safeText(body.defaultLeadStatus || body.default_lead_status, 80); if (Array.isArray(body.defaultTags || body.default_tags)) connection.default_tags = (body.defaultTags || body.default_tags).map(tag => safeText(tag, 40)).filter(Boolean).slice(0, 20); connection.updated_at = new Date().toISOString(); addActivityLog(user.id, 'settings', connection.id, 'webhook_connection_updated', `${connection.connection_name} webhook connection was updated.`); json(res, 200, { data: webhookConnectionView(connection) }); return; }
    json(res, 404, { error: 'Webhook route not found.' }); return;
  }

  if (url.pathname === '/api/settings/customer-statuses' && req.method === 'GET') { const user = requireAuth(req, res); if (user) { json(res, 200, { data: customerStatuses }); } return; }

  if (url.pathname === '/api/settings' || url.pathname.startsWith('/api/settings/')) {
    const user = requireRole(req, res, ['super_admin']);
    if (!user) return;
    if (req.method === 'GET' && url.pathname === '/api/settings') { json(res, 200, { requestedBy: user.role, data: settingsView() }); return; }
    if (req.method === 'PATCH' && url.pathname === '/api/settings/company') {
      const body = await readBody(req); if (body.company_name !== undefined && !String(body.company_name).trim()) { json(res, 422, { error: 'Company name is required' }); return; }
      ['company_name', 'crm_name', 'logo_url', 'email', 'phone', 'address', 'timezone', 'currency'].forEach(field => { if (body[field] !== undefined) systemSettings.company[field] = String(body[field]).trim(); });
      addActivityLog(user.id, 'settings', 'company', 'Settings updated', 'Company settings were updated.'); json(res, 200, { data: settingsView().company }); return;
    }
    if (req.method === 'PATCH' && url.pathname === '/api/settings/preferences') {
      const body = await readBody(req); if (body.default_table_page_size !== undefined && ![10, 25, 50, 100].includes(Number(body.default_table_page_size))) { json(res, 422, { error: 'Table page size must be 10, 25, 50, or 100' }); return; }
      ['default_lead_status', 'default_lead_source', 'default_dashboard_range', 'default_timezone', 'default_currency', 'default_table_page_size', 'default_follow_up_reminder_minutes'].forEach(field => { if (body[field] !== undefined) systemSettings.preferences[field] = ['default_table_page_size', 'default_follow_up_reminder_minutes'].includes(field) ? Number(body[field]) : String(body[field]); });
      addActivityLog(user.id, 'settings', 'preferences', 'Settings updated', 'CRM preferences were updated.'); json(res, 200, { data: settingsView().preferences }); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/settings/security') { json(res, 200, { data: systemSettings.security }); return; }
    if (req.method === 'PATCH' && url.pathname === '/api/settings/security') {
      const body = await readBody(req); const numeric = ['temporary_password_expiry_hours', 'minimum_password_length']; const flags = ['force_password_change_first_login', 'require_uppercase', 'require_lowercase', 'require_number', 'require_special_character', 'block_inactive_suspended_login'];
      numeric.forEach(field => { if (body[field] !== undefined) systemSettings.security[field] = Math.max(field === 'minimum_password_length' ? 8 : 1, Number(body[field])); }); flags.forEach(field => { if (body[field] !== undefined) systemSettings.security[field] = Boolean(body[field]); });
      addActivityLog(user.id, 'settings', 'security', 'Security policy updated', 'Global authentication and password policy was updated.'); json(res, 200, { data: systemSettings.security }); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/settings/email-access') { json(res, 200, { data: systemSettings.email_access }); return; }
    if (req.method === 'PATCH' && url.pathname === '/api/settings/email-access') {
      const body = await readBody(req); ['sender_name', 'sender_email', 'access_email_subject', 'access_email_template', 'password_reset_subject', 'password_reset_template'].forEach(field => { if (body[field] !== undefined) systemSettings.email_access[field] = String(body[field]).trim(); }); if (body.email_enabled !== undefined) systemSettings.email_access.email_enabled = Boolean(body.email_enabled);
      addActivityLog(user.id, 'settings', 'email-access', 'Email settings updated', 'Access email and password reset templates were updated.'); json(res, 200, { data: systemSettings.email_access }); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/settings/permissions') {
      const roleKey = { super_admin: 'SUPER_ADMIN', sales_manager: 'SALES_MANAGER', sales_agent: 'SALES_AGENT', hr: 'HR', project_manager: 'PROJECT_MANAGER' };
      const managerPermissions = ['dashboard.view', 'leads.view_all', 'leads.view_own', 'leads.create', 'leads.assign', 'customers.view', 'followups.manage', 'reports.view', 'agents.manage'];
      const data = permissionCatalog.map(([key, label]) => ({ key, label, super_admin: true, sales_manager: managerPermissions.includes(key), sales_agent: ['dashboard.view', 'leads.view_own', 'leads.create', 'customers.view', 'followups.manage'].includes(key), hr: ['dashboard.view', 'followups.manage', 'reports.view'].includes(key), project_manager: managerPermissions.includes(key) }));
      json(res, 200, { roles: roleKey, data }); return;
    }
    if (req.method === 'PATCH' && url.pathname === '/api/settings/permissions') { addActivityLog(user.id, 'settings', 'permissions', 'Permission settings reviewed', 'Fixed Phase 1 role permissions were reviewed.'); json(res, 200, { data: { message: 'Phase 1 role permissions are fixed by policy.' } }); return; }
    if (req.method === 'GET' && url.pathname === '/api/settings/notifications') { json(res, 200, { data: notificationSettings.get(user.id) || notificationDefinitions }); return; }
    if (req.method === 'PATCH' && url.pathname === '/api/settings/notifications') {
      const body = await readBody(req); const entries = notificationSettings.get(user.id) || notificationDefinitions.map(item => ({ ...item })); const updates = Array.isArray(body.notifications) ? body.notifications : [body];
      updates.forEach(update => { const item = entries.find(entry => entry.event_key === update.event_key); if (!item) return; ['in_app_enabled', 'email_enabled', 'whatsapp_enabled', 'sms_enabled'].forEach(field => { if (update[field] !== undefined) item[field] = Boolean(update[field]); }); }); notificationSettings.set(user.id, entries); addActivityLog(user.id, 'settings', 'notifications', 'Notification preferences updated', 'Notification channel preferences were updated.'); json(res, 200, { data: entries }); return;
    }
    const collectionMatch = url.pathname.match(/^\/api\/settings\/(lead-statuses|customer-statuses|lead-tags|lead-sources)$/);
    if (collectionMatch && req.method === 'GET') { const collection = collectionMatch[1] === 'lead-statuses' ? leadStatuses : collectionMatch[1] === 'customer-statuses' ? customerStatuses : collectionMatch[1] === 'lead-tags' ? leadTags : leadSources; json(res, 200, { data: collection }); return; }
    if (collectionMatch && req.method === 'POST') {
      const body = await readBody(req); if (!String(body.name || '').trim()) { json(res, 422, { error: 'Name is required' }); return; }
      const collection = collectionMatch[1] === 'lead-statuses' ? leadStatuses : collectionMatch[1] === 'customer-statuses' ? customerStatuses : collectionMatch[1] === 'lead-tags' ? leadTags : leadSources; const name = String(body.name).trim(); const validSettingName = collectionMatch[1] === 'lead-tags' ? statusTags.isValidTag(name) : statusTags.isValid(name); if (collectionMatch[1] !== 'lead-sources' && !validSettingName) { json(res,422,{error:'Choose an approved CRM status or tag.'}); return; } if (collection.some(item => item.name.toLowerCase() === name.toLowerCase())) { json(res, 409, { error: 'That name already exists' }); return; }
      const prefix = collectionMatch[1] === 'lead-statuses' || collectionMatch[1] === 'customer-statuses' ? 'status' : collectionMatch[1] === 'lead-tags' ? 'tag' : 'source'; const created = { id: `${prefix}_${crypto.randomUUID().slice(0, 8)}`, name, slug: settingSlug(name), color: body.color || '#8d7658', is_active: true, is_default: false, sort_order: collection.length + 1, tag_type: collectionMatch[1] === 'lead-tags' ? 'lead' : undefined, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }; collection.push(created); addActivityLog(user.id, 'settings', prefix, 'Configuration added', `${name} was added to ${collectionMatch[1]}.`); json(res, 201, { data: created }); return;
    }
    const entityMatch = url.pathname.match(/^\/api\/settings\/(lead-statuses|customer-statuses|lead-tags|lead-sources)\/([^/]+)(?:\/(status))?$/);
    if (entityMatch) {
      const type = entityMatch[1]; const collection = type === 'lead-statuses' ? leadStatuses : type === 'customer-statuses' ? customerStatuses : type === 'lead-tags' ? leadTags : leadSources; const item = collection.find(entry => entry.id === entityMatch[2]); if (!item) { json(res, 404, { error: 'Setting item not found' }); return; }
      if (req.method !== 'PATCH') { json(res, 405, { error: 'Method not allowed' }); return; }
      const body = await readBody(req);
      if (entityMatch[3] === 'status') item.is_active = body.is_active !== undefined ? Boolean(body.is_active) : item.is_active;
      else { if (body.name !== undefined && !String(body.name).trim()) { json(res, 422, { error: 'Name is required' }); return; } const validSettingName = type === 'lead-tags' ? statusTags.isValidTag(String(body.name || '').trim()) : statusTags.isValid(String(body.name || '').trim()); if (type !== 'lead-sources' && body.name !== undefined && !validSettingName) { json(res,422,{error:'Choose an approved CRM status or tag.'}); return; } const previousName = item.name; if (body.name !== undefined) { item.name = String(body.name).trim(); item.slug = settingSlug(item.name); if (type === 'lead-statuses') leads.forEach(lead => { if (lead.status === previousName) lead.status = item.name; }); if (type === 'lead-sources') leads.forEach(lead => { if (lead.lead_source === previousName) lead.lead_source = item.name; }); if (type === 'customer-statuses') customers.forEach(customer => { if (customer.customer_status === previousName) customer.customer_status = item.name; }); } if (body.color !== undefined) item.color = body.color; if (body.sort_order !== undefined) item.sort_order = Number(body.sort_order); }
      item.updated_at = new Date().toISOString(); addActivityLog(user.id, 'settings', item.id, 'Configuration updated', `${item.name} configuration was updated.`); json(res, 200, { data: item }); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/settings/activities') { json(res, 200, { data: activityLogs.filter(item => item.entity_type === 'settings').slice(0, 100) }); return; }
    json(res, 404, { error: 'Settings route not found' }); return;
  }

  refreshFollowUpStatuses();

  if (req.method === 'GET' && (url.pathname === '/api/follow-ups' || url.pathname === '/api/follow-ups/my')) {
    const user = url.pathname.endsWith('/my') ? requireAuth(req, res) : requireRole(req, res, ['super_admin', 'sales_manager', 'project_manager', 'hr']);
    if (user) {
      let paging;
      try { paging = parsePagination(url.searchParams); }
      catch (error) {
        if (error instanceof PaginationValidationError) { json(res, 400, { error: error.message }); return; }
        throw error;
      }
      const requestedDates = ['customStart', 'customEnd', 'selectedDate'].map(name => [name, url.searchParams.get(name) || '']);
      const invalidDate = requestedDates.find(([, value]) => value && !validateIsoDate(value));
      if (invalidDate) { json(res, 422, { error: `${invalidDate[0]} must use YYYY-MM-DD.` }); return; }
      const date = url.searchParams.get('date') || '';
      if (date && !['all', 'today', 'yesterday', 'tomorrow', 'week', 'month', 'overdue', 'custom'].includes(date)) { json(res, 422, { error: 'Choose a valid follow-up date filter.' }); return; }
      const rawTemperature = String(url.searchParams.get('temperature') || '').trim();
      const temperature = canonicalTemperature(rawTemperature);
      if (rawTemperature && !temperature) { json(res, 400, { error: 'Choose Very Cold, Cold, Moderate, Hot, or Very Hot.' }); return; }
      const activeList = url.searchParams.get('activeList') === '1';
      const listStatus = item => activeList ? activeFollowUpStatus(item) : displayStatus(item);
      const authorized = uniqueFollowUps(followUps.filter(item => (!activeList || !['Completed','Cancelled'].includes(item.lifecycle_status || item.status)) && canViewFollowUp(user,item) && (!url.pathname.endsWith('/my') || item.assigned_agent_id === user.id)));
      let data = [...authorized];
      const status = url.searchParams.get('status') || '';
      const type = url.searchParams.get('type');
      const taskType = canonicalTaskType(url.searchParams.get('taskType') || '');
      const taskGroup = String(url.searchParams.get('taskGroup') || '');
      let recentTaskType, nextTaskType, workflowStatus, recordedTaskFilters;
      try {
        ({ recentTaskType, nextTaskType } = readTaskTypeFilters(url.searchParams));
        workflowStatus = readWorkflowStatusFilter(url.searchParams);
        recordedTaskFilters = readRecordedTaskFilters(url.searchParams);
      }
      catch (error) { json(res, 422, { error: error.message }); return; }
      const recorded = new Map();
      const recordedTask = item => {
        if (!recorded.has(item.id)) recorded.set(item.id, recentRecordedFollowUpTask(followUpActivities.get(item.id)));
        return recorded.get(item.id);
      };
      const recordedType = item => recordedTask(item).type;
      const recordedFilterTuples = new Map();
      const recordedFilterTuple = item => {
        if (!recordedFilterTuples.has(item.id)) recordedFilterTuples.set(item.id, recordedTaskFilterTuple(recordedTask(item)));
        return recordedFilterTuples.get(item.id);
      };
      const matchesNewRecordedFilters = item => matchesRecordedTaskFilters(recordedFilterTuple(item), recordedTaskFilters);
      const overdueTask = canonicalTaskType(url.searchParams.get('overdueTask') || '');
      const priority = url.searchParams.get('priority');
      const agentId = url.searchParams.get('agentId') || '';
      const leadStatus = url.searchParams.get('leadStatus') || '';
      const clientType = url.searchParams.get('clientType');
      const city = url.searchParams.get('city');
      const customStart = url.searchParams.get('customStart') || '';
      const customEnd = url.searchParams.get('customEnd') || '';
      const rangeStart = customStart && customEnd && customEnd < customStart ? customEnd : customStart;
      const rangeEnd = customStart && customEnd && customEnd < customStart ? customStart : customEnd;
      const selectedDate = url.searchParams.get('selectedDate') || '';
      const q = normalizeFollowUpSearch(url.searchParams.get('q'));
      const requestedSortKey = url.searchParams.get('sortKey') || 'dueDate';
      const sortKey = ['dueDate', 'lastActivityDate', 'status', 'assignedAgent', 'name'].includes(requestedSortKey) ? requestedSortKey : 'dueDate';
      const sortDirection = url.searchParams.get('sortDirection') === 'desc' ? 'desc' : 'asc';
      if (status) data = data.filter(item => listStatus(item) === status);
      if (agentId) data = data.filter(item => String(item.assigned_agent_id || '') === String(agentId));
      if (type) data = data.filter(item => item.follow_up_type === type);
      if (taskType) data = data.filter(item => canonicalTaskType(item.task_type || item.follow_up_type) === taskType);
      if (['Call', 'Meeting', 'Message'].includes(taskGroup)) data = data.filter(item => legacyTaskGroups(item).includes(taskGroup));
      if (recentTaskType) data = data.filter(item => recordedType(item) === recentTaskType);
      if (nextTaskType) data = data.filter(item => nextPendingType(item) === nextTaskType);
      if (workflowStatus) data = data.filter(item => workflowStatusForFollowUp(item) === workflowStatus);
      if (date === 'overdue' && overdueTask) data = data.filter(item => {
        const canonical = canonicalTaskType(item.task_type || item.follow_up_type, 'Follow-ups');
        return canonical === overdueTask;
      });
      if (priority) data = data.filter(item => item.priority === priority);
      if (temperature) data = data.filter(item => memoryFollowUpTemperature(item) === temperature);
      const followUpContact = item => customers.find(customer => customer.id === item.customer_id || (!item.customer_id && customer.lead_id === item.lead_id)) || {};
      const followUpLead = item => leads.find(lead => lead.id === (item.lead_id || followUpContact(item).lead_id)) || {};
      // Status facets must use the same lifetime New projection as the displayed row.
      const projectedStatuses = new Map();
      const projectedLeadStatus = item => {
        if (!projectedStatuses.has(item.id)) {
          const related = memoryFollowUpRelatedRecord(item);
          projectedStatuses.set(item.id, related.id ? memoryNewProjection(related).status : statusTags.normalize(item.lead_status));
        }
        return projectedStatuses.get(item.id);
      };
      if (leadStatus) data = data.filter(item => projectedLeadStatus(item) === statusTags.normalize(leadStatus));
      if (clientType) data = data.filter(item => clientTypeForPhone(followUpContact(item).phone || followUpContact(item).whatsapp_number) === clientType);
      if (city) data = data.filter(item => String(followUpContact(item).city || followUpLead(item).city || '').trim().toLowerCase() === String(city).trim().toLowerCase());
      if (q) data = data.filter(item => matchesFollowUpSearch(item, q, followUpContact(item), followUpLead(item)));
      const bucketNow = new Date();
      const todayKey = followUpDates.todayInTimezone(bucketNow);
      // Preserve the hero's pre-date summary semantics, with the actual
      // additional filter applied to this same canonical reminder set.
      const summarySource = data.filter(matchesNewRecordedFilters);
      const summary = {
        all: summarySource.length,
        overdue: summarySource.filter(item => followUpDateBucket(item, bucketNow) === 'overdue').length,
        today: summarySource.filter(item => followUpDateBucket(item, bucketNow) === 'today').length,
        tomorrow: summarySource.filter(item => followUpDateBucket(item, bucketNow) === 'tomorrow').length
      };
      if (selectedDate) data = data.filter(item => item.due_date === selectedDate);
      else if (['today', 'tomorrow', 'overdue'].includes(date)) data = data.filter(item => followUpDateBucket(item, bucketNow) === date);
      if (date === 'custom') data = data.filter(item => (!rangeStart || item.due_date >= rangeStart) && (!rangeEnd || item.due_date <= rangeEnd));
      if (!selectedDate && date && !['all', 'today', 'tomorrow', 'overdue', 'custom'].includes(date)) {
        const target = new Date(`${todayKey}T12:00:00Z`);
        if (date === 'yesterday') target.setUTCDate(target.getUTCDate() - 1);
        if (date === 'tomorrow') target.setUTCDate(target.getUTCDate() + 1);
        if (date === 'week') { const end = new Date(target); end.setUTCDate(end.getUTCDate() + 7); data = data.filter(item => { const d = new Date(`${item.due_date}T12:00:00Z`); return d >= target && d < end; }); }
        else if (date === 'month') data = data.filter(item => item.due_date?.slice(0, 7) === todayKey.slice(0, 7));
        else data = data.filter(item => item.due_date === target.toISOString().slice(0, 10));
      }
      // Facets include every non-recorded filter and the selected due-date
      // scope, but deliberately omit the new selectors to reconcile totals.
      const recordedTasks = recordedTaskFacets(data.map(recordedFilterTuple), recordedTaskFilters);
      data = data.filter(matchesNewRecordedFilters);
      const statusOrder = { Overdue: 0, Pending: 1, Contacted: 2, Rescheduled: 3, Missed: 4, Completed: 5, Cancelled: 6 };
      const comparable = item => {
        if (sortKey === 'lastActivityDate') return Date.parse(item.last_activity_at || item.updated_at || '') || 0;
        if (sortKey === 'status') return statusOrder[listStatus(item)] ?? 99;
        if (sortKey === 'assignedAgent') return String(item.assigned_agent || '').toLowerCase();
        if (sortKey === 'name') return String(item.customer_name || item.lead_name || '').toLowerCase();
        return `${item.due_date || ''}T${item.due_time || ''}`;
      };
      data.sort((left, right) => {
        const a = comparable(left); const b = comparable(right);
        if (a < b) return sortDirection === 'desc' ? 1 : -1;
        if (a > b) return sortDirection === 'desc' ? -1 : 1;
        const nameOrder = String(left.customer_name || left.lead_name || '').localeCompare(String(right.customer_name || right.lead_name || ''), undefined, { sensitivity: 'base' });
        if (nameOrder) return sortDirection === 'desc' ? -nameOrder : nameOrder;
        return String(left.id).localeCompare(String(right.id)) * (sortDirection === 'desc' ? -1 : 1);
      });
      const facetList = (values, label = value => value) => [...values.entries()].map(([value, count]) => ({ value, label: label(value), count })).sort((left, right) => String(left.label).localeCompare(String(right.label), undefined, { sensitivity: 'base' }));
      const counts = selector => {
        const map = new Map();
        for (const item of authorized) {
          const selected = selector(item);
          if (!selected) continue;
          const values = Array.isArray(selected) ? selected : [selected];
          for (const value of values) map.set(value, (map.get(value) || 0) + 1);
        }
        return map;
      };
      const agentLabels = new Map(authorized.filter(item => item.assigned_agent_id).map(item => [String(item.assigned_agent_id), item.assigned_agent || 'Unassigned']));
      const facets = {
        agents: facetList(counts(item => String(item.assigned_agent_id || '')), value => agentLabels.get(value) || 'Unassigned'),
        cities: facetList(counts(item => String(followUpContact(item).city || followUpLead(item).city || '').trim())),
        clientTypes: facetList(counts(item => clientTypeForPhone(followUpContact(item).phone || followUpContact(item).whatsapp_number)), value => value.charAt(0).toUpperCase() + value.slice(1)),
        priorities: facetList(counts(item => item.priority || '')),
        temperatures: facetList(counts(memoryFollowUpTemperature), value => value.split('_').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ')),
        leadStatuses: facetList(counts(projectedLeadStatus)),
        statuses: facetList(counts(listStatus)),
        taskGroups: facetList(counts(legacyTaskGroups)),
        recentTaskTypes: facetList(counts(recordedType)),
        nextTaskTypes: facetList(counts(nextPendingType)),
        workflowStatuses: facetList(counts(workflowStatusForFollowUp), value => WORKFLOW_STATUS_LABELS[value]),
        recordedTasks
      };
      const total = data.length;
      const effectivePaging = paging || { page: 1, pageSize: total || 25, offset: 0 };
      const pageRows = paging ? data.slice(paging.offset, paging.offset + paging.pageSize) : data;
      const meta = paging ? paginationMeta(effectivePaging, total) : { page: 1, pageSize: effectivePaging.pageSize, total, totalPages: total ? 1 : 0, hasNextPage: false, hasPreviousPage: false };
      meta.summary = summary;
      meta.facets = facets;
      meta.filters = { cities: facets.cities.map(item => item.value), clientTypes: facets.clientTypes.map(item => item.value) };
      json(res, 200, { scope: url.pathname.endsWith('/my') ? 'assigned' : user.role === 'super_admin' ? 'company' : 'team', data: pageRows.map(item => {
        const recent = recordedTask(item);
        return { ...followUpView(item), ...(activeList ? { status: activeFollowUpStatus(item) } : {}), recorded_task_type: recent.type, recorded_task_subtype: recent.subtype, recorded_task_outcome: recent.outcome, pending_task_type: nextPendingType(item), workflow_status: workflowStatusForFollowUp(item) };
      }), meta });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/follow-ups') {
    const user = requireAuth(req, res);
    if (!user) return;
    const body = await readBody(req);
    let customer = customers.find(item => item.id === body.customer_id);
    const lead = body.lead_id ? findLead(body.lead_id) : null;
    if (!customer && lead) {
      if (!canViewLead(user, lead)) { json(res, 403, { error: 'Access denied — lead is outside your ownership scope' }); return; }
      customer = ensureCustomerForLead(user, lead);
    }
    if (!customer) { json(res, 400, { error: 'A valid customer is required' }); return; }
    if (!canViewCustomer(user, customer)) { json(res, 403, { error: 'Access denied — customer is outside your ownership scope' }); return; }
    if ((body.customer_id && customer.id !== body.customer_id) || (body.lead_id && (!lead || lead.id !== customer.lead_id)) || (body.assigned_agent_id && body.assigned_agent_id !== customer.assigned_agent_id)) { json(res,422,{error:'Follow-ups must match the customer and its current advisor.'}); return; }
    let assigned = users.find(item => item.id === body.assigned_agent_id && item.status === 'active' && ['sales_agent', 'sales_manager'].includes(item.role));
    if (user.role === 'sales_agent') assigned = users.find(item => item.id === user.id);
    if (!assigned) assigned = users.find(item => item.id === customer.assigned_agent_id);
    if (!assigned || (isSalesManagerScopeRole(user.role) && assigned.team_id !== user.team_id)) { json(res, 400, { error: 'Choose an active advisor from your permitted team' }); return; }
    if (!body.due_date || !body.due_time || !validateIsoDate(body.due_date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.due_time))) { json(res, 400, { error: 'A valid due date and time are required' }); return; }
    try { validateFollowUpSchedule(body.due_date, body.due_time); } catch (error) { json(res, 422, { error: error.message }); return; }
    let result;
    try { result = memoryFollowUpWorkflow().schedule(user,customer,{ ...body, notes:safeText(body.notes ?? body.note,2000),follow_up_type:safeText(body.follow_up_type || body.type || 'General Follow-up',80),priority:['Low','Medium','High','VIP'].includes(body.priority) ? body.priority : undefined }); }
    catch (error) { json(res,/closed opportunity/i.test(error.message) ? 409 : 422,{error:error.message}); return; }
    addFollowUpNotification(result.item,'follow_up_due'); persistState();
    json(res,result.created ? 201 : 200,{data:followUpView(result.item)}); return;
  }

  const firstTaskCentre = url.pathname.match(/^\/api\/(leads|customers)\/([^/]+)\/task-centre(\/evidence)?$/);
  if (firstTaskCentre && req.method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    if (!canAccessScreen(user, 'follow-ups')) { json(res, 403, { error: 'Access denied - insufficient permission' }); return; }
    const kind = firstTaskCentre[1];
    const customer = kind === 'customers' ? customers.find(item => item.id === firstTaskCentre[2]) : null;
    const lead = kind === 'leads' ? findLead(firstTaskCentre[2]) : findLead(customer?.lead_id);
    if (!lead || (kind === 'customers' && !customer)) { json(res, 404, { error: kind === 'leads' ? 'Lead not found' : 'Customer not found' }); return; }
    const linkedCustomer = customer || customers.find(item => item.lead_id === lead.id) || null;
    if (!canViewLead(user, lead) || (linkedCustomer && !canViewCustomer(user, linkedCustomer))) {
      json(res, 403, { error: 'Access denied - record is outside your ownership scope' }); return;
    }

    if (firstTaskCentre[3]) {
      if (statusTags.isTerminal(lead.status, lead.tags) || statusTags.isTerminal(linkedCustomer?.customer_status, linkedCustomer?.tags)) {
        json(res, 409, { error: 'This opportunity is closed.' }); return;
      }
      if (!lead.assigned_agent_id || !users.some(agent => agent.id === lead.assigned_agent_id && agent.status === 'active')) {
        json(res, 422, { error: 'Assign this lead to an active advisor before adding a task.' }); return;
      }
      if (activeMemoryTaskForLead(user, lead, linkedCustomer)) {
        json(res, 409, { error: 'A task already exists for this lead. Open its Task Centre to continue.' }); return;
      }
      await purgeExpiredMemoryEvidence();
      const contentType = String(req.headers['content-type'] || '');
      const extension = contentType.toLowerCase().startsWith('image/png') ? '.png' : contentType.toLowerCase().startsWith('image/webp') ? '.webp' : '.jpg';
      const storageKey = `${crypto.randomUUID()}${extension}`;
      const originalFileName = followUpEvidenceStorage.originalFileName(req.headers['x-aureum-file-name'], `meeting-evidence${extension}`);
      const uploadContext = createFollowUpEvidenceUploadContext(req);
      try {
        let stored;
        try { stored = await followUpEvidenceStorage.writeImageRequest(req, storageKey, contentType, { signal: uploadContext.signal }); }
        finally { uploadContext.dispose(); }
        if (!canViewLead(user, lead) || (linkedCustomer && !canViewCustomer(user, linkedCustomer))) {
          await followUpEvidenceStorage.remove(stored.storageKey);
          json(res, 403, { error: 'Access denied - record is outside your ownership scope' }); return;
        }
        const now = new Date();
        const evidence = { id: crypto.randomUUID(), lead_id: lead.id, customer_id: linkedCustomer?.id || null,
          follow_up_id: null, uploaded_by: user.id, storage_key: stored.storageKey,
          original_file_name: originalFileName, mime_type: stored.mimeType, byte_size: stored.byteSize,
          sha256: stored.sha256, state: 'staged', expires_at: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
          follow_up_activity_id: null, attached_at: null, created_at: now.toISOString() };
        followUpEvidence.set(evidence.id, evidence);
        persistState();
        json(res, 201, { data: { id: evidence.id, file_name: evidence.original_file_name, mime_type: evidence.mime_type, byte_size: evidence.byte_size } });
      } catch (error) {
        const status = error.code === 'PAYLOAD_TOO_LARGE' ? 413
          : error.code === 'UNSUPPORTED_MEDIA_TYPE' ? 415
            : ['UPLOAD_TIMEOUT', 'UPLOAD_ABORTED'].includes(error.code) ? 408 : 422;
        json(res, status, { error: error.message, code: error.code });
      }
      return;
    }

    const body = await readBody(req);
    try {
      const saved = saveMemoryFirstTaskCentre(user, lead, linkedCustomer, body,
        { idempotencyKey: req.headers?.['idempotency-key'] || body.idempotency_key || '' });
      json(res, saved.terminal ? 200 : 201, { data: saved.data,
        meta: { idempotentReplay: saved.idempotentReplay, commandId: saved.commandId,
          ...(saved.terminal ? { terminal: true, terminalStatus: saved.terminalStatus } : {}) } });
    } catch (error) {
      const failure = error instanceof FollowUpDomainError ? classifyFollowUpError(error)
        : createFollowUpDomainError('FOLLOW_UP_VALIDATION_FAILED', error.message || undefined, { cause: error });
      if (failure.retryable) res.setHeader?.('Retry-After', '2');
      json(res, failure.status, failure.toResponse());
    }
    return;
  }

  const memoryEvidenceDownload = url.pathname.match(/^\/api\/follow-up-evidence\/([^/]+)$/);
  if (memoryEvidenceDownload && req.method === 'GET') {
    const user = requireAuth(req, res);
    if (!user) return;
    if (!canAccessScreen(user, 'follow-ups')) { json(res, 403, { error: 'Access denied - insufficient permission' }); return; }
    const evidence = followUpEvidence.get(memoryEvidenceDownload[1]);
    const evidenceFollowUp = evidence ? findFollowUp(evidence.follow_up_id) : null;
    if (!evidence || !['staged', 'attached'].includes(evidence.state) || !evidenceFollowUp) { json(res, 404, { error: 'Meeting evidence not found.' }); return; }
    if (evidence.state === 'staged' && (!evidence.expires_at || Date.parse(evidence.expires_at) <= Date.now())) {
      try {
        await followUpEvidenceStorage.remove(evidence.storage_key);
        followUpEvidence.delete(evidence.id);
        persistState();
      } catch (error) { console.warn('Unable to remove expired meeting evidence file:', error.message); }
      json(res, 404, { error: 'Meeting evidence not found.' }); return;
    }
    if (!canViewFollowUp(user, evidenceFollowUp, true)
      || (evidence.state === 'staged' && evidence.uploaded_by !== user.id)) {
      json(res, 403, { error: 'Access denied - meeting evidence is outside your ownership scope' }); return;
    }
    if (!followUpEvidenceStorage.fileExists(evidence.storage_key)) { json(res, 404, { error: 'Meeting evidence file is unavailable.' }); return; }
    const downloadName = String(evidence.original_file_name || 'meeting-evidence').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180);
    res.writeHead(200, { 'Content-Type': evidence.mime_type, 'Content-Length': String(evidence.byte_size), 'Content-Disposition': `inline; filename="${downloadName}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    followUpEvidenceStorage.createReadStream(evidence.storage_key)
      .on('error', error => { console.error('Meeting evidence download failed:', error.message); if (!res.headersSent) res.writeHead(500); res.end(); })
      .pipe(res);
    return;
  }

  const memoryEvidenceUpload = url.pathname.match(/^\/api\/follow-ups\/([^/]+)\/evidence$/);
  if (memoryEvidenceUpload && req.method === 'POST') {
    const user = requireAuth(req, res);
    if (!user) return;
    if (!canAccessScreen(user, 'follow-ups')) { json(res, 403, { error: 'Access denied - insufficient permission' }); return; }
    const item = findFollowUp(memoryEvidenceUpload[1]);
    if (!item) { json(res, 404, { error: 'Follow-up not found' }); return; }
    if (!canViewFollowUp(user, item, true)) { json(res, 403, { error: 'Access denied - follow-up is outside your ownership scope' }); return; }
    if (item.cancelled_by_closure || ['Completed', 'Cancelled'].includes(item.lifecycle_status || item.status) || item.completed_at) {
      json(res, 409, { error: 'This follow-up is closed.' }); return;
    }
    await purgeExpiredMemoryEvidence();
    const contentType = String(req.headers['content-type'] || '');
    const extension = contentType.toLowerCase().startsWith('image/png') ? '.png' : contentType.toLowerCase().startsWith('image/webp') ? '.webp' : '.jpg';
    const storageKey = `${crypto.randomUUID()}${extension}`;
    const originalFileName = followUpEvidenceStorage.originalFileName(req.headers['x-aureum-file-name'], `meeting-evidence${extension}`);
    const uploadContext = createFollowUpEvidenceUploadContext(req);
    try {
      let stored;
      try {
        stored = await followUpEvidenceStorage.writeImageRequest(req, storageKey, contentType, { signal: uploadContext.signal });
      } finally {
        uploadContext.dispose();
      }
      const now = new Date();
      const evidence = {
        id: crypto.randomUUID(), follow_up_id: item.id, uploaded_by: user.id,
        storage_key: stored.storageKey, original_file_name: originalFileName,
        mime_type: stored.mimeType, byte_size: stored.byteSize, sha256: stored.sha256,
        state: 'staged', expires_at: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
        follow_up_activity_id: null, attached_at: null, created_at: now.toISOString()
      };
      followUpEvidence.set(evidence.id, evidence);
      persistState();
      json(res, 201, { data: { id: evidence.id, file_name: evidence.original_file_name, mime_type: evidence.mime_type, byte_size: evidence.byte_size } });
    } catch (error) {
      const status = error.code === 'PAYLOAD_TOO_LARGE' ? 413
        : error.code === 'UNSUPPORTED_MEDIA_TYPE' ? 415
          : ['UPLOAD_TIMEOUT', 'UPLOAD_ABORTED'].includes(error.code) ? 408 : 422;
      json(res, status, { error: error.message, code: error.code });
    }
    return;
  }

  const followUpMatch = url.pathname.match(/^\/api\/follow-ups\/([^/]+)$/);
  const followUpActionMatch = url.pathname.match(/^\/api\/follow-ups\/([^/]+)\/(reschedule|complete|missed|cancel|notes|activity|task-centre)$/);
  if (followUpMatch && req.method === 'GET') {
    const user = requireAuth(req, res); const item = findFollowUp(followUpMatch[1]);
    if (!item) { json(res, 404, { error: 'Follow-up not found' }); return; }
    if (!canViewFollowUp(user, item, true)) { json(res, 403, { error: 'Access denied — follow-up is outside your ownership scope' }); return; }
    const customer = customers.find(record => record.id === item.customer_id || (!item.customer_id && record.lead_id === item.lead_id));
    const relatedFollowUps = customer ? followUps.filter(record => (record.customer_id === customer.id || (!record.customer_id && record.lead_id === customer.lead_id)) && canViewFollowUp(user, record, true)).map(followUpView) : [];
    json(res, 200, { data: followUpView(item), activity: (followUpActivities.get(item.id) || []).map(memoryFollowUpActivityView), notes: customer ? customerNotes.get(customer.id) || [] : [], timeline: customer ? customerActivities.get(customer.id) || [] : [], followUps: relatedFollowUps, lead_source_context: memoryFollowUpLeadSourceContext(item) }); return;
  }
  if (followUpMatch && req.method === 'PATCH') {
    const user = requireAuth(req, res); const item = findFollowUp(followUpMatch[1]);
    if (!item) { json(res, 404, { error: 'Follow-up not found' }); return; }
    if (!canViewFollowUp(user, item, true)) { json(res, 403, { error: 'Access denied — follow-up is outside your ownership scope' }); return; }
    if(item.cancelled_by_closure) {json(res,409,{error:'Cancelled follow-up cannot be restored; create a new follow-up'});return;}
    const body = await readBody(req); if (body.due_date !== undefined && !validateIsoDate(body.due_date)) { json(res, 422, { error: 'Due date must use YYYY-MM-DD.' }); return; } if (body.due_time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.due_time))) { json(res, 422, { error: 'Due time must use HH:MM.' }); return; }
    let task;
    try { task = taskContext(body, { inferNextTaskType: false }); assertManagerRemarksAccess(task, user); }
    catch (error) { json(res, 422, { error: error.message }); return; }
    if (body.notes !== undefined) body.notes = messageFormat.normalizeTaskNote(task, safeText(body.notes, 2000));
    ['due_date', 'due_time', 'priority', 'notes'].forEach(field => { if (body[field] !== undefined) item[field] = typeof body[field] === 'string' ? safeText(body[field], field === 'notes' ? 2000 : 120) : body[field]; });
    const taskMetadata = metadataForTask(task);
    Object.assign(item, pendingTaskMetadata(item));
    if (task.task_type) TASK_METADATA_KEYS.forEach(key => { delete item[key]; });
    if (task.next_task_type) NEXT_TASK_METADATA_KEYS.forEach(key => { delete item[key]; });
    Object.assign(item, taskMetadata);
    if (task.next_task_type) item.follow_up_type = task.next_task_type;
    item.metadata = replaceTaskMetadata(item.metadata, task);
    item.updated_at = new Date().toISOString(); addFollowUpActivity(item, user.id, 'Follow-up updated', body.notes || 'Follow-up details updated', taskMetadata); persistState(); json(res, 200, { data: followUpView(item) }); return;
  }
  if (followUpActionMatch) {
    const user = requireAuth(req, res); const item = findFollowUp(followUpActionMatch[1]); const action = followUpActionMatch[2];
    if (!item) { json(res, 404, { error: 'Follow-up not found' }); return; }
    if (!canViewFollowUp(user, item, true)) { json(res, 403, { error: 'Access denied — follow-up is outside your ownership scope' }); return; }
    if (action === 'activity' && req.method === 'GET') { json(res, 200, { data: (followUpActivities.get(item.id) || []).map(memoryFollowUpActivityView) }); return; }
    const body = await readBody(req);
    if (action === 'task-centre' && req.method === 'PATCH') {
      try {
        const suppliedKey = req.headers?.['idempotency-key'] || body.idempotency_key || '';
        const idempotencyKey = normalizeFollowUpIdempotencyKey(suppliedKey || legacyFollowUpIdempotencyKey(item.id, body));
        const rawIfMatch = String(req.headers?.['if-match'] || body.expected_updated_at || item.updated_at || '').trim();
        const expectedUpdatedAt = rawIfMatch.replace(/^W\//i, '').replace(/^"|"$/g, '');
        const saved = saveMemoryTaskCentre(user, item, body, { idempotencyKey, expectedUpdatedAt });
        json(res, 200, { data: saved, meta: { idempotentReplay: Boolean(saved.idempotent_replay), commandId: saved.command_id || null } });
      } catch (error) {
        const failure = error instanceof FollowUpDomainError
          ? classifyFollowUpError(error)
          : createFollowUpDomainError('FOLLOW_UP_VALIDATION_FAILED', error.message || undefined, { cause: error });
        if (failure.retryable) res.setHeader?.('Retry-After', '2');
        json(res, failure.status, failure.toResponse());
      }
      return;
    }
    if (item.cancelled_by_closure && action !== 'notes') {json(res,409,{error:'Cancelled follow-up cannot be restored; create a new follow-up'});return;}
    if (action === 'reschedule' && req.method === 'PATCH') { if (!body.due_date || !body.due_time || !validateIsoDate(body.due_date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.due_time))) { json(res, 400, { error: 'A valid new date and time are required' }); return; } try { validateFollowUpSchedule(body.due_date, body.due_time); } catch (error) { json(res, 422, { error: error.message }); return; } const previous = { fromDate: item.due_date, fromTime: item.due_time, toDate: body.due_date, toTime: body.due_time, reason: safeText(body.reason, 500) }; item.rescheduled_from_date = item.due_date; item.rescheduled_from_time = item.due_time; item.reschedule_reason = previous.reason; item.reschedule_history = [...(item.reschedule_history || []), previous]; item.due_date = body.due_date; item.due_time = body.due_time; item.status = 'Rescheduled'; item.updated_at = new Date().toISOString(); addFollowUpActivity(item, user.id, 'Follow-up rescheduled', previous.reason || `Moved to ${item.due_date} at ${item.due_time}`); memoryFollowUpWorkflow().refresh(item.lead_id,item.customer_id); json(res, 200, { data: followUpView(item) }); return; }
    if (action === 'complete' && req.method === 'PATCH') { item.status = 'Completed'; item.completed_at = new Date().toISOString(); item.completed_by = user.id; item.completion_note = safeText(body.completion_note || body.note, 2000); item.customer_response = safeText(body.customer_response, 1000); item.updated_at = new Date().toISOString(); addFollowUpActivity(item, user.id, 'Follow-up completed', item.completion_note || 'Follow-up marked as completed'); addFollowUpNotification(item, 'follow_up_completed'); if (body.next_due_date && body.next_due_time && validateIsoDate(body.next_due_date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.next_due_time))) { item.next_follow_up = { due_date: body.next_due_date, due_time: body.next_due_time }; } memoryFollowUpWorkflow().refresh(item.lead_id,item.customer_id); json(res, 200, { data: followUpView(item) }); return; }
    if (action === 'missed' && req.method === 'PATCH') { item.status = 'Missed'; item.updated_at = new Date().toISOString(); addFollowUpActivity(item, user.id, 'Follow-up missed', body.reason || 'Follow-up marked as missed'); memoryFollowUpWorkflow().refresh(item.lead_id,item.customer_id); json(res, 200, { data: followUpView(item) }); return; }
    if (action === 'cancel' && req.method === 'PATCH') { item.status = 'Cancelled'; item.cancelled_at = new Date().toISOString(); item.cancelled_by = user.id; item.cancel_reason = body.reason || ''; item.updated_at = new Date().toISOString(); addFollowUpActivity(item, user.id, 'Follow-up cancelled', body.reason || 'Follow-up cancelled'); memoryFollowUpWorkflow().refresh(item.lead_id,item.customer_id); json(res, 200, { data: followUpView(item) }); return; }
    if (action === 'notes' && req.method === 'POST') { const noteText=safeText(body.note,2000);if(!noteText){json(res,400,{error:'Note is required'});return;}try{memoryFollowUpWorkflow().saveNote(user,{leadId:item.lead_id,customerId:item.customer_id,followUpId:item.id,note:noteText,input:body});}catch(error){json(res,422,{error:error.message});return;}json(res,201,{data:followUpView(item)});return; }
    json(res, 405, { error: 'Method not allowed' }); return;
  }

  if (req.method === 'GET' && url.pathname === '/api/reports') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']);
    if (user) json(res, 200, { requestedBy: user.role, data: reportResponseFor(user, url.searchParams) });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/reports/leads') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']); if (user) json(res, 200, { data: reportResponseFor(user, url.searchParams).leadReport });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/reports/customers') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']); if (user) json(res, 200, { data: reportResponseFor(user, url.searchParams).customerReport });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/reports/follow-ups') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']); if (user) json(res, 200, { data: reportResponseFor(user, url.searchParams).followUpReport });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/reports/conversion-overview') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'sales_agent', 'hr', 'project_manager']); if (user) json(res, 200, { data: reportResponseFor(user, url.searchParams).charts.conversionOverview });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/settings') {
    const user = requireRole(req, res, ['super_admin']);
    if (user) json(res, 200, { requestedBy: user.role, data: {} });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/dashboard/initial') {
    const user = requireAuth(req, res);
    if (user) {
      const dashboard = dashboardForUser(user, url.searchParams);
      json(res, 200, { scope: dashboard.scopeLabel, data: {
        summary: dashboard.summary,
        leadInflow: dashboard.leadInflow,
        leadSources: dashboard.leadSources,
        followUpPerformance: dashboard.followUpPerformance,
        conversionOverview: dashboard.conversionOverview,
        recentLeads: dashboard.recentLeads,
        todayFollowUps: (dashboard.todayFollowUps || []).map(item => ({ id: item.id, due_time: item.time, due_date: item.dueDate, customer_name: item.customer, follow_up_type: item.type, assigned_agent: item.agent, status: item.status })),
        agentPerformance: dashboard.agentPerformance,
        meta: dashboard.meta
      } });
    }
    return;
  }

  const dashboardRoutes = {
    '/api/dashboard/summary': 'summary',
    '/api/dashboard/lead-inflow': 'leadInflow',
    '/api/dashboard/lead-sources': 'leadSources',
    '/api/dashboard/follow-up-performance': 'followUpPerformance',
    '/api/dashboard/conversion-overview': 'conversionOverview',
    '/api/dashboard/recent-leads': 'recentLeads',
    '/api/dashboard/today-follow-ups': 'todayFollowUps'
  };
  if (req.method === 'GET' && dashboardRoutes[url.pathname]) {
    const user = requireAuth(req, res);
    if (user) { const dashboard = dashboardForUser(user, url.searchParams); json(res, 200, { scope: dashboard.scopeLabel, data: dashboardRoutes[url.pathname] === 'summary' ? dashboard.summary : dashboard[dashboardRoutes[url.pathname]] }); }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/dashboard/agent-performance') {
    const user = requireRole(req, res, ['super_admin', 'sales_manager', 'hr', 'project_manager']);
    if (user) { const dashboard = dashboardForUser(user, url.searchParams); json(res, 200, { scope: dashboard.scopeLabel, data: dashboard.agentPerformance }); }
    return;
  }

  json(res, 404, { error: 'API route not found' });
}

async function initializeDatabase() {
  if (databaseConnectionError) throw databaseConnectionError;
  if (!NEON_SQL) {
    hydratePersistentState();
    return;
  }
  await ensureNeonSchema();
  await NEON_SQL.query(`ALTER TABLE IF EXISTS crm.users
    ADD COLUMN IF NOT EXISTS failed_login_attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS locked_until timestamptz`);
  NEON_WORKSPACE_ID = await NEON_REPOSITORY.workspaceId(NEON_WORKSPACE_LEGACY_ID);
  if (!NEON_WORKSPACE_ID) throw new Error('Aureum CRM workspace is missing; run the database migration before starting the API.');
  RELATIONAL_API = createRelationalApi({ repository: NEON_REPOSITORY, workspaceId: NEON_WORKSPACE_ID, json, readBody, readBodyLimited, safeText, validateEmail, validatePhone, validateIsoDate, passwordHash, passwordPolicySatisfied, generateTemporaryPassword, temporaryPasswordExpiry, leadView, customerView, followUpView, publicUser, userManagementView, notificationView, rolePermissions, spreadsheetToCsv, spreadsheetToRows, crmTimezone: CRM_TIMEZONE, appReleaseStorage, followUpEvidenceStorage, createFollowUpEvidenceUploadContext, runWithFreshDatabaseDeadline, appReleaseDownloadSecret: SESSION_SECRET });
  HR_API = createHrApi({
    store: createSqlHrStore(NEON_SQL),
    json,
    readBody,
    sendText,
    listCrmUsers: (workspace, actor) => NEON_REPOSITORY.listUsers(workspace, actor)
  });
  // The normalized crm schema is authoritative whenever a database is configured.
  // Do not hydrate the legacy compatibility snapshot here: doing so can load
  // stale users/records and overwrite newer relational data during a cold
  // Vercel instance startup. The compatibility routes remain available only
  // for local/test mode; database-backed requests are handled by the repository or
  // fail closed rather than reading the in-process seed.
  console.log(`Aureum CRM connected to ${DATABASE_DRIVER === 'postgres' ? 'VPS PostgreSQL' : 'Neon PostgreSQL'}`);
}

const DATABASE_RETRY_DELAY_MS = 5000;
let databaseReady;
let databaseRetryAt = 0;

function ensureDatabaseReady() {
  if (databaseReady) return databaseReady;
  if (Date.now() < databaseRetryAt) return Promise.reject(new Error('Database initialization is cooling down.'));
  // Share one attempt across concurrent API requests. Do not cache a rejected
  // promise for the lifetime of a warm Vercel instance.
  databaseReady = initializeDatabase().catch(error => {
    databaseReady = null;
    neonSchemaPromise = null;
    NEON_WORKSPACE_ID = null;
    RELATIONAL_API = null;
    HR_API = null;
    databaseRetryAt = Date.now() + DATABASE_RETRY_DELAY_MS;
    console.error('CRM database initialization failed:', { code: error.code || error.name, message: String(error.message || '').replace(/postgres(?:ql)?:\/\/[^\s)'"]+/gi, '[redacted database URL]').slice(0, 300) });
    throw error;
  });
  return databaseReady;
}

function requestHandler(req, res) {
  req.__aureumRequestId = crypto.randomUUID();
  res.__aureumRequest = req;
  res.setHeader('X-Request-Id', req.__aureumRequestId);
  const isApi = req.url.startsWith('/api/') && req.url.split('?')[0] !== '/api/health/live' && req.method !== 'OPTIONS';
  if (isApi && activeApiRequests >= MAX_ACTIVE_API_REQUESTS) { json(res, 503, { error: 'The service is busy. Please try again shortly.', code: 'SERVER_BUSY' }, { 'Retry-After': '3' }); return Promise.resolve(); }
  if (isApi) activeApiRequests++;
  const run = () => handle(req, res);
  return Promise.resolve().then(() => isApi ? databaseContext.run({ signal: AbortSignal.timeout(API_DEADLINE_MS) }, run) : run()).then(result => {
  if (NEON_SQL && NEON_WORKSPACE_ID && res.statusCode >= 200 && res.statusCode < 300 && !req.__aureumRelationalHandled && req.url.startsWith('/api/') && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
    // The response is already written by the route. Queue the durable sync so
    // the next request cannot race a second full snapshot reconciliation.
    queueRelationalSync();
  }
  return result;
  }).catch(error => {
  console.error('CRM request failed:', { requestId: req.__aureumRequestId, code: error.code || error.name });
  if (res.headersSent) { res.end(); return; }
  if (isDatabaseUnavailable(error)) {
    const writing = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method);
    json(res, 503, { error: writing ? 'The save could not be confirmed. Refresh the record before trying again.' : 'The database is temporarily unavailable. Please try again shortly.', code: writing ? 'SAVE_UNCONFIRMED' : 'DATABASE_UNAVAILABLE', requestId: req.__aureumRequestId }, { 'Retry-After': '5' });
    return;
  }
  if (/Closed opportunity|Cancelled follow-up|Reactivate this opportunity/.test(error.message || '')) { json(res,409,{error:error.message,code:'OPPORTUNITY_CLOSED'});return; }
  if (['PAYLOAD_TOO_LARGE', 'INVALID_JSON', 'REQUEST_BODY_TIMEOUT'].includes(error.code)) { json(res, error.code === 'PAYLOAD_TOO_LARGE' ? 413 : error.code === 'REQUEST_BODY_TIMEOUT' ? 408 : 400, { error: error.message, code: error.code }); return; }
  json(res, 500, { error: 'Something went wrong. Please try again.' });
  }).finally(() => { if (isApi) activeApiRequests--; });
}

module.exports = { handle, requestHandler };

if (require.main === module) {
  const server = http.createServer(requestHandler);
  // Independent, explicitly enabled operational reminder worker. Its pool
  // cannot exhaust API slots; it never runs on dashboard/report/bell reads.
  if (IS_PRODUCTION_RUNTIME && DATABASE_DRIVER === 'postgres' && NEON_SQL?.pool) {
    const {leadReminderPolicy,startLeadReminderRuntime}=require('./lead-reminder-runtime');
    const policy=leadReminderPolicy();
    server.once('listening',()=>{
      if(!policy.response&&!policy.attention){
        console.info('CRM lead reminder worker disabled by deployment policy.');
        return;
      }
      let workerSql;
      try{
        workerSql=createPostgresSql(DATABASE_URL,{workload:'crm-oltp',isolatedWorker:true});
        workerSql.pool.on('error',error=>console.error('CRM lead reminder pool failed:',{code:error.code||error.name}));
      }catch(error){
        console.error('CRM lead reminder worker could not start:',{code:error.code||error.name});
        return;
      }
      console.info('CRM lead reminder worker enabled:',policy);
      const lastMetric=new Map();
      const worker=startLeadReminderRuntime({
        policy,
        loadContext:async()=>{
          await ensureDatabaseReady();
          return {sql:workerSql,workspaceId:NEON_WORKSPACE_ID};
        },
        onError:(kind,error)=>console.error('CRM lead reminder worker failed:',{kind,code:error.code||error.name}),
        onTick:(kind,stats)=>{
          const now=Date.now();
          if(stats.created||stats.failed||now-(lastMetric.get(kind)||0)>=300_000){
            lastMetric.set(kind,now);
            console.info('CRM lead reminder worker tick:',{kind,...stats});
          }
        }
      });
      server.once('close',()=>{
        worker.stop();
        void workerSql.end().catch(error=>console.error('CRM lead reminder pool shutdown failed:',{code:error.code||error.name}));
      });
    });
  }
  const testSocket = process.env.NODE_ENV === 'test' ? String(process.env.AUREUM_TEST_SOCKET || '').trim() : '';
  if (testSocket) {
    server.listen(testSocket, () => {
      console.log(`Aureum CRM local server running at test socket ${testSocket}`);
    });
  } else {
    server.listen(PORT, '127.0.0.1', () => {
      console.log(`Aureum CRM local server running at http://127.0.0.1:${PORT}`);
    });
  }
}

