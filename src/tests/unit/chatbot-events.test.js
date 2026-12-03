const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, createHash, randomUUID } = require('node:crypto');
const { PassThrough } = require('node:stream');
const {
  ChatbotEventError, MAX_BODY_BYTES, configuredReceiver, verifySignature,
  parseSignedEvent, readRawBodyLimited, receiveChatbotEvent,
} = require('../../../backend/chatbot-events');

const workspaceId = randomUUID();
const crmWorkspaceId = randomUUID();
const environment = { CRM_SYNC_SECRET: 'a'.repeat(40), AUREUM_CHATBOT_WORKSPACE_ID: workspaceId };

function event(overrides = {}) {
  const conversationId = randomUUID();
  const eventId = randomUUID();
  return {
    contractVersion: 'aureum-platform-contract-2026-11-26.v1',
    eventId,
    eventType: 'lead.registered',
    occurredAt: new Date().toISOString(),
    correlationId: conversationId,
    conversationId,
    channel: 'website',
    sequence: 1,
    idempotencyKey: 'website:lead:' + conversationId,
    payload: {
      chatbotWorkspaceId: workspaceId,
      registrationSource: 'website_widget',
      leadState: 'new',
      assignmentState: 'unassigned',
      registration: {
        name: 'Amina Khan',
        phone: '+923001234567',
        email: 'amina@example.com',
        interest: 'residential',
        consent: { accepted: true, version: 'aureum-chat-consent-2026-11-26.v1', acceptedAt: new Date().toISOString() },
      },
    },
    ...overrides,
  };
}
function signed(input) {
  const rawBody = Buffer.from(JSON.stringify(input));
  return {
    rawBody,
    headers: {
      'x-aureum-signature': 'sha256=' + createHmac('sha256', environment.CRM_SYNC_SECRET).update(rawBody).digest('hex'),
      'x-aureum-event-id': input.eventId,
      'idempotency-key': input.idempotencyKey,
    },
  };
}
function isError(status, code) {
  return (error) => error instanceof ChatbotEventError && error.status === status && error.code === code;
}

test('HMAC checks exact raw bytes and rejects malformed signatures', () => {
  const input = signed(event());
  assert.equal(verifySignature(input.rawBody, input.headers['x-aureum-signature'], environment.CRM_SYNC_SECRET), true);
  assert.equal(verifySignature(Buffer.from(input.rawBody.toString() + ' '), input.headers['x-aureum-signature'], environment.CRM_SYNC_SECRET), false);
  assert.equal(verifySignature(input.rawBody, 'sha256=not-hex', environment.CRM_SYNC_SECRET), false);
});

test('signed lead maps only the configured chatbot workspace', () => {
  const input = signed(event());
  const parsed = parseSignedEvent(input.rawBody, input.headers, configuredReceiver(environment, crmWorkspaceId));
  assert.equal(parsed.chatbotWorkspaceId, workspaceId);
  assert.equal(parsed.phone, '+923001234567');
  assert.equal(parsed.email, 'amina@example.com');

  const wrongWorkspace = signed(event({ payload: { ...event().payload, chatbotWorkspaceId: randomUUID() } }));
  assert.throws(() => parseSignedEvent(wrongWorkspace.rawBody, wrongWorkspace.headers, configuredReceiver(environment, crmWorkspaceId)), isError(403, 'CHATBOT_WORKSPACE_NOT_ALLOWED'));
});

test('receiver rejects missing consent, forged headers, unsupported event, and invalid Pakistani phone', async () => {
  const base = event();
  const cases = [
    signed({ ...base, payload: { ...base.payload, registration: { ...base.payload.registration, consent: { ...base.payload.registration.consent, accepted: false } } } }),
    signed({ ...base, eventType: 'message.received' }),
    signed({ ...base, payload: { ...base.payload, registration: { ...base.payload.registration, phone: '+15551234567' } } }),
  ];
  for (const item of cases) {
    await assert.rejects(receiveChatbotEvent({ ...item, sql: { query: async () => { throw Error('must not query'); } }, crmWorkspaceId, environment }), isError(422, 'CHATBOT_EVENT_UNSUPPORTED'));
  }
  const item = signed(base);
  item.headers['x-aureum-event-id'] = randomUUID();
  await assert.rejects(receiveChatbotEvent({ ...item, sql: { query: async () => { throw Error('must not query'); } }, crmWorkspaceId, environment }), isError(422, 'CHATBOT_EVENT_UNSUPPORTED'));
  item.headers['x-aureum-signature'] = 'sha256=' + '0'.repeat(64);
  await assert.rejects(receiveChatbotEvent({ ...item, sql: { query: async () => { throw Error('must not query'); } }, crmWorkspaceId, environment }), isError(401, 'CHATBOT_SIGNATURE_INVALID'));
});

