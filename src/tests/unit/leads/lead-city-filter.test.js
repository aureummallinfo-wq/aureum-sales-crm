const test = require('node:test');
const assert = require('node:assert/strict');
const { cityOptions, cityFilter, matchesLeadCity } = require('../../../../backend/lead-city-filter');

test('Lead city facets merge known aliases, retain unknown cities and suppress clear import noise', () => {
  const values = cityOptions(['LHR', 'Lahore City', 'Lahore', '=Lahore', 'London', 'london', '=Dammam', 'dammam', '=city', '=quick and I am', '=03370798141', 'hello@example.com', '123']);
  assert.deepEqual(values, ['Dammam', 'Lahore', 'London']);
  assert.equal(matchesLeadCity('LHR', cityFilter('Lahore')), true);
  assert.equal(matchesLeadCity('Lahore City', cityFilter('Lahore')), true);
  assert.equal(matchesLeadCity('LONDON', cityFilter('London')), true);
  assert.equal(matchesLeadCity('=Dammam', cityFilter('Dammam')), true);
  assert.equal(matchesLeadCity('London', cityFilter('Lahore')), false);
});
