const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Lead Bank UI is search-first, masked, and self-claim oriented', () => {
  const module = read('frontend/features/lead-bank/lead-bank-module.js');
  assert.match(module, /Search before you claim/);
  assert.match(module, /intentionally not a browseable directory/);
  assert.match(module, /maskedPhone/);
  assert.match(module, /Assign to me/);
  assert.match(module, /Already in CRM/);
  assert.match(module, /confirm_shared_phone/);
  assert.match(module, /navigate\('my-leads'\)/);
  assert.doesNotMatch(module, /raw_number/);
});

test('Lead Bank Super Admin import requires preview before staging and publishes batches explicitly', () => {
  const module = read('frontend/features/lead-bank/lead-bank-module.js');
  assert.match(module, /\/api\/lead-bank\/import\/preview/);
  assert.match(module, /\/api\/lead-bank\/import\/commit/);
  assert.match(module, /import-batches\/\$\{encodeURIComponent\(publish\.dataset\.leadBankPublish\)\}\/publish/);
  assert.match(module, /Staging does not create active CRM Leads/);
});

test('Lead Bank screen has responsive sticky claim actions', () => {
  const css = read('frontend/features/lead-bank/lead-bank.css');
  assert.match(css, /\.lead-bank-claim-zone/);
  assert.match(css, /position:\s*sticky/);
  assert.match(css, /safe-area-inset-bottom/);
});

test('Lead Bank is wired into Sales navigation and the /lead-bank route', () => {
  const shell = read('frontend/app-shell.js');
  const index = read('frontend/index.html');
  assert.match(shell, /'lead-bank': \['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT', 'PROJECT_MANAGER'\]/);
  assert.match(shell, /'lead-bank': '\/lead-bank'/);
  assert.match(shell, /\['lead-bank', 'Lead Bank', 'leads'\]/);
  assert.match(shell, /case 'lead-bank': return window\.renderLeadBank/);
  assert.match(shell, /if \(screen === 'lead-bank'\) window\.loadLeadBank/);
  assert.match(index, /features\/lead-bank\/lead-bank\.css/);
  assert.match(index, /features\/lead-bank\/lead-bank-module\.js/);
});


test('claimed Lead Bank records are part of the canonical Lead source vocabulary', () => {
  const sources = read('frontend/features/leads/constants/lead-sources.js');
  assert.match(sources, /'Lead Bank'/);
});


test('Lead Bank reloads after final navigation, initial boot, and browser history changes', () => {
  const runtime = read('frontend/app-runtime.js');
  const shell = read('frontend/app-shell.js');
  assert.match(runtime, /function navigate\(screen\)[\s\S]*?if \(screen === 'lead-bank'\) window\.loadLeadBank\?\.\(\);/);
  assert.match(runtime, /async function initializePortal\(\)[\s\S]*?if \(state\.authUser && state\.screen === 'lead-bank'\) window\.loadLeadBank\?\.\(\);/);
  assert.match(shell, /window\.addEventListener\('popstate',[\s\S]*?if \(state\.screen === 'lead-bank'\) window\.loadLeadBank\?\.\(\);/);
});

test('Lead Bank hero keeps inverse heading contrast in the light workspace', () => {
  const css = read('frontend/features/lead-bank/lead-bank.css');
  assert.match(css, /html\[data-theme\] \.app-shell \.lead-bank-search-copy h2 \{ color: #fff8eb; \}/);
});


test('Super Admin can allocate an exact Lead Bank count to a selected active agent', () => {
  const module = read('frontend/features/lead-bank/lead-bank-module.js');
  const api = read('backend/db/relational-api.js');
  const migration = read('db/migrations/058_lead_bank_assignment_pipeline.sql');
  assert.match(module, /Lead Bank pipeline/);
  assert.match(module, /Assign a lead count to one agent/);
  assert.match(module, /data-lead-bank-assign-count/);
  assert.match(module, /\/api\/lead-bank\/assign-count/);
  assert.match(module, /name="target_agent_id"/);
  assert.match(module, /name="count"/);
  assert.match(api, /pathname === '\/api\/lead-bank\/assign-count'/);
  assert.match(migration, /assign_lead_bank_count/);
  assert.match(migration, /LEAD_BANK_INSUFFICIENT_SAFE_INVENTORY/);
  assert.match(migration, /lead_bank_admin_assignment/);
});

test('Lead Bank allocation panel has responsive controls and safety messaging', () => {
  const css = read('frontend/features/lead-bank/lead-bank.css');
  assert.match(css, /\.lead-bank-assignment-panel/);
  assert.match(css, /\.lead-bank-assignment-form/);
  assert.match(css, /\.lead-bank-assignment-panel/);
  assert.match(css, /grid-template-columns: 1fr/);
});
