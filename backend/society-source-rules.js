'use strict';

// Business source labels, not assertions about a member's physical address.
const VERSION = 'aureum-dataset-source-2026-12-28-v2';
const TAGS = Object.freeze([
  { key: 'sui_gas_housing_society', label: 'Sui Gas Housing Society' },
  { key: 'bahria_town_lahore', label: 'Bahria Town Lahore' }
]);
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
module.exports = { VERSION, TAGS, CATEGORIES, classify };
