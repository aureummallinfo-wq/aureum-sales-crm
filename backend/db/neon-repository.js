Warning: truncated output (original token count: 66897)
Total output lines: 2747

const statusTags = require('../../frontend/shared/crm-status-tags');
const crypto = require('node:crypto');
const { canViewOwnedRecord, hasCompanyDataAccess } = require('../security-utils');
const { createFollowUpPipeline } = require('./followup-pipeline');
const { notePlan, terminalStatusFromTags, displayStatus, uniqueFollowUps, activitySummary } = require('../followup-workflow');
const { customerCreationPlan } = require('../customer-creation');
const { insertLeadCustomer } = require('./customer-creation');
const { deriveAureumEmail } = require('../user-email');
const { paginationMeta } = require('../pagination');
const { sendExpoPushMessages } = require('../push-notifications');
const { sendWebPushMessages } = require('../web-push-notifications');
const { analyzePhone, sameSupportingIdentity } = require('../phone-quality');

function hashToken(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function jsonArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === '') return null;
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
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

function metaAttributionRecord(source = {}, overrides = {}) {
  const row = valueObject(source);
  const nested = valueObject(row.meta_attribution);
  const pick = (...keys) => {
    for (const key of keys) {
      for (const candidate of [overrides, row, nested]) {
        const value = candidate?.[key];
        if (value !== undefined && value !== null && String(value).trim() !== '') return value;
      }
    }
    return null;
  };
  const attribution = {
    external_lead_id: pick('external_lead_id', 'meta_lead_id'),
    source: pick('source_label', 'source', 'lead_source'),
    source_channel: pick('source_channel'),
    source_medium: pick('source_medium', 'medium'),
    form_id: pick('form_id'),
    form_name: pick('form_name', 'source_form', 'source_form_name'),
    campaign_id: pick('campaign_id'),
    campaign_name: pick('campaign_name'),
    adset_id: pick('adset_id', 'ad_set_id'),
    adset_name: pick('adset_name', 'ad_set_name'),
    ad_id: pick('ad_id'),
    ad_name: pick('ad_name'),
    page_id: pick('page_id'),
    platform: pick('platform'),
    ingested_via: pick('ingested_via', 'ingest_source'),
    received_at: pick('received_at', 'submitted_at', 'created_time'),
    staging_id: pick('staging_id', 'meta_staging_id'),
    reconciliation_status: pick('reconciliation_status'),
    match_method: pick('match_method')
  };
  const compact = Object.fromEntries(Object.entries(attribution).filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== ''));
  const hasMetaEvidence = Boolean(
    compact.external_lead_id || compact.form_id || compact.form_name || compact.staging_id ||
    String(row.external_source || '').toLowerCase() === 'meta' || compact.source_channel
  );
  return hasMetaEvidence ? compact : null;
}

