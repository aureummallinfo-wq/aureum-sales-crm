const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryTaskRepository } = require('../../../backend/memory-task-repository');
const { startApiServer } = require('../helpers/api-test-server');

test('memory task pages count only authorized, filtered tasks and keep unpaged access', async () => {
  const users = [{ id: 'a', full_name: 'Agent A' }, { id: 'b', full_name: 'Agent B' }];
  const tasks = Array.from({ length: 13 }, (_, i) => ({ id: `a-${i}`, assigned_to: 'a', title: 'Visible', status: 'Pending', priority: 'Medium' }));
  tasks.push({ id: 'b-0', assigned_to: 'b', title: 'Private', status: 'Pending', priority: 'Medium' });
  const repo = createMemoryTaskRepository({ tasks, users, records: () => [], onChange() {}, notify() {} });
  const actor = { id: 'a', role: 'sales_agent' };
  const all = await repo.listTasks('local', actor);
  const first = await repo.listTasks('local', actor, { pagination: { page: 1, pageSize: 10, offset: 0 } });
  const second = await repo.listTasks('local', actor, { pagination: { page: 2, pageSize: 10, offset: 10 } });
  assert.equal(all.length, 13);
  assert.equal(first.rows.length, 10);
  assert.equal(second.rows.length, 3);
  assert.equal(first.meta.total, 13);
  assert.equal(first.meta.totalPages, 2);
  assert.equal(first.meta.hasNextPage, true);
  assert.equal(second.meta.hasPreviousPage, true);
  assert.deepEqual([...first.rows, ...second.rows].map(row => row.id), all.map(row => row.id));
  const filtered = await repo.listTasks('local', actor, { search: 'private', pagination: { page: 1, pageSize: 10, offset: 0 } });
  assert.equal(filtered.meta.total, 0);
  assert.deepEqual(filtered.rows, []);
});

test('sales agent can load paginated and legacy task endpoints in memory mode', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const legacy = await api.request('/api/tasks', { headers: { cookie } });
  const paged = await api.request('/api/tasks?page=1&pageSize=10', { headers: { cookie } });
  assert.equal(legacy.response.status, 200);
  assert.equal(paged.response.status, 200);
  assert.ok(Array.isArray(legacy.body.data));
  assert.ok(Array.isArray(paged.body.data));
  assert.equal(paged.body.meta.total, legacy.body.data.length);
});
