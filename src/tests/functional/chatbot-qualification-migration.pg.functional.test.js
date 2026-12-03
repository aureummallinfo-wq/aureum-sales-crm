const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHmac } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { ChatbotEventError, receiveChatbotEvent } = require('../../../backend/chatbot-events');

const migration = fs.readFileSync(
  path.resolve(__dirname, '../../../db/migrations/040_chatbot_lead_qualifications.sql'),
  'utf8'
);

const ids = {
  workspace: '10000000-0000-4000-8000-000000000001',
  otherWorkspace: '10000000-0000-4000-8000-000000000002',
  chatbotWorkspace: '20000000-0000-4000-8000-000000000001',
  lead: '30000000-0000-4000-8000-000000000001',
  receiptRegistration: '40000000-0000-4000-8000-000000000001',
  receiptQualification: '40000000-0000-4000-8000-000000000002',
  receiptRegistration2: '40000000-0000-4000-8000-000000000003',
  receiptQualification2: '40000000-0000-4000-8000-000000000004',
  conversation: '50000000-0000-4000-8000-000000000001',
  conversation2: '50000000-0000-4000-8000-000000000002',
  registrationEvent: '60000000-0000-4000-8000-000000000001',
  qualificationEvent: '60000000-0000-4000-8000-000000000002',
  registrationEvent2: '60000000-0000-4000-8000-000000000003',
  qualificationEvent2: '60000000-0000-4000-8000-000000000004',
  wrongEvent: '60000000-0000-4000-8000-000000000099',
  snapshot: '70000000-0000-4000-8000-000000000001',
};

function registrationReceipt({ id, conversationId, eventId }) {
  return `INSERT INTO crm.chatbot_event_receipts (
    id, workspace_id, chatbot_workspace_id, event_id, conversation_id, lead_id,
    body_sha256, normalized_phone, consent_version, consent_accepted_at
  ) VALUES (
    '${id}', '${ids.workspace}', '${ids.chatbotWorkspace}', '${eventId}',
    '${conversationId}', '${ids.lead}', '${'a'.repeat(64)}', '923001234567',
    'aureum-chat-consent-2026-11-26.v1', '2026-12-03T10:00:00Z'
  );`;
}

function qualificationReceipt({ id, conversationId, eventId }) {
  return `INSERT INTO crm.chatbot_event_receipts (
    id, workspace_id, chatbot_workspace_id, event_id, conversation_id, lead_id,
    body_sha256, normalized_phone, consent_version, consent_accepted_at,
    event_type, sequence, contract_version
  ) VALUES (
    '${id}', '${ids.workspace}', '${ids.chatbotWorkspace}', '${eventId}',
    '${conversationId}', '${ids.lead}', '${'b'.repeat(64)}', NULL, NULL, NULL,
    'lead.qualified', 2, 'aureum-platform-contract-2026-11-26.v1'
  );`;
}

function migratedRegistrationReceipt({ id, conversationId, eventId }) {
  return `INSERT INTO crm.chatbot_event_receipts (
    id, workspace_id, chatbot_workspace_id, event_id, conversation_id, lead_id,
    body_sha256, normalized_phone, consent_version, consent_accepted_at,
    event_type, sequence, contract_version
  ) VALUES (
    '${id}', '${ids.workspace}', '${ids.chatbotWorkspace}', '${eventId}',
    '${conversationId}', '${ids.lead}', '${'d'.repeat(64)}', '923001234567',
    'aureum-chat-consent-2026-11-26.v1', '2026-12-03T10:00:00Z',
    'lead.registered', 1, 'aureum-platform-contract-2026-11-26.v1'
  );`;
}

