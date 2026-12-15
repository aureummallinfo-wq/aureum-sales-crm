const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { startApiServer } = require('../helpers/api-test-server');
const { createSqlAffiliateStore, createAffiliateApi, maskPhone } = require('../../../backend/affiliate-portal');

const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const withCookie = (cookie, options = {}) => ({ ...options, headers: { ...(options.headers || {}), cookie } });

test('admin manages partners and a partner login sees only its own masked records', async t => {
  const api = await startApiServer(t);
  const admin = await api.login('waqas@aureum.com');

  const list = await api.request('/api/affiliates', withCookie(admin));
  assert.equal(list.response.status, 200);
  assert.equal(list.body.summary.total, 84);
  assert.equal(list.body.summary.by_category['Top seller'], 9);

  const created = await api.request('/api/affiliates', withCookie(admin, json({ name: 'Fixture Realty', category: 'Active partner', rebate_percent: 2, office_location: 'Gulberg' })));
  assert.equal(created.response.status, 201);
  const affiliateId = created.body.data.id;
  const duplicate = await api.request('/api/affiliates', withCookie(admin, json({ name: 'fixture realty' })));
  assert.equal(duplicate.response.status, 409);

  const deal = await api.request(`/api/affiliates/${affiliateId}/deals`, withCookie(admin, json({ client_name: 'Won Client', client_phone: '03001234567', property_type: 'Shop', amount: 1000000, stage: 'Won' })));
  assert.equal(deal.response.status, 201);
  assert.equal(deal.body.data.rebate_amount, 20000);
  await api.request(`/api/affiliates/${affiliateId}/leads`, withCookie(admin, json({ full_name: 'Shared Lead', phone: '03219876543' })));
  const member = await api.request(`/api/affiliates/${affiliateId}/members`, withCookie(admin, json({ full_name: 'Fixture Manager', email: 'manager@fixture.test', password: 'Partner@1234' })));
  assert.equal(member.response.status, 201);

  // Sales managers can read the registry but not create partners.
  const manager = await api.login('dua@aureum.com');
  assert.equal((await api.request('/api/affiliates', withCookie(manager))).response.status, 200);
  assert.equal((await api.request('/api/affiliates', withCookie(manager, json({ name: 'Nope' })))).response.status, 403);
  // Sales agents cannot see partners at all.
  const agent = await api.login('saqib@aureum.com');
  assert.equal((await api.request('/api/affiliates', withCookie(agent))).response.status, 403);

  // The partner must change the temporary password first.
  let partner = await api.login('manager@fixture.test', 'Partner@1234');
  assert.equal((await api.request('/api/my-affiliate', withCookie(partner))).response.status, 403);
  const changed = await api.request('/api/account/change-password', withCookie(partner, json({ currentPassword: 'Partner@1234', current_password: 'Partner@1234', newPassword: 'Partner@5678', new_password: 'Partner@5678', confirmPassword: 'Partner@5678', confirm_password: 'Partner@5678' })));
  assert.equal(changed.response.status, 200, changed.text);
  partner = await api.login('manager@fixture.test', 'Partner@5678');

  const portal = await api.request('/api/my-affiliate', withCookie(partner));
  assert.equal(portal.response.status, 200);
  assert.equal(portal.body.data.id, affiliateId);
  assert.equal(portal.body.data.kpis.revenue, 1000000);
  assert.equal(portal.body.data.kpis.rebate_pending, 20000);
  const leads = await api.request('/api/my-affiliate/leads', withCookie(partner));
  assert.equal(leads.body.data.length, 1);
  assert.equal(leads.body.data[0].phone, '••••• 76543');
  const deals = await api.request('/api/my-affiliate/deals', withCookie(partner));
  assert.equal(deals.body.data[0].client_phone, '••••• 34567');

  // Partners may refer a lead but cannot set Aureum-owned fields.
  const referred = await api.request('/api/my-affiliate/leads', withCookie(partner, json({ full_name: 'New Referral', phone: '03001112223', status: 'Converted' })));
  assert.equal(referred.response.status, 201);
  assert.equal(referred.body.data.status, 'New');
  const stageChange = await api.request(`/api/my-affiliate/deals/${deal.body.data.id}`, withCookie(partner, { ...json({ stage: 'Lost' }), method: 'PATCH' }));
  assert.equal(stageChange.response.status, 403);

  // Partners are confined to the portal API.
  for (const route of ['/api/leads', '/api/customers', '/api/follow-ups', '/api/users', '/api/affiliates', '/api/reports/summary']) {
    assert.equal((await api.request(route, withCookie(partner))).response.status, 403, route);
  }
  const users = await api.request('/api/users', withCookie(admin));
  assert.equal(users.body.data.some(user => user.email === 'manager@fixture.test'), false);
});

