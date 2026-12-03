const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  CONTRACT_VERSION, QUALIFICATION_VERSION, DISCLOSURE_VERSION, SCORE_RULE_VERSION,
  qualificationScore, qualificationStage,
} = require('../backend/chatbot-events');
const fixtures = require('../contracts/chatbot-lead-score-fixtures.v1.json');

const migration = fs.readFileSync(
  path.resolve(__dirname, '../db/migrations/040_chatbot_lead_qualifications.sql'),
  'utf8'
);

for (const constant of [CONTRACT_VERSION, QUALIFICATION_VERSION, DISCLOSURE_VERSION, SCORE_RULE_VERSION]) {
  assert.ok(migration.includes(constant), `migration 040 is missing ${constant}`);
}
assert.equal(fixtures.version, SCORE_RULE_VERSION);
for (const fixture of fixtures.cases) {
  const score = qualificationScore(fixture.profile);
  assert.equal(score, fixture.score, `${fixture.name}: score drift`);
  assert.equal(
    qualificationStage(score, fixture.salesReadyThreshold),
    fixture.stage,
    `${fixture.name}: stage drift`
  );
}
assert.match(migration, /trg_chatbot_event_receipts_immutable/);
assert.match(migration, /trg_chatbot_qualifications_immutable/);
assert.match(migration, /uq_chatbot_event_receipts_snapshot_link/);
assert.match(migration, /chatbot_qualifications_receipt_link_fkey/);
process.stdout.write('Chatbot qualification contract gate passed.\n');
