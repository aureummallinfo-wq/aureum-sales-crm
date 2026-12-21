const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('record drawers expose editing and the unified Follow-up Task Centre workflow', () => {
  const leads = read('frontend/features/leads/leads-module.js');
  const customers = read('frontend/features/customers/customers-module.js');
  const followups = read('frontend/features/follow-ups/followups-module.js');
  const shell = read('frontend/app-shell.js');

  assert.match(leads, /id="lead-module-edit-form"/);
  assert.match(leads, /data-leads-action="edit"/);
  assert.doesNotMatch(leads, /id="lead-module-note-form"|data-lead-drawer-tab|data-leads-action="task-history"/);
  const menu = leads.match(/function leadActionMenu\(lead\) \{[\s\S]*?\n  \}/)?.[0] || '';
  for (const action of ['data-leads-open=', 'data-leads-action="assign"', 'data-leads-action="add-task"', 'data-leads-action="recent-task"']) assert.match(menu, new RegExp(action));
  assert.doesNotMatch(menu, /data-leads-action="(?:edit|call|whatsapp|status|customer|follow-up)"/);
  assert.match(customers, /data-customer-module-action="edit"/);
  assert.match(customers, /id="customer-module-note-form"/);
  assert.match(followups, /AureumFollowUpNoteUI.scheduleFields/);
  assert.match(followups, /\/api\/leads\/\$\{encodeURIComponent\(leadId\)\}\/follow-ups/);
  assert.match(followups, /AureumFollowUpNoteUI.taskFields/);
  assert.match(followups, /AureumFollowUpNoteUI.noteEditor/);
  assert.match(followups, /id="followup-module-recent-form"/);
  assert.match(followups, /id="followup-module-reschedule-form"/);
  assert.match(followups, /data-followup-module-save-task-centre/);
  assert.match(followups, /renderUnifiedHistory/);
  assert.doesNotMatch(followups, /AureumFollowUpNoteUI\.noteFields|'followup-module-note-form'/, 'History stays read-only and has no Add note fallback');
  assert.doesNotMatch(shell, /function renderLeadDrawer\(|function renderFollowupDrawer\(|id="lead-note-form"|id="create-followup-form"/, 'The old shell must not render retired record widgets');
});

test('All Leads exposes assignment filters', () => {
  const leads = read('frontend/features/leads/leads-module.js');

  assert.match(leads, /data-leads-assignment/);
  assert.match(leads, /Assigned leads/);
  assert.match(leads, /Unassigned leads/);
  assert.match(leads, /filters\.assignment/);
});

test('notification center is wired after the final module binding layer', () => {
  const runtime = read('frontend/module9-settings-account-runtime.js');
  assert.match(runtime, /typeof bindNotifications9 === 'function'/);
  assert.match(runtime, /data-notification-toggle/);
  assert.match(runtime, /data-notification-read-all/);
});

test('final drawer router uses the feature module renderers', () => {
  const runtime = read('frontend/reports-users-runtime.js');
  assert.match(runtime, /window\.renderCustomerDrawer \? window\.renderCustomerDrawer\(\)/);
  assert.match(runtime, /window\.renderFollowupDrawer \? window\.renderFollowupDrawer\(\)/);
  assert.match(runtime, /window\.renderLeadDrawer \? window\.renderLeadDrawer\(\)/);
});

test('All Leads task assets force the updated drawer and action handlers to load', () => {
  const index = read('frontend/index.html');
  for (const asset of ['app-shell.js', 'app-runtime.js', 'features/leads/leads-module.js', 'features/follow-ups/followups-module.js', 'reports-users-runtime.js']) {
    const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(index, new RegExp(`${escaped}\\?[^"']*all-leads-task-qa=20261219-1`));
  }
});

test('First Task Centre assets refresh the shared task forms and client navigation', () => {
  const index = read('frontend/index.html');
  for (const asset of ['features/follow-ups/followups-module.js', 'features/follow-ups/utils/followup-note-ui.js', 'features/customers/customers-module.js']) {
    const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(index, new RegExp(`${escaped}\\?[^"']*first-task-centre=20261221-1`));
  }
});
