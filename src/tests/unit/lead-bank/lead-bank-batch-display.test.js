const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('batch list hides row counts while retaining status and publish actions', () => {
  const module = read('frontend/features/lead-bank/lead-bank-module.js');
  const batch = module.slice(module.indexOf('function renderBatch('), module.indexOf('function renderAdminPanel('));
  assert.match(batch, /batch.source_name/);
  assert.match(batch, /batch.status/);
  assert.match(batch, /data-lead-bank-publish/);
  assert.doesNotMatch(batch, /total_rows|ready_rows|review_rows|rejected_rows/);
});

test('updated Lead Bank assets use a new cache version', () => {
  const index = read('frontend/index.html');
  assert.match(index, /lead-bank-module\.js\?v=20261230-jaecoo-source-1/);
  assert.match(index, /lead-bank\.css\?v=20261228-source-tags-1/);
  assert.match(index, /leads-module\.js\?v=[^"]*lead-origin=20261225-1/);
  assert.match(index, /leads-module\.js\?v=[^"]*new-lead-copy-cleanup=20261230-1/);
});

test('new lead indicators remain source-neutral without the redundant explanatory panel', () => {
  const leads = read('frontend/features/leads/leads-module.js');
  assert.doesNotMatch(leads, /New Meta lead — Needs Action/);
  assert.match(leads, /New [\u2014-] No Activity/);
  assert.doesNotMatch(leads, /needs-action-panel|New lead [\u2014-] Needs Action|This stays highlighted until the assigned salesperson/);
});
