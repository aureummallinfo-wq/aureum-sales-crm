const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { canAccessScreen, effectiveScreenAccess } = require('../../../../backend/security-utils');

const root = path.resolve(__dirname, '../../../..');
const source = fs.readFileSync(path.join(root, 'frontend/reports-users-runtime.js'), 'utf8');
const start = source.indexOf('const USER_SCREEN_OPTIONS = [');
const end = source.indexOf('state.goals = state.goals ||', start);
assert.ok(start >= 0 && end > start, 'access-control definitions exist');
const context = vm.createContext({ userText: value => String(value) });
vm.runInContext(source.slice(start, end), context);
const evaluate = expression => vm.runInContext(expression, context);

test('Lead Bank appears as a selectable and correctly checked access option', () => {
  assert.equal(evaluate("USER_SCREEN_OPTIONS.filter(([id]) => id === 'lead-bank').length"), 1);
  const enabled = evaluate("renderUserScreenOption('lead-bank', 'Lead Bank', '', new Set(['lead-bank']), {role: 'sales_agent'})");
  const disabled = evaluate("renderUserScreenOption('lead-bank', 'Lead Bank', '', new Set(), {role: 'sales_agent'})");
  assert.match(enabled, /name="screenAccess" value="lead-bank" checked/);
  assert.doesNotMatch(enabled, /disabled/);
  assert.doesNotMatch(disabled, /value="lead-bank" checked/);
  const hr = evaluate("renderUserScreenOption('lead-bank', 'Lead Bank', '', new Set(), {role: 'hr'})");
  assert.match(hr, /value="lead-bank"\s+disabled/);
  assert.match(hr, /This user role cannot access Lead Bank/);
});

test('saving a selected Lead Bank permission retains access, and deselecting revokes it', () => {
  const selection = ['dashboard', 'my-leads', 'lead-bank', 'follow-ups'];
  const agent = { role: 'sales_agent', screen_access: selection };
  assert.equal(canAccessScreen(agent, 'lead-bank'), true);
  assert.deepEqual(effectiveScreenAccess(agent).filter(x => x !== 'reports'), selection);
  assert.equal(canAccessScreen({ ...agent, screen_access: selection.filter(x => x !== 'lead-bank') }, 'lead-bank'), false);
  assert.equal(canAccessScreen({ role: 'sales_agent', screen_access: null }, 'lead-bank'), true);
  assert.match(source, /new FormData\(form\)\.getAll\('screenAccess'\)/);
});

test('the updated access form is cache-busted in the application shell', () => {
  const html = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
  assert.match(html, /reports-users-runtime\.js\?[^"\n]*lead-bank-access=20261230-1/);
});
