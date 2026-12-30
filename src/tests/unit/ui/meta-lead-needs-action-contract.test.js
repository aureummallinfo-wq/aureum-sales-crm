const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('assigned Meta leads stay prominent until the assigned advisor records work', () => {
  const repository = read('backend/db/neon-repository.js');
  const leads = read('frontend/features/leads/leads-module.js');
  const styles = read('frontend/aureum-design-system.css');

  assert.match(repository, /assignment_source.*meta_intake/);
  assert.match(repository, /requires_action = true/);
  assert.match(repository, /h\.to_agent_id = \$2[\s\S]*l\.assigned_agent_id = \$2/);
  // Functional coverage checks the actual needs-action selection, its union
  // with Assigned, and removal after first action in the relational API.
  assert.match(leads, /\['needs-action',\s*'Needs action'\]/);
  assert.match(leads, /New — No Activity/);
  assert.match(leads, /Reassigned — Needs Action/);
  assert.match(leads, /class="lead-needs-action-badge"/);
  assert.match(styles, /tr\[data-lead-module-row\]\.needs-action/);
  assert.match(styles, /\.needs-action \.person-name/);
});
