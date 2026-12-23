(function (root) {
  const values = Object.freeze(['New', 'Contacted', 'Qualified', 'Hot', 'Warm', 'Cold', 'Follow-up', 'Visit Scheduled', 'Visit Completed', 'Meeting Scheduled', 'Negotiation', 'Booking', 'Closed Won', 'No Response', 'Not Interested', 'Invalid']);
  // Closed Lost is a retired live outcome. Historical status/audit rows may
  // still contain that label, but every current record and new write uses
  // Not Interested instead.
  const tagValues = Object.freeze(['New', 'Contacted', 'Qualified', 'Cold', 'Follow-up', 'Visit Scheduled', 'Negotiation', 'Closed Won', 'No Response', 'Not Interested', 'Invalid']);
  const legacy = Object.freeze({ Active: 'New', Interested: 'Hot', 'Booking Interested': 'Booking', 'Follow-up Needed': 'Follow-up', 'Closed Lost': 'Not Interested' });
  const colors = Object.freeze({ New: '#8d7658', Contacted: '#6d8c9b', Qualified: '#6d8c9b', Hot: '#b36b55', Warm: '#b6904f', Cold: '#9e9a92', 'Follow-up': '#b6904f', 'Visit Scheduled': '#6d8c9b', 'Visit Completed': '#5d9670', 'Meeting Scheduled': '#6d8c9b', Negotiation: '#8a6c9c', Booking: '#5d9670', 'Closed Won': '#5d9670', 'No Response': '#9e9a92', 'Not Interested': '#9e9a92', Invalid: '#a84c45' });
  function legacyStatus(text) {
    const match = Object.keys(legacy).find(key => key.toLowerCase() === text.toLowerCase());
    return match ? legacy[match] : null;
  }
  function normalize(value, fallback = 'New') {
    const text = String(value || '').trim();
    return values.find(item => item.toLowerCase() === text.toLowerCase()) || legacyStatus(text) || fallback;
  }
  function isValid(value) { return values.includes(value); }
  function isValidTag(value) { return tagValues.includes(value); }
  // Invalid suppresses active work, but is not an opportunity closure under
  // the lifecycle contract. Only these two statuses cancel pending reminders.
  function isClosingStatus(value) {
    const status = normalize(value, '');
    return status === 'Not Interested' || status === 'Closed Won';
  }
  function closingStatusFromTags(tags) {
    const canonical = (Array.isArray(tags) ? tags : []).map(value => normalize(value, ''));
    // Preserve legacy Not Interested precedence for ambiguous imported tags.
    return canonical.includes('Not Interested') ? 'Not Interested' : canonical.includes('Closed Won') ? 'Closed Won' : '';
  }
  function isTerminal(status, tags) {
    // Keep the retired value here only to recognize stale imported data. Any
    // write path canonicalizes it to Not Interested before it is persisted.
    const terminal = new Set(['closed won', 'closed lost', 'not interested', 'invalid']);
    return [status, ...(Array.isArray(tags) ? tags : [])]
      .some(value => terminal.has(String(value || '').trim().toLowerCase()));
  }
  function withStatus(tags, selected) {
    const choices = Array.isArray(selected) ? selected : [selected];
    const canonical = value => {
      const text = String(value || '').trim();
      if (text.toLowerCase().replaceAll('_', ' ') === 'closed lost') return 'Not Interested';
      return tagValues.find(tag => tag.toLowerCase() === text.toLowerCase()) || text;
    };
    const seen = new Set();
    const custom = (Array.isArray(tags) ? tags : []).map(canonical).filter(tag => tag && !tagValues.includes(tag));
    const next = choices.map(canonical).filter(isValidTag);
    return [...custom, ...next].filter(tag => !seen.has(tag.toLowerCase()) && seen.add(tag.toLowerCase()));
  }
  const api = Object.freeze({ values, tagValues, legacy, colors, normalize, isValid, isValidTag, isTerminal, isClosingStatus, closingStatusFromTags, withStatus });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AureumCRMStatusTags = api;
}(typeof window === 'object' ? window : globalThis));
