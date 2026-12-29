const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const hrModule = fs.readFileSync(path.join(ROOT, 'frontend/features/hr/hr-module.js'), 'utf8');
const appShell = fs.readFileSync(path.join(ROOT, 'frontend/app-shell.js'), 'utf8');
const hrPremiumCss = fs.readFileSync(path.join(ROOT, 'frontend/features/hr/hr-premium.css'), 'utf8');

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

test('HR Portal exposes every eligible HR workspace in its dropdown', () => {
  const start = hrModule.indexOf('const HR_NAVIGATION_ITEMS = Object.freeze([');
  const end = hrModule.indexOf(']);', start);
  const navigation = hrModule.slice(start, end);
  const expectedScreens = ['hr-overview', 'hr-approvals', 'hr-onboarding', 'hr-offboarding', 'hr-audit', 'hr-compliance', 'hr-assets', 'hr-employees', 'hr-roster', 'hr-shift-swaps', 'hr-attendance', 'hr-corrections', 'hr-overtime', 'hr-leave', 'hr-leave-quotas', 'hr-devices', 'hr-reports', 'hr-payroll'];

  for (const screen of expectedScreens) assert.match(navigation, new RegExp(`'${screen}'`), `${screen} should be reachable from HR Portal`);
  assert.match(hrModule, /const active = HR_SCREENS\.includes\(state\.screen\);/);
  assert.match(hrModule, /const ATTENDANCE_WORKSPACE_TABS = Object\.freeze/);
  assert.match(hrModule, /screen: 'hr-leave-quotas', label: 'Leave quotas', icon: 'pulse'/);
  assert.match(hrPremiumCss, /#hr-subnav \{ max-height:/);
});

test('HR Portal opens the rail overlay without changing route or saved compact preference', () => {
  const toggleStart = hrModule.indexOf('function toggleHrNavigation()');
  const renderStart = hrModule.indexOf('window.renderSidebarNavigation = function ()', toggleStart);
  const toggle = hrModule.slice(toggleStart, renderStart);

  assert.match(toggle, /const fromRail = Boolean\(window\.isDesktopSidebarCollapsed\?\.\(\)\)/);
  assert.match(toggle, /hrNavigationOpen = fromRail \|\| !isHrNavigationExpanded\(\)/);
  assert.match(toggle, /if \(fromRail\) \{[\s\S]*state\.mobileSidebarOpen = true;[\s\S]*syncSidebarCollapsedDom\?\.\(\)/);
  assert.match(toggle, /setAttribute\('aria-expanded', String\(hrNavigationOpen\)\)/);
  assert.match(toggle, /children\.hidden = !hrNavigationOpen/);
  assert.match(toggle, /focus\?\.\(\)/);
  assert.doesNotMatch(toggle, /pushState|hrFetch|state\.screen\s*=|setSidebarCollapsed|state\.sidebarCollapsed\s*=|renderHrPortal\(\)/);
  assert.match(hrModule, /\[data-hr-nav-toggle\]/);
  assert.match(hrModule, /target\.dataset\.hrNavToggle !== undefined/);
});

test('HR Portal navigation and deep links honor per-user screen access', () => {
  assert.match(appShell, /const configured = state\.authUser\?\.screenAccess \?\? state\.authUser\?\.screen_access/);
  assert.match(appShell, /if \(HR_SCREEN_IDS\.includes\(requested\)\) return state\.role === 'HR'.*Array\.isArray\(configured\).*\.includes\(requested\)/);
  assert.match(hrModule, /if \(state\.role !== 'HR'\) return main/);
  assert.match(hrModule, /HR_NAVIGATION_ITEMS\.filter\(\(\[id\]\) => window\.canAccess\(id\)\)/);
  assert.match(hrModule, /if \(!window\.canAccess\(screen\)\)/);
  assert.match(appShell, /if \(!canAccess\(screen\)\) \{ state\.drawer = null; state\.deniedPath = screen; state\.screen = 'unauthorized'; \}/);
  assert.match(hrModule, /if \(!window\.canAccess\(screen\)\) return/);
});


