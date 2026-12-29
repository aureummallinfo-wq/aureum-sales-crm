const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const css = fs.readFileSync(path.join(ROOT, 'frontend/aureum-design-system.css'), 'utf8');
const frontend = file => fs.readFileSync(path.join(ROOT, 'frontend', file), 'utf8');

function luminance(hex) {
  const rgb = hex.slice(1).match(/.{2}/g).map(part => parseInt(part, 16) / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + .05) / (values[1] + .05);
}

test('consistent UI font stack leaves intentional display typography and mono/icon exceptions intact', () => {
  assert.match(css, /--font-ui:\s*"Inter",\s*-apple-system,\s*BlinkMacSystemFont,\s*"Segoe UI"/);
  assert.match(css, /--font-display:\s*"Playfair Display",\s*Georgia,\s*serif/);
  assert.match(css, /h1, h2, h3 \{ font-family: var\(--font-display\)/);
  assert.match(css, /font-family: var\(--font-ui\)/);
  assert.match(css, /\.followup-source-payload\s*\{[^}]*font-family:\s*ui-monospace/);
  assert.match(css, /\.followup-source-section summary i\s*\{[^}]*font-family:\s*Arial/);
  assert.match(frontend('meta-intake.css'), /\.meta-drawer-section-chevron\s*\{[^}]*font-family:\s*Arial/);
  assert.doesNotMatch(css, /font-family:[^;]*DM Sans/);
  assert.match(css, /\.app-shell :is\(\.kpi-value,[\s\S]*?\.report-insight-row > b\) \{\s*font-family: var\(--font-ui\);\s*font-variant-numeric: tabular-nums/);
});

test('shared light and dark accent, focus, control and status tokens meet contrast targets', () => {
  const tokenBlocks = [...css.matchAll(/([^{}]+)\s*\{([^{}]*--ui-accent-text:\s*#[0-9a-f]{6};[^{}]*)\}/gi)];
  assert.equal(tokenBlocks.length, 2);
  for (const [index, block] of tokenBlocks.entries()) {
    const colors = Object.fromEntries([...block[2].matchAll(/(--ui-[\w-]+):\s*(#[0-9a-f]{6});/gi)].map(match => [match[1], match[2]]));
    // Documented working surfaces; not a claim that every older component is
    // already contrast compliant.
    const canvas = index === 0 ? '#f7f1e7' : '#0b0b0b';
    const paper = index === 0 ? '#fffdfa' : '#101820';
    for (const bg of [canvas, paper]) {
      assert.ok(contrast(colors['--ui-accent-text'], bg) >= 4.5, 'readable operational accent');
      assert.ok(contrast(colors['--ui-control-border'], bg) >= 3, 'control edge');
      assert.ok(contrast(colors['--ui-focus-ring'], bg) >= 3, 'keyboard focus');
    }
    for (const status of ['neutral', 'success', 'warning', 'danger']) {
      assert.ok(contrast(colors[`--ui-status-${status}-text`], colors[`--ui-status-${status}-bg`]) >= 4.5, `readable ${status} badge`);
    }
  }
});

test('keyboard focus and control tokens are scoped to working surfaces and keep validation-specific borders', () => {
  assert.match(css, /html\[data-theme\] \.app-shell :is\(\.main, \.drawer, \.report-drawer\) :is\([\s\S]*?\):not\(\[aria-invalid="true"\], \.is-invalid\) \{\s*border-color: var\(--ui-control-border\)/);
  assert.match(css, /\.login-form :is\(input, button, a\):focus-visible \{\s*outline: 2px solid var\(--ui-focus-ring\);\s*outline-offset: 2px/);
  assert.match(css, /\.app-shell \.main \.section-link \{\s*padding: 3px 4px;\s*border: 1px solid transparent;\s*border-radius: 6px;\s*background: transparent/);
  assert.match(css, /--radius-control:\s*10px/);
  assert.match(css, /--space-2:\s*8px/);
});

test('Client active-filter buttons use readable themed surfaces in light and dark', () => {
  assert.match(css, /\.customer-filter-bar \.registry-filter-chip\s*\{[^}]*background:\s*var\(--white\);[^}]*color:\s*var\(--ink\);/);
  const pairs = [...css.matchAll(/\{[^{}]*--ink:\s*(#[0-9a-f]{6});[^{}]*--white:\s*(#[0-9a-f]{6});[^{}]*\}/gi)];
  assert.ok(pairs.length >= 2, 'theme tokens define foreground and control surface');
  for (const [, ink, control] of pairs) assert.ok(contrast(ink, control) >= 4.5, `readable Client filter: ${ink} on ${control}`);
});

test('Follow-ups labeled filter selects and their native option menus use readable dark theme controls', () => {
  assert.match(css, /html\[data-theme="dark"\] \.app-shell \.followup-filter-row-primary > :is\(\.date-filter-control, \.followup-workflow-status-control\) > select,\s*html\[data-theme="dark"\] \.app-shell \.followup-filter-row-primary > :is\(\.date-filter-control, \.followup-workflow-status-control\) > select option\s*\{[^}]*color:\s*var\(--ink\);[^}]*background:\s*var\(--white\);[^}]*color-scheme:\s*dark;/);
  const pairs = [...css.matchAll(/\{[^{}]*--ink:\s*(#[0-9a-f]{6});[^{}]*--white:\s*(#[0-9a-f]{6});[^{}]*\}/gi)];
  assert.ok(pairs.length >= 2);
  for (const [, ink, control] of pairs) assert.ok(contrast(ink, control) >= 4.5);
});

test('Clients mobile grid handles seven KPI cards and the narrow-screen action group without hiding controls', () => {
  assert.match(css, /\.app-shell \.page > \.customer-summary-grid \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.customer-summary-grid > \.customer-summary-card:last-child:nth-child\(odd\) \{\s*grid-column: 1 \/ -1;\s*display: grid/);
  assert.match(css, /\.page-header:has\(\+ \.customer-summary-grid\) \.header-actions \{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 359px\) \{\s*\.app-shell \.page-header:has\(\+ \.customer-summary-grid\) \.header-actions \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.page-header:has\(\+ \.customer-summary-grid\) \.header-actions \.btn \{\s*min-height: 44px/);
});
