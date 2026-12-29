'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../../..');

test('completed source label exception rejects unreviewed production provenance',
  { skip: process.platform === 'win32' ? 'Production interlock uses Linux Python; CI runs this guard suite' : false },
  () => {
    const run = spawnSync('python3', ['-B', path.join(root, 'tests/test-maintenance-completed-source-labels.py')], {
      cwd: root, encoding: 'utf8', timeout: 20000, windowsHide: true
    });
    assert.equal(run.error, undefined, run.error?.message);
    assert.equal(run.status, 0, `${run.stdout || ''}\n${run.stderr || ''}`);
    assert.match(run.stderr, /Ran [1-9]\d* tests?/);
  });
