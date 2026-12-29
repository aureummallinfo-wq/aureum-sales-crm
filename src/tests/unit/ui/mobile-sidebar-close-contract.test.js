const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('mobile sidebar close controls are directly rebound after every render', () => {
  const settings = read('frontend/settings-system-enhancements.js');
  const runtime = read('frontend/module9-settings-account-runtime.js');

  assert.match(settings, /function closeMobileSidebar9\(event\)[\s\S]*state\.mobileSidebarOpen = false;[\s\S]*render\(\)/);
  assert.match(settings, /function bindMobileSidebarControls9\(\)[\s\S]*querySelectorAll\('\[data-mobile-sidebar-close\]'\)[\s\S]*addEventListener\('click', closeMobileSidebar9\)/);
  assert.doesNotMatch(settings, /closest\('\[data-mobile-sidebar-toggle\], \[data-mobile-sidebar-close\]'\)/);
  assert.match(runtime, /bindMobileSidebarControls9\(\)/);
});

test('mobile sidebar supports Escape, focus handoff, and reversible body scroll lock', () => {
  const settings = read('frontend/settings-system-enhancements.js');
  const runtime = read('frontend/module9-settings-account-runtime.js');

  assert.match(settings, /document\.addEventListener\('keydown', handleMobileSidebarKeydown9\)/);
  assert.match(settings, /function handleMobileSidebarKeydown9\(event\)[\s\S]*event\.key !== 'Escape'[\s\S]*!state\.mobileSidebarOpen[\s\S]*closeMobileSidebar9\(event\)/);
  assert.match(settings, /function closeMobileSidebar9\(event\)[\s\S]*render\(\);[\s\S]*focusMobileSidebarControl9\('\[data-mobile-sidebar-toggle\]'\)/);
  assert.match(settings, /if \(opening\) focusMobileSidebarControl9\('\[data-mobile-sidebar-close\]'\)/);
  assert.match(settings, /function syncMobileSidebarBodyScroll9\(\)[\s\S]*mobileSidebarPreviousBodyOverflow9 = bodyStyle\.overflow \|\| ''[\s\S]*bodyStyle\.overflow = 'hidden'[\s\S]*bodyStyle\.overflow = mobileSidebarPreviousBodyOverflow9[\s\S]*mobileSidebarPreviousBodyOverflow9 = null/);
  assert.match(settings, /render = function renderGoals9\(\) \{ aureumGoals68Render\(\); syncMobileSidebarBodyScroll9\(\); \}/);
  assert.match(runtime, /render = function renderModule9\(\) \{ aureumGoals68Render\(\); if \(typeof syncMobileSidebarBodyScroll9 === 'function'\) syncMobileSidebarBodyScroll9\(\); \}/);
});

test('mobile sidebar close button has a reliable touch target', () => {
  const css = read('frontend/aureum-design-system.css');
  assert.match(css, /\.app-shell \.mobile-sidebar-close \{[\s\S]*width: 44px;[\s\S]*height: 44px;[\s\S]*pointer-events: auto;[\s\S]*touch-action: manipulation;/);
});

test('mobile sidebar close assets are cache busted', () => {
  const html = read('frontend/index.html');
  assert.match(html, /aureum-design-system\.css\?v=20261209-report-figma-complete/);
  assert.match(html, /settings-system-enhancements\.js\?v=20261203-page-search/);
  assert.match(html, /module9-settings-account-runtime\.js\?v=20261203-page-search/);
});
