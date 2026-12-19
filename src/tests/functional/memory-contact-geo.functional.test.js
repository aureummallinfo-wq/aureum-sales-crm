const test = require('node:test');
const assert = require('node:assert/strict');
const { startApiServer } = require('../helpers/api-test-server');

function request(api, cookie, route, method = 'GET', body) {
  return api.request(route, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

test('memory lead, customer, and Follow-ups APIs preserve canonical city and multiple phone numbers', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');

  const created = await request(api, cookie, '/api/leads', 'POST', {
    full_name: 'Multi phone QA contact',
    interested_in: 'Commercial',
    city: 'LHR',
    tags: ['Contacted'],
    phone_numbers: [
      { number: '0334 9876543', label: 'Primary mobile', is_primary: true },
      { number: '+971 50 123 4598', label: 'UAE WhatsApp', is_whatsapp: true }
    ]
  });
  assert.equal(created.response.status, 201, created.text);
  const lead = created.body.data;
  assert.equal(lead.phone, '+923349876543');
  assert.equal(lead.whatsapp_number, '+971501234598');
  assert.equal(lead.phone_country_code, 'PK');
  assert.equal(lead.city, 'Lahore');
  assert.equal(lead.city_province, 'Punjab');
  assert.equal(lead.phone_numbers.length, 2);
  assert.equal(lead.phone_numbers.filter(item => item.is_primary).length, 1);
  assert.ok(lead.customer_id, 'the tagged and assigned lead must create one linked customer');

  const customerResult = await request(api, cookie, `/api/customers/${lead.customer_id}`);
  assert.equal(customerResult.response.status, 200, customerResult.text);
  assert.deepEqual(customerResult.body.data.phone_numbers, lead.phone_numbers);
  assert.equal(customerResult.body.data.city, 'Lahore');

  const scheduled = await request(api, cookie, '/api/follow-ups', 'POST', {
    customer_id: lead.customer_id,
    assigned_agent_id: 'usr_003',
    follow_up_type: 'General Follow-up',
    due_date: '2099-08-15',
    due_time: '10:30',
    notes: 'Multiple-phone API contract'
  });
  assert.equal(scheduled.response.status, 201, scheduled.text);
  assert.equal(scheduled.body.data.phone_numbers.length, 2);
  assert.equal(scheduled.body.data.city, 'Lahore');

  const updated = await request(api, cookie, `/api/customers/${lead.customer_id}`, 'PATCH', {
    city: 'ISB',
    phone_numbers: [
      { number: '+92 334 9876543', label: 'Primary mobile', is_primary: true, is_whatsapp: true },
      { number: '+1 202 555 0118', label: 'US office' }
    ]
  });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.body.data.city, 'Islamabad');
  assert.equal(updated.body.data.phone_numbers.length, 2);
  assert.equal(updated.body.data.phone_numbers[1].country_ambiguous, true, '+1 must remain explicitly ambiguous without a declared country');

  const syncedLead = await request(api, cookie, `/api/leads/${lead.id}`);
  assert.equal(syncedLead.response.status, 200, syncedLead.text);
  assert.equal(syncedLead.body.data.city, 'Islamabad');
  assert.deepEqual(syncedLead.body.data.phone_numbers, updated.body.data.phone_numbers);

  const followUps = await request(api, cookie, '/api/follow-ups/my?page=1&pageSize=100');
  assert.equal(followUps.response.status, 200, followUps.text);
  const row = followUps.body.data.find(item => item.customer_id === lead.customer_id);
  assert.ok(row, 'the linked follow-up must be returned');
  assert.equal(row.city, 'Islamabad');
  assert.deepEqual(row.phone_numbers, updated.body.data.phone_numbers);
});

test('memory contact mutation rejects invalid and excessive phone arrays', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');

  const invalid = await request(api, cookie, '/api/leads', 'POST', {
    full_name: 'Invalid multi phone',
    interested_in: 'Commercial',
    phone_numbers: [{ number: '0300' }]
  });
  assert.equal(invalid.response.status, 422, invalid.text);
  assert.match(invalid.body.error, /incomplete|valid phone/i);

  const excessive = await request(api, cookie, '/api/leads', 'POST', {
    full_name: 'Excessive multi phone',
    interested_in: 'Commercial',
    phone_numbers: Array.from({ length: 6 }, (_, index) => ({ number: `+9233498765${50 + index}` }))
  });
  assert.equal(excessive.response.status, 422, excessive.text);
  assert.match(excessive.body.error, /no more than 5/i);
});

test('memory legacy phone edits replace the primary instead of retaining it as an alternate', async t => {
  const api = await startApiServer(t);
  const cookie = await api.login('adan@aureum.com');
  const created = await request(api, cookie, '/api/leads', 'POST', {
    full_name: 'Legacy primary edit QA',
    interested_in: 'Residential',
    phone: '0300 1112233',
    whatsapp_number: '+971 50 765 4321',
    tags: ['Contacted']
  });
  assert.equal(created.response.status, 201, created.text);

  const updated = await request(api, cookie, `/api/leads/${created.body.data.id}`, 'PATCH', { phone: '0311 4445566' });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.body.data.phone, '+923114445566');
  assert.deepEqual(updated.body.data.phone_numbers.map(entry => entry.normalized_number).sort(), ['+923114445566', '+971507654321']);
  assert.equal(updated.body.data.phone_numbers.some(entry => entry.normalized_number === '+923001112233'), false);

  const customer = await request(api, cookie, `/api/customers/${created.body.data.customer_id}`);
  assert.equal(customer.response.status, 200, customer.text);
  assert.deepEqual(customer.body.data.phone_numbers, updated.body.data.phone_numbers);

  const withoutWhatsapp = await request(api, cookie, `/api/leads/${created.body.data.id}`, 'PATCH', {
    phone_numbers: updated.body.data.phone_numbers.map(entry => ({ ...entry, is_whatsapp: false }))
  });
  assert.equal(withoutWhatsapp.response.status, 200, withoutWhatsapp.text);
  assert.equal(withoutWhatsapp.body.data.whatsapp_number, null);
  assert.equal(withoutWhatsapp.body.data.phone_numbers.some(entry => entry.is_whatsapp), false);
});
