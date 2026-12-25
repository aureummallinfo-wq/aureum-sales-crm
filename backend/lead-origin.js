// Source identity takes precedence over generic external IDs. A Lead Bank
// membership number is not a Meta lead ID.
function valueObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function isLeadBankSource(value) {
  return /^lead[ _-]bank$/i.test(String(value || '').trim());
}

function metaAttributionRecord(source = {}, overrides = {}) {
  const row = valueObject(source);
  if (isLeadBankSource(row.external_source || overrides.external_source)) return null;
  const nested = valueObject(row.meta_attribution);
  const pick = (...keys) => {
    for (const key of keys) {
      for (const candidate of [overrides, row, nested]) {
        const value = candidate?.[key];
        if (value !== undefined && value !== null && String(value).trim() !== '') return value;
      }
    }
    return null;
  };
  const attribution = {
    external_lead_id: pick('external_lead_id', 'meta_lead_id'),
    source: pick('source_label', 'source', 'lead_source'),
    source_channel: pick('source_channel'),
    source_medium: pick('source_medium', 'medium'),
    form_id: pick('form_id'),
    form_name: pick('form_name', 'source_form', 'source_form_name'),
    campaign_id: pick('campaign_id'),
    campaign_name: pick('campaign_name'),
    adset_id: pick('adset_id', 'ad_set_id'),
    adset_name: pick('adset_name', 'ad_set_name'),
    ad_id: pick('ad_id'),
    ad_name: pick('ad_name'),
    page_id: pick('page_id'),
    platform: pick('platform'),
    ingested_via: pick('ingested_via', 'ingest_source'),
    received_at: pick('received_at', 'submitted_at', 'created_time'),
    staging_id: pick('staging_id', 'meta_staging_id'),
    reconciliation_status: pick('reconciliation_status'),
    match_method: pick('match_method')
  };
  const compact = Object.fromEntries(Object.entries(attribution).filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== ''));
  const hasMetaEvidence = Boolean(
    compact.external_lead_id || compact.form_id || compact.form_name || compact.staging_id ||
    String(row.external_source || '').toLowerCase() === 'meta' || compact.source_channel
  );
  return hasMetaEvidence ? compact : null;
}

function leadOriginRecord({ metadata = {}, externalSource = '', metaAttribution = null } = {}) {
  const external = String(externalSource || metadata.external_source || '').trim().toLowerCase();
  if (isLeadBankSource(external)) return { lead_origin: 'lead_bank', lead_origin_label: 'Lead Bank', is_meta_lead: false };
  const hasMetaEvidence = Boolean(metaAttribution || external === 'meta' || external === 'facebook' || external === 'instagram' || metadata.form_id || metadata.form_name || metadata.external_lead_id || metadata.meta_lead_id);
  if (hasMetaEvidence) return { lead_origin: 'meta', lead_origin_label: 'Meta Lead Ads', is_meta_lead: true };
  if (external) return { lead_origin: 'other', lead_origin_label: 'Other inbound', is_meta_lead: false };
  return { lead_origin: 'manual', lead_origin_label: 'Manual / CRM', is_meta_lead: false };
}

function sqlLeadBankSource(externalOrigin) {
  return "replace(replace(" + externalOrigin + ", '_', '-'), ' ', '-') = 'lead-bank'";
}

function sqlMetaOrigin(externalOrigin, externalId, metaEvidence) {
  return `(NOT (${sqlLeadBankSource(externalOrigin)}) AND (${externalOrigin} IN ('meta','facebook','instagram') OR nullif(btrim(${externalId}),'') IS NOT NULL OR ${metaEvidence}))`;
}

module.exports = { isLeadBankSource, metaAttributionRecord, leadOriginRecord, sqlLeadBankSource, sqlMetaOrigin };
