const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('Meta Intake supports selecting pending leads and sending them to All Leads with an agent', () => {
  const runtime = read('frontend/meta-intake-runtime.js');
  const api = read('backend/db/relational-api.js');
  const repository = read('backend/db/neon-repository.js');

  assert.match(runtime, /const canBulkSelect = item => Boolean\(item && !item\.crm_lead_id/);
  assert.match(runtime, /data-meta-bulk-agent/);
  assert.match(runtime, /Send to All Leads/);
  assert.match(runtime, /bulk_approve: true/);
  assert.match(runtime, /assigned_agent_id: assignedAgentId/);
  assert.match(runtime, /Duplicate Lead/);
  assert.match(runtime, /Possible Duplicate/);
  assert.match(runtime, /Phone Too Long/);
  assert.match(runtime, /data-meta-intake-quality/);
  assert.match(runtime, /data-meta-duplicate-decision/);
  assert.match(api, /promoteMetaLeadStaging\(workspaceId, sendStaging\[1\], user, \{/);
  assert.match(api, /quality: url\.searchParams\.get\('quality'\)/);
  assert.match(repository, /async function resolveMetaPromotionAssignment/);
  assert.match(repository, /async function refreshMetaLeadQuality/);
  assert.match(repository, /Review the duplicate warning before sending/);
  assert.match(repository, /review_status='Reviewed',outcome=\$1/);
  assert.match(repository, /assigned_agent_id: assignment\?\.agentIdentifier/);
});
