(function initializeAureumClientType() {
  function clientTypeForPhone(value) {
    const raw = String(value ?? '').trim().replace(/^=/, '');
    const explicitInternational = raw.startsWith('+') || /^00/.test(raw);
    let digits = raw.replace(/\D/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (!digits) return 'unknown';
    if (digits.startsWith('92') || digits.startsWith('0')) return 'local';
    if (!explicitInternational && /^3\d{9}$/.test(digits)) return 'local';
    return 'international';
  }

  window.AureumClientType = Object.freeze({
    clientTypeForPhone,
    labels: Object.freeze({ local: 'Local', international: 'International', unknown: 'Unknown' })
  });
})();
