const { createHmac, createHash, timingSafeEqual } = require('node:crypto');

const CONTRACT_VERSION = 'aureum-platform-contract-2026-11-26.v1';
const CONSENT_VERSION = 'aureum-chat-consent-2026-11-26.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHONE = /^\+923\d{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INTERESTS = new Set(['residential', 'commercial', 'site_visit', 'general']);
const INTEREST_LABELS = {
  residential: 'Residential Unit',
  commercial: 'Commercial Shop',
  site_visit: 'Site Visit',
  general: 'General Enquiry',
};
const MAX_BODY_BYTES = 16 * 1024;

class ChatbotEventError extends Error {
  constructor(status, code) {
    super(code);
    this.name = 'ChatbotEventError';
    this.status = status;
    this.code = code;
  }
}

function configuredReceiver(environment = process.env, crmWorkspaceId) {
  const secret = String(environment.CRM_SYNC_SECRET || '');
  const chatbotWorkspaceId = String(environment.AUREUM_CHATBOT_WORKSPACE_ID || '').trim();
  if (secret.length < 32 || !UUID.test(chatbotWorkspaceId) || !UUID.test(String(crmWorkspaceId || ''))) {
    throw new ChatbotEventError(503, 'CHATBOT_RECEIVER_UNAVAILABLE');
  }
  return { secret, chatbotWorkspaceId: chatbotWorkspaceId.toLowerCase(), crmWorkspaceId };
}

function verifySignature(rawBody, supplied, secret) {
  if (typeof supplied !== 'string') return false;
  const match = /^sha256=([0-9a-f]{64})$/.exec(supplied);
  if (!match) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(match[1], 'hex'));
}

function validIso(value) {
  return typeof value === 'string' && value.length <= 35 &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function validName(value) {
  return typeof value === 'string' && value.trim().length >= 2 &&
    value.trim().length <= 80 && !/[\x00-\x1f\x7f]/.test(value);
}

function parseSignedEvent(rawBody, headers, configuration) {
  if (!verifySignature(rawBody, headers['x-aureum-signature'], configuration.secret)) {
    throw new ChatbotEventError(401, 'CHATBOT_SIGNATURE_INVALID');
  }
  let event;
  try { event = JSON.parse(rawBody.toString('utf8')); }
  catch { throw new ChatbotEventError(400, 'CHATBOT_EVENT_INVALID'); }
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new ChatbotEventError(400, 'CHATBOT_EVENT_INVALID');
  }
  const payload = event.payload;
  const registration = payload?.registration;
  const consent = registration?.consent;
  if (event.contractVersion !== CONTRACT_VERSION || event.eventType !== 'lead.registered' ||
      event.channel !== 'website' || !UUID.test(String(event.eventId || '')) ||
      !UUID.test(String(event.conversationId || '')) ||
      event.correlationId !== event.conversationId ||
      event.idempotencyKey !== 'website:lead:' + event.conversationId ||
      headers['x-aureum-event-id'] !== event.eventId ||
      headers['idempotency-key'] !== event.idempotencyKey ||
      !validIso(event.occurredAt) || event.sequence !== 1 ||
      !payload || typeof payload !== 'object' || Array.isArray(payload) ||
      payload.registrationSource !== 'website_widget' ||
      payload.leadState !== 'new' || payload.assignmentState !== 'unassigned' ||
      !registration || typeof registration !== 'object' || Array.isArray(registration) ||
      !validName(registration.name) || !PHONE.test(String(registration.phone || '')) ||
      (registration.email !== '' && registration.email != null &&
       (typeof registration.email !== 'string' || registration.email.length > 160 || !EMAIL.test(registration.email))) ||
      !INTERESTS.has(registration.interest) ||
      !consent || consent.accepted !== true || consent.version !== CONSENT_VERSION ||
      !validIso(consent.acceptedAt)) {
    throw new ChatbotEventError(422, 'CHATBOT_EVENT_UNSUPPORTED');
  }
  if (!UUID.test(String(payload.chatbotWorkspaceId || '')) ||
      payload.chatbotWorkspaceId.toLowerCase() !== configuration.chatbotWorkspaceId) {
    throw new ChatbotEventError(403, 'CHATBOT_WORKSPACE_NOT_ALLOWED');
  }
  return {
    eventId: event.eventId,
    bodySha256: createHash('sha256').update(rawBody).digest('hex'),
    conversationId: event.conversationId,
    occurredAt: event.occurredAt,
    chatbotWorkspaceId: configuration.chatbotWorkspaceId,
    name: registration.name.trim(),
    phone: registration.phone,
    email: registration.email ? registration.email.trim().toLowerCase() : null,
    interest: registration.interest,
    consentVersion: consent.version,
    consentAcceptedAt: consent.acceptedAt,
  };
}

