const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('CRM exposes a stable Meta versus manual lead origin contract', () => {
  const repository = read('backend/db/neon-repository.js');
  const origin = read('backend/lead-origin.js');
  const api = read('backend/db/relational-api.js');
  const shell = read('frontend/app-shell.js');
  const leads = read('frontend/features/leads/leads-module.js');
  const css = read('frontend/aureum-design-system.css');
  const index = read('frontend/index.html');

  assert.match(origin, /lead_origin_label: 'Meta Lead Ads'/);
  assert.match(origin, /lead_origin_label: 'Manual \/ CRM'/);
  assert.match(origin, /lead_origin_label: 'Lead Bank'/);
  assert.match(repository, /if \(origin === 'meta'\)/);
  assert.match(repository, /if \(origin === 'manual'\)/);
  assert.match(api, /origin: url\.searchParams\.get\('origin'\)/);
  assert.match(shell, /if \(filters\.origin\) query\.set\('origin', filters\.origin\)/);
  assert.match(leads, /data-leads-origin/);
  assert.match(leads, /Meta Lead Ads/);
  assert.match(leads, /lead-origin-badge/);
  // Goal 3 uses the actual lifecycle vocabulary in a primary selector. New
  // remains a status; first-action work is a separate assignment filter.
  assert.match(leads, /data-leads-status aria-label="Filter by lifecycle status"/);
  assert.match(leads, /data-leads-assignment aria-label="Filter by lead assignment"/);
  assert.match(css, /\.lead-origin-meta/);
  assert.match(index, /aureum-design-system\.css\?v=20261209-report-figma-complete/);
  assert.match(leads, /item\('Source channel'/);
  assert.match(leads, /item\('Campaign ID'/);
  assert.match(leads, /item\('Ad set ID'/);
  assert.match(leads, /item\('Meta Lead ID'/);
  assert.match(leads, /formatLeadAttributionDate/);
  assert.match(index, /features\/leads\/leads-module\.js\?v=20261207-lead-attribution-main-fields/);
  assert.match(index, /features\/customers\/customers-module\.js\?v=20261214-client-navigation/);
});
