'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../db/migrations/051_hr_screen_access_control.sql'), 'utf8');
const complianceMigration = fs.readFileSync(path.resolve(__dirname, '../../../../db/migrations/054_hr_compliance_register.sql'), 'utf8');
const assetsMigration = fs.readFileSync(path.resolve(__dirname, '../../../../db/migrations/055_hr_assets_handover.sql'), 'utf8');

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

test('Compliance migration keeps sensitive files out of the CRM and grants only the new HR screen', () => {
  assert.match(complianceMigration, /CREATE TABLE IF NOT EXISTS crm\.hr_compliance_documents/i);
  assert.match(complianceMigration, /storage_reference text/i);
  assert.match(complianceMigration, /"hr-compliance"/i);
  assert.match(complianceMigration, /user_record\.role_key = 'hr'/i);
  assert.doesNotMatch(complianceMigration, /DROP\s+TABLE|TRUNCATE\s+TABLE|DELETE\s+FROM/i);
  assert.doesNotMatch(complianceMigration, /bytea|public_url|identity_number/i);
});

test('Asset migration keeps handovers tenant-safe, lifecycle-bound, and free of credential storage', () => {
  assert.match(assetsMigration, /CREATE TABLE IF NOT EXISTS crm\.hr_assets/i);
  assert.match(assetsMigration, /CREATE TABLE IF NOT EXISTS crm\.hr_asset_assignments/i);
  assert.match(assetsMigration, /lower\(asset_tag\)/i);
  assert.match(assetsMigration, /FOREIGN KEY \(workspace_id, asset_id\)/i);
  assert.match(assetsMigration, /FOREIGN KEY \(workspace_id, employee_id\)/i);
  assert.match(assetsMigration, /status = 'Assigned' AND returned_on IS NULL/i);
  assert.match(assetsMigration, /guard_hr_asset_assignment_history/i);
  assert.match(assetsMigration, /"hr-assets"/i);
  assert.match(assetsMigration, /does not hold passwords, SIM PINs,\s*-- device contents/i);
  assert.doesNotMatch(assetsMigration, /password_hash|identity_number|public_url/i);
});

