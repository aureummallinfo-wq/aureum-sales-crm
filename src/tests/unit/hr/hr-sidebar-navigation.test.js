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
  assert.match(toggle, /rerenderPortal\(\)/);
  assert.doesNotMatch(toggle, /pushState|hrFetch|state\.screen\s*=/);
  assert.match(hrModule, /\[data-hr-nav-toggle\]/);
  assert.match(hrModule, /target\.dataset\.hrNavToggle !== undefined/);
});

test('HR Portal navigation and deep links honor per-user screen access', () => {
  assert.match(hrModule, /const configured = state\.authUser\?\.screenAccess \?\? state\.authUser\?\.screen_access/);
  assert.match(hrModule, /configured\.map\(item => String\(item \|\| ''\)\.toLowerCase\(\)\)\.includes/);
  assert.match(hrModule, /HR_NAVIGATION_ITEMS\.filter\(\(\[id\]\) => window\.canAccess\(id\)\)/);
  assert.match(hrModule, /if \(!window\.canAccess\(screen\)\)/);
  assert.match(hrModule, /state\.screen = 'unauthorized'/);
  assert.match(hrModule, /if \(!window\.canAccess\(screen\)\) return/);
});


test('HR routes rerender through the portal renderer without an undefined helper', () => {
  assert.match(hrModule, /function rerenderPortal\(\)/);
  assert.match(hrModule, /window\.render\(\)/);
  assert.doesNotMatch(hrModule, /\brenderApp\(/);
});

test('direct HR URLs use the same access guard as sidebar navigation', () => {
  assert.match(hrModule, /if \(screen\) \{\s*if \(window\.canAccess\(screen\)\)/);
  assert.match(hrModule, /state\.deniedPath = screen;\s*state\.screen = 'unauthorized';/);
  assert.doesNotMatch(hrModule, /if \(screen && state\.screen !== screen\)/);
});