function snapshot({ receiptId, conversationId, eventId, score = 90, snapshotId = ids.snapshot }) {
  return `INSERT INTO crm.chatbot_lead_qualifications (
    id, workspace_id, chatbot_workspace_id, receipt_id, event_id, conversation_id, lead_id,
    event_type, sequence, contract_version, qualification_version,
    disclosure_version, disclosure_accepted_at, intent, budget_band, timeline,
    contact_preference, preferred_language, score_rule_version, sales_ready_threshold,
    score, stage, completed_at
  ) VALUES (
    '${snapshotId}', '${ids.workspace}', '${ids.chatbotWorkspace}', '${receiptId}',
    '${eventId}', '${conversationId}', '${ids.lead}', 'lead.qualified', 2,
    'aureum-platform-contract-2026-11-26.v1', 'aureum-lead-qualification-2026-12-03.v1',
    'aureum-lead-qualification-disclosure-2026-12-03.v1', '2026-12-03T10:01:00Z',
    'residential', '10m_25m', 'now_3m', 'whatsapp', 'en',
    'aureum-lead-score-2026-12-03.v1', 75, ${score}, 'sales_ready',
    '2026-12-03T10:02:00Z'
  );`;
}

function qualifiedEvent() {
  const now = Date.now();
  return {
    contractVersion: 'aureum-platform-contract-2026-11-26.v1',
    eventId: ids.qualificationEvent,
    eventType: 'lead.qualified',
    occurredAt: new Date(now).toISOString(),
    correlationId: ids.conversation,
    conversationId: ids.conversation,
    channel: 'website',
    sequence: 2,
    idempotencyKey: 'website:lead-qualified:' + ids.conversation,
    payload: {
      chatbotWorkspaceId: ids.chatbotWorkspace,
      qualificationVersion: 'aureum-lead-qualification-2026-12-03.v1',
      ruleVersion: 'aureum-lead-score-2026-12-03.v1',
      salesReadyThreshold: 75,
      score: 90,
      stage: 'sales_ready',
      completedAt: new Date(now - 1000).toISOString(),
      disclosure: {
        version: 'aureum-lead-qualification-disclosure-2026-12-03.v1',
        acceptedAt: new Date(now - 2000).toISOString(),
      },
      profile: {
        intent: 'residential', budgetBand: '10m_25m', timeline: 'now_3m',
        contactPreference: 'whatsapp', preferredLanguage: 'en',
      },
    },
  };
}

function signed(input, secret) {
  const rawBody = Buffer.from(JSON.stringify(input));
  return {
    rawBody,
    headers: {
      'x-aureum-signature': 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex'),
      'x-aureum-event-id': input.eventId,
      'idempotency-key': input.idempotencyKey,
    },
  };
}

function receiverDatabase(db) {
  const client = {
    async query(text, values = []) {
      if (text.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
        await db.exec(text);
        return { rows: [] };
      }
      return db.query(text, values);
    },
    release() {},
  };
  return {
    pool: { async connect() { return client; } },
    async query(text, values = []) { return (await db.query(text, values)).rows; },
  };
}

