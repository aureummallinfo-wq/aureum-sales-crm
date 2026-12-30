'use strict';
const tags = require('../frontend/shared/crm-status-tags');
const { WORK_ACTIVITY_TYPES, MEETING_WORK_TYPES, SCHEDULE_ONLY_MEETING_ACTIONS, LEGACY_CONTACT_TIMESTAMP_PATTERN } = require('./lead-new-lifecycle');

const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const inList = values => values.map(quote).join(',');
const norm = expression => `lower(btrim(regexp_replace(coalesce(${expression},''),'[[:space:]_-]+',' ','g')))`;
const trimText = expression => `regexp_replace(coalesce(${expression},''),'^[[:space:]]+|[[:space:]]+$','','g')`;
const normalizeStatus = expression => {
  const status = `lower(${trimText(expression)})`;
  const cases = [...tags.values.map(value => [value.toLowerCase(),value]), ...Object.entries(tags.legacy).map(([value, canonical]) => [value.toLowerCase(),canonical])];
  return `(CASE ${status} ${cases.map(([raw, canonical]) => `WHEN ${quote(raw)} THEN ${quote(canonical)}`).join(' ')} ELSE 'New' END)`;
};
// The array/string forms both occur in imported lead data. Values are
// canonicalized for comparison only; the historical storage is untouched.
function sqlStoredTagValues(alias) {
  return `(CASE jsonb_typeof(${alias}.metadata->'tags')
    WHEN 'array' THEN ARRAY(SELECT jsonb_array_elements_text(${alias}.metadata->'tags'))
    WHEN 'string' THEN regexp_split_to_array(${alias}.metadata->>'tags','[|;,]')
    ELSE ARRAY[]::text[] END)`;
}
function sqlTerminalTag(alias) {
  return `(SELECT CASE ${norm('value')} WHEN 'closed lost' THEN 'Not Interested' WHEN 'closed won' THEN 'Closed Won' WHEN 'not interested' THEN 'Not Interested' WHEN 'invalid' THEN 'Invalid' END
    FROM unnest(${sqlStoredTagValues(alias)}) WITH ORDINALITY t(value,ordinal)
    WHERE ${norm('value')} IN ('closed lost','closed won','not interested','invalid') ORDER BY ordinal LIMIT 1)`;
}
function sqlWorkActivity(alias) {
  const type = norm(`${alias}.activity_type`);
  const action = `CASE WHEN jsonb_typeof(${alias}.metadata->'task_action')='string' THEN ${norm(`${alias}.metadata->>'task_action'`)} ELSE '' END`;
  return `(${type} IN (${inList(WORK_ACTIVITY_TYPES)}) AND NOT (${type} IN (${inList(MEETING_WORK_TYPES)}) AND (${action}) IN (${inList(SCHEDULE_ONLY_MEETING_ACTIONS)}))
    AND (${type}<>'note added' OR nullif(regexp_replace(coalesce(${alias}.description,''),'[[:space:]]','','g'),'') IS NOT NULL))`;
}
function sqlContactEvidence(alias, { lead = false } = {}) {
  // A typed lead timestamp is authoritative. For legacy metadata, the
  // shared regex validates the whole value and guarantees the substrings
  // below are digits. CASE guards the casts even for malformed data; no
  // timestamp cast or database-version-specific parser is needed.
  const value = trimText(`${alias}.metadata->>'last_contacted_at'`);
  const year = `substring(${value},1,4)::int`;
  const month = `substring(${value},6,2)::int`;
  const day = `substring(${value},9,2)::int`;
  const leap = `(${year}%4=0 AND (${year}%100<>0 OR ${year}%400=0))`;
  const calendarDay = `CASE WHEN ${month}=2 THEN CASE WHEN ${leap} THEN 29 ELSE 28 END WHEN ${month} IN (4,6,9,11) THEN 30 ELSE 31 END`;
  return `(${lead ? `${alias}.last_contacted_at IS NOT NULL OR ` : ''}CASE WHEN ${value} ~ ${quote(LEGACY_CONTACT_TIMESTAMP_PATTERN)} THEN ${year}>0 AND ${day}<=(${calendarDay}) ELSE false END)`;
}
const linkedCustomer = (customer, lead) => `${customer}.workspace_id=${lead}.workspace_id AND ${customer}.lead_id=${lead}.id`;
function sqlRelatedFollowup(followup, lead) {
  return `${followup}.workspace_id=${lead}.workspace_id AND (${followup}.lead_id=${lead}.id OR (${followup}.lead_id IS NULL AND EXISTS (SELECT 1 FROM crm.customers nl_fc WHERE nl_fc.id=${followup}.customer_id AND ${linkedCustomer('nl_fc',lead)})))`;
}
function sqlLeadHasWork(alias, { includeTasks = true } = {}) {
  // Previous owners' legitimate activities remain part of the same lead. A
  // reassign, soft-delete or duplicate reminder cannot make it new again.
  return `(${sqlContactEvidence(alias,{lead:true})}
    OR EXISTS (SELECT 1 FROM crm.lead_activities nl_la WHERE nl_la.lead_id=${alias}.id AND ${sqlWorkActivity('nl_la')})
    OR EXISTS (SELECT 1 FROM crm.lead_notes nl_ln WHERE nl_ln.lead_id=${alias}.id AND nullif(regexp_replace(nl_ln.note,'[[:space:]]','','g'),'') IS NOT NULL)
    OR EXISTS (SELECT 1 FROM crm.customers nl_c WHERE ${linkedCustomer('nl_c',alias)} AND (
      ${sqlContactEvidence('nl_c')}
      OR EXISTS (SELECT 1 FROM crm.customer_activities nl_ca WHERE nl_ca.customer_id=nl_c.id AND ${sqlWorkActivity('nl_ca')})
      OR EXISTS (SELECT 1 FROM crm.customer_notes nl_cn WHERE nl_cn.customer_id=nl_c.id AND nullif(regexp_replace(nl_cn.note,'[[:space:]]','','g'),'') IS NOT NULL)))
    OR EXISTS (SELECT 1 FROM crm.follow_ups nl_f JOIN crm.follow_up_activities nl_fa ON nl_fa.follow_up_id=nl_f.id
      WHERE ${sqlRelatedFollowup('nl_f',alias)} AND ${sqlWorkActivity('nl_fa')})
    ${includeTasks ? `OR EXISTS (SELECT 1 FROM crm.tasks nl_t WHERE nl_t.workspace_id=${alias}.workspace_id AND (
      nl_t.lead_id=${alias}.id OR (nl_t.lead_id IS NULL AND
        (EXISTS (SELECT 1 FROM crm.customers nl_tc WHERE nl_tc.id=nl_t.customer_id AND ${linkedCustomer('nl_tc',alias)})
        OR EXISTS (SELECT 1 FROM crm.follow_ups nl_tf WHERE nl_tf.id=nl_t.follow_up_id AND ${sqlRelatedFollowup('nl_tf',alias)})))))` : ''})`;
}
function sqlLeadIsNew(alias, statusExpression, options = {}) {
  return `(${normalizeStatus(statusExpression)}='New' AND ${sqlTerminalTag(alias)} IS NULL
    AND NOT EXISTS (SELECT 1 FROM crm.customers nl_link WHERE ${linkedCustomer('nl_link',alias)} AND nl_link.deleted_at IS NULL
      AND (${normalizeStatus('nl_link.customer_status')}<>'New' OR ${sqlTerminalTag('nl_link')} IS NOT NULL))
    AND NOT ${sqlLeadHasWork(alias,options)})`;
}
function sqlLeadProjectedStatus(alias, statusExpression, options = {}) {
  const status = normalizeStatus(statusExpression);
  const closedStatus = expression => `(CASE ${norm(expression)} WHEN 'closed lost' THEN 'Not Interested' WHEN 'not interested' THEN 'Not Interested' WHEN 'closed won' THEN 'Closed Won' WHEN 'invalid' THEN 'Invalid' END)`;
  const linkedStatus = `(SELECT ${normalizeStatus('nl_status.customer_status')} FROM crm.customers nl_status
    WHERE ${linkedCustomer('nl_status',alias)} AND nl_status.deleted_at IS NULL AND ${normalizeStatus('nl_status.customer_status')}<>'New' ORDER BY nl_status.created_at,nl_status.id LIMIT 1)`;
  const linkedTerminal = `(SELECT coalesce(${closedStatus('nl_term.customer_status')},${sqlTerminalTag('nl_term')}) FROM crm.customers nl_term
    WHERE ${linkedCustomer('nl_term',alias)} AND nl_term.deleted_at IS NULL AND coalesce(${closedStatus('nl_term.customer_status')},${sqlTerminalTag('nl_term')}) IS NOT NULL
    ORDER BY nl_term.created_at,nl_term.id LIMIT 1)`;
  return `(CASE WHEN ${status}<>'New' THEN ${status}
    WHEN ${sqlLeadIsNew(alias,statusExpression,options)} THEN 'New'
    ELSE coalesce(${sqlTerminalTag(alias)},${linkedTerminal},${linkedStatus},'Contacted') END)`;
}
function sqlCustomerIsNew(alias, leadAlias, leadStatus, options = {}) {
  const standaloneWork = `(${sqlContactEvidence(alias)}
    OR EXISTS (SELECT 1 FROM crm.customer_activities nl_ca WHERE nl_ca.customer_id=${alias}.id AND ${sqlWorkActivity('nl_ca')})
    OR EXISTS (SELECT 1 FROM crm.customer_notes nl_cn WHERE nl_cn.customer_id=${alias}.id AND nullif(regexp_replace(nl_cn.note,'[[:space:]]','','g'),'') IS NOT NULL)
    OR EXISTS (SELECT 1 FROM crm.follow_ups nl_f JOIN crm.follow_up_activities nl_fa ON nl_fa.follow_up_id=nl_f.id
      WHERE nl_f.workspace_id=${alias}.workspace_id AND nl_f.customer_id=${alias}.id AND nl_f.lead_id IS NULL AND ${sqlWorkActivity('nl_fa')})
    ${options.includeTasks !== false ? `OR EXISTS (SELECT 1 FROM crm.tasks nl_t WHERE nl_t.workspace_id=${alias}.workspace_id AND nl_t.customer_id=${alias}.id AND nl_t.lead_id IS NULL)` : ''})`;
  return `(${normalizeStatus(alias+'.customer_status')}='New' AND ${sqlTerminalTag(alias)} IS NULL
    AND CASE WHEN ${leadAlias}.id IS NOT NULL THEN ${sqlLeadIsNew(leadAlias,leadStatus,options)} ELSE NOT ${standaloneWork} END)`;
}
function sqlCustomerProjectedStatus(alias, leadAlias, leadStatus, options = {}) {
  const status = normalizeStatus(alias+'.customer_status');
  return `(CASE WHEN ${status}<>'New' THEN ${status}
    WHEN ${sqlCustomerIsNew(alias,leadAlias,leadStatus,options)} THEN 'New'
    ELSE coalesce(${sqlTerminalTag(alias)},CASE WHEN ${leadAlias}.id IS NOT NULL THEN nullif(${sqlLeadProjectedStatus(leadAlias,leadStatus,options)},'New') END,'Contacted') END)`;
}
module.exports = { sqlStoredTagValues, sqlLeadHasWork, sqlLeadIsNew, sqlLeadProjectedStatus, sqlCustomerIsNew, sqlCustomerProjectedStatus, sqlTerminalTag, normalizeStatus };
