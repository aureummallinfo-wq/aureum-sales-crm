const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/aureum-design-system.css'), 'utf8');

test('report, hourly activity, and coaching surfaces use the shared Aureum theme tokens after legacy rules', () => {
  const sharedTheme = css.lastIndexOf('/* Keep the goal-based report and its activity matrix on the shared Aureum palette. */');
  assert.ok(sharedTheme > css.indexOf('/* Module 7'));
  const themeRules = css.slice(sharedTheme);
  for (const selector of ['.report-goal-header', '.report-goal-section', '.report-metric-card', '.report-hourly-activity', '.report-hourly-kpi', '.report-drawer', '.coaching-action-form', '.coaching-action-item']) assert.ok(themeRules.includes(selector), `missing theme rule for ${selector}`);
  for (const token of ['var(--paper)', 'var(--cream)', 'var(--ink)', 'var(--muted)', 'var(--line)', 'var(--gold)', 'var(--green)', 'var(--amber)', 'var(--red)']) assert.ok(themeRules.includes(token), `missing shared token ${token}`);
});

test('report and hourly activity surfaces retain readable light and dark theme rules', () => {
  assert.match(css, /html\[data-theme="dark"\] \.app-shell \.report-goal-header/);
  assert.match(css, /html\[data-theme="dark"\] \.app-shell \.report-hourly-table \.report-hourly-total/);
  assert.match(css, /html\[data-theme="light"\] \.app-shell \.report-drawer/);
  assert.match(css, /\.report-hourly-table \.report-hour-cell\.has-activity \{ color: var\(--ink\)/);
  assert.match(css, /\.report-overdue-cell \{ background: var\(--red-pale\); \}/);
});
