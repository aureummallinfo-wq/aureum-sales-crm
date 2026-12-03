const { createHmac, createHash, timingSafeEqual } = require('node:crypto');

const CONTRACT_VERSION = 'aureum-platform-contract-2026-11-26.v1';
const CONSENT_VERSION = 'aureum-chat-consent-2026-11-26.v1';
const QUALIFICATION_VERSION = 'aureum-lead-qualification-2026-12-03.v1';
const DISCLOSURE_VERSION = 'aureum-lead-qualification-disclosure-2026-12-03.v1';
const SCORE_RULE_VERSION = 'aureum-lead-score-2026-12-03.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHONE = /^\+923\d{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INTERESTS = new Set(['residential', 'commercial', 'site_visit', 'general']);
const INTENTS = new Set(['residential', 'commercial', 'investment', 'site_visit', 'general']);
const BUDGET_BANDS = new Set(['under_10m', '10m_25m', '25m_50m', '50m_plus', 'undisclosed']);
const TIMELINES = new Set(['now_3m', '3_6m', '6_12m', 'exploring']);
const CONTACT_PREFERENCES = new Set(['phone', 'whatsapp', 'email']);
const LANGUAGES = new Set(['en', 'ur', 'ur-Latn']);
const STAGES = new Set(['new', 'engaged', 'qualified', 'sales_ready']);
const INTEREST_LABELS = {
  residential: 'Residential Unit',
  commercial: 'Commercial Shop',
  site_visit: 'Site Visit',
  general: 'General Enquiry',
};
const MAX_BODY_BYTES = 16 * 1024;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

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

