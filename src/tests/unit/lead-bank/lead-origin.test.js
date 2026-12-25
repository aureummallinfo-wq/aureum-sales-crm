const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { metaAttributionRecord, leadOriginRecord, sqlLeadBankSource, sqlMetaOrigin } = require('../../../../backend/lead-origin');

test('Lead Bank membership IDs never establish Meta attribution', () => {
  for (const external_source of ['lead-bank', 'Lead Bank', 'lead_bank']) {
    const metadata = { external_source, external_lead_id: 'S-3500', meta_attribution: { form_id: 'stale' } };
    const metaAttribution = metaAttributionRecord(metadata);
    assert.equal(metaAttribution, null);
    assert.deepEqual(leadOriginRecord({ metadata, externalSource: external_source, metaAttribution }), {
      lead_origin: 'lead_bank', lead_origin_label: 'Lead Bank', is_meta_lead: false
    });
  }
});

test('genuine Meta attribution and legacy manual origins remain supported', () => {
  const metadata = { external_source: 'meta', external_lead_id: '12345', form_id: 'form-1' };
  const metaAttribution = metaAttributionRecord(metadata);
  assert.equal(metaAttribution.external_lead_id, '12345');
  assert.equal(leadOriginRecord({ metadata, metaAttribution }).lead_origin, 'meta');
  assert.equal(leadOriginRecord().lead_origin, 'manual');
  assert.equal(leadOriginRecord({ externalSource: 'website' }).lead_origin, 'other');
});

test('SQL origin predicates separate bank, Meta, manual and other records', async () => {
  const db = new PGlite();
  try {
    const external = "lower(btrim(coalesce(nullif(l.external_source,''), l.metadata->>'external_source','')))";
    const bank = sqlLeadBankSource(external);
    const meta = sqlMetaOrigin(external, 'l.external_lead_id', "nullif(l.metadata->>'form_id','') IS NOT NULL");
    const result = await db.query(`SELECT name, (${bank}) AS bank, (${meta}) AS meta
      FROM (VALUES
        ('bank','lead-bank','S-3500','{"form_id":"stale"}'::jsonb),
        ('bank_alias','Lead Bank','S-2','{}'::jsonb),
        ('meta','meta','123','{}'::jsonb),
        ('legacy',NULL,'456','{}'::jsonb),
        ('manual',NULL,NULL,'{}'::jsonb),
        ('website','website',NULL,'{}'::jsonb)
      ) AS l(name,external_source,external_lead_id,metadata)`);
    assert.deepEqual(result.rows.map(({ name, bank, meta }) => [name, bank, meta]), [
      ['bank', true, false], ['bank_alias', true, false], ['meta', false, true],
      ['legacy', false, true], ['manual', false, false], ['website', false, false]
    ]);
  } finally {
    await db.close();
  }
});
