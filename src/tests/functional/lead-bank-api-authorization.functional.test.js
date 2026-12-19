const test = require('node:test');
const assert = require('node:assert/strict');
const { createRelationalApi } = require('../../../backend/db/relational-api');

function createApi(listLeadBankImportBatches) {
  return createRelationalApi({
    repository: { listLeadBankImportBatches },
    workspaceId: 'lead-bank-access-test',
    json(res, status, body) {
      res.status = status;
      res.body = body;
      return true;
    }
  });
}

async function getImportBatches(api, user) {
  const response = {};
  await api.handle(
    { method: 'GET' },
    response,
    new URL('/api/lead-bank/import-batches', 'http://crm.test'),
    user
  );
  return response;
}

test('Lead Bank batch metadata requires Super Admin even with Lead Bank screen access', async () => {
  let calls = 0;
  const api = createApi(async () => {
    calls += 1;
    return [{ id: 'batch-private', source_sha256: 'sensitive' }];
  });

  const agent = await getImportBatches(api, {
    id: 'agent-a',
    role: 'sales_agent',
    screen_access: ['lead-bank']
  });
  assert.equal(agent.status, 403);
  assert.equal(calls, 0);

  const admin = await getImportBatches(api, {
    id: 'admin-a',
    role: 'super_admin',
    screen_access: ['lead-bank']
  });
  assert.equal(admin.status, 200);
  assert.equal(calls, 1);
});
