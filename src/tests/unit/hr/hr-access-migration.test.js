'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../db/migrations/051_hr_screen_access_control.sql'), 'utf8');

test('HR access migration is additive, role-scoped, and idempotent', () => {
  assert.match(source, /UPDATE crm\.users AS user_record/i);
  assert.match(source, /user_record\.role_key = 'hr'/i);
  assert.match(source, /jsonb_array_elements_text/i);
  assert.match(source, /SELECT DISTINCT permission/i);
  assert.match(source, /NOT user_record\.screen_access @>/i);
  assert.match(source, /"hr-payroll"/i);
  assert.match(source, /"hr-devices"/i);
  assert.doesNotMatch(source, /\bDELETE\b|\bDROP\b|\bTRUNCATE\b/i);
});

