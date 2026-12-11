const test = require('node:test');
const assert = require('node:assert/strict');

const { createSafeQaServerEnv } = require('../../../../scripts/qa/browser-ui-check');
const { createFixturePassword } = require('../../helpers/api-test-server');

test('browser QA server environment cannot inherit production database or secret configuration', () => {
  const databaseMarker = ['postgresql:', '//production.invalid/database'].join('');
  const secretMarker = ['production', 'secret'].join('-');
  const env = createSafeQaServerEnv({
    PATH: 'qa-path',
    TEMP: 'qa-temp',
    NODE_ENV: 'production',
    NODE_OPTIONS: '--env-file=production.env',
    DATABASE_URL: databaseMarker,
    DATABASE_URL_UNPOOLED: databaseMarker,
    AUREUM_DATABASE_DRIVER: 'postgres',
    AUREUM_WORKSPACE_ID: 'production-workspace',
    AUREUM_SESSION_SECRET: secretMarker,
    N8N_WEBHOOK_SECRET: secretMarker
  }, 4199);

  assert.equal(env.PATH, 'qa-path');
  assert.equal(env.TEMP, 'qa-temp');
  assert.equal(env.NODE_ENV, 'test');
  assert.equal(env.PORT, '4199');
  assert.equal(env.DATABASE_URL, '');
  assert.equal(env.DATABASE_URL_UNPOOLED, '');
  assert.equal(env.AUREUM_DATABASE_DRIVER, 'neon');
  assert.equal(env.AUREUM_PERSISTENCE, '0');
  assert.equal(env.AUREUM_WORKSPACE_ID, 'workspace_default');
  assert.equal(env.AUREUM_TEAM_COMMUNICATION, 'false');
  assert.equal(env.VERCEL_ENV, '');
  for (const key of ['NODE_OPTIONS', 'AUREUM_SESSION_SECRET', 'N8N_WEBHOOK_SECRET']) {
    assert.equal(Object.hasOwn(env, key), false, `${key} must not reach the QA server`);
  }
});

test('dynamic test-user passwords are unique and satisfy the fixture complexity contract', () => {
  const first = createFixturePassword();
  const second = createFixturePassword();

  assert.notEqual(first, second);
  assert.ok(first.length >= 16);
  assert.match(first, /[A-Z]/);
  assert.match(first, /[a-z]/);
  assert.match(first, /\d/);
  assert.match(first, /[^A-Za-z0-9]/);
});
