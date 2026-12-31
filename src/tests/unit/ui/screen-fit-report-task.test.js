const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('report matrices grow with their rows and retain horizontal scrolling', () => {
  const kpi = read('frontend/features/reports/kpi-report.css');
  const grid = read('frontend/shared/data-grid.css');
  assert.match(kpi, /\.akpi-matrix-scroll\s*\{\s*max-height:\s*none;/);
  assert.match(kpi, /\.akpi-scroll\s*\{\s*overflow:\s*auto;/);
  assert.match(grid, /\.report-scroll-region\s*\{[^}]*max-height:\s*none;\s*overflow:\s*auto;/);
});

test('task row actions stay at the visible edge of their scrollable table', () => {
  const tasks = read('frontend/features/tasks/tasks-module.js');
  const css = read('frontend/shared/data-grid.css');
  assert.match(tasks, /class="table-wrap task-table-wrap"/);
  assert.match(css, /\.task-table-wrap :is\(th, td\):last-child\s*\{[^}]*position:\s*sticky;[^}]*right:\s*0;/);
});
