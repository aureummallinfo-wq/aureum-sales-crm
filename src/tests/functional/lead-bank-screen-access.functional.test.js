const test = require('node:test');
const assert = require('node:assert/strict');
const { createRelationalApi } = require('../../../backend/db/relational-api');

test('Lead Bank search follows Sales Agent screen access and remains unavailable to HR', async () => {
  let calls = 0;
  const api = createRelationalApi({
    workspaceId: 'test-workspace',
    repository: { searchLeadBank: async () => { calls += 1; return []; } },
    safeText: (value, max) => String(value || '').slice(0, max),
    json: (res, status, body) => { Object.assign(res, { status, body }); return true; }
  });
  async function search(user) {
    const res = {};
    await api.handle({ method: 'GET' }, res, new URL('/api/lead-bank/search?q=03001234567', 'http://crm.test'), user);
    return res;
  }
  const agent = { id: 'agent', role: 'sales_agent', screen_access: ['dashboard', 'lead-bank'] };
  assert.equal((await search(agent)).status, 200);
  assert.equal(calls, 1);
  assert.equal((await search({ ...agent, screen_access: ['dashboard'] })).status, 403);
  assert.equal((await search({ id: 'hr', role: 'hr', screen_access: ['lead-bank'] })).status, 403);
  assert.equal(calls, 1);
});
