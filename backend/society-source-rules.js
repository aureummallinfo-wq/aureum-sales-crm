'use strict';

// Business source labels, not assertions about a member's physical address.
const VERSION = 'aureum-dataset-source-2026-12-28-v2';
const TAGS = Object.freeze([
  { key: 'sui_gas_housing_society', label: 'Sui Gas Housing Society' },
  { key: 'bahria_town_lahore', label: 'Bahria Town Lahore' }
]);
// Operational catalog is deliberately separate from the historical reviewed
// two-source correction plan (VERSION, TAGS, CATEGORIES and classify).
const JAECOO_KEY = 'jaecoo';
const JAECOO_MAPPING_VERSION = 'aureum-jaecoo-register-2026-12-30-v1';
const LEAD_BANK_SOURCE_TAGS = Object.freeze([
  Object.freeze({ ...TAGS[0], datasetKey: 'sui_gas_register', mappingVersion: VERSION }),
  Object.freeze({ ...TAGS[1], datasetKey: 'btl_lahore_register', mappingVersion: VERSION }),
  Object.freeze({ key: JAECOO_KEY, label: 'Jaecoo', datasetKey: 'jaecoo_register', mappingVersion: JAECOO_MAPPING_VERSION })
]);
function leadBankSourceTag(key) { return LEAD_BANK_SOURCE_TAGS.find(tag => tag.key === key) || null; }

const CATEGORIES = Object.freeze({
  'Bahria Town Lahore': 'bahria_town_lahore',
  'Overseas Enclave': 'bahria_town_lahore',
  'Golf View': 'bahria_town_lahore',
  'Safari Homes': 'bahria_town_lahore',
  'Talha': 'bahria_town_lahore',
  'Bahria Springs': 'bahria_town_lahore',
  'Rose Garden': 'bahria_town_lahore',
  'Awami Villas': 'bahria_town_lahore',
  'Executive Lodges': 'bahria_town_lahore',
  'Misar Meadows': 'bahria_town_lahore',
  'Canal Heights': 'bahria_town_lahore',
  'Canal View Residency': 'bahria_town_lahore',
  'Commercial Complex': 'bahria_town_lahore',
  'Bahria Oasis': 'bahria_town_lahore',
  'Bahria Orchard': 'bahria_town_lahore',
  'Education and Medical City': 'bahria_town_lahore',
  'Bahria Nasheman': 'bahria_town_lahore',
  'Al Rehmat Housing': 'bahria_town_lahore'
});

function classify(datasetKey, category) {
  if (datasetKey === 'sui_gas_register') return 'sui_gas_housing_society';
  if (datasetKey !== 'btl_lahore_register') return null;
  return 'bahria_town_lahore';
}
module.exports = { VERSION, TAGS, CATEGORIES, classify, JAECOO_KEY, JAECOO_MAPPING_VERSION, LEAD_BANK_SOURCE_TAGS, leadBankSourceTag };
