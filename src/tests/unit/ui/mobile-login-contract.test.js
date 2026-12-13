const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('mobile login viewport supports safe areas and keyboard resizing', () => {
  const html = read('frontend/index.html');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /interactive-widget=resizes-content/);
  assert.match(html, /aureum-design-system\.css\?v=20261209-report-figma-complete/);
  assert.match(html, /ui-foundation\.js\?v=20261203-claude-login/);
  assert.match(html, /app-shell\.js\?v=20261213-retired-module-cleanup/);
});

test('mobile login keeps email and phone authentication compatible', () => {
  const shell = read('frontend/app-shell.js');
  assert.match(shell, /Work email or phone/);
  assert.match(shell, /id="userIdentifier"[^>]*type="text"/);
  assert.match(shell, /autocomplete="username"/);
  assert.match(shell, /autocapitalize="none"/);
  assert.match(shell, /autocorrect="off"/);
  assert.match(shell, /enterkeyhint="next"/);
  assert.match(shell, /id="userPassword"[^>]*autocomplete="current-password"/);
  assert.match(shell, /id="userPassword"[^>]*enterkeyhint="go"/);
});

test('Claude login redesign keeps the production authentication safeguards', () => {
  const shell = read('frontend/app-shell.js');
  const css = read('frontend/aureum-design-system.css');
  assert.match(shell, /Your sales\.<br\/>One workspace\./);
  assert.match(shell, /login-feature-num">01/);
  assert.match(shell, /id="login-error-msg" role="alert" aria-live="polite"/);
  assert.match(shell, /class="btn btn-primary login-submit"/);
  assert.match(shell, /Signing in&hellip;/);
  assert.match(shell, /window\.aureumEnsureNotificationPolling\?\.\(\)/);
  assert.match(css, /url\('\/assets\/aureum-login-hero\.webp'\)/);
  assert.equal(fs.existsSync(path.join(ROOT, 'frontend/assets/aureum-login-hero.webp')), true);
});

test('phone login UI is single-column, touch friendly, and iOS zoom safe', () => {
  const css = read('frontend/aureum-design-system.css');
  assert.match(css, /@media \(max-width: 620px\)[\s\S]*\.login-page \.login-brand \{ display: none; \}/);
  assert.match(css, /\.login-form-wrap \{[\s\S]*min-height: 100dvh/);
  assert.match(css, /\.login-form \.form-field input \{[\s\S]*min-height: 48px;[\s\S]*font-size: 16px/);
  assert.match(css, /\.login-form \.password-toggle \{[\s\S]*width: 44px;[\s\S]*height: 44px/);
  assert.match(css, /\.login-form \.btn-primary \{[\s\S]*min-height: 50px/);
  assert.match(css, /env\(safe-area-inset-top\)/);
  assert.match(css, /@media \(max-width: 850px\) and \(max-height: 520px\) and \(orientation: landscape\)/);
});

test('login receives the Claude polish outside the authenticated app shell', () => {
  const css = read('frontend/aureum-design-system.css');
  assert.match(css, /\.login-form \{[\s\S]*animation: loginFormPolishIn/);
  assert.match(css, /\.login-form h2 \{ animation: loginTitlePolishIn/);
  assert.match(css, /\.login-form \.form-field input:focus \{[\s\S]*box-shadow: 0 0 0 3px rgba\(227, 200, 120, \.14\)/);
  assert.match(css, /\.login-form \.btn-primary:active \{[\s\S]*scale\(\.97\)/);
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\) \{[\s\S]*\.login-form:hover/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.login-page \*/);
});
