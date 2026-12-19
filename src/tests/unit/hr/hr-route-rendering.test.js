'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../../..');
const appShell = fs.readFileSync(path.join(ROOT, 'frontend/app-shell.js'), 'utf8');
const hrModule = fs.readFileSync(path.join(ROOT, 'frontend/features/hr/hr-module.js'), 'utf8');

test('the shell recognizes every HR route before authentication boot', () => {
  assert.match(appShell, /const HR_ROUTE_PATHS = Object\.freeze/);
  assert.match(appShell, /'hr-overview': '\/hr'/);
  assert.match(appShell, /'hr-employees': '\/hr\/employees'/);
  assert.match(appShell, /'hr-payroll': '\/hr\/payroll'/);
  assert.match(appShell, /'hr-devices': '\/hr\/devices'/);
  assert.match(appShell, /window\.AureumHrRouteRegistry\?\.paths \|\| \{\}/);
  assert.match(appShell, /window\.AureumHrRouteRegistry = Object\.freeze/);
});

test('an HR deep link cannot fall back to Sales Dashboard while its renderer initializes', () => {
  assert.match(appShell, /HR_SCREEN_IDS\.includes\(state\.screen\)/);
  assert.match(appShell, /Preparing HR workspace/);
  assert.match(appShell, /const contentRenderer = typeof window\.renderPortalContent === 'function'/);
});

test('the shell maps every HR URL to its HR screen before feature modules load', () => {
  const start = appShell.indexOf('// HR routes must be known');
  const end = appShell.indexOf('const API_REQUEST_TIMEOUT_MS', start);
  const contract = appShell.slice(start, end);
  const context = { window: { location: { pathname: '/dashboard', search: '' } }, URLSearchParams, Object, String };
  const routes = vm.runInNewContext(`${contract}\n({ routePaths, routeScreenForLocation, HR_SCREEN_IDS })`, context);

  assert.equal(routes.HR_SCREEN_IDS.length, 12);
  for (const screen of routes.HR_SCREEN_IDS) {
    const url = routes.routePaths[screen];
    context.window.location.pathname = url;
    assert.equal(routes.routeScreenForLocation(), screen, `${url} should open ${screen}`);
  }
});

test('the HR feature delegates rendering to the shell and never replaces navigation', () => {
  assert.match(hrModule, /function renderHrPortal\(\)/);
  assert.match(hrModule, /window\.render\(\)/);
  assert.match(hrModule, /window\.AureumHrRouteRegistry\?\.paths/);
  assert.doesNotMatch(hrModule, /\brenderApp\s*\(/);
  assert.doesNotMatch(hrModule, /window\.navigate\s*=/);
});
