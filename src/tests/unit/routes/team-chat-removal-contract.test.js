const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const fromRoot = (...parts) => path.join(ROOT, ...parts);
const read = (...parts) => fs.readFileSync(fromRoot(...parts), 'utf8');
function filesUnder(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(target) : [target];
  });
}

test('retired Team Chat has no web route, navigation module, or mobile tab', () => {
  const shell = read('frontend', 'app-shell.js');
  const reportsUsersRuntime = read('frontend', 'reports-users-runtime.js');
  const retiredReference = /team-chat|Team Chat|renderChat|loadChat|\/api\/chat|data-chat-/;

  assert.doesNotMatch(shell, retiredReference);
  assert.doesNotMatch(reportsUsersRuntime, retiredReference);
  assert.deepEqual(filesUnder(fromRoot('frontend', 'features', 'team-chat')), []);
  assert.equal(fs.existsSync(fromRoot('frontend', 'features', 'users', 'integrations', 'user-team-chat.integration.ts')), false);
  assert.equal(fs.existsSync(fromRoot('mobile', 'app', '(tabs)', 'team-chat.tsx')), false);

  assert.match(reportsUsersRuntime, /function renderReports\(/);
  assert.match(reportsUsersRuntime, /function renderUsers\(/);
});
