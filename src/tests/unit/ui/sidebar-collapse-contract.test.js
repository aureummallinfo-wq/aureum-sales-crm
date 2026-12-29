const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('desktop sidebar collapse is persisted and accessible', () => {
  const shell = read('frontend/app-shell.js');
  const css = read('frontend/aureum-design-system.css');

  assert.match(shell, /sidebar_collapsed/);
  assert.match(shell, /data-sidebar-collapse-toggle/);
  assert.match(shell, /aria-pressed=\"\$\{collapsed\}\"/);
  assert.match(shell, /apiFetch\('\/api\/account\/preferences\/appearance'/);
  assert.match(shell, /syncSidebarCollapsedDom\(\)/);
  assert.match(css, /\.app-shell\.sidebar-collapsed \.sidebar \{[\s\S]*width: 78px/);
  assert.match(css, /\.app-shell\.sidebar-collapsed \.main \{[\s\S]*margin-left: 78px/);
  assert.match(css, /@media \(max-width: 850px\) \{ \.sidebar-collapse-toggle \{ display: none; \} \}/);
});

test('account appearance includes the same collapsed-sidebar preference', () => {
  const account = read('frontend/module9-settings-account-runtime.js');
  assert.match(account, /name=\"sidebar_collapsed\"/);
  assert.match(account, /sidebar_collapsed: false/);
});

test('the effective reports/users renderer syncs sidebar state before binding both authorized and denied routes', () => {
  const runtime = read('frontend/reports-users-runtime.js');
  assert.ok(runtime.includes('app.innerHTML = layout(renderAccessDenied()); syncSidebarCollapsedDom(); bind();'));
  assert.ok(runtime.includes('app.innerHTML = layout(content); syncSidebarCollapsedDom(); bind();'));
});
