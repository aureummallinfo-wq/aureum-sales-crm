const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const shell = read('frontend/app-shell.js');
const css = read('frontend/aureum-brand-navigation.css');
const runtime = read('frontend/module9-settings-account-runtime.js');

function renderNavigation({ desktop, open }) {
  const start = shell.indexOf('function navigationDesktopRail()');
  const end = shell.indexOf('function syncSidebarCollapsedDom()', start);
  assert.ok(start >= 0 && end > start);
  const state = { mobileSidebarOpen: open };
  return vm.runInNewContext(shell.slice(start, end) + '\n({drawer:renderNavigationDrawer("<button>Route</button>"), toggle:renderNavigationToggle()})', {
    state,
    document: { getElementById: () => null },
    window: { matchMedia: () => ({matches: desktop}), AureumUI: { icon: name => '<svg>'+name+'</svg>' } }
  });
}

test('desktop starts with accessible icon rail and the expanded overlay uses the same menu', () => {
  const collapsed = renderNavigation({ desktop: true, open: false });
  assert.match(collapsed.drawer, /class="sidebar navigation-icon-rail"/);
  assert.match(collapsed.drawer, /role="complementary"/);
  assert.doesNotMatch(collapsed.drawer, /<aside[^>]+\bhidden\b/);
  assert.match(collapsed.toggle, /aria-expanded="false"/);
  const expanded = renderNavigation({ desktop: true, open: true });
  assert.match(expanded.drawer, /class="sidebar mobile-sidebar-open"/);
  assert.match(expanded.drawer, /role="dialog"[^>]*aria-modal="true"/);
  assert.match(expanded.toggle, /aria-expanded="true"/);
  assert.match(expanded.toggle, /aria-controls="aureum-navigation-drawer"/);
  assert.match(expanded.drawer, /<button>Route<\/button>/);
  assert.match(css, /@media \(min-width: 851px\)/);
  assert.match(css, /\.navigation-icon-rail[^{]*\{[^}]*width: 76px/);
  assert.match(css, /\.navigation-has-rail > \.main\s*\{[^}]*margin-left: 76px/);
});

test('mobile starts completely hidden and restores an accessible drawer on demand', () => {
  const collapsed = renderNavigation({ desktop: false, open: false });
  assert.match(collapsed.drawer, /<aside[^>]+hidden inert>/);
  const expanded = renderNavigation({ desktop: false, open: true });
  assert.match(expanded.drawer, /role="dialog"[^>]*aria-modal="true"/);
  assert.doesNotMatch(expanded.drawer, /<aside[^>]+hidden inert/);
  assert.match(css, /#aureum-navigation-drawer\[hidden\]/);
  assert.match(css, /display: none !important/);
});

test('logo and architectural photograph use the original assets, keep aspect ratio and adapt to available space', () => {
  const {drawer} = renderNavigation({ desktop: true, open: true });
  assert.match(drawer, /src="\/assets\/aureum-logo\.png"/);
  assert.match(drawer, /src="\/assets\/aureum-sidebar-background\.webp"[^>]+width="720" height="405"/);
  assert.match(css, /\.sidebar-logo-frame \.brand-logo\s*\{[^}]*object-fit: contain/);
  assert.match(css, /\.sidebar-architecture img\s*\{[^}]*object-fit: contain/);
  assert.match(css, /@media \(max-height: 795px\), \(max-width: 430px\)/);
  assert.match(css, /\.nav-list\s*\{[^}]*min-height: 0[^}]*overflow-y: auto/);
});

test('account appearance retains the saved compact preference without using it to hide routes', () => {
  assert.match(runtime, /name="sidebar_collapsed"/);
  assert.match(runtime, /sidebar_collapsed: false/);
  assert.match(runtime, /Compact navigation/);
  assert.match(shell, /navigation-compact.*Boolean\(state.sidebarCollapsed\)/);
  assert.match(shell, /syncSidebarCollapsedDom\(\)/);
  assert.match(shell, /apiFetch\('\/api\/account\/preferences\/appearance'/);
});

test('the effective reports/users renderer syncs sidebar state before binding both authorized and denied routes', () => {
  const reports = read('frontend/reports-users-runtime.js');
  assert.ok(reports.includes('app.innerHTML = layout(renderAccessDenied()); syncSidebarCollapsedDom(); bind();'));
  assert.ok(reports.includes('app.innerHTML = layout(content); syncSidebarCollapsedDom(); bind();'));
});
