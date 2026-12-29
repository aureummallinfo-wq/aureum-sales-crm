const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../../..');
const frontend = name => fs.readFileSync(path.join(ROOT, 'frontend', name), 'utf8');
const theme = frontend('aureum-brand-theme.css');
const sales = frontend('aureum-brand-sales.css');

const required = [
  'canvas', 'sidebar', 'panel', 'raised', 'input', 'table-head', 'text', 'muted',
  'border', 'control-border', 'primary', 'on-primary', 'accent', 'selected-bg',
  'selected-text', 'selected-border', 'hover', 'focus', 'gold', 'info-bg',
  'info-text', 'success-bg', 'success-text', 'warning-bg', 'warning-text',
  'danger-bg', 'danger-text', 'neutral-bg', 'neutral-text',
];
const chart = ['primary', 'secondary', 'tertiary', 'quaternary', 'success', 'warning', 'danger'];

// These contracts intentionally test declarations rather than requiring a
// particular selector order, whitespace, or exact palette hex values.
// This small extractor is sufficient for the flat declaration blocks under
// test; it is not a general CSS parser or a replacement for browser QA.
function cssRules(css) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => {
      const declarations = Object.fromEntries(body.split(';').flatMap(part => {
        const colon = part.indexOf(':');
        if (colon < 0) return [];
        return [[part.slice(0, colon).trim(), part.slice(colon + 1).trim()]];
      }));
      return { selector: selector.trim(), declarations };
    });
}
const themeRules = cssRules(theme);
const salesRules = cssRules(sales);
const declaration = (rule, property) => rule.declarations[property]?.replace(/\s*!important\s*$/i, '').replace(/\s+/g, '');
const token = name => `--brand-${name}`;
const uses = (rule, property, name) => declaration(rule, property) === `var(${token(name)})`;
const backgroundUses = (rule, name) => uses(rule, 'background', name) || uses(rule, 'background-color', name);

