const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, createHash, randomUUID } = require('node:crypto');
const {
  ChatbotEventError, configuredReceiver, parseSignedEvent, receiveChatbotEvent,
  qualificationScore, qualificationStage,
} = require('../../../backend/chatbot-events');
const scoreFixtures = require('../../../contracts/chatbot-lead-score-fixtures.v1.json');

const chatbotWorkspaceId = randomUUID();
const crmWorkspaceId = randomUUID();
const environment = {
  CRM_SYNC_SECRET: 'module-15-receiver-secret'.repeat(2),
  AUREUM_CHATBOT_WORKSPACE_ID: chatbotWorkspaceId,
};

function qualificationEvent(overrides = {}) {
  const conversationId = randomUUID();
  const now = Date.now();
  const profile = {
    intent: 'residential',
    budgetBand: '10m_25m',
    timeline: 'now_3m',
    contactPreference: 'whatsapp',
    preferredLanguage: 'en',
  };
  const score = qualificationScore(profile);
  const payload = {
    chatbotWorkspaceId,
    qualificationVersion: 'aureum-lead-qualification-2026-12-03.v1',
    ruleVersion: 'aureum-lead-score-2026-12-03.v1',
    salesReadyThreshold: 75,
    score,
    stage: qualificationStage(score, 75),
    completedAt: new Date(now - 1000).toISOString(),
    disclosure: {
      version: 'aureum-lead-qualification-disclosure-2026-12-03.v1',
      acceptedAt: new Date(now - 2000).toISOString(),
    },
    profile,
  };
  return {
    contractVersion: 'aureum-platform-contract-2026-11-26.v1',
    eventId: randomUUID(),
    eventType: 'lead.qualified',
    occurredAt: new Date(now).toISOString(),
    correlationId: conversationId,
    conversationId,
    channel: 'website',
    sequence: 2,
    idempotencyKey: 'website:lead-qualified:' + conversationId,
    payload,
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

function rejected(status, code) {
  return error => error instanceof ChatbotEventError && error.status === status && error.code === code;
}

function database(options = {}) {
  const calls = [];
  const client = {
    async query(text, values = []) {
      calls.push({ text, values });
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK' || text.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (text.includes('FROM crm.chatbot_event_receipts') && text.includes("event_type = 'lead.qualified'")) {
        return { rows: options.qualificationReceipts || [] };
      }
      if (text.includes('FROM crm.chatbot_event_receipts r')) return { rows: options.registrations || [] };
      if (text.includes('FROM crm.chatbot_lead_qualifications')) return { rows: options.snapshots || [] };
      if (text.includes('INSERT INTO crm.chatbot_event_receipts')) return { rows: [{ id: options.receiptId || randomUUID() }] };
      if (text.includes('INSERT INTO crm.chatbot_lead_qualifications')) return { rows: [] };
      if (text.includes('INSERT INTO crm.lead_activities')) {
        if (options.failActivity) throw new Error('activity failed');
        return { rows: [] };
      }
      return { rows: [] };
    },
    release() { calls.push({ text: 'RELEASE', values: [] }); },
  };
  const sql = {
    pool: { async connect() { return client; } },
    async query(text, values = []) {
      calls.push({ text, values });
      if (text.includes('FROM crm.chatbot_event_receipts')) return options.raceReceipts || [];
      if (text.includes('FROM crm.chatbot_lead_qualifications')) return options.raceSnapshots || [];
      return [];
    },
  };
  return { sql, calls };
}

test('strict v2 qualification parses a PII-free snapshot and recomputes score/stage', () => {
  const input = qualificationEvent();
  const parsed = parseSignedEvent(
    signed(input).rawBody,
    signed(input).headers,
    configuredReceiver(environment, crmWorkspaceId)
  );
  assert.equal(parsed.eventType, 'lead.qualified');
  assert.equal(parsed.score, 90);
  assert.equal(parsed.stage, 'sales_ready');
  assert.equal(parsed.salesReadyThreshold, 75);
  assert.deepEqual(parsed.profile, input.payload.profile);
  assert.equal(Object.hasOwn(parsed, 'name'), false);
  assert.equal(Object.hasOwn(parsed, 'email'), false);
  assert.equal(Object.hasOwn(parsed, 'phone'), false);
});

test('shared score fixtures keep CRM scoring and threshold stages deterministic', () => {
  assert.equal(scoreFixtures.version, 'aureum-lead-score-2026-12-03.v1');
  for (const fixture of scoreFixtures.cases) {
    const score = qualificationScore(fixture.profile);
    assert.equal(score, fixture.score, fixture.name + ' score');
    assert.equal(
      qualificationStage(score, fixture.salesReadyThreshold),
      fixture.stage,
      fixture.name + ' stage'
    );
  }
});

test('qualification rejects extra/PII fields, old disclosure, timestamps, thresholds, and score mismatch', async t => {
  const invalid = [];
  {
    const input = qualificationEvent();
    input.payload.name = 'PII must not cross this contract';
    invalid.push(['extra field', input, 422, 'CHATBOT_EVENT_UNSUPPORTED']);
  }
  {
    const input = qualificationEvent();
    input.payload.disclosure.version = 'old';
    invalid.push(['old disclosure', input, 422, 'CHATBOT_EVENT_UNSUPPORTED']);
  }
  {
    const input = qualificationEvent();
    input.payload.disclosure.acceptedAt = new Date(Date.parse(input.payload.completedAt) + 1000).toISOString();
    invalid.push(['disclosure after completion', input, 422, 'CHATBOT_EVENT_UNSUPPORTED']);
  }
  {
    const input = qualificationEvent();
    input.payload.salesReadyThreshold = 59;
    invalid.push(['threshold outside policy', input, 422, 'CHATBOT_EVENT_UNSUPPORTED']);
  }
  {
    const input = qualificationEvent();
    input.payload.score -= 1;
    invalid.push(['score mismatch', input, 422, 'CHATBOT_QUALIFICATION_MISMATCH']);
  }
  for (const [name, input, status, code] of invalid) {
    await t.test(name, () => {
      const request = signed(input);
      assert.throws(
        () => parseSignedEvent(request.rawBody, request.headers, configuredReceiver(environment, crmWorkspaceId)),
        rejected(status, code)
      );
    });
  }
});

test('qualification persists receipt, immutable snapshot and activity without updating the human lead', async () => {
  const leadId = randomUUID();
  const db = database({ registrations: [{ lead_id: leadId }] });
  const result = await receiveChatbotEvent({
    ...signed(qualificationEvent()), sql: db.sql, crmWorkspaceId, environment,
  });
  assert.deepEqual(result, {
    ok: true, duplicate: false, leadId,
    qualification: { score: 90, stage: 'sales_ready', salesReadyThreshold: 75 },
  });
  assert.equal(db.calls.some(call => /UPDATE\s+crm\.leads/i.test(call.text)), false);
  assert.equal(db.calls.filter(call => call.text.includes('INSERT INTO crm.chatbot_event_receipts')).length, 1);
  assert.equal(db.calls.filter(call => call.text.includes('INSERT INTO crm.chatbot_lead_qualifications')).length, 1);
  const activity = db.calls.find(call => call.text.includes('INSERT INTO crm.lead_activities'));
  assert.ok(activity);
  assert.doesNotMatch(activity.values[1], /email|phone|name/i);
});

test('qualification is held with 425 until the matching registration receipt exists', async () => {
  const db = database({ registrations: [] });
  await assert.rejects(
    receiveChatbotEvent({ ...signed(qualificationEvent()), sql: db.sql, crmWorkspaceId, environment }),
    rejected(425, 'CHATBOT_REGISTRATION_REQUIRED')
  );
  assert.ok(db.calls.some(call => call.text === 'ROLLBACK'));
  assert.equal(db.calls.some(call => call.text.includes('INSERT INTO crm.chatbot_lead_qualifications')), false);
});

test('a qualification for a registered but deleted lead is terminal, not an endless retry', async () => {
  const db = database({ registrations: [{ lead_id: randomUUID(), deleted_at: new Date().toISOString() }] });
  await assert.rejects(
    receiveChatbotEvent({ ...signed(qualificationEvent()), sql: db.sql, crmWorkspaceId, environment }),
    rejected(410, 'CHATBOT_LEAD_UNAVAILABLE')
  );
  assert.ok(db.calls.some(call => call.text === 'ROLLBACK'));
});

test('exact qualification replay returns the stored advisory result and changed body conflicts', async () => {
  const input = qualificationEvent();
  const request = signed(input);
  const leadId = randomUUID();
  const receipt = {
    event_id: input.eventId,
    conversation_id: input.conversationId,
    lead_id: leadId,
    body_sha256: createHash('sha256').update(request.rawBody).digest('hex'),
  };
  const db = database({
    qualificationReceipts: [receipt],
    snapshots: [{ score: 90, stage: 'sales_ready', sales_ready_threshold: 75 }],
  });
  assert.deepEqual(
    await receiveChatbotEvent({ ...request, sql: db.sql, crmWorkspaceId, environment }),
    { ok: true, duplicate: true, leadId, qualification: { score: 90, stage: 'sales_ready', salesReadyThreshold: 75 } }
  );
  const changed = structuredClone(input);
  changed.payload.profile.preferredLanguage = 'ur';
  await assert.rejects(
    receiveChatbotEvent({ ...signed(changed), sql: db.sql, crmWorkspaceId, environment }),
    rejected(409, 'CHATBOT_EVENT_CONFLICT')
  );
});

test('activity failure rolls back receipt and snapshot atomically', async () => {
  const db = database({ registrations: [{ lead_id: randomUUID() }], failActivity: true });
  await assert.rejects(
    receiveChatbotEvent({ ...signed(qualificationEvent()), sql: db.sql, crmWorkspaceId, environment }),
    /activity failed/
  );
  assert.ok(db.calls.some(call => call.text === 'ROLLBACK'));
  assert.equal(db.calls.some(call => call.text === 'COMMIT'), false);
});

test('registration receipt queries are event-filtered after qualification receipts are introduced', () => {
  const source = require('node:fs').readFileSync(require.resolve('../../../backend/chatbot-events'), 'utf8');
  const registrationQueries = source.match(/event_type = 'lead\.registered'/g) || [];
  assert.ok(registrationQueries.length >= 2, 'transaction and unique-race registration queries must both be filtered');
});