function exactObject(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function validateEnvelope(event, headers, eventType, sequence, idempotencyPrefix) {
  return event.contractVersion === CONTRACT_VERSION && event.eventType === eventType &&
    event.channel === 'website' && UUID.test(String(event.eventId || '')) &&
    UUID.test(String(event.conversationId || '')) &&
    event.correlationId === event.conversationId &&
    event.idempotencyKey === idempotencyPrefix + event.conversationId &&
    headers['x-aureum-event-id'] === event.eventId &&
    headers['idempotency-key'] === event.idempotencyKey &&
    validIso(event.occurredAt) && Date.parse(event.occurredAt) <= Date.now() + MAX_FUTURE_SKEW_MS &&
    event.sequence === sequence;
}

function validateWorkspace(payload, configuration) {
  if (!UUID.test(String(payload.chatbotWorkspaceId || '')) ||
      payload.chatbotWorkspaceId.toLowerCase() !== configuration.chatbotWorkspaceId) {
    throw new ChatbotEventError(403, 'CHATBOT_WORKSPACE_NOT_ALLOWED');
  }
}

function parseRegistration(event, headers, configuration, rawBody) {
  const payload = event.payload;
  const registration = payload?.registration;
  const consent = registration?.consent;
  if (!validateEnvelope(event, headers, 'lead.registered', 1, 'website:lead:') ||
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
  validateWorkspace(payload, configuration);
  return {
    eventType: 'lead.registered',
    sequence: 1,
    contractVersion: CONTRACT_VERSION,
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

function qualificationScore(profile) {
  const intent = profile.intent === 'site_visit' ? 35 :
    (profile.intent === 'general' ? 5 : 25);
  const budget = profile.budgetBand === 'undisclosed' ? 0 : 25;
  const timeline = { now_3m: 30, '3_6m': 20, '6_12m': 10, exploring: 0 }[profile.timeline];
  return Math.min(100, intent + budget + timeline + 10);
}

function qualificationStage(score, threshold) {
  if (score < 25) return 'new';
  if (score < 50) return 'engaged';
  if (score >= threshold) return 'sales_ready';
  return 'qualified';
}

function parseQualification(event, headers, configuration, rawBody) {
  const payloadKeys = [
    'chatbotWorkspaceId', 'qualificationVersion', 'ruleVersion', 'salesReadyThreshold',
    'score', 'stage', 'completedAt', 'disclosure', 'profile',
  ];
  const envelopeKeys = [
    'contractVersion', 'eventId', 'eventType', 'occurredAt', 'correlationId',
    'conversationId', 'channel', 'sequence', 'idempotencyKey', 'payload',
  ];
  const payload = event.payload;
  const disclosure = payload?.disclosure;
  const profile = payload?.profile;
  if (!exactObject(event, envelopeKeys) ||
      !validateEnvelope(event, headers, 'lead.qualified', 2, 'website:lead-qualified:') ||
      !exactObject(payload, payloadKeys) ||
      payload.qualificationVersion !== QUALIFICATION_VERSION ||
      payload.ruleVersion !== SCORE_RULE_VERSION ||
      !Number.isInteger(payload.salesReadyThreshold) ||
      payload.salesReadyThreshold < 60 || payload.salesReadyThreshold > 90 ||
      !Number.isInteger(payload.score) || payload.score < 0 || payload.score > 100 ||
      !STAGES.has(payload.stage) || !validIso(payload.completedAt) ||
      !exactObject(disclosure, ['version', 'acceptedAt']) ||
      disclosure.version !== DISCLOSURE_VERSION || !validIso(disclosure.acceptedAt) ||
      !exactObject(profile, ['intent', 'budgetBand', 'timeline', 'contactPreference', 'preferredLanguage']) ||
      !INTENTS.has(profile.intent) || !BUDGET_BANDS.has(profile.budgetBand) ||
      !TIMELINES.has(profile.timeline) || !CONTACT_PREFERENCES.has(profile.contactPreference) ||
      !LANGUAGES.has(profile.preferredLanguage)) {
    throw new ChatbotEventError(422, 'CHATBOT_EVENT_UNSUPPORTED');
  }
  validateWorkspace(payload, configuration);
  const acceptedAt = Date.parse(disclosure.acceptedAt);
  const completedAt = Date.parse(payload.completedAt);
  const occurredAt = Date.parse(event.occurredAt);
  if (acceptedAt > completedAt || completedAt > occurredAt ||
      acceptedAt > Date.now() + MAX_FUTURE_SKEW_MS || completedAt > Date.now() + MAX_FUTURE_SKEW_MS) {
    throw new ChatbotEventError(422, 'CHATBOT_EVENT_UNSUPPORTED');
  }
  const recomputedScore = qualificationScore(profile);
  const recomputedStage = qualificationStage(recomputedScore, payload.salesReadyThreshold);
  if (payload.score !== recomputedScore || payload.stage !== recomputedStage) {
    throw new ChatbotEventError(422, 'CHATBOT_QUALIFICATION_MISMATCH');
  }
  return {
    eventType: 'lead.qualified',
    sequence: 2,
    contractVersion: CONTRACT_VERSION,
    eventId: event.eventId,
    bodySha256: createHash('sha256').update(rawBody).digest('hex'),
    conversationId: event.conversationId,
    occurredAt: event.occurredAt,
    chatbotWorkspaceId: configuration.chatbotWorkspaceId,
    qualificationVersion: payload.qualificationVersion,
    disclosureVersion: disclosure.version,
    disclosureAcceptedAt: disclosure.acceptedAt,
    ruleVersion: payload.ruleVersion,
    salesReadyThreshold: payload.salesReadyThreshold,
    score: recomputedScore,
    stage: recomputedStage,
    completedAt: payload.completedAt,
    profile: { ...profile },
  };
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
  if (event.eventType === 'lead.registered') return parseRegistration(event, headers, configuration, rawBody);
  if (event.eventType === 'lead.qualified') return parseQualification(event, headers, configuration, rawBody);
  throw new ChatbotEventError(422, 'CHATBOT_EVENT_UNSUPPORTED');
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
    normalized_phone, consent_version, consent_accepted_at, event_type, sequence, contract_version
  ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, $8, $9::timestamptz,
    'lead.registered', 1, $10)`;
const QUALIFICATION_RECEIPT_SQL = `INSERT INTO crm.chatbot_event_receipts (
    workspace_id, chatbot_workspace_id, event_id, conversation_id, lead_id, body_sha256,
    normalized_phone, consent_version, consent_accepted_at, event_type, sequence, contract_version
  ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
    NULL, NULL, NULL, 'lead.qualified', 2, $7)
  RETURNING id`;

function rowsOf(result) {
  return Array.isArray(result) ? result : (result?.rows || []);
}

async function persistChatbotLead(sql, crmWorkspaceId, event) {
  if (!sql?.pool?.connect) throw new ChatbotEventError(503, 'CHATBOT_RECEIVER_UNAVAILABLE');
  const client = await sql.pool.connect();
  let begun = false;
  try {
    await client.query('BEGIN');
    begun = true;
    const normalizedPhone = event.phone.slice(1);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))',
      [crmWorkspaceId, normalizedPhone]);
    const receipt = await client.query(`SELECT event_id, conversation_id, lead_id, body_sha256
      FROM crm.chatbot_event_receipts
      WHERE workspace_id = $1::uuid AND event_type = 'lead.registered'
        AND (event_id = $2::uuid OR conversation_id = $3::uuid)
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
      event.contractVersion,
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
    if (error.code === '23505') {
      const receipts = rowsOf(await sql.query(`SELECT event_id, conversation_id, lead_id, body_sha256
        FROM crm.chatbot_event_receipts
        WHERE workspace_id = $1::uuid AND event_type = 'lead.registered'
          AND (event_id = $2::uuid OR conversation_id = $3::uuid)`,
        [crmWorkspaceId, event.eventId, event.conversationId]));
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

function qualificationResponse(row) {
  return {
    score: Number(row.score),
    stage: row.stage,
    salesReadyThreshold: Number(row.sales_ready_threshold),
  };
}

async function persistChatbotQualification(sql, crmWorkspaceId, event) {
  if (!sql?.pool?.connect) throw new ChatbotEventError(503, 'CHATBOT_RECEIVER_UNAVAILABLE');
  const client = await sql.pool.connect();
  let begun = false;
  try {
    await client.query('BEGIN');
    begun = true;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))',
      [crmWorkspaceId, event.conversationId]);
    const receipt = await client.query(`SELECT event_id, conversation_id, lead_id, body_sha256
      FROM crm.chatbot_event_receipts
      WHERE workspace_id = $1::uuid AND event_type = 'lead.qualified'
        AND (event_id = $2::uuid OR conversation_id = $3::uuid)
      FOR UPDATE`, [crmWorkspaceId, event.eventId, event.conversationId]);
    if (receipt.rows.length) {
      const same = receipt.rows.length === 1 && receipt.rows[0].event_id === event.eventId &&
        receipt.rows[0].conversation_id === event.conversationId &&
        receipt.rows[0].body_sha256 === event.bodySha256 && receipt.rows[0].lead_id;
      if (!same) throw new ChatbotEventError(409, 'CHATBOT_EVENT_CONFLICT');
      const snapshot = await client.query(`SELECT score, stage, sales_ready_threshold
        FROM crm.chatbot_lead_qualifications
        WHERE workspace_id = $1::uuid AND conversation_id = $2::uuid AND event_id = $3::uuid`,
      [crmWorkspaceId, event.conversationId, event.eventId]);
      if (!snapshot.rows[0]) throw new ChatbotEventError(503, 'CHATBOT_RECEIVER_UNAVAILABLE');
      await client.query('COMMIT');
      begun = false;
      return {
        ok: true, duplicate: true, leadId: receipt.rows[0].lead_id,
        qualification: qualificationResponse(snapshot.rows[0]),
      };
    }
    const registration = await client.query(`SELECT r.lead_id, l.deleted_at
      FROM crm.chatbot_event_receipts r
      JOIN crm.leads l ON l.id = r.lead_id AND l.workspace_id = r.workspace_id
      WHERE r.workspace_id = $1::uuid AND r.conversation_id = $2::uuid
        AND r.event_type = 'lead.registered' AND r.sequence = 1
      FOR UPDATE OF r, l`, [crmWorkspaceId, event.conversationId]);
    const leadId = registration.rows[0]?.lead_id;
    if (!leadId) throw new ChatbotEventError(425, 'CHATBOT_REGISTRATION_REQUIRED');
    if (registration.rows[0].deleted_at) throw new ChatbotEventError(410, 'CHATBOT_LEAD_UNAVAILABLE');
    const insertedReceipt = await client.query(QUALIFICATION_RECEIPT_SQL, [
      crmWorkspaceId, event.chatbotWorkspaceId, event.eventId, event.conversationId,
      leadId, event.bodySha256, event.contractVersion,
    ]);
    const receiptId = insertedReceipt.rows[0]?.id;
    if (!receiptId) throw new ChatbotEventError(503, 'CHATBOT_RECEIVER_UNAVAILABLE');
    await client.query(`INSERT INTO crm.chatbot_lead_qualifications (
      workspace_id, chatbot_workspace_id, receipt_id, event_id, conversation_id, lead_id,
      event_type, sequence, contract_version, qualification_version, disclosure_version, disclosure_accepted_at,
      intent, budget_band, timeline, contact_preference, preferred_language,
      score_rule_version, sales_ready_threshold, score, stage, completed_at
    ) VALUES (
      $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
      'lead.qualified', 2, $7, $8, $9, $10::timestamptz, $11, $12, $13, $14, $15,
      $16, $17::smallint, $18::smallint, $19, $20::timestamptz
    )`, [
      crmWorkspaceId, event.chatbotWorkspaceId, receiptId, event.eventId,
      event.conversationId, leadId, event.contractVersion, event.qualificationVersion,
      event.disclosureVersion, event.disclosureAcceptedAt, event.profile.intent,
      event.profile.budgetBand, event.profile.timeline, event.profile.contactPreference,
      event.profile.preferredLanguage, event.ruleVersion, event.salesReadyThreshold,
      event.score, event.stage, event.completedAt,
    ]);
    await client.query(`INSERT INTO crm.lead_activities
      (lead_id, actor_user_id, activity_type, description, metadata)
      VALUES ($1::uuid, NULL, 'lead_qualified_via_chatbot',
        'Website Chatbot qualification snapshot received', $2::jsonb)`, [
      leadId,
      JSON.stringify({
        chatbotEventId: event.eventId,
        chatbotConversationId: event.conversationId,
        chatbotWorkspaceId: event.chatbotWorkspaceId,
        qualificationVersion: event.qualificationVersion,
        ruleVersion: event.ruleVersion,
        salesReadyThreshold: event.salesReadyThreshold,
        score: event.score,
        stage: event.stage,
        completedAt: event.completedAt,
      }),
    ]);
    await client.query('COMMIT');
    begun = false;
    return {
      ok: true, duplicate: false, leadId,
      qualification: qualificationResponse({
        score: event.score, stage: event.stage, sales_ready_threshold: event.salesReadyThreshold,
      }),
    };
  } catch (error) {
    if (begun) await client.query('ROLLBACK');
    if (error.code === '23505') {
      const receipts = rowsOf(await sql.query(`SELECT event_id, conversation_id, lead_id, body_sha256
        FROM crm.chatbot_event_receipts
        WHERE workspace_id = $1::uuid AND event_type = 'lead.qualified'
          AND (event_id = $2::uuid OR conversation_id = $3::uuid)`,
      [crmWorkspaceId, event.eventId, event.conversationId]));
      if (receipts.length === 1 && receipts[0].event_id === event.eventId &&
          receipts[0].conversation_id === event.conversationId &&
          receipts[0].body_sha256 === event.bodySha256 && receipts[0].lead_id) {
        const snapshots = rowsOf(await sql.query(`SELECT score, stage, sales_ready_threshold
          FROM crm.chatbot_lead_qualifications
          WHERE workspace_id = $1::uuid AND conversation_id = $2::uuid AND event_id = $3::uuid`,
        [crmWorkspaceId, event.conversationId, event.eventId]));
        if (snapshots[0]) {
          return {
            ok: true, duplicate: true, leadId: receipts[0].lead_id,
            qualification: qualificationResponse(snapshots[0]),
          };
        }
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
  if (event.eventType === 'lead.qualified') return persistChatbotQualification(sql, crmWorkspaceId, event);
  return persistChatbotLead(sql, crmWorkspaceId, event);
}

module.exports = {
  ChatbotEventError, MAX_BODY_BYTES, STATUS_SQL, MATCH_SQL, SOURCE_SQL, LEAD_SQL,
  RECEIPT_SQL, QUALIFICATION_RECEIPT_SQL, CONTRACT_VERSION, QUALIFICATION_VERSION,
  DISCLOSURE_VERSION, SCORE_RULE_VERSION, configuredReceiver, verifySignature,
  parseSignedEvent, qualificationScore, qualificationStage, readRawBodyLimited,
  persistChatbotLead, persistChatbotQualification, receiveChatbotEvent,
};
