const statusTags = require('../../frontend/shared/crm-status-tags');
const crypto = require('node:crypto');
const { canViewOwnedRecord, hasCompanyDataAccess, isSalesManagerScopeRole, normalizeScreenAccessForRole, normalizeScreenAccess, HR_ACCESS_CONTROLLED_SCREENS } = require('../security-utils');
const { createFollowUpPipeline } = require('./followup-pipeline');
const { activeFollowUpStatus, notePlan, validateFollowUpSchedule, terminalStatusFromTags, displayStatus, uniqueFollowUps, activitySummary } = require('../followup-workflow');
const { customerCreationPlan } = require('../customer-creation');
const { insertLeadCustomer } = require('./customer-creation');
const { deriveAureumEmail } = require('../user-email');
const { paginationMeta } = require('../pagination');
const { sendExpoPushMessages } = require('../push-notifications');
const { sendWebPushMessages } = require('../web-push-notifications');
const { createLeadReminderFeed } = require('../lead-alert-notification-feed');
const { analyzePhone, clientTypeForPhone, normalizePhoneEntries, sameSupportingIdentity } = require('../phone-quality');
const { maskPhone } = require('../lead-bank-domain');
const { metaAttributionRecord, leadOriginRecord, isLeadBankSource, sqlLeadBankSource, sqlMetaOrigin } = require('../lead-origin');
const { transitionCoachingAction } = require('../manager-coaching');
const { classifyQualifyingResponse } = require('../lead-response-accountability');
const { canonicalTaskType, canonicalTemperature, taskTypeAliases, taskContext, taskCentreContext, assertManagerRemarksAccess, metadataForTask, replaceTaskMetadata } = require('../followup-task-contract');
const { NEXT_TYPES, recentRecordedFollowUpTask, recordedTaskFacets, sqlRecordedTaskTuple, sqlRecordedTaskFilterMatch, sqlRecentType, sqlRecentRecordedActivity, sqlRecentLeadTask, sqlRecentCustomerTask, sqlNextType, sqlWorkflowStatus, sqlWorkflowStatusLabel, sqlLegacyGroup } = require('../followup-filter-types');
const { FollowUpDomainError, hashFollowUpCommandRequest, normalizeFollowUpIdempotencyKey, createFollowUpDomainError } = require('../followup-command-reliability');
const messageFormat = require('../../frontend/shared/followup-message-format');
const contactGeo = require('../../frontend/shared/contact-geo');
const { sqlLeadStatusTag } = require('../lead-status-tag-filter');
const { stripNewTags, isWorkActivity, isScheduleOnlyMeeting } = require('../lead-new-lifecycle');
const { sqlLeadIsNew, sqlLeadProjectedStatus, sqlCustomerIsNew, sqlCustomerProjectedStatus, sqlStoredTagValues, sqlTerminalTag, normalizeStatus: sqlNormalizeLifecycleStatus } = require('../lead-new-lifecycle-sql');
const { leadSourceOptions, leadSocietySourceOptions } = require('../lead-list-filters');
const { leadCityDisplay, cityOptions: leadCityOptions, cityFilter: leadCityFilter, sqlLeadCityMatch } = require('../lead-city-filter');
const { createKpiReportRepository } = require('./kpi-report-repository');
const { createLeadActionQueueRepository } = require('./lead-action-queue-repository');
const { createFollowUpWorkloadRepository } = require('./follow-up-workload-repository');
const { normalizeFollowUpSearch, followUpPhoneVariants, followUpSearchSql } = require('../followup-search');

function hashToken(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function jsonArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === '') return null;
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}

function contactPhoneEntries(input = {}, fallback = {}) {
  return normalizePhoneEntries({
    phoneNumbers: input.phone_numbers ?? fallback.phone_numbers,
    phone: input.phone ?? fallback.phone,
    whatsappNumber: input.whatsapp_number ?? fallback.whatsapp_number
  });
}

function withContactPhones(input = {}, fallback = {}) {
  const explicitCollection = Object.prototype.hasOwnProperty.call(input, 'phone_numbers');
  const phoneNumbers = contactPhoneEntries(input, fallback);
  if (!phoneNumbers.length) return { ...input, phone_numbers: [] };
  const primary = phoneNumbers.find(entry => entry.is_primary) || phoneNumbers[0];
  const whatsapp = phoneNumbers.find(entry => entry.is_whatsapp);
  return {
    ...input,
    phone: primary.number,
    whatsapp_number: whatsapp?.number || (explicitCollection ? null : input.whatsapp_number || fallback.whatsapp_number || primary.number),
    phone_numbers: phoneNumbers,
    phone_country_code: primary.country_code,
    phone_country_name: primary.country_name
  };
}

function withContactGeo(input = {}, fallback = {}) {
  const contact = withContactPhones(input, fallback);
  const cityValue = input.city ?? fallback.city ?? '';
  const city = contactGeo.normalizeCity(cityValue, { countryCode: contact.phone_country_code || input.country_code || fallback.country_code || 'PK' });
  return { ...contact, city: city.canonical, city_key: city.key, city_province: city.province };
}

function storedPhoneEntries(value, ...legacyNumbers) {
  const stored = valueArray(value).filter(entry => entry && typeof entry === 'object' && String(entry.number || '').trim());
  if (stored.length) return stored;
  const seen = new Set();
  return legacyNumbers.flatMap((candidate, index) => {
    const number = String(candidate || '').trim();
    if (!number || seen.has(number)) return [];
    seen.add(number);
    const quality = analyzePhone(number);
    return [{
      number,
      normalized_number: quality.normalizedPhone,
      label: index ? 'WhatsApp' : 'Primary',
      is_primary: index === 0,
      is_whatsapp: index > 0,
      country_code: quality.countryCode,
      country_name: quality.countryName,
      dial_code: quality.dialCode,
      sort_order: index
    }];
  });
}

function contactFieldsForPatch(patch = {}, current = {}) {
  const owns = key => Object.prototype.hasOwnProperty.call(patch, key);
  const phoneChanged = ['phone_numbers', 'phone', 'whatsapp_number'].some(owns);
  const cityChanged = owns('city');
  if (!phoneChanged && !cityChanged) return null;

  if (!phoneChanged) {
    const city = contactGeo.normalizeCity(patch.city, { countryCode: current.phone_country_code || 'PK' });
    return {
      columns: { city: city.canonical },
      metadata: { city: city.canonical, city_key: city.key, city_province: city.province }
    };
  }

  const entries = owns('phone_numbers')
    ? valueArray(patch.phone_numbers).map(entry => typeof entry === 'string' ? { number: entry } : { ...entry })
    : storedPhoneEntries(current.phone_numbers, current.phone, current.whatsapp_number).map(entry => ({ ...entry }));

  if (owns('phone')) {
    const primaryIndex = Math.max(0, entries.findIndex(entry => entry.is_primary));
    if (String(patch.phone || '').trim()) {
      const next = { ...(entries[primaryIndex] || {}), number: patch.phone, label: entries[primaryIndex]?.label || 'Primary', is_primary: true };
      if (entries.length) entries.splice(primaryIndex, 1, next); else entries.push(next);
    } else if (entries.length) entries.splice(primaryIndex, 1);
  }

  if (owns('whatsapp_number')) {
    entries.forEach(entry => { entry.is_whatsapp = false; });
    const requested = String(patch.whatsapp_number || '').trim();
    if (requested) {
      const normalizedRequested = analyzePhone(requested).normalizedPhone;
      const existing = entries.find(entry => analyzePhone(entry.number).normalizedPhone === normalizedRequested);
      if (existing) existing.is_whatsapp = true;
      else entries.push({ number: requested, label: 'WhatsApp', is_whatsapp: true });
    }
  }

  const phoneNumbers = normalizePhoneEntries({ phoneNumbers: entries });
  const primary = phoneNumbers.find(entry => entry.is_primary) || phoneNumbers[0] || null;
  const whatsapp = phoneNumbers.find(entry => entry.is_whatsapp) || (owns('phone_numbers') ? null : primary);
  const city = contactGeo.normalizeCity(owns('city') ? patch.city : current.city, { countryCode: primary?.country_code || current.phone_country_code || 'PK' });
  return {
    columns: { phone: primary?.number || null, whatsapp_number: whatsapp?.number || null, city: city.canonical },
    metadata: {
      phone_numbers: phoneNumbers,
      phone_country_code: primary?.country_code || null,
      phone_country_name: primary?.country_name || null,
      city: city.canonical,
      city_key: city.key,
      city_province: city.province
    }
  };
}

// Meta lead IDs can exceed Number.MAX_SAFE_INTEGER. One sent as a JSON number
// has already lost digits, so it must not be stored as the matching key.
function externalLeadIdentifier(raw) {
  const value = metaField(raw, 'external_lead_id', 'meta_lead_id', 'lead_id', 'id');
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return { externalId: '', unsafeExternalId: String(value) };
  return { externalId: String(value), unsafeExternalId: '' };
}

function normalizeInboundContact(value) {
  const normalized = String(value ?? '').trim().replace(/^=/, '').replace(/^p:/i, '').replace(/\.00$/, '').trim();
  return normalized.replace(/[^0-9]/g, '').length >= 7 ? normalized : '';
}

function canonicalWebhookSource(raw, connection) {
  const channel = String(raw.source_channel || raw.channel || '').trim().toLowerCase();
  const platform = String(raw.platform || connection?.source_platform || '').trim().toLowerCase();
  const requested = String(raw.lead_source || raw.source || connection?.default_lead_source || 'Webhook').trim();
  if (channel.includes('instagram') || ['ig', 'instagram'].includes(platform)) return 'Instagram';
  if (channel.includes('facebook') || ['fb', 'facebook', 'meta'].includes(platform) || requested.toLowerCase() === 'meta lead ads') return 'Facebook';
  return requested || 'Webhook';
}

function webhookFormName(raw) {
  return String(raw.source_form || raw.source_form_name || raw.form_name || raw.formName || '').trim();
}

function metaField(raw, ...keys) {
  const normalizeKey = value => String(value || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const compactKey = value => normalizeKey(value).replace(/_/g, '');
  const normalizedKeys = new Set(keys.map(normalizeKey));
  const compactKeys = new Set(keys.map(compactKey));
  const matches = value => value !== undefined && value !== null && String(value).trim() !== '';
  const sources = [raw, parseNestedMetaPayload(raw?.raw_payload), parseNestedMetaPayload(raw?.data)];
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    for (const key of keys) if (matches(source[key])) return source[key];
    const fieldData = Array.isArray(source.field_data) ? source.field_data : [];
    const directField = fieldData.find(item => keys.some(key => String(item?.name || '').toLowerCase() === String(key).toLowerCase()) && matches(item?.values?.[0] ?? item?.value));
    if (directField) return directField.values?.[0] ?? directField.value;
    const normalizedEntry = Object.entries(source).find(([key, value]) => (normalizedKeys.has(normalizeKey(key)) || compactKeys.has(compactKey(key))) && matches(value));
    if (normalizedEntry) return normalizedEntry[1];
    const normalizedFieldData = fieldData.find(item => (normalizedKeys.has(normalizeKey(item?.name)) || compactKeys.has(compactKey(item?.name))) && matches(item?.values?.[0] ?? item?.value));
    if (normalizedFieldData) return normalizedFieldData.values?.[0] ?? normalizedFieldData.value;
  }
  return '';
}

function parseNestedMetaPayload(value) {
  let parsed = value;
  for (let index = 0; index < 3 && typeof parsed === 'string'; index += 1) {
    try { parsed = JSON.parse(parsed); } catch { break; }
  }
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function metaContactField(raw, ...keys) {
  const sources = [raw, parseNestedMetaPayload(raw?.raw_payload), parseNestedMetaPayload(raw?.data)];
  for (const source of sources) {
    const value = normalizeInboundContact(metaField(source, ...keys));
    if (value) return value;
  }
  return '';
}

function valueObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function valueArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); if (Array.isArray(parsed)) return parsed; } catch {}
    return value.split(',').map(item => item.trim()).filter(Boolean);
  }
  return [];
}

function normalizeTags(value) {
  const source = Array.isArray(value) ? value : String(value || '').split(/[|;,]/);
  const seen = new Set();
  return source.map(item => {
    const text = String(item || '').trim();
    return text.toLowerCase().replaceAll('_', ' ') === 'closed lost' ? 'Not Interested' : text;
  }).filter(Boolean).filter(item => { const key = item.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 20);
}

function localDateParts(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  return { date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date), time: new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date) };
}

function timestampValue(value) {
  if (!value) return null;
  const plainLocalTimestamp = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value);
  const input = plainLocalTimestamp ? `${String(value).replace(' ', 'T')}+05:00` : value;
  const parsed = new Date(input);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

// Meta lead timestamps describe the customer submission, which can be earlier
// than the later sheet/n8n job that creates the CRM row.
function leadReceivedAt(lead = {}) {
  const values = [lead.received_at, lead.receivedAt, lead.created_time, lead.createdTime, lead.submitted_at, lead.submittedAt];
  for (const value of values) {
    const parsed = timestampValue(value);
    if (parsed) return parsed;
  }
  return null;
}

const PRESENCE_ONLINE_WINDOW_MS = 2 * 60 * 1000;
const PRESENCE_AWAY_WINDOW_MS = 15 * 60 * 1000;

function userPresenceStatus(user, now = Date.now()) {
  if (!user || user.status !== 'active') return 'Offline';
  if (!user.last_login_at) return 'Offline';
  const manual = String(user.presence_status || '').trim().toLowerCase();
  if (['online', 'away', 'offline'].includes(manual)) return `${manual.slice(0, 1).toUpperCase()}${manual.slice(1)}`;
  const lastActivity = Date.parse(user.last_activity_at || user.last_login_at || '');
  if (!Number.isFinite(lastActivity)) return 'Offline';
  const age = Math.max(0, now - lastActivity);
  if (age <= PRESENCE_ONLINE_WINDOW_MS) return 'Online';
  if (age <= PRESENCE_AWAY_WINDOW_MS) return 'Away';
  return 'Offline';
}

// Trusted construction option for isolated, explicitly reviewed financial integration QA.
// The running CRM does not supply it; a request or environment flag cannot enable it.
function createNeonRepository(sql, { enableVerifiedFinancialCandidates = false } = {}) {
  const leadReminderFeed=createLeadReminderFeed(sql,{onError:(kind,error)=>
    console.error('CRM lead reminder feed temporarily unavailable:',{kind,code:error.code||error.name})});
  if (!sql) throw new Error('A database SQL client is required.');
  const pipeline = createFollowUpPipeline(sql, resolveUserId, resolveTeamId);
  const kpiRepository = createKpiReportRepository(sql, { enableVerifiedFinancialCandidates: enableVerifiedFinancialCandidates === true });

  async function workspaceId(legacyId = 'workspace_default') {
    const rows = await sql.query('SELECT id FROM crm.workspaces WHERE legacy_id = $1 AND is_active = true LIMIT 1', [legacyId]);
    return rows[0]?.id || null;
  }

  async function findWorkspace(legacyId = 'workspace_default') {
    const rows = await sql.query('SELECT id, legacy_id, name, timezone, currency FROM crm.workspaces WHERE legacy_id = $1 AND is_active = true LIMIT 1', [legacyId]);
    return rows[0] || null;
  }

  async function findUserByIdentifier(workspace, identifier) {
    const rows = await sql.query(`SELECT u.id, u.legacy_id, u.workspace_id, u.email, u.full_name, u.phone, u.password_hash,
      u.role_key AS role, coalesce(nullif(t.legacy_id,''),t.id::text) AS team_id, u.status, u.screen_access, u.must_change_password, u.last_login_at, u.last_activity_at,
      presence.preference_value->>'status' AS presence_status, presence.preference_value->>'mode' AS presence_mode,
      u.created_at, u.updated_at, invite.status AS invite_status, invite.expires_at AS temporary_password_expires_at,
      invite.created_at AS access_email_sent_at FROM crm.users u LEFT JOIN crm.teams t ON t.id = u.team_id AND t.workspace_id = u.workspace_id
      LEFT JOIN LATERAL (SELECT status, expires_at, created_at FROM crm.user_invites WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1) invite ON true
      LEFT JOIN LATERAL (SELECT preference_value FROM crm.user_preferences WHERE user_id = u.id AND preference_key = 'presence_status' LIMIT 1) presence ON true
      WHERE u.workspace_id = $1 AND u.deleted_at IS NULL
      AND (lower(u.email) = lower($2) OR u.phone = $2 OR u.legacy_id = $2) LIMIT 1`, [workspace, String(identifier || '').trim()]);
    return rows[0] ? userRecord(rows[0]) : null;
  }

  async function findUserByEmail(workspace, email) { return findUserByIdentifier(workspace, email); }

  async function findUser(workspace, identifier) {
    const rows = await sql.query(`SELECT u.id, u.legacy_id, u.workspace_id, u.email, u.full_name, u.phone, u.password_hash,
      u.role_key AS role, coalesce(nullif(t.legacy_id,''),t.id::text) AS team_id, u.status, u.screen_access, u.must_change_password, u.last_login_at, u.last_activity_at,
      presence.preference_value->>'status' AS presence_status, presence.preference_value->>'mode' AS presence_mode,
      u.created_at, u.updated_at, invite.status AS invite_status, invite.expires_at AS temporary_password_expires_at,
      invite.created_at AS access_email_sent_at FROM crm.users u LEFT JOIN crm.teams t ON t.id = u.team_id AND t.workspace_id = u.workspace_id
      LEFT JOIN LATERAL (SELECT status, expires_at, created_at FROM crm.user_invites WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1) invite ON true
      LEFT JOIN LATERAL (SELECT preference_value FROM crm.user_preferences WHERE user_id = u.id AND preference_key = 'presence_status' LIMIT 1) presence ON true
      WHERE u.workspace_id = $1 AND u.deleted_at IS NULL AND (u.id::text = $2 OR u.legacy_id = $2) LIMIT 1`, [workspace, String(identifier || '')]);
    return rows[0] ? userRecord(rows[0]) : null;
  }

  async function resolveUserId(workspace, identifier) {
    if (!identifier) return null;
    const rows = await sql.query('SELECT id FROM crm.users WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) AND deleted_at IS NULL LIMIT 2', [workspace, String(identifier)]);
    return rows.length === 1 ? rows[0].id : null;
  }

  async function resolveTeamId(workspace, identifier) {
    if (!identifier) return null;
    const rows = await sql.query('SELECT id FROM crm.teams WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) LIMIT 2', [workspace, String(identifier)]);
    return rows.length === 1 ? rows[0].id : null;
  }

  // The session carries the authenticated user's exact database id. Do not
  // reinterpret an ambiguous public/legacy identifier as a different actor.
  async function resolveLeadBankActorId(workspace, actor) {
    if (!actor?.id) return null;
    if (!actor.db_id) return resolveUserId(workspace, actor.id);
    const rows = await sql.query(`SELECT id FROM crm.users WHERE workspace_id=$1 AND id::text=$2
      AND (id::text=$3 OR legacy_id=$3) AND deleted_at IS NULL LIMIT 1`,
      [workspace,String(actor.db_id),String(actor.id)]);
    return rows[0]?.id || null;
  }

  async function resolveLeadId(workspace, identifier) {
    if (!identifier) return null;
    const rows = await sql.query('SELECT id FROM crm.leads WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) AND deleted_at IS NULL LIMIT 1', [workspace, String(identifier)]);
    return rows[0]?.id || null;
  }

  async function resolveCustomerId(workspace, identifier) {
    if (!identifier) return null;
    const rows = await sql.query('SELECT id FROM crm.customers WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) AND deleted_at IS NULL LIMIT 1', [workspace, String(identifier)]);
    return rows[0]?.id || null;
  }

  async function resolveFollowUpId(workspace, identifier) {
    if (!identifier) return null;
    const rows = await sql.query('SELECT id FROM crm.follow_ups WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) AND deleted_at IS NULL LIMIT 1', [workspace, String(identifier)]);
    return rows[0]?.id || null;
  }

  async function createSession({ userId, token, expiresAt, ipAddress, userAgent }) {
    const tokenHash = hashToken(token);
    await sql.query('INSERT INTO crm.sessions (user_id, token_hash, expires_at, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5)', [userId, tokenHash, expiresAt, ipAddress || null, userAgent || null]);
    return tokenHash;
  }

  async function findSession(token, workspace) {
    if (!workspace) return null;
    const rows = await sql.query(`SELECT s.id AS session_id, s.user_id, s.expires_at, u.id, u.legacy_id, u.workspace_id, u.email,
      u.full_name, u.phone, u.password_hash, u.role_key AS role, coalesce(nullif(t.legacy_id,''),t.id::text) AS team_id, u.status, u.screen_access,
      u.must_change_password, u.last_login_at, u.last_activity_at, presence.preference_value->>'status' AS presence_status, presence.preference_value->>'mode' AS presence_mode, u.created_at, u.updated_at,
      invite.status AS invite_status, invite.expires_at AS temporary_password_expires_at,
      invite.created_at AS access_email_sent_at FROM crm.sessions s JOIN crm.users u ON u.id = s.user_id LEFT JOIN crm.teams t ON t.id = u.team_id AND t.workspace_id = u.workspace_id
      LEFT JOIN LATERAL (SELECT status, expires_at, created_at FROM crm.user_invites WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1) invite ON true
      LEFT JOIN LATERAL (SELECT preference_value FROM crm.user_preferences WHERE user_id = u.id AND preference_key = 'presence_status' LIMIT 1) presence ON true
      WHERE s.token_hash = $1 AND u.workspace_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.deleted_at IS NULL LIMIT 1`, [hashToken(token), workspace]);
    return rows[0] ? userRecord(rows[0]) : null;
  }

  async function revokeSession(token, workspace) {
    if (!workspace) return;
    await sql.query(`UPDATE crm.sessions s SET revoked_at = now() FROM crm.users u
      WHERE u.id = s.user_id AND u.workspace_id = $2 AND s.token_hash = $1 AND s.revoked_at IS NULL`, [hashToken(token), workspace]);
  }

  async function recordLogin({ userId, email, eventType, ipAddress, userAgent, metadata = {} }) {
    await sql.query('INSERT INTO crm.login_activity (user_id, email, event_type, ip_address, user_agent, metadata) VALUES ($1, $2, $3, $4, $5, $6::jsonb)', [userId || null, email || null, eventType, ipAddress || null, userAgent || null, JSON.stringify(metadata)]);
  }

  async function loginLockStatus(userId) {
    if (!userId) return null;
    const rows = await sql.query('SELECT failed_login_attempts, locked_until FROM crm.users WHERE id = $1 LIMIT 1', [userId]);
    return rows[0] || null;
  }

  async function recordLoginFailure(userId) {
    if (!userId) return null;
    const rows = await sql.query(`WITH next_attempt AS (
      SELECT id, CASE WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1 ELSE failed_login_attempts + 1 END AS attempts
      FROM crm.users WHERE id = $1 FOR UPDATE
    )
    UPDATE crm.users AS users
    SET failed_login_attempts = next_attempt.attempts,
        locked_until = CASE WHEN next_attempt.attempts >= 5 THEN now() + interval '15 minutes' ELSE NULL END,
        updated_at = now()
    FROM next_attempt
    WHERE users.id = next_attempt.id
    RETURNING users.failed_login_attempts, users.locked_until`, [userId]);
    return rows[0] || null;
  }

  async function clearLoginFailures(userId) {
    if (!userId) return;
    await sql.query('UPDATE crm.users SET failed_login_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $1', [userId]);
  }

  async function updateLastLogin(userId) { await sql.query('UPDATE crm.users SET last_login_at = now(), last_activity_at = now(), updated_at = now() WHERE id = $1', [userId]); }

  async function updateLastActivity(workspace, actor) {
    // The authenticated session supplies both the exact database identity and
    // public identifier. A legacy/UUID collision or foreign-workspace actor
    // must never update a different account's presence.
    if (!workspace || !actor?.db_id || !actor.id || actor.must_change_password || String(actor.workspace_id || '') !== String(workspace)) return null;
    const rows = await sql.query(`UPDATE crm.users SET last_activity_at = now(), updated_at = now()
      WHERE workspace_id = $1 AND id::text = $2 AND (id::text = $3 OR legacy_id = $3)
        AND deleted_at IS NULL AND status = 'active' AND NOT must_change_password
      RETURNING id, legacy_id, status, last_login_at, last_activity_at`, [workspace, String(actor.db_id), String(actor.id)]);
    const row = rows[0];
    return row ? { id: row.legacy_id || row.id, db_id: row.id, status: row.status, last_login_at: row.last_login_at, last_activity_at: row.last_activity_at } : null;
  }

  async function listUsers(workspace, actor) {
    const params = [workspace]; const conditions = ['u.workspace_id = $1', 'u.deleted_at IS NULL'];
    if (isSalesManagerScopeRole(actor?.role)) { params.push(await resolveTeamId(workspace, actor.team_id)); conditions.push(`t.id = $${params.length}`); }
    if (actor?.role === 'sales_agent') { params.push(await resolveUserId(workspace, actor.id)); conditions.push(`u.id = $${params.length}`); }
    const rows = await sql.query(`SELECT u.id, u.legacy_id, u.email, u.full_name, u.phone, u.role_key AS role, u.status, u.screen_access,
      u.must_change_password, u.last_login_at, u.last_activity_at, presence.preference_value->>'status' AS presence_status, presence.preference_value->>'mode' AS presence_mode, u.created_at, u.updated_at, coalesce(nullif(t.legacy_id,''),t.id::text) AS team_id, t.name AS team_name,
      invite.status AS invite_status, invite.expires_at AS temporary_password_expires_at,
      invite.created_at AS access_email_sent_at FROM crm.users u LEFT JOIN crm.teams t ON t.id = u.team_id AND t.workspace_id = u.workspace_id
      LEFT JOIN LATERAL (SELECT status, expires_at, created_at FROM crm.user_invites WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1) invite ON true
      LEFT JOIN LATERAL (SELECT preference_value FROM crm.user_preferences WHERE user_id = u.id AND preference_key = 'presence_status' LIMIT 1) presence ON true
      WHERE ${conditions.join(' AND ')} ORDER BY u.created_at ASC`, params);
    return rows.map(userRecord);
  }

  async function listTeams(workspace) {
    return sql.query(`SELECT t.id, t.legacy_id, t.name, t.description, u.legacy_id AS manager_id, u.full_name AS manager_name
      FROM crm.teams t LEFT JOIN crm.users u ON u.id = t.manager_user_id WHERE t.workspace_id = $1 AND t.is_active = true ORDER BY t.name`, [workspace]);
  }

  // Keep the production workspace on the single-team model. This is safe to
  // run on every startup and consolidates legacy Team B ownership in Team A.
  async function normalizeSingleTeam(workspace) {
    const rows = await sql.query(`SELECT id, legacy_id FROM crm.teams
      WHERE workspace_id = $1 AND legacy_id IN ('team_a', 'team_b')`, [workspace]);
    const primary = rows.find(row => row.legacy_id === 'team_a');
    const legacy = rows.find(row => row.legacy_id === 'team_b');
    if (!primary || !legacy || primary.id === legacy.id) return false;
    await sql.query(`DELETE FROM crm.team_memberships source_members
      USING crm.team_memberships primary_members
      WHERE source_members.team_id = $2 AND primary_members.team_id = $1
        AND source_members.user_id = primary_members.user_id`, [primary.id, legacy.id]);
    await sql.query('UPDATE crm.team_memberships SET team_id = $1 WHERE team_id = $2', [primary.id, legacy.id]);
    await sql.query('UPDATE crm.users SET team_id = $1, updated_at = now() WHERE workspace_id = $3 AND team_id = $2', [primary.id, legacy.id, workspace]);
    for (const table of ['crm.leads', 'crm.customers', 'crm.follow_ups', 'crm.tasks']) {
      await sql.query(`UPDATE ${table} SET assigned_team_id = $1, updated_at = now() WHERE workspace_id = $3 AND assigned_team_id = $2`, [primary.id, legacy.id, workspace]);
    }
    await sql.query(`UPDATE crm.webhook_connections SET default_assigned_team_id = $1, updated_at = now()
      WHERE workspace_id = $3 AND default_assigned_team_id = $2`, [primary.id, legacy.id, workspace]);
    await sql.query(`UPDATE crm.lead_assignment_history SET from_team_id = $1 WHERE from_team_id = $2
      AND lead_id IN (SELECT id FROM crm.leads WHERE workspace_id = $3)`, [primary.id, legacy.id, workspace]);
    await sql.query(`UPDATE crm.lead_assignment_history SET to_team_id = $1 WHERE to_team_id = $2
      AND lead_id IN (SELECT id FROM crm.leads WHERE workspace_id = $3)`, [primary.id, legacy.id, workspace]);
    await sql.query('UPDATE crm.teams SET is_active = false, updated_at = now() WHERE id = $1', [legacy.id]);
    return true;
  }

  // Every genuinely new owner epoch has an immutable server audit marker.
  // Legacy rows are intentionally not backfilled: a generic old first_action_at
  // cannot establish that work was actually performed.
  async function insertAssignmentEpoch(tx, workspace, { leadId, previousAgentId = null, agentId = null, previousTeamId = null, teamId = null, actorId = null, eventType, source, reason = null }) {
    const history = await tx.query(`INSERT INTO crm.lead_assignment_history
      (lead_id,from_agent_id,to_agent_id,from_team_id,to_team_id,changed_by,event_type,reassignment_reason,requires_action,assignment_source,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()) RETURNING id`,
    [leadId,previousAgentId,agentId,previousTeamId,teamId,actorId,eventType,reason,Boolean(agentId),source]);
    await tx.query(`INSERT INTO crm.audit_events
      (workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
      VALUES ($1,$2,'lead_assignment_epoch_started','lead',$3,$4::jsonb)`,
    [workspace,actorId,leadId,JSON.stringify({ assignment_history_id: history[0].id, event_type: eventType, source, requires_action: Boolean(agentId) })]);
    return history[0].id;
  }

  async function moveLeadAssignment(workspace, { leadId, observedAgentId, observedTeamId, agentId, teamId, followUpAgentId, actorId, source, reason }) {
    return repositoryTransaction(async tx => {
      const current = (await tx.query(`SELECT assigned_agent_id,assigned_team_id FROM crm.leads
        WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`, [workspace,leadId]))[0];
      const same = (a,b) => String(a || '') === String(b || '');
      // Authorization was checked against the observed record. Never silently
      // transfer a changed or newly out-of-scope lead after waiting on a lock.
      if (!current || !same(current.assigned_agent_id, observedAgentId) || !same(current.assigned_team_id, observedTeamId)) return null;
      const previousAgentId = current.assigned_agent_id;
      const previousTeamId = current.assigned_team_id;
      if (same(previousAgentId,agentId) && same(previousTeamId,teamId)) return { eventType: null };
      await tx.query(`WITH moved_lead AS (
        UPDATE crm.leads SET assigned_agent_id=$1,assigned_team_id=$2,updated_at=now()
        WHERE id=$3 AND workspace_id=$4 RETURNING id
      ), moved_customers AS (
        UPDATE crm.customers SET assigned_agent_id=$1,assigned_team_id=$2,updated_at=now()
        WHERE workspace_id=$4 AND lead_id IN (SELECT id FROM moved_lead) RETURNING id
      ) UPDATE crm.follow_ups SET assigned_agent_id=$5,assigned_team_id=$2,updated_at=now()
        WHERE workspace_id=$4 AND assigned_agent_id=$6 AND assigned_team_id IS NOT DISTINCT FROM $7::uuid
          AND ((customer_id IN (SELECT id FROM moved_customers) AND (lead_id IS NULL OR lead_id=$3))
          OR (customer_id IS NULL AND lead_id IN (SELECT id FROM moved_lead)))`,
      [agentId,teamId,leadId,workspace,followUpAgentId,previousAgentId,previousTeamId]);
      // Team-only changes and retries must not restart an existing agent SLA.
      if (same(previousAgentId,agentId)) return { eventType: null };
      const eventType = agentId ? (previousAgentId ? 'reassigned' : 'initial_assignment') : 'unassigned';
      await insertAssignmentEpoch(tx,workspace,{leadId,previousAgentId,agentId,previousTeamId,teamId,actorId,eventType,source,reason});
      return { eventType };
    });
  }

  // Deactivation must be an ownership transition, not just a status toggle.
  // Production uses the PostgreSQL pool, so keep the lead/customer/follow-up
  // changes in one transaction. The fallback keeps this repository usable by
  // the lightweight test doubles and Neon development client.
  async function repositoryTransaction(work) {
    if (!sql.pool?.connect) return work(sql);
    const client = await sql.pool.connect();
    const tx = { query: async (text, values = []) => (await client.query(text, values)).rows };
    try {
      await client.query('BEGIN');
      const result = await work(tx);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  async function deactivateUser(workspace, targetIdentifier, actor, { deleteAfter = false } = {}) {
    const targetId = await resolveUserId(workspace, targetIdentifier);
    if (!targetId) return null;
    const target = await findUser(workspace, targetIdentifier);
    if (!target) return null;
    const actorId = actor?.id ? await resolveUserId(workspace, actor.id) : null;
    if (!actorId) return null;

    const result = await repositoryTransaction(async tx => {
      const targetRows = await tx.query(`SELECT u.id, u.legacy_id, u.full_name, u.email, u.team_id,
          u.status, t.legacy_id AS team_legacy_id, tm.id AS manager_id
        FROM crm.users u
        LEFT JOIN crm.teams t ON t.id = u.team_id
        LEFT JOIN crm.users tm ON tm.id = t.manager_user_id AND tm.status = 'active' AND tm.deleted_at IS NULL
        WHERE u.id = $1 AND u.workspace_id = $2
        FOR UPDATE OF u`, [targetId, workspace]);
      const lockedTarget = targetRows[0];
      if (!lockedTarget) return null;

      // Idempotent: an already inactive account must not generate duplicate
      // assignment-history rows or repeatedly move the same follow-ups.
      if (lockedTarget.status === 'inactive' && !deleteAfter) {
        return { reassignedLeadCount: 0, reassignedFollowUpCount: 0, alreadyInactive: true };
      }

      const leadRows = await tx.query(`SELECT id, legacy_id, assigned_team_id
        FROM crm.leads
        WHERE workspace_id = $1
          AND (assigned_agent_id = $2 OR assigned_agent_id::text = $3)
          AND deleted_at IS NULL
        ORDER BY created_at ASC, id ASC
        FOR UPDATE`, [workspace, targetId, lockedTarget.legacy_id]);
      const fallbackOwnerId = lockedTarget.manager_id || actorId;
      let reassignedFollowUpCount = 0;

      for (const lead of leadRows) {
        const customerRows = await tx.query(`SELECT id FROM crm.customers
          WHERE workspace_id = $1 AND lead_id = $2 AND deleted_at IS NULL
          FOR UPDATE`, [workspace, lead.id]);
        const customerIds = customerRows.map(row => row.id);
        const followUpRows = await tx.query(`UPDATE crm.follow_ups
          SET assigned_agent_id = $1,
              assigned_team_id = $2,
              metadata = metadata || jsonb_build_object(
                'previous_assigned_agent_id', $3::text,
                'previous_assigned_agent_name', $4::text,
                'reassigned_reason', 'user_deactivated',
                'reassigned_at', now()
              ),
              updated_at = now()
          WHERE workspace_id = $5
            AND (assigned_agent_id = $3 OR assigned_agent_id::text = $8)
            AND deleted_at IS NULL
            AND status IN ('Pending','Overdue','Rescheduled','Missed')
            AND (lead_id = $6 OR customer_id = ANY($7::uuid[]))
          RETURNING id`, [fallbackOwnerId, lead.assigned_team_id, targetId, lockedTarget.full_name, workspace, lead.id, customerIds, lockedTarget.legacy_id]);
        reassignedFollowUpCount += followUpRows.length;

        await tx.query(`UPDATE crm.leads
          SET assigned_agent_id = NULL, assigned_team_id = $1, updated_at = now()
          WHERE id = $2 AND workspace_id = $3`, [lead.assigned_team_id, lead.id, workspace]);
        if (customerIds.length) {
          await tx.query(`UPDATE crm.customers
            SET assigned_agent_id = NULL,
                assigned_team_id = $1,
                metadata = metadata || jsonb_build_object(
                  'previous_assigned_agent_id', $2::text,
                  'previous_assigned_agent_name', $3::text,
                  'reassigned_reason', 'user_deactivated',
                  'reassigned_at', now()
                ),
                updated_at = now()
            WHERE workspace_id = $4 AND id = ANY($5::uuid[])`, [lead.assigned_team_id, targetId, lockedTarget.full_name, workspace, customerIds]);
        }

        await insertAssignmentEpoch(tx,workspace,{leadId:lead.id,previousAgentId:targetId,previousTeamId:lead.assigned_team_id,teamId:lead.assigned_team_id,actorId,eventType:'unassigned',source:'user_deactivated',reason:'user_deactivated'});
        await tx.query(`INSERT INTO crm.lead_activities
          (lead_id, actor_user_id, activity_type, description, metadata)
          VALUES ($1, $2, 'Lead unassigned', $3, $4::jsonb)`, [
          lead.id,
          actorId,
          `Moved to Unassigned because ${lockedTarget.full_name} was deactivated.`,
          JSON.stringify({ previous_agent_id: target.legacy_id || targetId, previous_agent_name: lockedTarget.full_name, reassigned_reason: 'user_deactivated' })
        ]);
        await tx.query(`INSERT INTO crm.audit_events
          (workspace_id, actor_user_id, action, entity_type, entity_id, after_data)
          VALUES ($1, $2, 'lead_unassigned_user_deactivated', 'lead', $3, $4::jsonb)`, [
          workspace, actorId, lead.id, JSON.stringify({ previous_agent_id: target.legacy_id || targetId, previous_agent_name: lockedTarget.full_name, assigned_team_id: lead.assigned_team_id })
        ]);
        await tx.query(`INSERT INTO crm.outbox_events
          (workspace_id, event_type, aggregate_type, aggregate_id, payload, idempotency_key)
          VALUES ($1, 'lead_unassigned', 'lead', $2, $3::jsonb, $4)
          ON CONFLICT (idempotency_key) DO NOTHING`, [
          workspace,
          lead.id,
          JSON.stringify({ previous_agent_id: target.legacy_id || targetId, assigned_agent_id: null, assigned_team_id: lead.assigned_team_id, reason: 'user_deactivated' }),
          `lead_unassigned:user_deactivated:${targetId}:${lead.id}`
        ]);
      }

      await tx.query(`UPDATE crm.users
        SET status = 'inactive', deleted_at = CASE WHEN $3 THEN now() ELSE deleted_at END, updated_at = now()
        WHERE id = $1 AND workspace_id = $2`, [targetId, workspace, deleteAfter]);
      await tx.query('UPDATE crm.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [targetId]);
      await tx.query(`INSERT INTO crm.user_audit_logs (user_id, action, metadata)
        VALUES ($1, $2, $3::jsonb)`, [targetId, deleteAfter ? 'user_deleted' : 'user_deactivated', JSON.stringify({
        actor_user_id: actorId,
        email: lockedTarget.email,
        full_name: lockedTarget.full_name,
        reassigned_lead_count: leadRows.length,
        reassigned_follow_up_count: reassignedFollowUpCount,
        destination: 'unassigned'
      })]);
      return { reassignedLeadCount: leadRows.length, reassignedFollowUpCount, alreadyInactive: false };
    });
    if (!result) return null;
    return { ...target, status: 'inactive', deleted_at: deleteAfter ? new Date().toISOString() : null, ...result };
  }

  async function updateUser(workspace, targetIdentifier, patch, actor = null) {
    const targetId = await resolveUserId(workspace, targetIdentifier); if (!targetId) return null;
    const current = await findUser(workspace, targetIdentifier); if (!current) return null;
    const shouldDeactivate = patch.status === 'inactive' && current.status !== 'inactive';
    const fields = []; const params = []; const assign = (column, value) => { params.push(value); fields.push(`${column} = $${params.length}`); };
    if (patch.full_name !== undefined) assign('full_name', patch.full_name);
    if (patch.email !== undefined) assign('email', String(patch.email).toLowerCase());
    if (patch.phone !== undefined) assign('phone', patch.phone || null);
    if (patch.role !== undefined) assign('role_key', patch.role);
    if (patch.status !== undefined && !shouldDeactivate) assign('status', patch.status);
    if (patch.password_hash !== undefined) { assign('password_hash', patch.password_hash); fields.push('failed_login_attempts = 0', 'locked_until = NULL'); }
    if (patch.must_change_password !== undefined) assign('must_change_password', Boolean(patch.must_change_password));
    if (patch.team_id !== undefined) assign('team_id', await resolveTeamId(workspace, patch.team_id));
    if (patch.screen_access !== undefined) {
      const access = normalizeScreenAccessForRole(patch.screen_access, patch.role ?? current.role);
      params.push(JSON.stringify(access)); fields.push(`screen_access = $${params.length}::jsonb`);
    } else if (patch.role !== undefined && String(patch.role).toLowerCase() !== 'hr') {
      const stored = normalizeScreenAccess(current.screen_access);
      if (stored?.some(screen => HR_ACCESS_CONTROLLED_SCREENS.includes(screen))) {
        params.push(JSON.stringify(normalizeScreenAccessForRole(stored, patch.role))); fields.push(`screen_access = $${params.length}::jsonb`);
      }
    }
    if (fields.length) { params.push(targetId); await sql.query(`UPDATE crm.users SET ${fields.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params); }
    if (shouldDeactivate) return deactivateUser(workspace, targetIdentifier, actor || current);
    return findUser(workspace, targetIdentifier);
  }

  async function deleteUser(workspace, targetIdentifier, actor) {
    return deactivateUser(workspace, targetIdentifier, actor, { deleteAfter: true });
  }

  async function setUserScreenAccess(workspace, actor, targetIdentifier, screenAccess) {
    const target = await findUser(workspace, targetIdentifier);
    if (!target || actor?.role !== 'super_admin' || target.role === 'super_admin') return null;
    const requested = normalizeScreenAccess(screenAccess);
    if (target.role !== 'hr' && requested?.some(screen => HR_ACCESS_CONTROLLED_SCREENS.includes(screen))) return null;
    screenAccess = normalizeScreenAccessForRole(requested, target.role);
    if (!screenAccess?.length) return null;
    const updated = await updateUser(workspace, targetIdentifier, { screen_access: screenAccess }, actor);
    if (!updated) return null;
    const targetId = await resolveUserId(workspace, targetIdentifier);
    const actorId = actor?.id ? await resolveUserId(workspace, actor.id) : null;
    await sql.query('INSERT INTO crm.user_audit_logs (user_id,action,metadata) VALUES ($1,$2,$3::jsonb)', [targetId, 'screen_access_updated', JSON.stringify({ actor_user_id: actorId, screen_access: screenAccess })]);
    return updated;
  }

  async function createUser(workspace, actor, input) {
    const teamId = await resolveTeamId(workspace, input.team_id || input.teamId || (isSalesManagerScopeRole(actor.role) ? actor.team_id : null));
    const creatorId = await resolveUserId(workspace, actor.id);
    const screenAccess = normalizeScreenAccessForRole(input.screen_access, input.role || 'sales_agent');
    const rows = await sql.query(`INSERT INTO crm.users (workspace_id, legacy_id, email, full_name, phone, password_hash, role_key, team_id, status, must_change_password, created_by, screen_access)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING id, legacy_id`, [workspace, input.id || `usr_${crypto.randomUUID().slice(0, 8)}`, String(input.email || deriveAureumEmail(input.full_name)).toLowerCase(), input.full_name, input.phone || null, input.password_hash, input.role || 'sales_agent', teamId, input.status || 'pending', input.must_change_password !== false, creatorId, screenAccess === null ? null : JSON.stringify(screenAccess)]);
    const created = await findUser(workspace, rows[0].legacy_id);
    await sql.query('INSERT INTO crm.user_invites (workspace_id,user_id,email,role_key,status,expires_at,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [workspace, await resolveUserId(workspace, created.id), created.email, created.role, 'pending', null, await resolveUserId(workspace, actor.id)]);
    return findUser(workspace, rows[0].legacy_id);
  }

  async function issueUserInvite(workspace, actor, targetIdentifier, tokenHash, expiresAt) {
    const targetId = await resolveUserId(workspace, targetIdentifier); if (!targetId) return null;
    const target = await findUser(workspace, targetIdentifier); if (!target) return null;
    await sql.query('INSERT INTO crm.user_invites (workspace_id,user_id,email,role_key,token_hash,status,expires_at,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [workspace, targetId, target.email, target.role, tokenHash || null, 'sent', expiresAt || null, await resolveUserId(workspace, actor.id)]);
    await sql.query('INSERT INTO crm.user_audit_logs (user_id,action,metadata) VALUES ($1,$2,$3::jsonb)', [targetId, 'access_email_sent', JSON.stringify({ actor_user_id: await resolveUserId(workspace, actor.id) })]);
    return findUser(workspace, targetIdentifier);
  }

  async function resetTemporaryPassword(workspace, actor, targetIdentifier, nextPasswordHash, tokenHash, expiresAt) {
    const targetId = await resolveUserId(workspace, targetIdentifier); if (!targetId) return null;
    const actorId = await resolveUserId(workspace, actor.id);
    const rows = await sql.query(`WITH changed AS (
      UPDATE crm.users SET password_hash = $3, must_change_password = true,
        failed_login_attempts = 0, locked_until = NULL, updated_at = now()
      WHERE id = $1 AND workspace_id = $2 AND status = 'active' AND deleted_at IS NULL
      RETURNING id, email, role_key
    ), previous_invites AS (
      UPDATE crm.user_invites SET status = 'revoked' WHERE user_id IN (SELECT id FROM changed) AND status IN ('pending', 'sent')
    ), new_invite AS (
      INSERT INTO crm.user_invites (workspace_id, user_id, email, role_key, token_hash, status, expires_at, created_by)
      SELECT $2, id, email, role_key, $4, 'pending', $5, $6 FROM changed
    ), revoked_sessions AS (
      UPDATE crm.sessions SET revoked_at = now() WHERE user_id IN (SELECT id FROM changed) AND revoked_at IS NULL
    ), audit AS (
      INSERT INTO crm.user_audit_logs (user_id, action, metadata)
      SELECT id, 'password_reset', jsonb_build_object('actor_user_id', $6::text, 'delivery', 'manual') FROM changed
    ) SELECT id FROM changed`, [targetId, workspace, nextPasswordHash, tokenHash, expiresAt, actorId]);
    return rows.length ? findUser(workspace, targetIdentifier) : null;
  }

  async function changePassword(workspace, userIdentifier, nextPasswordHash) {
    const userId = await resolveUserId(workspace, userIdentifier); if (!userId) return null;
    await sql.query('UPDATE crm.users SET password_hash = $1, must_change_password = false, status = \'active\', failed_login_attempts = 0, locked_until = NULL, updated_at = now() WHERE id = $2', [nextPasswordHash, userId]);
    await sql.query("UPDATE crm.user_invites SET status = 'accepted', accepted_at = now() WHERE user_id = $1 AND status IN ('pending', 'sent')", [userId]);
    await recordLogin({ userId, eventType: 'password_changed', metadata: { source: 'account' } });
    return findUser(workspace, userIdentifier);
  }

  async function loginActivity(workspace, userIdentifier) {
    const userId = await resolveUserId(workspace, userIdentifier); if (!userId) return [];
    return sql.query('SELECT id, event_type, email, ip_address, user_agent, metadata, created_at FROM crm.login_activity WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [userId]);
  }

  async function userActivity(workspace, userIdentifier) {
    const userId = await resolveUserId(workspace, userIdentifier); if (!userId) return [];
    return sql.query(`SELECT id, action AS activity_type, action AS description, metadata, created_at FROM crm.user_audit_logs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`, [userId]);
  }

  async function reportActivityByHour(workspace, { startDate, endDate, timezone = 'Asia/Karachi', agentIds = [] } = {}) {
    const agentIdentifiers = [...new Set(agentIds.map(identifier => String(identifier || '').trim()).filter(Boolean))];
    if (!agentIdentifiers.length) return [];
    return sql.query(`SELECT coalesce(u.legacy_id, u.id::text) AS agent_id, u.full_name AS agent_name,
        EXTRACT(HOUR FROM (a.created_at AT TIME ZONE $5::text))::integer AS hour,
        COUNT(*)::integer AS activity_count
      FROM crm.lead_activities a
      JOIN crm.leads l ON l.id = a.lead_id AND l.workspace_id = $1
      JOIN crm.users u ON u.id = a.actor_user_id AND u.workspace_id = $1
      WHERE (u.legacy_id = ANY($4::text[]) OR u.id::text = ANY($4::text[]))
        AND a.created_at >= (($2::date::timestamp) AT TIME ZONE $5::text)
        AND a.created_at < ((($3::date + 1)::timestamp) AT TIME ZONE $5::text)
      GROUP BY coalesce(u.legacy_id, u.id::text), u.full_name, hour
      ORDER BY u.full_name, hour`, [workspace, startDate, endDate, agentIdentifiers, timezone]);
  }

  async function reportActivities(workspace, { startDate, endDate, timezone = 'Asia/Karachi', agentIds = [] } = {}) {
    const agentIdentifiers = [...new Set(agentIds.map(identifier => String(identifier || '').trim()).filter(Boolean))];
    if (!agentIdentifiers.length) return [];
    return sql.query(`SELECT a.id::text AS id,
        coalesce(l.legacy_id, l.id::text) AS lead_id,
        coalesce(u.legacy_id, u.id::text) AS agent_id,
        u.full_name AS agent_name,
        a.activity_type,
        a.description,
        a.metadata,
        a.created_at
      FROM crm.lead_activities a
      JOIN crm.leads l ON l.id = a.lead_id AND l.workspace_id = $1 AND l.deleted_at IS NULL
      JOIN crm.users u ON u.id = a.actor_user_id AND u.workspace_id = $1
      WHERE (u.legacy_id = ANY($4::text[]) OR u.id::text = ANY($4::text[]))
        AND a.created_at >= (($2::date::timestamp) AT TIME ZONE $5::text)
        AND a.created_at < ((($3::date + 1)::timestamp) AT TIME ZONE $5::text)
      ORDER BY a.created_at ASC, a.id ASC`, [workspace, startDate, endDate, agentIdentifiers, timezone]);
  }

  async function accountPreferences(workspace, userIdentifier) {
    const userId = await resolveUserId(workspace, userIdentifier); if (!userId) return {};
    const rows = await sql.query('SELECT preference_key, preference_value FROM crm.user_preferences WHERE user_id = $1', [userId]);
    return Object.fromEntries(rows.map(row => [row.preference_key, valueObject(row.preference_value)]));
  }

  async function updateAccountPreferences(workspace, userIdentifier, key, value) {
    const userId = await resolveUserId(workspace, userIdentifier); if (!userId) return {};
    await sql.query(`INSERT INTO crm.user_preferences (user_id, preference_key, preference_value) VALUES ($1, $2, $3::jsonb)
      ON CONFLICT (user_id, preference_key) DO UPDATE SET preference_value = EXCLUDED.preference_value, updated_at = now()`, [userId, key, JSON.stringify(valueObject(value))]);
    return accountPreferences(workspace, userIdentifier);
  }

  async function updatePresenceStatus(workspace, userIdentifier, status) {
    const normalized = String(status || '').trim();
    if (!['Online', 'Away', 'Offline'].includes(normalized)) return null;
    const preferences = await updateAccountPreferences(workspace, userIdentifier, 'presence_status', { status: normalized, mode: 'manual' });
    const user = await findUser(workspace, userIdentifier);
    return user ? { ...user, presence_status: preferences.presence_status?.status || normalized, presence_mode: 'manual' } : null;
  }

  async function clearPresenceStatus(workspace, userIdentifier) {
    const userId = await resolveUserId(workspace, userIdentifier); if (!userId) return {};
    await sql.query("DELETE FROM crm.user_preferences WHERE user_id = $1 AND preference_key = 'presence_status'", [userId]);
    return accountPreferences(workspace, userIdentifier);
  }

  async function workspaceSettings(workspace) {
    const rows = await sql.query('SELECT setting_key, setting_value FROM crm.workspace_settings WHERE workspace_id = $1', [workspace]);
    return Object.fromEntries(rows.map(row => [row.setting_key, valueObject(row.setting_value)]));
  }

  async function updateWorkspaceSetting(workspace, key, value) {
    await sql.query(`INSERT INTO crm.workspace_settings (workspace_id, setting_key, setting_value) VALUES ($1, $2, $3::jsonb)
      ON CONFLICT (workspace_id, setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()`, [workspace, key, JSON.stringify(valueObject(value))]);
    return workspaceSettings(workspace);
  }

  const customerStatusTablesReady = new Set();
  async function ensureCustomerStatusTable(workspace) {
    if (customerStatusTablesReady.has(String(workspace))) return;
    await sql.query(`CREATE TABLE IF NOT EXISTS crm.customer_statuses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE, legacy_id text, name text NOT NULL, slug text NOT NULL, color text, sort_order integer NOT NULL DEFAULT 0, is_default boolean NOT NULL DEFAULT false, is_active boolean NOT NULL DEFAULT true, UNIQUE (workspace_id, slug), UNIQUE (workspace_id, legacy_id))`, []);
    // Existing migrations use both crm-status-* and customer-status-* IDs.
    // The canonical slug identifies a definition; preserve its existing UUID,
    // legacy ID and configuration. If the suggested legacy ID is already used
    // for a different slug, a newly inserted definition can use its UUID alone.
    // Both unique constraints are respected even if two cold workers seed at once.
    await sql.query(`WITH defaults AS (
      SELECT name, lower(regexp_replace(name,'[^a-zA-Z0-9]+','-','g')) AS slug, position
      FROM unnest($2::text[]) WITH ORDINALITY AS approved(name,position)
    ) INSERT INTO crm.customer_statuses (workspace_id,legacy_id,name,slug,color,sort_order,is_default,is_active)
      SELECT $1, CASE WHEN EXISTS (SELECT 1 FROM crm.customer_statuses existing
        WHERE existing.workspace_id=$1 AND existing.legacy_id='customer-status-' || defaults.slug)
        THEN NULL ELSE 'customer-status-' || defaults.slug END,
        defaults.name, defaults.slug, coalesce(($3::jsonb)->>defaults.name,'#8d7658'),
        defaults.position, defaults.name='New', true
      FROM defaults
      ON CONFLICT DO NOTHING`, [workspace, statusTags.values, JSON.stringify(statusTags.colors)]);
    // A concurrent writer could claim the suggested legacy ID after the
    // earlier snapshot. Ensure any still-missing canonical slug has its own
    // UUID without taking that legacy ID. Never touch an existing definition.
    await sql.query(`WITH defaults AS (
      SELECT name, lower(regexp_replace(name,'[^a-zA-Z0-9]+','-','g')) AS slug, position
      FROM unnest($2::text[]) WITH ORDINALITY AS approved(name,position)
    ) INSERT INTO crm.customer_statuses (workspace_id,legacy_id,name,slug,color,sort_order,is_default,is_active)
      SELECT $1, NULL, defaults.name, defaults.slug, coalesce(($3::jsonb)->>defaults.name,'#8d7658'),
        defaults.position, defaults.name='New', true FROM defaults
      WHERE NOT EXISTS (SELECT 1 FROM crm.customer_statuses existing WHERE existing.workspace_id=$1 AND existing.slug=defaults.slug)
      ON CONFLICT DO NOTHING`, [workspace, statusTags.values, JSON.stringify(statusTags.colors)]);
    customerStatusTablesReady.add(String(workspace));
  }

  async function listLeadConfiguration(workspace, type) {
    if (type === 'customer-statuses') {
      await ensureCustomerStatusTable(workspace);
      // Reading a filter list must not overwrite an existing configured
      // customer-status row or reactivate a status disabled by an admin.
      // Project canonical labels by slug for consistent filter options even
      // when a migrated row retained an old spelling/case. Stored attributes
      // remain intact, and obsolete, noncanonical slugs remain historical.
      const canonicalBySlug = new Map(statusTags.values.map(name => [name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name]));
      const slugs = [...canonicalBySlug.keys()];
      const rows = await sql.query(`SELECT * FROM crm.customer_statuses WHERE workspace_id=$1 AND slug=ANY($2::text[])
        ORDER BY array_position($2::text[],slug),id`, [workspace, slugs]);
      return rows.map(row => ({ ...row, name: canonicalBySlug.get(row.slug) }));
    }
    const table = type === 'lead-statuses' ? 'crm.lead_statuses' : type === 'customer-statuses' ? 'crm.customer_statuses' : type === 'lead-tags' ? 'crm.lead_tags' : 'crm.lead_sources';
    if (type !== 'lead-sources') {
      const statuses = type !== 'lead-tags';
      await sql.query(`INSERT INTO ${table} (workspace_id,legacy_id,name,slug${statuses ? ',color,sort_order,is_default' : ',tag_type'},is_active)
        SELECT $1,'crm-status-' || lower(regexp_replace(name,'[^a-zA-Z0-9]+','-','g')),name,
          lower(regexp_replace(name,'[^a-zA-Z0-9]+','-','g'))${statuses ? ",coalesce(($3::jsonb)->>name,'#8d7658'),position,name='New'" : ",'status'"},true
        FROM unnest($2::text[]) WITH ORDINALITY AS defaults(name,position)
        ON CONFLICT (workspace_id,slug) DO UPDATE SET name=EXCLUDED.name,is_active=true${statuses ? ',sort_order=EXCLUDED.sort_order,is_default=EXCLUDED.is_default' : ''}`,
      statuses ? [workspace, statusTags.values, JSON.stringify(statusTags.colors)] : [workspace, statusTags.tagValues]);
      return sql.query(`SELECT * FROM ${table} WHERE workspace_id=$1 AND name=ANY($2::text[]) ORDER BY array_position($2::text[],name)`, [workspace, statuses ? statusTags.values : statusTags.tagValues]);
    }
    const orderBy = type === 'lead-statuses' || type === 'customer-statuses' ? 'sort_order, name' : 'name';
    return sql.query(`SELECT * FROM ${table} WHERE workspace_id = $1 ORDER BY ${orderBy}`, [workspace]);
  }

  async function createLeadConfiguration(workspace, type, input) {
    if (type === 'customer-statuses') await ensureCustomerStatusTable(workspace);
    const table = type === 'lead-statuses' ? 'crm.lead_statuses' : type === 'customer-statuses' ? 'crm.customer_statuses' : type === 'lead-tags' ? 'crm.lead_tags' : 'crm.lead_sources';
    const legacyId = input.id || `${type === 'lead-statuses' || type === 'customer-statuses' ? 'status' : type === 'lead-tags' ? 'tag' : 'source'}_${crypto.randomUUID().slice(0, 8)}`;
    const name = String(input.name || '').trim();
    const slug = String(input.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 120);
    if (!name || !slug) return null;
    const columns = type === 'lead-statuses' || type === 'customer-statuses' ? '(workspace_id,legacy_id,name,slug,color,sort_order,is_default,is_active)' : type === 'lead-tags' ? '(workspace_id,legacy_id,name,slug,tag_type,is_active)' : '(workspace_id,legacy_id,name,slug,is_default,is_active)';
    const values = type === 'lead-statuses' || type === 'customer-statuses' ? [workspace, legacyId, name, slug, input.color || '#8d7658', Number(input.sort_order || 0), Boolean(input.is_default), input.is_active !== false] : type === 'lead-tags' ? [workspace, legacyId, name, slug, input.tag_type || 'lead', input.is_active !== false] : [workspace, legacyId, name, slug, Boolean(input.is_default), input.is_active !== false];
    const placeholders = values.map((_, index) => `$${index + 1}`).join(',');
    const rows = await sql.query(`INSERT INTO ${table} ${columns} VALUES (${placeholders}) RETURNING *`, values);
    return rows[0] || null;
  }

  async function updateLeadConfiguration(workspace, type, identifier, patch) {
    if (type === 'customer-statuses') await ensureCustomerStatusTable(workspace);
    const table = type === 'lead-statuses' ? 'crm.lead_statuses' : type === 'customer-statuses' ? 'crm.customer_statuses' : type === 'lead-tags' ? 'crm.lead_tags' : 'crm.lead_sources';
    const fields = []; const params = [workspace, String(identifier)];
    const assign = (column, value) => { params.push(value); fields.push(`${column} = $${params.length}`); };
    if (patch.name !== undefined) { assign('name', String(patch.name).trim()); assign('slug', String(patch.slug || patch.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120)); }
    if (patch.color !== undefined && (type === 'lead-statuses' || type === 'customer-statuses')) assign('color', patch.color);
    if (patch.sort_order !== undefined && (type === 'lead-statuses' || type === 'customer-statuses')) assign('sort_order', Number(patch.sort_order));
    if (patch.tag_type !== undefined && type === 'lead-tags') assign('tag_type', patch.tag_type);
    if (patch.is_active !== undefined) assign('is_active', Boolean(patch.is_active));
    if (patch.is_default !== undefined && type !== 'lead-tags') assign('is_default', Boolean(patch.is_default));
    if (!fields.length) return (await listLeadConfiguration(workspace, type)).find(item => item.id === identifier || item.legacy_id === identifier) || null;
    params.push(String(identifier));
    const rows = await sql.query(`UPDATE ${table} SET ${fields.join(', ')} WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) RETURNING *`, params.slice(0, -1));
    return rows[0] || null;
  }

  async function settingsActivities(workspace) {
    return sql.query(`SELECT a.id,a.action,a.entity_type,a.entity_id,a.after_data,a.created_at,u.legacy_id AS actor_user_id,u.full_name AS actor_name
      FROM crm.audit_events a LEFT JOIN crm.users u ON u.id=a.actor_user_id
      WHERE a.workspace_id=$1 AND a.entity_type IN ('settings','webhook','lead_status','customer_status','lead_source','lead_tag')
      ORDER BY a.created_at DESC LIMIT 100`, [workspace]);
  }

  async function auditEvents(workspace) {
    return sql.query(`SELECT a.id,a.action,a.entity_type,a.entity_id,a.before_data,a.after_data,a.created_at,u.legacy_id AS actor_user_id,u.full_name AS actor_name FROM crm.audit_events a LEFT JOIN crm.users u ON u.id=a.actor_user_id WHERE a.workspace_id=$1 ORDER BY a.created_at DESC LIMIT 100`, [workspace]);
  }

  async function listNotificationSettings(workspace, userIdentifier) {
    const userId = await resolveUserId(workspace, userIdentifier); if (!userId) return [];
    return sql.query(`SELECT d.event_key, d.event_name, coalesce(s.in_app_enabled, true) AS in_app_enabled, coalesce(s.email_enabled, false) AS email_enabled, coalesce(s.whatsapp_enabled, false) AS whatsapp_enabled, coalesce(s.sms_enabled, false) AS sms_enabled FROM crm.notification_definitions d LEFT JOIN crm.notification_settings s ON s.event_key=d.event_key AND s.user_id=$1 WHERE d.is_active=true ORDER BY d.event_key`, [userId]);
  }

  async function updateNotificationSettings(workspace, userIdentifier, updates) {
    const userId = await resolveUserId(workspace, userIdentifier); if (!userId) return [];
    for (const item of updates || []) if (item.event_key) await sql.query(`INSERT INTO crm.notification_settings (user_id,event_key,in_app_enabled,email_enabled,whatsapp_enabled,sms_enabled) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id,event_key) DO UPDATE SET in_app_enabled=EXCLUDED.in_app_enabled,email_enabled=EXCLUDED.email_enabled,whatsapp_enabled=EXCLUDED.whatsapp_enabled,sms_enabled=EXCLUDED.sms_enabled`, [userId, item.event_key, item.in_app_enabled !== false, Boolean(item.email_enabled), Boolean(item.whatsapp_enabled), Boolean(item.sms_enabled)]);
    return listNotificationSettings(workspace, userIdentifier);
  }

  function appReleaseView(row) {
    if (!row) return null;
    return { id: row.id, platform: row.platform, versionName: row.version_name, versionCode: row.version_code, minimumVersionCode: row.minimum_version_code, fileName: row.file_name, fileSize: Number(row.file_size), sha256: row.sha256, releaseNotes: row.release_notes || '', isPublished: row.is_published, publishedAt: row.published_at, downloadCount: Number(row.download_count || 0), createdAt: row.created_at, storageKey: row.storage_key };
  }

  async function createAppRelease(workspace, actor, input) {
    const userId = await resolveUserId(workspace, actor?.id);
    if (!userId) return null;
    const rows = await sql.query(`INSERT INTO crm.app_releases (workspace_id,platform,version_name,version_code,minimum_version_code,file_name,storage_key,file_size,sha256,release_notes,uploaded_by) VALUES ($1,'android',$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [workspace, String(input.versionName || '').trim().slice(0, 40), Number(input.versionCode), Number(input.minimumVersionCode || 1), String(input.fileName || 'aureum-crm.apk').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 160), String(input.storageKey), Number(input.fileSize), String(input.sha256), String(input.releaseNotes || '').slice(0, 5000), userId]);
    return appReleaseView(rows[0]);
  }

  async function listAppReleases(workspace) {
    return (await sql.query("SELECT * FROM crm.app_releases WHERE workspace_id=$1 AND platform='android' ORDER BY version_code DESC, created_at DESC", [workspace])).map(appReleaseView);
  }

  async function getAppRelease(workspace, identifier) {
    const rows = await sql.query("SELECT * FROM crm.app_releases WHERE workspace_id=$1 AND platform='android' AND (id::text=$2 OR version_code::text=$2) LIMIT 1", [workspace, String(identifier)]);
    return appReleaseView(rows[0]);
  }

  async function getLatestAppRelease(workspace) {
    const rows = await sql.query("SELECT * FROM crm.app_releases WHERE workspace_id=$1 AND platform='android' AND is_published=true ORDER BY version_code DESC LIMIT 1", [workspace]);
    return appReleaseView(rows[0]);
  }

  async function publishAppRelease(workspace, identifier) {
    const rows = await sql.query(`WITH target AS MATERIALIZED (SELECT id FROM crm.app_releases WHERE workspace_id=$1 AND platform='android' AND (id::text=$2 OR version_code::text=$2) LIMIT 1), cleared AS (UPDATE crm.app_releases SET is_published=false,published_at=NULL WHERE workspace_id=$1 AND platform='android' AND EXISTS (SELECT 1 FROM target)), published AS (UPDATE crm.app_releases SET is_published=true,published_at=now() WHERE id IN (SELECT id FROM target) RETURNING *) SELECT * FROM published`, [workspace, String(identifier)]);
    return appReleaseView(rows[0]);
  }

  async function unpublishAppRelease(workspace, identifier) {
    const rows = await sql.query("UPDATE crm.app_releases SET is_published=false,published_at=NULL WHERE workspace_id=$1 AND platform='android' AND (id::text=$2 OR version_code::text=$2) RETURNING *", [workspace, String(identifier)]);
    return appReleaseView(rows[0]);
  }

  async function recordAppReleaseDownload(workspace, identifier) {
    await sql.query('UPDATE crm.app_releases SET download_count=download_count+1 WHERE workspace_id=$1 AND id=$2', [workspace, identifier]);
  }

  async function registerMobilePushToken(workspace, userIdentifier, input = {}) {
    const userId = await resolveUserId(workspace, userIdentifier);
    const token = String(input.token || '').trim();
    const platform = String(input.platform || '').toLowerCase();
    if (!userId || !token || !['android', 'ios'].includes(platform)) return null;
    const tokenHash = hashToken(token);
    let rows;
    try { rows = await sql.query(`
      INSERT INTO crm.mobile_push_tokens (workspace_id,user_id,token,token_hash,platform,device_name,app_version,enabled,last_seen_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,true,now(),now())
      ON CONFLICT (workspace_id,token_hash) DO UPDATE SET user_id=EXCLUDED.user_id,token=EXCLUDED.token,platform=EXCLUDED.platform,device_name=EXCLUDED.device_name,app_version=EXCLUDED.app_version,enabled=true,last_seen_at=now(),updated_at=now()
      RETURNING id,platform,device_name,app_version,enabled,last_seen_at`,
    [workspace, userId, token.slice(0, 512), tokenHash, platform, String(input.device_name || '').slice(0, 160) || null, String(input.app_version || '').slice(0, 40) || null]); } catch (error) { if (error?.code === '42P01' && String(error.message || '').includes('mobile_push_tokens')) return null; throw error; }
    return rows[0] || null;
  }

  async function removeMobilePushToken(workspace, userIdentifier, token) {
    const userId = await resolveUserId(workspace, userIdentifier);
    const value = String(token || '').trim();
    if (!userId || !value) return false;
    let result;
    try { result = await sql.query('DELETE FROM crm.mobile_push_tokens WHERE workspace_id=$1 AND user_id=$2 AND token_hash=$3', [workspace, userId, hashToken(value)]); } catch (error) { if (error?.code === '42P01' && String(error.message || '').includes('mobile_push_tokens')) return false; throw error; }
    return Number(result.rowCount || 0) > 0;
  }

  async function listMobilePushTokens(workspace, userIdentifier) {
    const userId = await resolveUserId(workspace, userIdentifier);
    if (!userId) return [];
    try { return await sql.query('SELECT token,platform,device_name,app_version FROM crm.mobile_push_tokens WHERE workspace_id=$1 AND user_id=$2 AND enabled=true', [workspace, userId]); } catch (error) { if (error?.code === '42P01' && String(error.message || '').includes('mobile_push_tokens')) return []; throw error; }
  }

  async function registerWebPushSubscription(workspace, userIdentifier, input = {}) {
    const userId = await resolveUserId(workspace, userIdentifier);
    const subscription = input.subscription || input;
    const endpoint = String(subscription.endpoint || '').trim();
    const p256dh = String(subscription.keys?.p256dh || '').trim();
    const auth = String(subscription.keys?.auth || '').trim();
    if (!userId || !endpoint || !p256dh || !auth) return null;
    let rows;
    try { rows = await sql.query(`
      INSERT INTO crm.web_push_subscriptions (workspace_id,user_id,endpoint,p256dh_key,auth_key,user_agent,enabled,last_seen_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,true,now(),now())
      ON CONFLICT (workspace_id,endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,p256dh_key=EXCLUDED.p256dh_key,auth_key=EXCLUDED.auth_key,user_agent=EXCLUDED.user_agent,enabled=true,last_seen_at=now(),updated_at=now()
      RETURNING id,endpoint,enabled,last_seen_at`,
    [workspace, userId, endpoint.slice(0, 2048), p256dh.slice(0, 512), auth.slice(0, 512), String(input.user_agent || '').slice(0, 500) || null]); } catch (error) { if (error?.code === '42P01' && String(error.message || '').includes('web_push_subscriptions')) return null; throw error; }
    return rows[0] || null;
  }

  async function removeWebPushSubscription(workspace, userIdentifier, endpoint) {
    const userId = await resolveUserId(workspace, userIdentifier);
    const value = String(endpoint || '').trim();
    if (!userId || !value) return false;
    let result;
    try { result = await sql.query('DELETE FROM crm.web_push_subscriptions WHERE workspace_id=$1 AND user_id=$2 AND endpoint=$3', [workspace, userId, value]); } catch (error) { if (error?.code === '42P01' && String(error.message || '').includes('web_push_subscriptions')) return false; throw error; }
    return Number(result.rowCount || 0) > 0;
  }

  async function listWebPushSubscriptions(workspace, userIdentifier) {
    const userId = await resolveUserId(workspace, userIdentifier);
    if (!userId) return [];
    let rows;
    try { rows = await sql.query('SELECT endpoint,p256dh_key,auth_key FROM crm.web_push_subscriptions WHERE workspace_id=$1 AND user_id=$2 AND enabled=true', [workspace, userId]); } catch (error) { if (error?.code === '42P01' && String(error.message || '').includes('web_push_subscriptions')) return []; throw error; }
    return rows.map(row => ({ endpoint: row.endpoint, keys: { p256dh: row.p256dh_key, auth: row.auth_key } }));
  }

  async function scope(workspace, user, alias = 'l', options = {}) {
    const conditions = [`${alias}.workspace_id = $1`, `${alias}.deleted_at IS NULL`]; const params = [workspace];
    if (isSalesManagerScopeRole(user?.role)) {
      if (!options.allSalesManagerLeads) { params.push(await resolveTeamId(workspace, user.team_id)); conditions.push(`${alias}.assigned_team_id = $${params.length}`); }
    } else if (user?.role !== 'super_admin') { params.push(await resolveUserId(workspace, user.id)); conditions.push(`${alias}.assigned_agent_id = $${params.length}`); }
    return { conditions, params };
  }

  function leadRecord(row) {
    const metadata = valueObject(row.metadata);
    metadata.tags = normalizeTags(stripNewTags(metadata.tags));
    if (row.is_new === true) metadata.tags.unshift('New');
    metadata.phone_numbers = storedPhoneEntries(metadata.phone_numbers, row.phone, row.whatsapp_number);
    const primaryPhone = metadata.phone_numbers.find(entry => entry.is_primary) || metadata.phone_numbers[0] || null;
    const normalizedCity = contactGeo.normalizeCity(leadCityDisplay(row.city || metadata.city || ''));
    metadata.phone_country_code = metadata.phone_country_code || primaryPhone?.country_code || null;
    metadata.phone_country_name = metadata.phone_country_name || primaryPhone?.country_name || null;
    metadata.city_key = metadata.city_key || normalizedCity.key;
    metadata.city_province = metadata.city_province || normalizedCity.province;
    const metaAttribution = metaAttributionRecord({ ...metadata, ...row, meta_attribution: metadata.meta_attribution });
    const leadOrigin = leadOriginRecord({ metadata, externalSource: row.external_source, metaAttribution });
    const hasRelationalAssignment = Object.prototype.hasOwnProperty.call(row, 'assigned_agent_id_legacy');
    const assignedAgentId = hasRelationalAssignment ? (row.assigned_agent_id_legacy || null) : (metadata.assigned_agent_id || null);
    const assignedAgent = hasRelationalAssignment ? (row.assigned_agent || 'Unassigned') : (row.assigned_agent || metadata.assigned_agent || 'Unassigned');
    // In the relational projection, an explicit NULL means the Lead has no
    // valid team. Never restore old imported metadata as current ownership.
    const hasRelationalTeam = Object.prototype.hasOwnProperty.call(row, 'assigned_team_id_legacy');
    const assignedTeamId = hasRelationalTeam ? (row.assigned_team_id_legacy || null) : (metadata.assigned_team_id || null);
    const assignedTeamName = hasRelationalTeam ? (assignedTeamId ? row.assigned_team_name || '' : '') : (row.assigned_team_name || metadata.assigned_team_name || '');
    const assignmentEventType = row.assignment_event_type || metadata.assignment_event_type || null;
    const reassignmentPending = assignmentEventType === 'reassigned' && !row.assignment_acknowledged_at && Boolean(assignedAgentId) && Boolean(row.assignment_matches_owner);
    const needsAction = Boolean(row.assignment_requires_action) && !row.assignment_first_action_at && Boolean(assignedAgentId) && Boolean(row.assignment_matches_owner);
    return { ...metadata, ...leadOrigin, is_new: row.is_new === true, meta_attribution: metaAttribution, lifecycle_version: row.lifecycle_version, lead_temperature: row.lead_temperature || null, customer_id: row.linked_customer_id || null, workspace_id: row.workspace_id, id: row.legacy_id || row.id, full_name: row.full_name, email: row.email, phone: row.phone, whatsapp_number: row.whatsapp_number, client_type: clientTypeForPhone(row.phone || row.whatsapp_number), city: normalizedCity.canonical, area: row.area, interested_in: row.interested_in, property_type: row.property_type, budget: row.budget, preferred_location: row.preferred_location, purpose: row.purpose, buying_timeline: row.buying_timeline, financing_required: row.financing_required, status: statusTags.normalize(row.status), lead_source: row.lead_source, society_source_tag: row.society_source_tag || null, society_source_tag_key: row.society_source_tag_key || null, priority: row.priority, assigned_agent_id: assignedAgentId, assigned_agent: assignedAgent, assigned_team_id: assignedTeamId, assigned_team_name: assignedTeamName, created_by: row.created_by_legacy || metadata.created_by || null, external_source: row.external_source || metadata.external_source || null, external_lead_id: row.external_lead_id || metadata.external_lead_id || null, idempotency_key: row.idempotency_key || metadata.idempotency_key || null, received_at: row.received_at || null, last_activity_at: metadata.last_activity_at || row.updated_at, last_activity_description: metadata.last_activity_description || '', last_activity_by: metadata.last_activity_by || '', last_contacted_at: row.last_contacted_at || metadata.last_contacted_at || null, next_follow_up_at: row.next_follow_up_at !== undefined ? row.next_follow_up_at : metadata.next_follow_up_at, assignment_event_type: assignmentEventType, reassignment_pending: reassignmentPending, assignment_acknowledged_at: row.assignment_acknowledged_at || null, needs_action: needsAction, needs_action_since: needsAction ? (row.last_assignment_at || null) : null, first_action_at: row.assignment_first_action_at || null, assignment_source: row.assignment_source || null, last_assignment_at: row.last_assignment_at || null, previous_assigned_agent_id: row.previous_assigned_agent_id || null, previous_assigned_agent: row.previous_assigned_agent || null, assignment_changed_by_id: row.assignment_changed_by_id || null, assignment_changed_by: row.assignment_changed_by || null, reassignment_reason: row.reassignment_reason || null, created_at: row.created_at, updated_at: row.updated_at };
  }

  function customerRecord(row) {
    const metadata = valueObject(row.metadata);
    metadata.tags = normalizeTags(stripNewTags(metadata.tags));
    if (row.is_new === true) metadata.tags.unshift('New');
    metadata.phone_numbers = storedPhoneEntries(metadata.phone_numbers, row.phone, row.whatsapp_number);
    const primaryPhone = metadata.phone_numbers.find(entry => entry.is_primary) || metadata.phone_numbers[0] || null;
    const normalizedCity = contactGeo.normalizeCity(metadata.city || '', { countryCode: primaryPhone?.country_code || metadata.phone_country_code || 'PK' });
    metadata.phone_country_code = metadata.phone_country_code || primaryPhone?.country_code || null;
    metadata.phone_country_name = metadata.phone_country_name || primaryPhone?.country_name || null;
    metadata.city = normalizedCity.canonical;
    metadata.city_key = metadata.city_key || normalizedCity.key;
    metadata.city_province = metadata.city_province || normalizedCity.province;
    const leadMetadata = valueObject(row.lead_metadata);
    const metaAttribution = metaAttributionRecord({
      ...leadMetadata,
      ...row,
      external_source: row.lead_external_source || leadMetadata.external_source || metadata.external_source,
      external_lead_id: row.lead_external_lead_id || leadMetadata.external_lead_id || metadata.external_lead_id,
      meta_attribution: metadata.meta_attribution || leadMetadata.meta_attribution
    });
    const leadOrigin = leadOriginRecord({ metadata: { ...leadMetadata, ...metadata }, externalSource: row.lead_external_source, metaAttribution });
    const hasRelationalAssignment = Object.prototype.hasOwnProperty.call(row, 'assigned_agent_id_legacy');
    const assignedAgentId = hasRelationalAssignment ? (row.assigned_agent_id_legacy || null) : (metadata.assigned_agent_id || null);
    const assignedAgent = hasRelationalAssignment ? (row.assigned_agent || 'Unassigned') : (row.assigned_agent || metadata.assigned_agent || 'Unassigned');
    return { ...metadata, ...leadOrigin, is_new: row.is_new === true, meta_attribution: metaAttribution, meta_raw_payload: metadata.meta_raw_payload || leadMetadata.meta_raw_payload || null, external_lead_id: row.lead_external_lead_id || metadata.external_lead_id || leadMetadata.external_lead_id || null, lifecycle_version: row.lifecycle_version, lead_temperature: row.lead_temperature || null, workspace_id: row.workspace_id, id: row.legacy_id || row.id, lead_id: row.lead_id_legacy || metadata.lead_id || null, full_name: row.full_name, email: row.email, phone: row.phone, whatsapp_number: row.whatsapp_number, client_type: clientTypeForPhone(row.phone || row.whatsapp_number), customer_status: row.projected_customer_status || statusTags.normalize(row.customer_status), assigned_agent_id: assignedAgentId, assigned_agent: assignedAgent, assigned_team_id: row.assigned_team_id_legacy || metadata.assigned_team_id || null, created_by: row.created_by_legacy || metadata.created_by || null, last_activity_at: metadata.last_activity_at || row.updated_at, last_activity_description: metadata.last_activity_description || '', last_activity_by: metadata.last_activity_by || '', last_contacted_at: row.last_contacted_at || metadata.last_contacted_at || null, next_follow_up_at: row.next_follow_up_at !== undefined ? row.next_follow_up_at : metadata.next_follow_up_at, lead_received_at: row.lead_received_at || null, lead_created_at: row.lead_created_at || null, created_at: row.created_at, updated_at: row.updated_at };
  }

  function followUpRecord(row) {
    const metadata = valueObject(row.metadata); const parts = localDateParts(row.due_at);
    const phoneNumbers = storedPhoneEntries(row.relationship_phone_numbers || metadata.phone_numbers, row.customer_phone, row.customer_whatsapp_number, row.lead_phone, row.lead_whatsapp_number);
    const primaryPhone = phoneNumbers.find(entry => entry.is_primary) || phoneNumbers[0] || null;
    const followUpCity = contactGeo.normalizeCity(row.followup_city || metadata.city || '', { countryCode: primaryPhone?.country_code || row.relationship_country_code || 'PK' });
    const rawFollowUpType = row.follow_up_type || metadata.follow_up_type || '';
    const pendingType = canonicalTaskType(rawFollowUpType, rawFollowUpType || 'Follow-ups');
    const recentType = canonicalTaskType(metadata.task_type || rawFollowUpType, pendingType);
    const pendingLegacyChannel = pendingType === 'Message' ? messageFormat.canonicalChannel(rawFollowUpType) : '';
    const legacyChannel = recentType === 'Message' ? messageFormat.canonicalChannel(metadata.task_channel || metadata.task_subtype || (pendingType === recentType ? rawFollowUpType : '')) : '';
    if (!metadata.task_type && recentType) metadata.task_type = recentType;
    if (recentType === 'Message' && legacyChannel) {
      if (!metadata.task_channel) metadata.task_channel = legacyChannel;
      if (!metadata.task_subtype) metadata.task_subtype = legacyChannel;
    }
    if (!metadata.next_task_type && pendingType) metadata.next_task_type = pendingType;
    if (pendingLegacyChannel) {
      if (!metadata.next_task_subtype) metadata.next_task_subtype = pendingLegacyChannel;
      if (!metadata.next_task_channel) metadata.next_task_channel = pendingLegacyChannel;
      if (!metadata.next_task_outcome) metadata.next_task_outcome = messageFormat.defaultOutcome(pendingLegacyChannel);
    }
    if (pendingType === recentType) {
      if (!metadata.next_task_subtype && metadata.task_subtype) metadata.next_task_subtype = metadata.task_subtype;
      if (!metadata.next_task_channel && metadata.task_channel) metadata.next_task_channel = metadata.task_channel;
      if (!metadata.next_task_outcome && metadata.task_outcome) metadata.next_task_outcome = metadata.task_outcome;
    }
    if (row.cancelled_by_closure) {
      for (const key of ['next_task_type', 'next_task_subtype', 'next_task_channel', 'next_task_outcome', 'next_task_notes']) delete metadata[key];
    }
    // Backward-compatible alias for legacy metadata/status formatting.
    parts.due_time = parts.time;
    const relationshipTags = stripNewTags(row.relationship_tags || metadata.followup_tags || (metadata.followup_tag ? [metadata.followup_tag] : [])).filter(statusTags.isValidTag);
    if (row.is_new === true) relationshipTags.unshift('New');
    return { ...metadata, ...(row.is_new !== undefined ? { is_new: row.is_new === true } : {}), lifecycle_version: row.lifecycle_version, lead_temperature: row.lead_temperature || null, followup_tags: relationshipTags, due_at: row.due_at, workspace_id: row.workspace_id, cancelled_by_closure: row.cancelled_by_closure, id: row.legacy_id || row.id, lead_id: row.lead_id_legacy || metadata.lead_id || null, customer_id: row.customer_id_legacy || metadata.customer_id || null, customer_name: row.customer_name || row.lead_name || metadata.customer_name || metadata.lead_name || null, lead_name: row.lead_name || metadata.lead_name || null, phone: primaryPhone?.number || row.customer_phone || row.lead_phone || metadata.phone || metadata.customer_phone || null, customer_phone: primaryPhone?.number || row.customer_phone || row.lead_phone || metadata.customer_phone || null, phone_numbers: phoneNumbers, phone_country_code: primaryPhone?.country_code || row.relationship_country_code || metadata.phone_country_code || null, phone_country_name: primaryPhone?.country_name || metadata.phone_country_name || null, city: followUpCity.canonical, city_key: followUpCity.key, city_province: followUpCity.province, client_type: row.client_type || metadata.client_type || 'unknown', lead_status: row.projected_lead_status || statusTags.normalize(row.lead_status || metadata.lead_status), follow_up_type: pendingType, due_date: metadata.due_date || parts.date, due_time: metadata.due_time || parts.time, priority: row.priority, lifecycle_status: row.status, status: displayStatus({ ...metadata, status: row.status, due_date: metadata.due_date || parts.date, due_time: metadata.due_time || parts.due_time }), last_activity_at: row.relationship_activity_at || metadata.last_activity_at || row.updated_at, last_activity_description: row.relationship_activity_description || metadata.last_activity_description || row.notes || '', last_activity_by: row.relationship_activity_by || metadata.last_activity_by || '', notes: row.notes, completed_at: row.completed_at, assigned_agent_id: row.assigned_agent_id_legacy || metadata.assigned_agent_id || null, assigned_agent: row.assigned_agent || metadata.assigned_agent || 'Unassigned', assigned_team_id: row.assigned_team_id_legacy || metadata.assigned_team_id || null, created_by: row.created_by_legacy || metadata.created_by || null, created_at: row.created_at, updated_at: row.updated_at };
  }

  function taskRecord(row) {
    const metadata = valueObject(row.metadata);
    return {
      ...metadata,
      id: row.legacy_id || row.id,
      title: row.title,
      description: row.description || '',
      status: row.status,
      priority: row.priority,
      due_at: row.due_at,
      completed_at: row.completed_at,
      assigned_to: row.assigned_to_legacy || null,
      assigned_agent_id: row.assigned_to_legacy || null,
      assigned_agent: row.assigned_to_name || 'Unassigned',
      assigned_agent_email: row.assigned_to_email || null,
      assigned_team_id: row.assigned_team_legacy || null,
      created_by: row.created_by_legacy || null,
      created_by_name: row.created_by_name || null,
      lead_id: row.lead_id_legacy || null,
      lead_name: row.lead_name || null,
      customer_id: row.customer_id_legacy || null,
      customer_name: row.customer_name || null,
      follow_up_id: row.follow_up_id_legacy || null,
      created_at: row.created_at,
      updated_at: row.updated_at
    };
  }

  // Older test/preview schemas may predate standalone Tasks; the production
  // table participates in the lifetime evidence when present.
  let taskEvidenceSchema;
  async function hasTaskEvidenceSchema() {
    if (taskEvidenceSchema === undefined) {
      const rows = await sql.query("SELECT to_regclass('crm.tasks') AS evidence_tasks");
      taskEvidenceSchema = Boolean(rows[0]?.evidence_tasks);
    }
    return taskEvidenceSchema;
  }
  const leadSelectFrom = `FROM crm.leads l LEFT JOIN crm.lead_statuses ls ON ls.id = l.status_id
    LEFT JOIN crm.lead_sources src ON src.id = l.source_id LEFT JOIN crm.users au ON au.id = l.assigned_agent_id
    LEFT JOIN crm.teams t ON t.id = l.assigned_team_id AND t.workspace_id = l.workspace_id LEFT JOIN crm.users cu ON cu.id = l.created_by
    LEFT JOIN LATERAL (
      SELECT h.event_type, h.acknowledged_at, h.requires_action,
        h.first_action_at, h.assignment_source, h.created_at, h.from_agent_id,
        h.to_agent_id, h.changed_by, h.reassignment_reason
      FROM crm.lead_assignment_history h
      WHERE h.lead_id = l.id
      ORDER BY h.created_at DESC, h.id DESC
      LIMIT 1
    ) assignment ON true
    LEFT JOIN crm.users previous_agent ON previous_agent.id = assignment.from_agent_id
    LEFT JOIN crm.users changed_by ON changed_by.id = assignment.changed_by`;
  const leadSelectFor = options => `SELECT l.*, ls.name AS raw_status, ${sqlLeadProjectedStatus('l','ls.name',options)} AS status,
    ${sqlLeadIsNew('l','ls.name',options)} AS is_new, src.name AS lead_source,
    (SELECT coalesce(c.legacy_id,c.id::text) FROM crm.customers c WHERE c.lead_id=l.id AND c.workspace_id=l.workspace_id AND c.deleted_at IS NULL
      AND c.assigned_agent_id IS NOT DISTINCT FROM l.assigned_agent_id AND c.assigned_team_id IS NOT DISTINCT FROM l.assigned_team_id LIMIT 1) AS linked_customer_id,
    au.legacy_id AS assigned_agent_id_legacy, au.full_name AS assigned_agent,
    coalesce(t.legacy_id,t.id::text) AS assigned_team_id_legacy, t.name AS assigned_team_name, cu.legacy_id AS created_by_legacy,
    assignment.event_type AS assignment_event_type,
    assignment.acknowledged_at AS assignment_acknowledged_at,
    assignment.requires_action AS assignment_requires_action,
    assignment.first_action_at AS assignment_first_action_at,
    assignment.assignment_source,
    (assignment.to_agent_id IS NOT DISTINCT FROM l.assigned_agent_id) AS assignment_matches_owner,
    assignment.created_at AS last_assignment_at,
    previous_agent.legacy_id AS previous_assigned_agent_id,
    previous_agent.full_name AS previous_assigned_agent,
    changed_by.legacy_id AS assignment_changed_by_id,
    changed_by.full_name AS assignment_changed_by,
    assignment.reassignment_reason
    ${leadSelectFrom}`;

  function addDateBounds(conditions, params, expression, dateFrom, dateTo) {
    const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
    let start = valid(dateFrom) ? String(dateFrom) : '';
    let end = valid(dateTo) ? String(dateTo) : '';
    if (start && end && end < start) [start, end] = [end, start];
    if (start) { params.push(start); conditions.push(`(${expression}) >= $${params.length}::date`); }
    if (end) { params.push(end); conditions.push(`(${expression}) <= $${params.length}::date`); }
  }

  // Keep the client segment rule consistent across leads, customers,
  // follow-ups, and Meta staging. An explicit + or 00 prefix is international
  // unless it resolves to Pakistan (+92); only a bare 10-digit Pakistani
  // mobile is allowed to use the Pakistan-first fallback.
  function clientTypeSqlFromPhone(phone) {
    const digits = `regexp_replace(regexp_replace(${phone}, '[^0-9]', '', 'g'), '^00', '')`;
    const explicitInternational = `(${phone} ~ '^\\s*\\+' OR ${phone} ~ '^\\s*00')`;
    return `CASE
      WHEN nullif(${digits}, '') IS NULL THEN 'unknown'
      WHEN ${digits} LIKE '92%' OR ${digits} LIKE '0%' THEN 'local'
      WHEN NOT ${explicitInternational} AND ${digits} ~ '^3[0-9]{9}$' THEN 'local'
      ELSE 'international'
    END`;
  }

  function clientTypeSqlExpression(alias) {
    const phone = `regexp_replace(coalesce(nullif(${alias}.phone,''), nullif(${alias}.whatsapp_number,''), ''), '^=', '')`;
    return clientTypeSqlFromPhone(phone);
  }

  function storedPhoneSearchSql(leadIdExpression, parameter) {
    const queryDigits = `regexp_replace(${parameter}, '[^0-9]', '', 'g')`;
    const storedDigits = `regexp_replace(coalesce(phone.normalized_e164, phone.raw_number, ''), '[^0-9]', '', 'g')`;
    return `EXISTS (
      SELECT 1
      FROM crm.lead_phone_numbers phone
      WHERE phone.lead_id=${leadIdExpression}
        AND phone.deleted_at IS NULL
        AND (
          lower(phone.raw_number) LIKE ${parameter}
          OR lower(coalesce(phone.normalized_e164,'')) LIKE ${parameter}
          OR (length(${queryDigits}) >= 3 AND ${storedDigits} LIKE '%' || ${queryDigits} || '%')
        )
    )`;
  }

  function storedPhoneMatchSql(leadIdExpression, parameter) {
    const queryDigits = `regexp_replace(${parameter}, '[^0-9]', '', 'g')`;
    const storedDigits = `regexp_replace(coalesce(phone.normalized_e164, phone.raw_number, ''), '[^0-9]', '', 'g')`;
    return `EXISTS (
      SELECT 1
      FROM crm.lead_phone_numbers phone
      WHERE phone.lead_id=${leadIdExpression}
        AND phone.deleted_at IS NULL
        AND nullif(${queryDigits}, '') IS NOT NULL
        AND (
          ${storedDigits} = ${queryDigits}
          OR (length(${storedDigits}) >= 10 AND length(${queryDigits}) >= 10 AND right(${storedDigits}, 10) = right(${queryDigits}, 10))
        )
    )`;
  }

  async function hasLeadSocietySourceSchema() {
    const availability = await sql.query("SELECT to_regclass('crm.lead_bank_source_classifications') AS classifications, to_regclass('crm.lead_bank_records') AS bank, to_regclass('crm.society_source_tags') AS tags");
    return Boolean(availability[0]?.classifications && availability[0]?.bank && availability[0]?.tags);
  }

  async function enrichLeadSocietySources(workspace, rows, schemaAvailable) {
    const ids = rows.filter(row => isLeadBankSource(row.external_source || valueObject(row.metadata).external_source)).map(row => row.id);
    if (!ids.length) return rows.map(leadRecord);
    if (!(schemaAvailable ?? await hasLeadSocietySourceSchema())) return rows.map(leadRecord);
    const found = await sql.query(`SELECT br.crm_lead_id,st.tag_key,st.display_name FROM crm.lead_bank_records br
      JOIN crm.lead_bank_source_classifications sc ON sc.workspace_id=br.workspace_id AND sc.lead_bank_record_id=br.id
      JOIN crm.society_source_tags st ON st.workspace_id=sc.workspace_id AND st.id=sc.source_tag_id
      WHERE br.workspace_id=$1 AND br.crm_lead_id=ANY($2::uuid[])`, [workspace,ids]);
    const byLead = new Map(found.map(row => [row.crm_lead_id,row]));
    return rows.map(row => leadRecord({ ...row, society_source_tag: byLead.get(row.id)?.display_name || null, society_source_tag_key: byLead.get(row.id)?.tag_key || null }));
  }

  async function listLeads({ workspaceId: workspace, user, status, search, source, origin, societySource = '', interest, priority, temperature, statusTag = '', recentTaskType = '', recentTaskSubtype = '', assignment, agentId, clientType, city, imported, dateFrom = '', dateTo = '', allSalesManagerLeads = false, prioritizeNeedsAction = false, pagination = null, includeMeta = true }) {
    const scoped = await scope(workspace, user, 'l', { allSalesManagerLeads }); const conditions = [...scoped.conditions]; const params = [...scoped.params];
    const lifecycleOptions = { includeTasks: await hasTaskEvidenceSchema() };
    const leadSelect = leadSelectFor(lifecycleOptions);
    const newPredicate = sqlLeadIsNew('l','ls.name',lifecycleOptions);
    const effectiveStatus = sqlLeadProjectedStatus('l','ls.name',lifecycleOptions);
    const clientTypeExpression = clientTypeSqlExpression('l');
    const values = value => (Array.isArray(value) ? value : [value]).filter(Boolean);
    const addGroup = (input, render) => {
      const clauses = values(input).map(render).filter(Boolean);
      if (clauses.length) conditions.push(`(${clauses.join(' OR ')})`);
    };
    const bind = value => { params.push(value); return '$' + params.length; };
    addGroup(status, value => `lower(${effectiveStatus}) = lower(${bind(value)})`);
    addGroup(source, value => 'src.name = ' + bind(value));
    // Every predicate must return a boolean: a missing attribution object
    // must not turn NOT(meta evidence) into SQL NULL and hide manual rows.
    const externalOrigin = `lower(btrim(coalesce(nullif(l.external_source,''), l.metadata->>'external_source','')))`;
    const evidenceKeys = ['form_id', 'form_name', 'source_form', 'source_form_name', 'external_lead_id', 'meta_lead_id', 'staging_id', 'meta_staging_id', 'source_channel'];
    const metaEvidence = evidenceKeys.flatMap(key => [
      `nullif(btrim(l.metadata->>'${key}'),'') IS NOT NULL`,
      `nullif(btrim(l.metadata->'meta_attribution'->>'${key}'),'') IS NOT NULL`
    ]).join(' OR ');
    const bankOriginClause = sqlLeadBankSource(externalOrigin);
    const metaOriginClause = sqlMetaOrigin(externalOrigin, 'l.external_lead_id', metaEvidence);
    const origins = { lead_bank: bankOriginClause, meta: metaOriginClause, manual: `NOT ${metaOriginClause} AND ${externalOrigin} = ''`, other: `NOT ${metaOriginClause} AND NOT (${bankOriginClause}) AND ${externalOrigin} <> ''` };
    const selectedSocieties = values(societySource);
    const selectedOrigins = values(origin).length ? values(origin) : selectedSocieties.length ? ['lead_bank'] : [];
    let societySchemaAvailable;
    // The society choices refine only the Lead Bank branch. When other
    // origins are selected, keep their OR semantics. A database missing the
    // optional Lead Bank classification schema cannot satisfy this branch.
    if (selectedSocieties.length && selectedOrigins.includes('lead_bank')) {
      societySchemaAvailable = await hasLeadSocietySourceSchema();
      const societyPredicate = societySchemaAvailable ? `EXISTS (
        SELECT 1 FROM crm.lead_bank_records br
        JOIN crm.lead_bank_source_classifications sc ON sc.workspace_id=br.workspace_id AND sc.lead_bank_record_id=br.id
        JOIN crm.society_source_tags st ON st.workspace_id=sc.workspace_id AND st.id=sc.source_tag_id
        WHERE br.workspace_id=l.workspace_id AND br.crm_lead_id=l.id AND st.tag_key=ANY(${bind(selectedSocieties)}::text[])
      )` : 'FALSE';
      origins.lead_bank = `(${bankOriginClause} AND ${societyPredicate})`;
    }
    addGroup(selectedOrigins, value => origins[value] ? `(${origins[value]})` : '');
    addGroup(interest, input => {
      const value = String(input).trim();
      return `(CASE btrim(coalesce(l.interested_in,'')) WHEN 'Commercial Shop' THEN 'Commercial' WHEN 'Corporate Office' THEN 'Office' ELSE btrim(coalesce(l.interested_in,'')) END) = ${bind(value === 'Commercial Shop' ? 'Commercial' : value === 'Corporate Office' ? 'Office' : value)}`;
    });
    addGroup(priority, value => `l.priority = ${bind(value)}`);
    addGroup(temperature, value => `to_jsonb(l)->>'lead_temperature' = ${bind(canonicalTemperature(value))}`);
    const selectedTypes = values(recentTaskType);
    const selectedSubtypes = values(recentTaskSubtype);
    if (selectedTypes.length) {
      const choiceParameter = choices => choices.length > 1 ? `ANY(${bind(choices)}::text[])` : bind(choices[0]);
      // The helper first selects the latest recorded event, then checks both
      // fields on that same event. Arrays therefore do not match older tasks.
      conditions.push(sqlRecentLeadTask('l', choiceParameter(selectedTypes), selectedSubtypes.length ? choiceParameter(selectedSubtypes) : ''));
    }
    addGroup(clientType, value => ['local', 'international', 'unknown'].includes(String(value).toLowerCase()) ? `${clientTypeExpression} = ${bind(String(value).toLowerCase())}` : '');
    addGroup(city, value => { const filter = leadCityFilter(value); return sqlLeadCityMatch("coalesce(nullif(l.city,''),l.metadata->>'city')", bind(filter.aliases || filter.raw), filter); });
    const assignments = { assigned: 'l.assigned_agent_id IS NOT NULL', unassigned: 'l.assigned_agent_id IS NULL', reassigned: "assignment.event_type = 'reassigned' AND assignment.acknowledged_at IS NULL AND l.assigned_agent_id IS NOT NULL AND assignment.to_agent_id IS NOT DISTINCT FROM l.assigned_agent_id", 'needs-action': 'assignment.requires_action = true AND assignment.first_action_at IS NULL AND l.assigned_agent_id IS NOT NULL AND assignment.to_agent_id IS NOT DISTINCT FROM l.assigned_agent_id' };
    addGroup(assignment, value => assignments[value] ? `(${assignments[value]})` : '');
    const agentClauses = [];
    for (const value of values(agentId)) agentClauses.push(`l.assigned_agent_id = ${bind(await resolveUserId(workspace, value))}`);
    if (agentClauses.length) conditions.push(`(${agentClauses.join(' OR ')})`);
    addDateBounds(conditions, params, "COALESCE(l.received_at AT TIME ZONE 'Asia/Karachi', l.created_at AT TIME ZONE 'Asia/Karachi')::date", dateFrom, dateTo);
    if (search) {
      const normalizedSearch = String(search).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
      const searchTokens = normalizedSearch.split(' ').filter(Boolean);
      const searchableFields = [
        "lower(regexp_replace(coalesce(l.full_name, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.email, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.phone, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.whatsapp_number, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.interested_in, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.city, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.area, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.property_type, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(ls.name, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(src.name, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.external_lead_id, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.idempotency_key, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(l.metadata::text, ''), '\\s+', ' ', 'g'))",
        "lower(regexp_replace(coalesce(au.full_name, ''), '\\s+', ' ', 'g'))"
      ];
      const tokenConditions = searchTokens.map(token => {
        params.push(`%${token}%`);
        const p = '$' + params.length;
        return `(${searchableFields.map(field => `${field} LIKE ${p}`).join(' OR ')} OR ${storedPhoneSearchSql('l.id', p)} OR EXISTS (SELECT 1 FROM crm.lead_notes n WHERE n.lead_id=l.id AND n.deleted_at IS NULL AND lower(regexp_replace(n.note, '\\s+', ' ', 'g')) LIKE ${p}) OR EXISTS (SELECT 1 FROM crm.lead_activities a WHERE a.lead_id=l.id AND lower(regexp_replace(a.description, '\\s+', ' ', 'g')) LIKE ${p}) OR EXISTS (SELECT 1 FROM crm.audit_events a WHERE a.entity_id=l.id AND a.workspace_id=l.workspace_id AND lower(regexp_replace(a.after_data::text, '\\s+', ' ', 'g')) LIKE ${p}))`;
      });
      if (tokenConditions.length) conditions.push(tokenConditions.join(' AND '));
    }
    if (imported === 'true' || imported === 'imported' || imported === 'webhook') conditions.push(`(l.metadata->>'is_imported')::boolean IS TRUE`);
    if (imported === 'unassigned') conditions.push(`(l.metadata->>'is_imported')::boolean IS TRUE AND l.assigned_agent_id IS NULL`);
    if (imported === 'webhook') conditions.push(`l.metadata->>'webhook_connection_id' IS NOT NULL`);
    const nonTagWhere = conditions.join(' AND ');
    const nonTagParams = [...params];
    addGroup(statusTag, value => value === 'New' ? newPredicate : sqlLeadStatusTag('l', bind(value)));
    const where = conditions.join(' AND ');
    // Legacy callers keep the deterministic created_at/id fallback while Meta
    // rows use received_at so the list reflects actual form submission time.
    const leadOrder = `${prioritizeNeedsAction ? '(CASE WHEN assignment.requires_action = true AND assignment.first_action_at IS NULL AND l.assigned_agent_id IS NOT NULL AND assignment.to_agent_id IS NOT DISTINCT FROM l.assigned_agent_id THEN 0 ELSE 1 END) ASC, ' : ''}COALESCE(l.received_at, l.created_at) DESC, l.id DESC`; // Legacy shape: ORDER BY l.created_at DESC, l.id DESC
    // The dashboard recent-leads card requests only bounded rows and never
    // consumes registry totals or filter facets. Keep authorization, filters,
    // ordering and enrichment identical while avoiding unnecessary queries.
    if (pagination && !includeMeta) {
      const limit = params.length + 1; const offset = params.length + 2;
      const rows = await sql.query(`${leadSelect} WHERE ${where} ORDER BY ${leadOrder} LIMIT $${limit} OFFSET $${offset}`, [...params,pagination.pageSize,pagination.offset]);
      return { rows: await enrichLeadSocietySources(workspace, rows, societySchemaAvailable) };
    }
    if (pagination) {
      const totalRows = await sql.query(`SELECT COUNT(*)::bigint AS total,
        COUNT(*) FILTER (WHERE is_new)::bigint AS new_count,
        COUNT(*) FILTER (WHERE assigned_agent_id IS NOT NULL)::bigint AS assigned_count
        FROM (${leadSelect} WHERE ${where}) scoped_leads`, params);
      const meta = paginationMeta(pagination, Number(totalRows[0]?.total || 0));
      meta.newCount = Number(totalRows[0]?.new_count || 0);
      meta.assignedCount = Number(totalRows[0]?.assigned_count || 0);
      // Tags are faceted after every other selected filter and before the
      // tag predicate; one lead counts once per tag even if tags repeat.
      // The CTE is read twice; materializing every row field and the full
      // projectedStatus expression needlessly expands work (including JIT
      // compilation). Tag counts require only these three values. Retain
      // the exact shared FROM clause and non-tag predicates.
      const tagRows = await sql.query(`WITH scoped_leads AS (
        SELECT l.id,l.metadata,${newPredicate} AS is_new ${leadSelectFrom} WHERE ${nonTagWhere})
        SELECT CASE replace(lower(btrim(tag.value)), '_', ' ')
          WHEN 'closed lost' THEN 'not interested' WHEN 'follow-up needed' THEN 'follow-up' ELSE lower(btrim(tag.value)) END AS tag,
          COUNT(DISTINCT scoped_leads.id)::bigint AS count
        FROM scoped_leads CROSS JOIN LATERAL unnest(${sqlStoredTagValues('scoped_leads')}) tag(value)
        WHERE lower(regexp_replace(btrim(tag.value),'[[:space:]_-]+',' ','g')) NOT IN ('new','active')
        GROUP BY 1 UNION ALL SELECT 'new',COUNT(*)::bigint FROM scoped_leads WHERE is_new`, nonTagParams);
      const canonicalTags = new Map(statusTags.tagValues.map(value => [value.toLowerCase(), value]));
      meta.statusTagCounts = Object.fromEntries(statusTags.tagValues.map(value => [value, 0]));
      for (const row of tagRows) {
        const tag = canonicalTags.get(row.tag);
        if (tag) meta.statusTagCounts[tag] = Number(row.count || 0);
      }
      // Scope facets are independent of the selected filters and pagination.
      // Aggregate these dimensions in one pass over the authorized lead scope.
      const facetRows = await sql.query(`SELECT array_agg(DISTINCT NULLIF(BTRIM(coalesce(nullif(l.city,''),l.metadata->>'city')),'')) AS cities,
        array_agg(DISTINCT ${effectiveStatus}) AS statuses, array_agg(DISTINCT src.name) AS sources,
        bool_or(${bankOriginClause}) AS has_bank_leads FROM crm.leads l
        LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id
        LEFT JOIN crm.lead_sources src ON src.id=l.source_id
        WHERE ${scoped.conditions.join(' AND ')}`, scoped.params);
      const scopeStatuses = new Set((facetRows[0]?.statuses || []).map(value => statusTags.normalize(value)));
      // The two approved active society names are workspace-wide filter
      // vocabulary, even before their first Lead Bank record is assigned.
      // Other historical classifications remain visible only through a
      // permitted CRM lead. Neither query exposes unassigned inventory or
      // changes the scoped row predicate used when a society is selected.
      let societySources = [];
      societySchemaAvailable = societySchemaAvailable ?? await hasLeadSocietySourceSchema();
      if (societySchemaAvailable) {
        const catalogRows = await sql.query(`SELECT tag_key AS key, display_name AS label
          FROM crm.society_source_tags
          WHERE workspace_id=$1 AND active=true
            AND tag_key IN ('bahria_town_lahore','sui_gas_housing_society')`, [workspace]);
        const societyRows = facetRows[0]?.has_bank_leads
          ? await sql.query(`SELECT DISTINCT st.tag_key AS key, st.display_name AS label
            FROM crm.leads l
            JOIN crm.lead_bank_records br ON br.workspace_id=l.workspace_id AND br.crm_lead_id=l.id
            JOIN crm.lead_bank_source_classifications sc ON sc.workspace_id=br.workspace_id AND sc.lead_bank_record_id=br.id
            JOIN crm.society_source_tags st ON st.workspace_id=sc.workspace_id AND st.id=sc.source_tag_id
            WHERE ${scoped.conditions.join(' AND ')} AND ${bankOriginClause}`, scoped.params)
          : [];
        societySources = leadSocietySourceOptions([...societyRows, ...catalogRows]);
      }
      meta.filters = { cities: leadCityOptions(facetRows[0]?.cities || []), statuses: statusTags.values.filter(value => scopeStatuses.has(value)), sources: leadSourceOptions(facetRows[0]?.sources || []), societySources, clientTypes: ['local', 'international', 'unknown'] };
      const limit = params.length + 1; const offset = params.length + 2;
      const limitParam = '$' + limit; const offsetParam = '$' + offset;
      const rows = await sql.query(`${leadSelect} WHERE ${where} ORDER BY ${leadOrder} LIMIT ${limitParam} OFFSET ${offsetParam}`, [...params, pagination.pageSize, pagination.offset]);
      return { rows: await enrichLeadSocietySources(workspace, rows, societySchemaAvailable), meta };
    }
    const rows = await sql.query(`${leadSelect} WHERE ${where} ORDER BY ${leadOrder}`, params); return enrichLeadSocietySources(workspace, rows, societySchemaAvailable);
  }

  async function findLeadDuplicate(workspace, { phone = '', email = '', externalLeadId = '' } = {}) {
    const leadSelect = leadSelectFor({ includeTasks: await hasTaskEvidenceSchema() });
    const conditions = ['l.workspace_id = $1', 'l.deleted_at IS NULL']; const params = [workspace]; const matches = [];
    if (phone) { params.push(phone); const p = `$${params.length}`; matches.push(`(regexp_replace(coalesce(l.phone, ''), '[^0-9]', '', 'g') = regexp_replace(${p}, '[^0-9]', '', 'g') OR (length(regexp_replace(coalesce(l.phone, ''), '[^0-9]', '', 'g')) >= 10 AND length(regexp_replace(${p}, '[^0-9]', '', 'g')) >= 10 AND right(regexp_replace(coalesce(l.phone, ''), '[^0-9]', '', 'g'), 10) = right(regexp_replace(${p}, '[^0-9]', '', 'g'), 10)) OR ${storedPhoneMatchSql('l.id', p)})`); }
    if (email) { params.push(String(email).toLowerCase()); matches.push(`lower(coalesce(l.email, '')) = $${params.length}`); }
    if (externalLeadId) { params.push(String(externalLeadId)); matches.push(`l.external_lead_id = $${params.length}`); }
    if (!matches.length) return null;
    conditions.push(`(${matches.join(' OR ')})`);
    const rows = await sql.query(`${leadSelect} WHERE ${conditions.join(' AND ')} ORDER BY l.created_at DESC LIMIT 1`, params);
    return rows[0] ? leadRecord(rows[0]) : null;
  }

  async function findExistingContact(workspace, { fullName = '', phone = '', whatsapp = '', email = '', externalLeadId = '', formId = '' } = {}) {
    const leadSelect = leadSelectFor({ includeTasks: await hasTaskEvidenceSchema() });
    const customerConditions = ['c.workspace_id = $1', 'c.deleted_at IS NULL'];
    const customerParams = [workspace];
    const customerMatches = [];
    const hasStrongIdentity = Boolean(String(phone || '').trim() || String(whatsapp || '').trim() || String(email || '').trim() || String(externalLeadId || '').trim() || String(formId || '').trim());
    const addCustomerPhone = value => { if (value) { customerParams.push(value); const p = `$${customerParams.length}`; customerMatches.push(`regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') = regexp_replace(${p}, '[^0-9]', '', 'g') OR regexp_replace(coalesce(c.whatsapp_number, ''), '[^0-9]', '', 'g') = regexp_replace(${p}, '[^0-9]', '', 'g') OR ${storedPhoneMatchSql('c.lead_id', p)}`); } };
    addCustomerPhone(phone); addCustomerPhone(whatsapp);
    if (email) { customerParams.push(String(email).toLowerCase()); customerMatches.push(`lower(coalesce(c.email, '')) = $${customerParams.length}`); }
    if (fullName && !hasStrongIdentity) { customerParams.push(String(fullName).trim().toLowerCase()); customerMatches.push(`lower(trim(coalesce(c.full_name, ''))) = $${customerParams.length}`); }
    if (externalLeadId) { customerParams.push(String(externalLeadId)); customerMatches.push(`coalesce(l.external_lead_id, c.metadata->>'external_lead_id', c.metadata->>'meta_lead_id') = $${customerParams.length}`); }
    if (formId) { customerParams.push(String(formId)); customerMatches.push(`coalesce(l.metadata->>'form_id', c.metadata->>'form_id') = $${customerParams.length}`); }
    if (customerMatches.length) {
      const customerRows = await sql.query(`SELECT c.legacy_id AS customer_id, l.legacy_id AS lead_id FROM crm.customers c LEFT JOIN crm.leads l ON l.id = c.lead_id WHERE ${customerConditions.join(' AND ')} AND (${customerMatches.join(' OR ')}) ORDER BY c.created_at DESC LIMIT 1`, customerParams);
      if (customerRows[0]) return { type: 'customer', customer: await getCustomer(workspace, customerRows[0].customer_id), lead: customerRows[0].lead_id ? await getLead(workspace, customerRows[0].lead_id) : null };
    }

    const leadConditions = ['l.workspace_id = $1', 'l.deleted_at IS NULL'];
    const leadParams = [workspace];
    const leadMatches = [];
    const addLeadPhone = value => { if (value) { leadParams.push(value); const p = `$${leadParams.length}`; leadMatches.push(`regexp_replace(coalesce(l.phone, ''), '[^0-9]', '', 'g') = regexp_replace(${p}, '[^0-9]', '', 'g') OR regexp_replace(coalesce(l.whatsapp_number, ''), '[^0-9]', '', 'g') = regexp_replace(${p}, '[^0-9]', '', 'g') OR ${storedPhoneMatchSql('l.id', p)}`); } };
    addLeadPhone(phone); addLeadPhone(whatsapp);
    if (email) { leadParams.push(String(email).toLowerCase()); leadMatches.push(`lower(coalesce(l.email, '')) = $${leadParams.length}`); }
    if (fullName && !hasStrongIdentity) { leadParams.push(String(fullName).trim().toLowerCase()); leadMatches.push(`lower(trim(coalesce(l.full_name, ''))) = $${leadParams.length}`); }
    if (externalLeadId) { leadParams.push(String(externalLeadId)); leadMatches.push(`coalesce(l.external_lead_id, l.metadata->>'external_lead_id', l.metadata->>'meta_lead_id') = $${leadParams.length}`); }
    if (formId) { leadParams.push(String(formId)); leadMatches.push(`l.metadata->>'form_id' = $${leadParams.length}`); }
    if (!leadMatches.length) return null;
    const leadRows = await sql.query(`${leadSelect} WHERE ${leadConditions.join(' AND ')} AND (${leadMatches.join(' OR ')}) ORDER BY l.created_at DESC LIMIT 1`, leadParams);
    return leadRows[0] ? { type: 'lead', customer: leadRows[0].linked_customer_id ? await getCustomer(workspace, leadRows[0].linked_customer_id) : null, lead: leadRecord(leadRows[0]) } : null;
  }

  async function getLead(workspace, identifier) { const id = await resolveLeadId(workspace, identifier); if (!id) return null; const leadSelect = leadSelectFor({ includeTasks: await hasTaskEvidenceSchema() }); const rows = await sql.query(`${leadSelect} WHERE l.id = $1 LIMIT 1`, [id]); return rows[0] ? (await enrichLeadSocietySources(workspace, rows))[0] : null; }

  async function listLeadActivities(workspace, identifier) { const id = await resolveLeadId(workspace, identifier); if (!id) return []; return sql.query(`SELECT a.id, a.activity_type, a.description, a.metadata, u.full_name AS user_name, u.legacy_id AS user_id, a.created_at FROM crm.lead_activities a LEFT JOIN crm.users u ON u.id = a.actor_user_id WHERE a.lead_id = $1 ORDER BY a.created_at DESC`, [id]); }

  async function lockCurrentAssignment(tx, workspace, leadId, actorId) {
    const owner = (await tx.query(`SELECT assigned_agent_id FROM crm.leads
      WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`, [workspace,leadId]))[0];
    if (!owner || !actorId || String(owner.assigned_agent_id || '') !== String(actorId)) return null;
    // Always choose the latest epoch before filtering by owner, acknowledgement,
    // or first_action_at. Otherwise returning owners can stamp older epochs.
    const latest = (await tx.query(`SELECT id,to_agent_id,event_type,acknowledged_at,requires_action,first_action_at,created_at
      FROM crm.lead_assignment_history WHERE lead_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE`, [leadId]))[0];
    return latest && String(latest.to_agent_id || '') === String(actorId) ? latest : null;
  }

  async function acknowledgeCurrentAssignment(tx, workspace, leadId, actorId, assignment) {
    if (!assignment || assignment.event_type !== 'reassigned' || assignment.acknowledged_at) return false;
    const rows = await tx.query(`UPDATE crm.lead_assignment_history SET acknowledged_at=clock_timestamp()
      WHERE id=$1 AND to_agent_id=$2 AND event_type='reassigned' AND acknowledged_at IS NULL RETURNING id`, [assignment.id,actorId]);
    if (!rows[0]) return false;
    await tx.query(`INSERT INTO crm.audit_events (workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
      VALUES ($1,$2,'lead_reassignment_acknowledged','lead',$3,$4::jsonb)`,
    [workspace,actorId,leadId,JSON.stringify({assignment_history_id:assignment.id})]);
    return true;
  }

  async function acknowledgeLeadReassignment(workspace, identifier, actor) {
    const leadId = await resolveLeadId(workspace, identifier);
    const actorId = await resolveUserId(workspace, actor?.id);
    if (!leadId || !actorId) return false;
    return repositoryTransaction(async tx => {
      const assignment = await lockCurrentAssignment(tx,workspace,leadId,actorId);
      return acknowledgeCurrentAssignment(tx,workspace,leadId,actorId,assignment);
    });
  }

  // Only called after the server validates and persists a performed Task Centre
  // event in the same transaction. Generic activity/metadata is not accepted.
  async function recordAssignmentResponse(tx,workspace,leadId,actorId,activity,recent,trigger) {
    if (!leadId || !activity?.id || !activity.created_at
      || !classifyQualifyingResponse({type:recent.task_type,metadata:recent})) return false;
    const assignment = await lockCurrentAssignment(tx,workspace,leadId,actorId);
    if (!assignment || !assignment.requires_action || new Date(activity.created_at) < new Date(assignment.created_at)) return false;
    const marker = {assignment_history_id:assignment.id,activity_id:activity.id,trigger};
    await tx.query(`INSERT INTO crm.audit_events (workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
      VALUES ($1,$2,'lead_assignment_response_recorded','lead',$3,$4::jsonb)`,
    [workspace,actorId,leadId,JSON.stringify(marker)]);
    const first = await tx.query(`UPDATE crm.lead_assignment_history SET first_action_at=$3
      WHERE id=$1 AND to_agent_id=$2 AND requires_action=true AND first_action_at IS NULL RETURNING id`,
    [assignment.id,actorId,activity.created_at]);
    if (first[0]) await tx.query(`INSERT INTO crm.audit_events (workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
      VALUES ($1,$2,'lead_first_action_recorded','lead',$3,$4::jsonb)`,
    [workspace,actorId,leadId,JSON.stringify(marker)]);
    await acknowledgeCurrentAssignment(tx,workspace,leadId,actorId,assignment);
    return true;
  }

  // The original New/Contacted lifecycle clears its visual assignment marker
  // after a saved task (including a manager task or a scheduled next action).
  // Keep that contract independent of verified SLA evidence. Never derive an
  // assignment response from this legacy marker or acknowledge another owner.
  // Select the latest row before testing owner/marker so a returning agent
  // cannot accidentally stamp an older unresolved assignment.
  async function markLegacyTaskLifecycle(tx,workspace,leadId,actorId,trigger,expectedOwnerId) {
    if (!leadId || !actorId) return false;
    const owner=(await tx.query(`SELECT assigned_agent_id FROM crm.leads
      WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`,[workspace,leadId]))[0];
    if (!owner?.assigned_agent_id || (expectedOwnerId!==undefined && String(owner.assigned_agent_id)!==String(expectedOwnerId||''))) return false;
    const currentOwner=owner.assigned_agent_id;
    const assignment=(await tx.query(`SELECT id,to_agent_id,event_type,acknowledged_at,requires_action,first_action_at,created_at
      FROM crm.lead_assignment_history WHERE lead_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE`,[leadId]))[0];
    if (!assignment || String(assignment.to_agent_id||'')!==String(currentOwner)) return false;
    const marked=await tx.query(`UPDATE crm.lead_assignment_history SET first_action_at=clock_timestamp()
      WHERE id=$1 AND to_agent_id=$2 AND requires_action=true AND first_action_at IS NULL RETURNING id`,[assignment.id,currentOwner]);
    if(marked[0])await tx.query(`INSERT INTO crm.audit_events (workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
      VALUES ($1,$2,'lead_first_action_recorded','lead',$3,$4::jsonb)`,[workspace,actorId,leadId,JSON.stringify({assignment_history_id:assignment.id,trigger,classification:'legacy_lifecycle_only'})]);
    const acknowledged=String(actorId)===String(currentOwner) && await acknowledgeCurrentAssignment(tx,workspace,leadId,actorId,assignment);
    return Boolean(marked[0]||acknowledged);
  }

  async function insertAudit(workspace, actor, action, entityType, entityId, afterData = {}) { await sql.query('INSERT INTO crm.audit_events (workspace_id, actor_user_id, action, entity_type, entity_id, after_data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)', [workspace, await resolveUserId(workspace, actor?.id || actor), action, entityType, entityId || null, JSON.stringify(afterData)]); }
  async function enqueueOutbox(workspace, eventType, aggregateType, aggregateId, payload, idempotencyKey) { await sql.query(`INSERT INTO crm.outbox_events (workspace_id,event_type,aggregate_type,aggregate_id,payload,idempotency_key) VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (idempotency_key) DO NOTHING`, [workspace,eventType,aggregateType,aggregateId,JSON.stringify(payload||{}),idempotencyKey||`${eventType}:${aggregateId}:${Date.now()}`]); }

  async function syncLeadFollowUpTag(workspace, actor, lead) {
    try {
    if (!lead?.id || statusTags.isTerminal(lead.status, lead.tags)) return;
    const tags = normalizeTags(lead.tags).map(item => item.toLowerCase());
    const tagged = (tags.includes('follow-up') || tags.includes('follow-up needed'));
    const leadId = await resolveLeadId(workspace, lead.id);
    if (!leadId) return;
    const existing = await sql.query(`SELECT id, legacy_id, customer_id FROM crm.follow_ups WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL AND (status IN ('Pending','Overdue','Rescheduled','Missed') OR metadata->>'source'='follow-up-tag') ORDER BY CASE WHEN status IN ('Pending','Overdue','Rescheduled','Missed') THEN 0 ELSE 1 END, created_at ASC LIMIT 1`, [workspace, leadId]);
    if (!tagged) return;
      const customer = await convertLeadToCustomer(workspace, lead.id, actor);
      const customerId = await resolveCustomerId(workspace, customer?.id);
      if (existing[0]) {
        if (!existing[0].customer_id && customerId) await sql.query('UPDATE crm.follow_ups SET customer_id=$1, updated_at=now() WHERE id=$2', [customerId, existing[0].id]);
        return;
      }
      const assignedAgentId = await resolveUserId(workspace, lead.assigned_agent_id || actor?.id);
      if (!assignedAgentId) return;
    const scheduled = timestampValue(lead.next_follow_up_at);
    const parts = scheduled ? localDateParts(scheduled) : localDateParts(new Date(Date.now() + 86400000));
    await createFollowUp(workspace, actor, {
      id: `followup_tag_${lead.id}`,
      lead_id: lead.id,
        customer_id: customerId,
      assigned_agent_id: lead.assigned_agent_id || actor.id,
      follow_up_type: 'General Follow-up',
      due_date: parts.date,
      due_time: parts.time || '10:00',
      priority: lead.priority || 'Medium',
      notes: 'Created automatically from the Follow-up status tag.',
      source: 'follow-up-tag'
    });
    } catch (error) {
      console.warn('Unable to sync Follow-up Needed tag:', error.message);
    }
  }

  async function createLead({ workspaceId: workspace, actor, lead }) {
    lead = withContactGeo({ ...lead, ...(lead.tags !== undefined ? { tags: stripNewTags(lead.tags) } : {}) });
    if (!statusTags.isValid(lead.status || 'New')) throw new Error('Invalid lead status.');
    await listLeadConfiguration(workspace, 'lead-statuses');
    const legacyId = lead.legacy_id || `lead_${crypto.randomUUID()}`; const actorId = await resolveUserId(workspace, actor.id); const agentId = await resolveUserId(workspace, lead.assigned_agent_id); const teamId = await resolveTeamId(workspace, lead.assigned_team_id || actor.team_id); const receivedAt = leadReceivedAt(lead);
    const configuration = await ensureWebhookLeadConfiguration(workspace, lead.status || 'New', lead.lead_source || 'Manual Entry');
    const statusRows = configuration.statusRows; const sourceRows = configuration.sourceRows;
    const leadId = await repositoryTransaction(async tx => {
      const rows = await tx.query(`INSERT INTO crm.leads (workspace_id, legacy_id, full_name, email, phone, whatsapp_number, city, area, interested_in, property_type, budget, preferred_location, purpose, buying_timeline, financing_required, status_id, source_id, priority, assigned_agent_id, assigned_team_id, created_by, external_source, external_lead_id, idempotency_key, received_at, metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::timestamptz,$26::jsonb) RETURNING id`, [workspace, legacyId, lead.full_name, lead.email || null, lead.phone || null, lead.whatsapp_number || null, lead.city || null, lead.area || null, lead.interested_in || null, lead.property_type || null, lead.budget || null, lead.preferred_location || null, lead.purpose || null, lead.buying_timeline || null, Boolean(lead.financing_required), statusRows[0]?.id || null, sourceRows[0]?.id || null, lead.priority || 'Medium', agentId, teamId, actorId, lead.external_source || null, lead.external_lead_id || null, lead.idempotency_key || legacyId, receivedAt, JSON.stringify(lead)]);
      const leadId = rows[0].id;
      if (agentId) await insertAssignmentEpoch(tx,workspace,{leadId,agentId,teamId,actorId,eventType:'initial_assignment',source:String(lead.external_source || '').toLowerCase()==='meta' ? 'meta_intake' : 'manual'});
      if (lead.next_follow_up_at) await tx.query('UPDATE crm.leads SET next_follow_up_at=$1 WHERE id=$2',[timestampValue(lead.next_follow_up_at),leadId]);
      return leadId;
    });
     await insertAudit(workspace, actor, 'lead_created', 'lead', leadId, { legacy_id: legacyId, full_name: lead.full_name }); await enqueueOutbox(workspace,'lead_created','lead',leadId,{legacy_id:legacyId},`lead_created:${legacyId}`); const created = await getLead(workspace, legacyId);
     // New leads become customer profiles immediately unless the intake status/tag
     // explicitly closes the opportunity. Keep this server-side so imports and
     // non-browser clients follow the same rule as the lead form.
     if (await hasValidCustomerTag(workspace, created.tags) && !statusTags.isTerminal(created.status, created.tags) && created.assigned_agent_id) await convertLeadToCustomer(workspace, legacyId, actor);
     await syncLeadFollowUpTag(workspace, actor, await getLead(workspace, legacyId)); return getLead(workspace, legacyId);
  }

  function closureRequested(patch) {
    return patch.status || patch.customer_status || statusTags.closingStatusFromTags(patch.tags);
  }
  async function transitionOpportunity(workspace, identifier, actor, status, reason, details = {}, origin = 'lead') {
    const current = await getLead(workspace,identifier);
    if (!current || !canViewOwnedRecord(actor,current)) throw new Error('Opportunity is outside your ownership scope.');
    if (statusTags.normalize(status) === 'New' && !current.is_new) throw new Error('New is a system-managed status; choose Contacted or another active status.');
    if (details.tags !== undefined) details = { ...details, tags: stripNewTags(details.tags) };
    const transitioned = await sql.query('SELECT crm.transition_opportunity($1,$2,$3,$4,$5,$6::jsonb,$7)',[workspace,await resolveLeadId(workspace,identifier),await resolveUserId(workspace,actor.id),status,reason || '',JSON.stringify(details),origin]);
    const result = await getLead(workspace,identifier);
    if (transitioned[0]?.transition_opportunity === true && result?.status === 'Not Interested') await createOpportunityNotInterestedNotifications(workspace, await resolveLeadId(workspace, identifier), result, actor);
    return result;
  }

  async function transitionOpportunityWithContact(workspace, identifier, actor, status, reason, details, origin, contactPatch) {
    const current = await getLead(workspace, identifier);
    if (!current || !canViewOwnedRecord(actor, current)) throw new Error('Opportunity is outside your ownership scope.');
    if (statusTags.normalize(status) === 'New' && !current.is_new) throw new Error('New is a system-managed status; choose Contacted or another active status.');
    if (details.tags !== undefined) details = { ...details, tags: stripNewTags(details.tags) };
    const leadId = await resolveLeadId(workspace, identifier);
    const actorId = await resolveUserId(workspace, actor.id);
    const normalizedDetails = { ...details, ...contactPatch.columns };
    const transitioned = await repositoryTransaction(async tx => {
      const rows = await tx.query('SELECT crm.transition_opportunity($1,$2,$3,$4,$5,$6::jsonb,$7)', [workspace, leadId, actorId, status, reason || '', JSON.stringify(normalizedDetails), origin]);
      const phone = Object.prototype.hasOwnProperty.call(contactPatch.columns, 'phone') ? contactPatch.columns.phone : current.phone ?? null;
      const whatsapp = Object.prototype.hasOwnProperty.call(contactPatch.columns, 'whatsapp_number') ? contactPatch.columns.whatsapp_number : current.whatsapp_number ?? null;
      const city = Object.prototype.hasOwnProperty.call(contactPatch.columns, 'city') ? contactPatch.columns.city : current.city ?? null;
      const metadata = JSON.stringify(contactPatch.metadata);
      await tx.query('UPDATE crm.leads SET phone=$1,whatsapp_number=$2,city=$3,metadata=metadata || $4::jsonb,updated_at=now() WHERE workspace_id=$5 AND id=$6 AND deleted_at IS NULL', [phone, whatsapp, city, metadata, workspace, leadId]);
      await tx.query('UPDATE crm.customers SET phone=$1,whatsapp_number=$2,metadata=metadata || $3::jsonb,updated_at=now() WHERE workspace_id=$4 AND lead_id=$5 AND deleted_at IS NULL', [phone, whatsapp, metadata, workspace, leadId]);
      return Boolean(rows[0]?.transition_opportunity);
    });
    const result = await getLead(workspace, identifier);
    if (transitioned && result?.status === 'Not Interested') await createOpportunityNotInterestedNotifications(workspace, leadId, result, actor);
    return result;
  }


  // Legacy workflow may transition New to Contacted for task/note/follow-up.
  // This status behavior is separate from verified assignment response evidence.
  async function markOpportunityWorked(workspace, identifier, actor, trigger = 'activity', { transitionStatus = true } = {}) {
    const current = await getLead(workspace, identifier);
    if (!current || !canViewOwnedRecord(actor, current)) return current;
    const leadId = await resolveLeadId(workspace, current.id);
    if (!leadId) return current;
    const actorId = await resolveUserId(workspace, actor?.id);
    const expectedOwnerId = await resolveUserId(workspace, current.assigned_agent_id);
    await repositoryTransaction(async tx => {
      // Re-read actual stored status/tags under lock, not the derived read
      // projection (the just-inserted task may already make it Contacted).
      const [raw] = await tx.query(`SELECT l.metadata,ls.name AS status FROM crm.leads l
        LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id
        WHERE l.workspace_id=$1 AND l.id=$2 AND l.deleted_at IS NULL FOR UPDATE OF l`, [workspace, leadId]);
      if (!raw) return;
      const rawTags = normalizeTags(valueObject(raw.metadata).tags);
      const shouldTransition = transitionStatus && statusTags.normalize(raw.status) === 'New'
        && !statusTags.isTerminal(raw.status, rawTags) && ['New','Contacted'].includes(current.status);
      const nextTags = normalizeTags(stripNewTags(rawTags));
      if (shouldTransition && !nextTags.some(tag => String(tag).toLowerCase() === 'contacted')) nextTags.push('Contacted');
      const statusRows = shouldTransition
        ? await tx.query('SELECT id FROM crm.lead_statuses WHERE workspace_id=$1 AND name=$2 LIMIT 1', [workspace, 'Contacted']) : [];
      const transitionId = statusRows[0]?.id || null;
      if (transitionId || JSON.stringify(rawTags) !== JSON.stringify(nextTags)) await tx.query(`UPDATE crm.leads SET
        status_id=coalesce($1::uuid,status_id),metadata=jsonb_set(coalesce(metadata,'{}'::jsonb),'{tags}',$2::jsonb,true),updated_at=now()
        WHERE workspace_id=$3 AND id=$4 AND deleted_at IS NULL`, [transitionId, JSON.stringify(nextTags), workspace, leadId]);
      const related = await tx.query('SELECT id,customer_status,metadata FROM crm.customers WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL FOR UPDATE', [workspace, leadId]);
      for (const client of related) {
        const rawClientTags = normalizeTags(valueObject(client.metadata).tags);
        const clientTags = normalizeTags(stripNewTags(rawClientTags));
        const clientTransition = Boolean(transitionId) && statusTags.normalize(client.customer_status) === 'New' && !statusTags.isTerminal(client.customer_status, rawClientTags);
        if (clientTransition && !clientTags.some(tag => String(tag).toLowerCase() === 'contacted')) clientTags.push('Contacted');
        if (clientTransition || JSON.stringify(rawClientTags) !== JSON.stringify(clientTags)) await tx.query(`UPDATE crm.customers SET
          customer_status=coalesce($1::text,customer_status),metadata=jsonb_set(coalesce(metadata,'{}'::jsonb),'{tags}',$2::jsonb,true),updated_at=now()
          WHERE workspace_id=$3 AND id=$4 AND deleted_at IS NULL`, [clientTransition ? 'Contacted' : null, JSON.stringify(clientTags), workspace, client.id]);
      }
      // This legacy UI marker is not response evidence and must stay bound to the current owner.
      if (actorId && expectedOwnerId) await markLegacyTaskLifecycle(tx, workspace, leadId, actorId, trigger, expectedOwnerId);
    });
    return getLead(workspace, current.id);
  }

  async function updateLead(workspace, identifier, actor, patch) {
    if (patch.tags !== undefined) patch = { ...patch, tags: stripNewTags(patch.tags) };
    const before = await getLead(workspace,identifier);
    if (closureRequested(patch) || patch.status !== undefined) {
      // Persist form edits and the lifecycle command together.
      const transitionContact = contactFieldsForPatch(patch, before || {});
      const targetStatus = closureRequested(patch) || patch.status;
      const result = transitionContact
        ? await transitionOpportunityWithContact(workspace, identifier, actor, targetStatus, patch.closure_reason, patch, 'lead', transitionContact)
        : await transitionOpportunity(workspace,identifier,actor,targetStatus,patch.closure_reason,patch);
      if (!before.lifecycle_version && !['Not Interested'].includes(result.status) && (patch.tags !== undefined || patch.next_follow_up_at !== undefined)) await syncLeadFollowUpTag(workspace,actor,result);
      await ensureTaggedLeadCustomer(workspace, identifier, actor, patch.tags !== undefined ? patch : null, result);
      
      return getLead(workspace, identifier);
    }
    const id = await resolveLeadId(workspace, identifier); if (!id) return null; const current = await getLead(workspace, identifier); const fields = []; const params = []; const assign = (column, value) => { params.push(value); fields.push(`${column} = $${params.length}`); };
    const contactPatch = contactFieldsForPatch(patch, current);
    for (const column of ['full_name', 'email', 'area', 'interested_in', 'property_type', 'budget', 'preferred_location', 'purpose', 'buying_timeline', 'priority']) if (patch[column] !== undefined) assign(column, patch[column]);
    if (contactPatch) for (const [column, value] of Object.entries(contactPatch.columns)) assign(column, value);
    if (patch.financing_required !== undefined) assign('financing_required', Boolean(patch.financing_required));
    if (patch.status !== undefined) { const rows = await sql.query('SELECT id FROM crm.lead_statuses WHERE workspace_id = $1 AND name = $2 LIMIT 1', [workspace, patch.status]); assign('status_id', rows[0]?.id || null); }
    if (patch.lead_source !== undefined) { const configuration = await ensureWebhookLeadConfiguration(workspace, current.status || 'New', patch.lead_source); assign('source_id', configuration.sourceRows[0]?.id || null); }
    if (patch.next_follow_up_at !== undefined) assign('next_follow_up_at', timestampValue(patch.next_follow_up_at));
    const metadataPatch = { ...(contactPatch?.metadata || {}) };
    if (patch.tags !== undefined) metadataPatch.tags = normalizeTags(patch.tags);
    if (Object.keys(metadataPatch).length) { params.push(JSON.stringify(metadataPatch)); fields.push(`metadata=metadata || $${params.length}::jsonb`); }
    if (fields.length || patch.tags !== undefined || contactPatch) await repositoryTransaction(async tx => {
      if (fields.length) { params.push(id); await tx.query(`UPDATE crm.leads SET ${fields.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params); }
      if (patch.tags !== undefined) await tx.query("UPDATE crm.customers SET metadata=jsonb_set(metadata,'{tags}',$3::jsonb,true),updated_at=now() WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL",[workspace,id,JSON.stringify(normalizeTags(patch.tags))]);
      if (contactPatch) await tx.query(`UPDATE crm.customers SET phone=$1,whatsapp_number=$2,metadata=metadata || $3::jsonb,updated_at=now() WHERE workspace_id=$4 AND lead_id=$5 AND deleted_at IS NULL`, [Object.prototype.hasOwnProperty.call(contactPatch.columns, 'phone') ? contactPatch.columns.phone : current.phone ?? null, Object.prototype.hasOwnProperty.call(contactPatch.columns, 'whatsapp_number') ? contactPatch.columns.whatsapp_number : current.whatsapp_number ?? null, JSON.stringify(contactPatch.metadata), workspace, id]);
    });
    await pipeline.recordActivity(workspace, actor, { leadId: id, type: patch.tags !== undefined ? 'Tags updated' : 'Lead updated', description: patch.tags !== undefined ? `Tags: ${normalizeTags(patch.tags).join(', ') || 'None'}` : 'Lead details updated.' }); await insertAudit(workspace, actor, 'lead_updated', 'lead', id, patch); await enqueueOutbox(workspace,'lead_updated','lead',id,patch);
    const updated = await getLead(workspace, identifier); if (patch.tags !== undefined) await ensureTaggedLeadCustomer(workspace, identifier, actor, patch, updated); if (patch.tags !== undefined || patch.next_follow_up_at !== undefined) await syncLeadFollowUpTag(workspace, actor, await getLead(workspace, identifier)); return getLead(workspace, identifier);
  }

  async function deleteLead(workspace, identifier, actor) {
    const id = await resolveLeadId(workspace, identifier);
    if (!id) return null;
    const rows = await sql.query('UPDATE crm.leads SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id, legacy_id', [id]);
    if (!rows[0]) return null;
    await insertAudit(workspace, actor, 'lead_deleted', 'lead', id, { legacy_id: rows[0].legacy_id });
    await enqueueOutbox(workspace, 'lead_deleted', 'lead', id, { legacy_id: rows[0].legacy_id });
    return { id: rows[0].legacy_id || rows[0].id };
  }

  // Only remove untouched, unassigned CRM-only intake records. Meta-origin
  // Leads are always protected, even when they have no notes yet. The target
  // cleanup intentionally returns an exact candidate set so the caller cannot
  // accidentally archive every eligible row when only part of the excess must
  // be removed.
  async function unusedLeadCandidates(workspace) {
    const leadSelect = leadSelectFor({ includeTasks: await hasTaskEvidenceSchema() });
    return sql.query(`${leadSelect} WHERE l.workspace_id=$1 AND l.deleted_at IS NULL
      AND l.assigned_agent_id IS NULL
      AND coalesce(ls.name, 'New') = 'New'
      AND NOT EXISTS (
        SELECT 1 FROM crm.customers c
        WHERE c.workspace_id=l.workspace_id AND c.lead_id=l.id AND c.deleted_at IS NULL
      )
      AND NOT EXISTS (SELECT 1 FROM crm.lead_activities a WHERE a.lead_id=l.id)
      AND NOT EXISTS (
        SELECT 1 FROM crm.follow_ups f
        WHERE f.workspace_id=l.workspace_id AND f.lead_id=l.id AND f.deleted_at IS NULL
      )
      AND NOT (
        lower(coalesce(nullif(l.external_source, ''), l.metadata->>'external_source', '')) IN ('meta','facebook','instagram')
        OR lower(coalesce(src.name, '')) LIKE '%meta%'
        OR coalesce(jsonb_typeof(l.metadata->'meta_attribution')='object', false)
        OR coalesce(l.metadata ? 'form_id', false)
        OR coalesce(l.metadata ? 'form_name', false)
        OR coalesce(l.metadata ? 'external_lead_id', false)
        OR coalesce(l.metadata ? 'meta_lead_id', false)
      )
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(l.metadata->'tags')='array' THEN l.metadata->'tags' ELSE '[]'::jsonb END) AS tag(value)
        WHERE lower(tag.value) LIKE '%meta%'
          OR lower(tag.value) LIKE '%facebook%'
          OR lower(tag.value) LIKE '%instagram%'
      )
      AND EXISTS (
        SELECT 1
        FROM crm.leads duplicate
        WHERE duplicate.workspace_id=l.workspace_id
          AND duplicate.deleted_at IS NULL
          AND duplicate.id <> l.id
          AND (
            (
              nullif(btrim(l.external_lead_id), '') IS NOT NULL
              AND nullif(btrim(duplicate.external_lead_id), '') IS NOT NULL
              AND btrim(l.external_lead_id)=btrim(duplicate.external_lead_id)
            )
            OR (
              nullif(btrim(l.idempotency_key), '') IS NOT NULL
              AND nullif(btrim(duplicate.idempotency_key), '') IS NOT NULL
              AND btrim(l.idempotency_key)=btrim(duplicate.idempotency_key)
            )
            OR (
              nullif(lower(btrim(l.email)), '') IS NOT NULL
              AND nullif(lower(btrim(duplicate.email)), '') IS NOT NULL
              AND lower(btrim(l.email))=lower(btrim(duplicate.email))
            )
            OR (
              nullif(crm.normalize_phone_for_match(coalesce(l.phone, '')), '') IS NOT NULL
              AND nullif(crm.normalize_phone_for_match(coalesce(duplicate.phone, '')), '') IS NOT NULL
              AND (
                crm.normalize_phone_for_match(coalesce(l.phone, ''))=crm.normalize_phone_for_match(coalesce(duplicate.phone, ''))
                OR crm.normalize_phone_for_match(coalesce(l.phone, ''))=crm.normalize_phone_for_match(coalesce(duplicate.whatsapp_number, ''))
                OR crm.normalize_phone_for_match(coalesce(l.whatsapp_number, ''))=crm.normalize_phone_for_match(coalesce(duplicate.phone, ''))
                OR crm.normalize_phone_for_match(coalesce(l.whatsapp_number, ''))=crm.normalize_phone_for_match(coalesce(duplicate.whatsapp_number, ''))
              )
              AND (
                lower(btrim(coalesce(l.full_name, '')))=lower(btrim(coalesce(duplicate.full_name, '')))
                OR (
                  nullif(lower(btrim(l.email)), '') IS NOT NULL
                  AND nullif(lower(btrim(duplicate.email)), '') IS NOT NULL
                  AND lower(btrim(l.email))=lower(btrim(duplicate.email))
                )
              )
            )
            OR (
              EXISTS (
                SELECT 1
                FROM crm.lead_phone_numbers current_phone
                JOIN crm.lead_phone_numbers duplicate_phone
                  ON duplicate_phone.lead_id=duplicate.id
                 AND duplicate_phone.deleted_at IS NULL
                 AND nullif(crm.normalize_phone_for_match(coalesce(duplicate_phone.normalized_e164, duplicate_phone.raw_number)), '')
                     = nullif(crm.normalize_phone_for_match(coalesce(current_phone.normalized_e164, current_phone.raw_number)), '')
                WHERE current_phone.lead_id=l.id
                  AND current_phone.deleted_at IS NULL
              )
              AND (
                lower(btrim(coalesce(l.full_name, '')))=lower(btrim(coalesce(duplicate.full_name, '')))
                OR (
                  nullif(lower(btrim(l.email)), '') IS NOT NULL
                  AND nullif(lower(btrim(duplicate.email)), '') IS NOT NULL
                  AND lower(btrim(l.email))=lower(btrim(duplicate.email))
                )
              )
            )
          )
          AND (
            duplicate.created_at < l.created_at
            OR (duplicate.created_at=l.created_at AND duplicate.id < l.id)
          )
      )
      ORDER BY l.created_at ASC, l.id ASC`, [workspace]);
  }

  async function cleanupUnusedLeads(workspace, actor, { dryRun = false, targetCount = 912, candidateIds = [], expectedActiveCount = null } = {}) {
    const target = Number(targetCount);
    if (!Number.isInteger(target) || target < 0) throw new Error('targetCount must be a non-negative integer.');
    const countRows = await sql.query('SELECT count(*)::int AS total FROM crm.leads WHERE workspace_id=$1 AND deleted_at IS NULL', [workspace]);
    const activeCount = Number(countRows[0]?.total || 0);
    const excess = Math.max(activeCount - target, 0);
    const rows = await unusedLeadCandidates(workspace);
    const candidates = rows.map(row => {
      const lead = leadRecord(row);
      return { id: lead.id, full_name: lead.full_name, phone: lead.phone, email: lead.email, lead_source: lead.lead_source, created_at: lead.created_at };
    });
    const selected = candidates.slice(0, excess);
    const baseResult = {
      activeCount,
      targetCount: target,
      excess,
      candidateCount: candidates.length,
      eligibleCount: candidates.length,
      selectedCount: selected.length,
      selectedCandidateIds: selected.map(candidate => candidate.id),
      canReachTarget: activeCount <= target || candidates.length >= excess,
      candidates: selected.slice(0, 25),
      dryRun: Boolean(dryRun)
    };
    if (dryRun) return { ...baseResult, deletedCount: 0, skippedCount: 0 };
    if (expectedActiveCount !== null && Number(expectedActiveCount) !== activeCount) {
      return { ...baseResult, stale: true, previewRequired: true, staleReason: 'The active Lead count changed after the preview.', deletedCount: 0, skippedCount: 0 };
    }
    const requestedIds = [...new Set((Array.isArray(candidateIds) ? candidateIds : []).map(value => String(value || '').trim()).filter(Boolean))];
    if (requestedIds.length !== excess || !baseResult.canReachTarget) {
      return { ...baseResult, stale: true, previewRequired: true, staleReason: 'A fresh exact cleanup preview is required before archiving Leads.', deletedCount: 0, skippedCount: 0 };
    }
    const currentCandidateIds = new Set(candidates.map(candidate => String(candidate.id)));
    if (requestedIds.some(id => !currentCandidateIds.has(id))) {
      return { ...baseResult, stale: true, previewRequired: true, staleReason: 'One or more selected Leads are no longer eligible for cleanup.', deletedCount: 0, skippedCount: 0 };
    }
    const deleted = [];
    for (const candidateId of requestedIds) {
      const candidate = candidates.find(item => String(item.id) === candidateId);
      const id = await resolveLeadId(workspace, candidate.id);
      if (!id) continue;
      const removed = await sql.query(`UPDATE crm.leads l SET deleted_at=now(), updated_at=now()
        WHERE l.id=$1 AND l.workspace_id=$2 AND l.deleted_at IS NULL
          AND l.assigned_agent_id IS NULL AND coalesce((SELECT name FROM crm.lead_statuses WHERE id=l.status_id), 'New')='New'
          AND NOT EXISTS (SELECT 1 FROM crm.customers c WHERE c.workspace_id=l.workspace_id AND c.lead_id=l.id AND c.deleted_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM crm.lead_activities a WHERE a.lead_id=l.id)
          AND NOT EXISTS (SELECT 1 FROM crm.follow_ups f WHERE f.workspace_id=l.workspace_id AND f.lead_id=l.id AND f.deleted_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM crm.lead_sources protected_source WHERE protected_source.id=l.source_id AND lower(coalesce(protected_source.name, '')) LIKE '%meta%')
          AND NOT (
            lower(coalesce(nullif(l.external_source, ''), l.metadata->>'external_source', '')) IN ('meta','facebook','instagram')
            OR coalesce(jsonb_typeof(l.metadata->'meta_attribution')='object', false)
            OR coalesce(l.metadata ? 'form_id', false)
            OR coalesce(l.metadata ? 'form_name', false)
            OR coalesce(l.metadata ? 'external_lead_id', false)
            OR coalesce(l.metadata ? 'meta_lead_id', false)
          )
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(l.metadata->'tags')='array' THEN l.metadata->'tags' ELSE '[]'::jsonb END) AS tag(value) WHERE lower(tag.value) LIKE '%meta%' OR lower(tag.value) LIKE '%facebook%' OR lower(tag.value) LIKE '%instagram%')
        RETURNING l.id, l.legacy_id`, [id, workspace]);
      if (!removed[0]) continue;
      await insertAudit(workspace, actor, 'lead_deleted', 'lead', id, { legacy_id: removed[0].legacy_id, reason: 'Verified duplicate non-Meta Lead cleanup' });
      await enqueueOutbox(workspace, 'lead_deleted', 'lead', id, { legacy_id: removed[0].legacy_id, reason: 'Verified duplicate non-Meta Lead cleanup' });
      deleted.push(candidate);
    }
    const remainingRows = await sql.query('SELECT count(*)::int AS total FROM crm.leads WHERE workspace_id=$1 AND deleted_at IS NULL', [workspace]);
    const finalActiveCount = Number(remainingRows[0]?.total || 0);
    return { ...baseResult, finalActiveCount, deletedCount: deleted.length, deleted: deleted.slice(0, 25), skippedCount: requestedIds.length - deleted.length, targetReached: finalActiveCount === target, partial: deleted.length !== requestedIds.length, dryRun: false };
  }

  async function assignLead(workspace, identifier, actor, assignedAgent, reassignmentReason = '') {
    const lead = await getLead(workspace,identifier);
    const agent = await findUser(workspace,assignedAgent);
    if (!lead || !canViewOwnedRecord(actor,lead) || !['super_admin','sales_manager','project_manager'].includes(actor.role)
      || !agent || agent.status !== 'active' || !['sales_agent','sales_manager'].includes(agent.role)
       || (isSalesManagerScopeRole(actor.role) && agent.team_id !== actor.team_id)) return null;
    const id = await resolveLeadId(workspace,identifier);
    const agentId = await resolveUserId(workspace,assignedAgent);
    const teamId = await resolveTeamId(workspace,agent.team_id);
    const previousAgentId = await resolveUserId(workspace,lead.assigned_agent_id);
    const previousTeamId = await resolveTeamId(workspace,lead.assigned_team_id);
    const moved = await moveLeadAssignment(workspace,{leadId:id,observedAgentId:previousAgentId,observedTeamId:previousTeamId,agentId,teamId,followUpAgentId:agentId,actorId:await resolveUserId(workspace,actor.id),source:'manual',reason:String(reassignmentReason || '').trim().slice(0,500) || null});
    if (!moved) return null;
    const {eventType} = moved;
    await pipeline.recordActivity(workspace,actor,{leadId:id,type:'Lead assigned',description:`Assigned to ${agent.full_name}.`});
    await insertAudit(workspace,actor,'lead_assigned','lead',id,{assigned_agent_id:assignedAgent});
    await enqueueOutbox(workspace,'lead_assigned','lead',id,{assigned_agent_id:assignedAgent});
    const updated = await getLead(workspace,identifier);
    if (eventType === 'reassigned') await createLeadReassignmentNotification(workspace, id, updated, agentId, lead.assigned_agent, actor, reassignmentReason);
    await ensureTaggedLeadCustomer(workspace, identifier, actor, null, updated);
    await syncLeadFollowUpTag(workspace,actor,updated);
    return getLead(workspace, identifier);
  }

  async function bulkAssignLeads(workspace, identifiers, actor, { assignedAgent, assignedTeam, clearAgent = false, reassignmentReason = '' } = {}) {
    const requested = [...new Set((Array.isArray(identifiers) ? identifiers : []).map(value => String(value || '').trim()).filter(Boolean))];
    if (!requested.length || requested.length > 250) return null;
    if (!['super_admin', 'sales_manager', 'project_manager'].includes(actor?.role)) return null;

    const targetAgent = assignedAgent ? await findUser(workspace, assignedAgent) : null;
    if (assignedAgent && (!targetAgent || targetAgent.status !== 'active' || !['sales_agent', 'sales_manager'].includes(targetAgent.role))) return null;
    if (isSalesManagerScopeRole(actor.role) && targetAgent && targetAgent.team_id !== actor.team_id) return null;

    const targetTeamIdentifier = targetAgent?.team_id || assignedTeam || (isSalesManagerScopeRole(actor.role) ? actor.team_id : null);
    const targetTeam = targetTeamIdentifier ? await resolveTeamId(workspace, targetTeamIdentifier) : null;
    if (targetTeamIdentifier && !targetTeam) return null;
    if (isSalesManagerScopeRole(actor.role) && targetTeamIdentifier !== actor.team_id) return null;
    if (!targetAgent && !targetTeam && !clearAgent) return null;

    const leads = [];
    for (const identifier of requested) {
      const lead = await getLead(workspace, identifier);
      if (!lead || !canViewOwnedRecord(actor, lead)) return null;
      leads.push({ lead, id: await resolveLeadId(workspace, identifier) });
    }

    const assignedAgentId = targetAgent ? await resolveUserId(workspace, targetAgent.id) : null;
    const followUpAgentId = assignedAgentId || await resolveUserId(workspace, actor.id);
    for (const { lead, id } of leads) {
      const previousAgentId = await resolveUserId(workspace, lead.assigned_agent_id);
      const previousTeamId = await resolveTeamId(workspace, lead.assigned_team_id);
      const moved = await moveLeadAssignment(workspace,{leadId:id,observedAgentId:previousAgentId,observedTeamId:previousTeamId,agentId:assignedAgentId,teamId:targetTeam,followUpAgentId,actorId:await resolveUserId(workspace,actor.id),source:'manual',reason:String(reassignmentReason || '').trim().slice(0,500) || null});
      if (!moved) return null;
      const {eventType} = moved;
      await pipeline.recordActivity(workspace, actor, { leadId: id, type: 'Lead assigned', description: targetAgent ? `Assigned to ${targetAgent.full_name}.` : targetTeamIdentifier ? 'Assigned to a team queue.' : 'Agent assignment cleared.' });
      await insertAudit(workspace, actor, 'lead_bulk_assigned', 'lead', id, { assigned_agent_id: assignedAgent || null, assigned_team_id: targetTeamIdentifier || null, bulk_count: requested.length });
      await enqueueOutbox(workspace, 'lead_assigned', 'lead', id, { assigned_agent_id: assignedAgent || null, assigned_team_id: targetTeamIdentifier || null }, `lead_assigned:${id}:${assignedAgent || 'team'}:${targetTeamIdentifier || 'none'}`);
      if (eventType === 'reassigned') await createLeadReassignmentNotification(workspace, id, await getLead(workspace, lead.id), assignedAgentId, lead.assigned_agent, actor, reassignmentReason);
    }
    const updated = await Promise.all(leads.map(({ lead }) => getLead(workspace, lead.id)));
    if (targetAgent) {
      for (const lead of updated) {
        await ensureTaggedLeadCustomer(workspace, lead.id, actor, null, lead);
        await syncLeadFollowUpTag(workspace, actor, await getLead(workspace, lead.id));
      }
    }
    return Promise.all(leads.map(({ lead }) => getLead(workspace, lead.id)));
  }

  async function changeLeadStatus(workspace, identifier, actor, status, priority, reason) {
    if(!statusTags.isValid(status)) return null;
    const lead = await transitionOpportunity(workspace,identifier,actor,status,reason,{...(priority ? {priority} : {})});
    await ensureTaggedLeadCustomer(workspace, identifier, actor, null, lead);
    
    return getLead(workspace, identifier);
  }

  async function addLeadActivity(workspace, identifier, actor, activityType, description, metadata = {}) {
    const shouldMarkWorked = isWorkActivity({ activity_type: activityType, description, metadata });
    const id = await resolveLeadId(workspace, identifier); if (!id) return null;
    if (activityType === 'Note added') {
      const current=await getLead(workspace,identifier);
      const input=metadata.note_input || {};
      const closed=statusTags.isTerminal(current.status,current.tags);
      const requestedTerminal = terminalStatusFromTags(input.followup_tags ?? input.followup_tag);
      if(closed && !requestedTerminal && input.next_followup_days && input.next_followup_days !== 'none') throw new Error('Reactivate this opportunity before scheduling a follow-up.');
      const plan = notePlan(closed && !requestedTerminal ? {...input,next_followup_days:'none'} : input);
      assertManagerRemarksAccess(plan, actor);
      if (plan.terminal_status) {
        await transitionOpportunity(workspace,identifier,actor,plan.terminal_status,input.closure_reason || input.reason || 'Terminal outcome selected',{tags: plan.tags},'lead');
        const saved = await pipeline.saveNote(workspace,actor,{leadId:id,note:description,plan:{...plan,tag:undefined,tags:[],schedule:null}});
        
        if (shouldMarkWorked) await markOpportunityWorked(workspace, identifier, actor, 'lead_note_added'); return saved;
      }
      if (!closed && plan.contacted && plan.schedule) await convertLeadToCustomer(workspace,identifier,actor);
      const saved = await pipeline.saveNote(workspace,actor,{leadId:id,note:description,plan});
      
      if (shouldMarkWorked) await markOpportunityWorked(workspace, identifier, actor, 'lead_note_added'); return saved;
    }
    const activity = await pipeline.recordActivity(workspace,actor,{leadId:id,type:activityType,description,metadata});
    if (shouldMarkWorked) await markOpportunityWorked(workspace, identifier, actor, activityType || 'lead_activity'); return activity;
  }

  function persistedLeadProfile(lead) {
    const { is_new, ...profile } = lead;
    return { ...profile, tags: stripNewTags(profile.tags) };
  }

  async function convertLeadToCustomer(workspace, identifier, actor) {
    const lead = await getLead(workspace, identifier);
    if (!lead) return null;
    if (statusTags.isTerminal(lead.status, lead.tags)) throw new Error('Closed opportunities do not create customer profiles.');
    if (!lead.assigned_agent_id) throw new Error('Assign a sales agent before creating a customer profile.');
    const leadId = await resolveLeadId(workspace, identifier);
    const existing = await sql.query('SELECT id, legacy_id FROM crm.customers WHERE lead_id = $1 AND deleted_at IS NULL LIMIT 1', [leadId]);
    if (existing[0]) return getCustomer(workspace, existing[0].legacy_id || existing[0].id);
    const legacyId = `customer_${crypto.randomUUID()}`;
    const customerStatus = statusTags.isValid(lead.status) ? lead.status : 'New';
    const inserted = await sql.query(`INSERT INTO crm.customers (workspace_id, legacy_id, lead_id, full_name, email, phone, whatsapp_number, customer_status, assigned_agent_id, assigned_team_id, created_by, metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) ON CONFLICT (lead_id) DO NOTHING RETURNING id`, [workspace, legacyId, leadId, lead.full_name, lead.email || null, lead.phone || null, lead.whatsapp_number || null, customerStatus, await resolveUserId(workspace, lead.assigned_agent_id), await resolveTeamId(workspace, lead.assigned_team_id), await resolveUserId(workspace, actor.id), JSON.stringify(persistedLeadProfile(lead))]);
    if (!inserted[0]) {
      const concurrent = await sql.query('SELECT id, legacy_id FROM crm.customers WHERE lead_id = $1 AND deleted_at IS NULL LIMIT 1', [leadId]);
      return concurrent[0] ? getCustomer(workspace, concurrent[0].legacy_id || concurrent[0].id) : null;
    }
    const customerId = inserted[0].id;
    await insertAudit(workspace, actor, 'lead_converted', 'lead', leadId, { customer_legacy_id: legacyId });
    await enqueueOutbox(workspace, 'customer_created', 'customer', customerId, { legacy_id: legacyId, lead_id: identifier });
    
    return getCustomer(workspace, legacyId);
  }

  async function activeCustomerTagSet(workspace) {
    await listLeadConfiguration(workspace, 'lead-tags');
    const configured = await sql.query('SELECT name FROM crm.lead_tags WHERE workspace_id=$1 AND is_active=true', [workspace]);
    return new Set([...statusTags.tagValues, ...configured.map(item => item.name)].map(tag => String(tag || '').trim().toLowerCase()).filter(Boolean));
  }

  async function hasValidCustomerTag(workspace, tags, knownValid = null) {
    const selected = normalizeTags(stripNewTags(tags));
    if (!selected.length) return false;
    const valid = knownValid || await activeCustomerTagSet(workspace);
    return selected.some(tag => valid.has(String(tag).trim().toLowerCase()));
  }

  async function ensureTaggedLeadCustomer(workspace, identifier, actor, patch, lead) {
    const selected = normalizeTags(stripNewTags(patch?.tags !== undefined ? patch.tags : lead?.tags));
    if (!selected.length || !lead?.assigned_agent_id || statusTags.isTerminal(lead.status, selected)) return null;
    if (!await hasValidCustomerTag(workspace, selected)) return null;
    return convertLeadToCustomer(workspace, identifier, actor);
  }

  async function reconcileTaggedLeadCustomers(workspace, actor, options = {}) {
    if (options.mode === 'all') return reconcileLeadCustomers(workspace, actor, options);
    const validTags = await activeCustomerTagSet(workspace);
    const leadSelect = leadSelectFor({ includeTasks: await hasTaskEvidenceSchema() });
    const rows = await sql.query(`${leadSelect} WHERE l.workspace_id=$1 AND l.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM crm.customers c WHERE c.workspace_id=l.workspace_id AND c.lead_id=l.id AND c.deleted_at IS NULL)
      AND jsonb_array_length(CASE WHEN jsonb_typeof(coalesce(l.metadata->'tags','[]'::jsonb))='array' THEN coalesce(l.metadata->'tags','[]'::jsonb) ELSE '[]'::jsonb END)>0
      ORDER BY l.created_at ASC`, [workspace]);
    const result = { checked: 0, created: [], skipped: [], failed: [] };
    for (const row of rows) {
      const lead = leadRecord(row); result.checked += 1;
      const tags = Array.isArray(lead.tags) ? lead.tags : [];
      if (!await hasValidCustomerTag(workspace, tags, validTags) || statusTags.isTerminal(lead.status, tags)) {
        result.skipped.push({ leadId: lead.id, reason: statusTags.isTerminal(lead.status, tags) ? 'Terminal lead' : 'No valid CRM tag' });
        continue;
      }
      if (!lead.assigned_agent_id) { result.skipped.push({ leadId: lead.id, reason: 'No assigned sales agent' }); continue; }
      try {
        const customer = await convertLeadToCustomer(workspace, lead.id, actor);
        if (customer?.id) result.created.push({ leadId: lead.id, customerId: customer.id, assignedAgent: customer.assigned_agent || 'Unassigned' });
        else result.skipped.push({ leadId: lead.id, reason: 'Customer already existed or could not be created' });
      } catch (error) {
        result.failed.push({ leadId: lead.id, reason: error.message || 'Customer conversion failed' });
      }
    }
    return { ...result, createdCount: result.created.length, skippedCount: result.skipped.length, failedCount: result.failed.length };
  }

  // Reconcile the active operational pipeline without deleting or replacing
  // Lead records. Existing ownership is preserved; only unassigned eligible
  // Leads are distributed round-robin across the explicitly selected Sales
  // Agents when a selection is supplied.
  async function reconcileLeadCustomers(workspace, actor, { dryRun = false, agentIdentifiers = null } = {}) {
    const requestedAgents = Array.isArray(agentIdentifiers)
      ? [...new Set(agentIdentifiers.map(value => String(value || '').trim().toLowerCase()).filter(Boolean))]
      : [];
    const agents = await sql.query(`SELECT u.id, u.legacy_id, u.full_name, u.team_id,
        t.legacy_id AS team_legacy_id, u.email
      FROM crm.users u
      LEFT JOIN crm.teams t ON t.id=u.team_id
      WHERE u.workspace_id=$1 AND u.role_key='sales_agent'
        AND u.status='active' AND u.deleted_at IS NULL
      ORDER BY lower(u.full_name), u.id`, [workspace]);
    const agentMatches = value => agents.find(agent => [agent.legacy_id, agent.email, agent.id].some(candidate => String(candidate || '').toLowerCase() === value));
    const selectedAgents = requestedAgents.length ? requestedAgents.map(agentMatches).filter(Boolean) : agents;
    const missingAgents = requestedAgents.filter(value => !agentMatches(value));
    const leads = await sql.query(`SELECT l.id, coalesce(l.legacy_id,l.id::text) AS legacy_id,
        l.assigned_agent_id, l.assigned_team_id, ls.name AS status,
        CASE WHEN jsonb_typeof(l.metadata->'tags')='array' THEN l.metadata->'tags' ELSE '[]'::jsonb END AS tags,
        customer.id AS customer_id,
        customer.assigned_agent_id AS customer_assigned_agent_id,
        customer.assigned_team_id AS customer_assigned_team_id
      FROM crm.leads l
      LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id
      LEFT JOIN LATERAL (
        SELECT c.id, c.assigned_agent_id, c.assigned_team_id
        FROM crm.customers c
        WHERE c.workspace_id=l.workspace_id AND c.lead_id=l.id AND c.deleted_at IS NULL
        ORDER BY c.created_at ASC, c.id ASC
        LIMIT 1
      ) customer ON true
      WHERE l.workspace_id=$1 AND l.deleted_at IS NULL
      ORDER BY l.created_at ASC, l.id ASC`, [workspace]);
    const result = { checked: leads.length, eligible: 0, wouldAssign: [], wouldAlign: [], assigned: [], aligned: [], created: [], matched: [], skipped: [], failed: [], missingAgents, agents: selectedAgents.map(agent => ({ id: agent.legacy_id || agent.id, email: agent.email, name: agent.full_name, assigned: 0 })) };
    if (missingAgents.length) {
      result.skipped = leads.map(row => ({ leadId: row.legacy_id, reason: 'One or more requested Sales Agents are missing or inactive' }));
      return { ...result, createdCount: 0, skippedCount: result.skipped.length, failedCount: 0, dryRun: Boolean(dryRun) };
    }
    if (!selectedAgents.length) {
      result.skipped = leads.map(row => ({ leadId: row.legacy_id, reason: 'No active sales agent available' }));
      return { ...result, createdCount: 0, skippedCount: result.skipped.length, failedCount: 0, dryRun: Boolean(dryRun) };
    }
    let nextAgent = 0;
    for (const row of leads) {
      const tags = jsonArray(row.tags) || [];
      if (statusTags.isTerminal(row.status, tags)) {
        result.skipped.push({ leadId: row.legacy_id, reason: 'Terminal Lead status' });
        continue;
      }
      const needsCustomer = !row.customer_id;
      const needsAssignment = !row.assigned_agent_id;
      const needsAlignment = Boolean(row.customer_id) && (String(row.customer_assigned_agent_id || '') !== String(row.assigned_agent_id || '') || String(row.customer_assigned_team_id || '') !== String(row.assigned_team_id || ''));
      if (!needsCustomer && !needsAssignment && !needsAlignment) continue;
      result.eligible += 1;
      let assignedAgent = null;
      if (needsAssignment) {
        assignedAgent = selectedAgents[nextAgent % selectedAgents.length];
        nextAgent += 1;
        result.wouldAssign.push({ leadId: row.legacy_id, agentId: assignedAgent.legacy_id || assignedAgent.id, agentName: assignedAgent.full_name });
      }
      if (needsAlignment && !needsAssignment) result.wouldAlign.push({ leadId: row.legacy_id, agentId: row.assigned_agent_id, reason: 'Customer owner/team differs from Lead owner/team' });
      if (dryRun) continue;
      try {
        let lead = await getLead(workspace, row.legacy_id);
        if (!lead) { result.skipped.push({ leadId: row.legacy_id, reason: 'Lead no longer available' }); continue; }
        if (assignedAgent) {
          lead = await assignLead(workspace, lead.id, actor, assignedAgent.legacy_id || assignedAgent.id, 'Customer profile reconciliation');
          if (!lead) throw new Error('Lead assignment failed');
          const bucket = result.agents.find(item => item.id === (assignedAgent.legacy_id || assignedAgent.id));
          if (bucket) bucket.assigned += 1;
          result.assigned.push({ leadId: row.legacy_id, agentId: assignedAgent.legacy_id || assignedAgent.id });
        }
        if (needsAlignment && !assignedAgent) {
          const ownerId = await resolveUserId(workspace, lead.assigned_agent_id);
          const teamId = await resolveTeamId(workspace, lead.assigned_team_id);
          if (!ownerId) throw new Error('Lead owner is no longer active');
          await sql.query(`UPDATE crm.customers SET assigned_agent_id=$1, assigned_team_id=$2, updated_at=now()
            WHERE workspace_id=$3 AND lead_id=$4 AND deleted_at IS NULL`, [ownerId, teamId, workspace, await resolveLeadId(workspace, lead.id)]);
          result.aligned.push({ leadId: row.legacy_id, agentId: lead.assigned_agent_id });
        }
        if (needsCustomer) {
          const customer = await convertLeadToCustomer(workspace, lead.id, actor);
          result.created.push({ leadId: row.legacy_id, customerId: customer?.id || customer?.legacy_id || null });
        } else {
          const customer = await getCustomer(workspace, row.customer_id);
          result.matched.push({ leadId: row.legacy_id, customerId: customer?.id || customer?.legacy_id || null });
        }
      } catch (error) {
        result.failed.push({ leadId: row.legacy_id, reason: String(error?.message || 'Customer reconciliation failed').slice(0, 240) });
      }
    }
    return { ...result, matched: result.matched || [], createdCount: result.created.length, matchedCount: (result.matched || []).length, alignedCount: result.aligned.length, skippedCount: result.skipped.length, failedCount: result.failed.length, dryRun: Boolean(dryRun) };
  }

  const customerSelectFor = options => `SELECT c.*, ${sqlCustomerIsNew('c','l','ls.name',options)} AS is_new, ${sqlCustomerProjectedStatus('c','l','ls.name',options)} AS projected_customer_status, l.legacy_id AS lead_id_legacy, to_jsonb(l)->>'lead_temperature' AS lead_temperature, l.received_at AS lead_received_at, l.created_at AS lead_created_at, l.metadata AS lead_metadata, l.external_source AS lead_external_source, l.external_lead_id AS lead_external_lead_id, l.idempotency_key AS lead_idempotency_key, au.legacy_id AS assigned_agent_id_legacy, au.full_name AS assigned_agent, t.legacy_id AS assigned_team_id_legacy, cu.legacy_id AS created_by_legacy FROM crm.customers c LEFT JOIN crm.leads l ON l.id = c.lead_id AND l.workspace_id=c.workspace_id AND l.deleted_at IS NULL LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=c.workspace_id LEFT JOIN crm.users au ON au.id = c.assigned_agent_id LEFT JOIN crm.teams t ON t.id = c.assigned_team_id LEFT JOIN crm.users cu ON cu.id = c.created_by`;

  async function createCustomerFromLead(workspace, identifier, actor, input = {}) {
    const lead = await getLead(workspace, identifier);
    if (!lead || !canViewOwnedRecord(actor, lead)) throw new Error('Lead is outside your ownership scope.');
    if (statusTags.isTerminal(lead.status, lead.tags)) {
      const existingRows = await sql.query('SELECT coalesce(legacy_id,id::text) AS id FROM crm.customers WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL LIMIT 1', [workspace, await resolveLeadId(workspace, identifier)]);
      if (!existingRows[0]) throw new Error('Closed opportunities do not create customer profiles.');
      const customer = await getCustomer(workspace, existingRows[0].id);
      if (!customer || !canViewOwnedRecord(actor, customer)) throw new Error('The linked customer is unavailable in your scope.');
      return { customer, created: false, follow_up_id: null };
    }
    const plan = customerCreationPlan(input, lead);
    const leadId = await resolveLeadId(workspace, identifier);
    const existingRow = (await sql.query('SELECT coalesce(legacy_id,id::text) AS id FROM crm.customers WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL LIMIT 1', [workspace, leadId]))[0];
    if (existingRow) {
      const customer = await getCustomer(workspace, existingRow.id);
      if (!customer || !canViewOwnedRecord(actor, customer)) throw new Error('The linked customer is unavailable in your scope.');
      if (!plan.schedule) return { customer, created: false, follow_up_id: null };

      // Non-terminal leads are auto-linked to customers. Reusing the lead-to-
      // customer action must still schedule the requested first reminder.
      const reminder = await createFollowUp(workspace, actor, {
        customer_id: customer.id,
        lead_id: lead.id,
        due_date: plan.schedule.due_date,
        due_time: plan.schedule.due_time,
        notes: plan.note,
        note: plan.note,
        follow_up_type: 'General Follow-up',
        priority: lead.priority || 'Medium',
        followup_tag: plan.tag,
        followup_tags: plan.tags
      });
      if (!reminder) throw new Error('The follow-up could not be scheduled for this customer.');
      const actorId = await resolveUserId(workspace, actor.id);
      const customerId = await resolveCustomerId(workspace, customer.id);
      const existingNote = await sql.query('SELECT id FROM crm.customer_notes WHERE customer_id=$1 AND author_user_id=$2 AND note=$3 AND deleted_at IS NULL LIMIT 1', [customerId, actorId, plan.note]);
      if (!existingNote[0]) await sql.query('INSERT INTO crm.customer_notes (customer_id,author_user_id,note) VALUES ($1,$2,$3)', [customerId, actorId, plan.note]);
      const tagJson = JSON.stringify(plan.tags || []);
      await sql.query(`UPDATE crm.leads SET metadata=metadata || jsonb_build_object('tags',$2::jsonb,'followup_tag',$3::text,'followup_tags',$2::jsonb),updated_at=now() WHERE id=$1`, [leadId, tagJson, plan.tag || null]);
      await sql.query(`UPDATE crm.customers SET metadata=metadata || jsonb_build_object('tags',$2::jsonb,'followup_tag',$3::text,'followup_tags',$2::jsonb),updated_at=now() WHERE id=$1`, [customerId, tagJson, plan.tag || null]);
      return { customer: await getCustomer(workspace, customer.id), created: false, follow_up_id: reminder.id };
    }
    const result = await insertLeadCustomer(sql, { workspace, lead: persistedLeadProfile(lead), leadId, actor, plan,
      actorId: await resolveUserId(workspace, actor.id), teamId: await resolveTeamId(workspace, actor.team_id) });
    const existing = result ? null : (await sql.query('SELECT coalesce(legacy_id,id::text) AS id FROM crm.customers WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL', [workspace, leadId]))[0];
    const customer = await getCustomer(workspace, result?.customer_id || existing?.id);
    if (!customer || !canViewOwnedRecord(actor, customer)) throw new Error('The linked customer is unavailable in your scope.');
    return { customer, created: Boolean(result), follow_up_id: result?.follow_up_id || null };
  }

  async function listCustomers({ workspaceId: workspace, user, status, source, search, city, interest, priority, temperature, recentTaskType, recentTaskSubtype, agentId, clientType, quickFilter = '', dateFrom = '', dateTo = '', pagination = null }) {
    const scoped = await scope(workspace, user, 'c'); const conditions = [...scoped.conditions]; const params = [...scoped.params];
    const lifecycleOptions = { includeTasks: await hasTaskEvidenceSchema() };
    const customerSelect = customerSelectFor(lifecycleOptions);
    const effectiveStatus = sqlCustomerProjectedStatus('c','l','ls.name',lifecycleOptions);
    const clientTypeExpression = clientTypeSqlExpression('c');
    if (status) { params.push(status); conditions.push(`${effectiveStatus} = $${params.length}`); }
    if (source) { params.push(source); conditions.push("coalesce(c.metadata->>'lead_source','') = $" + params.length); }
    if (city) { params.push(String(city).trim().toLowerCase()); conditions.push("lower(btrim(coalesce(c.metadata->>'city',''))) = $" + params.length); }
    if (interest) {
      const value = String(interest).trim();
      params.push(value === 'Commercial Shop' ? 'Commercial' : value === 'Corporate Office' ? 'Office' : value);
      conditions.push(`(CASE btrim(coalesce(c.metadata->>'interested_in','')) WHEN 'Commercial Shop' THEN 'Commercial' WHEN 'Corporate Office' THEN 'Office' ELSE btrim(coalesce(c.metadata->>'interested_in','')) END) = $${params.length}`);
    }
    if (priority) { params.push(priority); conditions.push("coalesce(c.metadata->>'priority','') = $" + params.length); }
    if (temperature) { params.push(canonicalTemperature(temperature)); conditions.push(`to_jsonb(l)->>'lead_temperature' = $${params.length}`); }
    if (recentTaskType) {
      params.push(recentTaskType);
      const typeParameter = `$${params.length}`;
      let subtypeParameter = '';
      if (recentTaskSubtype) { params.push(recentTaskSubtype); subtypeParameter = `$${params.length}`; }
      conditions.push(sqlRecentCustomerTask('c', typeParameter, subtypeParameter));
    }
    if (clientType && ['local', 'international', 'unknown'].includes(String(clientType).toLowerCase())) { params.push(String(clientType).toLowerCase()); conditions.push(`${clientTypeExpression} = $${params.length}`); }
    if (agentId) {
      if (agentId === '__unassigned__') conditions.push('c.assigned_agent_id IS NULL');
      else { params.push(await resolveUserId(workspace, agentId)); conditions.push('c.assigned_agent_id = $' + params.length); }
    }
    addDateBounds(conditions, params, "COALESCE(l.received_at AT TIME ZONE 'Asia/Karachi', l.created_at AT TIME ZONE 'Asia/Karachi', c.created_at AT TIME ZONE 'Asia/Karachi')::date", dateFrom, dateTo);
    if (search) { params.push(`%${String(search).toLowerCase()}%`); const p = '$' + params.length; conditions.push(`(lower(c.full_name) LIKE ${p} OR lower(coalesce(c.email,'')) LIKE ${p} OR lower(coalesce(c.phone,'')) LIKE ${p} OR lower(coalesce(c.whatsapp_number,'')) LIKE ${p} OR ${storedPhoneSearchSql('c.lead_id', p)} OR lower(coalesce(c.metadata->>'city','')) LIKE ${p} OR lower(coalesce(c.metadata->>'interested_in','')) LIKE ${p} OR lower(coalesce(au.full_name,'')) LIKE ${p} OR EXISTS (SELECT 1 FROM crm.customer_notes n WHERE n.customer_id=c.id AND n.deleted_at IS NULL AND lower(n.note) LIKE ${p}) OR EXISTS (SELECT 1 FROM crm.customer_activities a WHERE a.customer_id=c.id AND lower(a.description) LIKE ${p}))`); }
    // The cards and their result filters share these predicates. Counts are
    // calculated over the authorized, otherwise-filtered registry before the
    // selected card is applied, so switching cards remains possible.
    const quickPredicates = {
      needsAction: `c.assigned_agent_id IS NOT NULL AND c.assigned_agent_id=l.assigned_agent_id AND EXISTS (
        SELECT 1 FROM (SELECT h.to_agent_id,h.requires_action,h.first_action_at
          FROM crm.lead_assignment_history h WHERE h.lead_id=c.lead_id
          ORDER BY h.created_at DESC,h.id DESC LIMIT 1) a
        WHERE a.to_agent_id=c.assigned_agent_id AND a.requires_action AND a.first_action_at IS NULL)`,
      active: "lower(btrim(coalesce(c.customer_status,''))) NOT IN ('closed won','not interested','closed lost','invalid')",
      followUps: `EXISTS (SELECT 1 FROM crm.follow_ups f WHERE f.workspace_id=c.workspace_id
        AND f.lead_id=c.lead_id AND f.deleted_at IS NULL AND f.status IN ('Pending','Overdue','Missed','Rescheduled')
        AND f.completed_at IS NULL AND NOT f.cancelled_by_closure
        AND coalesce(f.metadata->>'consolidated_into','')='')`
    };
    const baseWhere = conditions.join(' AND ');
    if (Object.hasOwn(quickPredicates, quickFilter)) conditions.push('(' + quickPredicates[quickFilter] + ')');
    const where = conditions.join(' AND ');
    if (pagination) {
      const summaryRows = await sql.query(`SELECT count(*) AS matching,
        count(*) FILTER (WHERE ${quickPredicates.needsAction}) AS needs_action,
        count(*) FILTER (WHERE ${quickPredicates.active}) AS active,
        count(*) FILTER (WHERE ${quickPredicates.followUps}) AS follow_ups
        ${customerSelect.slice(customerSelect.indexOf(' FROM crm.customers c'))} WHERE ${baseWhere}`, params);
      const summary = summaryRows[0] || {};
      const quickCounts = { all: Number(summary.matching || 0), needsAction: Number(summary.needs_action || 0),
        active: Number(summary.active || 0), followUps: Number(summary.follow_ups || 0) };
      const totalRows = Object.hasOwn(quickPredicates, quickFilter)
        ? [{ total: quickCounts[quickFilter] }] : [{ total: quickCounts.all }];
      const meta = paginationMeta(pagination, Number(totalRows[0]?.total || 0));
      meta.quickCounts = quickCounts;
      const facetRows = await sql.query(`SELECT DISTINCT NULLIF(BTRIM(c.metadata->>'city'),'') AS city FROM crm.customers c WHERE ${scoped.conditions.join(' AND ')} ORDER BY city NULLS LAST`, scoped.params);
      meta.filters = { cities: facetRows.map(row => row.city).filter(Boolean), clientTypes: ['local', 'international', 'unknown'] };
      // Only names belonging to owners of authorized registry records;
      // independent of the selected filters/page, never a user-directory list.
      const agentRows = await sql.query(`SELECT DISTINCT CASE WHEN c.assigned_agent_id IS NULL THEN '__unassigned__' ELSE coalesce(au.legacy_id,au.id::text) END AS id, CASE WHEN c.assigned_agent_id IS NULL THEN 'Unassigned' ELSE au.full_name END AS name FROM crm.customers c LEFT JOIN crm.users au ON au.id=c.assigned_agent_id AND au.workspace_id=c.workspace_id WHERE ${scoped.conditions.join(' AND ')} AND (c.assigned_agent_id IS NULL OR au.id IS NOT NULL) ORDER BY name,id`, scoped.params);
      meta.facets = { agents: agentRows.map(({ id, name }) => ({ id, name })) };
      const limit = params.length + 1; const offset = params.length + 2;
      const limitParam = '$' + limit; const offsetParam = '$' + offset;
      const rows = await sql.query(`${customerSelect} WHERE ${where} ORDER BY c.created_at DESC, c.id DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, [...params, pagination.pageSize, pagination.offset]);
      return { rows: rows.map(customerRecord), meta };
    }
    const rows = await sql.query(`${customerSelect} WHERE ${where} ORDER BY c.created_at DESC, c.id DESC`, params); return rows.map(customerRecord);
  }
  async function getCustomer(workspace, identifier) { const id = await resolveCustomerId(workspace, identifier); if (!id) return null; const customerSelect = customerSelectFor({ includeTasks: await hasTaskEvidenceSchema() }); const rows = await sql.query(`${customerSelect} WHERE c.id = $1 AND c.deleted_at IS NULL LIMIT 1`, [id]); return rows[0] ? customerRecord(rows[0]) : null; }
  async function updateCustomer(workspace, identifier, actor, patch) {
    if (patch.tags !== undefined) patch = { ...patch, tags: stripNewTags(patch.tags) };
    const before=await getCustomer(workspace,identifier);
    if (!before) return null;
    if (closureRequested(patch) || patch.customer_status !== undefined) {
      const transitionContact = contactFieldsForPatch(patch, before);
      const targetStatus = closureRequested(patch) || patch.customer_status;
      if (transitionContact) await transitionOpportunityWithContact(workspace, before.lead_id, actor, targetStatus, patch.closure_reason, patch, 'customer', transitionContact);
      else await transitionOpportunity(workspace,before.lead_id,actor,targetStatus,patch.closure_reason,patch,'customer');
      
      return getCustomer(workspace,identifier);
    }
    const id = await resolveCustomerId(workspace, identifier);
    if (!id) return null;
    const current = await getCustomer(workspace, identifier);
    const fields=[]; const params=[];
    const assign=(column,value)=>{params.push(value);fields.push(`${column} = $${params.length}`);};
    const contactPatch = contactFieldsForPatch(patch, current);
    for(const column of ['full_name','email']) if(patch[column]!==undefined) assign(column,patch[column]);
    if (contactPatch) {
      assign('phone', Object.prototype.hasOwnProperty.call(contactPatch.columns, 'phone') ? contactPatch.columns.phone : current.phone ?? null);
      assign('whatsapp_number', Object.prototype.hasOwnProperty.call(contactPatch.columns, 'whatsapp_number') ? contactPatch.columns.whatsapp_number : current.whatsapp_number ?? null);
    }
    const metadata = Object.fromEntries(Object.entries(patch).filter(([key])=>['area','preferred_contact_method','interested_in','property_type','budget','preferred_location','purpose','buying_timeline','financing_required','lead_source','priority','tags'].includes(key)));
    Object.assign(metadata, contactPatch?.metadata || {});
    if (patch.tags !== undefined) metadata.tags = normalizeTags(patch.tags);
    if (Object.keys(metadata).length) { params.push(JSON.stringify(metadata)); fields.push(`metadata=metadata || $${params.length}::jsonb`); }
    if (fields.length || patch.tags !== undefined || contactPatch) await repositoryTransaction(async tx => {
      if(fields.length){params.push(id);await tx.query(`UPDATE crm.customers SET ${fields.join(',')},updated_at=now() WHERE id=$${params.length}`,params);}
      if (patch.tags !== undefined) await tx.query("UPDATE crm.leads SET metadata=jsonb_set(metadata,'{tags}',$3::jsonb,true),updated_at=now() WHERE workspace_id=$1 AND id=(SELECT lead_id FROM crm.customers WHERE id=$2) AND deleted_at IS NULL",[workspace,id,JSON.stringify(normalizeTags(patch.tags))]);
      if (contactPatch) await tx.query(`UPDATE crm.leads SET phone=$1,whatsapp_number=$2,city=$3,metadata=metadata || $4::jsonb,updated_at=now() WHERE workspace_id=$5 AND id=(SELECT lead_id FROM crm.customers WHERE id=$6) AND deleted_at IS NULL`, [Object.prototype.hasOwnProperty.call(contactPatch.columns, 'phone') ? contactPatch.columns.phone : current.phone ?? null, Object.prototype.hasOwnProperty.call(contactPatch.columns, 'whatsapp_number') ? contactPatch.columns.whatsapp_number : current.whatsapp_number ?? null, Object.prototype.hasOwnProperty.call(contactPatch.columns, 'city') ? contactPatch.columns.city : current.city ?? null, JSON.stringify(contactPatch.metadata), workspace, id]);
    });
    await pipeline.recordActivity(workspace,actor,{customerId:id,type:patch.tags !== undefined ? 'Tags updated' : 'Customer updated',description:patch.tags !== undefined ? `Tags: ${normalizeTags(patch.tags).join(', ') || 'None'}` : 'Customer details updated.'});
    await insertAudit(workspace,actor,'customer_updated','customer',id,patch);
    
    return getCustomer(workspace,identifier);
  }
  async function deleteCustomer(workspace, identifier, actor) { const id = await resolveCustomerId(workspace, identifier); if (!id) return null; const rows = await sql.query('UPDATE crm.customers SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id, legacy_id', [id]); if (!rows[0]) return null; await insertAudit(workspace, actor, 'customer_deleted', 'customer', id, { legacy_id: rows[0].legacy_id }); return { id: rows[0].legacy_id || rows[0].id }; }
  async function changeCustomerStatus(workspace, identifier, actor, status, reason) {
    if(!statusTags.isValid(status)) return null;
    const current=await getCustomer(workspace,identifier);
    if(!current || !canViewOwnedRecord(actor,current)) return null;
    await transitionOpportunity(workspace,current.lead_id,actor,status,reason);
    
    return getCustomer(workspace,identifier);
  }
  async function listSavedNotes(workspace, kind, identifier, actor) {
    const parent = kind === 'lead' ? await getLead(workspace,identifier) : await getCustomer(workspace,identifier);
    if (!parent || (actor && !canViewOwnedRecord(actor,parent))) return [];
    const id = kind === 'lead' ? await resolveLeadId(workspace,identifier) : await resolveCustomerId(workspace,identifier);
    const rows = await sql.query(`SELECT n.*,coalesce(u.legacy_id,u.id::text) AS user_id,u.full_name AS user_name,e.full_name AS edited_by_name FROM crm.${kind}_notes n LEFT JOIN crm.users u ON u.id=n.author_user_id LEFT JOIN crm.users e ON e.id=n.edited_by WHERE n.${kind}_id=$1 AND n.deleted_at IS NULL ORDER BY n.created_at DESC`,[id]);
    return rows.map(n=>({...n,can_edit:Boolean(actor && (n.user_id===actor.id || n.author_user_id===actor.id || (actor.role==='sales_manager' && actor.team_id && actor.team_id===parent.assigned_team_id)))}));
  }
  async function listCustomerNotes(workspace, identifier, actor) { return listSavedNotes(workspace,'customer',identifier,actor); }
  async function editSavedNote(workspace,kind,identifier,noteId,actor,input) {
    const parent=kind==='lead'?await resolveLeadId(workspace,identifier):await resolveCustomerId(workspace,identifier);
    if(!parent)return {status:404,error:'Record not found'};
    const rows=await sql.query('SELECT crm.edit_saved_note($1,$2,$3,$4,$5,$6,$7) AS result',[workspace,kind,parent,noteId,await resolveUserId(workspace,actor.id),input.version,input.note]);
    return rows[0].result;
  }
  async function noteHistory(workspace,kind,identifier,noteId,actor) {
    const notes=await listSavedNotes(workspace,kind,identifier,actor);
    const note=notes.find(n=>n.id===noteId);
    if(!note || !(note.can_edit || actor.role==='super_admin'))return null;
    return sql.query('SELECT r.*,u.full_name AS edited_by_name FROM crm.note_revisions r JOIN crm.users u ON u.id=r.edited_by WHERE r.workspace_id=$1 AND r.note_kind=$2 AND r.note_id=$3 ORDER BY r.version DESC',[workspace,kind,noteId]);
  }
  async function addCustomerNote(workspace, identifier, actor, note, input = {}) {
    const id = await resolveCustomerId(workspace,identifier); if (!id) return null;
    const current=await getCustomer(workspace,identifier);
    const closed=['Not Interested'].includes(current.customer_status);
    const requestedTerminal = terminalStatusFromTags(input.followup_tags ?? input.followup_tag);
    if (closed && !requestedTerminal && input.next_followup_days && input.next_followup_days !== 'none') throw new Error('Reactivate this opportunity before scheduling a follow-up.');
    const plan = notePlan(closed && !requestedTerminal ? {...input,next_followup_days:'none'} : input);
    assertManagerRemarksAccess(plan, actor);
    const terminalStatus = plan.terminal_status || terminalStatusFromTags(plan.tags);
    if (!terminalStatus) { const saved = await pipeline.saveNote(workspace,actor,{customerId:id,note,plan}); await markOpportunityWorked(workspace, current.lead_id, actor, 'customer_note_added'); return saved; }
    await transitionOpportunity(workspace,current.lead_id,actor,terminalStatus,input.closure_reason || input.reason || 'Terminal outcome selected',{tags: plan.tags},'customer');
    const saved = await pipeline.saveNote(workspace,actor,{customerId:id,note,plan:{...plan,tag:undefined,tags:[],schedule:null}});
    await markOpportunityWorked(workspace, current.lead_id, actor, 'customer_note_added');
    return saved;
  }

  async function addFollowUpNote(workspace, identifier, actor, note, input = {}) {
    const item = await getFollowUp(workspace,identifier); if (!item) return null;
    const plan = notePlan(input);
    // Reject protected remarks before the terminal lifecycle function can
    // close the opportunity or enqueue its Not Interested notification.
    assertManagerRemarksAccess(plan, actor);
    if (plan.contacted && ['Completed','Cancelled'].includes(item.lifecycle_status)) throw new Error('This follow-up is closed. Schedule a new follow-up from the customer profile.');
    const terminalStatus = plan.terminal_status || terminalStatusFromTags(plan.tags);
    const leadId = await resolveLeadId(workspace,item.lead_id);
    const customerId = await resolveCustomerId(workspace,item.customer_id);
    if (terminalStatus) {
      await transitionOpportunity(workspace,item.lead_id,actor,terminalStatus,input.closure_reason || input.reason || 'Terminal outcome selected',{tags: plan.tags},'lead');
      await pipeline.saveNote(workspace,actor,{leadId,customerId,followUpId:await resolveFollowUpId(workspace,identifier),note,plan:{...plan,tag:undefined,tags:[],schedule:null}});
      await markOpportunityWorked(workspace, item.lead_id, actor, 'follow_up_note_added');
      return getFollowUp(workspace,identifier);
    }
    await pipeline.saveNote(workspace,actor,{leadId,customerId,followUpId:await resolveFollowUpId(workspace,identifier),note,plan});
    await markOpportunityWorked(workspace, item.lead_id, actor, 'follow_up_note_added');
    return getFollowUp(workspace,identifier);
  }

  async function listCustomerActivities(workspace, identifier) { const id=await resolveCustomerId(workspace,identifier); if(!id)return[]; return sql.query(`SELECT a.id,a.activity_type,a.description,a.metadata,u.legacy_id AS user_id,u.full_name AS user_name,a.created_at FROM crm.customer_activities a LEFT JOIN crm.users u ON u.id=a.actor_user_id WHERE a.customer_id=$1 ORDER BY a.created_at DESC`,[id]); }

  // Reminder ownership alone is insufficient: it must still match a real,
  // active customer in the same workspace. Never use imported metadata as a
  // substitute for a missing relationship or owner.
  const followUpSelect = `SELECT f.*,l.id AS relationship_lead_id,c.id AS relationship_customer_id,
    coalesce(c.metadata->'tags',l.metadata->'tags') AS relationship_tags,
    coalesce(c.metadata->'phone_numbers',l.metadata->'phone_numbers','[]'::jsonb) AS relationship_phone_numbers,
    coalesce(nullif(c.metadata->>'phone_country_code',''),nullif(l.metadata->>'phone_country_code','')) AS relationship_country_code,
    coalesce(c.metadata->>'last_activity_at',l.metadata->>'last_activity_at') AS relationship_activity_at,
    coalesce(c.metadata->>'last_activity_description',l.metadata->>'last_activity_description') AS relationship_activity_description,
    coalesce(c.metadata->>'last_activity_by',l.metadata->>'last_activity_by') AS relationship_activity_by,
      coalesce(l.legacy_id,l.id::text) AS lead_id_legacy,l.full_name AS lead_name,l.phone AS lead_phone,l.whatsapp_number AS lead_whatsapp_number,to_jsonb(l)->>'lead_temperature' AS lead_temperature,ls.name AS lead_status,
    coalesce(c.legacy_id,c.id::text) AS customer_id_legacy,c.full_name AS customer_name,c.phone AS customer_phone,c.whatsapp_number AS customer_whatsapp_number,
    coalesce(nullif(c.metadata->>'city',''), nullif(l.city,''), '') AS followup_city,
    ${clientTypeSqlFromPhone("regexp_replace(coalesce(nullif(c.phone,''), nullif(c.whatsapp_number,''), nullif(l.phone,''), nullif(l.whatsapp_number,''), ''), '^=', '')")} AS client_type,
    coalesce(au.legacy_id,au.id::text) AS assigned_agent_id_legacy,au.full_name AS assigned_agent,
    coalesce(t.legacy_id,t.id::text) AS assigned_team_id_legacy,cu.legacy_id AS created_by_legacy
    FROM crm.follow_ups f
    JOIN crm.customers c ON c.workspace_id=f.workspace_id AND c.deleted_at IS NULL
      AND (c.id=f.customer_id OR (f.customer_id IS NULL AND c.lead_id=f.lead_id))
      AND (f.lead_id IS NULL OR f.lead_id=c.lead_id)
      AND c.assigned_agent_id=f.assigned_agent_id
      AND c.assigned_team_id IS NOT DISTINCT FROM f.assigned_team_id
    JOIN crm.leads l ON l.id=c.lead_id AND l.workspace_id=c.workspace_id AND l.deleted_at IS NULL
      AND l.assigned_agent_id=c.assigned_agent_id AND l.assigned_team_id IS NOT DISTINCT FROM c.assigned_team_id
    LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=f.workspace_id
    JOIN crm.users au ON au.id=f.assigned_agent_id AND au.workspace_id=f.workspace_id AND au.deleted_at IS NULL
    LEFT JOIN crm.teams t ON t.id=f.assigned_team_id AND t.workspace_id=f.workspace_id
    LEFT JOIN crm.users cu ON cu.id=f.created_by AND cu.workspace_id=f.workspace_id`;

  const followUpReadSelect = options => followUpSelect.replace('SELECT f.*,', () => `SELECT f.*, ${sqlLeadIsNew('l','ls.name',options)} AS is_new, ${sqlLeadProjectedStatus('l','ls.name',options)} AS projected_lead_status,`);

  function followUpComputedStatusSql(alias = '', activeList = false) {
    const column = name => alias ? `${alias}.${name}` : name;
    if (activeList) return `CASE
      WHEN ${column('status')} NOT IN ('Completed','Cancelled') AND ${column('completed_at')} IS NULL AND ${column('due_at')} <= now() THEN 'Overdue'
      WHEN ${column('status')} IN ('Completed','Cancelled') THEN ${column('status')}
      ELSE 'Contacted' END`;
    return `CASE
      WHEN ${column('status')} NOT IN ('Completed','Cancelled') AND ${column('completed_at')} IS NULL AND ${column('due_at')} <= now() THEN 'Overdue'
      WHEN lower(coalesce(${column('metadata')}->>'outcome',''))='contacted' AND ${column('status')} IN ('Completed','Rescheduled','Contacted') THEN 'Contacted'
      WHEN ${column('status')}='Overdue' THEN 'Pending'
      ELSE coalesce(${column('status')},'Pending') END`;
  }

  async function listFollowUps({ workspaceId: workspace, user, includeCompleted = true, activeList = false, customerId, leadId, includeHistory = false, notify = true, search = '', status = '', dateFilter = '', customStart = '', customEnd = '', selectedDate = '', agentId = '', type = '', taskType = '', taskGroup = '', recentTaskType = '', nextTaskType = '', workflowStatus = '', recordedTaskType = '', recordedTaskSubtype = '', recordedTaskOutcome = '', overdueTask = '', leadStatus = '', priority = '', temperature = '', clientType = '', city = '', sortKey = 'dueDate', sortDirection = 'asc', pagination = null }) {
    if (customStart && customEnd && customEnd < customStart) [customStart, customEnd] = [customEnd, customStart];
    if (!user || (user.workspace_id && user.workspace_id !== workspace)) return pagination ? { rows: [], meta: paginationMeta(pagination, 0) } : [];
    const normalizedSortKey = ['dueDate', 'lastActivityDate', 'status', 'assignedAgent', 'name'].includes(sortKey) ? sortKey : 'dueDate';
    const normalizedSortDirection = sortDirection === 'desc' ? 'desc' : 'asc';
    const directionSql = normalizedSortDirection.toUpperCase();
    const { conditions, params } = await scope(workspace, user, 'f');
    const lifecycleOptions = { includeTasks: await hasTaskEvidenceSchema() };
    const followUpReadSql = followUpReadSelect(lifecycleOptions);
    if (customerId) { params.push(await resolveCustomerId(workspace, customerId)); conditions.push(`c.id=$${params.length}`); }
    if (leadId) { params.push(await resolveLeadId(workspace, leadId)); conditions.push(`l.id=$${params.length}`); }
    if (!includeHistory) {
      conditions.push(`f.cancelled_by_closure=false
        AND ${sqlNormalizeLifecycleStatus('c.customer_status')} NOT IN ('Closed Won','Not Interested','Invalid')
        AND ${sqlNormalizeLifecycleStatus('ls.name')} NOT IN ('Closed Won','Not Interested','Invalid')`);
      // Apply the same terminal legacy tags (array or delimited string) used
      // in lead projections. Suppression does not rewrite task history.
      conditions.push(`${sqlTerminalTag('c')} IS NULL AND ${sqlTerminalTag('l')} IS NULL`);
      conditions.push("coalesce(f.metadata->>'consolidated_into','') = ''");
    }
    if (!includeCompleted) conditions.push("f.status NOT IN ('Completed','Cancelled')");
    const authorizedConditions = [...conditions];
    const baseSelect = followUpReadSql.replace('SELECT f.*,', 'SELECT f.*, c.id AS customer_db_id,');
    const open = "(status NOT IN ('Completed','Cancelled') AND completed_at IS NULL)";
    const uniqueSqlFor = scopedWhere => `SELECT DISTINCT ON (customer_db_id) * FROM (${baseSelect} WHERE ${scopedWhere}) scoped_followups
      ORDER BY customer_db_id, CASE WHEN ${open} THEN 0 ELSE 1 END,
      CASE WHEN ${open} THEN due_at END ASC NULLS LAST,
      CASE WHEN NOT ${open} THEN updated_at END DESC NULLS LAST, id DESC`;
    const authorizedUniqueSql = uniqueSqlFor(authorizedConditions.join(' AND '));
    // The active registry represents each client by the same authorized
    // current reminder before filtering. Keep legacy non-active list behavior,
    // but never let a task filter select an older duplicate.
    if ((activeList && !includeHistory) || NEXT_TYPES.includes(taskGroup) || recentTaskType || nextTaskType || workflowStatus) {
      conditions.push(`f.id IN (SELECT id FROM (${authorizedUniqueSql}) scoped_task_reminders)`);
    }
    if (agentId) { params.push(await resolveUserId(workspace, agentId)); conditions.push(`f.assigned_agent_id=$${params.length}`); }
    if (type) { params.push(type); conditions.push(`f.follow_up_type=$${params.length}`); }
    if (taskType) {
      const canonical = canonicalTaskType(taskType);
      const aliases = taskTypeAliases(taskType);
      if (canonical && aliases.length) {
        params.push(aliases, canonical.toLowerCase());
        conditions.push(`(lower(f.follow_up_type)=ANY($${params.length - 1}::text[]) OR lower(coalesce(f.metadata->>'task_type',''))=$${params.length})`);
      }
    }
    if (NEXT_TYPES.includes(taskGroup)) {
      params.push(taskGroup);
      conditions.push(sqlLegacyGroup('f', `$${params.length}`));
    }
    if (recentTaskType) { params.push(recentTaskType); conditions.push(`${sqlRecentType('f')}=$${params.length}`); }
    if (nextTaskType) { params.push(nextTaskType); conditions.push(`(${sqlNextType('f')})=$${params.length}`); }
    if (workflowStatus) { params.push(workflowStatus); conditions.push(`(${sqlWorkflowStatus('f')})=$${params.length}`); }
    if (leadStatus) { params.push(leadStatus); conditions.push(`${sqlLeadProjectedStatus('l','ls.name',lifecycleOptions)}=$${params.length}`); }
    if (priority) { params.push(priority); conditions.push(`f.priority=$${params.length}`); }
    // The linked lead is the same authority used by Task Centre, Leads and Clients.
    if (temperature) { params.push(canonicalTemperature(temperature)); conditions.push(`to_jsonb(l)->>'lead_temperature' = $${params.length}`); }
    if (clientType && ['local', 'international', 'unknown'].includes(String(clientType).toLowerCase())) { params.push(String(clientType).toLowerCase()); conditions.push(`(${clientTypeSqlFromPhone("regexp_replace(coalesce(nullif(c.phone,''), nullif(c.whatsapp_number,''), nullif(l.phone,''), nullif(l.whatsapp_number,''), ''), '^=', '')")} = $${params.length})`); }
    if (city) { params.push(String(city).trim().toLowerCase()); conditions.push(`lower(btrim(coalesce(nullif(c.metadata->>'city',''), nullif(l.city,''), ''))) = $${params.length}`); }
    const normalizedSearch = normalizeFollowUpSearch(search);
    if (normalizedSearch) {
      params.push(normalizedSearch);
      const textParameter = `$${params.length}`;
      const phones = followUpPhoneVariants(search);
      let phoneParameter = '';
      if (phones.length) {
        params.push(phones);
        phoneParameter = `$${params.length}`;
      }
      conditions.push(followUpSearchSql(textParameter, phoneParameter));
    }
    if (status) { params.push(status); conditions.push(`${followUpComputedStatusSql('f', activeList)}=$${params.length}`); }
    const summaryConditions = [...conditions];
    const summaryParams = [...params];
    const localDate = "(f.due_at AT TIME ZONE 'Asia/Karachi')::date"; const today = "(now() AT TIME ZONE 'Asia/Karachi')::date";
    const summaryUniqueSql = uniqueSqlFor(summaryConditions.join(' AND '));
    const actionable = "f.status NOT IN ('Completed','Cancelled') AND f.completed_at IS NULL";
    // Choose the same reminder per customer before applying a command-card bucket.
    if (!selectedDate && ['today', 'tomorrow', 'overdue'].includes(dateFilter)) {
      conditions.push(`f.id IN (SELECT id FROM (${summaryUniqueSql}) command_reminders)`);
    }
    if (selectedDate) { params.push(selectedDate); conditions.push(`${localDate}=$${params.length}::date`); }
    else if (dateFilter === 'today') conditions.push(`${localDate}=${today} AND ${actionable} AND f.due_at > now()`);
    else if (dateFilter === 'yesterday') conditions.push(`${localDate}=${today}-1`);
    else if (dateFilter === 'tomorrow') conditions.push(`${localDate}=${today}+1 AND ${actionable}`);
    else if (dateFilter === 'week') conditions.push(`${localDate}>=${today} AND ${localDate}<${today}+7`);
    else if (dateFilter === 'month') conditions.push(`date_trunc('month', ${localDate})=date_trunc('month', ${today})`);
    else if (dateFilter === 'overdue') conditions.push(`${actionable} AND f.due_at <= now()`);
    else if (dateFilter === 'custom') {
      if (customStart) { params.push(customStart); conditions.push(`${localDate}>=$${params.length}::date`); }
      if (customEnd) { params.push(customEnd); conditions.push(`${localDate}<=$${params.length}::date`); }
    }
    if (dateFilter === 'overdue' && overdueTask) {
      const canonical = canonicalTaskType(overdueTask);
      const meetingAliases = taskTypeAliases('Meeting');
      if (canonical === 'Meeting') {
        const aliases = meetingAliases;
        params.push(aliases, canonical.toLowerCase());
        conditions.push(`(lower(f.follow_up_type)=ANY($${params.length - 1}::text[]) OR lower(coalesce(f.metadata->>'task_type',''))=$${params.length})`);
      } else if (canonical === 'Follow-ups') {
        params.push(taskTypeAliases('Follow-ups'), canonical.toLowerCase());
        conditions.push(`(lower(f.follow_up_type)=ANY($${params.length - 1}::text[]) OR lower(coalesce(f.metadata->>'task_type',''))=$${params.length})`);
      }
    }
    // Snapshot the exact candidate set used by All in the current date and
    // filter scope. Additional facets exclude only the three new selectors;
    // the actual list and pre-date hero counts apply them after deduplication.
    const contextualWhere = conditions.join(' AND ');
    const contextualUniqueSql = uniqueSqlFor(contextualWhere);
    const contextualParams = [...params];
    const recordedTaskFilters = { recordedTaskType, recordedTaskSubtype, recordedTaskOutcome };
    const hasRecordedTaskFilter = Boolean(recordedTaskType || recordedTaskSubtype || recordedTaskOutcome);
    const applyRecordedTaskFilters = (baseSql, values) => {
      if (!hasRecordedTaskFilter) return baseSql;
      const bind = value => value ? '$' + values.push(value) : '';
      const type = bind(recordedTaskType), subtype = bind(recordedTaskSubtype), outcome = bind(recordedTaskOutcome);
      return `SELECT * FROM (${baseSql}) recorded_candidates WHERE ${sqlRecordedTaskFilterMatch('recorded_candidates', type, subtype, outcome)}`;
    };
    const filteredSummaryUniqueSql = applyRecordedTaskFilters(summaryUniqueSql, summaryParams);
    const uniqueSql = applyRecordedTaskFilters(contextualUniqueSql, params);
    const where = hasRecordedTaskFilter ? `${contextualWhere} AND f.id IN (SELECT id FROM (${uniqueSql}) recorded_selected)` : contextualWhere;
    const listTaskTypes = alias => `${sqlRecentRecordedActivity(alias)} AS recorded_task_activity, ${sqlNextType(alias)} AS pending_task_type, ${sqlWorkflowStatus(alias)} AS workflow_status`;
    const listRecord = row => {
      const recent = recentRecordedFollowUpTask([valueObject(row.recorded_task_activity)]);
      return { ...followUpRecord(row), recorded_task_type: recent.type, recorded_task_subtype: recent.subtype, recorded_task_outcome: recent.outcome, pending_task_type: row.pending_task_type || '', workflow_status: row.workflow_status || '' };
    };
    const computedStatusSql = followUpComputedStatusSql('', activeList);
    const statusSortSql = `CASE
      WHEN ${computedStatusSql}='Overdue' THEN 0
      WHEN ${computedStatusSql}='Pending' THEN 1
      WHEN ${computedStatusSql}='Contacted' THEN 2
      WHEN ${computedStatusSql}='Rescheduled' THEN 3
      WHEN ${computedStatusSql}='Missed' THEN 4
      WHEN ${computedStatusSql}='Completed' THEN 5
      WHEN ${computedStatusSql}='Cancelled' THEN 6
      ELSE 99 END`;
    const sortSql = {
      dueDate: 'due_at',
      lastActivityDate: "coalesce(nullif(relationship_activity_at,''), updated_at::text)",
      status: statusSortSql,
      assignedAgent: "lower(coalesce(assigned_agent,''))",
      name: "lower(coalesce(customer_name,lead_name,''))"
    }[normalizedSortKey];
    const orderSql = `${sortSql} ${directionSql} NULLS LAST, lower(coalesce(customer_name,lead_name,'')) ${directionSql}, id ${directionSql}`;
    if (pagination) {
      const totalRows = await sql.query(`SELECT COUNT(*)::bigint AS total FROM (${uniqueSql}) unique_followups`, params);
      const meta = paginationMeta(pagination, Number(totalRows[0]?.total || 0));
      const summaryRows = await sql.query(`WITH filtered AS (${filteredSummaryUniqueSql})
        SELECT COUNT(*)::bigint AS all_count,
          COUNT(*) FILTER (WHERE ${computedStatusSql}='Overdue')::bigint AS overdue_count,
          COUNT(*) FILTER (WHERE (due_at AT TIME ZONE 'Asia/Karachi')::date=(now() AT TIME ZONE 'Asia/Karachi')::date AND status NOT IN ('Completed','Cancelled') AND completed_at IS NULL AND due_at > now())::bigint AS today_count,
          COUNT(*) FILTER (WHERE (due_at AT TIME ZONE 'Asia/Karachi')::date=(now() AT TIME ZONE 'Asia/Karachi')::date+1 AND status NOT IN ('Completed','Cancelled') AND completed_at IS NULL)::bigint AS tomorrow_count
        FROM filtered`, summaryParams);
      const typeFacet = (expression, label = 'value') => `(SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',${label},'count',count) ORDER BY value),'[]'::jsonb) FROM (SELECT value,COUNT(*)::integer AS count FROM (SELECT ${expression} AS value FROM authorized f) typed WHERE value IS NOT NULL GROUP BY value) counted)`;
      const facetRows = await sql.query(`WITH authorized AS (${authorizedUniqueSql}),
        recorded_context AS (${contextualUniqueSql}),
        recorded_tuples AS MATERIALIZED (SELECT ${sqlRecordedTaskTuple('f')} AS tuple FROM recorded_context f)
        SELECT
          (SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',label,'count',count) ORDER BY label),'[]'::jsonb) FROM (SELECT assigned_agent_id_legacy AS value,coalesce(assigned_agent,'Unassigned') AS label,COUNT(*)::integer AS count FROM authorized WHERE assigned_agent_id_legacy IS NOT NULL GROUP BY assigned_agent_id_legacy,assigned_agent) f) AS agents,
          (SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',value,'count',count) ORDER BY value),'[]'::jsonb) FROM (SELECT NULLIF(BTRIM(followup_city),'') AS value,COUNT(*)::integer AS count FROM authorized WHERE NULLIF(BTRIM(followup_city),'') IS NOT NULL GROUP BY NULLIF(BTRIM(followup_city),'')) f) AS cities,
          (SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',initcap(value),'count',count) ORDER BY value),'[]'::jsonb) FROM (SELECT coalesce(nullif(client_type,''),'unknown') AS value,COUNT(*)::integer AS count FROM authorized GROUP BY coalesce(nullif(client_type,''),'unknown')) f) AS client_types,
          (SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',value,'count',count) ORDER BY value),'[]'::jsonb) FROM (SELECT NULLIF(BTRIM(priority),'') AS value,COUNT(*)::integer AS count FROM authorized WHERE NULLIF(BTRIM(priority),'') IS NOT NULL GROUP BY NULLIF(BTRIM(priority),'')) f) AS priorities,
          (SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',initcap(replace(value,'_',' ')),'count',count) ORDER BY initcap(replace(value,'_',' '))),'[]'::jsonb) FROM (SELECT lead_temperature AS value,COUNT(*)::integer AS count FROM authorized WHERE lead_temperature IN ('very_hot','hot','moderate','cold','very_cold') GROUP BY lead_temperature) f) AS temperatures,
          (SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',value,'count',count) ORDER BY value),'[]'::jsonb) FROM (SELECT NULLIF(BTRIM(projected_lead_status),'') AS value,COUNT(*)::integer AS count FROM authorized WHERE NULLIF(BTRIM(projected_lead_status),'') IS NOT NULL GROUP BY NULLIF(BTRIM(projected_lead_status),'')) f) AS lead_statuses,
          (SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',value,'count',count) ORDER BY value),'[]'::jsonb) FROM (SELECT ${computedStatusSql} AS value,COUNT(*)::integer AS count FROM authorized GROUP BY ${computedStatusSql}) f) AS statuses,
          (SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'label',value,'count',count) ORDER BY value),'[]'::jsonb) FROM (SELECT legacy_values.value,COUNT(*)::integer AS count FROM authorized f CROSS JOIN (VALUES ('Call'),('Meeting'),('Message')) legacy_values(value) WHERE ${sqlLegacyGroup('f', 'legacy_values.value')} GROUP BY legacy_values.value) counted) AS task_groups,
          ${typeFacet(sqlRecentType('f'))} AS recent_task_types,
          ${typeFacet(sqlNextType('f'))} AS next_task_types,
          ${typeFacet(sqlWorkflowStatus('f'), sqlWorkflowStatusLabel('value'))} AS workflow_statuses,
          (SELECT coalesce(jsonb_agg(jsonb_build_object('type',task_type,'subtype',task_subtype,'outcome',task_outcome,'count',count)),'[]'::jsonb)
            FROM (SELECT tuple->>'type' AS task_type, tuple->>'subtype' AS task_subtype, tuple->>'outcome' AS task_outcome, COUNT(*)::integer AS count
              FROM recorded_tuples GROUP BY 1,2,3) counted) AS recorded_task_buckets`, contextualParams);
      const summary = summaryRows[0] || {};
      const facets = facetRows[0] || {};
      meta.summary = { all: Number(summary.all_count || 0), overdue: Number(summary.overdue_count || 0), today: Number(summary.today_count || 0), tomorrow: Number(summary.tomorrow_count || 0) };
      meta.facets = {
        agents: jsonArray(facets.agents) || [], cities: jsonArray(facets.cities) || [], clientTypes: jsonArray(facets.client_types) || [],
        priorities: jsonArray(facets.priorities) || [], temperatures: jsonArray(facets.temperatures) || [], leadStatuses: jsonArray(facets.lead_statuses) || [], statuses: jsonArray(facets.statuses) || [], taskGroups: jsonArray(facets.task_groups) || [], recentTaskTypes: jsonArray(facets.recent_task_types) || [], nextTaskTypes: jsonArray(facets.next_task_types) || [], workflowStatuses: jsonArray(facets.workflow_statuses) || [],
        recordedTasks: recordedTaskFacets(jsonArray(facets.recorded_task_buckets) || [], recordedTaskFilters)
      };
      meta.filters = { cities: meta.facets.cities.map(item => item.value), clientTypes: meta.facets.clientTypes.map(item => item.value) };
      const limit=params.length+1; const offset=params.length+2;
      const limitParam = '$' + limit; const offsetParam = '$' + offset;
      const rows = await sql.query(`SELECT unique_followups.*, ${listTaskTypes('unique_followups')} FROM (${uniqueSql}) unique_followups ORDER BY ${orderSql} LIMIT ${limitParam} OFFSET ${offsetParam}`, [...params,pagination.pageSize,pagination.offset]);
      const records = rows.map(listRecord);
      for (let index = 0; index < (notify ? records.length : 0); index += 1) {
        const record = records[index];
        if (['Completed','Cancelled'].includes(record.lifecycle_status)) continue;
        const row = rows[index];
        await createFollowUpNotification(workspace, row.id, row.assigned_agent_id, record.status === 'Overdue' ? 'follow_up_overdue' : 'follow_up_due', record);
      }
      return { rows: records, meta };
    }
    const listSelect = followUpReadSql.replace('SELECT f.*,', `SELECT f.*, ${listTaskTypes('f')},`);
    const rows = await sql.query(`${listSelect} WHERE ${where} ORDER BY f.due_at ASC`, params);
    const records = rows.map(listRecord);
    const visibleRecords = includeHistory ? records : uniqueFollowUps(records);
    const statusOrder = { Overdue: 0, Pending: 1, Contacted: 2, Rescheduled: 3, Missed: 4, Completed: 5, Cancelled: 6 };
    const comparable = record => {
      if (normalizedSortKey === 'lastActivityDate') return Date.parse(record.last_activity_at || record.updated_at || '') || 0;
      if (normalizedSortKey === 'status') return statusOrder[activeList ? activeFollowUpStatus(record) : record.status] ?? 99;
      if (normalizedSortKey === 'assignedAgent') return String(record.assigned_agent || '').toLowerCase();
      if (normalizedSortKey === 'name') return String(record.customer_name || record.lead_name || '').toLowerCase();
      return `${record.due_date || ''} ${record.due_time || ''}`;
    };
    visibleRecords.sort((left, right) => {
      const a = comparable(left); const b = comparable(right);
      if (a < b) return normalizedSortDirection === 'desc' ? 1 : -1;
      if (a > b) return normalizedSortDirection === 'desc' ? -1 : 1;
      const nameOrder = String(left.customer_name || left.lead_name || '').localeCompare(String(right.customer_name || right.lead_name || ''), undefined, { sensitivity: 'base' });
      if (nameOrder) return normalizedSortDirection === 'desc' ? -nameOrder : nameOrder;
      return String(left.id).localeCompare(String(right.id)) * (normalizedSortDirection === 'desc' ? -1 : 1);
    });
    for (const record of notify ? visibleRecords : []) {
      if (['Completed','Cancelled'].includes(record.lifecycle_status)) continue;
      const row = rows.find(item => (item.legacy_id || item.id) === record.id);
      await createFollowUpNotification(workspace, row.id, row.assigned_agent_id, record.status === 'Overdue' ? 'follow_up_overdue' : 'follow_up_due', record);
    }
    return visibleRecords;
  }

  async function getFollowUp(workspace, identifier) {
    const id = await resolveFollowUpId(workspace, identifier);
    if (!id) return null;
    const rows = await sql.query(`${followUpReadSelect({ includeTasks: await hasTaskEvidenceSchema() })} WHERE f.id=$1 AND f.workspace_id=$2 AND f.deleted_at IS NULL LIMIT 1`, [id, workspace]);
    return rows[0] ? followUpRecord(rows[0]) : null;
  }

  const leadSourceValue = (...values) => values.find(value => value !== undefined && value !== null && String(value).trim() !== '') ?? null;
  const leadSourceObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const leadSourcePhoneMask = value => {
    const digits = String(value || '').replace(/\D/g, '');
    return digits ? `*** *** ${digits.slice(-4)}` : '[redacted]';
  };
  const leadSourcePayloadKey = value => String(value || '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const redactLeadSourcePayload = (payload, { depth = 0, contact = false } = {}) => {
    if (payload === null || payload === undefined) return payload;
    if (depth > 8) return '[truncated]';
    if (typeof payload !== 'object') return contact ? leadSourcePhoneMask(payload) : String(payload).length > 1000 ? `${String(payload).slice(0, 1000)}…` : payload;
    if (Array.isArray(payload)) return payload.slice(0, 50).map(value => redactLeadSourcePayload(value, { depth: depth + 1, contact }));
    const output = {};
    const descriptor = Object.entries(payload).find(([key]) => ['name', 'key', 'field_name'].includes(leadSourcePayloadKey(key)))?.[1];
    const descriptorIsContact = /(?:^|_)(?:phone|phones|mobile|mobiles|telephone|tel|whatsapp)(?:_|$)/.test(leadSourcePayloadKey(descriptor)) || /(?:^|_)contact_(?:number|numbers|no)(?:_|$)/.test(leadSourcePayloadKey(descriptor));
    for (const [key, value] of Object.entries(payload)) {
      const normalized = leadSourcePayloadKey(key);
      if (/(?:password|secret|token|authorization|cookie|api_key|private_key|client_secret|credential|bearer|webhook_url|signature)/.test(normalized)) { output[key] = '[redacted]'; continue; }
      const contactValue = contact || /(?:^|_)(?:phone|phones|mobile|mobiles|telephone|tel|whatsapp)(?:_|$)/.test(normalized) || /(?:^|_)contact_(?:number|numbers|no)(?:_|$)/.test(normalized) || (descriptorIsContact && ['value', 'values', 'answer', 'answers', 'data'].includes(normalized));
      output[key] = redactLeadSourcePayload(value, { depth: depth + 1, contact: contactValue });
    }
    return output;
  };

  async function getMetaLeadStagingForLeadSource(workspace, { stagingId = '', externalLeadId = '' } = {}) {
    const conditions = []; const params = [workspace];
    if (stagingId) { params.push(String(stagingId)); conditions.push(`m.id::text=$${params.length}`); }
    if (externalLeadId) { params.push(String(externalLeadId)); conditions.push(`m.external_lead_id=$${params.length}`); }
    if (!conditions.length) return null;
    const ordering = stagingId ? 'CASE WHEN m.id::text=$2 THEN 0 ELSE 1 END,m.updated_at DESC' : 'm.updated_at DESC';
    const columns = metaStagingColumnsFor({ includeTasks: await hasTaskEvidenceSchema() });
    const rows = await sql.query(`SELECT ${columns} ${metaStagingFrom} WHERE m.workspace_id=$1 AND (${conditions.join(' OR ')}) ORDER BY ${ordering} LIMIT 1`, params);
    return metaStagingRecord(rows[0]);
  }

  async function getFollowUpLeadSourceContext(workspace, followUp) {
    const unavailable = reason => ({ availability: 'unavailable', origin: 'unknown', origin_label: 'Lead source unavailable', reason, capabilities: { has_payload: false, can_view_payload: false, payload_redacted: true } });
    const leadId = await resolveLeadId(workspace, followUp?.lead_id);
    if (!leadId) return unavailable('The related CRM lead could not be resolved.');
    const lifecycleOptions = { includeTasks: await hasTaskEvidenceSchema() };
    const rows = await sql.query(`SELECT l.id,l.legacy_id,l.full_name,l.phone,l.whatsapp_number,l.email,l.city,l.area,l.interested_in,l.property_type,l.budget,l.purpose,l.buying_timeline,lsrc.name AS lead_source,l.priority,l.external_source,l.external_lead_id,l.received_at,l.created_at,l.updated_at,l.metadata AS lead_metadata,c.legacy_id AS customer_legacy_id,c.full_name AS customer_name,c.phone AS customer_phone,c.whatsapp_number AS customer_whatsapp_number,c.email AS customer_email,c.metadata AS customer_metadata,c.customer_status,${sqlLeadProjectedStatus('l','ls.name',lifecycleOptions)} AS lead_status,${sqlLeadIsNew('l','ls.name',lifecycleOptions)} AS is_new,au.full_name AS assigned_agent,t.name AS assigned_team FROM crm.leads l LEFT JOIN crm.customers c ON c.workspace_id=l.workspace_id AND c.lead_id=l.id AND c.deleted_at IS NULL LEFT JOIN crm.lead_sources lsrc ON lsrc.id=l.source_id AND lsrc.workspace_id=l.workspace_id LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id AND ls.workspace_id=l.workspace_id LEFT JOIN crm.users au ON au.id=l.assigned_agent_id AND au.workspace_id=l.workspace_id LEFT JOIN crm.teams t ON t.id=l.assigned_team_id AND t.workspace_id=l.workspace_id WHERE l.workspace_id=$1 AND l.id=$2 AND l.deleted_at IS NULL LIMIT 1`, [workspace, leadId]);
    const row = rows[0];
    if (!row) return unavailable('The related CRM lead is no longer available.');
    const leadMetadata = leadSourceObject(row.lead_metadata); const customerMetadata = leadSourceObject(row.customer_metadata); const retained = { ...leadMetadata, ...customerMetadata };
    const attribution = metaAttributionRecord({ ...retained, external_source: row.external_source || retained.external_source, external_lead_id: row.external_lead_id || retained.external_lead_id, meta_attribution: retained.meta_attribution }) || {};
    const originRecord = leadOriginRecord({ metadata: retained, externalSource: row.external_source, metaAttribution: Object.keys(attribution).length ? attribution : null });
    const externalSource = String(row.external_source || retained.external_source || '').trim().toLowerCase(); const isMeta = originRecord.lead_origin === 'meta'; const isWebsite = !isMeta && (externalSource.includes('website') || /website|web form/i.test(String(row.lead_source || '')));
    const origin = isMeta ? 'meta' : isWebsite ? 'website' : externalSource ? 'other' : 'manual'; const fallbackLabel = isMeta ? 'Meta - Lead Ads' : isWebsite ? 'Website enquiry' : (row.lead_source || originRecord.lead_origin_label || 'Manual / CRM');
    const staging = isMeta ? await getMetaLeadStagingForLeadSource(workspace, { stagingId: leadSourceValue(retained.meta_staging_id, attribution.staging_id), externalLeadId: leadSourceValue(row.external_lead_id, retained.external_lead_id, attribution.external_lead_id) }) : null;
    const pick = (...values) => leadSourceValue(...values); const sourceLabel = pick(staging?.source_label, attribution.source, fallbackLabel) || fallbackLabel; const originalPayload = staging?.raw_payload || retained.meta_raw_payload || null;
    const contact = { internal_crm_id: row.legacy_id || null, meta_lead_id: isMeta ? pick(staging?.external_lead_id, row.external_lead_id, retained.external_lead_id) : '', full_name: pick(staging?.full_name, row.full_name, row.customer_name), phone: pick(staging?.phone, row.phone, row.customer_phone), whatsapp_number: pick(staging?.whatsapp_number, row.whatsapp_number, row.customer_whatsapp_number), email: pick(staging?.email, row.email, row.customer_email), city: pick(staging?.city, customerMetadata.city, row.city), country: pick(staging?.country, retained.country), area: pick(staging?.area, row.area, retained.area), active_contact: pick(staging?.active_contact, retained.active_contact), consent_status: pick(staging?.consent_status, retained.consent_status) };
    const dataQuality = { original_phone: pick(staging?.phone, row.phone), normalized_phone: pick(staging?.normalized_phone, retained.normalized_phone), phone_validation_status: pick(staging?.phone_validation_status, retained.phone_validation_status), phone_validation_reason: pick(staging?.phone_validation_reason, retained.phone_validation_reason), duplicate_status: pick(staging?.duplicate_status, retained.duplicate_status), duplicate_review_status: pick(staging?.duplicate_review_status, retained.duplicate_review_status), matching_record: pick(staging?.duplicate_match_name, staging?.duplicate_match_lead_id, staging?.duplicate_match_staging_name), duplicate_reason: pick(staging?.duplicate_reason, retained.duplicate_reason) };
    const qualification = { interested_in: pick(staging?.interested_in, staging?.interest_category, row.interested_in, retained.interested_in), property_type: pick(staging?.property_type, row.property_type, retained.property_type), residential_property_type: pick(staging?.residential_property_type, retained.residential_property_type), commercial_property_type: pick(staging?.commercial_property_type, retained.commercial_property_type), residential_budget: pick(staging?.residential_budget, retained.residential_budget), commercial_budget: pick(staging?.commercial_budget, retained.commercial_budget), budget: pick(staging?.budget, row.budget, retained.budget), residential_investment_purpose: pick(staging?.residential_investment_purpose, retained.residential_investment_purpose), commercial_investment_purpose: pick(staging?.commercial_investment_purpose, retained.commercial_investment_purpose), purpose: pick(staging?.purpose, row.purpose, retained.purpose), investment_type: pick(staging?.investment_type, retained.investment_type), down_payment: pick(staging?.down_payment, retained.down_payment), preferred_contact_method: pick(staging?.preferred_contact_method, retained.preferred_contact_method), payment_preference: pick(staging?.payment_preference, retained.payment_preference), buying_timeline: pick(staging?.buying_timeline, staging?.purchase_timeline, row.buying_timeline, retained.buying_timeline), site_visit_interest: pick(staging?.site_visit_interest, retained.site_visit_interest) };
    const sourceAttribution = { source_channel: pick(staging?.source_channel, attribution.source_channel, retained.source_channel), source_medium: pick(staging?.source_medium, attribution.source_medium, retained.source_medium), platform: pick(staging?.platform, attribution.platform, retained.platform), form_name: pick(staging?.form_name, attribution.form_name, retained.source_form_name, retained.source_form), form_id: pick(staging?.form_id, attribution.form_id, retained.form_id), campaign_name: pick(staging?.campaign_name, attribution.campaign_name, retained.campaign_name), campaign_id: pick(staging?.campaign_id, attribution.campaign_id, retained.campaign_id), adset_name: pick(staging?.adset_name, attribution.adset_name, retained.adset_name), adset_id: pick(staging?.adset_id, attribution.adset_id, retained.adset_id), ad_name: pick(staging?.ad_name, attribution.ad_name, retained.ad_name), ad_id: pick(staging?.ad_id, attribution.ad_id, retained.ad_id), page_id: pick(staging?.page_id, attribution.page_id, retained.page_id), ingested_via: pick(staging?.ingested_via, attribution.ingested_via) };
    const crmProcessing = { review_status: pick(staging?.review_status), crm_delivery: row.legacy_id ? 'Sent to CRM' : 'Not sent', crm_lead_id: row.legacy_id || null, assigned_sales_agent: row.assigned_agent || 'Unassigned', assigned_team: row.assigned_team || 'Not assigned', crm_status: row.lead_status || row.customer_status || 'Not set', crm_priority: row.priority || 'Not set', crm_tags: [...(row.is_new ? ['New'] : []), ...normalizeTags(stripNewTags(leadMetadata.tags))], received_at: pick(staging?.submitted_at, attribution.received_at, row.received_at, row.created_at), reviewed_by: pick(staging?.reviewer_name), reviewed_at: pick(staging?.reviewed_at), crm_sent_at: pick(staging?.crm_sent_at), last_updated: row.updated_at || null };
    const hasLinkedMetaSnapshot = Boolean(staging || retained.meta_staging_id || retained.meta_raw_payload || Object.keys(attribution).length); const availability = isMeta ? (staging ? 'available' : hasLinkedMetaSnapshot ? 'partial' : 'not_captured') : (row.lead_source || row.external_source || Object.keys(retained).length ? 'available' : 'not_captured');
    return { origin, origin_label: sourceLabel, availability, lead_and_contact: contact, data_quality: dataQuality, qualification, attribution: sourceAttribution, crm_processing: crmProcessing, original_payload: originalPayload ? redactLeadSourcePayload(parseNestedMetaPayload(originalPayload)) : null, capabilities: { has_payload: Boolean(originalPayload), can_view_payload: Boolean(originalPayload), payload_redacted: true } };
  }

  async function createFollowUpNotification(workspace, followUpId, assignedAgentId, eventKey, followUp) {
    const userId = await resolveUserId(workspace, assignedAgentId); if (!userId || !followUpId) return;
    const definition = await sql.query('SELECT event_name FROM crm.notification_definitions WHERE event_key=$1 LIMIT 1', [eventKey]); if (!definition[0]) return;
    const setting = await sql.query('SELECT in_app_enabled FROM crm.notification_settings WHERE user_id=$1 AND event_key=$2 LIMIT 1', [userId, eventKey]); if (setting[0] && setting[0].in_app_enabled === false) return;
    let personal = [];
    try { personal = await sql.query("SELECT preference_value->>$2 AS enabled FROM crm.user_preferences WHERE user_id=$1 AND preference_key='notifications' LIMIT 1", [userId, eventKey]); } catch (error) { if (!(error?.code === '42P01' && String(error.message || '').includes('user_preferences'))) throw error; }
    if (personal[0]?.enabled === 'false') return;
    const customer = followUp?.customer_name || followUp?.lead_name || 'Customer';
    const type = followUp?.follow_up_type || 'Follow-up';
    const due = followUp?.due_date ? ` due ${followUp.due_date}${followUp.due_time ? ` at ${followUp.due_time}` : ''}` : '';
    const copy = eventKey === 'follow_up_overdue' ? `${customer} - ${type} is overdue.` : eventKey === 'follow_up_completed' ? `${customer} - ${type} was completed.` : `${customer} - ${type} scheduled${due}.`;
    const title = eventKey === 'follow_up_overdue' ? 'Follow-up overdue' : eventKey === 'follow_up_completed' ? 'Follow-up completed' : 'Follow-up scheduled';
    const notification = await sql.query(`INSERT INTO crm.notifications (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key)
      VALUES ($1,$2,$3,$4,'follow_up',$5,$6)
      ON CONFLICT (user_id,dedupe_key) DO UPDATE SET
        event_key=EXCLUDED.event_key,title=EXCLUDED.title,message=EXCLUDED.message,
        related_entity_type=EXCLUDED.related_entity_type,related_entity_id=EXCLUDED.related_entity_id,
        is_read=false,read_at=NULL,created_at=now()
      WHERE crm.notifications.is_read
        OR crm.notifications.title IS DISTINCT FROM EXCLUDED.title
        OR crm.notifications.message IS DISTINCT FROM EXCLUDED.message
      RETURNING id`, [userId, eventKey, title, copy, followUpId, `${eventKey}:${followUpId}:${followUp?.due_date}:${followUp?.due_time}`]);
    if (notification[0]) {
      const devices = await listMobilePushTokens(workspace, userId);
      sendExpoPushMessages(devices.map(device => ({ to: device.token, title, body: copy, data: { route: '/(tabs)/follow-ups', notificationId: notification[0].id, entityId: followUpId } }))).catch(error => console.error('Mobile push delivery failed:', error.message));
      const subscriptions = await listWebPushSubscriptions(workspace, assignedAgentId);
      sendWebPushMessages(subscriptions, { title, body: copy, priority: 'high', data: { route: '/follow-ups', notificationId: notification[0].id, entityId: followUpId } }).catch(error => console.error('Browser push delivery failed:', error.message));
    }
  }

  async function createNewLeadNotifications(workspace, leadDbId, lead, assignedAgentId, source = 'Meta Lead Ads', relatedEntityType = 'lead') {
    if (!leadDbId || !lead) return;
    const definition = await sql.query('SELECT event_key FROM crm.notification_definitions WHERE event_key=$1 AND is_active=true LIMIT 1', ['new_lead_received']);
    if (!definition[0]) return;
    let recipients = [];
    if (assignedAgentId) {
      const assigned = await resolveUserId(workspace, assignedAgentId);
      if (assigned) recipients = [assigned];
    } else {
      const rows = await sql.query("SELECT id FROM crm.users WHERE workspace_id=$1 AND status='active' AND role_key IN ('sales_manager','super_admin') AND deleted_at IS NULL", [workspace]);
      recipients = rows.map(row => row.id);
    }
    const dedupeKey = `new_lead_received:${leadDbId}`;
    for (const userId of recipients) {
      const setting = await sql.query('SELECT in_app_enabled FROM crm.notification_settings WHERE user_id=$1 AND event_key=$2 LIMIT 1', [userId, 'new_lead_received']);
      if (setting[0]?.in_app_enabled === false) continue;
      let personal = [];
      try { personal = await sql.query("SELECT preference_value->>$2 AS enabled FROM crm.user_preferences WHERE user_id=$1 AND preference_key='notifications' LIMIT 1", [userId, 'new_lead_received']); } catch (error) { if (!(error?.code === '42P01' && String(error.message || '').includes('user_preferences'))) throw error; }
      if (personal[0]?.enabled === 'false') continue;
      const assignment = assignedAgentId ? `assigned to ${lead.assigned_agent || 'an advisor'}` : 'currently unassigned';
      const message = `${lead.full_name || 'A new lead'} received from ${source}; ${assignment}.`;
      const notification = await sql.query(`INSERT INTO crm.notifications (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key) VALUES ($1,'new_lead_received',$2,$3,$4,$5,$6) ON CONFLICT (user_id,dedupe_key) DO NOTHING RETURNING id`, [userId, 'New lead received', message, relatedEntityType, leadDbId, dedupeKey]);
      if (notification[0]) {
        const devices = await listMobilePushTokens(workspace, userId);
        const route = '/(tabs)/leads';
        sendExpoPushMessages(devices.map(device => ({ to: device.token, title: 'New lead received', body: message, data: { route, notificationId: notification[0].id, entityId: leadDbId } }))).catch(error => console.error('Mobile push delivery failed:', error.message));
        const subscriptions = await listWebPushSubscriptions(workspace, userId);
        sendWebPushMessages(subscriptions, { title: 'New lead received', body: message, priority: 'high', data: { route: relatedEntityType === 'meta_lead_staging' ? '/meta-inbox' : '/leads', notificationId: notification[0].id, entityId: leadDbId } }).catch(error => console.error('Browser push delivery failed:', error.message));
      }
    }
  }

  async function createOpportunityNotInterestedNotifications(workspace, leadDbId, lead, actor) {
    if (!leadDbId || !lead) return;
    const definition = await sql.query("SELECT event_key FROM crm.notification_definitions WHERE event_key='opportunity_not_interested' AND is_active=true LIMIT 1");
    if (!definition[0]) return;
    const recipients = new Set();
    const assignedId = await resolveUserId(workspace, lead.assigned_agent_id);
    if (assignedId) recipients.add(assignedId);
    const teamId = await resolveTeamId(workspace, lead.assigned_team_id);
    const managerRows = await sql.query("SELECT id FROM crm.users WHERE workspace_id=$1 AND status='active' AND deleted_at IS NULL AND (role_key='super_admin' OR (role_key='sales_manager' AND ($2::uuid IS NULL OR team_id=$2)))", [workspace, teamId]);
    managerRows.forEach(row => recipients.add(row.id));
    const dedupeKey = `opportunity_not_interested:${leadDbId}:${lead.lifecycle_version || 1}`;
    for (const userId of recipients) {
      const setting = await sql.query("SELECT in_app_enabled FROM crm.notification_settings WHERE user_id=$1 AND event_key='opportunity_not_interested' LIMIT 1", [userId]);
      if (setting[0]?.in_app_enabled === false) continue;
      let personal = [];
      try { personal = await sql.query("SELECT preference_value->>'opportunity_not_interested' AS enabled FROM crm.user_preferences WHERE user_id=$1 AND preference_key='notifications' LIMIT 1", [userId]); } catch (error) { if (!(error?.code === '42P01' && String(error.message || '').includes('user_preferences'))) throw error; }
      if (personal[0]?.enabled === 'false') continue;
      const message = `${lead.full_name || 'A lead'} was marked Not Interested${actor?.full_name ? ` by ${actor.full_name}` : ''}.`;
      const notification = await sql.query(`INSERT INTO crm.notifications (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key) VALUES ($1,'opportunity_not_interested',$2,$3,'lead',$4,$5) ON CONFLICT (user_id,dedupe_key) DO NOTHING RETURNING id`, [userId, 'Lead marked Not Interested', message, leadDbId, dedupeKey]);
      if (!notification[0]) continue;
      const devices = await listMobilePushTokens(workspace, userId);
      sendExpoPushMessages(devices.map(device => ({ to: device.token, title: 'Lead marked Not Interested', body: message, data: { route: '/(tabs)/leads', notificationId: notification[0].id, entityId: leadDbId } }))).catch(error => console.error('Mobile push delivery failed:', error.message));
      const subscriptions = await listWebPushSubscriptions(workspace, userId);
      sendWebPushMessages(subscriptions, { title: 'Lead marked Not Interested', body: message, priority: 'high', data: { route: '/leads', notificationId: notification[0].id, entityId: leadDbId } }).catch(error => console.error('Browser push delivery failed:', error.message));
    }
  }

  async function createLeadReassignmentNotification(workspace, leadDbId, lead, assignedAgentId, previousAgentName, actor, reason = '') {
    const userId = await resolveUserId(workspace, assignedAgentId);
    if (!userId || !leadDbId || !lead || !previousAgentName) return;
    const definition = await sql.query("SELECT event_key FROM crm.notification_definitions WHERE event_key='lead_reassigned' AND is_active=true LIMIT 1");
    if (!definition[0]) return;
    const setting = await sql.query("SELECT in_app_enabled FROM crm.notification_settings WHERE user_id=$1 AND event_key='lead_reassigned' LIMIT 1", [userId]);
    if (setting[0]?.in_app_enabled === false) return;
    const message = `${lead.full_name || 'A lead'} was reassigned to you from ${previousAgentName} by ${actor?.full_name || 'a manager'}${reason ? ` (${reason})` : ''}.`;
    const dedupeKey = `lead_reassigned:${leadDbId}:${lead.last_assignment_at || Date.now()}`;
    const notification = await sql.query(`INSERT INTO crm.notifications (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key) VALUES ($1,'lead_reassigned',$2,$3,'lead',$4,$5) ON CONFLICT (user_id,dedupe_key) DO NOTHING RETURNING id`, [userId, 'Lead reassigned to you', message, leadDbId, dedupeKey]);
    if (!notification[0]) return;
    const devices = await listMobilePushTokens(workspace, userId);
    sendExpoPushMessages(devices.map(device => ({ to: device.token, title: 'Lead reassigned to you', body: message, data: { route: '/(tabs)/my-leads', notificationId: notification[0].id, entityId: leadDbId } }))).catch(error => console.error('Mobile push delivery failed:', error.message));
    const subscriptions = await listWebPushSubscriptions(workspace, assignedAgentId);
    sendWebPushMessages(subscriptions, { title: 'Lead reassigned to you', body: message, priority: 'high', data: { route: '/my-leads', notificationId: notification[0].id, entityId: leadDbId } }).catch(error => console.error('Browser push delivery failed:', error.message));
  }

  async function createFollowUp(workspace, actor, input) {
    if (!actor || (actor.workspace_id && actor.workspace_id !== workspace)) return null;
    const task = taskContext(input);
    assertManagerRemarksAccess(task, actor);
    const requestedNote = input.notes ?? input.note;
    // A user deliberately saving a task or genuine note is work; merely
    // creating an automatic reminder or changing a due date is not.
    const recordedWork = input.source !== 'follow-up-tag' && !isScheduleOnlyMeeting({ activity_type: task.task_type, metadata: metadataForTask(task) }) && Boolean(input.task_type || input.activity_type || input.current_task_type || String(requestedNote || '').trim());
    const normalizedNote = requestedNote === undefined ? undefined : messageFormat.normalizeTaskNote(task, requestedNote);
    input = {
      ...input,
      ...metadataForTask(task),
      follow_up_type: task.next_task_type || canonicalTaskType(input.follow_up_type || input.type, 'Follow-ups'),
      ...(normalizedNote === undefined ? {} : { note: normalizedNote, notes: normalizedNote })
    };
    let customer = input.customer_id ? await getCustomer(workspace, input.customer_id) : null;
    const lead = input.lead_id ? await getLead(workspace, input.lead_id) : null;
    if ((input.customer_id && !customer) || (input.lead_id && !lead)) return null;
    if (customer && lead && customer.lead_id !== lead.id) return null;
    const parent = customer || lead;
    if (statusTags.isTerminal(parent?.customer_status || parent?.status, parent?.tags)) throw new Error('Closed opportunity cannot have active follow-ups');
    if (!canViewOwnedRecord(actor, parent) || !parent.assigned_agent_id) return null;
    if (input.assigned_agent_id && input.assigned_agent_id !== parent.assigned_agent_id) return null;
    const agent = await findUser(workspace, parent.assigned_agent_id);
    if (!agent || agent.status !== 'active' || !['sales_agent','sales_manager'].includes(agent.role)) return null;
    if (!customer) customer = await convertLeadToCustomer(workspace, lead.id, actor);
    if (!customer || customer.assigned_agent_id !== parent.assigned_agent_id) return null;
    const customerId = await resolveCustomerId(workspace, customer.id);
    const leadId = await resolveLeadId(workspace, customer.lead_id);
    const agentId = await resolveUserId(workspace, customer.assigned_agent_id);
    const teamId = await resolveTeamId(workspace, customer.assigned_team_id);
    const existing = await sql.query(`SELECT id,legacy_id FROM crm.follow_ups
      WHERE workspace_id=$1 AND deleted_at IS NULL AND (customer_id=$3 OR (customer_id IS NULL AND lead_id=$2))
      AND (lead_id IS NULL OR lead_id=$2) AND assigned_agent_id=$4 AND assigned_team_id IS NOT DISTINCT FROM $5::uuid
      AND metadata->>'consolidated_into' IS NULL AND NOT cancelled_by_closure
      AND ($6::boolean=false OR status NOT IN ('Completed','Cancelled'))
      ORDER BY CASE WHEN status IN ('Completed','Cancelled') THEN 1 ELSE 0 END,due_at,created_at LIMIT 1`, [workspace,leadId,customerId,agentId,teamId,customer.lifecycle_version>0]);
    if (existing[0]) {
      await updateFollowUp(workspace,existing[0].legacy_id || existing[0].id,actor,{...input,reopen:true},{recordedWork});
      await pipeline.consolidate(workspace,actor,existing[0].id);
      return getFollowUp(workspace,existing[0].legacy_id || existing[0].id);
    }
    // All creation routes use this key, so concurrent saves share the existing unique constraint.
    const tombstones = await sql.query('SELECT id FROM crm.follow_ups WHERE workspace_id=$1 AND customer_id=$2 AND cancelled_by_closure LIMIT 1',[workspace,customerId]);
    const legacyId = tombstones.length ? `followup_customer_${customerId}_v${customer.lifecycle_version}` : `followup_customer_${customerId}`;
    const dueAt = timestampValue(`${input.due_date}T${input.due_time}:00+05:00`);
    await sql.query(`INSERT INTO crm.follow_ups (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,follow_up_type,due_at,priority,status,notes,metadata,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Pending',$10,$11::jsonb,$12)
      ON CONFLICT (workspace_id,legacy_id) DO UPDATE SET due_at=EXCLUDED.due_at,status='Rescheduled',completed_at=NULL,deleted_at=NULL,
        assigned_agent_id=EXCLUDED.assigned_agent_id,assigned_team_id=EXCLUDED.assigned_team_id,
        notes=EXCLUDED.notes,follow_up_type=EXCLUDED.follow_up_type,priority=EXCLUDED.priority,updated_at=now(),
        metadata=crm.follow_ups.metadata || EXCLUDED.metadata || jsonb_build_object('reschedule_history',
          coalesce(crm.follow_ups.metadata->'reschedule_history','[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'fromDate',to_char(crm.follow_ups.due_at AT TIME ZONE 'Asia/Karachi','YYYY-MM-DD'),
            'fromTime',to_char(crm.follow_ups.due_at AT TIME ZONE 'Asia/Karachi','HH24:MI'),
            'toDate',EXCLUDED.metadata->>'due_date','toTime',EXCLUDED.metadata->>'due_time','reason','Schedule updated.','createdAt',now())))`,
      [workspace,legacyId,leadId,customerId,agentId,teamId,input.follow_up_type || input.type || 'General Follow-up',dueAt,input.priority || 'Medium',input.notes || input.note || null,JSON.stringify(input),await resolveUserId(workspace,actor.id)]);
    const followUpId = await resolveFollowUpId(workspace,legacyId);
    await pipeline.consolidate(workspace,actor,followUpId);
    await insertAudit(workspace,actor,'follow_up_created','follow_up',followUpId,input);
    await enqueueOutbox(workspace,'follow_up_created','follow_up',followUpId,{legacy_id:legacyId});
    const recordedType = recordedWork ? (task.task_type || 'Note added') : '';
    await pipeline.recordActivity(workspace,actor,{leadId,customerId,type:recordedType || 'Follow-up scheduled',description:input.notes || `Next contact: ${input.due_date} at ${input.due_time}.`,metadata:metadataForTask(task)});
    await pipeline.refreshNextAction(workspace,leadId,customerId);
    const created = await getFollowUp(workspace,legacyId);
    await createFollowUpNotification(workspace,followUpId,agentId,'follow_up_due',created);
    if (recordedType && isWorkActivity({activity_type: recordedType,description:input.notes,metadata:metadataForTask(task)})) await markOpportunityWorked(workspace, customer.lead_id, actor, 'follow_up_scheduled');
    return getFollowUp(workspace, legacyId);
  }

  async function updateFollowUp(workspace, identifier, actor, patch, { recordedWork = patch.source !== 'follow-up-tag' && Boolean(patch.task_type || patch.activity_type || patch.current_task_type || String(patch.notes || '').trim()) } = {}) {
    const id=await resolveFollowUpId(workspace,identifier); if(!id)return null;
    const current=await getFollowUp(workspace,identifier); if (!current || !canViewOwnedRecord(actor,current)) return null;
    const task = taskContext(patch, { inferNextTaskType: Boolean(patch.reopen) });
    assertManagerRemarksAccess(task, actor);
    const taskMetadata = metadataForTask(task);
    const normalizedNotes = patch.notes === undefined ? undefined : messageFormat.normalizeTaskNote(task, patch.notes);
    const fields=[];const params=[];const assign=(column,value)=>{params.push(value);fields.push(`${column}=$${params.length}`)};
    const metadata=replaceTaskMetadata(current,task);
    if(task.next_task_type)assign('follow_up_type',task.next_task_type);
    if(patch.due_date!==undefined||patch.due_time!==undefined){
      metadata.due_date=patch.due_date||current.due_date; metadata.due_time=patch.due_time||current.due_time;
      const dueAt=new Date(`${metadata.due_date}T${metadata.due_time}:00+05:00`).toISOString();
      assign('due_at',dueAt);
      if(patch.reopen || !['Completed','Cancelled'].includes(current.lifecycle_status))assign('status','Rescheduled');
      if(patch.reopen)assign('completed_at',null);
      const history={fromDate:current.due_date,fromTime:current.due_time,toDate:metadata.due_date,toTime:metadata.due_time,reason:patch.reason||'Schedule updated.',createdAt:new Date().toISOString(),changedBy:actor.id};
      metadata.reschedule_history=[...(current.reschedule_history||[]),history];metadata.rescheduled_from_date=current.due_date;metadata.reschedule_reason=history.reason;
    }
    if(patch.priority!==undefined)assign('priority',patch.priority);
    if(patch.notes!==undefined)assign('notes',normalizedNotes);
    const recordedType = recordedWork && !isScheduleOnlyMeeting({ activity_type: task.task_type, metadata: taskMetadata }) ? (task.task_type || 'Note added') : '';
    const summary={...activitySummary(recordedType || 'Follow-up updated',normalizedNotes||patch.reason||'Follow-up details updated.',actor),...taskMetadata};
    assign('metadata',JSON.stringify({...metadata,...summary}));
    params.push(id);await sql.query(`UPDATE crm.follow_ups SET ${fields.join(',')},updated_at=now() WHERE id=$${params.length}`,params);
    await sql.query('INSERT INTO crm.follow_up_activities (follow_up_id,actor_user_id,activity_type,description,metadata) VALUES ($1,$2,$3,$4,$5::jsonb)',[id,await resolveUserId(workspace,actor.id),recordedType || 'Follow-up updated',summary.last_activity_description,JSON.stringify(taskMetadata)]);
    await pipeline.recordActivity(workspace,actor,{leadId:await resolveLeadId(workspace,current.lead_id),customerId:await resolveCustomerId(workspace,current.customer_id),type:summary.last_activity_type,description:summary.last_activity_description,metadata:taskMetadata});
    await pipeline.refreshNextAction(workspace,await resolveLeadId(workspace,current.lead_id),await resolveCustomerId(workspace,current.customer_id));
    await sql.query("UPDATE crm.notifications SET is_read=true WHERE related_entity_id=$1 AND event_key='follow_up_overdue'",[id]);
    await insertAudit(workspace,actor,'follow_up_updated','follow_up',id,patch.notes === undefined ? patch : { ...patch, notes: normalizedNotes });
    if (recordedType && isWorkActivity({activity_type: recordedType,description:normalizedNotes,metadata:taskMetadata})) await markOpportunityWorked(workspace, current.lead_id, actor, 'follow_up_updated');
    return getFollowUp(workspace,identifier);
  }

  async function saveFirstTaskCentre(workspace, recordKind, identifier, actor, input = {}, command = {}) {
    const customer = recordKind === 'customer' ? await getCustomer(workspace, identifier) : null;
    const leadIdentifier = customer?.lead_id || (recordKind === 'lead' ? identifier : null);
    const lead = leadIdentifier ? await getLead(workspace, leadIdentifier) : null;
    if (!lead || (recordKind === 'customer' && !customer)) return null;
    if (!canViewOwnedRecord(actor, lead) || (customer && !canViewOwnedRecord(actor, customer))) {
      throw createFollowUpDomainError('FOLLOW_UP_SCOPE_DENIED');
    }
    const leadId = await resolveLeadId(workspace, lead.id);
    return saveFollowUpTaskCentre(workspace, null, actor, input, {
      ...command, initialLeadId: leadId, initialCustomerId: customer ? await resolveCustomerId(workspace, customer.id) : null
    });
  }

  async function saveFollowUpTaskCentre(workspace, identifier, actor, input = {}, command = {}) {
    const initial = Boolean(command.initialLeadId);
    let id = initial ? null : await resolveFollowUpId(workspace, identifier);
    const actorId = await resolveUserId(workspace, actor?.id);
    const actorTeamId = initial ? await resolveTeamId(workspace, actor?.team_id) : null;
    if ((!id && !initial) || !actorId) return null;

    let validated;
    try {
      const idempotencyKey = normalizeFollowUpIdempotencyKey(command.idempotencyKey, { required: false });
      const requestHash = idempotencyKey ? hashFollowUpCommandRequest(input) : '';
      const expectedUpdatedAt = String(command.expectedUpdatedAt || input.expected_updated_at || '').trim();
      if (expectedUpdatedAt && Number.isNaN(Date.parse(expectedUpdatedAt))) throw new Error('expected_updated_at must be a valid timestamp.');
      const context = taskCentreContext(input);
      const { recent, selectedNext, terminal } = context;
      assertManagerRemarksAccess(recent, actor);
      if (!terminal) assertManagerRemarksAccess(selectedNext, actor);
      const recentInput = input.recent;
      const nextInput = terminal ? {} : input.next;
      const recentRawNote = recentInput.notes ?? recentInput.note ?? '';
      const nextRawNote = nextInput.notes ?? nextInput.note ?? nextInput.next_task_notes ?? '';
      if (!String(recentRawNote).trim() && recent.task_type !== 'Message') throw new Error('Recent Task notes are required.');
      if (!terminal && !String(nextRawNote).trim() && selectedNext.task_type !== 'Message') throw new Error('Next Pending Task notes are required.');
      const recentNote = messageFormat.normalizeTaskNote(recent, String(recentRawNote).slice(0, 2000));
      const nextNote = terminal ? '' : messageFormat.normalizeTaskNote(selectedNext, String(nextRawNote).slice(0, 2000));
      const dueDate = String(nextInput.due_date ?? nextInput.next_due_date ?? '').trim();
      const dueTime = String(nextInput.due_time ?? nextInput.next_due_time ?? '').trim();
      const schedule = terminal || initial ? null : validateFollowUpSchedule(dueDate, dueTime);
      validated = { ...context, idempotencyKey, requestHash, expectedUpdatedAt, recentInput, nextInput, recentNote, nextNote, dueDate, dueTime, schedule };
    } catch (error) {
      if (error instanceof FollowUpDomainError) throw error;
      throw createFollowUpDomainError('FOLLOW_UP_VALIDATION_FAILED', error.message || undefined, { cause: error });
    }
    const { recent, next, selectedNext, terminal, terminalStatus, terminalDisposition, temperature, evidenceIds, successfulContact, idempotencyKey, requestHash, expectedUpdatedAt, recentInput, nextInput, recentNote, nextNote, dueDate, dueTime } = validated;
    let { schedule } = validated;

    const saved = await repositoryTransaction(async tx => {
      if (initial) {
        const leadRows = await tx.query(`SELECT l.*,s.name AS lead_status FROM crm.leads l
          LEFT JOIN crm.lead_statuses s ON s.id=l.status_id AND s.workspace_id=l.workspace_id
          WHERE l.workspace_id=$1 AND l.id=$2 AND l.deleted_at IS NULL FOR UPDATE OF l`, [workspace, command.initialLeadId]);
        const lead = leadRows[0];
        if (!lead) throw createFollowUpDomainError('FOLLOW_UP_NOT_FOUND', 'Lead not found.');
        if ((actor.role === 'sales_agent' && String(lead.assigned_agent_id) !== String(actorId))
          || (isSalesManagerScopeRole(actor.role) && !hasCompanyDataAccess(actor)
            && String(lead.assigned_team_id) !== String(actorTeamId))
          || !lead.assigned_agent_id) {
          throw createFollowUpDomainError('FOLLOW_UP_SCOPE_DENIED');
        }
        if (idempotencyKey) {
          const replay = (await tx.query(`SELECT r.*,f.lead_id FROM crm.follow_up_command_receipts r
            JOIN crm.follow_ups f ON f.id=r.follow_up_id
            WHERE r.workspace_id=$1 AND r.actor_user_id=$2 AND r.command_type='task_centre_create'
              AND r.idempotency_key=$3 FOR UPDATE OF r`, [workspace, actorId, idempotencyKey]))[0];
          if (replay) {
            if (String(replay.lead_id) !== String(lead.id) || replay.request_hash !== requestHash) {
              throw createFollowUpDomainError('IDEMPOTENCY_KEY_REUSED');
            }
            if (replay.status === 'completed') {
              await tx.query(`UPDATE crm.follow_up_command_receipts SET replay_count=replay_count+1,
                last_replayed_at=now() WHERE id=$1`, [replay.id]);
              return { ...valueObject(replay.response_body), idempotentReplay: true, receiptId: replay.id };
            }
          }
        }
        if (statusTags.isTerminal(lead.lead_status, valueObject(lead.metadata).tags)) {
          throw createFollowUpDomainError('FOLLOW_UP_CLOSED', 'This opportunity is closed.');
        }
        if (!terminal) {
          try { schedule = validateFollowUpSchedule(dueDate, dueTime); }
          catch (error) { throw createFollowUpDomainError('FOLLOW_UP_VALIDATION_FAILED', error.message, { cause: error }); }
        }
        let customerRows = await tx.query(`SELECT * FROM crm.customers
          WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL FOR UPDATE`, [workspace, lead.id]);
        if (command.initialCustomerId && String(customerRows[0]?.id) !== String(command.initialCustomerId)) {
          throw createFollowUpDomainError('FOLLOW_UP_CHANGED', 'The customer relationship changed. Reload this lead.');
        }
        if (!customerRows[0]) {
          const inserted = await tx.query(`INSERT INTO crm.customers
            (workspace_id,legacy_id,lead_id,full_name,email,phone,whatsapp_number,customer_status,
              assigned_agent_id,assigned_team_id,created_by,metadata)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
            ON CONFLICT (lead_id) DO NOTHING RETURNING *`,
          [workspace, `customer_${crypto.randomUUID()}`, lead.id, lead.full_name, lead.email,
            lead.phone, lead.whatsapp_number, lead.lead_status || 'New', lead.assigned_agent_id,
            lead.assigned_team_id, actorId, JSON.stringify(valueObject(lead.metadata))]);
          customerRows = inserted[0] ? inserted : await tx.query(`SELECT * FROM crm.customers
            WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL FOR UPDATE`, [workspace, lead.id]);
        }
        const customer = customerRows[0];
        if (!customer || String(customer.assigned_agent_id) !== String(lead.assigned_agent_id)
          || String(customer.assigned_team_id) !== String(lead.assigned_team_id)) {
          throw createFollowUpDomainError('FOLLOW_UP_CHANGED', 'The customer assignment changed. Reload this lead.');
        }
        const active = (await tx.query(`SELECT id,legacy_id FROM crm.follow_ups
          WHERE workspace_id=$1 AND (lead_id=$2 OR customer_id=$3) AND deleted_at IS NULL
            AND status NOT IN ('Completed','Cancelled') AND cancelled_by_closure=false
            AND coalesce(metadata->>'consolidated_into','')=''
          LIMIT 1 FOR UPDATE`, [workspace, lead.id, customer.id]))[0];
        if (active) {
          throw createFollowUpDomainError('FOLLOW_UP_CHANGED', 'This lead already has a task. Open its Task Centre.',
            { details: { current: { id: active.legacy_id || active.id } } });
        }
        const owner = (await tx.query(`SELECT id,status,role_key FROM crm.users
          WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL`, [workspace, lead.assigned_agent_id]))[0];
        if (!owner || owner.status !== 'active' || !['sales_agent','sales_manager'].includes(owner.role_key)) {
          throw createFollowUpDomainError('FOLLOW_UP_VALIDATION_FAILED', 'Assign an active sales advisor before creating a task.');
        }
        const initialDueAt = terminal ? new Date().toISOString() : schedule.due_at;
        const tombstone = !terminal && (await tx.query(`SELECT id FROM crm.follow_ups
          WHERE workspace_id=$1 AND customer_id=$2 AND cancelled_by_closure LIMIT 1`, [workspace, customer.id]))[0];
        // Share the existing creation key with the legacy scheduler. A completed
        // task can be reused; a live task is a conflict, never another reminder.
        const legacyId = terminal ? `followup_customer_${customer.id}_closed_${crypto.randomUUID()}`
          : `followup_customer_${customer.id}${tombstone ? `_v${lead.lifecycle_version}` : ''}`;
        const inserted = await tx.query(`INSERT INTO crm.follow_ups
          (workspace_id,legacy_id,lead_id,customer_id,assigned_agent_id,assigned_team_id,
            follow_up_type,due_at,priority,status,notes,metadata,created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Pending',$10,'{}'::jsonb,$11)
          ON CONFLICT (workspace_id,legacy_id) DO UPDATE SET
            status='Pending',completed_at=NULL,due_at=EXCLUDED.due_at,
            follow_up_type=EXCLUDED.follow_up_type,notes=EXCLUDED.notes,
            assigned_agent_id=EXCLUDED.assigned_agent_id,assigned_team_id=EXCLUDED.assigned_team_id,
            updated_at=now()
          WHERE crm.follow_ups.deleted_at IS NULL
            AND crm.follow_ups.status IN ('Completed','Cancelled')
            AND NOT crm.follow_ups.cancelled_by_closure
          RETURNING id`,
        [workspace, legacyId, lead.id, customer.id,
          lead.assigned_agent_id, lead.assigned_team_id, terminal ? recent.task_type : selectedNext.task_type,
          initialDueAt, nextInput.priority || 'Medium', recentNote, actorId]);
        if (!inserted[0]) {
          throw createFollowUpDomainError('FOLLOW_UP_CHANGED', 'This lead already has a task. Open its Task Centre.');
        }
        id = inserted[0].id;
      } else {
        // Lock the relationship lead before the follow-up. Reassignments lock
        // the same lead before moving customer and follow-up ownership.
        await tx.query(`SELECT l.id FROM crm.follow_ups f
          LEFT JOIN crm.customers c ON c.id=f.customer_id AND c.workspace_id=f.workspace_id
          JOIN crm.leads l ON l.id=coalesce(f.lead_id,c.lead_id) AND l.workspace_id=f.workspace_id
          WHERE f.workspace_id=$1 AND f.id=$2 AND f.deleted_at IS NULL
          FOR UPDATE OF l`, [workspace,id]);
      }
      let receipt = null;
      if (idempotencyKey) {
        const insertedReceipts = await tx.query(`INSERT INTO crm.follow_up_command_receipts
          (workspace_id,follow_up_id,actor_user_id,command_type,idempotency_key,request_hash)
          VALUES ($1,$2,$3,$6,$4,$5)
          ON CONFLICT (workspace_id,actor_user_id,command_type,idempotency_key) DO NOTHING
          RETURNING id,follow_up_id,request_hash,status,response_body`, [workspace, id, actorId, idempotencyKey, requestHash, initial ? 'task_centre_create' : 'task_centre_save']);
        receipt = insertedReceipts[0] || (await tx.query(`SELECT id,follow_up_id,request_hash,status,response_body
          FROM crm.follow_up_command_receipts
          WHERE workspace_id=$1 AND actor_user_id=$2 AND command_type=$4 AND idempotency_key=$3
          FOR UPDATE`, [workspace, actorId, idempotencyKey, initial ? 'task_centre_create' : 'task_centre_save']))[0];
        if (!receipt) throw createFollowUpDomainError('FOLLOW_UP_INTERNAL_ERROR');
        if (String(receipt.follow_up_id) !== String(id) || receipt.request_hash !== requestHash) {
          throw createFollowUpDomainError('IDEMPOTENCY_KEY_REUSED');
        }
        if (receipt.status === 'completed') {
          await tx.query(`UPDATE crm.follow_up_command_receipts
            SET replay_count=replay_count+1,last_replayed_at=now() WHERE id=$1`, [receipt.id]);
          return { ...(valueObject(receipt.response_body)), idempotentReplay: true, receiptId: receipt.id };
        }
      }
      const rows = await tx.query(`${followUpSelect} WHERE f.workspace_id=$1 AND f.id=$2 AND f.deleted_at IS NULL FOR UPDATE OF f`, [workspace, id]);
      if (!rows[0]) throw createFollowUpDomainError('FOLLOW_UP_NOT_FOUND');
      const current = followUpRecord(rows[0]);
      const relationshipLeadId = rows[0].relationship_lead_id || rows[0].lead_id;
      const relationshipCustomerId = rows[0].relationship_customer_id || rows[0].customer_id;
      if (!canViewOwnedRecord(actor, current)) throw createFollowUpDomainError('FOLLOW_UP_SCOPE_DENIED');
      if (current.cancelled_by_closure) throw createFollowUpDomainError('FOLLOW_UP_CLOSED', 'Cancelled follow-up cannot be restored; create a new follow-up.');
      if (['Completed', 'Cancelled'].includes(current.lifecycle_status || current.status) || Boolean(current.completed_at)) throw createFollowUpDomainError('FOLLOW_UP_CLOSED', 'This follow-up is closed. Schedule a new follow-up from the customer profile.');
      const storedUpdatedAtMs = new Date(rows[0].updated_at).getTime();
      const expectedUpdatedAtMs = new Date(expectedUpdatedAt).getTime();
      if (!initial && expectedUpdatedAt && (!Number.isFinite(storedUpdatedAtMs) || !Number.isFinite(expectedUpdatedAtMs) || storedUpdatedAtMs !== expectedUpdatedAtMs)) {
        throw createFollowUpDomainError('FOLLOW_UP_CHANGED', undefined, { details: { current: { id: current.id, status: current.status, lifecycle_status: current.lifecycle_status, updated_at: current.updated_at, due_date: current.due_date, due_time: current.due_time } } });
      }

      let stagedEvidence = [];
      if (evidenceIds.length) {
        stagedEvidence = await tx.query(`SELECT id,storage_key FROM crm.follow_up_evidence
          WHERE workspace_id=$1 AND ${initial ? 'lead_id=$2 AND follow_up_id IS NULL' : 'follow_up_id=$2'} AND id=ANY($3::uuid[])
            AND uploaded_by=$4 AND state='staged' AND deleted_at IS NULL AND expires_at>now()
          FOR UPDATE`, [workspace, initial ? relationshipLeadId : id, evidenceIds, actorId]);
        if (stagedEvidence.length !== evidenceIds.length) throw createFollowUpDomainError('FOLLOW_UP_VALIDATION_FAILED', 'Meeting evidence is missing, expired, already used, or outside your access scope.');
      }

      const recentMetadata = metadataForTask(recent);
      const terminalDispositionMetadata = terminalDisposition ? metadataForTask(terminalDisposition) : null;
      const terminalDispositionNote = terminalDisposition ? String(terminalDisposition.notes || '').slice(0, 2000) : '';
      const combinedTaskMetadata = { ...recentMetadata, ...(terminal ? {} : next), ...(receipt?.id ? { command_id: receipt.id } : {}) };
      let metadata = replaceTaskMetadata(valueObject(rows[0].metadata), recent);
      delete metadata.outcome;
      delete metadata.contacted_at;
      if (terminal) {
        metadata = replaceTaskMetadata(metadata, { next_task_type: 'Follow-ups' });
        for (const key of ['next_task_type', 'next_task_action', 'next_task_subtype', 'next_task_channel', 'next_task_outcome', 'next_task_notes']) delete metadata[key];
      } else {
        metadata = replaceTaskMetadata(metadata, next);
        metadata.next_task_notes = nextNote;
        metadata.due_date = dueDate;
        metadata.due_time = dueTime;
        if (!initial) {
          metadata.rescheduled_from_date = current.due_date;
          metadata.rescheduled_from_time = current.due_time;
          metadata.reschedule_reason = 'Task Centre updated.';
          metadata.reschedule_history = [...(current.reschedule_history || []), {
            fromDate: current.due_date,
            fromTime: current.due_time,
            toDate: dueDate,
            toTime: dueTime,
            reason: 'Task Centre updated.',
            changedBy: actor.id,
            createdAt: new Date().toISOString()
          }];
        }
      }
      const contactedAt = successfulContact ? new Date().toISOString() : null;
      if (!terminal && successfulContact) {
        metadata.outcome = 'Contacted';
        metadata.contacted_at = contactedAt;
      }
      const summary = { ...activitySummary(recent.task_type, recentNote, actor), ...combinedTaskMetadata };
      // New means no task has been saved, regardless of the task's outcome.
      // Successful contact remains separately tracked by contactedAt above.
      const startsNew = statusTags.normalize(rows[0].lead_status) === 'New';
      const storedRelationshipTags = normalizeTags(rows[0].relationship_tags);
      const relationshipTags = normalizeTags(stripNewTags(storedRelationshipTags));
      if (startsNew && !relationshipTags.some(tag => String(tag).toLowerCase() === 'contacted')) relationshipTags.push('Contacted');
      const relationshipSummary = {
        ...summary,
        next_follow_up_at: terminal ? null : schedule.due_at,
        ...(successfulContact ? { last_contacted_at: contactedAt } : {}),
        ...(terminal ? { terminal_status: terminalStatus } : {}),
        ...(!terminal ? { next_task_notes: nextNote } : {})
      };
      metadata = { ...metadata, ...summary, ...(terminal ? { terminal_status: terminalStatus } : {}) };

      if (terminal) {
        await tx.query('UPDATE crm.follow_ups SET notes=$1,metadata=$2::jsonb,updated_at=now() WHERE id=$3', [recentNote, JSON.stringify(metadata), id]);
      } else {
        await tx.query(`UPDATE crm.follow_ups SET follow_up_type=$1,due_at=$2,status=$7,completed_at=NULL,notes=$3,priority=$4,metadata=$5::jsonb,updated_at=now() WHERE id=$6`, [selectedNext.task_type, schedule.due_at, recentNote, nextInput.priority || current.priority || 'Medium', JSON.stringify(metadata), id, initial ? 'Pending' : 'Rescheduled']);
      }
      const activityRows = await tx.query('INSERT INTO crm.follow_up_activities (follow_up_id,actor_user_id,activity_type,description,metadata) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id', [id, actorId, recent.task_type, recentNote, JSON.stringify(combinedTaskMetadata)]);
      const activityId = activityRows[0]?.id;
      if (stagedEvidence.length) {
        const attached = await tx.query(`UPDATE crm.follow_up_evidence
          SET state='attached',follow_up_id=$3,follow_up_activity_id=$1,attached_at=now(),expires_at=NULL
          WHERE workspace_id=$2 AND ${initial ? 'lead_id=$5 AND follow_up_id IS NULL' : 'follow_up_id=$3'}
            AND id=ANY($4::uuid[]) AND state='staged'
          RETURNING id`, initial
          ? [activityId, workspace, id, evidenceIds, relationshipLeadId]
          : [activityId, workspace, id, evidenceIds]);
        if (attached.length !== evidenceIds.length) throw new Error('Meeting evidence could not be attached atomically.');
      }
      if (terminalDispositionMetadata) {
        await tx.query(`INSERT INTO crm.follow_up_activities
          (follow_up_id,actor_user_id,activity_type,description,metadata)
          VALUES ($1,$2,'Meeting',$3,$4::jsonb)`, [id, actorId,
        terminalDispositionNote || 'Arrange Meeting · Not Interested Client · Not Interested',
        JSON.stringify({ ...terminalDispositionMetadata, ...(terminalDispositionNote ? { notes: terminalDispositionNote } : {}), terminal_status: 'Not Interested' })]);
      }

      let responseActivity = null;
      if (relationshipLeadId) {
        responseActivity = (await tx.query('INSERT INTO crm.lead_activities (lead_id,actor_user_id,activity_type,description,metadata,created_at) VALUES ($1,$2,$3,$4,$5::jsonb,clock_timestamp()) RETURNING id,created_at', [relationshipLeadId, actorId, recent.task_type, recentNote, JSON.stringify(combinedTaskMetadata)]))[0];
        if (terminalDispositionMetadata) {
          await tx.query(`INSERT INTO crm.lead_activities
            (lead_id,actor_user_id,activity_type,description,metadata)
            VALUES ($1,$2,'Meeting',$3,$4::jsonb)`, [relationshipLeadId, actorId,
          terminalDispositionNote || 'Arrange Meeting · Not Interested Client · Not Interested',
          JSON.stringify({ ...terminalDispositionMetadata, ...(terminalDispositionNote ? { notes: terminalDispositionNote } : {}), terminal_status: 'Not Interested' })]);
        }
        if (temperature && temperature !== rows[0].lead_temperature) {
          await tx.query(`INSERT INTO crm.lead_temperature_history
            (workspace_id,lead_id,from_temperature,to_temperature,changed_by,source_follow_up_id)
            VALUES ($1,$2,$3,$4,$5,$6)`, [workspace, relationshipLeadId, rows[0].lead_temperature || null, temperature, actorId, id]);
        }
        await tx.query("UPDATE crm.leads SET metadata=(metadata-'task_type'-'task_action'-'task_subtype'-'task_channel'-'task_outcome'-'evidence_ids'-'task_evidence_ids'-'next_task_type'-'next_task_action'-'next_task_subtype'-'next_task_channel'-'next_task_outcome'-'next_task_notes'-'terminal_status') || $1::jsonb,next_follow_up_at=$2,lead_temperature=coalesce($3,lead_temperature),last_contacted_at=coalesce($4::timestamptz,last_contacted_at),updated_at=now() WHERE id=$5", [JSON.stringify(relationshipSummary), terminal ? null : schedule.due_at, temperature || null, contactedAt, relationshipLeadId]);
      }
      if (relationshipCustomerId) {
        await tx.query('INSERT INTO crm.customer_activities (customer_id,actor_user_id,activity_type,description,metadata) VALUES ($1,$2,$3,$4,$5::jsonb)', [relationshipCustomerId, actorId, recent.task_type, recentNote, JSON.stringify(combinedTaskMetadata)]);
        if (terminalDispositionMetadata) {
          await tx.query(`INSERT INTO crm.customer_activities
            (customer_id,actor_user_id,activity_type,description,metadata)
            VALUES ($1,$2,'Meeting',$3,$4::jsonb)`, [relationshipCustomerId, actorId,
          terminalDispositionNote || 'Arrange Meeting · Not Interested Client · Not Interested',
          JSON.stringify({ ...terminalDispositionMetadata, ...(terminalDispositionNote ? { notes: terminalDispositionNote } : {}), terminal_status: 'Not Interested' })]);
        }
        await tx.query("UPDATE crm.customers SET metadata=(metadata-'task_type'-'task_action'-'task_subtype'-'task_channel'-'task_outcome'-'evidence_ids'-'task_evidence_ids'-'next_task_type'-'next_task_action'-'next_task_subtype'-'next_task_channel'-'next_task_outcome'-'next_task_notes'-'terminal_status') || $1::jsonb,updated_at=now() WHERE id=$2", [JSON.stringify(relationshipSummary), relationshipCustomerId]);
      }

      if (terminal) {
        const terminalTags = statusTags.withStatus(storedRelationshipTags, [terminalStatus]);
        await tx.query('SELECT crm.transition_opportunity($1,$2,$3,$4,$5,$6::jsonb,$7)', [workspace, relationshipLeadId, actorId, terminalStatus, recentNote || terminalStatus, JSON.stringify({ ...combinedTaskMetadata, ...(terminalDispositionMetadata ? { terminal_disposition: terminalDispositionMetadata } : {}), tags: terminalTags, notes: recentNote }), 'lead']);
        if (terminalStatus === 'Closed Won') {
          await tx.query(`UPDATE crm.leads SET metadata=metadata || jsonb_build_object(
              'tags',$2::jsonb,'terminal_status','Closed Won'),next_follow_up_at=NULL,updated_at=now()
            WHERE id=$1`, [relationshipLeadId, JSON.stringify(terminalTags)]);
          await tx.query(`UPDATE crm.customers SET metadata=metadata || jsonb_build_object(
              'tags',$3::jsonb,'terminal_status','Closed Won','next_follow_up_at',NULL),updated_at=now()
            WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL`, [workspace, relationshipLeadId, JSON.stringify(terminalTags)]);
          await tx.query(`WITH closing AS (
              SELECT id,status FROM crm.follow_ups WHERE workspace_id=$1 AND deleted_at IS NULL
                AND (lead_id=$2 OR customer_id IN (SELECT id FROM crm.customers WHERE workspace_id=$1 AND lead_id=$2 AND deleted_at IS NULL))
                AND status NOT IN ('Completed','Cancelled') FOR UPDATE
            ), history AS (
              INSERT INTO crm.follow_up_status_history(follow_up_id,from_status,to_status,changed_by)
              SELECT id,status,'Cancelled',$3 FROM closing
            ) UPDATE crm.follow_ups SET status='Cancelled',cancelled_by_closure=true,
              metadata=metadata || jsonb_build_object('cancellation_reason','Opportunity Closed Won','cancelled_at',now()),updated_at=now()
              WHERE id IN (SELECT id FROM closing)`, [workspace, relationshipLeadId, actorId]);
          await tx.query("UPDATE crm.notifications SET is_read=true,read_at=now() WHERE related_entity_type='follow_up' AND event_key IN ('follow_up_due','follow_up_overdue') AND related_entity_id IN (SELECT id FROM crm.follow_ups WHERE workspace_id=$1 AND cancelled_by_closure AND (lead_id=$2 OR customer_id IN (SELECT id FROM crm.customers WHERE workspace_id=$1 AND lead_id=$2)))", [workspace, relationshipLeadId]);
        }
      } else {
        if (startsNew) {
          await tx.query('SELECT crm.transition_opportunity($1,$2,$3,$4,$5,$6::jsonb,$7)', [workspace, relationshipLeadId, actorId, 'Contacted', recentNote || 'First task recorded', JSON.stringify({ tags: relationshipTags, next_follow_up_at: schedule.due_at }), 'lead']);
        }
        await tx.query("UPDATE crm.notifications SET is_read=true,read_at=coalesce(read_at,now()) WHERE related_entity_type='follow_up' AND related_entity_id=$1 AND event_key IN ('follow_up_due','follow_up_overdue')", [id]);
      }
      if (!terminal) {
        // The lifecycle SQL may copy tags from either relationship. Remove
        // only the reserved marker while preserving each record's own tags.
        const stripSql = alias => `coalesce((SELECT jsonb_agg(value ORDER BY ordinal) FROM unnest(${sqlStoredTagValues(alias)})
          WITH ORDINALITY t(value,ordinal) WHERE lower(regexp_replace(btrim(value),'[[:space:]_-]+',' ','g')) NOT IN ('new','active')),'[]'::jsonb)`;
        await tx.query(`UPDATE crm.leads l SET metadata=jsonb_set(coalesce(l.metadata,'{}'::jsonb),'{tags}',${stripSql('l')},true)
          WHERE l.workspace_id=$1 AND l.id=$2 AND l.deleted_at IS NULL`, [workspace, relationshipLeadId]);
        await tx.query(`UPDATE crm.customers c SET metadata=jsonb_set(coalesce(c.metadata,'{}'::jsonb),'{tags}',${stripSql('c')},true)
          WHERE c.workspace_id=$1 AND c.lead_id=$2 AND c.deleted_at IS NULL`, [workspace, relationshipLeadId]);
      }
      if (relationshipLeadId && responseActivity) await recordAssignmentResponse(tx,workspace,relationshipLeadId,actorId,responseActivity,recent,initial ? 'task_centre_created' : 'task_centre_saved');
      if (relationshipLeadId) await markLegacyTaskLifecycle(tx,workspace,relationshipLeadId,actorId,initial ? 'task_centre_created' : 'task_centre_saved');
      const terminalEvent = terminalStatus === 'Closed Won' ? 'opportunity_closed_won' : 'opportunity_not_interested';
      await tx.query('INSERT INTO crm.audit_events (workspace_id,actor_user_id,action,entity_type,entity_id,after_data) VALUES ($1,$2,$3,$4,$5,$6::jsonb)', [workspace, actorId, terminal ? terminalEvent : initial ? 'follow_up_task_centre_created' : 'follow_up_task_centre_saved', 'follow_up', id, JSON.stringify({ command_id: receipt?.id || null, successful_contact: successfulContact, recent: { ...recentInput, notes: recentNote }, next: terminal ? null : { ...nextInput, notes: nextNote }, terminal_disposition: terminalDispositionMetadata, temperature: temperature || null, evidence_ids: evidenceIds })]);
      await tx.query(`INSERT INTO crm.outbox_events (workspace_id,event_type,aggregate_type,aggregate_id,payload,idempotency_key) VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (idempotency_key) DO NOTHING`, [workspace, terminal ? terminalEvent : initial ? 'follow_up_task_centre_created' : 'follow_up_task_centre_saved', 'follow_up', id, JSON.stringify({ command_id: receipt?.id || null, terminal, terminal_status: terminalStatus, due_date: terminal ? null : dueDate, due_time: terminal ? null : dueTime }), receipt?.id ? `task-centre:${id}:${receipt.id}` : `task-centre:${id}:${crypto.randomUUID()}`]);
      const responseBody = { terminal, terminalStatus, leadId: relationshipLeadId, legacyId: rows[0].legacy_id || id, assignedAgentId: current.assigned_agent_id };
      if (receipt?.id) {
        await tx.query(`UPDATE crm.follow_up_command_receipts
          SET status='completed',response_status=200,response_body=$2::jsonb,completed_at=now()
          WHERE id=$1`, [receipt.id, JSON.stringify(responseBody)]);
      }
      return { ...responseBody, idempotentReplay: false, receiptId: receipt?.id || null };
    });
    if (!saved) return null;
    if (saved.leadId && !saved.idempotentReplay && !initial) await markOpportunityWorked(workspace, saved.leadId, actor, 'task_centre_saved');
    if (!saved.idempotentReplay && saved.terminal && saved.terminalStatus === 'Not Interested') {
      try {
        const lead = await getLead(workspace, saved.leadId);
        if (lead?.status === 'Not Interested') await createOpportunityNotInterestedNotifications(workspace, saved.leadId, lead, actor);
      } catch (error) {
        console.warn('Unable to create Not Interested notification after Task Centre save:', error.message);
      }
    }
    const updated = await getFollowUp(workspace, saved.legacyId);
    if (updated && !saved.terminal && !saved.idempotentReplay) {
      try {
        await createFollowUpNotification(workspace, await resolveFollowUpId(workspace, saved.legacyId), saved.assignedAgentId || updated.assigned_agent_id, 'follow_up_due', updated);
      } catch (error) {
        console.warn('Unable to create follow-up notification after Task Centre save:', error.message);
      }
    }
    return updated ? { ...updated, terminal: Boolean(saved.terminal), terminal_status: saved.terminalStatus || null,
      idempotent_replay: Boolean(saved.idempotentReplay), command_id: saved.receiptId || null } : updated;
  }

  async function createFollowUpEvidence(workspace, identifier, actor, input = {}) {
    const id = await resolveFollowUpId(workspace, identifier);
    const actorId = await resolveUserId(workspace, actor?.id);
    if (!id || !actorId) return null;
    const rows = await sql.query(`${followUpSelect} WHERE f.workspace_id=$1 AND f.id=$2 AND f.deleted_at IS NULL`, [workspace, id]);
    if (!rows[0]) return null;
    const current = followUpRecord(rows[0]);
    if (!canViewOwnedRecord(actor, current)) throw new Error('Follow-up is outside your ownership scope.');
    if (current.cancelled_by_closure || ['Completed', 'Cancelled'].includes(current.lifecycle_status || current.status) || Boolean(current.completed_at)) {
      throw new Error('This follow-up is closed.');
    }
    return repositoryTransaction(async tx => {
      const created = await tx.query(`INSERT INTO crm.follow_up_evidence
        (workspace_id,follow_up_id,uploaded_by,storage_key,original_file_name,mime_type,byte_size,sha256,state,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'staged',now() + interval '1 hour')
        RETURNING id,follow_up_id,storage_key,original_file_name,mime_type,byte_size,sha256,state,expires_at,created_at`,
      [workspace, id, actorId, input.storage_key, input.original_file_name, input.mime_type, input.byte_size, input.sha256]);
      await tx.query(`INSERT INTO crm.audit_events
        (workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
        VALUES ($1,$2,'follow_up_evidence_uploaded','follow_up',$3,$4::jsonb)`,
      [workspace, actorId, id, JSON.stringify({
        evidence_id: created[0].id, sha256: input.sha256, byte_size: input.byte_size, mime_type: input.mime_type
      })]);
      return created[0];
    });
  }

  async function createInitialTaskEvidence(workspace, recordKind, identifier, actor, input = {}) {
    const customer = recordKind === 'customer' ? await getCustomer(workspace, identifier) : null;
    const lead = await getLead(workspace, customer?.lead_id || (recordKind === 'lead' ? identifier : ''));
    const actorId = await resolveUserId(workspace, actor?.id);
    if (!lead || !actorId || (recordKind === 'customer' && !customer)) return null;
    if (!canViewOwnedRecord(actor, lead) || (customer && !canViewOwnedRecord(actor, customer))) {
      throw createFollowUpDomainError('FOLLOW_UP_SCOPE_DENIED');
    }
    if (statusTags.isTerminal(lead.status, lead.tags)) {
      throw createFollowUpDomainError('FOLLOW_UP_CLOSED', 'This opportunity is closed.');
    }
    const leadId = await resolveLeadId(workspace, lead.id);
    return repositoryTransaction(async tx => {
      const created = await tx.query(`INSERT INTO crm.follow_up_evidence
        (workspace_id,lead_id,uploaded_by,storage_key,original_file_name,mime_type,byte_size,sha256,state,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'staged',now() + interval '1 hour')
        RETURNING id,lead_id,storage_key,original_file_name,mime_type,byte_size,sha256,state,expires_at,created_at`,
      [workspace, leadId, actorId, input.storage_key, input.original_file_name, input.mime_type, input.byte_size, input.sha256]);
      await tx.query(`INSERT INTO crm.audit_events
        (workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
        VALUES ($1,$2,'first_task_evidence_uploaded','lead',$3,$4::jsonb)`,
      [workspace, actorId, leadId, JSON.stringify({ evidence_id: created[0].id, sha256: input.sha256 })]);
      return created[0];
    });
  }

  async function getFollowUpEvidence(workspace, identifier) {
    const rows = await sql.query(`SELECT e.id,e.follow_up_id,e.lead_id,e.follow_up_activity_id,e.uploaded_by,u.legacy_id AS uploaded_by_legacy,e.storage_key,
      e.original_file_name,e.mime_type,e.byte_size,e.sha256,e.state,e.expires_at,e.created_at,e.attached_at
      FROM crm.follow_up_evidence e LEFT JOIN crm.users u ON u.id=e.uploaded_by
      WHERE e.workspace_id=$1 AND e.id::text=$2 AND e.deleted_at IS NULL LIMIT 1`,
    [workspace, String(identifier)]);
    return rows[0] || null;
  }

  async function claimExpiredFollowUpEvidence(workspace, limit = 100) {
    const batchSize = Math.min(500, Math.max(1, Number(limit) || 100));
    return repositoryTransaction(async tx => tx.query(`WITH expired AS (
        SELECT id FROM crm.follow_up_evidence
        WHERE workspace_id=$1 AND (
          (state='staged' AND expires_at IS NOT NULL AND expires_at<=now())
          OR (state='deleted' AND deleted_at IS NOT NULL)
        ) ORDER BY coalesce(expires_at,deleted_at) ASC
        FOR UPDATE SKIP LOCKED LIMIT $2
      ) UPDATE crm.follow_up_evidence e
      SET state='deleted',deleted_at=coalesce(e.deleted_at,now()),expires_at=NULL
      FROM expired WHERE e.id=expired.id
      RETURNING e.id,e.storage_key`, [workspace, batchSize]));
  }

  async function purgeDeletedFollowUpEvidence(workspace, identifiers = []) {
    const ids = [...new Set((Array.isArray(identifiers) ? identifiers : []).map(String).filter(Boolean))];
    if (!ids.length) return [];
    return sql.query(`DELETE FROM crm.follow_up_evidence
      WHERE workspace_id=$1 AND state='deleted' AND id=ANY($2::uuid[])
      RETURNING id`, [workspace, ids]);
  }

  async function deleteFollowUp(workspace, identifier, actor) { const id=await resolveFollowUpId(workspace, identifier); if (!id) return null; const rows = await sql.query('UPDATE crm.follow_ups SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id, legacy_id', [id]); if (!rows[0]) return null; await insertAudit(workspace, actor, 'follow_up_deleted', 'follow_up', id, { legacy_id: rows[0].legacy_id }); return { id: rows[0].legacy_id || rows[0].id }; }
  async function transitionFollowUp(workspace, identifier, actor, status, patch={}) { const id=await resolveFollowUpId(workspace,identifier);if(!id)return null;const actorId=await resolveUserId(workspace,actor.id);const old=await sql.query('SELECT status,assigned_agent_id FROM crm.follow_ups WHERE id=$1',[id]);await sql.query('UPDATE crm.follow_ups SET status=$1,completed_at=$2,notes=coalesce($3,notes),updated_at=now() WHERE id=$4',[status,status==='Completed'?new Date().toISOString():null,patch.completion_note||patch.note||null,id]);await sql.query('INSERT INTO crm.follow_up_status_history (follow_up_id,from_status,to_status,changed_by) VALUES ($1,$2,$3,$4)',[id,old[0]?.status||null,status,actorId]);await sql.query('INSERT INTO crm.follow_up_activities (follow_up_id,actor_user_id,activity_type,description,metadata) VALUES ($1,$2,$3,$4,$5::jsonb)',[id,actorId,`Follow-up ${status.toLowerCase()}`,patch.reason||patch.note||`Follow-up marked as ${status}.`,JSON.stringify(patch)]);await enqueueOutbox(workspace,'follow_up_status_changed','follow_up',id,{status});const item = await getFollowUp(workspace,identifier); const lid=await resolveLeadId(workspace,item.lead_id); const cid=await resolveCustomerId(workspace,item.customer_id); await pipeline.recordActivity(workspace,actor,{leadId:lid,customerId:cid,type:`Follow-up ${status.toLowerCase()}`,description:patch.completion_note||patch.reason||patch.note||`Follow-up marked ${status}.`}); await pipeline.refreshNextAction(workspace,lid,cid); await sql.query("UPDATE crm.notifications SET is_read=true WHERE related_entity_id=$1 AND event_key='follow_up_overdue'",[id]); const updated = await getFollowUp(workspace,identifier);if(status==='Completed') await createFollowUpNotification(workspace,id,old[0]?.assigned_agent_id,'follow_up_completed',updated);return updated; }
  async function listFollowUpActivities(workspace, identifier) {
    const id=await resolveFollowUpId(workspace,identifier);if(!id)return[];
    try {
      return await sql.query(`SELECT a.id,a.activity_type,a.description,a.metadata,u.legacy_id AS user_id,u.full_name AS user_name,a.created_at,
        coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'file_name',e.original_file_name,'mime_type',e.mime_type,'byte_size',e.byte_size) ORDER BY e.created_at)
          FROM crm.follow_up_evidence e WHERE e.follow_up_activity_id=a.id AND e.state='attached' AND e.deleted_at IS NULL),'[]'::jsonb) AS evidence
        FROM crm.follow_up_activities a LEFT JOIN crm.users u ON u.id=a.actor_user_id WHERE a.follow_up_id=$1 ORDER BY a.created_at DESC`,[id]);
    } catch (error) {
      if (!(error?.code === '42P01' && String(error.message || '').includes('follow_up_evidence'))) throw error;
      return sql.query(`SELECT a.id,a.activity_type,a.description,a.metadata,u.legacy_id AS user_id,u.full_name AS user_name,a.created_at,'[]'::jsonb AS evidence
        FROM crm.follow_up_activities a LEFT JOIN crm.users u ON u.id=a.actor_user_id WHERE a.follow_up_id=$1 ORDER BY a.created_at DESC`,[id]);
    }
  }
  async function listCustomerFollowUps(workspace, identifier, user = {role:'super_admin',workspace_id:workspace}) { return listFollowUps({workspaceId:workspace,user,customerId:identifier}); }
  async function listCustomerFollowUpHistory(workspace, identifier, user = {role:'super_admin',workspace_id:workspace}) { return listFollowUps({workspaceId:workspace,user,customerId:identifier,includeHistory:true,notify:false}); }
  async function listLeadFollowUpHistory(workspace, identifier, user) { return listFollowUps({workspaceId:workspace,user,leadId:identifier,includeHistory:true,notify:false}); }

  const taskSelect = `SELECT t.*, au.legacy_id AS assigned_to_legacy, au.full_name AS assigned_to_name, au.email AS assigned_to_email,
    at.legacy_id AS assigned_team_legacy, cu.legacy_id AS created_by_legacy, cu.full_name AS created_by_name,
    l.legacy_id AS lead_id_legacy, l.full_name AS lead_name, c.legacy_id AS customer_id_legacy, c.full_name AS customer_name,
    f.legacy_id AS follow_up_id_legacy
    FROM crm.tasks t LEFT JOIN crm.users au ON au.id=t.assigned_to LEFT JOIN crm.teams at ON at.id=t.assigned_team_id
    LEFT JOIN crm.users cu ON cu.id=t.created_by LEFT JOIN crm.leads l ON l.id=t.lead_id
    LEFT JOIN crm.customers c ON c.id=t.customer_id LEFT JOIN crm.follow_ups f ON f.id=t.follow_up_id`;

  async function taskScope(workspace, user) {
    const conditions = ['t.workspace_id = $1', 't.deleted_at IS NULL'];
    const params = [workspace];
    if (isSalesManagerScopeRole(user?.role)) {
      const teamId = await resolveTeamId(workspace, user.team_id);
      params.push(teamId, await resolveUserId(workspace, user.id));
      conditions.push(`(t.assigned_team_id = $${params.length - 1} OR t.created_by = $${params.length})`);
    } else if (user?.role !== 'super_admin') {
      params.push(await resolveUserId(workspace, user?.id));
      conditions.push(`t.assigned_to = $${params.length}`);
    }
    return { conditions, params };
  }

  async function listTasks(workspace, user, filters = {}) {
    const scoped = await taskScope(workspace, user);
    const conditions = [...scoped.conditions];
    const params = [...scoped.params];
    if (filters.status && filters.status !== 'all') { params.push(filters.status); conditions.push('t.status = $' + params.length); }
    if (filters.priority && filters.priority !== 'all') { params.push(filters.priority); conditions.push('t.priority = $' + params.length); }
    if (filters.assignedTo && filters.assignedTo !== 'all') { params.push(await resolveUserId(workspace, filters.assignedTo)); conditions.push('t.assigned_to = $' + params.length); }
    if (filters.search) { params.push(`%${String(filters.search).toLowerCase()}%`); const p = '$' + params.length; conditions.push(`(lower(t.title) LIKE ${p} OR lower(coalesce(t.description, '')) LIKE ${p} OR lower(coalesce(l.full_name, '')) LIKE ${p} OR lower(coalesce(c.full_name, '')) LIKE ${p})`); }
    addDateBounds(conditions, params, "t.due_at AT TIME ZONE 'Asia/Karachi'", filters.dateFrom, filters.dateTo);
    const where = conditions.join(' AND ');
    const orderBy = "CASE WHEN t.status = 'Overdue' THEN 0 WHEN t.status = 'In Progress' THEN 1 WHEN t.status = 'Pending' THEN 2 ELSE 3 END, t.due_at NULLS LAST, t.created_at DESC, t.id DESC";
    if (filters.pagination) {
      const totalRows = await sql.query(`SELECT COUNT(*)::bigint AS total FROM (${taskSelect} WHERE ${where}) scoped_tasks`, params);
      const meta = paginationMeta(filters.pagination, Number(totalRows[0]?.total || 0));
      const limit = params.length + 1; const offset = params.length + 2;
      const limitParam = '$' + limit; const offsetParam = '$' + offset;
      const rows = await sql.query(`${taskSelect} WHERE ${where} ORDER BY ${orderBy} LIMIT ${limitParam} OFFSET ${offsetParam}`, [...params, filters.pagination.pageSize, filters.pagination.offset]);
      return { rows: rows.map(taskRecord), meta };
    }
    const rows = await sql.query(`${taskSelect} WHERE ${where} ORDER BY ${orderBy}`, params);
    return rows.map(taskRecord);
  }

  async function getTask(workspace, user, identifier) {
    const scoped = await taskScope(workspace, user);
    const params = [...scoped.params, String(identifier)];
    const rows = await sql.query(`${taskSelect} WHERE ${scoped.conditions.join(' AND ')} AND (t.id::text = $${params.length} OR t.legacy_id = $${params.length}) LIMIT 1`, params);
    return rows[0] ? taskRecord(rows[0]) : null;
  }

  async function taskAssignment(workspace, actor, identifier) {
    const target = await findUser(workspace, identifier);
    if (!target || target.status !== 'active' || !['sales_agent', 'sales_manager'].includes(target.role)) return null;
    if (actor.role === 'sales_manager' && target.team_id !== actor.team_id) return null;
    return { userId: await resolveUserId(workspace, target.id), teamId: await resolveTeamId(workspace, target.team_id), user: target };
  }

  async function createTask(workspace, actor, input) {
    const title = String(input.title || '').trim().slice(0, 160);
    if (!title) return null;
    const assignment = await taskAssignment(workspace, actor, input.assigned_to || input.assigned_agent_id || actor.id);
    if (!assignment) return null;
    const leadId = await resolveLeadId(workspace, input.lead_id);
    const customerId = await resolveCustomerId(workspace, input.customer_id);
    const followUpId = await resolveFollowUpId(workspace, input.follow_up_id);
    if (input.lead_id && !(await listLeads({ workspaceId: workspace, user: actor })).some(item => item.id === input.lead_id)) return null;
    if (input.customer_id && !(await listCustomers({ workspaceId: workspace, user: actor })).some(item => item.id === input.customer_id)) return null;
    if (input.follow_up_id && !(await listFollowUps({ workspaceId: workspace, user: actor })).some(item => item.id === input.follow_up_id)) return null;
    const actorId = await resolveUserId(workspace, actor.id);
    const legacyId = input.id || `task_${crypto.randomUUID()}`;
    const dueAt = input.due_at ? timestampValue(input.due_at) : null;
    const rows = await sql.query(`INSERT INTO crm.tasks (workspace_id, legacy_id, title, description, status, priority, assigned_to, assigned_team_id, created_by, lead_id, customer_id, follow_up_id, due_at, metadata)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb) RETURNING id`, [workspace, legacyId, title, String(input.description || '').trim().slice(0, 5000) || null, ['Pending', 'In Progress', 'Completed', 'Overdue', 'Cancelled'].includes(input.status) ? input.status : 'Pending', ['Low', 'Medium', 'High', 'Urgent'].includes(input.priority) ? input.priority : 'Medium', assignment.userId, assignment.teamId, actorId, leadId, customerId, followUpId, dueAt, JSON.stringify(input)]);
    const taskId = rows[0]?.id;
    await insertAudit(workspace, actor, 'task_created', 'task', taskId, { legacy_id: legacyId, title, assigned_to: assignment.user.id });
    await enqueueOutbox(workspace, 'task_created', 'task', taskId, { legacy_id: legacyId, assigned_to: assignment.user.id }, `task_created:${legacyId}`);
    if (assignment.userId && assignment.userId !== actorId) {
      // Notification definitions are migration-backed. A missing optional definition
      // must not roll back the task itself while a workspace finishes its migration.
      const definition = await sql.query('SELECT event_key FROM crm.notification_definitions WHERE event_key=$1 LIMIT 1', ['task_assigned']);
      if (definition[0]) {
        const setting = await sql.query('SELECT in_app_enabled FROM crm.notification_settings WHERE user_id=$1 AND event_key=$2 LIMIT 1', [assignment.userId, 'task_assigned']);
        if (!setting[0] || setting[0].in_app_enabled !== false) {
        const notification = await sql.query(`INSERT INTO crm.notifications (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key) VALUES ($1,'task_assigned',$2,$3,'task',$4,$5) ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING id`, [assignment.userId, 'New task assigned', `${actor.full_name || 'A manager'} assigned you: ${title}`, taskId, `task_assigned:${legacyId}`]);
        if (notification[0]) {
          const devices = await listMobilePushTokens(workspace, assignment.userId);
          sendExpoPushMessages(devices.map(device => ({ to: device.token, title: 'New task assigned', body: `${actor.full_name || 'A manager'} assigned you: ${title}`, data: { route: '/(tabs)/tasks', notificationId: notification[0].id, entityId: taskId } }))).catch(error => console.error('Mobile push delivery failed:', error.message));
          const subscriptions = await listWebPushSubscriptions(workspace, assignment.userId);
          sendWebPushMessages(subscriptions, { title: 'New task assigned', body: `${actor.full_name || 'A manager'} assigned you: ${title}`, priority: 'high', data: { route: '/tasks', notificationId: notification[0].id, entityId: taskId } }).catch(error => console.error('Browser push delivery failed:', error.message));
        }
        }
      }
    }
    const relatedLeadId = input.lead_id
      || (customerId ? (await getCustomer(workspace, input.customer_id))?.lead_id : null)
      || (followUpId ? (await getFollowUp(workspace, input.follow_up_id))?.lead_id : null);
    if (relatedLeadId) await markOpportunityWorked(workspace, relatedLeadId, actor, 'task_created');
    return getTask(workspace, actor, legacyId) || getTask(workspace, { ...actor, role: 'super_admin' }, legacyId);
  }

  async function updateTask(workspace, actor, identifier, patch) {
    const current = await getTask(workspace, actor, identifier);
    if (!current) return null;
    const fields = [];
    const params = [];
    const assign = (column, value) => { params.push(value); fields.push(`${column} = $${params.length}`); };
    if (patch.title !== undefined) assign('title', String(patch.title).trim().slice(0, 160));
    if (patch.description !== undefined) assign('description', String(patch.description).trim().slice(0, 5000) || null);
    if (patch.status !== undefined && ['Pending', 'In Progress', 'Completed', 'Overdue', 'Cancelled'].includes(patch.status)) { assign('status', patch.status); assign('completed_at', patch.status === 'Completed' ? new Date().toISOString() : null); }
    if (patch.priority !== undefined && ['Low', 'Medium', 'High', 'Urgent'].includes(patch.priority)) assign('priority', patch.priority);
    if (patch.due_at !== undefined) assign('due_at', patch.due_at ? timestampValue(patch.due_at) : null);
    if (patch.lead_id !== undefined) assign('lead_id', patch.lead_id ? await resolveLeadId(workspace, patch.lead_id) : null);
    if (patch.customer_id !== undefined) assign('customer_id', patch.customer_id ? await resolveCustomerId(workspace, patch.customer_id) : null);
    if (patch.follow_up_id !== undefined) assign('follow_up_id', patch.follow_up_id ? await resolveFollowUpId(workspace, patch.follow_up_id) : null);
    if (['super_admin', 'sales_manager'].includes(actor.role) && (patch.assigned_to !== undefined || patch.assigned_agent_id !== undefined)) {
      const assignment = await taskAssignment(workspace, actor, patch.assigned_to || patch.assigned_agent_id);
      if (!assignment) return null;
      assign('assigned_to', assignment.userId); assign('assigned_team_id', assignment.teamId);
    }
    if (fields.length) { params.push(await resolveTaskDbId(workspace, identifier)); await sql.query(`UPDATE crm.tasks SET ${fields.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params); }
    await insertAudit(workspace, actor, 'task_updated', 'task', await resolveTaskDbId(workspace, identifier), patch);
    await enqueueOutbox(workspace, 'task_updated', 'task', await resolveTaskDbId(workspace, identifier), patch);
    return getTask(workspace, actor, identifier);
  }

  async function resolveTaskDbId(workspace, identifier) { const rows = await sql.query('SELECT id FROM crm.tasks WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) AND deleted_at IS NULL LIMIT 1', [workspace, String(identifier)]); return rows[0]?.id || null; }

  async function deleteTask(workspace, actor, identifier) {
    const current = await getTask(workspace, actor, identifier); if (!current) return null;
    const id = await resolveTaskDbId(workspace, identifier); await sql.query('UPDATE crm.tasks SET deleted_at = now(), updated_at = now() WHERE id = $1', [id]);
    await insertAudit(workspace, actor, 'task_deleted', 'task', id, { id: current.id }); await enqueueOutbox(workspace, 'task_deleted', 'task', id, { legacy_id: current.id }); return true;
  }

  const goalStatuses = new Set(['active', 'at_risk', 'complete', 'paused', 'cancelled']);
  const goalSelect = `SELECT g.*, au.legacy_id AS assigned_to_legacy, au.full_name AS assigned_to_name,
    cu.legacy_id AS created_by_legacy, cu.full_name AS created_by_name
    FROM crm.goals g
    LEFT JOIN crm.users au ON au.id = g.assigned_to
    LEFT JOIN crm.users cu ON cu.id = g.created_by`;
  function goalDate(value) { return value ? String(value).slice(0, 10) : null; }
  function goalRecord(row) {
    if (!row) return null;
    const targetValue = Number(row.target_value || 0);
    const currentValue = Number(row.current_value || 0);
    return {
      id: row.legacy_id || row.id,
      title: row.title,
      description: row.description || '',
      metric: row.metric || 'Completed tasks',
      targetValue,
      currentValue,
      progress: targetValue > 0 ? Math.min(100, Math.round((currentValue / targetValue) * 100)) : 0,
      status: row.status || 'active',
      startDate: goalDate(row.start_date),
      dueDate: goalDate(row.due_date),
      assignedTo: row.assigned_to_legacy || null,
      assignedToName: row.assigned_to_name || 'Unassigned',
      createdBy: row.created_by_legacy || null,
      createdByName: row.created_by_name || 'Aureum workspace',
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }
  async function goalScope(workspace, user) {
    const conditions = ['g.workspace_id = $1', 'g.deleted_at IS NULL'];
    const params = [workspace];
    if (!hasCompanyDataAccess(user)) {
      const userId = await resolveUserId(workspace, user?.id);
      if (!userId) return { conditions: [...conditions, 'false'], params };
      params.push(userId);
      conditions.push(`(g.assigned_to = $${params.length} OR g.created_by = $${params.length})`);
    }
    return { conditions, params };
  }
  async function listGoals(workspace, user, filters = {}) {
    const scoped = await goalScope(workspace, user);
    const conditions = [...scoped.conditions];
    const params = [...scoped.params];
    if (filters.status && filters.status !== 'all') { params.push(filters.status); conditions.push(`g.status = $${params.length}`); }
    const rows = await sql.query(`${goalSelect} WHERE ${conditions.join(' AND ')} ORDER BY g.due_date NULLS LAST, g.created_at DESC`, params);
    return rows.map(goalRecord);
  }
  async function getGoal(workspace, user, identifier) {
    const scoped = await goalScope(workspace, user);
    const params = [...scoped.params, String(identifier)];
    const rows = await sql.query(`${goalSelect} WHERE ${scoped.conditions.join(' AND ')} AND (g.id::text = $${params.length} OR g.legacy_id = $${params.length}) LIMIT 1`, params);
    return goalRecord(rows[0]);
  }
  async function createGoal(workspace, actor, input = {}) {
    const title = String(input.title || '').trim().slice(0, 160);
    if (!title) return null;
    const actorId = await resolveUserId(workspace, actor?.id);
    if (!actorId) return null;
    let assignedTo = actorId;
    if (input.assigned_to || input.assignedTo) {
      const target = await findUser(workspace, input.assigned_to || input.assignedTo);
      if (!target || target.status !== 'active') return null;
      assignedTo = await resolveUserId(workspace, target.id);
    }
    const legacyId = input.id || `goal_${crypto.randomUUID().slice(0, 12)}`;
    const targetValue = Math.max(0, Number(input.target_value ?? input.targetValue) || 0);
    const currentValue = Math.max(0, Number(input.current_value ?? input.currentValue) || 0);
    const status = goalStatuses.has(String(input.status || '').toLowerCase()) ? String(input.status).toLowerCase() : 'active';
    const rows = await sql.query(`INSERT INTO crm.goals (workspace_id, legacy_id, title, description, metric, target_value, current_value, status, start_date, due_date, assigned_to, created_by, metadata)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) RETURNING id`, [workspace, legacyId, title, String(input.description || '').trim().slice(0, 5000) || null, String(input.metric || 'Completed tasks').trim().slice(0, 120), targetValue, currentValue, status, input.start_date || input.startDate || null, input.due_date || input.dueDate || null, assignedTo, actorId, JSON.stringify({ source: 'goals_workspace' })]);
    const goalId = rows[0]?.id;
    await insertAudit(workspace, actor, 'goal_created', 'goal', goalId, { legacy_id: legacyId, title, assigned_to: input.assigned_to || input.assignedTo || actor.id });
    await enqueueOutbox(workspace, 'goal_created', 'goal', goalId, { legacy_id: legacyId, assigned_to: input.assigned_to || input.assignedTo || actor.id }, `goal_created:${legacyId}`);
    return getGoal(workspace, { ...actor, role: 'super_admin' }, legacyId);
  }
  async function updateGoal(workspace, actor, identifier, patch = {}) {
    const current = await getGoal(workspace, actor, identifier);
    if (!current) return null;
    const fields = []; const params = [];
    const assign = (column, value) => { params.push(value); fields.push(`${column} = $${params.length}`); };
    if (patch.title !== undefined) assign('title', String(patch.title || '').trim().slice(0, 160));
    if (patch.description !== undefined) assign('description', String(patch.description || '').trim().slice(0, 5000) || null);
    if (patch.metric !== undefined) assign('metric', String(patch.metric || '').trim().slice(0, 120));
    if (patch.target_value !== undefined || patch.targetValue !== undefined) assign('target_value', Math.max(0, Number(patch.target_value ?? patch.targetValue) || 0));
    if (patch.current_value !== undefined || patch.currentValue !== undefined) assign('current_value', Math.max(0, Number(patch.current_value ?? patch.currentValue) || 0));
    if (patch.status !== undefined && goalStatuses.has(String(patch.status).toLowerCase())) assign('status', String(patch.status).toLowerCase());
    if (patch.start_date !== undefined || patch.startDate !== undefined) assign('start_date', patch.start_date ?? patch.startDate ?? null);
    if (patch.due_date !== undefined || patch.dueDate !== undefined) assign('due_date', patch.due_date ?? patch.dueDate ?? null);
    if (patch.assigned_to !== undefined || patch.assignedTo !== undefined) {
      const requested = patch.assigned_to ?? patch.assignedTo;
      const target = requested ? await findUser(workspace, requested) : null;
      if (requested && (!target || target.status !== 'active')) return null;
      assign('assigned_to', target ? await resolveUserId(workspace, target.id) : null);
    }
    if (!fields.length) return current;
    const dbRows = await sql.query('SELECT id FROM crm.goals WHERE workspace_id=$1 AND (id::text=$2 OR legacy_id=$2) AND deleted_at IS NULL LIMIT 1', [workspace, String(identifier)]);
    const goalId = dbRows[0]?.id;
    if (!goalId) return null;
    params.push(goalId);
    await sql.query(`UPDATE crm.goals SET ${fields.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params);
    await insertAudit(workspace, actor, 'goal_updated', 'goal', goalId, patch);
    await enqueueOutbox(workspace, 'goal_updated', 'goal', goalId, { legacy_id: identifier, fields: Object.keys(patch) });
    return getGoal(workspace, { ...actor, role: 'super_admin' }, identifier);
  }

  async function listNotifications(workspace, userIdentifier) {
    const userId=await resolveUserId(workspace,userIdentifier);
    if(!userId)return[];
    // Accountability alerts must always pass the current assignment proof;
    // never expose a stale durable row through the generic feed.
    const rows=await sql.query(`SELECT n.id,n.event_key AS event_type,n.title,n.message,n.related_entity_type,n.related_entity_id,n.dedupe_key,n.is_read,n.read_at,n.created_at FROM crm.notifications n WHERE n.user_id=$1
      AND n.related_entity_type IS DISTINCT FROM 'lead_assignment_response'
      AND n.related_entity_type IS DISTINCT FROM 'lead_attention'
      AND (n.event_key IS NULL OR n.event_key NOT IN ('lead_response_due_soon','lead_response_overdue'))
      AND n.event_key IS DISTINCT FROM 'lead_needs_attention'
      AND (n.related_entity_type IS DISTINCT FROM 'follow_up' OR EXISTS (
        ${followUpSelect} WHERE f.id=n.related_entity_id AND f.workspace_id=$2 AND f.deleted_at IS NULL AND f.assigned_agent_id=$1 AND (n.event_key NOT IN ('follow_up_due','follow_up_overdue') OR (f.cancelled_by_closure=false AND f.status NOT IN ('Completed','Cancelled')))
      )) ORDER BY n.created_at DESC`,[userId,workspace]);
    const actionAlerts=await leadReminderFeed.list({workspaceId:workspace,userId});
    return [...rows,...actionAlerts].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))
      .map(item=>['deal_closed_lost','opportunity_closed_lost'].includes(item.event_type)?{...item,event_type:'opportunity_not_interested',title:'Lead marked Not Interested',message:String(item.message||'').replace(/closed lost/gi,'Not Interested')}:item);
  }
  async function markNotificationRead(workspace,userIdentifier,identifier) {
    const userId=await resolveUserId(workspace,userIdentifier);
    if(!userId)return false;
    const key=String(identifier||'');
    if(!key || key.length>512 || /[\x00-\x1f\x7f]/.test(key))return false;
    // Ordinary notification reads need no lead projection. Reserved action
    // alerts are excluded even if their stored type/event is malformed. They
    // must pass the corresponding exact current-ownership validator below.
    const rows=await sql.query(`UPDATE crm.notifications SET is_read=true,read_at=now()
      WHERE user_id=$1 AND (id::text=$2 OR dedupe_key=$2)
        AND related_entity_type IS DISTINCT FROM 'lead_assignment_response'
        AND related_entity_type IS DISTINCT FROM 'lead_attention'
        AND (event_key IS NULL OR event_key NOT IN ('lead_response_due_soon','lead_response_overdue'))
        AND event_key IS DISTINCT FROM 'lead_needs_attention'
      RETURNING id`,[userId,key]);
    if(Array.isArray(rows)&&rows.length>0)return true;
    return leadReminderFeed.mark({workspaceId:workspace,userId,identifier:key});
  }
  async function markAllNotificationsRead(workspace,userIdentifier) { const userId=await resolveUserId(workspace,userIdentifier);await sql.query('UPDATE crm.notifications SET is_read=true,read_at=now() WHERE user_id=$1 AND is_read=false',[userId]);return true; }
  const webhookColumns = 'id,legacy_id,name AS connection_name,source_platform,source_type,secret_hash,status,intake_mode,field_mappings,default_lead_source,default_lead_status,default_tags,default_assigned_team_id,default_assigned_agent_id,auto_assign_lead,duplicate_check_rule,failed_attempts,unauthorized_attempts,last_received_at,created_by,created_at,updated_at';
  async function listWebhookConnections(workspace) { return sql.query(`SELECT ${webhookColumns} FROM crm.webhook_connections WHERE workspace_id=$1 ORDER BY created_at DESC`,[workspace]); }
  async function getWebhookConnection(workspace, identifier) { const rows=await sql.query(`SELECT ${webhookColumns} FROM crm.webhook_connections WHERE workspace_id=$1 AND (id::text=$2 OR legacy_id=$2) LIMIT 1`,[workspace,String(identifier)]);return rows[0]||null; }
  const metaStagingColumns = 'm.id,m.external_lead_id,m.idempotency_key,m.form_id,m.form_name,m.platform,m.source_channel,m.source_medium,m.source_label,m.ingested_via,m.campaign_id,m.campaign_name,m.adset_id,m.adset_name,m.ad_id,m.ad_name,m.page_id,m.full_name,m.phone,m.whatsapp_number,m.normalized_phone,m.phone_validation_status,m.phone_validation_reason,m.email,m.city,m.country,m.area,m.interested_in,m.interest_category,m.property_type,m.residential_property_type,m.commercial_property_type,m.budget,m.residential_budget,m.commercial_budget,m.purpose,m.residential_investment_purpose,m.commercial_investment_purpose,m.payment_preference,m.preferred_contact_method,m.buying_timeline,m.purchase_timeline,m.site_visit_interest,m.investment_type,m.down_payment,m.active_contact,m.consent_status,m.consent_at,m.submitted_at,m.review_status,m.feedback_status,m.review_notes,m.outcome,m.crm_lead_id,m.is_duplicate,m.duplicate_status,m.duplicate_review_status,m.duplicate_of_lead_id,m.duplicate_of_staging_id,m.duplicate_reason,m.duplicate_detected_at,m.raw_payload,m.feedback_payload,m.error_message,m.reviewed_by,m.reviewed_at,m.crm_sent_at,m.feedback_sent_at,m.created_at,m.updated_at,u.full_name AS reviewer_name,l.legacy_id AS crm_lead_legacy_id,ls.name AS crm_status,l.priority AS crm_priority,au.full_name AS crm_assigned_agent,au.legacy_id AS crm_assigned_agent_id,t.name AS crm_assigned_team,t.legacy_id AS crm_assigned_team_id,dl.legacy_id AS duplicate_match_lead_id,dl.full_name AS duplicate_match_name,ds.full_name AS duplicate_match_staging_name,ds.submitted_at AS duplicate_match_submitted_at,CASE WHEN jsonb_typeof(l.metadata->\'tags\')=\'array\' THEN l.metadata->\'tags\' WHEN jsonb_typeof(l.metadata->\'tags\')=\'string\' THEN to_jsonb(regexp_split_to_array(l.metadata->>\'tags\',\'[|;,]\')) ELSE \'[]\'::jsonb END AS crm_tags';
  function metaStagingColumnsFor(options, list = false) {
    return (list ? metaStagingColumns.replace(',m.raw_payload,m.feedback_payload','') : metaStagingColumns)
      .replace('ls.name AS crm_status', () => `CASE WHEN l.id IS NULL THEN NULL ELSE ${sqlLeadProjectedStatus('l','ls.name',options)} END AS crm_status, (l.id IS NOT NULL AND ${sqlLeadIsNew('l','ls.name',options)}) AS crm_is_new`);
  }
  function metaStagingRecord(row) {
    if (!row) return null;
    return {
      ...row,
      raw_payload: row.raw_payload || {},
      feedback_payload: row.feedback_payload || {},
      crm_tags: [...(row.crm_is_new === true ? ['New'] : []), ...normalizeTags(stripNewTags(valueArray(row.crm_tags)))],
      crm_assigned_agent: row.crm_assigned_agent || '',
      crm_assigned_team: row.crm_assigned_team || '',
      crm_status: row.crm_status || '',
      crm_priority: row.crm_priority || ''
    };
  }
  const metaStagingFrom = `FROM crm.meta_lead_staging m
    LEFT JOIN crm.users u ON u.id=m.reviewed_by
    LEFT JOIN crm.leads l ON l.id=m.crm_lead_id AND l.workspace_id=m.workspace_id AND l.deleted_at IS NULL
    LEFT JOIN crm.lead_statuses ls ON ls.id=l.status_id
    LEFT JOIN crm.users au ON au.id=l.assigned_agent_id
    LEFT JOIN crm.teams t ON t.id=l.assigned_team_id
    LEFT JOIN crm.leads dl ON dl.id=m.duplicate_of_lead_id AND dl.workspace_id=m.workspace_id AND dl.deleted_at IS NULL
    LEFT JOIN crm.meta_lead_staging ds ON ds.id=m.duplicate_of_staging_id AND ds.workspace_id=m.workspace_id`;
  // The same predicates drive the four cards, their prospective counts, and
  // the selected table. Manual duplicate decisions are authoritative, just as
  // they are in the row's duplicate badge; a cleared false positive is not a
  // duplicate even when the original detection still says Duplicate.
  const metaCardPredicates = Object.freeze({
    pending: "m.review_status='Pending review'",
    sent: "(m.review_status='Sent to CRM' OR m.crm_lead_id IS NOT NULL)",
    ready: "m.feedback_status IN ('Ready for Meta','Queued')",
    duplicate: "(m.duplicate_review_status <> 'Not a duplicate' AND (m.duplicate_status='Duplicate' OR m.duplicate_review_status IN ('Confirmed duplicate','Merged')))"
  });
  function metaCardPredicate(card) {
    if (!card) return '';
    if (!Object.hasOwn(metaCardPredicates, card)) throw new Error('Invalid Meta Intake card filter.');
    return metaCardPredicates[card];
  }
  function metaQualityPredicate(quality) {
    // Keep other legacy quality filters on their existing classifier values.
    if (quality === 'duplicate') return metaCardPredicates.duplicate;
    if (quality === 'possible_duplicate') return "m.duplicate_status='Possible duplicate' AND m.duplicate_review_status <> 'Not a duplicate'";
    if (quality === 'invalid_phone') return "m.phone_validation_status IN ('incomplete','too_long','invalid_format')";
    if (quality === 'unique') return "m.duplicate_status='Unique' AND m.phone_validation_status='valid'";
    return '';
  }
  function metaStagingFilter(filters = {}) {
    const clauses = ['m.workspace_id=$1']; const params = [filters.workspace || null];
    const add = (value, sqlPart) => { if (value) { params.push(value); clauses.push(sqlPart.replace('?', `$${params.length}`)); } };
    const card = metaCardPredicate(filters.cardFilter);
    // A card replaces its conflicting dropdown, rather than creating an
    // impossible intersection. Enforce this on the server as well as the UI.
    if (!['pending', 'sent'].includes(filters.cardFilter)) add(filters.status, 'm.review_status=?');
    add(filters.formId, 'm.form_id=?'); add(filters.dateFrom, 'm.submitted_at >= ?::date');
    const quality = filters.cardFilter === 'duplicate' ? '' : metaQualityPredicate(filters.quality);
    if (quality) clauses.push(quality);
    if (card) clauses.push(card);
    if (filters.source) { params.push(filters.source); clauses.push(`lower(coalesce(m.source_channel,''))=lower($${params.length})`); }
    if (filters.interest) { params.push(`%${String(filters.interest).toLowerCase()}%`); clauses.push(`(lower(coalesce(m.interested_in,'')) LIKE $${params.length} OR lower(coalesce(m.property_type,'')) LIKE $${params.length} OR lower(coalesce(m.interest_category,'')) LIKE $${params.length})`); }
    if (filters.clientType && ['local', 'international', 'unknown'].includes(String(filters.clientType).toLowerCase())) { params.push(String(filters.clientType).toLowerCase()); clauses.push(`${clientTypeSqlExpression('m')} = $${params.length}`); }
    if (filters.city) { params.push(String(filters.city).trim().toLowerCase()); clauses.push(`lower(btrim(coalesce(m.city,''))) = $${params.length}`); }
    if (filters.dateTo) { params.push(filters.dateTo); clauses.push(`m.submitted_at < ($${params.length}::date + interval '1 day')`); }
    if (filters.search) { params.push(`%${String(filters.search).toLowerCase()}%`); clauses.push(`(lower(coalesce(m.full_name,'')) LIKE $${params.length} OR lower(coalesce(m.phone,'')) LIKE $${params.length} OR lower(coalesce(m.whatsapp_number,'')) LIKE $${params.length} OR lower(coalesce(m.email,'')) LIKE $${params.length} OR lower(coalesce(m.external_lead_id,'')) LIKE $${params.length} OR lower(coalesce(m.form_name,'')) LIKE $${params.length} OR lower(coalesce(m.form_id,'')) LIKE $${params.length} OR lower(coalesce(m.campaign_name,'')) LIKE $${params.length} OR lower(coalesce(m.campaign_id,'')) LIKE $${params.length} OR lower(coalesce(m.adset_name,'')) LIKE $${params.length} OR lower(coalesce(m.adset_id,'')) LIKE $${params.length})`); }
    return { clauses, params };
  }
  function metaStagingPage(filters = {}) {
    const requestedPage = Number.parseInt(filters.page, 10); const requestedSize = Number.parseInt(filters.pageSize, 10);
    const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const pageSize = Number.isFinite(requestedSize) ? Math.min(100, Math.max(10, requestedSize)) : 25;
    return { page, pageSize, offset: (page - 1) * pageSize };
  }
  async function listMetaLeadStaging(workspace, filters = {}) {
    const { clauses, params } = metaStagingFilter({ ...filters, workspace }); const { pageSize, offset } = metaStagingPage(filters);
    params.push(pageSize, offset);
    const columns = metaStagingColumnsFor({ includeTasks: await hasTaskEvidenceSchema() },true);
    const rows = await sql.query(`SELECT ${columns} ${metaStagingFrom} WHERE ${clauses.join(' AND ')} ORDER BY m.submitted_at DESC NULLS LAST, m.created_at DESC, m.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return rows.map(metaStagingRecord);
  }
  async function getMetaLeadStagingMetrics(workspace, filters = {}) {
    // Aggregate every prospective card in one workspace-scoped scan. Pending
    // and Sent replace status; Duplicate replaces quality; Ready keeps both.
    // All other filters apply identically to every count and the table.
    metaCardPredicate(filters.cardFilter);
    const { clauses, params } = metaStagingFilter({ ...filters, workspace, cardFilter: '', status: '', quality: '' });
    const status = filters.status ? `m.review_status=$${params.push(filters.status)}` : 'TRUE';
    const quality = metaQualityPredicate(filters.quality) || 'TRUE';
    const baseline = `(${status}) AND (${quality})`;
    const prospective = {
      pending: `(${quality}) AND (${metaCardPredicates.pending})`,
      sent: `(${quality}) AND (${metaCardPredicates.sent})`,
      ready: `(${baseline}) AND (${metaCardPredicates.ready})`,
      duplicate: `(${status}) AND (${metaCardPredicates.duplicate})`
    };
    const matching = filters.cardFilter ? prospective[filters.cardFilter] : baseline;
    const rows = await sql.query(`SELECT
      count(*) FILTER (WHERE ${baseline})::int AS total,
      max(m.updated_at) FILTER (WHERE ${baseline}) AS latest_updated_at,
      count(*) FILTER (WHERE ${matching})::int AS matching_total,
      max(m.updated_at) FILTER (WHERE ${matching}) AS matching_updated_at,
      max(m.updated_at) AS scope_updated_at,
      count(*) FILTER (WHERE ${prospective.pending})::int AS pending_review,
      count(*) FILTER (WHERE ${prospective.sent})::int AS sent_to_crm,
      count(*) FILTER (WHERE ${prospective.ready})::int AS ready_for_meta,
      count(*) FILTER (WHERE ${prospective.duplicate})::int AS duplicate_count,
      count(*) FILTER (WHERE (${baseline}) AND m.phone_validation_status IN ('incomplete','too_long','invalid_format'))::int AS invalid_phone_count
      FROM crm.meta_lead_staging m WHERE ${clauses.join(' AND ')}`, params);
    const row = rows[0] || {};
    const iso = value => value ? new Date(value).toISOString() : '';
    const total = Number(row.total || 0); const updatedAt = iso(row.latest_updated_at);
    const matchingTotal = Number(row.matching_total || 0); const matchingUpdatedAt = iso(row.matching_updated_at);
    const pendingReview = Number(row.pending_review || 0); const sentToCrm = Number(row.sent_to_crm || 0);
    const readyForMeta = Number(row.ready_for_meta || 0); const duplicateCount = Number(row.duplicate_count || 0);
    const invalidPhoneCount = Number(row.invalid_phone_count || 0);
    // Include the base scope timestamp and all prospective counts when a card
    // or conflicting dropdown is active, so changes outside the selected list
    // refresh its neighbouring cards too. Retain the previous unfiltered token.
    const baseVersion = `${total}:${updatedAt}`;
    const version = filters.cardFilter || filters.status || filters.quality
      ? `${baseVersion}|${matchingTotal}:${matchingUpdatedAt}|${iso(row.scope_updated_at)}|${pendingReview}:${sentToCrm}:${readyForMeta}:${duplicateCount}:${invalidPhoneCount}`
      : baseVersion;
    return { total, matchingTotal, updatedAt, matchingUpdatedAt, pendingReview, sentToCrm, readyForMeta, duplicateCount, invalidPhoneCount, version };
  }
  async function getMetaLeadStagingSummary(workspace, filters = {}) {
    const summary = await getMetaLeadStagingMetrics(workspace, filters);
    const cityRows = await sql.query(`SELECT DISTINCT NULLIF(BTRIM(m.city),'') AS city FROM crm.meta_lead_staging m WHERE m.workspace_id=$1 ORDER BY city NULLS LAST`, [workspace]);
    return { ...summary, cities: cityRows.map(row => row.city).filter(Boolean), clientTypes: ['local', 'international', 'unknown'] };
  }
  async function getMetaLeadStagingVersion(workspace, filters = {}) {
    const metrics = await getMetaLeadStagingMetrics(workspace, filters);
    return { total: metrics.matchingTotal, updatedAt: metrics.matchingUpdatedAt, version: metrics.version };
  }
  async function getMetaLeadStaging(workspace, identifier) { const columns = metaStagingColumnsFor({ includeTasks: await hasTaskEvidenceSchema() }); const rows = await sql.query(`SELECT ${columns} ${metaStagingFrom} WHERE m.workspace_id=$1 AND m.id::text=$2 LIMIT 1`, [workspace, String(identifier)]); return metaStagingRecord(rows[0]); }
  async function refreshMetaLeadQuality(workspace, identifier, { preserveManualReview = true } = {}) {
    const current = await getMetaLeadStaging(workspace, identifier);
    if (!current) return null;
    const phoneQuality = analyzePhone(current.phone || current.whatsapp_number || '');
    let leadMatch = null;
    let stagingMatch = null;

    if (phoneQuality.valid && phoneQuality.comparisonDigits) {
      const leadRows = await sql.query(`SELECT l.id,l.legacy_id,l.full_name,l.email,l.phone,l.whatsapp_number,l.created_at
        FROM crm.leads l
        WHERE l.workspace_id=$1 AND l.deleted_at IS NULL
          AND ($3::uuid IS NULL OR l.id <> $3::uuid)
          AND (crm.normalize_phone_for_match(l.phone)=$2 OR crm.normalize_phone_for_match(l.whatsapp_number)=$2 OR ${storedPhoneMatchSql('l.id', '$2')})
        ORDER BY (
          (nullif(lower(btrim($4::text)),'') IS NOT NULL AND lower(btrim(l.full_name))=lower(btrim($4::text)))
          OR (nullif(lower(btrim($5::text)),'') IS NOT NULL AND lower(btrim(l.email))=lower(btrim($5::text)))
        ) DESC,l.created_at ASC,l.id ASC LIMIT 1`, [workspace, phoneQuality.comparisonDigits, current.crm_lead_id || null, current.full_name || '', current.email || '']);
      leadMatch = leadRows[0] || null;

      const stagingRows = await sql.query(`SELECT s.id,s.full_name,s.email,s.phone,s.whatsapp_number,s.submitted_at,s.created_at,s.crm_lead_id
        FROM crm.meta_lead_staging s
        WHERE s.workspace_id=$1 AND s.id <> $2::uuid AND s.normalized_phone=$3
          AND (s.created_at < $4::timestamptz OR (s.created_at=$4::timestamptz AND s.id::text < $2::text))
        ORDER BY (
          (nullif(lower(btrim($5::text)),'') IS NOT NULL AND lower(btrim(s.full_name))=lower(btrim($5::text)))
          OR (nullif(lower(btrim($6::text)),'') IS NOT NULL AND lower(btrim(s.email))=lower(btrim($6::text)))
        ) DESC,s.created_at ASC,s.id ASC LIMIT 1`, [workspace, current.id, phoneQuality.normalizedPhone, current.created_at, current.full_name || '', current.email || '']);
      stagingMatch = stagingRows[0] || null;
    }

    const matched = leadMatch || stagingMatch;
    const supportingIdentityMatches = matched ? sameSupportingIdentity(current, matched) : false;
    const duplicateStatus = matched ? (supportingIdentityMatches ? 'Duplicate' : 'Possible duplicate') : 'Unique';
    const detectedDuplicate = duplicateStatus === 'Duplicate';
    const manualStatuses = new Set(['Confirmed duplicate', 'Not a duplicate', 'Merged']);
    const keepManualStatus = preserveManualReview && manualStatuses.has(current.duplicate_review_status);
    const duplicateReviewStatus = keepManualStatus
      ? current.duplicate_review_status
      : (matched ? 'Pending review' : 'Not required');
    const isDuplicate = duplicateReviewStatus === 'Not a duplicate' ? false : (detectedDuplicate || duplicateReviewStatus === 'Confirmed duplicate' || duplicateReviewStatus === 'Merged');
    const duplicateReason = !matched
      ? null
      : supportingIdentityMatches
        ? `Phone matches ${leadMatch ? 'an existing CRM lead' : 'an earlier Meta submission'} and the name or email also matches.`
        : `Phone matches ${leadMatch ? 'an existing CRM lead' : 'an earlier Meta submission'}, but the name and email need manager review.`;
    const detectedAt = matched ? (current.duplicate_detected_at || new Date().toISOString()) : null;

    await sql.query(`UPDATE crm.meta_lead_staging SET
      normalized_phone=$1,phone_validation_status=$2,phone_validation_reason=$3,
      is_duplicate=$4,duplicate_status=$5,duplicate_review_status=$6,
      duplicate_of_lead_id=$7,duplicate_of_staging_id=$8,duplicate_reason=$9,
      duplicate_detected_at=$10::timestamptz,updated_at=now()
      WHERE id=$11 AND workspace_id=$12`, [
      phoneQuality.normalizedPhone,
      phoneQuality.status,
      phoneQuality.reason,
      isDuplicate,
      duplicateStatus,
      duplicateReviewStatus,
      leadMatch?.id || null,
      leadMatch ? null : stagingMatch?.id || null,
      duplicateReason,
      detectedAt,
      current.id,
      workspace
    ]);
    return getMetaLeadStaging(workspace, current.id);
  }
  async function createMetaLeadStaging(workspace, rawPayload = {}) {
    const raw = rawPayload && rawPayload.data && typeof rawPayload.data === 'object' ? { ...rawPayload, ...rawPayload.data } : rawPayload || {};
    const { externalId } = externalLeadIdentifier(raw); const idempotencyKey = String(raw.idempotency_key || raw.idempotencyKey || externalId || hashToken(JSON.stringify(raw)));
    const fullName = String(metaField(raw, 'full_name', 'name') || [raw.first_name, raw.last_name].filter(Boolean).join(' ') || '').trim();
    const formId = metaField(raw, 'form_id', 'formId');
    const formName = webhookFormName(raw) || metaField(raw, 'form_name', 'formName');
    const platform = String(raw.platform || 'meta').toLowerCase();
    const requestedChannel = String(metaField(raw, 'source_channel', 'channel', 'source_type') || '').toLowerCase().trim();
    const sourceChannel = ({ fb: 'meta_lead_ads', facebook: 'meta_lead_ads', meta: 'meta_lead_ads', 'meta lead ads': 'meta_lead_ads', lead_ads: 'meta_lead_ads', ig: 'meta_instagram', instagram: 'meta_instagram', messenger: 'meta_messenger' }[requestedChannel] || ({ fb: 'meta_lead_ads', facebook: 'meta_lead_ads', meta: 'meta_lead_ads', ig: 'meta_instagram', instagram: 'meta_instagram' }[platform] || requestedChannel || platform)).toLowerCase();
    const sourceLabel = metaField(raw, 'source_label', 'lead_source', 'source') || ({ meta_lead_ads: 'Meta - Lead Ads', meta_messenger: 'Meta - Messenger', meta_instagram: 'Meta - Instagram', website_form: 'Website - Form', website_chat: 'Website - Chat', whatsapp: 'WhatsApp - Organic' }[sourceChannel] || sourceChannel);
    const interestedIn = metaField(raw, 'interested_in', 'interest', 'what_are_you_interested_in?', 'what_are_you_interested_in?_');
    const propertyType = metaField(raw, 'property_type', 'which_property_type_do_you_want_to_go_for?', 'which_property_type?');
    const commercialPropertyType = metaField(raw, 'commercial_property_type', 'which_commercial_property_type?');
    const residentialBudget = metaField(raw, 'residential_budget', 'budget_residential', 'what_is_your_booking_budget_for_residential?');
    const commercialBudget = metaField(raw, 'commercial_budget', 'budget_commercial', 'what_is_your_booking_budget_for_commercial?');
    const residentialPurpose = metaField(raw, 'residential_investment_purpose', 'purpose_of_investment', 'what_is_the_purpose_of_your_investment?', 'select_your_purpose_of_investment');
    const commercialPurpose = metaField(raw, 'commercial_investment_purpose', 'purpose_commercial', 'what_is_the_purpose_of_your_commercial_investment?');
    const purchaseTimeline = metaField(raw, 'purchase_timeline', 'buying_timeline', 'when_are_you_planning_to_buy?', 'when_do_you_want_to_buy?', 'when_are_you_planning_to_buy_a_property_at_aureum_mall_&_residences?_please_share_your_requirements.');
    const investmentType = metaField(raw, 'investment_type', 'select_your_investment_');
    const downPayment = metaField(raw, 'down_payment', 'how_much_down_payment_you_can_pay', 'how_much_down_payment_you_can_manage?');
    const activeContact = metaField(raw, 'active_contact', 'any_active_contact');
    const preferredContactMethod = metaField(raw, 'preferred_contact_method', 'best_contact_method');
    const submittedAt = leadReceivedAt(raw);
    const values = [workspace, externalId || null, idempotencyKey, formId || null, formName || null, String(raw.platform || 'meta'), fullName || null, metaContactField(raw, 'phone', 'phone_number', 'mobile') || null, metaContactField(raw, 'whatsapp', 'whatsapp_number', 'whats_app_number', 'what_is_your_whatsapp_number?', 'what_is_your_whatsapp_number') || null, String(metaField(raw, 'email', 'email_address') || '').trim().toLowerCase() || null, metaField(raw, 'city') || null, metaField(raw, 'area') || null, interestedIn || null, propertyType || null, metaField(raw, 'budget') || residentialBudget || commercialBudget || null, metaField(raw, 'purpose') || residentialPurpose || commercialPurpose || null, purchaseTimeline || null, metaField(raw, 'campaign_name') || null, metaField(raw, 'ad_name') || null, metaField(raw, 'adset_name', 'ad_set_name', 'adsetName', 'adSetName') || null, submittedAt, JSON.stringify(raw)];
    const rows = await sql.query(`INSERT INTO crm.meta_lead_staging (workspace_id,external_lead_id,idempotency_key,form_id,form_name,platform,full_name,phone,whatsapp_number,email,city,area,interested_in,property_type,budget,purpose,buying_timeline,campaign_name,ad_name,adset_name,submitted_at,raw_payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::timestamptz,$22::jsonb) ON CONFLICT (workspace_id,idempotency_key) DO UPDATE SET raw_payload=EXCLUDED.raw_payload,updated_at=now() RETURNING id`, values);
    const stagingId = rows[0]?.id;
    await sql.query(`UPDATE crm.meta_lead_staging SET source_channel=$1,source_medium=$2,source_label=$3,ingested_via=$4,campaign_id=$5,adset_id=$6,ad_id=$7,page_id=$8,country=$9,interest_category=$10,payment_preference=$11,preferred_contact_method=$12,residential_property_type=$13,residential_budget=$14,residential_investment_purpose=$15,commercial_property_type=$16,commercial_budget=$17,commercial_investment_purpose=$18,purchase_timeline=$19,site_visit_interest=$20,investment_type=$21,down_payment=$22,active_contact=$23,consent_status=$24,consent_at=$25,updated_at=now() WHERE id=$26`, [sourceChannel, metaField(raw, 'source_medium', 'medium') || null, sourceLabel, metaField(raw, 'ingested_via', 'ingest_source') || 'zapier', metaField(raw, 'campaign_id', 'campaignId') || null, metaField(raw, 'adset_id', 'ad_set_id', 'adsetId', 'adSetId') || null, metaField(raw, 'ad_id', 'adId') || null, metaField(raw, 'page_id', 'pageId') || null, metaField(raw, 'country') || null, metaField(raw, 'interest_category') || interestedIn || null, metaField(raw, 'payment_preference', 'payment_method') || null, preferredContactMethod || null, metaField(raw, 'residential_property_type') || (propertyType || null), residentialBudget || null, residentialPurpose || null, commercialPropertyType || (propertyType || null), commercialBudget || null, commercialPurpose || null, purchaseTimeline || null, metaField(raw, 'site_visit_interest') || null, investmentType || null, downPayment || null, activeContact !== undefined && activeContact !== null ? activeContact : null, metaField(raw, 'consent_status') !== '' ? metaField(raw, 'consent_status') : null, timestampValue(metaField(raw, 'consent_at')) || null, stagingId]);
    return refreshMetaLeadQuality(workspace, stagingId, { preserveManualReview: false });
  }
  async function updateMetaLeadStaging(workspace, identifier, actor, patch = {}) {
    const current = await getMetaLeadStaging(workspace, identifier); if (!current) return null;
    const fields = []; const params = [workspace]; const assign = (column, value) => { params.push(value); fields.push(`${column}=$${params.length}`); };
    for (const column of ['full_name','phone','whatsapp_number','email','city','country','area','interested_in','interest_category','property_type','residential_property_type','commercial_property_type','budget','residential_budget','commercial_budget','purpose','residential_investment_purpose','commercial_investment_purpose','payment_preference','preferred_contact_method','buying_timeline','purchase_timeline','site_visit_interest','investment_type','down_payment','active_contact','consent_status','source_medium','platform','page_id','campaign_name','campaign_id','ad_name','ad_id','adset_name','adset_id','form_name','form_id']) if (patch[column] !== undefined) assign(column, patch[column] || null);
    if (patch.review_status !== undefined) assign('review_status', patch.review_status); if (patch.feedback_status !== undefined) assign('feedback_status', patch.feedback_status); if (patch.review_notes !== undefined) assign('review_notes', patch.review_notes || null); if (patch.outcome !== undefined) assign('outcome', patch.outcome || null); if (patch.feedback_payload !== undefined) assign('feedback_payload', JSON.stringify(patch.feedback_payload || {}));
    if (patch.duplicate_review_status !== undefined) {
      const allowed = ['Not required', 'Pending review', 'Confirmed duplicate', 'Not a duplicate', 'Merged'];
      if (!allowed.includes(patch.duplicate_review_status)) throw new Error('Choose a valid duplicate review decision.');
      assign('duplicate_review_status', patch.duplicate_review_status);
      if (patch.duplicate_review_status === 'Not a duplicate') assign('is_duplicate', false);
      if (['Confirmed duplicate', 'Merged'].includes(patch.duplicate_review_status)) assign('is_duplicate', true);
    }
    if (patch.review_status && patch.review_status !== current.review_status) { assign('reviewed_by', await resolveUserId(workspace, actor?.id || actor)); assign('reviewed_at', new Date().toISOString()); }
    if (!fields.length) return current; params.push(current.id); const rows = await sql.query(`UPDATE crm.meta_lead_staging SET ${fields.join(',')},updated_at=now() WHERE id=$${params.length} AND workspace_id=$1 RETURNING id`, params); await insertAudit(workspace, actor, 'meta_staging_updated', 'meta_lead_staging', current.id, patch);
    const identityChanged = ['full_name', 'phone', 'whatsapp_number', 'email'].some(column => patch[column] !== undefined);
    return identityChanged ? refreshMetaLeadQuality(workspace, rows[0]?.id, { preserveManualReview: false }) : getMetaLeadStaging(workspace, rows[0]?.id);
  }

  function metaLeadMatchMethod(lead, staging) {
    const externalLeadId = String(staging?.external_lead_id || '').trim();
    if (externalLeadId && String(lead?.external_lead_id || '').trim() === externalLeadId) return 'external_lead_id';
    const stagingPhone = String(staging?.phone || staging?.whatsapp_number || '').replace(/\D/g, '');
    const leadPhones = [
      lead?.phone,
      lead?.whatsapp_number,
      ...(Array.isArray(lead?.phone_numbers)
        ? lead.phone_numbers.map(entry => entry?.normalized_number || entry?.normalized_e164 || entry?.raw_number || entry?.number)
        : [])
    ].map(value => String(value || '').replace(/\D/g, '')).filter(Boolean);
    if (stagingPhone && leadPhones.some(value => value === stagingPhone || value.slice(-10) === stagingPhone.slice(-10))) return 'phone';
    const email = String(staging?.email || '').trim().toLowerCase();
    if (email && email === String(lead?.email || '').trim().toLowerCase()) return 'email';
    return 'new';
  }

  function metaLeadMetadata(staging, matchMethod, reconciliationStatus) {
    const rawPayload = valueObject(staging?.raw_payload);
    const attribution = metaAttributionRecord(staging, {
      source: staging?.source_label || staging?.source_channel || 'Meta - Lead Ads',
      reconciliation_status: reconciliationStatus,
      match_method: matchMethod,
      staging_id: staging?.id
    }) || {};
    const metadata = {
      meta_attribution: attribution,
      meta_raw_payload: rawPayload,
      meta_staging_id: staging?.id || null,
      external_lead_id: staging?.external_lead_id || null,
      idempotency_key: staging?.idempotency_key || null,
      source_form: staging?.form_name || null,
      source_form_name: staging?.form_name || null,
      form_id: staging?.form_id || null,
      campaign_id: staging?.campaign_id || null,
      campaign_name: staging?.campaign_name || null,
      adset_id: staging?.adset_id || null,
      adset_name: staging?.adset_name || null,
      ad_id: staging?.ad_id || null,
      ad_name: staging?.ad_name || null,
      page_id: staging?.page_id || null,
      source_channel: staging?.source_channel || null,
      source_medium: staging?.source_medium || null,
      ingested_via: staging?.ingested_via || null,
      country: staging?.country || null,
      commercial_property_type: staging?.commercial_property_type || null,
      residential_property_type: staging?.residential_property_type || null,
      residential_budget: staging?.residential_budget || null,
      commercial_budget: staging?.commercial_budget || null,
      residential_investment_purpose: staging?.residential_investment_purpose || null,
      commercial_investment_purpose: staging?.commercial_investment_purpose || null,
      investment_type: staging?.investment_type || null,
      down_payment: staging?.down_payment || null,
      active_contact: staging?.active_contact ?? null,
      preferred_contact_method: staging?.preferred_contact_method || null
    };
    return Object.fromEntries(Object.entries(metadata).filter(([, value]) => value !== null && value !== undefined && (typeof value !== 'string' || value.trim() !== '')));
  }

  async function attachMetaLeadAttribution(workspace, lead, staging, actor, matchMethod) {
    const leadDbId = await resolveLeadId(workspace, lead.id);
    if (!leadDbId) return lead;
    const reconciliationStatus = matchMethod === 'new' ? 'created' : 'linked_existing';
    const metadata = metaLeadMetadata(staging, matchMethod, reconciliationStatus);
    await sql.query(`UPDATE crm.leads
      SET external_source=CASE WHEN external_source IS NULL THEN 'meta' ELSE external_source END,
          external_lead_id=CASE WHEN external_lead_id IS NULL THEN $2 ELSE external_lead_id END,
          idempotency_key=CASE WHEN idempotency_key IS NULL THEN $3 ELSE idempotency_key END,
          metadata=coalesce(metadata,'{}'::jsonb) || $4::jsonb,
          updated_at=now()
      WHERE id=$1 AND workspace_id=$5`, [leadDbId, staging.external_lead_id || null, staging.idempotency_key || null, JSON.stringify(metadata), workspace]);
    await sql.query(`UPDATE crm.customers
      SET metadata=coalesce(metadata,'{}'::jsonb) || $2::jsonb, updated_at=now()
      WHERE workspace_id=$1 AND lead_id=$3 AND deleted_at IS NULL`, [workspace, JSON.stringify(metadata), leadDbId]);
    await insertAudit(workspace, actor, 'meta_lead_reconciled', 'lead', leadDbId, {
      meta_staging_id: staging.id,
      external_lead_id: staging.external_lead_id || null,
      match_method: matchMethod,
      reconciliation_status: reconciliationStatus
    });
    return getLead(workspace, lead.id);
  }

  async function resolveMetaPromotionAssignment(workspace, actor, options = {}) {
    const assignedAgent = String(options.assigned_agent_id || options.assignedAgentId || '').trim();
    const assignedTeam = String(options.assigned_team_id || options.assignedTeamId || '').trim();
    if (!assignedAgent && !assignedTeam) return null;
    if (!['super_admin', 'sales_manager', 'project_manager'].includes(actor?.role)) throw new Error('Only a manager can assign Meta leads while sending them to the CRM.');
    const agent = assignedAgent ? await findUser(workspace, assignedAgent) : null;
    if (assignedAgent && (!agent || !['active', 'Active'].includes(String(agent.status || 'active')) || !['sales_agent', 'sales_manager'].includes(agent.role))) throw new Error('Choose an active sales agent.');
    if (isSalesManagerScopeRole(actor.role) && agent && agent.team_id !== actor.team_id) throw new Error('You can only assign leads to an agent in your team.');
    const teamIdentifier = agent?.team_id || assignedTeam || (isSalesManagerScopeRole(actor.role) ? actor.team_id : null);
    const teamId = teamIdentifier ? await resolveTeamId(workspace, teamIdentifier) : null;
    if (teamIdentifier && !teamId) throw new Error('The selected team could not be found.');
    if (isSalesManagerScopeRole(actor.role) && teamIdentifier !== actor.team_id) throw new Error('You can only assign leads to your team.');
    return { agentIdentifier: agent ? (agent.id || agent.legacy_id || assignedAgent) : null, agentId: agent ? await resolveUserId(workspace, agent.id || agent.legacy_id) : null, teamIdentifier, teamId };
  }

  async function assignExistingMetaLead(workspace, identifier, actor, assignment) {
    if (!assignment) return getLead(workspace, identifier);
    const lead = await getLead(workspace, identifier); if (!lead) return null;
    const id = await resolveLeadId(workspace, identifier); const previousAgentId = await resolveUserId(workspace, lead.assigned_agent_id); const previousTeamId = await resolveTeamId(workspace, lead.assigned_team_id); const followUpAgentId = assignment.agentId || await resolveUserId(workspace, actor.id);
    const moved = await moveLeadAssignment(workspace,{leadId:id,observedAgentId:previousAgentId,observedTeamId:previousTeamId,agentId:assignment.agentId,teamId:assignment.teamId,followUpAgentId,actorId:await resolveUserId(workspace,actor.id),source:'meta_intake'});
    if (!moved) return null;
    const {eventType} = moved;
    await pipeline.recordActivity(workspace, actor, { leadId: id, type: 'Lead assigned', description: assignment.agentIdentifier ? `Assigned to ${String(lead.assigned_agent || 'the selected sales agent')}.` : 'Assigned to a team queue.' });
    await insertAudit(workspace, actor, 'lead_assigned', 'lead', id, { assigned_agent_id: assignment.agentIdentifier || null, assigned_team_id: assignment.teamIdentifier || null, source: 'meta_intake' });
    await enqueueOutbox(workspace, 'lead_assigned', 'lead', id, { assigned_agent_id: assignment.agentIdentifier || null, assigned_team_id: assignment.teamIdentifier || null }, `lead_assigned:${id}:${assignment.agentIdentifier || 'team'}:${assignment.teamIdentifier || 'none'}`);
    const updated = await getLead(workspace, identifier);
    if (eventType === 'reassigned') await createLeadReassignmentNotification(workspace, id, updated, assignment.agentId, lead.assigned_agent, actor);
    if (assignment.agentId) { await ensureTaggedLeadCustomer(workspace, identifier, actor, null, updated); await syncLeadFollowUpTag(workspace, actor, await getLead(workspace, identifier)); }
    return getLead(workspace, identifier);
  }

  async function promoteMetaLeadStaging(workspace, identifier, actor, options = {}) {
    const current = await refreshMetaLeadQuality(workspace, identifier, { preserveManualReview: true }); if (!current) return null; if (current.crm_lead_id || current.review_status === 'Sent to CRM') return current;
    if (['incomplete', 'too_long', 'invalid_format'].includes(current.phone_validation_status)) throw new Error('Correct the invalid phone number before sending this Meta lead to the CRM.');
    const duplicateDecisionResolved = current.duplicate_status === 'Unique' || ['Confirmed duplicate', 'Not a duplicate', 'Merged'].includes(current.duplicate_review_status);
    if (!duplicateDecisionResolved) throw new Error('Review the duplicate warning before sending this Meta lead to the CRM.');
    const assignment = await resolveMetaPromotionAssignment(workspace, actor, options);
    const bulkApproved = Boolean(options.bulk_approve || options.auto_approve);
    if (current.review_status !== 'Reviewed' || !String(current.outcome || '').trim()) {
      if (!bulkApproved) throw new Error('Review the Meta lead and choose an outcome before sending it to the CRM.');
      const outcome = String(options.outcome || current.outcome || 'New').trim();
      if (!statusTags.isValid(outcome)) throw new Error('Choose a valid CRM outcome before sending the selected leads.');
      await sql.query(`UPDATE crm.meta_lead_staging SET review_status='Reviewed',outcome=$1,reviewed_by=$2,reviewed_at=now(),updated_at=now() WHERE id=$3 AND workspace_id=$4`, [outcome, await resolveUserId(workspace, actor.id), current.id, workspace]);
      await insertAudit(workspace, actor, 'meta_staging_bulk_approved', 'meta_lead_staging', current.id, { outcome, assigned_agent_id: assignment?.agentIdentifier || null, assigned_team_id: assignment?.teamIdentifier || null });
    }
    const reviewed = await getMetaLeadStaging(workspace, identifier);
    let duplicate = null;
    if (reviewed.duplicate_review_status !== 'Not a duplicate') {
      if (reviewed.duplicate_match_lead_id) duplicate = await getLead(workspace, reviewed.duplicate_match_lead_id);
      if (!duplicate && reviewed.duplicate_of_staging_id) {
        const earlier = await getMetaLeadStaging(workspace, reviewed.duplicate_of_staging_id);
        if (earlier?.crm_lead_id) duplicate = await getLead(workspace, earlier.crm_lead_legacy_id || earlier.crm_lead_id);
        else if (reviewed.duplicate_review_status === 'Confirmed duplicate') throw new Error('Send the original Meta submission to the CRM before linking this duplicate.');
      }
      if (!duplicate) duplicate = await findLeadDuplicate(workspace, { phone: reviewed.phone || '', email: reviewed.email || '', externalLeadId: reviewed.external_lead_id || '' });
    }
    const matchMethod = duplicate ? metaLeadMatchMethod(duplicate, reviewed) : 'new';
    const lead = duplicate
      ? await attachMetaLeadAttribution(workspace, duplicate, reviewed, actor, matchMethod)
      : await createLead({ workspaceId: workspace, actor, lead: { full_name: reviewed.full_name || 'Unnamed Meta lead', phone: reviewed.phone || '', whatsapp_number: reviewed.whatsapp_number || '', email: reviewed.email || '', city: reviewed.city, area: reviewed.area, interested_in: reviewed.interested_in || 'General enquiry', property_type: reviewed.property_type, budget: reviewed.budget, purpose: reviewed.purpose, buying_timeline: reviewed.buying_timeline, lead_source: 'Facebook', status: reviewed.outcome && statusTags.isValid(reviewed.outcome) ? reviewed.outcome : 'New', assigned_agent_id: assignment?.agentIdentifier || null, assigned_team_id: assignment?.teamIdentifier || null, external_source: 'meta', external_lead_id: reviewed.external_lead_id || null, idempotency_key: reviewed.idempotency_key, received_at: reviewed.submitted_at, metadata: { ...reviewed.raw_payload, ...metaLeadMetadata(reviewed, 'new', 'created') } } });
    if (duplicate && assignment) await assignExistingMetaLead(workspace, duplicate.id, actor, assignment);
    const leadDbId = await resolveLeadId(workspace, lead.id); await sql.query(`UPDATE crm.meta_lead_staging SET crm_lead_id=$1,review_status='Sent to CRM',crm_sent_at=coalesce(crm_sent_at,now()),updated_at=now() WHERE id=$2`, [leadDbId, reviewed.id]); await insertAudit(workspace, actor, 'meta_staging_sent_to_crm', 'meta_lead_staging', reviewed.id, { crm_lead_id: lead.id, duplicate: Boolean(duplicate), match_method: matchMethod, assigned_agent_id: assignment?.agentIdentifier || null, assigned_team_id: assignment?.teamIdentifier || null }); return getMetaLeadStaging(workspace, identifier);
  }
  async function bulkDeleteMetaLeadStaging(workspace, identifiers, actor) {
    const ids = [...new Set((Array.isArray(identifiers) ? identifiers : []).map(value => String(value || '').trim()).filter(value => /^[0-9a-f-]{36}$/i.test(value)))];
    if (!ids.length) return { deleted: [], skipped: [] };
    const rows = await sql.query(`DELETE FROM crm.meta_lead_staging
      WHERE workspace_id=$1
        AND id=ANY($2::uuid[])
        AND crm_lead_id IS NULL
        AND review_status <> 'Sent to CRM'
        AND duplicate_status = 'Duplicate'
        AND duplicate_review_status IN ('Confirmed duplicate','Merged')
      RETURNING id`, [workspace, ids]);
    const deleted = rows.map(row => String(row.id));
    for (const id of deleted) await insertAudit(workspace, actor, 'meta_staging_deleted', 'meta_lead_staging', id, { reason: 'Confirmed duplicate removed from Meta Intake' });
    return { deleted, skipped: ids.filter(id => !deleted.includes(id)) };
  }
  async function createWebhookConnection(workspace, actor, input) { const legacyId=input.id||`wh_${crypto.randomUUID().slice(0,10)}`;const secretHash=input.secret_hash||hashToken(input.secret||'');const sourcePlatform=String(input.source_platform||input.sourcePlatform||'webhook').toLowerCase();const intakeMode=input.intake_mode||input.intakeMode||(sourcePlatform==='meta'?'staging':'crm');const rows=await sql.query(`INSERT INTO crm.webhook_connections (workspace_id,legacy_id,name,source_platform,source_type,secret_hash,status,intake_mode,field_mappings,default_lead_source,default_lead_status,default_tags,auto_assign_lead,duplicate_check_rule,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb,$13,$14,$15) RETURNING ${webhookColumns}`,[workspace,legacyId,input.connection_name||input.connectionName||'Webhook connection',sourcePlatform,input.source_type||input.sourceType||sourcePlatform,secretHash,String(input.status||'inactive').toLowerCase(),intakeMode,JSON.stringify(input.field_mappings||input.fieldMappings||{}),input.default_lead_source||input.defaultLeadSource||null,input.default_lead_status||input.defaultLeadStatus||'New',JSON.stringify(input.default_tags||input.defaultTags||[]),Boolean(input.auto_assign_lead||input.autoAssignLead),input.duplicate_check_rule||input.duplicateCheckRule||'externalLeadId',await resolveUserId(workspace,actor.id)]);const agentId=await resolveUserId(workspace,input.default_assigned_agent||input.defaultAssignedAgent);const teamId=await resolveTeamId(workspace,input.default_assigned_team||input.defaultAssignedTeam);if(agentId||teamId)await sql.query('UPDATE crm.webhook_connections SET default_assigned_agent_id=$1,default_assigned_team_id=$2 WHERE id=$3',[agentId,teamId,rows[0].id]);return getWebhookConnection(workspace,legacyId); }
  async function updateWebhookConnection(workspace, identifier, patch) { const current=await getWebhookConnection(workspace,identifier);if(!current)return null;const fields=[];const params=[];const assign=(column,value)=>{params.push(value);fields.push(`${column}=$${params.length}`)};if(patch.connection_name!==undefined||patch.connectionName!==undefined)assign('name',patch.connection_name||patch.connectionName);if(patch.source_platform!==undefined||patch.sourcePlatform!==undefined)assign('source_platform',patch.source_platform||patch.sourcePlatform);if(patch.source_type!==undefined||patch.sourceType!==undefined)assign('source_type',patch.sourceType||patch.source_type);if(patch.status!==undefined)assign('status',String(patch.status).toLowerCase());if(patch.intake_mode!==undefined||patch.intakeMode!==undefined)assign('intake_mode',patch.intake_mode||patch.intakeMode);if(patch.secret_hash!==undefined)assign('secret_hash',patch.secret_hash);if(patch.field_mappings!==undefined||patch.fieldMappings!==undefined)assign('field_mappings',JSON.stringify(patch.field_mappings||patch.fieldMappings||{}));if(patch.default_lead_source!==undefined||patch.defaultLeadSource!==undefined)assign('default_lead_source',patch.default_lead_source||patch.defaultLeadSource);if(patch.default_lead_status!==undefined||patch.defaultLeadStatus!==undefined)assign('default_lead_status',patch.default_lead_status||patch.defaultLeadStatus);if(patch.default_tags!==undefined||patch.defaultTags!==undefined)assign('default_tags',JSON.stringify(patch.default_tags||patch.defaultTags||[]));if(patch.default_assigned_agent_id!==undefined||patch.defaultAssignedAgent!==undefined)assign('default_assigned_agent_id',await resolveUserId(workspace,patch.default_assigned_agent_id||patch.defaultAssignedAgent));if(patch.default_assigned_team_id!==undefined||patch.defaultAssignedTeam!==undefined)assign('default_assigned_team_id',await resolveTeamId(workspace,patch.default_assigned_team_id||patch.defaultAssignedTeam));if(patch.auto_assign_lead!==undefined||patch.autoAssignLead!==undefined)assign('auto_assign_lead',Boolean(patch.auto_assign_lead??patch.autoAssignLead));if(patch.duplicate_check_rule!==undefined||patch.duplicateCheckRule!==undefined)assign('duplicate_check_rule',patch.duplicate_check_rule||patch.duplicateCheckRule);if(!fields.length)return current;params.push(current.id);const rows=await sql.query(`UPDATE crm.webhook_connections SET ${fields.join(',')},updated_at=now() WHERE id=$${params.length} RETURNING ${webhookColumns}`,params);return rows[0]||null; }
  async function listWebhookLogs(workspace,legacyConnectionId) { return sql.query(`SELECT l.* FROM crm.webhook_logs l JOIN crm.webhook_connections c ON c.id=l.connection_id WHERE c.workspace_id=$1 AND ($2='' OR c.legacy_id=$2) ORDER BY l.created_at DESC LIMIT 200`,[workspace,legacyConnectionId||'']); }
  async function listFailedWebhookLeads(workspace) { return sql.query(`SELECT f.id,f.external_lead_id,f.error_message,f.retry_count,f.next_retry_at,f.resolved_at,f.created_at,c.legacy_id AS connection_id,c.name AS connection_name FROM crm.failed_webhook_leads f JOIN crm.webhook_connections c ON c.id=f.connection_id WHERE c.workspace_id=$1 AND f.resolved_at IS NULL ORDER BY f.created_at DESC LIMIT 200`,[workspace]); }
  async function getFailedWebhookLead(workspace, identifier) { const rows=await sql.query(`SELECT f.*,c.legacy_id AS connection_id,c.name AS connection_name FROM crm.failed_webhook_leads f JOIN crm.webhook_connections c ON c.id=f.connection_id WHERE c.workspace_id=$1 AND f.id::text=$2 LIMIT 1`,[workspace,String(identifier)]);return rows[0]||null; }
  async function resolveFailedWebhookLead(workspace, identifier, actor) { const item=await getFailedWebhookLead(workspace,identifier);if(!item)return null;await sql.query('UPDATE crm.failed_webhook_leads SET resolved_at=now() WHERE id=$1',[item.id]);await insertAudit(workspace,actor,'webhook_failed_lead_resolved','webhook',item.id,{connection_id:item.connection_id});return item; }
  async function ensureWebhookLeadConfiguration(workspace, statusName = 'New', sourceName = 'Webhook') {
    const requestedStatus = String(statusName || 'New').trim() || 'New';
    const requestedSource = String(sourceName || 'Webhook').trim() || 'Webhook';
    // Keep the approved status vocabulary available even when the workspace
    // was created after the original status seed migration ran.
    await listLeadConfiguration(workspace, 'lead-statuses');
    let statusRows = await sql.query('SELECT id,name FROM crm.lead_statuses WHERE workspace_id=$1 AND is_active=true AND lower(name)=lower($2) LIMIT 1',[workspace,requestedStatus]);
    if (!statusRows[0] && requestedStatus.toLowerCase() !== 'new') {
      // Older workspaces may receive a status value that is not in the
      // approved catalog. Keep the lead deliverable with the canonical
      // intake status rather than losing it at the webhook boundary.
      statusRows = await sql.query("SELECT id,name FROM crm.lead_statuses WHERE workspace_id=$1 AND is_active=true AND lower(name)=lower('New') LIMIT 1",[workspace]);
    }
    if (!statusRows[0]) return { statusRows, sourceRows: [], requestedStatus, requestedSource };
    let sourceRows = await sql.query('SELECT id,name FROM crm.lead_sources WHERE workspace_id=$1 AND is_active=true AND lower(name)=lower($2) LIMIT 1',[workspace,requestedSource]);
    if (!sourceRows[0]) {
      const slug = requestedSource.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120) || 'webhook';
      try {
        await sql.query(`INSERT INTO crm.lead_sources (workspace_id,name,slug,is_default,is_active)
          VALUES ($1,$2,$3,false,true)
          ON CONFLICT (workspace_id,slug) DO UPDATE SET name=EXCLUDED.name,is_active=true`,[workspace,requestedSource,slug]);
      } catch (error) {
        // A legacy source constraint should not make a valid Meta lead fail.
        // The fallback query below still selects a real active source row.
        if (error?.code !== '23505') throw error;
      }
      sourceRows = await sql.query('SELECT id,name FROM crm.lead_sources WHERE workspace_id=$1 AND is_active=true AND lower(name)=lower($2) LIMIT 1',[workspace,requestedSource]);
    }
    if (!sourceRows[0]) {
      // Keep delivery working for workspaces created before the source catalog
      // was seeded. Prefer the historical Meta source, then the generic
      // Webhook source; both are valid CRM source records.
      sourceRows = await sql.query(`SELECT id,name
        FROM crm.lead_sources
        WHERE workspace_id=$1 AND is_active=true
          AND lower(name)=ANY($2::text[])
        ORDER BY array_position($2::text[], lower(name))
        LIMIT 1`,[workspace,['meta lead ads','facebook','instagram','webhook']]);
    }
    return { statusRows, sourceRows, requestedStatus, requestedSource };
  }
  async function convertFailedWebhookLead(workspace, identifier, actor) { const item=await getFailedWebhookLead(workspace,identifier);if(!item)return null;const raw=item.payload&&item.payload.data&&typeof item.payload.data==='object'?{...item.payload,...item.payload.data}:item.payload||{};const fullName=String(raw.full_name||raw.name||[raw.first_name,raw.last_name].filter(Boolean).join(' ')||'').trim();const phone=String(raw.phone||raw.phone_number||raw.mobile||'').trim();if(!fullName||!phone)return null;const configuration=await ensureWebhookLeadConfiguration(workspace,raw.status||'New',raw.lead_source||raw.source||'Webhook');if(!configuration.statusRows[0]||!configuration.sourceRows[0])return null;const legacyId=`lead_${crypto.randomUUID().slice(0,10)}`;await sql.query(`INSERT INTO crm.leads (workspace_id,legacy_id,full_name,email,phone,whatsapp_number,interested_in,status_id,source_id,metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,[workspace,legacyId,fullName,String(raw.email||'').toLowerCase()||null,phone,String(raw.whatsapp||raw.whatsapp_number||phone),raw.interested_in||raw.interest||'General enquiry',configuration.statusRows[0].id,configuration.sourceRows[0].id,JSON.stringify({...raw,webhook_connection_id:item.connection_id,is_imported:true})]);await sql.query('UPDATE crm.failed_webhook_leads SET resolved_at=now() WHERE id=$1',[item.id]);if(item.event_id)await sql.query("UPDATE crm.webhook_events SET status='processed',processed_at=now(),error_message=NULL WHERE id=$1",[item.event_id]);await sql.query('INSERT INTO crm.webhook_logs (event_id,connection_id,status,message,metadata) VALUES ($1,(SELECT id FROM crm.webhook_connections WHERE workspace_id=$2 AND legacy_id=$3),$4,$5,$6::jsonb)',[item.event_id,workspace,item.connection_id,'Success','Failed webhook lead converted',JSON.stringify({lead_id:legacyId})]);await insertAudit(workspace,actor,'webhook_failed_lead_converted','lead',await resolveLeadId(workspace,legacyId),{failed_webhook_id:item.id});return getLead(workspace,legacyId); }
  async function previewWebhookLead(workspace, identifier, payload) { const connection=await getWebhookConnection(workspace,identifier);if(!connection)return {status:404,error:'Webhook connection not found.'};const raw=payload&&payload.data&&typeof payload.data==='object'?{...payload,...payload.data}:payload||{};const externalId=String(raw.external_lead_id||raw.meta_lead_id||raw.lead_id||raw.id||'');const idempotency=String(raw.idempotency_key||raw.idempotencyKey||externalId||hashToken(JSON.stringify(raw)));const fullName=String(raw.full_name||raw.name||[raw.first_name,raw.last_name].filter(Boolean).join(' ')||'').trim();const phone=String(raw.phone||raw.phone_number||raw.mobile||'').trim();if(!fullName||!phone)return {status:422,error:'Full name and phone are required.'};const configuration=await ensureWebhookLeadConfiguration(workspace,raw.status||connection.default_lead_status||'New',raw.lead_source||raw.source||connection.default_lead_source||'Webhook');if(!configuration.statusRows[0]||!configuration.sourceRows[0])return {status:422,error:'Webhook status/source configuration is missing.'};const duplicateRows=await sql.query(`SELECT l.legacy_id FROM crm.leads l WHERE l.workspace_id=$1 AND l.deleted_at IS NULL AND (l.external_lead_id=$2 OR l.idempotency_key=$3 OR ($4<>'' AND l.phone=$4) OR ($5<>'' AND lower(l.email)=lower($5))) LIMIT 1`,[workspace,externalId||null,idempotency,phone,String(raw.email||'').toLowerCase()]);const duplicate=Boolean(duplicateRows[0]);return {ok:true,duplicate,existingLead:duplicate?await getLead(workspace,duplicateRows[0].legacy_id):null,normalizedLead:{full_name:fullName,phone,whatsapp_number:String(raw.whatsapp||raw.whatsapp_number||phone),email:String(raw.email||'').toLowerCase()||null,city:raw.city||null,area:raw.area||null,interested_in:raw.interested_in||raw.interest||'General enquiry',property_type:raw.property_type||null,budget:raw.budget||null,status:configuration.statusRows[0].name,lead_source:configuration.sourceRows[0].name,tags:valueArray(connection.default_tags),assigned_agent_id:connection.default_assigned_agent_id||null,assigned_team_id:connection.default_assigned_team_id||null,external_lead_id:externalId||null,idempotency_key:idempotency}}; }

  async function ingestWebhookLead(workspace, identifier, secret, payload) {
    const connection = await getWebhookConnection(workspace, identifier);
    if (!connection) return { status: 404, error: 'Webhook connection not found.' };
    if (connection.status !== 'active') return { status: 403, error: 'Webhook connection is inactive.' };
    if (!secret || hashToken(secret) !== connection.secret_hash) return { status: 401, error: 'Webhook authentication failed.' };

    const raw = payload && payload.data && typeof payload.data === 'object' ? { ...payload, ...payload.data } : payload || {};
    const { externalId, unsafeExternalId } = externalLeadIdentifier(raw);
    const idempotency = String(raw.idempotency_key || raw.idempotencyKey || externalId || hashToken(JSON.stringify(raw)));
    const payloadJson = JSON.stringify(raw);
    const eventInsert = await sql.query(
      `INSERT INTO crm.webhook_events (connection_id,idempotency_key,external_lead_id,source_platform,payload,signature_valid,status)
       VALUES ($1,$2,$3,$4,$5::jsonb,true,'received')
       ON CONFLICT (connection_id,idempotency_key) DO NOTHING RETURNING id`,
      [connection.id, idempotency, externalId || null, connection.source_platform, payloadJson],
    );
    let eventId = eventInsert[0]?.id;
    if (!eventId) {
      const existingEvent = await sql.query(
        `SELECT id,status FROM crm.webhook_events WHERE connection_id=$1 AND idempotency_key=$2 LIMIT 1`,
        [connection.id, idempotency],
      );
      const existingLead = await sql.query(
        `SELECT l.legacy_id FROM crm.leads l
         WHERE l.workspace_id=$1 AND l.deleted_at IS NULL
           AND (l.idempotency_key=$2 OR (l.external_source=$3 AND l.external_lead_id=$4))
         LIMIT 1`,
        [workspace, idempotency, connection.source_platform, externalId || null],
      );
      if (existingLead[0]) {
        return { ok: true, duplicate: true, lead: await getLead(workspace, existingLead[0].legacy_id) };
      }
      if (!existingEvent[0]) return { status: 409, error: 'The previous webhook event could not be found. Retry the lead.' };
      if (['processed', 'duplicate'].includes(String(existingEvent[0].status || '').toLowerCase())) {
        if (connection.intake_mode === 'staging') {
          const stagedRows = await sql.query(
            `SELECT id,crm_lead_id
             FROM crm.meta_lead_staging
             WHERE workspace_id=$1
               AND (idempotency_key=$2 OR ($3<>'' AND external_lead_id=$3))
             LIMIT 1`,
            [workspace, idempotency, externalId || ''],
          );
          if (stagedRows[0]) {
            return { ok: true, duplicate: true, staged: true, staging: stagedRows[0], lead: null };
          }
          // A prior staging delivery may have marked the event complete before
          // its staging row was retained. Reopen that event so the inbound
          // Meta lead can be reconstructed instead of being stranded forever.
        } else {
          return { status: 409, error: 'The webhook was marked complete but its CRM lead could not be found. Review the webhook log before retrying.' };
        }
      }
      const retriedEvent = await sql.query(
        `UPDATE crm.webhook_events
         SET external_lead_id=$1,payload=$2::jsonb,signature_valid=true,status='received',error_message=NULL,processed_at=NULL
         WHERE id=$3 RETURNING id`,
        [externalId || null, payloadJson, existingEvent[0].id],
      );
      eventId = retriedEvent[0]?.id;
    }

    if (connection.intake_mode === 'staging') {
      const staged = await createMetaLeadStaging(workspace, raw);
      await createNewLeadNotifications(workspace, staged.id, staged, null, 'Meta Lead Ads', 'meta_lead_staging');
      // `webhook_events.status` intentionally tracks delivery lifecycle and
      // only accepts received/processed/failed/duplicate.  The staging
      // destination is represented by the webhook log and staging row, so a
      // staged intake must still complete the event as processed.
      await sql.query("UPDATE crm.webhook_events SET status='processed',processed_at=now(),error_message=NULL WHERE id=$1", [eventId]);
      await sql.query('INSERT INTO crm.webhook_logs (event_id,connection_id,status,message,metadata) VALUES ($1,$2,$3,$4,$5::jsonb)', [eventId, connection.id, 'Staged', 'Meta lead saved to the intake review page', JSON.stringify({ staging_id: staged.id, external_lead_id: externalId || null })]);
      return { ok: true, staged: true, staging: staged };
    }

    const fullName = String(raw.full_name || raw.name || [raw.first_name, raw.last_name].filter(Boolean).join(' ') || '').trim();
    const phone = normalizeInboundContact(raw.phone || raw.phone_number || raw.mobile);
    const whatsapp = normalizeInboundContact(raw.whatsapp || raw.whatsapp_number);
    if (!fullName || !phone) {
      await sql.query('UPDATE crm.webhook_events SET status=\'failed\',error_message=$1 WHERE id=$2', ['full_name and phone are required', eventId]);
      await sql.query('INSERT INTO crm.failed_webhook_leads (event_id,connection_id,external_lead_id,payload,error_message) VALUES ($1,$2,$3,$4::jsonb,$5)', [eventId, connection.id, externalId || null, payloadJson, 'full_name and phone are required']);
      return { status: 422, error: 'Full name and phone are required.' };
    }
    const requestedSourceName = String(raw.lead_source || raw.source || connection.default_lead_source || 'Webhook').trim();
    const sourceName = canonicalWebhookSource(raw, connection);
    // Keep the historical Meta Lead Ads catalog entry for compatibility and
    // audit views, while storing the operational source as Facebook/Instagram.
    if (requestedSourceName.toLowerCase() === 'meta lead ads' && sourceName !== requestedSourceName) {
      await ensureWebhookLeadConfiguration(workspace, raw.status || connection.default_lead_status || 'New', requestedSourceName);
    }
    const configuration = await ensureWebhookLeadConfiguration(workspace, raw.status || connection.default_lead_status || 'New', sourceName);
    const statusRows = configuration.statusRows;
    const sourceRows = configuration.sourceRows;
    if (!statusRows[0] || !sourceRows[0]) {
      await sql.query('UPDATE crm.webhook_events SET status=\'failed\',error_message=$1 WHERE id=$2', ['Webhook status/source configuration is missing', eventId]);
      return { status: 422, error: 'Webhook status/source configuration is missing.' };
    }
    const legacyId = `lead_${crypto.randomUUID().slice(0, 10)}`;
    const inserted = await repositoryTransaction(async tx => {
      const inserted = await tx.query(
      `INSERT INTO crm.leads (workspace_id,legacy_id,full_name,email,phone,whatsapp_number,city,area,interested_in,property_type,budget,preferred_location,purpose,buying_timeline,financing_required,status_id,source_id,assigned_agent_id,assigned_team_id,external_source,external_lead_id,idempotency_key,received_at,metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::timestamptz,$24::jsonb)
       ON CONFLICT DO NOTHING RETURNING id`,
      [workspace, legacyId, fullName, String(raw.email || '').toLowerCase() || null, phone, whatsapp, raw.city || null, raw.area || null, raw.interested_in || raw.interest || 'General enquiry', raw.property_type || null, raw.budget || null, raw.preferred_location || null, raw.purpose || null, raw.buying_timeline || null, Boolean(raw.financing_required), statusRows[0].id, sourceRows[0].id, connection.default_assigned_agent_id || null, connection.default_assigned_team_id || null, externalId ? connection.source_platform : null, externalId || null, idempotency, leadReceivedAt(raw), JSON.stringify({ ...raw, ...(raw.tags !== undefined ? { tags: stripNewTags(raw.tags) } : {}), webhook_connection_id: connection.legacy_id, is_imported: true, lead_source: sourceName, source_form: webhookFormName(raw), source_form_name: webhookFormName(raw), source_channel: raw.source_channel || raw.channel || null, external_lead_id: externalId || null, idempotency_key: idempotency, ...(unsafeExternalId ? { external_lead_id_unsafe: unsafeExternalId } : {}) })],
    );
      if (inserted[0] && connection.default_assigned_agent_id) await insertAssignmentEpoch(tx,workspace,{leadId:inserted[0].id,agentId:connection.default_assigned_agent_id,teamId:connection.default_assigned_team_id || null,eventType:'initial_assignment',source:'webhook'});
      return inserted;
    });
    if (!inserted[0]) {
      const existing = await sql.query(
        `SELECT legacy_id FROM crm.leads
         WHERE workspace_id=$1 AND (idempotency_key=$2 OR (external_source=$3 AND external_lead_id=$4)) LIMIT 1`,
        [workspace, idempotency, connection.source_platform, externalId || null],
      );
      const lead = existing[0] ? await getLead(workspace, existing[0].legacy_id) : null;
      await sql.query('UPDATE crm.webhook_events SET status=\'duplicate\',processed_at=now(),error_message=NULL WHERE id=$1', [eventId]);
      await sql.query('INSERT INTO crm.webhook_logs (event_id,connection_id,status,message,metadata) VALUES ($1,$2,$3,$4,$5::jsonb)', [eventId, connection.id, 'Duplicate', 'Matched existing lead; no duplicate created', JSON.stringify({ external_lead_id: externalId, lead_id: lead?.id || null })]);
      return lead ? { ok: true, duplicate: true, lead } : { status: 409, error: 'The lead already exists by its external identity, but its CRM record could not be loaded.' };
    }
    await enqueueOutbox(workspace, 'lead_created', 'lead', inserted[0].id, { legacy_id: legacyId }, `lead_created:${legacyId}`);
    const lead = await getLead(workspace, legacyId);
    await createNewLeadNotifications(workspace, inserted[0].id, lead, connection.default_assigned_agent_id, connection.source_platform === 'meta' ? 'Meta Lead Ads' : connection.name || 'Webhook');
    await sql.query('UPDATE crm.webhook_events SET status=\'processed\',processed_at=now(),error_message=NULL WHERE id=$1', [eventId]);
    await sql.query('UPDATE crm.webhook_connections SET last_received_at=now(),updated_at=now() WHERE id=$1', [connection.id]);
    await sql.query('INSERT INTO crm.webhook_logs (event_id,connection_id,status,message,metadata) VALUES ($1,$2,$3,$4,$5::jsonb)', [eventId, connection.id, 'Success', unsafeExternalId ? 'Webhook lead accepted; external lead ID arrived as an unsafe JSON number and was not stored' : 'Webhook lead accepted', JSON.stringify({ external_lead_id: externalId || null, lead_id: lead?.id || null })]);
    return { ok: true, lead, duplicate: false };
  }

  async function createLeadBankImportBatch(workspace, actor, input = {}) {
    const actorId = await resolveUserId(workspace, actor?.id);
    if (!actorId || actor?.role !== 'super_admin') throw new Error('LEAD_BANK_IMPORT_FORBIDDEN');
    const sourceName = String(input.sourceName || '').trim().slice(0, 180);
    const sourceSha256 = String(input.sourceSha256 || '').trim().toLowerCase();
    const sourceTagKey = input.sourceTagKey;
    if (!['sui_gas_housing_society','bahria_town_lahore'].includes(sourceTagKey)) throw new Error('LEAD_BANK_SOURCE_REQUIRED');
    const sourceDatasetKey = sourceTagKey === 'sui_gas_housing_society' ? 'sui_gas_register' : 'btl_lahore_register';
    const preview = input.preview || {};
    if (!sourceName || !/^[0-9a-f]{64}$/.test(sourceSha256) || !Array.isArray(preview.rows)) {
      throw new Error('LEAD_BANK_IMPORT_INVALID');
    }

    return repositoryTransaction(async tx => {
      const existing = await tx.query(
        `SELECT id,status,total_rows,ready_rows,review_rows,duplicate_rows,rejected_rows,created_at,published_at,metadata,source_dataset_key
           FROM crm.lead_bank_import_batches
          WHERE workspace_id=$1 AND source_sha256=$2
          LIMIT 1`,
        [workspace, sourceSha256],
      );
      if (existing[0]) {
        if (existing[0].source_dataset_key !== sourceDatasetKey ||
            (existing[0].metadata?.source_tag_key && existing[0].metadata.source_tag_key !== sourceTagKey)) throw new Error('LEAD_BANK_SOURCE_CONFLICT');
        return { ...existing[0], alreadyExisting: true };
      }

      const tagLabel = sourceTagKey === 'sui_gas_housing_society' ? 'Sui Gas Housing Society' : 'Bahria Town Lahore';
      const sourceTag = await tx.query(`INSERT INTO crm.society_source_tags(workspace_id,tag_key,display_name)
        VALUES ($1,$2,$3) ON CONFLICT (workspace_id,tag_key) DO UPDATE SET display_name=EXCLUDED.display_name
        RETURNING id,active`, [workspace,sourceTagKey,tagLabel]);
      if (!sourceTag[0].active) throw new Error('LEAD_BANK_SOURCE_INACTIVE');

      const batchRows = await tx.query(
        `INSERT INTO crm.lead_bank_import_batches
           (workspace_id,source_name,source_sha256,created_by,metadata,source_dataset_key)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6)
         RETURNING id,status,created_at`,
        [workspace, sourceName, sourceSha256, actorId, JSON.stringify({ sheet_name: input.sheetName || null, header_row: input.headerRow || null, source_tag_key: sourceTagKey }), sourceDatasetKey],
      );
      const batch = batchRows[0];
      const counts = { total: preview.rows.length, ready: 0, review: 0, duplicate: 0, rejected: 0 };
      const duplicateMemberships = [];

      for (const row of preview.rows) {
        const conflict = row.membershipNo ? await tx.query(
          `SELECT id,membership_no
             FROM crm.lead_bank_records
            WHERE workspace_id=$1
              AND state IN ('available','claimed','staged','quarantined')
              AND membership_no=$2
            LIMIT 1`,
          [workspace, row.membershipNo],
        ) : [];
        const effectiveQaStatus = row.qaStatus === 'duplicate' || conflict[0] ? 'duplicate' : row.qaStatus;
        const effectiveNotes = [...(row.qaNotes || [])];
        if (conflict[0] && !effectiveNotes.includes('Membership number already exists in Lead Bank.')) {
          effectiveNotes.push('Membership number already exists in Lead Bank.');
        }
        if (effectiveQaStatus === 'duplicate') duplicateMemberships.push(row.membershipNo);

        const inserted = await tx.query(
          `INSERT INTO crm.lead_bank_records
             (workspace_id,import_batch_id,membership_no,full_name,address,society_area,plot_no,
              source_page,source_row_number,source_row_hash,qa_status,qa_notes,state,raw_row)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'staged',$13::jsonb)
           RETURNING id`,
          [
            workspace, batch.id, row.membershipNo, row.fullName, row.address || '', row.societyArea || null,
            row.plotNo || null, row.sourcePage || null, row.sourceRowNumber || null, row.sourceRowHash,
            effectiveQaStatus, JSON.stringify(effectiveNotes), JSON.stringify(row.rawRow || {})
          ],
        );
        const recordId = inserted[0].id;
        await tx.query(`INSERT INTO crm.lead_bank_source_classifications(workspace_id,lead_bank_record_id,import_batch_id,source_tag_id,dataset_key,source_category,mapping_version,classified_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [workspace,recordId,batch.id,sourceTag[0].id,
          sourceDatasetKey,row.societyArea || null,'aureum-dataset-source-2026-12-28-v2',actorId]);
        counts[effectiveQaStatus] = (counts[effectiveQaStatus] || 0) + 1;
        for (const phone of row.phones || []) {
          if (phone.rawNumber === '') continue;
          await tx.query(
            `INSERT INTO crm.lead_bank_phones
               (workspace_id,lead_bank_record_id,source_field,raw_number,normalized_e164,
                validation_status,searchable,is_primary,metadata)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
            [
              workspace, recordId, phone.sourceField, phone.rawNumber, phone.normalizedE164 || null,
              phone.status, Boolean(phone.searchable), Boolean(phone.isPrimary && phone.searchable),
              JSON.stringify({ reason: phone.reason || null })
            ],
          );
        }
      }

      await tx.query(
        `UPDATE crm.lead_bank_import_batches
            SET total_rows=$2,ready_rows=$3,review_rows=$4,duplicate_rows=$5,rejected_rows=$6,
                metadata=metadata || $7::jsonb
          WHERE id=$1`,
        [
          batch.id, counts.total, counts.ready, counts.review, counts.duplicate, counts.rejected,
          JSON.stringify({ duplicate_memberships: [...new Set(duplicateMemberships)].slice(0, 250) })
        ],
      );
      await tx.query(
        `INSERT INTO crm.audit_events(workspace_id,actor_user_id,action,entity_type,entity_id,after_data)
         VALUES ($1,$2,'lead_bank_import_staged','lead_bank_import_batch',$3,$4::jsonb)`,
        [workspace, actorId, batch.id, JSON.stringify(counts)],
      );
      return { id: batch.id, status: batch.status, created_at: batch.created_at, ...counts, alreadyExisting: false };
    });
  }

  async function listSocietySourceSummary(workspace, actor) {
    const actorId = await resolveLeadBankActorId(workspace, actor);
    if (!actorId) throw new Error('SOURCE_SUMMARY_FORBIDDEN');
    const rows = await sql.query(`SELECT role_key,team_id FROM crm.users
      WHERE workspace_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL`, [workspace,actorId]);
    const current = rows[0];
    if (!current || current.role_key !== actor.role || !['super_admin','sales_manager'].includes(current.role_key)
        || (current.role_key === 'sales_manager' && !current.team_id)) throw new Error('SOURCE_SUMMARY_FORBIDDEN');
    return require('./society-source-summary').getSocietySourceSummary(sql, workspace, {
      isManager: current.role_key === 'sales_manager', managerTeamId: current.team_id
    });
  }

  async function listLeadBankImportBatches(workspace) {
    return sql.query(
      `SELECT id,source_name,source_sha256,status,total_rows,ready_rows,review_rows,duplicate_rows,rejected_rows,
              metadata,created_at,updated_at,published_at,archived_at
         FROM crm.lead_bank_import_batches
        WHERE workspace_id=$1
        ORDER BY created_at DESC
        LIMIT 100`,
      [workspace],
    );
  }

  async function publishLeadBankBatch(workspace, actor, batchId) {
    const actorId = await resolveUserId(workspace, actor?.id);
    if (!actorId || actor?.role !== 'super_admin') throw new Error('LEAD_BANK_PUBLISH_FORBIDDEN');
    const rows = await sql.query(
      'SELECT crm.publish_lead_bank_batch($1,$2::uuid,$3) AS result',
      [workspace, String(batchId), actorId],
    );
    return rows[0]?.result || null;
  }

  async function searchLeadBank(workspace, actor, input = {}) {
    const actorId = await resolveUserId(workspace, actor?.id);
    if (!actorId) return [];
    const membershipNo = input.membershipNo || null;
    const normalizedPhone = input.normalizedPhone || null;
    const society = String(input.society || '').trim() || null;
    const rows = await sql.query(
      `SELECT r.id,r.membership_no,r.full_name,r.society_area,r.plot_no,r.state,r.qa_status,r.version,
              r.source_page,r.crm_lead_id,
              matched.normalized_e164 AS matched_phone_e164,
              matched.source_field AS matched_phone_source,
              coalesce(matched.raw_number,display_phone.raw_number) AS display_phone,
              CASE WHEN r.claimed_by=$5::uuid THEN coalesce(linked.legacy_id, linked.id::text) ELSE NULL END AS own_lead_id,
              EXISTS (
                SELECT 1
                  FROM crm.lead_bank_phones bank_phone
                  JOIN crm.lead_phone_numbers active_phone
                    ON active_phone.normalized_e164=bank_phone.normalized_e164
                   AND active_phone.deleted_at IS NULL
                  JOIN crm.leads active_lead
                    ON active_lead.id=active_phone.lead_id
                   AND active_lead.workspace_id=$1
                   AND active_lead.deleted_at IS NULL
                 WHERE bank_phone.workspace_id=$1
                   AND bank_phone.lead_bank_record_id=r.id
                   AND bank_phone.searchable
              ) AS existing_crm_contact,
              (
                SELECT count(DISTINCT shared.lead_bank_record_id)::integer
                  FROM crm.lead_bank_phones selected_phone
                  JOIN crm.lead_bank_phones shared
                    ON shared.workspace_id=selected_phone.workspace_id
                   AND shared.searchable
                   AND shared.normalized_e164=selected_phone.normalized_e164
                  JOIN crm.lead_bank_records sr
                    ON sr.id=shared.lead_bank_record_id
                   AND sr.workspace_id=$1
                   AND sr.state='available'
                   AND sr.qa_status='ready'
                 WHERE selected_phone.workspace_id=$1
                   AND selected_phone.lead_bank_record_id=r.id
                   AND selected_phone.searchable
              ) AS shared_phone_count
         FROM crm.lead_bank_records r
         LEFT JOIN crm.leads linked ON linked.id=r.crm_lead_id
         LEFT JOIN LATERAL (
           SELECT p.raw_number,p.normalized_e164,p.source_field
             FROM crm.lead_bank_phones p
            WHERE p.lead_bank_record_id=r.id
              AND p.workspace_id=$1
              AND p.searchable
              AND $3::text IS NOT NULL
              AND p.normalized_e164=$3
            ORDER BY p.is_primary DESC,p.created_at,p.id
            LIMIT 1
         ) matched ON true
         LEFT JOIN LATERAL (
           SELECT p.raw_number,p.normalized_e164,p.source_field
             FROM crm.lead_bank_phones p
            WHERE p.lead_bank_record_id=r.id
              AND p.workspace_id=$1
              AND p.searchable
            ORDER BY p.is_primary DESC,
              CASE p.source_field WHEN 'mobile' THEN 0 WHEN 'phone' THEN 1 WHEN 'phone_office' THEN 2 ELSE 3 END,
              p.created_at,p.id
            LIMIT 1
         ) display_phone ON true
        WHERE r.workspace_id=$1
          AND r.qa_status='ready'
          AND (r.state='available' OR (r.state='claimed' AND r.claimed_by=$5::uuid))
          AND (($2::text IS NOT NULL AND r.membership_no=$2)
            OR ($3::text IS NOT NULL AND matched.normalized_e164=$3))
          AND ($4::text IS NULL OR position(lower($4) in lower(coalesce(r.society_area,''))) > 0)
        ORDER BY CASE r.state WHEN 'available' THEN 0 ELSE 1 END,r.membership_no
        LIMIT 20`,
      [workspace, membershipNo, normalizedPhone, society, actorId],
    );
    return rows.map(row => ({
      id: row.id,
      membershipNo: row.membership_no,
      fullName: row.full_name,
      societyArea: row.society_area || null,
      plotNo: row.plot_no || null,
      state: row.state,
      version: Number(row.version) || 1,
      sourcePage: row.source_page || null,
      matchedPhoneE164: row.matched_phone_e164 || null,
      matchedPhoneSource: row.matched_phone_source || null,
      maskedPhone: maskPhone(row.display_phone || row.matched_phone_e164),
      sharedPhoneCount: Number(row.shared_phone_count) || 0,
      existingCrmContact: Boolean(row.existing_crm_contact),
      claimEligible: row.state === 'available' && !row.existing_crm_contact,
      ownLeadId: row.own_lead_id || null
    }));
  }

  async function claimLeadBankRecord(workspace, actor, input = {}) {
    const actorId = await resolveUserId(workspace, actor?.id);
    if (!actorId) throw new Error('LEAD_BANK_CLAIM_FORBIDDEN');
    const rows = await sql.query(
      `SELECT crm.claim_lead_bank_record($1,$2::uuid,$3,$4,$5,$6,$7,$8) AS lead_id`,
      [
        workspace, String(input.recordId), actorId, input.idempotencyKey,
        crypto.createHash('sha256').update(JSON.stringify({
          recordId: String(input.recordId),
          expectedVersion: input.expectedVersion ?? null,
          matchedPhoneE164: input.matchedPhoneE164 || null,
          allowSharedPhone: Boolean(input.allowSharedPhone)
        })).digest('hex'),
        input.expectedVersion ?? null, input.matchedPhoneE164 || null, Boolean(input.allowSharedPhone)
      ],
    );
    const leadId = rows[0]?.lead_id;
    return leadId ? getLead(workspace, leadId) : null;
  }

  async function assignLeadBankCount(workspace, actor, input = {}) {
    const actorId = await resolveLeadBankActorId(workspace, actor);
    const targetAgentId = await resolveUserId(workspace, input.targetAgentId || input.target_agent_id);
    const count = Number(input.count);
    const sourceTagKey = input.sourceTagKey;
    if (!actorId) throw new Error('LEAD_BANK_ASSIGN_FORBIDDEN');
    if (!targetAgentId) throw new Error('LEAD_BANK_TARGET_AGENT_REQUIRED');
    if (!['sui_gas_housing_society','bahria_town_lahore'].includes(sourceTagKey)) throw new Error('LEAD_BANK_SOURCE_REQUIRED');
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('LEAD_BANK_ASSIGNMENT_COUNT_INVALID');
    const rows = await sql.query(
      `SELECT crm.assign_lead_bank_count($1,$2::uuid,$3::uuid,$4,$5,$6) AS result`,
      [workspace, actorId, targetAgentId, count, input.idempotencyKey, sourceTagKey],
    );
    return rows[0]?.result || null;
  }

  async function search(workspace, user, query) {
    const needle=String(query || '').toLowerCase();
    const [leads,customers,followUps]=await Promise.all([
      listLeads({workspaceId:workspace,user,search:query}),listCustomers({workspaceId:workspace,user,search:query}),
      listFollowUps({workspaceId:workspace,user,includeHistory:true,notify:false})]);
    return {leads:leads.slice(0,20),customers:customers.slice(0,20),followUps:followUps.filter(item=>[item.notes,item.follow_up_type,item.assigned_agent,item.customer_name,item.phone].some(value=>String(value||'').toLowerCase().includes(needle))).slice(0,20)};
  }
  async function reportRows(workspace,user) { const agents=await listUsers(workspace,user);const leads=await listLeads({workspaceId:workspace,user});const customers=await listCustomers({workspaceId:workspace,user});const followUps=await listFollowUps({workspaceId:workspace,user});return agents.filter(item=>['sales_agent','sales_manager'].includes(item.role)).map(agent=>{const ls=leads.filter(item=>item.assigned_agent_id===agent.id);const cs=customers.filter(item=>item.assigned_agent_id===agent.id);const fs=followUps.filter(item=>item.assigned_agent_id===agent.id);const closed=ls.filter(item=>item.status==='Closed Won').length;const overdue=fs.filter(item=>item.status==='Overdue').length;const completed=fs.filter(item=>item.status==='Completed').length;const conversion=ls.length?Number((closed/ls.length*100).toFixed(1)):0;const performance=conversion>=20&&overdue<=1?'Excellent':conversion>=12&&overdue<=2?'Good':conversion>0?'Average':'Needs Attention';return {id:agent.id,agentId:agent.id,name:agent.full_name,agentName:agent.full_name,initials:String(agent.full_name||'?').split(/\s+/).map(part=>part[0]).slice(0,2).join('').toUpperCase(),email:agent.email,phone:agent.phone,role:agent.role,agentRole:agent.role==='sales_manager'?'Sales Manager':'Sales Executive',team:agent.team_id||'Unassigned',teamId:agent.team_id,assignedLeads:ls.length,activeLeads:ls.filter(item=>!['Closed Won','Not Interested'].includes(item.status)).length,contactedLeads:ls.filter(item=>item.status!=='New').length,hotLeads:ls.filter(item=>['Hot','Booking'].includes(item.status)).length,followUpsAssigned:fs.length,followUpsDue:fs.filter(item=>['Pending','Rescheduled'].includes(item.status)).length,followUpsCompleted:completed,overdueFollowUps:overdue,customersHandled:cs.length,closedDeals:closed,lostLeads:ls.filter(item=>item.status==='Not Interested').length,conversionRate:conversion,conversionRateLabel:`${conversion}%`,performance,status:agent.status,presenceStatus:agent.presence_status||null,lastActivity:agent.last_login_at||agent.last_activity_at||agent.updated_at,lastActivityAt:agent.last_activity_at||agent.updated_at};}); }

  async function listManagerCoachingActions(workspace, actor, filters = {}) {
    const actorId = await resolveUserId(workspace, actor.id);
    if (!actorId) return [];
    const agentId = filters.agentId ? await resolveUserId(workspace, filters.agentId) : null;
    const actorTeamId = actor.role === 'super_admin' ? null : await resolveTeamId(workspace, actor.team_id);
    const rows = await sql.query(
      `SELECT a.id,a.report_snapshot_id,a.metric_key,a.metric_value,a.action_text,a.priority,a.due_date,
              CASE WHEN a.status <> 'completed' AND a.due_date < (now() AT TIME ZONE 'Asia/Karachi')::date THEN 'overdue' ELSE a.status END AS status,
              a.agent_acknowledged_at,a.agent_acknowledgement,a.completed_at,a.created_at,a.updated_at,
              m.legacy_id AS manager_id,m.full_name AS manager_name,u.legacy_id AS agent_id,u.full_name AS agent_name,
              u.team_id AS agent_team_id,
              coalesce((SELECT json_agg(json_build_object('eventType',e.event_type,'note',e.note,'createdAt',e.created_at,'actorName',actor.full_name) ORDER BY e.created_at DESC)
                          FROM crm.manager_coaching_action_events e LEFT JOIN crm.users actor ON actor.id=e.actor_user_id
                         WHERE e.action_id=a.id),'[]'::json) AS history
         FROM crm.manager_coaching_actions a
         JOIN crm.users m ON m.id=a.manager_user_id
         JOIN crm.users u ON u.id=a.agent_user_id
        WHERE a.workspace_id=$1 AND a.deleted_at IS NULL
          AND ($2::uuid IS NULL OR u.id=$2::uuid)
          AND ($3::text='super_admin' OR ($3::text IN ('sales_manager','project_manager') AND u.team_id=$4) OR ($3::text='sales_agent' AND u.id=$5))
          AND ($6::text IS NULL OR (CASE WHEN a.status <> 'completed' AND a.due_date < (now() AT TIME ZONE 'Asia/Karachi')::date THEN 'overdue' ELSE a.status END)=$6)
        ORDER BY CASE WHEN a.status='completed' THEN 1 ELSE 0 END,a.due_date ASC,a.created_at DESC
        LIMIT 250`,
      [workspace, agentId, actor.role, actorTeamId, actorId, filters.status || null],
    );
    return rows;
  }

  async function createManagerCoachingAction(workspace, actor, input) {
    const managerId = await resolveUserId(workspace, actor.id);
    const agentId = await resolveUserId(workspace, input.agentId);
    const actorTeamId = actor.role === 'super_admin' ? null : await resolveTeamId(workspace, actor.team_id);
    if (!managerId || !agentId) throw new Error('Manager or agent was not found in this workspace.');
    return repositoryTransaction(async tx => {
      const allowed = await tx.query(
        `SELECT id,legacy_id,full_name,team_id FROM crm.users
          WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL
            AND role_key IN ('sales_agent','sales_manager') AND status='active'
            AND ($3::text='super_admin' OR team_id=$4)
          LIMIT 1`,
        [agentId, workspace, actor.role, actorTeamId],
      );
      if (!allowed[0]) throw new Error('Agent is outside your permitted team or is inactive.');
      const inserted = await tx.query(
        `INSERT INTO crm.manager_coaching_actions
           (workspace_id,manager_user_id,agent_user_id,report_snapshot_id,metric_key,metric_value,action_text,priority,due_date)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::date)
         RETURNING id,report_snapshot_id,metric_key,metric_value,action_text,priority,due_date,status,created_at,updated_at`,
        [workspace, managerId, agentId, input.reportSnapshotId, input.metricKey, JSON.stringify(input.metricValue), input.actionText, input.priority, input.dueDate],
      );
      const action = inserted[0];
      await tx.query(
        `INSERT INTO crm.manager_coaching_action_events (action_id,actor_user_id,event_type,after_data)
         VALUES ($1,$2,'created',$3::jsonb)`,
        [action.id, managerId, JSON.stringify({ status: action.status, priority: action.priority, due_date: action.due_date, metric_key: action.metric_key })],
      );
      await tx.query(
        `INSERT INTO crm.notifications (user_id,event_key,title,message,related_entity_type,related_entity_id,dedupe_key)
         SELECT $1,'manager_coaching_action_assigned','New manager coaching action',$2,'manager_coaching_action',$3,$4
          WHERE coalesce((SELECT in_app_enabled FROM crm.notification_settings WHERE user_id=$1 AND event_key='manager_coaching_action_assigned' LIMIT 1),true)
         ON CONFLICT (user_id,dedupe_key) DO NOTHING`,
        [agentId, `${actor.full_name || 'Your manager'} assigned a ${input.priority} priority action due ${input.dueDate}.`, action.id, `coaching-action:${action.id}`],
      );
      return { ...action, agent_id: allowed[0].legacy_id, agent_name: allowed[0].full_name, agent_team_id: allowed[0].team_id, manager_id: actor.id, manager_name: actor.full_name };
    });
  }

  async function updateManagerCoachingAction(workspace, actor, actionId, update) {
    const actorId = await resolveUserId(workspace, actor.id);
    const actorTeamId = actor.role === 'super_admin' ? null : await resolveTeamId(workspace, actor.team_id);
    if (!actorId) return null;
    return repositoryTransaction(async tx => {
      const target = await tx.query(
        `SELECT a.*,u.legacy_id AS agent_id,u.full_name AS agent_name,u.team_id AS agent_team_id
           FROM crm.manager_coaching_actions a JOIN crm.users u ON u.id=a.agent_user_id
          WHERE a.workspace_id=$1 AND a.id::text=$2 AND a.deleted_at IS NULL
          LIMIT 1 FOR UPDATE OF a`,
        [workspace, String(actionId)],
      );
      if (!target[0]) return null;
      const row = target[0];
      const isAgent = actor.role === 'sales_agent' && String(row.agent_id) === String(actor.id);
      const isManager = actor.role === 'super_admin' || (['sales_manager', 'project_manager'].includes(actor.role) && String(row.agent_team_id) === String(actorTeamId));
      if (!isAgent && !isManager) return null;
      if (update.acknowledge) {
        if (!isAgent) throw new Error('Only the assigned agent can acknowledge this action.');
        const note = String(update.acknowledgement || '').trim();
        const saved = await tx.query(
          `UPDATE crm.manager_coaching_actions SET agent_acknowledged_at=coalesce(agent_acknowledged_at,now()),
             agent_acknowledgement=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2
           RETURNING id,status,agent_acknowledged_at,agent_acknowledgement,updated_at`,
          [workspace, row.id, note || null],
        );
        await tx.query(`INSERT INTO crm.manager_coaching_action_events (action_id,actor_user_id,event_type,note,after_data) VALUES ($1,$2,'acknowledged',$3,$4::jsonb)`, [row.id, actorId, note || null, JSON.stringify({ acknowledged: true })]);
        return { ...row, ...saved[0] };
      }
      if (!isManager) throw new Error('Only a manager can change coaching action status.');
      const nextStatus = transitionCoachingAction(row, update.status, actor.role);
      const saved = await tx.query(
        `UPDATE crm.manager_coaching_actions SET status=$3,
           completed_at=CASE WHEN $3='completed' THEN coalesce(completed_at,now()) ELSE NULL END,
           completed_by=CASE WHEN $3='completed' THEN $4::uuid ELSE NULL END,updated_at=now()
         WHERE workspace_id=$1 AND id=$2
         RETURNING id,status,completed_at,updated_at`,
        [workspace, row.id, nextStatus, actorId],
      );
      const eventType = nextStatus === 'completed' ? 'completed' : nextStatus === 'in_progress' ? 'started' : nextStatus === 'pending' && row.status === 'completed' ? 'reopened' : 'edited';
      await tx.query(`INSERT INTO crm.manager_coaching_action_events (action_id,actor_user_id,event_type,before_data,after_data) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb)`, [row.id, actorId, eventType, JSON.stringify({ status: row.status }), JSON.stringify({ status: nextStatus })]);
      return { ...row, ...saved[0] };
    });
  }

  const actionQueueRepository = createLeadActionQueueRepository(sql);
  return { loadFollowUpWorkload: createFollowUpWorkloadRepository(sql).load, loadLeadActionQueue: actionQueueRepository.load, loadLeadActionStates: actionQueueRepository.loadStates, loadKpiFacts: kpiRepository.loadFacts, listManagerCoachingActions, createManagerCoachingAction, updateManagerCoachingAction, listSavedNotes, editSavedNote, noteHistory, resetTemporaryPassword, workspaceId, findWorkspace, findUserByEmail, findUserByIdentifier, findUser, createSession, findSession, revokeSession, loginLockStatus, recordLogin, recordLoginFailure, clearLoginFailures, updateLastLogin, updateLastActivity, updatePresenceStatus, clearPresenceStatus, listUsers, listTeams, normalizeSingleTeam, updateUser, setUserScreenAccess, deleteUser, createUser, issueUserInvite, changePassword, loginActivity, userActivity, reportActivityByHour, reportActivities, accountPreferences, updateAccountPreferences, workspaceSettings, updateWorkspaceSetting, listLeadConfiguration, createLeadConfiguration, updateLeadConfiguration, settingsActivities, auditEvents, listNotificationSettings, updateNotificationSettings, createAppRelease, listAppReleases, getAppRelease, getLatestAppRelease, publishAppRelease, unpublishAppRelease, recordAppReleaseDownload, registerMobilePushToken, removeMobilePushToken, listMobilePushTokens, registerWebPushSubscription, removeWebPushSubscription, listWebPushSubscriptions, listLeads, findLeadDuplicate, findExistingContact, getLead, listLeadActivities, acknowledgeLeadReassignment, createLead, updateLead, deleteLead, assignLead, bulkAssignLeads, changeLeadStatus, addLeadActivity, convertLeadToCustomer, cleanupUnusedLeads, reconcileTaggedLeadCustomers, reconcileLeadCustomers, createCustomerFromLead, getFollowUpLeadSourceContext, listCustomers, getCustomer, updateCustomer, deleteCustomer, changeCustomerStatus, listCustomerNotes, addCustomerNote, listCustomerActivities, listCustomerFollowUps, listCustomerFollowUpHistory, listLeadFollowUpHistory, listFollowUps, getFollowUp, createFollowUp, updateFollowUp, saveFollowUpTaskCentre, saveFirstTaskCentre, createFollowUpEvidence, createInitialTaskEvidence, getFollowUpEvidence, claimExpiredFollowUpEvidence, purgeDeletedFollowUpEvidence, deleteFollowUp, transitionFollowUp, addFollowUpNote, listFollowUpActivities, listTasks, getTask, createTask, updateTask, deleteTask, listGoals, getGoal, createGoal, updateGoal, listNotifications, markNotificationRead, markAllNotificationsRead, listWebhookConnections, getWebhookConnection, createWebhookConnection, updateWebhookConnection, updateWebhookMappings: updateWebhookConnection, listWebhookLogs, listFailedWebhookLeads, getFailedWebhookLead, resolveFailedWebhookLead, convertFailedWebhookLead, previewWebhookLead, ingestWebhookLead, createLeadBankImportBatch, listSocietySourceSummary, listLeadBankImportBatches, publishLeadBankBatch, searchLeadBank, claimLeadBankRecord, assignLeadBankCount, verifyWebhookLead: (workspace, identifier, secret, query) => verifyNeonWebhookLead(sql, workspace, identifier, secret, query), listMetaLeadStaging, getMetaLeadStaging, getMetaLeadStagingSummary, getMetaLeadStagingVersion, createMetaLeadStaging, updateMetaLeadStaging, promoteMetaLeadStaging, bulkDeleteMetaLeadStaging, search, reportRows, resolveUserId, resolveTeamId, resolveLeadId, resolveCustomerId, resolveFollowUpId };
}

async function verifyNeonWebhookLead(sql, workspace, identifier, secret, query = {}) {
  const connectionRows = await sql.query(
    'SELECT legacy_id, status, source_platform, secret_hash FROM crm.webhook_connections WHERE workspace_id=$1 AND (id::text=$2 OR legacy_id=$2) LIMIT 1',
    [workspace, String(identifier)],
  );
  const connection = connectionRows[0];
  if (!connection) return { status: 404, error: 'Webhook connection not found.' };
  if (String(connection.status).toLowerCase() !== 'active') return { status: 403, error: 'Webhook connection is inactive.' };
  if (!secret || hashToken(secret) !== connection.secret_hash) return { status: 401, error: 'Webhook authentication failed.' };
  const externalId = String(query.external_lead_id || query.meta_lead_id || '').trim();
  const idempotency = String(query.idempotency_key || query.idempotencyKey || '').trim();
  const crmLeadId = String(query.crm_lead_id || query.crmLeadId || query.lead_id_internal || '').trim();
  if (!externalId && !idempotency && !crmLeadId) return { status: 422, error: 'external_lead_id, idempotency_key, or crm_lead_id is required.' };
  const rows = await sql.query(
    `SELECT legacy_id, external_lead_id
       FROM crm.leads
      WHERE workspace_id=$1 AND deleted_at IS NULL
        AND ((external_lead_id=$2 AND (external_source=$3 OR external_source IS NULL))
          OR idempotency_key=$4 OR legacy_id=$5)
      LIMIT 1`,
    [workspace, externalId || null, connection.source_platform, idempotency || null, crmLeadId || null],
  );
  if (!rows[0]) return { status: 404, error: 'Lead has not been persisted in the CRM yet.' };
  return { ok: true, confirmed: true, lead: { id: rows[0].legacy_id, external_lead_id: rows[0].external_lead_id || null } };
}

function userRecord(row) { const inviteStatus = row.invite_status ? `${String(row.invite_status).slice(0, 1).toUpperCase()}${String(row.invite_status).slice(1)}` : null; return { id: row.legacy_id || row.id, db_id: row.id, workspace_id: row.workspace_id, email: row.email, full_name: row.full_name, phone: row.phone, password_hash: row.password_hash, role: row.role, team_id: row.team_id || null, team_name: row.team_name || null, status: row.status, screen_access: jsonArray(row.screen_access), presence_status: row.presence_status || null, presence_mode: row.presence_mode || null, must_change_password: Boolean(row.must_change_password), invite_status: inviteStatus, has_temporary_password: Boolean(row.must_change_password && ['pending', 'sent'].includes(row.invite_status) && row.temporary_password_expires_at), temporary_password_expires_at: row.must_change_password && ['pending', 'sent'].includes(row.invite_status) ? row.temporary_password_expires_at || null : null, access_email_sent_at: row.invite_status === 'pending' ? null : row.access_email_sent_at || null, last_login_at: row.last_login_at, last_activity_at: row.last_activity_at, created_at: row.created_at, updated_at: row.updated_at }; }

module.exports = { createNeonRepository, hashToken };




