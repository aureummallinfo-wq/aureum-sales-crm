function normalizeFollowUpSearch(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function followUpPhoneVariants(value) {
  const query = String(value ?? '').trim();
  if (!/^[+\d\s().-]+$/.test(query)) return [];
  const digits = query.replace(/\D/g, '');
  if (digits.length < 3) return [];
  const variants = new Set([digits]);
  if (digits.startsWith('00') && digits.length > 5) variants.add(digits.slice(2));
  const international = digits.startsWith('00') ? digits.slice(2) : digits;
  if (international.startsWith('92') && international.length >= 4) variants.add('0' + international.slice(2));
  if (digits.startsWith('0') && !digits.startsWith('00') && digits.length >= 4) variants.add('92' + digits.slice(1));
  return [...variants];
}

function phoneValues(record = {}) {
  const entries = Array.isArray(record.phone_numbers) ? record.phone_numbers : [];
  return [record.phone, record.whatsapp_number, ...entries.flatMap(entry =>
    typeof entry === 'string' ? [entry] : [entry?.number, entry?.normalized_number, entry?.normalized_e164])];
}

function matchesFollowUpSearch(item, query, contact = {}, lead = {}) {
  const normalized = normalizeFollowUpSearch(query);
  if (!normalized) return true;
  const fields = [
    item.customer_name, item.lead_name, item.assigned_agent, item.follow_up_type,
    item.notes, item.last_activity_description, contact.full_name, lead.full_name,
    contact.last_activity_description, lead.last_activity_description
  ];
  if (fields.some(value => normalizeFollowUpSearch(value).includes(normalized))) return true;
  const variants = followUpPhoneVariants(query);
  const phones = [item.customer_phone, ...phoneValues(item), ...phoneValues(contact), ...phoneValues(lead)];
  return phones.some(phone => variants.some(variant => String(phone || '').replace(/\D/g, '').includes(variant)));
}

// Parameters are positional placeholders supplied by the repository.
function followUpSearchSql(textParameter, phoneParameter) {
  const fields = [
    'c.full_name', 'l.full_name', 'au.full_name', 'f.follow_up_type', 'f.notes',
    "c.metadata->>'last_activity_description'", "l.metadata->>'last_activity_description'"
  ];
  const textMatch = fields.map(field =>
    `strpos(lower(regexp_replace(btrim(coalesce(${field},'')), '[[:space:]]+', ' ', 'g')), ${textParameter}) > 0`
  ).join(' OR ');
  if (!phoneParameter) return `(${textMatch})`;
  const digits = field => `regexp_replace(coalesce(${field},''), '[^0-9]', '', 'g')`;
  const phoneFields = ['c.phone', 'c.whatsapp_number', 'l.phone', 'l.whatsapp_number'];
  const primaryMatch = phoneFields.map(field => `strpos(${digits(field)}, needle.value) > 0`).join(' OR ');
  const storedMatch = `EXISTS (
    SELECT 1 FROM crm.lead_phone_numbers phone
    WHERE phone.lead_id=l.id AND phone.deleted_at IS NULL
      AND (strpos(${digits('phone.raw_number')}, needle.value)>0 OR strpos(${digits('phone.normalized_e164')}, needle.value)>0)
  )`;
  const metadataMatch = ['c', 'l'].map(alias => `EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${alias}.metadata->'phone_numbers')='array'
      THEN ${alias}.metadata->'phone_numbers' ELSE '[]'::jsonb END) entry
    WHERE strpos(${digits("(CASE WHEN jsonb_typeof(entry)='object' THEN coalesce(entry->>'normalized_number',entry->>'normalized_e164',entry->>'number','') ELSE entry #>> '{}' END)")}, needle.value)>0
  )`).join(' OR ');
  return `(${textMatch} OR EXISTS (SELECT 1 FROM unnest(${phoneParameter}::text[]) needle(value)
    WHERE ${primaryMatch} OR ${storedMatch} OR ${metadataMatch}))`;
}

module.exports = { normalizeFollowUpSearch, followUpPhoneVariants, matchesFollowUpSearch, followUpSearchSql };