test('SQL store keeps partner data inside its workspace and affiliate', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const read = file => fs.readFileSync(path.join(__dirname, '../../../db/migrations', file), 'utf8').replace('CREATE EXTENSION IF NOT EXISTS pgcrypto;', '');
  await db.exec(read('002_production_crm_schema.sql'));
  await db.exec(read('017_staff_positions.sql'));
  const sql = { query: async (text, params) => (await db.query(text, params)).rows };
  const [workspace] = await sql.query("INSERT INTO crm.workspaces (name, legacy_id) VALUES ('Main','workspace_default') RETURNING id");
  const [other] = await sql.query("INSERT INTO crm.workspaces (name, legacy_id) VALUES ('Other','other') RETURNING id");
  await db.exec(read('044_affiliate_portal.sql'));
  await db.exec(read('044_affiliate_portal.sql'));
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM crm.affiliates WHERE workspace_id = $1', [workspace.id]))[0].n, 84);

  const [user] = await sql.query("INSERT INTO crm.users (workspace_id, legacy_id, email, full_name, password_hash, role_key) VALUES ($1,'usr_p','p@x.test','Partner','x','affiliate_manager') RETURNING id", [workspace.id]);
  const store = createSqlAffiliateStore(sql);
  const [first, second] = await store.listAffiliates(workspace.id);
  await store.addMember(workspace.id, first.id, user.id, 'manager');
  assert.equal((await store.membershipForUser(workspace.id, user.id)).affiliate_id, first.id);
  assert.equal(await store.membershipForUser(other.id, user.id), null);

  const deal = await store.createRecord(workspace.id, 'deals', first.id, { client_name: 'A', amount: 500, stage: 'Won' }, user.id);
  assert.equal((await store.listRecords(workspace.id, 'deals', first.id)).length, 1);
  assert.equal((await store.listRecords(workspace.id, 'deals', second.id)).length, 0);
  assert.equal(await store.updateRecord(workspace.id, 'deals', second.id, deal.id, { stage: 'Lost' }), null);
  assert.equal((await store.updateRecord(workspace.id, 'deals', first.id, deal.id, { rebate_status: 'Cleared' })).rebate_status, 'Cleared');
  await assert.rejects(store.createAffiliate(workspace.id, { name: first.name.toUpperCase() }), error => error.status === 409);
  assert.equal(await store.getAffiliate(workspace.id, 'not-a-uuid'), null);

  // The API layer validates enum values before they reach SQL.
  const responses = [];
  const api = createAffiliateApi({ store, json: (_res, status, body) => responses.push({ status, body }), readBody: async () => ({ client_name: 'B', stage: 'Sold' }) });
  await api.handle({ method: 'POST' }, {}, new URL(`http://x/api/affiliates/${first.id}/deals`), { role: 'super_admin', id: 'usr_001' }, workspace.id);
  assert.equal(responses[0].status, 422);
  assert.equal(maskPhone('+92 300 1234567'), '••••• 34567');
});
