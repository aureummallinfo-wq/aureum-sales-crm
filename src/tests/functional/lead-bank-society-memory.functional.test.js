const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

test('memory Lead Bank society catalog retains approved zero-match options without widening lead scope', async t => {
  const api = await startApiServer(t, { env: { DATABASE_URL_UNPOOLED: '', EXPO_PUSH_ENABLED: 'false', CRM_READINESS: '0' } });
  const agent = await api.login('adan@aureum.com');
  const otherAgent = await api.login('saqib@aureum.com');
  const admin = await api.login('waqas@aureum.com');
  const request = (route, cookie, method = 'GET', body) => api.request(route, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const get = async (cookie, route) => {
    const reply = await request(route, cookie);
    assert.equal(reply.response.status, 200, reply.text);
    return reply.body;
  };
  async function create(cookie, suffix, phone) {
    const reply = await request('/api/leads', cookie, 'POST', {
      full_name: `Society Catalog QA ${suffix}`,
      phone, city: 'Lahore', area: 'Bahria Town Lahore', lead_source: 'Website', interested_in: 'Apartment'
    });
    assert.equal(reply.response.status, 201, reply.text);
    return reply.body.data.id;
  }
  const ownId = await create(agent, 'Own', '+923095890001');
  const otherId = await create(otherAgent, 'Other', '+923095890002');
  const expected = [
    { key: 'bahria_town_lahore', label: 'Bahria Town Lahore' },
    { key: 'jaecoo', label: 'Jaecoo' },
    { key: 'sui_gas_housing_society', label: 'Sui Gas Housing Society' }
  ];
  const search = 'q=Society+Catalog+QA&page=1&pageSize=10';
  const own = await get(agent, `/api/leads/my?${search}`);
  assert.deepEqual(own.data.map(row => row.id), [ownId]);
  assert.deepEqual(own.meta.filters.societySources, expected);
  const all = await get(admin, `/api/leads?${search}`);
  assert.deepEqual(new Set(all.data.map(row => row.id)), new Set([ownId, otherId]));
  assert.deepEqual(all.meta.filters.societySources, expected);
  for (const { key } of expected) {
    const empty = await get(agent, `/api/leads/my?${search}&origin=lead_bank&societySource=${key}`);
    assert.deepEqual(empty.data, []);
    assert.equal(empty.meta.total, 0, 'manual records are not society-source bank leads even if the area name matches');
    assert.deepEqual(empty.meta.filters.societySources, expected, 'selection cannot remove a registered zero-match option');
    const union = await get(agent, `/api/leads/my?${search}&origin=manual&origin=lead_bank&societySource=${key}`);
    assert.deepEqual(union.data.map(row => row.id), [ownId], "society refinement preserves the other origin without sharing another agent's lead");
  }
});
