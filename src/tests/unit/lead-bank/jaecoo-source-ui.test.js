const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/features/lead-bank/lead-bank-module.js'), 'utf8');
const keys = ['sui_gas_housing_society', 'bahria_town_lahore', 'jaecoo'];

function app(role) {
  const state = { role, screen: 'lead-bank' };
  const requests = [], handlers = new Map(), pending = new Map();
  const fixture = { fileName: 'fixture.xlsx', sheetName: 'Sheet1', headerRow: 3,
    summary: { total: 1, ready: 1 }, reviewRows: [] };
  const context = {
    state, window: {}, document: { addEventListener: (type, handler) => handlers.set(type, handler) },
    sessionStorage: { getItem: key => pending.get(key), setItem: (key, value) => pending.set(key, value), removeItem: key => pending.delete(key) },
    pageHeader: () => '', render() {}, showToast() {}, URLSearchParams,
    crypto: { randomUUID: () => 'synthetic-request-key' },
    FormData: class { constructor(form) { this.data = form.fields; } entries() { return Object.entries(this.data); } },
    FileReader: class { readAsDataURL() { this.result = 'data:fixture;base64,YQ=='; this.onload(); } },
    apiFetch: async (endpoint, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : undefined;
      requests.push({ endpoint, body });
      if (endpoint === '/api/agents') return { data: [{ id: 'same-team-agent', name: 'Synthetic Agent', role: 'sales_agent', status: 'active', teamId: 'team-a' }] };
      if (endpoint.endsWith('/summary')) return { data: { scope: role === 'SALES_MANAGER' ? 'team_and_bank' : 'workspace',
        tags: [{ display_name: 'Jaecoo', total: 0, claimed: 0, assigned: 0, owner_issues: 0, available: 0, under_review: 0 }],
        coverage: { eligible: 0, unclassified: 0 } } };
      if (endpoint.endsWith('/preview')) return { data: { ...fixture, sourceTagKey: body.source_tag_key } };
      if (endpoint.endsWith('/commit')) return { data: {} };
      if (endpoint.endsWith('/assign-count')) return { data: { assignedCount: body.count } };
      return { data: [] };
    }
  };
  vm.runInNewContext(source, context);
  async function dispatch(type, selector, properties = {}) {
    const target = { closest: query => query === selector ? target : null, ...properties };
    await handlers.get(type)({ target, preventDefault() {} });
  }
  return {
    state, requests, pending, html: context.window.renderLeadBank, load: context.window.loadLeadBank,
    change: (selector, properties) => dispatch('change', selector, properties),
    click: selector => dispatch('click', selector),
    assign: tag => dispatch('submit', '[data-lead-bank-assign-count]', {
      fields: { target_agent_id: 'same-team-agent', count: '1', source_tag_key: tag }
    }),
    posts: endpoint => requests.filter(item => item.endpoint === endpoint && item.body)
  };
}

test('Jaecoo is visible as an explicit source, even when empty, but does not grant import or allocation rights', async () => {
  for (const role of ['SUPER_ADMIN', 'SALES_MANAGER', 'SALES_AGENT']) {
    const a = app(role);
    await a.load();
    const html = a.html();
    if (role === 'SALES_AGENT') {
      assert.doesNotMatch(html, /Lead Bank source counts|data-lead-bank-assign-count|data-lead-bank-import-source/);
      await a.assign('jaecoo');
      assert.equal(a.posts('/api/lead-bank/assign-count').length, 0);
      continue;
    }
    const assignment = html.match(/<select name="source_tag_key"[^>]*>([\s\S]*?)<\/select>/)[1];
    for (const key of keys) assert.match(assignment, new RegExp(`value="${key}"`));
    assert.match(assignment, />Jaecoo<\/option>/);
    const importSelector = html.match(/<select data-lead-bank-import-source[^>]*>([\s\S]*?)<\/select>/);
    if (role === 'SUPER_ADMIN') {
      for (const key of keys) assert.match(importSelector[1], new RegExp(`value="${key}"`));
    } else assert.equal(importSelector, null);
    assert.match(html, /Lead Bank source counts/);
    assert.match(html, /<th scope="row">Jaecoo<\/th><td>0<\/td><td>0<\/td><td>0<\/td><td>0<\/td><td>0<\/td>/);
    assert.doesNotMatch(html, /<th scope="col">Under review<\/th>/);
    await a.assign('forged-source');
    assert.equal(a.posts('/api/lead-bank/assign-count').length, 0);
    await a.assign('jaecoo');
    assert.deepEqual(a.posts('/api/lead-bank/assign-count').map(item => item.body), [{
      target_agent_id: 'same-team-agent', count: 1, source_tag_key: 'jaecoo',
      idempotency_key: 'synthetic-request-key'
    }]);
  }
});

test('import preview and commit bind the same workbook and explicitly selected tag', async () => {
  const a = app('SUPER_ADMIN');
  const file = { name: 'fixture.xlsx' };
  await a.change('[data-lead-bank-file]', { files: [file] });
  assert.match(a.html(), /data-lead-bank-preview disabled/);
  await a.click('[data-lead-bank-preview]');
  await a.click('[data-lead-bank-stage]');
  assert.equal(a.posts('/api/lead-bank/import/preview').length, 0);
  assert.equal(a.posts('/api/lead-bank/import/commit').length, 0);
  await a.change('[data-lead-bank-import-source]', { value: 'jaecoo' });
  await a.click('[data-lead-bank-preview]');
  assert.equal(a.posts('/api/lead-bank/import/preview')[0].body.source_tag_key, 'jaecoo');
  assert.match(a.html(), /Source: Jaecoo/);
  assert.match(a.html(), /data-lead-bank-stage/);
  await a.change('[data-lead-bank-import-source]', { value: 'bahria_town_lahore' });
  assert.doesNotMatch(a.html(), /data-lead-bank-stage/);
  await a.click('[data-lead-bank-stage]');
  assert.equal(a.posts('/api/lead-bank/import/commit').length, 0);
  await a.change('[data-lead-bank-import-source]', { value: 'jaecoo' });
  await a.click('[data-lead-bank-preview]');
  await a.change('[data-lead-bank-file]', { files: [{ name: 'replacement.xlsx' }] });
  assert.doesNotMatch(a.html(), /data-lead-bank-stage/);
  await a.click('[data-lead-bank-stage]');
  assert.equal(a.posts('/api/lead-bank/import/commit').length, 0);
  await a.click('[data-lead-bank-preview]');
  await a.click('[data-lead-bank-stage]');
  assert.deepEqual(a.posts('/api/lead-bank/import/commit')[0].body, a.posts('/api/lead-bank/import/preview').at(-1).body);
  assert.equal(a.posts('/api/lead-bank/import/commit')[0].body.source_tag_key, 'jaecoo');
  assert.equal(a.state.leadBank.preview, null);
  assert.equal(a.state.leadBank.importFile, null);
});
