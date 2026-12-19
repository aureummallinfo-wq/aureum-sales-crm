const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../../../..');
const runtime = fs.readFileSync(path.join(root, 'frontend/app-runtime.js'), 'utf8');
const finalRuntime = fs.readFileSync(path.join(root, 'frontend/reports-users-runtime.js'), 'utf8');
const shell = fs.readFileSync(path.join(root, 'frontend/app-shell.js'), 'utf8');

function drawerRouter() {
  const unavailable = runtime.match(/^function renderFollowupUnavailable\(\).*$/m)?.[0];
  const leadUnavailable = runtime.match(/^function renderLeadUnavailable\(\).*$/m)?.[0];
  const router = finalRuntime.match(/^function renderDrawer\(\).*$/m)?.[0];
  assert.ok(unavailable && leadUnavailable && router, 'the current router and recovery drawers must be present');
  const context = vm.createContext({
    window: {},
    state: { drawer: 'followup' },
    renderProtectedDrawer: render => render(),
    legacyRenderDrawer: () => '<p>Other drawer</p>'
  });
  vm.runInContext(`${unavailable}\n${leadUnavailable}\n${router}`, context);
  return context;
}

test('the final router never revives the retired Follow-up widget', () => {
  assert.doesNotMatch(runtime, /function renderFollowupDrawer\(/);
  assert.doesNotMatch(runtime, /function renderCreateFollowupDrawer\(/);
  assert.doesNotMatch(runtime, /function openFollowup\(/);
  assert.doesNotMatch(runtime, /id="create-followup-form"/);
  const context = drawerRouter();
  for (const kind of ['followup', 'create-followup']) {
    context.state.drawer = kind;
    const html = context.renderDrawer();
    assert.match(html, /Task Centre unavailable/);
    assert.match(html, /data-close-drawer/);
    assert.doesNotMatch(html, /id="create-followup-form"/);
  }
});

test('the final router delegates both task drawers to the feature module', () => {
  const context = drawerRouter();
  let calls = 0;
  context.window.renderFollowupDrawer = () => { calls++; return '<p>Current Task Centre</p>'; };
  for (const kind of ['followup', 'create-followup']) {
    context.state.drawer = kind;
    assert.match(context.renderDrawer(), /Current Task Centre/);
  }
  assert.equal(calls, 2);
});

test('the lead drawer also fails closed when its feature module is missing', () => {
  const context = drawerRouter();
  context.state.drawer = 'lead';
  assert.match(context.renderDrawer(), /Lead details unavailable/);
  context.window.renderLeadDrawer = () => '<p>Current lead details</p>';
  assert.match(context.renderDrawer(), /Current lead details/);
});

test('a missing Follow-ups feature cannot revive the old registry screen', () => {
  assert.doesNotMatch(shell, /function followupTable\(/);
  const fallback = shell.match(/function renderFollowups\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(fallback, 'the screen recovery renderer must exist');
  const context = vm.createContext({ pageHeader: (_, title) => `<h1>${title}</h1>` });
  vm.runInContext(fallback, context);
  const html = context.renderFollowups();
  assert.match(html, /Follow-ups unavailable/);
  assert.match(html, /role="alert"/);
  assert.doesNotMatch(html, /data-create-followup|followup-table|Calendar view/);
});
