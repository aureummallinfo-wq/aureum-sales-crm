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

test('count allocation requires an approved source and forwards it to the repository', async () => {
  let input;
  const api=createRelationalApi({workspaceId:'workspace', repository:{assignLeadBankCount:async(w,u,value)=>{ input=value;return {assignedCount:1}; }},
    json:(res,status,body)=>{res.status=status;res.body=body;return true;},
    safeText:(value,max)=>String(value||'').slice(0,max),readBody:async req=>req.body});
  const user={id:'admin',role:'super_admin',screen_access:['lead-bank']};
  const call=async body=>{const res={};await api.handle({method:'POST',body},res,new URL('/api/lead-bank/assign-count','http://crm.test'),user);return res;};
  const base={target_agent_id:'agent',count:1,idempotency_key:'source-request-123'};
  assert.equal((await call(base)).status,422);assert.equal(input,undefined);
  assert.equal((await call({...base,source_tag_key:'invalid'})).status,422);assert.equal(input,undefined);
  assert.equal((await call({...base,source_tag_key:'bahria_town_lahore'})).status,201);
  assert.equal(input.sourceTagKey,'bahria_town_lahore');
});