async function readRawBodyLimited(req, limit = MAX_BODY_BYTES) {
  const contentType = String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new ChatbotEventError(415, 'CHATBOT_CONTENT_TYPE_INVALID');
  const declaredSize = Number(req.headers['content-length']);
  if (Number.isFinite(declaredSize) && declaredSize > limit) throw new ChatbotEventError(413, 'CHATBOT_PAYLOAD_TOO_LARGE');
  return new Promise((resolve, reject) => {
    let settled = false; let size = 0; const chunks = [];
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.off('data', onData); req.off('end', onEnd); req.off('error', onError); req.off('aborted', onAbort);
      if (error) reject(error); else resolve(value);
    };
    const onData = (chunk) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += data.length;
      if (size > limit) { req.pause(); finish(new ChatbotEventError(413, 'CHATBOT_PAYLOAD_TOO_LARGE')); return; }
      chunks.push(data);
    };
    const onEnd = () => finish(null, Buffer.concat(chunks));
    const onError = () => finish(new ChatbotEventError(400, 'CHATBOT_BODY_INTERRUPTED'));
    const onAbort = () => finish(new ChatbotEventError(400, 'CHATBOT_BODY_INTERRUPTED'));
    const timer = setTimeout(() => finish(new ChatbotEventError(408, 'CHATBOT_BODY_TIMEOUT')), 15_000);
    req.on('data', onData); req.on('end', onEnd); req.on('error', onError); req.on('aborted', onAbort);
  });
}

const STATUS_SQL = `SELECT id FROM crm.lead_statuses
  WHERE workspace_id = $1::uuid AND is_active = true AND lower(name) = 'new'
  ORDER BY id LIMIT 1`;
const MATCH_SQL = `SELECT id FROM crm.leads
  WHERE workspace_id = $1::uuid AND deleted_at IS NULL
    AND crm.normalize_phone_for_match(phone) = $2
    AND (
      lower(btrim(full_name)) = lower(btrim($3))
      OR ($4::text IS NOT NULL AND lower(btrim(email)) = $4)
    )
  ORDER BY created_at, id LIMIT 2`;
const SOURCE_SQL = `INSERT INTO crm.lead_sources (workspace_id, name, slug, is_default, is_active)
  VALUES ($1::uuid, 'Website Chatbot', 'website-chatbot', false, true)
  ON CONFLICT (workspace_id, slug)
  DO UPDATE SET name = EXCLUDED.name, is_active = true
  RETURNING id`;
const LEAD_SQL = `INSERT INTO crm.leads (
    workspace_id, full_name, phone, email, interested_in, status_id, source_id,
    priority, assigned_agent_id, assigned_team_id, created_by,
    external_source, external_lead_id, idempotency_key, received_at, metadata
  ) VALUES (
    $1::uuid, $2, $3, $4, $5, $6::uuid, $7::uuid,
    'Medium', NULL, NULL, NULL, 'chatbot', $8, $9, $10::timestamptz, $11::jsonb
  ) RETURNING id`;
const RECEIPT_SQL = `INSERT INTO crm.chatbot_event_receipts (
    workspace_id, chatbot_workspace_id, event_id, conversation_id, lead_id, body_sha256,
    normalized_phone, consent_version, consent_accepted_at
  ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9::timestamptz)`;

