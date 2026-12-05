const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

function client(api, cookie) {
  return async (route, method = 'GET', body, expected = 200) => {
    const result = await api.request(route, { method, headers: { cookie, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(result.response.status, expected, result.text);
    return result.body;
  };
}

test('rejected profile edits are atomic through both account endpoints and both portals', async t => {
  const api = await startApiServer(t);
  for (const email of ['dua@aureum.com', 'adan@aureum.com']) {
    const request = client(api, await api.login(email));
    const before = (await request('/api/account/me/profile')).user;
    for (const route of ['/api/account/me/profile', '/api/account/me']) {
      for (const invalid of [{ fullName: '', phone: 'invalid' }, { fullName: 'Do not partially save', phone: 'invalid' }]) {
        await request(route, 'PATCH', invalid, 422);
        const after = (await request('/api/account/me/profile')).user;
        assert.equal(after.fullName, before.fullName); assert.equal(after.phone, before.phone);
      }
      const valid = (await request(route, 'PATCH', { fullName: 'Valid mock name', phone: '+923001239999', role: 'super_admin' })).user;
      assert.equal(valid.fullName, 'Valid mock name'); assert.equal(valid.role, before.role);
      await request(route, 'PATCH', { fullName: before.fullName, phone: before.phone });
    }
  }
});

test('logout revokes only the current local token and a new sign-in still works', async t => {
  const api = await startApiServer(t);
  for (const email of ['dua@aureum.com', 'adan@aureum.com']) {
    const first = client(api, await api.login(email));
    const second = client(api, await api.login(email));
    await first('/api/auth/logout', 'POST');
    await first('/api/auth/me', 'GET', undefined, 401);
    await first('/api/leads/my', 'GET', undefined, 401);
    await second('/api/auth/me');
    await client(api, await api.login(email))('/api/auth/me');
  }
});

test('retired management portals cannot access Tasks while Sales Agents retain task read access', async t => {
  const api = await startApiServer(t);
  const manager = client(api, await api.login('dua@aureum.com'));
  const agent = client(api, await api.login('adan@aureum.com'));
  await manager('/api/tasks', 'GET', undefined, 403);
  await manager('/api/tasks', 'POST', { title: 'Blocked manager task' }, 403);
  const tasks = await agent('/api/tasks');
  assert.ok(Array.isArray(tasks.data));
});
