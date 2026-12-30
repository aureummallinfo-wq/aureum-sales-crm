const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const section = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Expected source section ${start} through ${end}`);
  return source.slice(from, to);
};

test('assigned Meta leads stay prominent until the assigned advisor records work', () => {
  const repository = read('backend/db/neon-repository.js');
  const leads = read('frontend/features/leads/leads-module.js');
  const styles = read('frontend/aureum-design-system.css');

  // Meta attribution now flows through the common immutable assignment-epoch
  // writer for both newly imported leads and existing leads assigned by intake.
  const epoch = section(repository, 'async function insertAssignmentEpoch(', 'async function moveLeadAssignment(');
  const transfer = section(repository, 'async function moveLeadAssignment(', 'async function repositoryTransaction(');
  const creation = section(repository, 'async function createLead(', 'function closureRequested(');
  const intake = section(repository, 'async function assignExistingMetaLead(', 'async function promoteMetaLeadStaging(');
  assert.match(epoch, /INSERT INTO crm\.lead_assignment_history[\s\S]*requires_action,assignment_source,created_at[\s\S]*Boolean\(agentId\),source\]/);
  assert.match(epoch, /lead_assignment_epoch_started[\s\S]*assignment_history_id:\s*history\[0\]\.id[\s\S]*requires_action:\s*Boolean\(agentId\)/);
  assert.match(creation, /if\s*\(agentId\)\s*await insertAssignmentEpoch\(tx,workspace,\{[\s\S]*?source:String\(lead\.external_source\s*\|\|\s*''\)\.toLowerCase\(\)==='meta'\s*\?\s*'meta_intake'\s*:\s*'manual'\}\)/);
  assert.match(intake, /moveLeadAssignment\(workspace,\{[\s\S]*?source:'meta_intake'\}\)/);
  assert.match(transfer, /insertAssignmentEpoch\(tx,workspace,\{[\s\S]*?eventType,source,reason\}\)/);

  // Verified work is bound to the authenticated current owner and the exact
  // latest assignment row under lock, not an older epoch or a generic note.
  const lock = section(repository, 'async function lockCurrentAssignment(', 'async function acknowledgeCurrentAssignment(');
  const response = section(repository, 'async function recordAssignmentResponse(', 'async function markLegacyTaskLifecycle(');
  const legacy = section(repository, 'async function markLegacyTaskLifecycle(', 'async function insertAudit(');
  assert.match(lock, /SELECT assigned_agent_id FROM crm\.leads[\s\S]*workspace_id=\$1 AND id=\$2 AND deleted_at IS NULL FOR UPDATE/);
  assert.match(lock, /if\s*\(!owner\s*\|\|\s*!actorId\s*\|\|\s*String\(owner\.assigned_agent_id\s*\|\|\s*''\)\s*!==\s*String\(actorId\)\)\s*return null/);
  assert.match(lock, /FROM crm\.lead_assignment_history WHERE lead_id=\$1 ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE/);
  assert.match(lock, /return latest && String\(latest\.to_agent_id\s*\|\|\s*''\)\s*===\s*String\(actorId\)\s*\?\s*latest\s*:\s*null/);
  assert.match(response, /!classifyQualifyingResponse\([\s\S]*?\)\) return false/);
  assert.match(response, /const assignment = await lockCurrentAssignment\(tx,workspace,leadId,actorId\)/);
  assert.match(response, /lead_assignment_response_recorded[\s\S]*WHERE id=\$1 AND to_agent_id=\$2 AND requires_action=true AND first_action_at IS NULL RETURNING id[\s\S]*\[assignment\.id,actorId,activity\.created_at\]/);
  assert.match(repository, /if\s*\(relationshipLeadId && responseActivity\)\s*await recordAssignmentResponse\(tx,workspace,relationshipLeadId,actorId,responseActivity,recent,/);
  assert.match(legacy, /classification:'legacy_lifecycle_only'/);
  assert.doesNotMatch(legacy, /lead_assignment_response_recorded/, 'Legacy status evidence must not count as a verified response');

  // Current latest owner, required action and missing first action define the
  // needs-action filter, row highlight and priority. The physical latest-row
  // projection and owner comparison survive the refactor.
  assert.match(repository, /'needs-action':\s*'assignment\.requires_action = true AND assignment\.first_action_at IS NULL AND l\.assigned_agent_id IS NOT NULL AND assignment\.to_agent_id IS NOT DISTINCT FROM l\.assigned_agent_id'/);
  assert.match(repository, /CASE WHEN assignment\.requires_action = true AND assignment\.first_action_at IS NULL AND l\.assigned_agent_id IS NOT NULL AND assignment\.to_agent_id IS NOT DISTINCT FROM l\.assigned_agent_id THEN 0 ELSE 1 END/);
  assert.match(repository, /\(assignment\.to_agent_id IS NOT DISTINCT FROM l\.assigned_agent_id\) AS assignment_matches_owner/);
  assert.match(repository, /const needsAction = Boolean\(row\.assignment_requires_action\) && !row\.assignment_first_action_at && Boolean\(assignedAgentId\) && Boolean\(row\.assignment_matches_owner\)/);
  // Functional coverage checks the actual needs-action selection, its union
  // with Assigned, and removal after first action in the relational API.
  assert.match(leads, /\['needs-action',\s*'Needs action'\]/);
  assert.match(leads, /New — No Activity/);
  assert.match(leads, /Reassigned — Needs Action/);
  assert.match(leads, /class="lead-needs-action-badge"/);
  assert.match(styles, /tr\[data-lead-module-row\]\.needs-action/);
  assert.match(styles, /\.needs-action \.person-name/);
});
