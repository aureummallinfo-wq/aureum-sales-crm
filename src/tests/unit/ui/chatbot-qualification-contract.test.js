const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('lead read model exposes only the immutable qualification snapshot', () => {
  const repository = read('backend/db/neon-repository.js');
  assert.match(repository, /FROM crm\.chatbot_lead_qualifications q/);
  assert.match(repository, /q\.workspace_id = \$1::uuid AND q\.lead_id = \$2::uuid/);
  assert.match(repository, /async function getChatbotQualification/);
  assert.match(repository, /chatbot_qualification: row\.chatbot_qualification \? valueObject\(row\.chatbot_qualification\) : null/);
  assert.match(repository, /'salesReadyThreshold', q\.sales_ready_threshold/);
  assert.match(repository, /'completedAt', q\.completed_at/);
  const listSelect = repository.slice(repository.indexOf('const leadSelect'), repository.indexOf('function addDateBounds'));
  assert.doesNotMatch(listSelect, /chatbot_lead_qualifications/, 'list/search queries must not expose the qualification profile');
});

test('lead drawer renders qualification as escaped read-only advisory data', () => {
  const source = read('frontend/features/leads/leads-module.js');
  const start = source.indexOf('const chatbotQualificationView');
  const end = source.indexOf('const metaAttributionView', start);
  assert.ok(start > 0 && end > start);
  const card = source.slice(start, end);
  assert.match(card, /data-chatbot-qualification-readonly="true"/);
  assert.match(card, /Read-only advisory/);
  assert.match(card, /CRM status, priority, ownership, source, notes and interests remain controlled/);
  assert.match(card, /detailItem\('Intent'/);
  assert.match(card, /escape\(scoreLabel\)/);
  assert.doesNotMatch(card, /<input|<select|<textarea|data-leads-action=/i);
});

test('qualification receiver never applies advisory fields to the human CRM lead', () => {
  const receiver = read('backend/chatbot-events.js');
  assert.doesNotMatch(receiver, /UPDATE\s+crm\.leads/i);
  assert.match(receiver, /CHATBOT_REGISTRATION_REQUIRED/);
  assert.match(receiver, /CHATBOT_LEAD_UNAVAILABLE/);
  assert.match(receiver, /event_type = 'lead\.registered'/);
});
