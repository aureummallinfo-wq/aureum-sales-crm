const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const source = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('presence heartbeat does not invalidate CRM caches or force a dashboard reload', () => {
  const appShell = source('frontend/app-shell.js');
  const dashboard = source('frontend/features/dashboard/dashboard-module.js');
  const heartbeat = dashboard.match(/async function sendPresenceHeartbeat\(\)[\s\S]*?\n}\nfunction ensurePresenceHeartbeat/)[0];
  const timer = dashboard.match(/function ensurePresenceHeartbeat\(\)[\s\S]*?\n}\n\nwindow\.aureumEnsurePresenceHeartbeat/)[0];

  assert.match(appShell, /invalidateCache = true/);
  assert.match(appShell, /method !== 'GET' && method !== 'HEAD' && invalidateCache/);
  assert.match(heartbeat, /invalidateCache: false/);
  assert.doesNotMatch(timer, /loadDashboard\s*\(/);
});

test('follow-up polling has explicit editing, focus, drawer, and saving guards', () => {
  const followups = source('frontend/features/follow-ups/followups-module.js');
  const guard = followups.match(/function canAutoRefreshFollowups\(\)[\s\S]*?\n  }/)[0];

  assert.match(guard, /state\.drawer/);
  assert.match(guard, /__aureumFollowupSaveInProgress/);
  assert.match(guard, /followupEditorSelector/);
  assert.match(guard, /document\.activeElement/);
  assert.match(guard, /input, textarea, select/);
  assert.match(followups, /if \(canAutoRefreshFollowups\(\)\) refreshList/);
});
