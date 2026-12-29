const test = require('node:test');
const assert = require('node:assert/strict');
const { readLeadListFilters } = require('../../../../backend/lead-list-filters');

test('lead filter parser accepts repeated parameters and preserves literal values', () => {
  const filters = readLeadListFilters(new URLSearchParams('source=Meta&source=Walk-in&source=Meta&city=New+York&city=Lahore&temperature=hot&temperature=COLD'));
  assert.deepEqual(filters.source, ['Meta', 'Walk-in']);
  assert.deepEqual(filters.city, ['New York', 'Lahore']);
  assert.deepEqual(filters.temperature, ['hot', 'cold']);
  assert.deepEqual(filters.status, []);
});

test('recent subtask choices must belong to at least one selected main task', () => {
  const filters = readLeadListFilters(new URLSearchParams('recentTaskType=Call&recentTaskType=Meeting&recentTaskSubtype=Answered&recentTaskSubtype=Company'));
  assert.deepEqual(filters.recentTaskType, ['Call', 'Meeting']);
  assert.deepEqual(filters.recentTaskSubtype, ['Answered', 'Company']);
  assert.throws(() => readLeadListFilters(new URLSearchParams('recentTaskType=Call&recentTaskSubtype=Company')), /subtask/i);
  assert.throws(() => readLeadListFilters(new URLSearchParams('recentTaskSubtype=Answered')), /subtask/i);
});

test('filter parser rejects invalid enums and bounds repeated values', () => {
  assert.throws(() => readLeadListFilters(new URLSearchParams('temperature=hot&temperature=unknown')), /choose/i);
  assert.throws(() => readLeadListFilters(new URLSearchParams('assignment=assigned&assignment=invalid')), /assignment/i);
  const excessive = new URLSearchParams();
  for (let i = 0; i < 101; i++) excessive.append('source', 'value');
  assert.throws(() => readLeadListFilters(excessive), /too many/i);
  assert.throws(() => readLeadListFilters(new URLSearchParams({ city: 'x'.repeat(201) })), /too long/i);
});