async function persistChatbotLead(sql, crmWorkspaceId, event) {
  if (!sql?.pool?.connect) throw new ChatbotEventError(503, 'CHATBOT_RECEIVER_UNAVAILABLE');
  const client = await sql.pool.connect();
  let begun = false;
  try {
    await client.query('BEGIN');
    begun = true;
    const normalizedPhone = event.phone.slice(1);
    // Serialize chatbot submissions with the same phone. The CRM's normal
    // phone matcher (migration 038) handles local and international forms.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))',
      [crmWorkspaceId, normalizedPhone]);
    const receipt = await client.query(`SELECT event_id, conversation_id, lead_id, body_sha256
      FROM crm.chatbot_event_receipts
      WHERE workspace_id = $1::uuid AND (event_id = $2::uuid OR conversation_id = $3::uuid)
      FOR UPDATE`, [crmWorkspaceId, event.eventId, event.conversationId]);
    if (receipt.rows.length) {
      const same = receipt.rows.length === 1 &&
        receipt.rows[0].event_id === event.eventId &&
        receipt.rows[0].conversation_id === event.conversationId &&
        receipt.rows[0].body_sha256 === event.bodySha256 &&
        receipt.rows[0].lead_id;
      if (!same) throw new ChatbotEventError(409, 'CHATBOT_EVENT_CONFLICT');
      await client.query('COMMIT');
      begun = false;
      return { ok: true, duplicate: true, leadId: receipt.rows[0].lead_id };
    }
    const matches = await client.query(MATCH_SQL,
      [crmWorkspaceId, normalizedPhone, event.name, event.email]);
    if (matches.rows.length > 1) throw new ChatbotEventError(409, 'CHATBOT_PHONE_AMBIGUOUS');
    let leadId = matches.rows[0]?.id;
    const created = !leadId;
    if (created) {
      const status = await client.query(STATUS_SQL, [crmWorkspaceId]);
      if (!status.rows[0]?.id) throw new ChatbotEventError(503, 'CHATBOT_LEAD_SAVE_UNAVAILABLE');
      const source = await client.query(SOURCE_SQL, [crmWorkspaceId]);
      const metadata = {
        source: 'website_widget',
        chatbotWorkspaceId: event.chatbotWorkspaceId,
        chatbotConversationId: event.conversationId,
        chatbotEventId: event.eventId,
        interest: event.interest,
        consent: { accepted: true, version: event.consentVersion, acceptedAt: event.consentAcceptedAt },
      };
      const saved = await client.query(LEAD_SQL, [
        crmWorkspaceId, event.name, event.phone, event.email,
        INTEREST_LABELS[event.interest], status.rows[0].id, source.rows[0].id,
        event.conversationId, 'chatbot:' + event.eventId, event.occurredAt,
        JSON.stringify(metadata),
      ]);
      leadId = saved.rows[0]?.id;
      if (!leadId) throw new ChatbotEventError(503, 'CHATBOT_LEAD_SAVE_UNAVAILABLE');
    }
    await client.query(RECEIPT_SQL, [
      crmWorkspaceId, event.chatbotWorkspaceId, event.eventId, event.conversationId,
      leadId, event.bodySha256, normalizedPhone, event.consentVersion, event.consentAcceptedAt,
    ]);
    await client.query(`INSERT INTO crm.lead_activities
      (lead_id, actor_user_id, activity_type, description, metadata)
      VALUES ($1::uuid, NULL, $2, $3, $4::jsonb)`, [
      leadId, created ? 'lead_created' : 'lead_registered_via_chatbot',
      created ? 'Website Chatbot lead received' : 'Website Chatbot enquiry linked to existing lead',
      JSON.stringify({
        chatbotEventId: event.eventId,
        chatbotConversationId: event.conversationId,
        chatbotWorkspaceId: event.chatbotWorkspaceId,
        consent: { accepted: true, version: event.consentVersion, acceptedAt: event.consentAcceptedAt },
      }),
    ]);
    await client.query('COMMIT');
    begun = false;
    return { ok: true, duplicate: false, leadId };
  } catch (error) {
    if (begun) await client.query('ROLLBACK');
    // Unique receipt constraint can win a race when the same conversation is
    // replayed with a different phone. The transaction rollback removes any
    // lead it tentatively inserted. A later retry observes the receipt.
    if (error.code === '23505') {
      const receipts = await sql.query(`SELECT event_id, conversation_id, lead_id, body_sha256 FROM crm.chatbot_event_receipts
        WHERE workspace_id = $1::uuid AND (event_id = $2::uuid OR conversation_id = $3::uuid)`,
        [crmWorkspaceId, event.eventId, event.conversationId]);
      if (receipts.length === 1 && receipts[0].event_id === event.eventId &&
          receipts[0].conversation_id === event.conversationId &&
          receipts[0].body_sha256 === event.bodySha256 && receipts[0].lead_id) {
        return { ok: true, duplicate: true, leadId: receipts[0].lead_id };
      }
      throw new ChatbotEventError(409, 'CHATBOT_EVENT_CONFLICT');
    }
    throw error;
  } finally {
    client.release();
  }
}

async function receiveChatbotEvent({ rawBody, headers, sql, crmWorkspaceId, environment = process.env }) {
  const configuration = configuredReceiver(environment, crmWorkspaceId);
  const event = parseSignedEvent(rawBody, headers, configuration);
  return persistChatbotLead(sql, crmWorkspaceId, event);
}

module.exports = {
  ChatbotEventError, MAX_BODY_BYTES, STATUS_SQL, MATCH_SQL, SOURCE_SQL, LEAD_SQL, RECEIPT_SQL,
  configuredReceiver, verifySignature, parseSignedEvent,
  readRawBodyLimited, persistChatbotLead, receiveChatbotEvent,
};
