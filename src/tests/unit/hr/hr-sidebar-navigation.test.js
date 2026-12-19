const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const hrModule = fs.readFileSync(path.join(ROOT, 'frontend/features/hr/hr-module.js'), 'utf8');

test('HR Portal uses the same accessible accordion pattern as Reports', () => {
  assert.match(hrModule, /const HR_NAVIGATION_ITEMS = Object\.freeze/);
  assert.match(hrModule, /data-hr-nav-toggle/);
  assert.match(hrModule, /aria-expanded="\$\{expanded\}"/);
  assert.match(hrModule, /aria-controls="hr-subnav"/);
  assert.match(hrModule, /id="hr-subnav"/);
  assert.match(hrModule, /class="nav-report-submenu"/);
  assert.match(hrModule, /data-screen="\$\{id\}"/);
  assert.match(hrModule, /aria-current="page"/);
});

test('HR Portal toggle changes only the local accordion state', () => {
  const toggleStart = hrModule.indexOf('function toggleHrNavigation()');
  const renderStart = hrModule.indexOf('window.renderSidebarNavigation = function ()', toggleStart);
  const toggle = hrModule.slice(toggleStart, renderStart);

  assert.match(toggle, /hrNavigationOpen = !isHrNavigationExpanded\(\)/);
  assert.match(toggle, /renderApp\(\)/);
  assert.doesNotMatch(toggle, /pushState|hrFetch|state\.screen\s*=/);
  assert.match(hrModule, /\[data-hr-nav-toggle\]/);
  assert.match(hrModule, /target\.dataset\.hrNavToggle !== undefined/);
});
