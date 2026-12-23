const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const runtime = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/reports-users-runtime.js'), 'utf8');
const css = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/shared/data-grid.css'), 'utf8');
const kpi = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/reports/kpi-report-module.js'), 'utf8');
const kpiCss = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/reports/kpi-report.css'), 'utf8');

test('primary Activity and KPI tables have named, keyboard-focusable scroll regions and visible scroll cues', () => {
  const region = runtime.match(/<div class="table-wrap report-hourly-table-wrap report-scroll-region" role="region" aria-label="[^"]+" tabindex="0">[^]*?<table class="report-hourly-table report-hourly-table--summary">/);
  assert.ok(region, 'Activity hourly matrix');
  assert.match(region[0], /class="report-scroll-cue" aria-hidden="true"/);
  assert.match(region[0], /Scroll to see all columns/);
  // The dedicated KPI module replaced the old report-goal-table markup.
  // Its focusable, labelled matrix uses a styled scrollbar as the visible cue.
  assert.match(runtime, /return window\.AureumKpiReport\.render\(kpiReportHost\(\)\)/);
  assert.match(kpi, /<div class="akpi-scroll akpi-matrix-scroll" tabindex="0" aria-label="KPI matrix, scroll horizontally if needed"><table class="akpi-table">/);
  assert.match(kpiCss, /\.aureum-kpi \.akpi-matrix-scroll\s*\{[^}]*scrollbar-width:thin;[^}]*scrollbar-color:/);
});
test('only the analytical report matrices keep comparison columns and independent scroll containment', () => {
  const goal4 = css.slice(css.indexOf('/* Goal 4: primary analytical report'));
  assert.match(goal4, /\.report-scroll-region\s*\{[^}]*max-width:\s*100%[^}]*overflow:\s*auto/);
  assert.match(goal4, /\.report-scroll-region:focus-visible/);
  assert.match(goal4, /\.report-goal-table\s*\{\s*min-width:\s*1100px;/);
  assert.match(goal4, /\.report-hourly-table--summary\s*\{\s*min-width:\s*720px;/);
  assert.match(goal4, /thead th\s*\{[^}]*position:\s*sticky;\s*top:\s*0/);
  assert.match(goal4, /tfoot :is\(th, td\)\s*\{[^}]*position:\s*sticky;\s*bottom:\s*0/);
  assert.match(kpiCss, /\.aureum-kpi \.akpi-scroll\s*\{[^}]*overflow:\s*auto[^}]*max-width:\s*100%[^}]*overscroll-behavior:\s*contain/);
  assert.match(kpiCss, /\.akpi-scroll:focus-visible\s*\{[^}]*outline:/);
  assert.match(kpiCss, /\.aureum-kpi \.akpi-table\s*\{[^}]*min-width:\s*100%[^}]*width:\s*max-content/);
  assert.match(kpiCss, /\.akpi-table thead\s*\{[^}]*position:\s*sticky;\s*top:\s*0/);
  assert.match(kpiCss, /\.akpi-table tfoot\s*\{[^}]*position:\s*sticky;\s*bottom:\s*0/);
  assert.match(kpiCss, /\.akpi-table \.akpi-agent-col\s*\{[^}]*position:\s*sticky;\s*left:\s*0/);
  assert.doesNotMatch(kpiCss, /\.akpi-table\s*\{[^}]*display:\s*block/);
  assert.doesNotMatch(css, /:is\(\.report-goal-table, \.users-table-wrap > table\)\s*\{\s*display:\s*block/);
  assert.doesNotMatch(css, /\.report-hourly-table--summary\s*\{\s*display:\s*block/);
  assert.match(css, /@container \(max-width: 960px\)\s*\{\s*\.app-shell \.users-table-wrap > table\s*\{\s*display:\s*block/);
  assert.match(css, /@container \(max-width: 820px\)\s*\{\s*\.app-shell \.report-detail-table > table\s*\{\s*display:\s*block/);
});