test('migration 040 enforces durable qualification linkage and remains safe to re-run', async t => {
  const db = new PGlite();
  t.after(async () => db.close());
  await db.exec(`
    CREATE SCHEMA crm;
    CREATE TABLE crm.workspaces (id uuid PRIMARY KEY);
    CREATE TABLE crm.leads (
      id uuid PRIMARY KEY,
      workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
      deleted_at timestamptz
    );
    CREATE TABLE crm.chatbot_event_receipts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
      chatbot_workspace_id uuid NOT NULL,
      event_id uuid NOT NULL,
      conversation_id uuid NOT NULL,
      lead_id uuid NOT NULL REFERENCES crm.leads(id) ON DELETE RESTRICT,
      body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
      normalized_phone text NOT NULL,
      consent_version text NOT NULL,
      consent_accepted_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (workspace_id, event_id),
      UNIQUE (workspace_id, conversation_id)
    );
    CREATE TABLE crm.lead_activities (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      lead_id uuid NOT NULL REFERENCES crm.leads(id),
      actor_user_id uuid,
      activity_type text NOT NULL,
      description text NOT NULL,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO crm.workspaces (id) VALUES ('${ids.workspace}'), ('${ids.otherWorkspace}');
    INSERT INTO crm.leads (id, workspace_id) VALUES ('${ids.lead}', '${ids.workspace}');
    ${registrationReceipt({
      id: ids.receiptRegistration,
      conversationId: ids.conversation,
      eventId: ids.registrationEvent,
    })}
  `);

  await db.exec(migration);
  const backfill = await db.query(`SELECT event_type, sequence, contract_version
    FROM crm.chatbot_event_receipts WHERE id = $1`, [ids.receiptRegistration]);
  assert.deepEqual(backfill.rows[0], {
    event_type: 'lead.registered',
    sequence: 1,
    contract_version: 'aureum-platform-contract-2026-11-26.v1',
  });

  const secret = 'module-15-pglite-secret'.repeat(2);
  const environment = { CRM_SYNC_SECRET: secret, AUREUM_CHATBOT_WORKSPACE_ID: ids.chatbotWorkspace };
  const sql = receiverDatabase(db);
  const input = qualifiedEvent();
  const request = signed(input, secret);
  const received = await receiveChatbotEvent({
    ...request, sql, crmWorkspaceId: ids.workspace, environment,
  });
  assert.deepEqual(received, {
    ok: true,
    duplicate: false,
    leadId: ids.lead,
    qualification: { score: 90, stage: 'sales_ready', salesReadyThreshold: 75 },
  });
  const replay = await receiveChatbotEvent({
    ...request, sql, crmWorkspaceId: ids.workspace, environment,
  });
  assert.equal(replay.duplicate, true);
  const changed = structuredClone(input);
  changed.payload.profile.preferredLanguage = 'ur';
  await assert.rejects(
    receiveChatbotEvent({
      ...signed(changed, secret), sql, crmWorkspaceId: ids.workspace, environment,
    }),
    error => error instanceof ChatbotEventError && error.status === 409 && error.code === 'CHATBOT_EVENT_CONFLICT'
  );
  const stored = await db.query(`SELECT score, stage, sales_ready_threshold
    FROM crm.chatbot_lead_qualifications WHERE conversation_id = $1`, [ids.conversation]);
  assert.deepEqual(stored.rows[0], { score: 90, stage: 'sales_ready', sales_ready_threshold: 75 });
  const activity = await db.query(`SELECT metadata FROM crm.lead_activities
    WHERE lead_id = $1 AND activity_type = 'lead_qualified_via_chatbot'`, [ids.lead]);
  assert.equal(Object.hasOwn(activity.rows[0].metadata, 'profile'), false);
  assert.equal(Object.hasOwn(activity.rows[0].metadata, 'disclosure'), false);

  await assert.rejects(
    db.exec(`UPDATE crm.chatbot_event_receipts SET body_sha256 = '${'c'.repeat(64)}'
      WHERE event_id = '${ids.qualificationEvent}'`),
    /receipts are immutable/
  );
  await assert.rejects(
    db.exec(`DELETE FROM crm.chatbot_lead_qualifications WHERE conversation_id = '${ids.conversation}'`),
    /snapshots are immutable/
  );

  await db.exec(migratedRegistrationReceipt({
    id: ids.receiptRegistration2,
    conversationId: ids.conversation2,
    eventId: ids.registrationEvent2,
  }));
  await db.exec(qualificationReceipt({
    id: ids.receiptQualification2,
    conversationId: ids.conversation2,
    eventId: ids.qualificationEvent2,
  }));
  await assert.rejects(
    db.exec(snapshot({
      receiptId: ids.receiptQualification2,
      conversationId: ids.conversation2,
      eventId: ids.wrongEvent,
      snapshotId: '70000000-0000-4000-8000-000000000002',
    })),
    /foreign key constraint/
  );
  await assert.rejects(
    db.exec(snapshot({
      receiptId: ids.receiptQualification2,
      conversationId: ids.conversation2,
      eventId: ids.qualificationEvent2,
      score: 89,
      snapshotId: '70000000-0000-4000-8000-000000000003',
    })),
    /score_policy_check/
  );

  await db.exec(migration);
  const afterRerun = await db.query('SELECT count(*)::int AS count FROM crm.chatbot_lead_qualifications');
  assert.equal(afterRerun.rows[0].count, 1);
});