function leadOriginRecord({ metadata = {}, externalSource = '', metaAttribution = null } = {}) {
  const external = String(externalSource || metadata.external_source || '').trim().toLowerCase();
  const hasMetaEvidence = Boolean(metaAttribution || external === 'meta' || external === 'facebook' || external === 'instagram' || metadata.form_id || metadata.form_name || metadata.external_lead_id || metadata.meta_lead_id);
  if (hasMetaEvidence) return { lead_origin: 'meta', lead_origin_label: 'Meta Lead Ads', is_meta_lead: true };
  if (external) return { lead_origin: 'other', lead_origin_label: 'Other inbound', is_meta_lead: false };
  return { lead_origin: 'manual', lead_origin_label: 'Manual / CRM', is_meta_lead: false };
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
  return source.map(item => String(item || '').trim()).filter(Boolean).filter(item => { const key = item.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 20);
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

function createNeonRepository(sql) {
  if (!sql) throw new Error('A database SQL client is required.');
  const pipeline = createFollowUpPipeline(sql, resolveUserId, resolveTeamId);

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
      u.role_key AS role, t.legacy_id AS team_id, u.status, u.screen_access, u.must_change_password, u.last_login_at, u.last_activity_at,
      presence.preference_value->>'status' AS presence_status, presence.preference_value->>'mode' AS presence_mode,
      u.created_at, u.updated_at, invite.status AS invite_status, invite.expires_at AS temporary_password_expires_at,
      invite.created_at AS access_email_sent_at FROM crm.users u LEFT JOIN crm.teams t ON t.id = u.team_id
      LEFT JOIN LATERAL (SELECT status, expires_at, created_at FROM crm.user_invites WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1) invite ON true
      LEFT JOIN LATERAL (SELECT preference_value FROM crm.user_preferences WHERE user_id = u.id AND preference_key = 'presence_status' LIMIT 1) presence ON true
      WHERE u.workspace_id = $1 AND u.deleted_at IS NULL
      AND (lower(u.email) = lower($2) OR u.phone = $2 OR u.legacy_id = $2) LIMIT 1`, [workspace, String(identifier || '').trim()]);
    return rows[0] ? userRecord(rows[0]) : null;
  }

  async function findUserByEmail(workspace, email) { return findUserByIdentifier(workspace, email); }

  async function findUser(workspace, identifier) {
    const rows = await sql.query(`SELECT u.id, u.legacy_id, u.workspace_id, u.email, u.full_name, u.phone, u.password_hash,
      u.role_key AS role, t.legacy_id AS team_id, u.status, u.screen_access, u.must_change_password, u.last_login_at, u.last_activity_at,
      presence.preference_value->>'status' AS presence_status, presence.preference_value->>'mode' AS presence_mode,
      u.created_at, u.updated_at, invite.status AS invite_status, invite.expires_at AS temporary_password_expires_at,
      invite.created_at AS access_email_sent_at FROM crm.users u LEFT JOIN crm.teams t ON t.id = u.team_id
      LEFT JOIN LATERAL (SELECT status, expires_at, created_at FROM crm.user_invites WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1) invite ON true
      LEFT JOIN LATERAL (SELECT preference_value FROM crm.user_preferences WHERE user_id = u.id AND preference_key = 'presence_status' LIMIT 1) presence ON true
      WHERE u.workspace_id = $1 AND u.deleted_at IS NULL AND (u.id::text = $2 OR u.legacy_id = $2) LIMIT 1`, [workspace, String(identifier || '')]);
    return rows[0] ? userRecord(rows[0]) : null;
  }

  async function resolveUserId(workspace, identifier) {
    if (!identifier) return null;
    const rows = await sql.query('SELECT id FROM crm.users WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) AND deleted_at IS NULL LIMIT 1', [workspace, String(identifier)]);
    return rows[0]?.id || null;
  }

  async function resolveTeamId(workspace, identifier) {
    if (!identifier) return null;
    const rows = await sql.query('SELECT id FROM crm.teams WHERE workspace_id = $1 AND (id::text = $2 OR legacy_id = $2) LIMIT 1', [workspace, String(identifier)]);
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
      u.full_name, u.phone, u.password_hash, u.role_key AS role, t.legacy_id AS team_id, u.status, u.screen_access,
      u.must_change_password, u.last_login_at, u.last_activity_at, presence.preference_value->>'status' AS presence_status, presence.preference_value->>'mode' AS presence_mode, u.created_at, u.updated_at,
      invite.status AS invite_status, invite.expires_at AS temporary_password_expires_at,
      invite.created_at AS access_email_sent_at FROM crm.sessions s JOIN crm.users u ON u.id = s.user_id LEFT JOIN crm.teams t ON t.id = u.team_id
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

  async function updateLastActivity(userIdentifier) {
    const userId = await resolveUserId(workspace, userIdentifier);
    if (!userId) return null;
    const rows = await sql.query('UPDATE crm.users SET last_activity_at = now(), updated_at = now() WHERE id = $1 RETURNING id, legacy_id, status, last_login_at, last_activity_at', [userId]);
    const row = rows[0];
    return row ? { id: row.legacy_id || row.id, db_id: row.id, status: row.status, last_login_at: row.last_login_at, last_activity_at: row.last_activity_at } : null;
  }

  async function listUsers(workspace, actor) {
    const params = [workspace]; const conditions = ['u.workspace_id = $1', 'u.deleted_at IS NULL'];
    if (actor?.role === 'sales_manager') { params.push(await resolveTeamId(workspace, actor.team_id)); conditions.push(`t.id = $${params.length}`); }
    const rows = await sql.query(`SELECT u.id, u.legacy_id, u.email, u.full_name, u.phone, u.role_key AS role, u.status, u.screen_access,
      u.must_change_password, u.last_login_at, u.last_activity_at, presence.preference_value->>'status' AS presence_status, presence.preference_value->>'mode' AS presence_mode, u.created_at, u.updated_at, t.legacy_id AS team_id, t.name AS team_name,
      invite.status AS invite_status, invite.expires_at AS temporary_password_expires_at,
      invite.created_at AS access_email_sent_at FROM crm.users u LEFT JOIN crm.teams t ON t.id = u.team_id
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

        await tx.query(`INSERT INTO crm.lead_assignment_history
          (lead_id, from_agent_id, to_agent_id, from_team_id, to_team_id, changed_by, event_type, reassignment_reason)
          VALUES ($1, $2, NULL, $3, $3, $4, 'unassigned', 'user_deactivated')`, [lead.id, targetId, lead.assigned_team_id, actorId]);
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
    if (patch.screen_access !== undefined) { params.push(JSON.stringify(patch.screen_access)); fields.push(`screen_access = $${params.length}::jsonb`); }
    if (fields.length) { params.push(targetId); await sql.query(`UPDATE crm.users SET ${fields.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params); }
    if (shouldDeactivate) return deactivateUser(workspace, targetIdentifier, actor || current);
    return findUser(workspace, targetIdentifier);
  }

  async function deleteUser(workspace, targetIdentifier, actor) {
    return deactivateUser(workspace, targetIdentifier, actor, { deleteAfter: true });
  }

  async function setUserScreenAccess(workspace, actor, targetIdentifier, screenAccess) {
    const target = await findUser(workspace, targetIdentifier);
    if (!target) return null;
    const updated = await updateUser(workspace, targetIdentifier, { screen_access: screenAccess }, actor);
    if (!updated) return null;
    const targetId = await resolveUserId(workspace, targetIdentifier);
    const actorId = actor?.id ? await resolveUserId(workspace, actor.id) : null;
    await sql.query('INSERT INTO crm.user_audit_logs (user_id,action,metadata) VALUES ($1,$2,$3::jsonb)', [targetId, 'screen_access_updated', JSON.stringify({ actor_user_id: actorId, screen_access: screenAccess })]);
    return updated;
  }

  async function createUser(workspace, actor, input) {
    const teamId = await resolveTeamId(workspace, input.team_id || input.teamId || (actor.role === 'sales_manager' ? actor.team_id : null));
    const creatorId = await resolveUserId(workspace, actor.id);
    const rows = await sql.query(`INSERT INTO crm.users (workspace_id, legacy_id, email, full_name, phone, password_hash, role_key, team_id, status, must_change_password, created_by, screen_access)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING id, legacy_id`, [workspace, input.id || `usr_${crypto.randomUUID().slice(0, 8)}`, String(input.email || deriveAureumEmail(input.full_name)).toLowerCase(), input.full_name, input.phone || null, input.password_hash, input.role || 'sales_agent', teamId, input.status || 'pending', input.must_change_password !== false, creatorId, input.screen_access === undefined ? null : JSON.stringify(input.screen_access)]);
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
    return accountPreferences(workspace, user…46897 tokens truncated…tring(raw.full_name||raw.name||[raw.first_name,raw.last_name].filter(Boolean).join(' ')||'').trim();const phone=String(raw.phone||raw.phone_number||raw.mobile||'').trim();if(!fullName||!phone)return null;const configuration=await ensureWebhookLeadConfiguration(workspace,raw.status||'New',raw.lead_source||raw.source||'Webhook');if(!configuration.statusRows[0]||!configuration.sourceRows[0])return null;const legacyId=`lead_${crypto.randomUUID().slice(0,10)}`;await sql.query(`INSERT INTO crm.leads (workspace_id,legacy_id,full_name,email,phone,whatsapp_number,interested_in,status_id,source_id,metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,[workspace,legacyId,fullName,String(raw.email||'').toLowerCase()||null,phone,String(raw.whatsapp||raw.whatsapp_number||phone),raw.interested_in||raw.interest||'General enquiry',configuration.statusRows[0].id,configuration.sourceRows[0].id,JSON.stringify({...raw,webhook_connection_id:item.connection_id,is_imported:true})]);await sql.query('UPDATE crm.failed_webhook_leads SET resolved_at=now() WHERE id=$1',[item.id]);if(item.event_id)await sql.query("UPDATE crm.webhook_events SET status='processed',processed_at=now(),error_message=NULL WHERE id=$1",[item.event_id]);await sql.query('INSERT INTO crm.webhook_logs (event_id,connection_id,status,message,metadata) VALUES ($1,(SELECT id FROM crm.webhook_connections WHERE workspace_id=$2 AND legacy_id=$3),$4,$5,$6::jsonb)',[item.event_id,workspace,item.connection_id,'Success','Failed webhook lead converted',JSON.stringify({lead_id:legacyId})]);await insertAudit(workspace,actor,'webhook_failed_lead_converted','lead',await resolveLeadId(workspace,legacyId),{failed_webhook_id:item.id});return getLead(workspace,legacyId); }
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
    const inserted = await sql.query(
      `INSERT INTO crm.leads (workspace_id,legacy_id,full_name,email,phone,whatsapp_number,city,area,interested_in,property_type,budget,preferred_location,purpose,buying_timeline,financing_required,status_id,source_id,assigned_agent_id,assigned_team_id,external_source,external_lead_id,idempotency_key,received_at,metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::timestamptz,$24::jsonb)
       ON CONFLICT DO NOTHING RETURNING id`,
      [workspace, legacyId, fullName, String(raw.email || '').toLowerCase() || null, phone, whatsapp, raw.city || null, raw.area || null, raw.interested_in || raw.interest || 'General enquiry', raw.property_type || null, raw.budget || null, raw.preferred_location || null, raw.purpose || null, raw.buying_timeline || null, Boolean(raw.financing_required), statusRows[0].id, sourceRows[0].id, connection.default_assigned_agent_id || null, connection.default_assigned_team_id || null, externalId ? connection.source_platform : null, externalId || null, idempotency, leadReceivedAt(raw), JSON.stringify({ ...raw, webhook_connection_id: connection.legacy_id, is_imported: true, lead_source: sourceName, source_form: webhookFormName(raw), source_form_name: webhookFormName(raw), source_channel: raw.source_channel || raw.channel || null, external_lead_id: externalId || null, idempotency_key: idempotency, ...(unsafeExternalId ? { external_lead_id_unsafe: unsafeExternalId } : {}) })],
    );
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
  async function listChatUsers(workspace, user) { const rows = await listUsers(workspace, user?.role === 'super_admin' ? null : user); return rows.filter(item => item.id !== user?.id && (user?.role === 'super_admin' || item.team_id === user?.team_id)).map(item => { const presenceStatus = userPresenceStatus(item); return { id: item.id, full_name: item.full_name, role: item.role, status: item.status, team_id: item.team_id, team_name: item.team_name || (item.team_id === 'team_a' || item.team_id === 'team_b' ? 'Sales Team A' : 'Leadership'), initials: String(item.full_name || '?').split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase(), online: presenceStatus === 'Online', presenceStatus }; }); }
  async function listChatChannels(workspace, user) { const rows = await sql.query(`SELECT c.legacy_id,c.name,c.description,c.visibility,c.is_archived,c.created_at,c.updated_at,coalesce(array_agg(DISTINCT u.legacy_id) FILTER (WHERE u.legacy_id IS NOT NULL),'{}') AS member_ids FROM crm.chat_channels c LEFT JOIN crm.chat_channel_members cm ON cm.channel_id=c.id LEFT JOIN crm.users u ON u.id=cm.user_id WHERE c.workspace_id=$1 AND c.is_archived=false AND ($2=true OR c.visibility <> 'management') GROUP BY c.id ORDER BY c.created_at`,[workspace,user?.role==='super_admin'||user?.role==='sales_manager']); return rows; }
  async function listChatGroups(workspace, user) { const rows=await sql.query(`SELECT g.legacy_id,g.name AS group_name,g.description,cu.legacy_id AS created_by,g.is_archived,g.created_at,g.updated_at,coalesce(array_agg(DISTINCT u.legacy_id) FILTER (WHERE u.legacy_id IS NOT NULL),'{}') AS member_ids FROM crm.chat_groups g LEFT JOIN crm.users cu ON cu.id=g.created_by LEFT JOIN crm.chat_group_members gm ON gm.group_id=g.id LEFT JOIN crm.users u ON u.id=gm.user_id WHERE g.workspace_id=$1 AND g.is_archived=false GROUP BY g.id,cu.legacy_id ORDER BY g.created_at`,[workspace]); return user?.role==='super_admin' ? rows : rows.filter(row=>row.member_ids.includes(user?.id)); }
  async function listChatMessages(workspace, kind, identifier) { const table=kind==='group'?'crm.chat_groups':'crm.chat_channels'; const rows=await sql.query(`SELECT id,legacy_id FROM ${table} WHERE workspace_id=$1 AND legacy_id=$2 LIMIT 1`,[workspace,identifier]); if(!rows[0])return[]; const field=kind==='group'?'group_id':'channel_id'; const messages=await sql.query(`SELECT m.id AS db_id,m.legacy_id AS id,m.message_type,m.message_text,m.created_at,u.legacy_id AS sender_id,u.full_name AS sender_name,coalesce(json_agg(json_build_object('file_name',a.file_name,'file_type',a.file_type,'file_size',a.file_size,'attachment_url',a.object_url)) FILTER (WHERE a.id IS NOT NULL),'[]'::json) AS attachments FROM crm.chat_messages m JOIN crm.users u ON u.id=m.sender_id LEFT JOIN crm.chat_attachments a ON a.message_id=m.id WHERE m.workspace_id=$1 AND m.${field}=$2 AND m.deleted_at IS NULL GROUP BY m.id,u.legacy_id,u.full_name ORDER BY m.created_at ASC`,[workspace,rows[0].id]); return messages.map(message=>{const attachment=message.attachments?.[0]||{};return {...message,attachment_name:attachment.file_name||'',attachment_mime:attachment.file_type||'',attachment_size:attachment.file_size||0,attachment_url:attachment.attachment_url||'',sender:{id:message.sender_id,full_name:message.sender_name,initials:String(message.sender_name||'?').split(/\s+/).map(part=>part[0]).slice(0,2).join('').toUpperCase(),online:true}}}); }
  async function listChatAttachments(workspace, identifier) { const rows=await sql.query(`SELECT a.id,a.file_name,a.file_type,a.file_size,a.object_url AS attachment_url,a.uploaded_by,a.created_at AS uploaded_at,m.channel_id,m.group_id,c.legacy_id AS channel_legacy,g.legacy_id AS group_legacy FROM crm.chat_attachments a JOIN crm.chat_messages m ON m.id=a.message_id LEFT JOIN crm.chat_channels c ON c.id=m.channel_id LEFT JOIN crm.chat_groups g ON g.id=m.group_id WHERE m.workspace_id=$1 AND (c.legacy_id=$2 OR g.legacy_id=$2) ORDER BY a.created_at DESC`,[workspace,identifier]);return rows.map(row=>({...row,fileName:row.file_name,fileType:row.file_type,fileSize:row.file_size,uploadedBy:row.uploaded_by,uploadedAt:row.uploaded_at})); }
  async function listChatLinks(workspace, identifier) { const rows=await sql.query(`SELECT l.id,l.title,l.url,l.shared_by,l.created_at AS shared_at,m.channel_id,m.group_id,c.legacy_id AS channel_legacy,g.legacy_id AS group_legacy FROM crm.chat_links l JOIN crm.chat_messages m ON m.id=l.message_id LEFT JOIN crm.chat_channels c ON c.id=m.channel_id LEFT JOIN crm.chat_groups g ON g.id=m.group_id WHERE m.workspace_id=$1 AND (c.legacy_id=$2 OR g.legacy_id=$2) ORDER BY l.created_at DESC`,[workspace,identifier]);return rows.map(row=>({...row,sharedBy:row.shared_by,sharedAt:row.shared_at})); }
  async function createChatLink(workspace, actor, identifier, input) { const table=input.kind==='group'?'crm.chat_groups':'crm.chat_channels';const parent=await sql.query(`SELECT id FROM ${table} WHERE workspace_id=$1 AND legacy_id=$2 LIMIT 1`,[workspace,identifier]);if(!parent[0]||!input.url)return null;const senderId=await resolveUserId(workspace,actor.id);const message=await sql.query(`INSERT INTO crm.chat_messages (workspace_id,legacy_id,${input.kind==='group'?'group_id':'channel_id'},sender_id,message_type,message_text) VALUES ($1,$2,$3,$4,'link',$5) RETURNING id`,[workspace,`msg_${crypto.randomUUID().replace(/-/g,'')}`,parent[0].id,senderId,input.url]);const rows=await sql.query('INSERT INTO crm.chat_links (message_id,shared_by,title,url) VALUES ($1,$2,$3,$4) RETURNING id,title,url,shared_by,created_at AS shared_at',[message[0].id,senderId,input.title||'Shared link',input.url]);return rows[0]||null; }
  async function directConversation(workspace, userA, userB, create = true) { const a=await resolveUserId(workspace,userA),b=await resolveUserId(workspace,userB);if(!a||!b||a===b)return null;let rows=await sql.query(`SELECT dc.id FROM crm.direct_conversations dc JOIN crm.direct_conversation_members m1 ON m1.conversation_id=dc.id JOIN crm.direct_conversation_members m2 ON m2.conversation_id=dc.id WHERE dc.workspace_id=$1 AND m1.user_id=$2 AND m2.user_id=$3 LIMIT 1`,[workspace,a,b]);if(!rows[0]&&create){rows=await sql.query('INSERT INTO crm.direct_conversations (workspace_id) VALUES ($1) RETURNING id',[workspace]);for(const id of [a,b])await sql.query('INSERT INTO crm.direct_conversation_members (conversation_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[rows[0].id,id]);}return rows[0]?.id||null; }
  async function listDirectConversations(workspace, user) { const people=await listUsers(workspace,user);const current=String(user.id);const currentDbId=await resolveUserId(workspace,current);const result=[];for(const person of people.filter(item=>item.id!==current&&(user.role==='super_admin'||item.team_id===user.team_id))){const conversationId=await directConversation(workspace,current,person.id,false);let messages=[];if(conversationId)messages=await sql.query(`SELECT m.message_text,m.created_at,m.sender_id,rr.read_at FROM crm.chat_messages m LEFT JOIN crm.chat_read_receipts rr ON rr.message_id=m.id AND rr.user_id=$2 WHERE m.direct_conversation_id=$1 AND m.deleted_at IS NULL ORDER BY m.created_at ASC`,[conversationId,currentDbId]);const last=messages[messages.length-1];const presenceStatus=userPresenceStatus(person);result.push({user:{id:person.id,full_name:person.full_name,email:person.email,role:person.role,status:person.status,team_id:person.team_id,initials:String(person.full_name||'?').split(/\s+/).map(part=>part[0]).slice(0,2).join('').toUpperCase(),online:presenceStatus==='Online',presenceStatus},lastMessage:last?.message_text||'Start a conversation',lastMessageAt:last?.created_at||'',unread:messages.filter(item=>item.sender_id!==currentDbId&&!item.read_at).length});}return result; }
  async function listDirectMessages(workspace, actor, target) { const conversationId=await directConversation(workspace,actor.id,target,false);if(!conversationId)return[];const rows=await sql.query(`SELECT m.legacy_id AS id,m.message_type,m.message_text,m.created_at,m.sender_id::text AS sender_db_id,s.legacy_id AS sender_id,s.full_name AS sender_name,rr.read_at,coalesce(a.file_name,'') AS attachment_name,coalesce(a.file_type,'') AS attachment_mime,coalesce(a.file_size,0) AS attachment_size,coalesce(a.object_url,'') AS attachment_url FROM crm.chat_messages m JOIN crm.users s ON s.id=m.sender_id LEFT JOIN crm.chat_read_receipts rr ON rr.message_id=m.id AND rr.user_id=$2 LEFT JOIN crm.chat_attachments a ON a.message_id=m.id WHERE m.direct_conversation_id=$1 AND m.deleted_at IS NULL ORDER BY m.created_at ASC`,[conversationId,await resolveUserId(workspace,actor.id)]);return rows.map(message=>({...message,sender:{id:message.sender_id,full_name:message.sender_name,initials:String(message.sender_name||'?').split(/\s+/).map(part=>part[0]).slice(0,2).join('').toUpperCase(),online:true}})); }
  async function sendDirectMessage(workspace, actor, target, input) { const conversationId=await directConversation(workspace,actor.id,target,true);if(!conversationId)return null;const senderId=await resolveUserId(workspace,actor.id);const legacyId=`msg_${crypto.randomUUID().replace(/-/g,'')}`;const objectUrl=input.attachment_url||input.attachment_content||null;const hasAttachment=Boolean(input.attachment_name);const rows=await sql.query('INSERT INTO crm.chat_messages (workspace_id,legacy_id,direct_conversation_id,sender_id,message_type,message_text) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,legacy_id,message_type,message_text,created_at',[workspace,legacyId,conversationId,senderId,hasAttachment?'attachment':input.message_type||'text',input.message_text||null]);if(hasAttachment)await sql.query('INSERT INTO crm.chat_attachments (message_id,uploaded_by,file_name,file_type,file_size,object_url) VALUES ($1,$2,$3,$4,$5,$6)',[rows[0].id,senderId,input.attachment_name,input.attachment_mime||null,input.attachment_size||null,objectUrl||'']);await enqueueOutbox(workspace,'chat_message_created','chat_message',rows[0].id,{direct_recipient:target});return {...rows[0],id:rows[0].legacy_id,sender_id:actor.id,receiver_id:target,attachment_name:input.attachment_name||'',attachment_url:objectUrl||'',attachment_mime:input.attachment_mime||'',attachment_size:input.attachment_size||0}; }
  async function unreadCounts(workspace, user) { const userId=await resolveUserId(workspace,user.id);if(!userId)return {total:0,channels:{},groups:{},direct:{}};const leadership=user.role==='super_admin'||user.role==='sales_manager';const rows=await sql.query(`SELECT c.legacy_id AS channel_key,g.legacy_id AS group_key,du.legacy_id AS direct_key,count(*)::int AS unread FROM crm.chat_messages m LEFT JOIN crm.chat_channels c ON c.id=m.channel_id LEFT JOIN crm.chat_groups g ON g.id=m.group_id LEFT JOIN crm.chat_group_members gm ON gm.group_id=m.group_id AND gm.user_id=$2 LEFT JOIN crm.direct_conversation_members dm ON dm.conversation_id=m.direct_conversation_id AND dm.user_id<>$2 LEFT JOIN crm.users du ON du.id=dm.user_id LEFT JOIN crm.chat_read_receipts rr ON rr.message_id=m.id AND rr.user_id=$2 WHERE m.workspace_id=$1 AND m.sender_id<>$2 AND rr.message_id IS NULL AND m.deleted_at IS NULL AND (m.channel_id IS NULL OR c.visibility <> 'management' OR $3=true) AND (m.group_id IS NULL OR gm.user_id IS NOT NULL OR $3=true) GROUP BY c.legacy_id,g.legacy_id,du.legacy_id`,[workspace,userId,leadership]);const result={total:0,channels:{},groups:{},direct:{}};for(const row of rows){const key=row.channel_key||row.group_key||row.direct_key;const type=row.channel_key?'channels':row.group_key?'groups':'direct';const value=Number(row.unread||0);if(key){result[type][key]=value;result.total+=value;}}return result; }
  async function search(workspace, user, query) {
    const needle=String(query || '').toLowerCase();
    const [leads,customers,followUps]=await Promise.all([
      listLeads({workspaceId:workspace,user,search:query}),listCustomers({workspaceId:workspace,user,search:query}),
      listFollowUps({workspaceId:workspace,user,includeHistory:true,notify:false})]);
    return {leads:leads.slice(0,20),customers:customers.slice(0,20),followUps:followUps.filter(item=>[item.notes,item.follow_up_type,item.assigned_agent,item.customer_name,item.phone].some(value=>String(value||'').toLowerCase().includes(needle))).slice(0,20)};
  }
  async function createChatGroup(workspace, actor, input) { const actorId=await resolveUserId(workspace,actor.id); const legacyId=input.id||`group_${crypto.randomUUID().slice(0,8)}`; const rows=await sql.query('INSERT INTO crm.chat_groups (workspace_id,legacy_id,name,description,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id,legacy_id,name AS group_name,description,created_at,updated_at',[workspace,legacyId,input.group_name||input.groupName||'New group',input.description||null,actorId]); const group=rows[0]; const members=[...new Set([actor.id,...(input.member_ids||input.memberIds||[])])]; for(const member of members){const memberId=await resolveUserId(workspace,member);if(memberId)await sql.query('INSERT INTO crm.chat_group_members (group_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[group.id,memberId]);} return (await listChatGroups(workspace,{...actor,role:'super_admin'})).find(item=>item.legacy_id===legacyId)||group; }
  async function updateChatGroup(workspace, identifier, patch) { const fields=[];const params=[];const assign=(column,value)=>{params.push(value);fields.push(`${column}=$${params.length}`)};if(patch.groupName!==undefined)assign('name',patch.groupName);if(patch.description!==undefined)assign('description',patch.description);if(patch.is_archived!==undefined)assign('is_archived',Boolean(patch.is_archived));if(fields.length){params.push(await resolveGroupId(workspace,identifier));await sql.query(`UPDATE crm.chat_groups SET ${fields.join(',')},updated_at=now() WHERE id=$${params.length}`,params)} return (await listChatGroups(workspace,{role:'super_admin'})).find(item=>item.legacy_id===identifier)||null; }
  async function resolveGroupId(workspace, identifier) { const rows=await sql.query('SELECT id FROM crm.chat_groups WHERE workspace_id=$1 AND (id::text=$2 OR legacy_id=$2) LIMIT 1',[workspace,String(identifier)]);return rows[0]?.id||null; }
  async function updateChatGroupMembers(workspace, identifier, members, removeId) { const groupId=await resolveGroupId(workspace,identifier);if(!groupId)return null;if(removeId){const userId=await resolveUserId(workspace,removeId);if(userId)await sql.query('DELETE FROM crm.chat_group_members WHERE group_id=$1 AND user_id=$2',[groupId,userId])}else for(const member of members||[]){const userId=await resolveUserId(workspace,member);if(userId)await sql.query('INSERT INTO crm.chat_group_members (group_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[groupId,userId])}return (await listChatGroups(workspace,{role:'super_admin'})).find(item=>item.legacy_id===identifier)||null; }
  async function sendChatMessage(workspace, actor, kind, identifier, input) { const table=kind==='group'?'crm.chat_groups':'crm.chat_channels';const rows=await sql.query(`SELECT id FROM ${table} WHERE workspace_id=$1 AND legacy_id=$2 LIMIT 1`,[workspace,identifier]);if(!rows[0])return null;const senderId=await resolveUserId(workspace,actor.id);const legacyId=`msg_${crypto.randomUUID().replace(/-/g,'')}`;const field=kind==='group'?'group_id':'channel_id';const objectUrl=input.attachment_url||input.attachment_content||null;const hasAttachment=Boolean(input.attachment_name);const messageType=hasAttachment?'attachment':input.message_type||'text';const inserted=await sql.query(`INSERT INTO crm.chat_messages (workspace_id,legacy_id,${field},sender_id,message_type,message_text) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,legacy_id,message_type,message_text,created_at`,[workspace,legacyId,rows[0].id,senderId,messageType,input.message_text||null]);if(hasAttachment)await sql.query('INSERT INTO crm.chat_attachments (message_id,uploaded_by,file_name,file_type,file_size,object_url) VALUES ($1,$2,$3,$4,$5,$6)',[inserted[0].id,senderId,input.attachment_name,input.attachment_mime||null,input.attachment_size||null,objectUrl||'']);await enqueueOutbox(workspace,'chat_message_created','chat_message',inserted[0].id,{channel_id:kind==='channel'?identifier:null,group_id:kind==='group'?identifier:null});return {...inserted[0],id:inserted[0].legacy_id,sender_id:actor.id,group_id:kind==='group'?identifier:undefined,channel_id:kind==='channel'?identifier:undefined,attachment_name:input.attachment_name||'',attachment_url:objectUrl||'',attachment_mime:input.attachment_mime||'',attachment_size:input.attachment_size||0}; }
  async function markChatRead(workspace,user,kind,identifier) { const table=kind==='group'?'crm.chat_groups':'crm.chat_channels';const parent=await sql.query(`SELECT id FROM ${table} WHERE workspace_id=$1 AND legacy_id=$2`,[workspace,identifier]);if(!parent[0])return;const field=kind==='group'?'group_id':'channel_id';const messages=await sql.query(`SELECT id FROM crm.chat_messages WHERE workspace_id=$1 AND ${field}=$2`,[workspace,parent[0].id]);const userId=await resolveUserId(workspace,user.id);for(const item of messages)await sql.query('INSERT INTO crm.chat_read_receipts (message_id,user_id,read_at) VALUES ($1,$2,now()) ON CONFLICT (message_id,user_id) DO UPDATE SET read_at=now()',[item.id,userId]);}
  async function markMessageRead(workspace,user,identifier) { const userId=await resolveUserId(workspace,user.id);await sql.query('INSERT INTO crm.chat_read_receipts (message_id,user_id,read_at) SELECT id,$2,now() FROM crm.chat_messages WHERE workspace_id=$1 AND legacy_id=$3 ON CONFLICT (message_id,user_id) DO UPDATE SET read_at=now()',[workspace,userId,String(identifier)]);return true; }
  async function reportRows(workspace,user) { const agents=await listUsers(workspace,user);const leads=await listLeads({workspaceId:workspace,user});const customers=await listCustomers({workspaceId:workspace,user});const followUps=await listFollowUps({workspaceId:workspace,user});return agents.filter(item=>['sales_agent','sales_manager'].includes(item.role)).map(agent=>{const ls=leads.filter(item=>item.assigned_agent_id===agent.id);const cs=customers.filter(item=>item.assigned_agent_id===agent.id);const fs=followUps.filter(item=>item.assigned_agent_id===agent.id);const closed=ls.filter(item=>item.status==='Closed Won').length;const overdue=fs.filter(item=>item.status==='Overdue').length;const completed=fs.filter(item=>item.status==='Completed').length;const conversion=ls.length?Number((closed/ls.length*100).toFixed(1)):0;const performance=conversion>=20&&overdue<=1?'Excellent':conversion>=12&&overdue<=2?'Good':conversion>0?'Average':'Needs Attention';return {id:agent.id,agentId:agent.id,name:agent.full_name,agentName:agent.full_name,initials:String(agent.full_name||'?').split(/\s+/).map(part=>part[0]).slice(0,2).join('').toUpperCase(),email:agent.email,phone:agent.phone,role:agent.role,agentRole:agent.role==='sales_manager'?'Sales Manager':'Sales Executive',team:agent.team_id||'Unassigned',teamId:agent.team_id,assignedLeads:ls.length,activeLeads:ls.filter(item=>!['Closed Won','Closed Lost','Not Interested'].includes(item.status)).length,contactedLeads:ls.filter(item=>item.status!=='New').length,hotLeads:ls.filter(item=>['Hot','Booking'].includes(item.status)).length,followUpsAssigned:fs.length,followUpsDue:fs.filter(item=>['Pending','Rescheduled'].includes(item.status)).length,followUpsCompleted:completed,overdueFollowUps:overdue,customersHandled:cs.length,closedDeals:closed,lostLeads:ls.filter(item=>['Closed Lost','Lost'].includes(item.status)).length,conversionRate:conversion,conversionRateLabel:`${conversion}%`,performance,status:agent.status,presenceStatus:agent.presence_status||null,lastActivity:agent.last_login_at||agent.last_activity_at||agent.updated_at,lastActivityAt:agent.last_activity_at||agent.updated_at};}); }

return { listSavedNotes, editSavedNote, noteHistory, resetTemporaryPassword, workspaceId, findWorkspace, findUserByEmail, findUserByIdentifier, findUser, createSession, findSession, revokeSession, loginLockStatus, recordLogin, recordLoginFailure, clearLoginFailures, updateLastLogin, updateLastActivity, updatePresenceStatus, clearPresenceStatus, listUsers, listTeams, normalizeSingleTeam, updateUser, setUserScreenAccess, deleteUser, createUser, issueUserInvite, changePassword, loginActivity, userActivity, accountPreferences, updateAccountPreferences, workspaceSettings, updateWorkspaceSetting, listLeadConfiguration, createLeadConfiguration, updateLeadConfiguration, settingsActivities, auditEvents, listNotificationSettings, updateNotificationSettings, createAppRelease, listAppReleases, getAppRelease, getLatestAppRelease, publishAppRelease, unpublishAppRelease, recordAppReleaseDownload, registerMobilePushToken, removeMobilePushToken, listMobilePushTokens, registerWebPushSubscription, removeWebPushSubscription, listWebPushSubscriptions, listLeads, findLeadDuplicate, findExistingContact, getLead, listLeadActivities, acknowledgeLeadReassignment, createLead, updateLead, deleteLead, assignLead, bulkAssignLeads, changeLeadStatus, addLeadActivity, convertLeadToCustomer, cleanupUnusedLeads, reconcileTaggedLeadCustomers, reconcileLeadCustomers, createCustomerFromLead, listCustomers, getCustomer, updateCustomer, deleteCustomer, changeCustomerStatus, listCustomerNotes, addCustomerNote, listCustomerActivities, listCustomerFollowUps, listCustomerFollowUpHistory, listFollowUps, getFollowUp, createFollowUp, updateFollowUp, deleteFollowUp, transitionFollowUp, addFollowUpNote, listFollowUpActivities, listTasks, getTask, createTask, updateTask, deleteTask, listGoals, getGoal, createGoal, updateGoal, listNotifications, markNotificationRead, markAllNotificationsRead, listWebhookConnections, getWebhookConnection, createWebhookConnection, updateWebhookConnection, updateWebhookMappings: updateWebhookConnection, listWebhookLogs, listFailedWebhookLeads, getFailedWebhookLead, resolveFailedWebhookLead, convertFailedWebhookLead, previewWebhookLead, ingestWebhookLead, verifyWebhookLead: (workspace, identifier, secret, query) => verifyNeonWebhookLead(sql, workspace, identifier, secret, query), listMetaLeadStaging, getMetaLeadStaging, getMetaLeadStagingSummary, getMetaLeadStagingVersion, createMetaLeadStaging, updateMetaLeadStaging, promoteMetaLeadStaging, bulkDeleteMetaLeadStaging, listChatUsers, listChatChannels, listChatGroups, listChatMessages, listChatAttachments, listChatLinks, createChatLink, directConversation, listDirectConversations, listDirectMessages, createChatGroup, updateChatGroup, updateChatGroupMembers, sendChatMessage, sendDirectMessage, markChatRead, markMessageRead, unreadCounts, search, reportRows, resolveUserId, resolveTeamId, resolveLeadId, resolveCustomerId, resolveFollowUpId };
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



