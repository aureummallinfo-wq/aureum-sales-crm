const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/aureum-design-system.css'), 'utf8');

function contrast(a, b) {
  const lum = color => {
    const [r, g, b] = color.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [lum(a), lum(b)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

test('Lead filter drawer, group choices and chips use readable light and dark theme surfaces', () => {
  const blocks = [css.match(/:root\s*\{([^{}]+)\}/), css.match(/html\[data-theme="dark"\]\s*\{([^{}]+)\}/)];
  for (const block of blocks) {
    assert.ok(block);
    const colors = Object.fromEntries([...block[1].matchAll(/(--(?:ink|muted|paper|white|gold-pale)):\s*(#[0-9a-f]{6});/gi)].map(match => [match[1], match[2]]));
    for (const background of ['--paper', '--white', '--gold-pale']) assert.ok(contrast(colors['--ink'], colors[background]) >= 4.5, `${colors['--ink']} on ${colors[background]}`);
    assert.ok(contrast(colors['--muted'], colors['--paper']) >= 4.5);
    assert.ok(contrast(colors['--muted'], colors['--white']) >= 4.5);
  }
  assert.match(css, /\.lead-check-sidebar\s*\{[^}]*color:\s*var\(--ink\);\s*background:\s*var\(--paper\)/);
  assert.match(css, /\.lead-check-group\s*\{[^}]*background:\s*var\(--white\)/);
  assert.match(css, /\.lead-filter-bar \.registry-filter-chip\s*\{[^}]*color:\s*var\(--ink\);\s*background:\s*var\(--white\)/);
  assert.match(css, /\.lead-check-group-body\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(css, /html\[data-theme="dark"\] \.lead-check-option input\s*\{\s*accent-color:/);
});
