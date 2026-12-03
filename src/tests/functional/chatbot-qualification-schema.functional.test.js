const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migration = fs.readFileSync(
  path.resolve(__dirname, '../../../db/migrations/040_chatbot_lead_qualifications.sql'),
  'utf8'
);

test('migration 040 preserves registration receipts and introduces event-scoped uniqueness', () => {
  assert.match(migration, /UPDATE crm\.chatbot_event_receipts[\s\S]*event_type = 'lead\.registered'[\s\S]*sequence = 1/);
  assert.match(migration, /DROP CONSTRAINT IF EXISTS chatbot_event_receipts_workspace_id_conversation_id_key/);
  assert.match(migration, /UNIQUE \(workspace_id, conversation_id, event_type\)/);
  assert.match(migration, /UNIQUE \(workspace_id, conversation_id, sequence\)/);
  assert.match(migration, /event_type = 'lead\.qualified' AND sequence = 2/);
});

test('migration 040 enforces workspace-safe linkage and immutable snapshots/receipts', () => {
  assert.match(migration, /FOREIGN KEY \(lead_id, workspace_id\)[\s\S]*REFERENCES crm\.leads \(id, workspace_id\)/);
  assert.match(migration, /FOREIGN KEY \([\s\S]*receipt_id, workspace_id, conversation_id, event_id, lead_id, event_type, sequence[\s\S]*\) REFERENCES crm\.chatbot_event_receipts/);
  assert.match(migration, /event_type text NOT NULL CHECK \(event_type = 'lead\.qualified'\)/);
  assert.match(migration, /sequence smallint NOT NULL CHECK \(sequence = 2\)/);
  assert.match(migration, /trg_chatbot_event_receipts_immutable/);
  assert.match(migration, /trg_chatbot_qualifications_immutable/);
  assert.match(migration, /BEFORE UPDATE OR DELETE OR TRUNCATE/);
});

test('migration 040 independently constrains score and threshold-derived stage', () => {
  assert.match(migration, /chatbot_qualifications_score_policy_check/);
  assert.match(migration, /chatbot_qualifications_stage_policy_check/);
  assert.match(migration, /sales_ready_threshold BETWEEN 60 AND 90/);
  assert.match(migration, /score >= sales_ready_threshold AND stage = 'sales_ready'/);
});
