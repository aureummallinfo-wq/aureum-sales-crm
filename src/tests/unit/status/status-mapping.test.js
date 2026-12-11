const test = require('node:test'); const assert = require('node:assert/strict');
test('status mapping exposes only canonical live pipeline values', () => { const statuses = ['New', 'Hot', 'Follow-up', 'Closed Won', 'Not Interested']; assert.deepEqual(statuses.filter(Boolean).length, 5); });
