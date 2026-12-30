const tags = require('../frontend/shared/crm-status-tags');
const { isNewLead } = require('./lead-new-lifecycle');

function readLeadStatusTag(params) {
  const raw = String(params.get('statusTag') || '').trim();
  if (!raw) return '';
  const normalized = tags.normalize(raw, '');
  if (!tags.isValidTag(normalized)) throw new Error('Choose a valid lead status tag.');
  return normalized;
}

function matchesLeadStatusTag(lead, tag) {
  if (tag === 'New') return typeof lead.is_new === 'boolean' ? lead.is_new : isNewLead(lead);
  const values = Array.isArray(lead.tags) ? lead.tags : String(lead.tags || '').split(/[|;,]/);
  return !tag || values.some(value => {
    const text = String(value || '').trim();
    return (text.toLowerCase().replaceAll('_', ' ') === 'closed lost' ? 'Not Interested' : tags.normalize(text, '')) === tag;
  });
}

// The tag value is always a bound SQL parameter. Legacy Closed Lost tags
// are recognized as Not Interested, matching the CRM's canonical labels.
function sqlLeadStatusTag(alias, parameter) {
  return `EXISTS (SELECT 1 FROM unnest(CASE jsonb_typeof(${alias}.metadata->'tags')
    WHEN 'array' THEN ARRAY(SELECT jsonb_array_elements_text(${alias}.metadata->'tags'))
    WHEN 'string' THEN regexp_split_to_array(${alias}.metadata->>'tags', '[|;,]')
    ELSE ARRAY[]::text[] END) tag(value)
  WHERE CASE replace(lower(btrim(tag.value)), '_', ' ')
    WHEN 'closed lost' THEN 'not interested'
    WHEN 'active' THEN 'new'
    WHEN 'follow-up needed' THEN 'follow-up'
    ELSE lower(btrim(tag.value)) END = lower(${parameter}))`;
}

module.exports = { readLeadStatusTag, matchesLeadStatusTag, sqlLeadStatusTag };