function database({ matches = [], receipt = [], failActivity = false } = {}) {
  const calls = [];
  const insertedId = randomUUID();
  const client = {
    query: async (text, values = []) => {
      calls.push({ text, values });
      if (text.includes('FROM crm.chatbot_event_receipts')) return { rows: receipt };
      if (text.includes('FROM crm.leads')) return { rows: matches };
      if (text.includes('FROM crm.lead_statuses')) return { rows: [{ id: randomUUID() }] };
      if (text.includes('INSERT INTO crm.lead_sources')) return { rows: [{ id: randomUUID() }] };
      if (text.includes('INSERT INTO crm.leads')) return { rows: [{ id: insertedId }] };
      if (text.includes('INSERT INTO crm.lead_activities') && failActivity) throw new Error('database failure');
      return { rows: [] };
    },
    release: () => { calls.push({ text: 'RELEASE' }); },
  };
  return { calls, insertedId, sql: { pool: { connect: async () => client }, query: async () => receipt } };
}

test('new widget enquiry commits an unassigned New lead with Website Chatbot source and consent', async () => {
  const input = signed(event());
  const db = database();
  const result = await receiveChatbotEvent({ ...input, sql: db.sql, crmWorkspaceId, environment });
  assert.deepEqual(result, { ok: true, duplicate: false, leadId: db.insertedId });
  assert.equal(db.calls[0].text, 'BEGIN');
  assert.equal(db.calls.at(-2).text, 'COMMIT');
  const match = db.calls.find(c => c.text.includes('FROM crm.leads'));
  assert.equal(match.values[0], crmWorkspaceId);
  assert.equal(match.values[1], '923001234567');
  assert.match(match.text, /crm\.normalize_phone_for_match\(phone\)/);
  const source = db.calls.find(c => c.text.includes('INSERT INTO crm.lead_sources'));
  assert.match(source.text, /Website Chatbot/);
  const insert = db.calls.find(c => c.text.includes('INSERT INTO crm.leads'));
  assert.match(insert.text, /'Medium', NULL, NULL, NULL, 'chatbot'/);
  assert.equal(insert.values[1], 'Amina Khan');
  assert.equal(insert.values[2], '+923001234567');
  assert.equal(insert.values[4], 'Residential Unit');
  assert.equal(insert.values[7], JSON.parse(input.rawBody).conversationId);
  assert.equal(JSON.parse(insert.values[10]).consent.accepted, true);
  const receipt = db.calls.find(c => c.text.includes('INSERT INTO crm.chatbot_event_receipts'));
  assert.equal(receipt.values[0], crmWorkspaceId);
  assert.equal(receipt.values[1], workspaceId);
  assert.equal(receipt.values[5], createHash('sha256').update(input.rawBody).digest('hex'));
  assert.equal(receipt.values[6], '923001234567');
  assert.ok(db.calls.find(c => c.text.includes('INSERT INTO crm.lead_activities')));
});

test('safe phone and identity match links existing lead without editing assignment or notes', async () => {
  const existingId = randomUUID();
  const db = database({ matches: [{ id: existingId }] });
  const result = await receiveChatbotEvent({ ...signed(event()), sql: db.sql, crmWorkspaceId, environment });
  assert.equal(result.leadId, existingId);
  assert.equal(db.calls.some(c => c.text.includes('INSERT INTO crm.leads')), false);
  assert.equal(db.calls.some(c => c.text.includes('UPDATE crm.leads')), false);
  assert.equal(db.calls.some(c => c.text.includes('INSERT INTO crm.lead_sources')), false);
  assert.equal(db.calls.find(c => c.text.includes('INSERT INTO crm.lead_activities')).values[1], 'lead_registered_via_chatbot');
});

