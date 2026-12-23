const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../../..');
const html = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
const assets = [...html.matchAll(/<(?:script\b[^>]*?src|link\b[^>]*?href)="([^"\s]+)"[^>]*>/g)]
  .filter(match => match[1].startsWith('/') && /\.(?:css|js)(?:\?|$)/.test(match[1]))
  .map(match => new URL(match[1], 'http://localhost'));

test('one design-system CSS, and every local JS/CSS asset is unique, present and versioned', () => {
  const paths = assets.map(asset => asset.pathname);
  assert.ok(paths.length > 30, 'expected the full app asset manifest');
  assert.equal(paths.filter(p => p === '/aureum-design-system.css').length, 1);
  assert.equal(new Set(paths).size, paths.length);
  for (const asset of assets) {
    assert.ok(fs.existsSync(path.join(root, 'frontend', asset.pathname.slice(1))), asset.pathname);
    assert.ok(asset.searchParams.has('v'), asset.pathname);
    const keys = [...asset.searchParams.keys()];
    assert.equal(new Set(keys).size, keys.length, asset.pathname);
  }
  assert.ok(paths.indexOf('/shared/data-grid.css') > paths.indexOf('/aureum-design-system.css'));
});

test('modified Goal 2 assets use the fresh cache key without removing Goal 1 keys', () => {
  const changed = [
    '/app-runtime.js', '/app-shell.js', '/aureum-design-system.css',
    '/features/customers/customers-module.js', '/features/dashboard/dashboard-module.js',
    '/features/follow-ups/followups-module.js', '/features/hr/hr-module.js',
    '/features/leads/leads-module.js', '/features/leads/validations/lead-form-validation.js',
    '/features/tasks/tasks-module.js', '/meta-intake-runtime.js', '/module9-settings-account-runtime.js',
    '/reports-users-runtime.js', '/settings-system-enhancements.js'
  ];
  for (const p of changed) {
    assert.equal(assets.find(asset => asset.pathname === p)?.searchParams.get('ui-goal2'), '20261221-1', p);
  }
  for (const p of ['/shared/data-grid.css', '/features/follow-ups/utils/followup-note-ui.js', '/features/leads/leads-module.js', '/features/customers/customers-module.js', '/features/follow-ups/followups-module.js']) {
    assert.equal(assets.find(asset => asset.pathname === p)?.searchParams.get('ui-goal1'), '20261221-1', p);
  }
});

test('modified Goal 3 registry, task and closure assets have fresh cache keys', () => {
  for (const p of [
    '/app-shell.js', '/aureum-design-system.css', '/shared/data-grid.css',
    '/features/customers/customers-module.js', '/features/leads/leads-module.js',
    '/features/follow-ups/followups-module.js', '/features/follow-ups/utils/followup-note-ui.js',
    '/shared/crm-status-tags.js'
  ]) {
    assert.equal(assets.find(asset => asset.pathname === p)?.searchParams.get('ui-goal3'), '20261222-1', p);
  }
});

test('modified Goal 4 dashboard, reports and login assets have fresh cache keys', () => {
  for (const p of [
    '/app-shell.js', '/features/dashboard/dashboard-module.js', '/reports-users-runtime.js',
    '/aureum-design-system.css', '/shared/data-grid.css'
  ]) {
    assert.equal(assets.find(asset => asset.pathname === p)?.searchParams.get('ui-goal4'), '20261222-1', p);
  }
});

test('modified Goal 5 HR lifecycle and permission assets have fresh cache keys', () => {
  for (const p of ['/app-shell.js', '/features/hr/hr-module.js', '/reports-users-runtime.js']) {
    assert.equal(assets.find(asset => asset.pathname === p)?.searchParams.get('ui-goal5'), '20261222-1', p);
  }
});

test('Client task parity and contrast changes have fresh script and stylesheet keys', () => {
  for (const p of ['/app-shell.js', '/features/customers/customers-module.js', '/aureum-design-system.css']) {
    assert.equal(assets.find(asset => asset.pathname === p)?.searchParams.get('client-task-parity'), '20261223-1', p);
  }
});
