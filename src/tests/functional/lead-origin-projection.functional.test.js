const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRelationalApi } = require('../../../backend/db/relational-api');
const { leadOriginRecord } = require('../../../backend/lead-origin');
const statusTags = require('../../../frontend/shared/crm-status-tags');
const { projectNewLead } = require('../../../backend/lead-new-lifecycle');
const { leadCityDisplay } = require('../../../backend/lead-city-filter');

function actualProjection() {
  const server = fs.readFileSync(path.join(__dirname, '../../../backend/crm-api-server.js'), 'utf8');
  const start = server.indexOf('function leadView(lead) {');
  const end = server.indexOf('\nfunction memoryLeadInterest(', start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    statusTags, leadOriginRecord, leadCityDisplay, NEON_SQL: true, customers: [], teams: [],
    NEON_REPOSITORY: true, memoryNewProjection: projectNewLead, memoryNeedsAction: () => false, memoryContactView: () => ({})
  });
  vm.runInContext(server.slice(start, end), context);
  return { leadView: context.leadView, memoryLeadOrigin: context.memoryLeadOrigin };
}

test('Leads API preserves Lead Bank origin instead of treating membership IDs as Meta', async () => {
  const { leadView, memoryLeadOrigin } = actualProjection();
  const bank = { id: 'bank', status: 'New', tags: [], external_source: 'lead-bank',
    external_lead_id: 'S-3500', lead_origin: 'lead_bank', lead_origin_label: 'Lead Bank',
    is_meta_lead: false, lead_source: 'Lead Bank' };
  const meta = { id: 'meta', status: 'New', tags: [], external_source: 'meta',
    external_lead_id: 'fb-123', lead_origin: 'meta', lead_origin_label: 'Meta Lead Ads',
    is_meta_lead: true, lead_source: 'Facebook' };
  const manual = { id: 'manual', status: 'New', tags: [], lead_source: 'Manual Entry' };
  for (const record of [bank, { ...bank, external_source: 'Lead Bank' }, { ...bank, external_source: 'lead_bank' }]) {
    assert.equal(memoryLeadOrigin(record).lead_origin, 'lead_bank');
    assert.equal(memoryLeadOrigin(record).is_meta_lead, false);
  }
  const bankWithMetaLikeEvidence = { ...bank, is_meta_lead: true, meta_attribution: { form_id: 'retained-historical-form' } };
  assert.equal(memoryLeadOrigin(bankWithMetaLikeEvidence).lead_origin, 'lead_bank');
  assert.equal(leadView({ ...bankWithMetaLikeEvidence }).meta_attribution.form_id, 'retained-historical-form');
  assert.equal(memoryLeadOrigin(meta).lead_origin, 'meta');
  assert.equal(memoryLeadOrigin(manual).lead_origin, 'manual');
  const repository = { listLeads: async ({ origin }) => [bank, meta, manual].filter(row => !origin || row.lead_origin === origin) };
  const api = createRelationalApi({ repository, workspaceId: 'workspace', leadView,
    json: (res, status, body) => { Object.assign(res, { status, body }); return true; } });
  const response = {};
  await api.handle({ method: 'GET' }, response, new URL('/api/leads?origin=lead_bank', 'http://crm.test'), { id: 'admin', role: 'super_admin' });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].lead_origin, 'lead_bank');
  assert.equal(response.body.data[0].lead_origin_label, 'Lead Bank');
  assert.equal(response.body.data[0].is_meta_lead, false);
  assert.equal(response.body.data[0].lead_source, 'Lead Bank');
});