test('event replay returns the persisted receipt without creating a lead or activity', async () => {
  const input = event();
  const existingId = randomUUID();
  const original = signed(input);
  const db = database({ receipt: [{
    event_id: input.eventId, conversation_id: input.conversationId, lead_id: existingId,
    body_sha256: createHash('sha256').update(original.rawBody).digest('hex'),
  }] });
  const result = await receiveChatbotEvent({ ...original, sql: db.sql, crmWorkspaceId, environment });
  assert.deepEqual(result, { ok: true, duplicate: true, leadId: existingId });
  assert.equal(db.calls.some(c => c.text.includes('INSERT INTO crm.leads')), false);
  assert.equal(db.calls.some(c => c.text.includes('INSERT INTO crm.lead_activities')), false);
});

test('same IDs with a changed signed registration cannot acknowledge an old receipt', async () => {
  const input = event();
  const original = signed(input);
  const db = database({ receipt: [{
    event_id: input.eventId, conversation_id: input.conversationId, lead_id: randomUUID(),
    body_sha256: createHash('sha256').update(original.rawBody).digest('hex'),
  }] });
  const changed = signed({
    ...input,
    payload: { ...input.payload, registration: { ...input.payload.registration, name: 'Different Person' } },
  });
  await assert.rejects(receiveChatbotEvent({ ...changed, sql: db.sql, crmWorkspaceId, environment }),
    isError(409, 'CHATBOT_EVENT_CONFLICT'));
  assert.equal(db.calls.some(c => c.text === 'ROLLBACK'), true);
  assert.equal(db.calls.some(c => c.text.includes('INSERT INTO crm.leads')), false);
});

test('ambiguous phone/identity match refuses to create a duplicate', async () => {
  const db = database({ matches: [{ id: randomUUID() }, { id: randomUUID() }] });
  await assert.rejects(receiveChatbotEvent({ ...signed(event()), sql: db.sql, crmWorkspaceId, environment }),
    isError(409, 'CHATBOT_PHONE_AMBIGUOUS'));
  assert.equal(db.calls.some(c => c.text === 'ROLLBACK'), true);
  assert.equal(db.calls.some(c => c.text.includes('INSERT INTO crm.leads')), false);
});

test('activity failure rolls back receipt and lead before any acknowledgement', async () => {
  const db = database({ failActivity: true });
  await assert.rejects(receiveChatbotEvent({ ...signed(event()), sql: db.sql, crmWorkspaceId, environment }));
  assert.equal(db.calls.some(c => c.text === 'ROLLBACK'), true);
  assert.equal(db.calls.some(c => c.text === 'COMMIT'), false);
});

test('receiver fails closed when secret, workspace mapping, or transactional database is missing', async () => {
  const input = signed(event());
  await assert.rejects(receiveChatbotEvent({ ...input, sql: database().sql, crmWorkspaceId, environment: {} }), isError(503, 'CHATBOT_RECEIVER_UNAVAILABLE'));
  await assert.rejects(receiveChatbotEvent({ ...input, sql: null, crmWorkspaceId, environment }), isError(503, 'CHATBOT_RECEIVER_UNAVAILABLE'));
});

test('raw request reader enforces JSON and byte limit before processing', async () => {
  const wrongType = new PassThrough();
  wrongType.headers = { 'content-type': 'text/plain' };
  await assert.rejects(readRawBodyLimited(wrongType), isError(415, 'CHATBOT_CONTENT_TYPE_INVALID'));

  const tooLarge = new PassThrough();
  tooLarge.headers = { 'content-type': 'application/json', 'content-length': String(MAX_BODY_BYTES + 1) };
  await assert.rejects(readRawBodyLimited(tooLarge), isError(413, 'CHATBOT_PAYLOAD_TOO_LARGE'));

  const req = new PassThrough();
  req.headers = { 'content-type': 'application/json; charset=utf-8' };
  const pending = readRawBodyLimited(req);
  req.end(Buffer.from('{"ok":true}'));
  assert.equal((await pending).toString(), '{"ok":true}');
});
