const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('report coaching UI binds report snapshot, metric context, due date and status updates to API', () => {
  const reports = read('frontend/team-chat-reports-agents.js');
  assert.match(reports, /\/api\/reports\/coaching-actions/);
  assert.match(reports, /reportSnapshotId:\s*state\.reports\.data\?\.snapshotId/);
  assert.match(reports, /data-coaching-status/);
  assert.match(reports, /name="agentId"/);
  assert.match(reports, /name="metricKey"/);
  assert.match(reports, /name="dueDate"/);
  assert.match(reports, /name="actionText"/);
  assert.match(reports, /Acknowledged/);
  assert.match(reports, /Awaiting agent acknowledgement/);
});

test('the active report event binder owns coaching create and status-update handlers', () => {
  const reports = read('frontend/team-chat-reports-agents.js');
  assert.equal((reports.match(/function ensureEnhancedReportEvents\(\)/g) || []).length, 1);
  const start = reports.lastIndexOf('function ensureEnhancedReportEvents()');
  const end = reports.indexOf('function reportDetailActivitySnapshot', start);
  const activeBinder = reports.slice(start, end);
  assert.match(activeBinder, /#manager-coaching-form/);
  assert.match(activeBinder, /new FormData\(form\)/);
  assert.match(activeBinder, /\/api\/reports\/coaching-actions',\s*\{\s*method:\s*'POST'/);
  assert.match(activeBinder, /\[data-coaching-status\]/);
  assert.match(activeBinder, /method:\s*'PATCH'/);
  assert.match(activeBinder, /currentStatus:\s*coachingStatus\.dataset\.currentStatus/);
  assert.match(activeBinder, /await loadReports\(true\)/);
});

test('manager coaching is not silently exposed to HR and restricts manager form loading to sales leadership', () => {
  const reports = read('frontend/team-chat-reports-agents.js');
  assert.match(reports, /\['SUPER_ADMIN',\s*'SALES_MANAGER',\s*'PROJECT_MANAGER'\]\.includes\(state\.role\)/);
  assert.doesNotMatch(reports, /\['SUPER_ADMIN',\s*'SALES_MANAGER',\s*'HR'\][^\n]{0,100}coaching/);
});