function paletteFor(mode) {
  const match = themeRules.find(rule =>
    /^#[\da-f]{6}$/i.test(rule.declarations[token('canvas')] || '') &&
    (mode === 'light'
      ? rule.selector.includes(':root')
      : /\[data-theme\s*=\s*["']?dark["']?\]/i.test(rule.selector)));
  assert.ok(match, `${mode} palette is defined on the theme root`);
  return Object.fromEntries(Object.entries(match.declarations)
    .filter(([key]) => key.startsWith('--brand-'))
    .map(([key, value]) => [key.slice('--brand-'.length), value]));
}

function luminance(hex) {
  assert.match(hex, /^#[\da-f]{6}$/i, 'palette contrast needs a six-digit colour');
  const [r, g, b] = hex.slice(1).match(/../g).map(part => parseInt(part, 16) / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + .05) / (values[1] + .05);
}
function checkContrast(palette, fg, bg, minimum, mode) {
  const ratio = contrast(palette[fg], palette[bg]);
  assert.ok(ratio >= minimum,
    `${mode}: ${fg} ${palette[fg]} on ${bg} ${palette[bg]} is ${ratio.toFixed(2)}:1; needs ${minimum}:1`);
}

for (const mode of ['light', 'dark']) {
  test(`${mode} Aureum brand tokens provide readable text, actionable controls, selection and semantic states`, () => {
    const palette = paletteFor(mode);
    for (const name of [...required, ...chart.map(name => `chart-${name}`)]) {
      assert.match(palette[name] || '', /^#[\da-f]{6}$/i, `${mode} defines ${token(name)}`);
    }
    assert.notEqual(palette.primary.toLowerCase(), palette.gold.toLowerCase(), 'ordinary primary actions are not premium gold');
    for (const bg of ['canvas', 'panel', 'raised', 'input', 'table-head', 'hover']) {
      checkContrast(palette, 'text', bg, 4.5, mode);
      checkContrast(palette, 'muted', bg, 4.5, mode);
    }
    for (const bg of ['canvas', 'panel', 'input']) {
      checkContrast(palette, 'control-border', bg, 3, mode);
      checkContrast(palette, 'focus', bg, 3, mode);
      checkContrast(palette, 'accent', bg, 4.5, mode);
    }
    checkContrast(palette, 'selected-text', 'selected-bg', 4.5, mode);
    checkContrast(palette, 'selected-border', 'selected-bg', 3, mode);
    checkContrast(palette, 'on-primary', 'primary', 4.5, mode);
    for (const name of ['info', 'success', 'warning', 'danger', 'neutral']) {
      checkContrast(palette, `${name}-text`, `${name}-bg`, 4.5, mode);
    }
  });

  test(`${mode} dashboard series resolve to distinguishable chart tokens with adequate panel contrast`, () => {
    const palette = paletteFor(mode);
    assert.equal(new Set(chart.map(name => palette[`chart-${name}`]?.toLowerCase())).size, chart.length,
      'each chart colour must be distinguishable by its own value');
    for (const name of chart) checkContrast(palette, `chart-${name}`, 'panel', 3, mode);
  });
}

test('shared theme adapts existing component tokens without replacing the intentional warning/success/danger semantics', () => {
  const aliases = themeRules.find(rule =>
    rule.selector.includes('.app-shell') &&
    declaration(rule, '--ink') === 'var(--brand-text)' &&
    declaration(rule, '--paper') === 'var(--brand-panel)');
  assert.ok(aliases, 'legacy aliases are applied inside the app shell as well as the theme root');
  for (const [old, current] of Object.entries({
    '--cream': 'canvas', '--white': 'input', '--muted': 'muted',
    '--gold': 'accent', '--gold-pale': 'selected-bg', '--selection-pale': 'selected-bg',
    '--ui-control-border': 'control-border', '--ui-focus-ring': 'focus',
    '--green': 'success-text', '--red': 'danger-text', '--amber': 'warning-text',
    '--crm-row-selected': 'selected-bg',
  })) assert.ok(uses(aliases, old, current), `${old} resolves to ${token(current)}`);
});

test('Lead status facets and the neutral Follow-up filter share the same selected blue contract', () => {
  for (const component of ['.lead-status-facet-list', '.followup-choice-chip']) {
    const selectedRule = salesRules.find(rule =>
      rule.selector.includes(component) &&
      /aria-pressed\s*=\s*["']?true|\.is-selected|\.is-active/.test(rule.selector) &&
      uses(rule, 'color', 'selected-text') &&
      backgroundUses(rule, 'selected-bg') &&
      uses(rule, 'border-color', 'selected-border'));
    assert.ok(selectedRule, `${component} selected state uses the shared foreground, surface and border`);
  }
});

test('Lead filter visually hidden labels remain available to assistive technology and visible focus is themed', () => {
  const hidden = themeRules.find(rule => rule.selector === '.sr-only');
  assert.ok(hidden, 'shared stylesheet includes the screen-reader-only utility');
  assert.equal(declaration(hidden, 'position'), 'absolute');
  assert.equal(declaration(hidden, 'width'), '1px');
  assert.notEqual(declaration(hidden, 'display'), 'none');
  assert.notEqual(declaration(hidden, 'visibility'), 'hidden');
  const focus = themeRules.find(rule =>
    rule.selector.includes(':focus-visible') && /var\(--brand-focus\)/.test(rule.declarations.outline || ''));
  assert.ok(focus, 'shared keyboard focus uses the central accessible focus token');
});

function localStylesheets(index) {
  const attribute = (tag, name) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return [...index.matchAll(/<link\b[^>]*>/gi)].flatMap(([tag]) => {
    const rel = attribute(tag, 'rel');
    const href = attribute(tag, 'href');
    if (!rel || !href || !(rel[1] || rel[2]).split(/\s+/).includes('stylesheet')) return [];
    const src = href[1] || href[2];
    return /^\//.test(src) && !/^\/\//.test(src) ? [src.replace(/^\/+/, '').split(/[?#]/, 1)[0]] : [];
  });
}

test('index loads the shared theme after legacy styles and every feature/navigation adapter after the shared theme', () => {
  const styles = localStylesheets(frontend('index.html'));
  const indexOf = file => {
    assert.equal(styles.filter(name => name === file).length, 1, `${file} is linked once`);
    return styles.indexOf(file);
  };
  const shared = indexOf('aureum-brand-theme.css');
  for (const legacy of [
    'aureum-design-system.css', 'shared/pagination.css', 'ui-foundation.css',
    'module11-webhooks.css', 'meta-intake.css', 'features/lead-bank/lead-bank.css',
    'shared/data-grid.css', 'features/reports/kpi-report.css', 'features/hr/hr-premium.css',
  ]) assert.ok(indexOf(legacy) < shared, `${legacy} loads before the brand theme`);

  const salesIndex = indexOf('aureum-brand-sales.css');
  const adminIndex = indexOf('aureum-brand-admin.css');
  assert.ok(salesIndex > shared && adminIndex > shared, 'sales and admin adapters load after shared tokens');
  const navigation = 'aureum-brand-navigation.css';
  assert.ok(indexOf(navigation) > Math.max(shared, salesIndex, adminIndex), 'navigation adapter loads after theme and other adapters');
});
