// Shared parsing for the Leads list. Repeated keys mean OR within one group;
// distinct groups are combined by the caller. Legacy single values still work.
const tags = require('../frontend/shared/crm-status-tags');
const { canonicalTemperature } = require('./followup-task-contract');
const { RECENT_TYPES, RECENT_SUBTYPES } = require('./followup-filter-types');

const KEYS = ['status', 'statusTag', 'temperature', 'recentTaskType', 'recentTaskSubtype', 'assignment', 'agentId', 'origin', 'source', 'societySource', 'clientType', 'city', 'interest', 'priority'];
const MAX_VALUES = 100;
const MAX_LENGTH = 200;
const normalize = value => String(value || '').trim().toLowerCase();
// Preserve actual source names, since the list filter compares exact values.
const leadSourceOptions = values => [...new Set(values.filter(value => typeof value === 'string' && value.trim()))]
  .sort((a, b) => a.localeCompare(b));

// Society classifications are stored under stable canonical tag_key values;
// the displayed society name is not a filter identifier.
const validSocietySourceKey = value => typeof value === 'string' && value.length <= 64 && /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(value);
const leadSocietySourceOptions = values => [...new Map(values
  .filter(value => validSocietySourceKey(value?.key) && typeof value?.label === 'string' && value.label.trim())
  .map(value => [value.key, { key: value.key, label: value.label.trim() }])).values()]
  .sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));

function readLeadListFilters(params) {
  const result = {};
  for (const key of KEYS) {
    const raw = params.getAll(key);
    if (raw.length > MAX_VALUES) throw new Error(`Too many ${key} filters.`);
    if (raw.some(value => value.length > MAX_LENGTH)) throw new Error(`The ${key} filter is too long.`);
    result[key] = [...new Set(raw.map(value => value.trim()).filter(Boolean))];
  }
  // Canonicalize known status labels consistently with the SQL path. Keep
  // unknown legacy inputs as no-match values rather than broadening results.
  result.status = result.status.map(value => tags.normalize(value, '') || value);
  result.temperature = result.temperature.map(value => {
    const result = canonicalTemperature(value);
    if (!result) throw new Error('Choose Very Cold, Cold, Moderate, Hot, or Very Hot.');
    return result;
  });
  result.statusTag = result.statusTag.map(value => {
    const result = tags.normalize(value, '');
    if (!tags.isValidTag(result)) throw new Error('Choose a valid lead status tag.');
    return result;
  });
  result.recentTaskType = result.recentTaskType.map(value => {
    const match = RECENT_TYPES.find(type => normalize(type) === normalize(value));
    if (!match) throw new Error('Choose a valid recent task type.');
    return match;
  });
  result.recentTaskSubtype = result.recentTaskSubtype.map(value => {
    const valid = result.recentTaskType.flatMap(type => RECENT_SUBTYPES[type] || []);
    const match = valid.find(subtype => normalize(subtype) === normalize(value));
    if (!match) throw new Error('Choose a valid subtask for a selected recent task type.');
    return match;
  });
  for (const [key, allowed] of Object.entries({ assignment: ['assigned', 'unassigned', 'reassigned', 'needs-action'], origin: ['lead_bank', 'meta', 'manual', 'other'], clientType: ['local', 'international', 'unknown'] })) {
    result[key] = result[key].map(value => {
      const match = allowed.find(item => normalize(item) === normalize(value));
      if (!match) throw new Error(`Choose a valid ${key} filter.`);
      return match;
    });
  }
  if (!result.societySource.every(validSocietySourceKey)) throw new Error('Choose a valid Lead Bank society source.');
  return result;
}
module.exports = { readLeadListFilters, leadSourceOptions, validSocietySourceKey, leadSocietySourceOptions };

