const geo = require('../frontend/shared/contact-geo');

function stripImportPrefix(value) {
  return String(value || '').trim().replace(/^=\s*/, '').replace(/\s+/g, ' ');
}

// Lead location is independent of the customer's phone country.
function leadCityDisplay(value) {
  const raw = String(value || '').trim().replace(/\s+/g, ' ');
  const cleaned = stripImportPrefix(raw);
  // Keep invalid source text visible for correction.
  if (!cleaned || cleaned.startsWith('=') || /[@\r\n]/.test(cleaned) || !/\p{L}/u.test(cleaned)) return raw;
  return geo.normalizeCity(cleaned).canonical;
}

function cityOption(value) {
  const raw = String(value || '').trim().replace(/\s+/g, ' ');
  const cleaned = stripImportPrefix(raw);
  const city = geo.normalizeCity(cleaned);
  if (city.matched) return city.canonical;
  // Suppress unambiguous imported noise from the dropdown. The stored value
  // and text search remain available for review and correction.
  if (!cleaned || cleaned.startsWith('=') || cleaned.length > 100 ||
      /[@\r\n]/.test(cleaned) || !/\p{L}/u.test(cleaned) ||
      /^(?:city|quick and i am)$/i.test(cleaned)) return '';
  return cleaned;
}

function cityOptions(values) {
  const options = new Map();
  for (const raw of values) {
    const value = cityOption(raw);
    const key = value.toLocaleLowerCase();
    if (value && !options.has(key)) options.set(key, value);
  }
  return [...options.values()].sort((a, b) => a.localeCompare(b));
}

function cityFilter(value) {
  const raw = stripImportPrefix(value);
  const match = geo.findPakistanCity(raw);
  if (match) return { aliases: [match.name, ...match.aliases].map(geo.normalizeLookupText) };
  return { raw: raw.toLowerCase() };
}

function sqlLeadCityMatch(column, parameter, filter) {
  if (filter.aliases) {
    // Match the NFKD and diacritic removal used by normalizeLookupText.
    const normalized = `replace(regexp_replace(normalize(coalesce(${column},''), NFKD), '[̀-ͯ]', '', 'g'), '&', ' and ')`;
    return `btrim(regexp_replace(lower(${normalized}), '[^a-z0-9]+', ' ', 'g')) = ANY(${parameter}::text[])`;
  }
  const cleaned = `regexp_replace(coalesce(${column},''), '^[[:space:]]*=[[:space:]]*', '')`;
  return `lower(btrim(regexp_replace(${cleaned}, '[[:space:]]+', ' ', 'g'))) = ${parameter}`;
}

function matchesLeadCity(value, filter) {
  return filter.aliases
    ? filter.aliases.includes(geo.normalizeLookupText(value))
    : stripImportPrefix(value).toLowerCase() === filter.raw;
}
module.exports = { leadCityDisplay, cityOption, cityOptions, cityFilter, sqlLeadCityMatch, matchesLeadCity };
