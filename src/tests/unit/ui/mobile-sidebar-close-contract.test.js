const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const settings = read('frontend/settings-system-enhancements.js');
const runtime = read('frontend/module9-settings-account-runtime.js');

test('sidebar close syncs only navigation and restores focus without replacing the working screen', () => {
  const begin = settings.indexOf('function closeMobileSidebar9(event)');
  const end = settings.indexOf('\nfunction syncMobileSidebarBodyScroll9()', begin);
  assert.ok(begin >= 0 && end > begin);
  const calls = [];
  const state = { mobileSidebarOpen: true, chatRightInfoOpen: true };
  const close = vm.runInNewContext(settings.slice(begin, end) + '\ncloseMobileSidebar9', {
    state,
    render: () => { throw new Error('navigation close must not rerender form'); },
    syncSidebarCollapsedDom: () => calls.push('shell'),
    syncMobileSidebarBodyScroll9: () => calls.push('scroll'),
    focusMobileSidebarControl9: selector => calls.push(selector)
  });
  close({ preventDefault: () => calls.push('prevent'), stopPropagation: () => calls.push('stop') });
  assert.equal(state.mobileSidebarOpen, false);
  assert.deepEqual(calls, ['prevent', 'stop', 'shell', 'scroll', '[data-mobile-sidebar-toggle]']);
  assert.match(settings, /function bindMobileSidebarControls9\(\)[\s\S]*querySelectorAll\('\[data-mobile-sidebar-close\]'\)[\s\S]*addEventListener\('click', closeMobileSidebar9\)/);
  assert.match(runtime, /bindMobileSidebarControls9\(\)/);
});

test('expanded navigation supports Escape, focus trap, route closure and reversible body scroll lock', () => {
  assert.match(settings, /document\.addEventListener\('keydown', handleMobileSidebarKeydown9\)/);
  assert.match(settings, /if \(!state.mobileSidebarOpen\) return;\s*if \(event.key === 'Escape'\) \{ closeMobileSidebar9\(event\); return; \}/);
  assert.match(settings, /event.key !== 'Tab'/);
  assert.match(settings, /event.shiftKey[\s\S]*last.focus\(\)/);
  assert.match(settings, /first.focus\(\)/);
  assert.match(settings, /if \(opening\) focusMobileSidebarControl9\('\[data-mobile-sidebar-close\]'\)/);
  assert.match(settings, /\.sidebar \[data-screen\], \.sidebar \[data-report-nav-section\]/);
  assert.match(settings, /state.navigationFocusPending = true/);
  assert.match(settings, /function syncMobileSidebarBodyScroll9\(\)[\s\S]*mobileSidebarPreviousBodyOverflow9 = bodyStyle\.overflow \|\| ''[\s\S]*bodyStyle\.overflow = 'hidden'[\s\S]*bodyStyle\.overflow = mobileSidebarPreviousBodyOverflow9[\s\S]*mobileSidebarPreviousBodyOverflow9 = null/);
  assert.match(settings, /render = function renderGoals9\(\) \{ aureumGoals68Render\(\); syncMobileSidebarBodyScroll9\(\); \}/);
  assert.match(runtime, /render = function renderModule9\(\) \{ aureumGoals68Render\(\); if \(typeof syncMobileSidebarBodyScroll9 === 'function'\) syncMobileSidebarBodyScroll9\(\); \}/);
});

test('drawer and hamburger controls have reliable touch targets at every width', () => {
  const css = read('frontend/aureum-brand-navigation.css');
  assert.match(css, /#aureum-navigation-drawer \.mobile-sidebar-close\s*\{[^}]*width: 44px;[^}]*height: 44px;[^}]*touch-action: manipulation;/);
  assert.match(css, /\.mobile-menu-toggle\s*\{[^}]*width: 44px;[^}]*height: 44px;[^}]*touch-action: manipulation;/);
});

test('navigation assets are cache busted', () => {
  const html = read('frontend/index.html');
  assert.match(html, /aureum-brand-navigation\.css\?v=20261229-aureum-brand-1/);
  assert.match(html, /settings-system-enhancements\.js\?[^"]*aureum-brand=20261229-1/);
  assert.match(html, /module9-settings-account-runtime\.js\?[^"]*aureum-brand=20261229-1/);
});
