const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

test('Follow-up detail exposes a stable, read-only Lead Source context', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('waqas@aureum.com');
  const request = () => api.request('/api/follow-ups/followup_001', { headers: { cookie } });

  const first = await request();
  assert.equal(first.response.status, 200, first.text);
  assert.equal(first.body.lead_source_context.origin, 'website');
  assert.equal(first.body.lead_source_context.origin_label, 'Website');
  assert.equal(first.body.lead_source_context.lead_and_contact.full_name, 'Ahmed Khan');
  assert.equal(first.body.lead_source_context.qualification.interested_in, '1 Bed Apartment');
  assert.equal(first.body.lead_source_context.crm_processing.crm_lead_id, 'lead_001');
  assert.deepEqual(first.body.lead_source_context.capabilities, { has_payload: false, can_view_payload: false, payload_redacted: true });

  const second = await request();
  assert.equal(second.response.status, 200, second.text);
  assert.equal(second.body.data.updated_at, first.body.data.updated_at);
  assert.deepEqual(second.body.lead_source_context, first.body.lead_source_context);
});
