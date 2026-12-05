(function initializeAureumClientType() {
  function clientTypeForPhone(value) {
    let digits = String(value ?? '').replace(/\D/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (!digits) return 'unknown';
    if (digits.startsWith('92') || digits.startsWith('0') || digits.startsWith('3')) return 'local';
    return 'international';
  }

  window.AureumClientType = Object.freeze({
    clientTypeForPhone,
    labels: Object.freeze({ local: 'Local', international: 'International', unknown: 'Unknown' })
  });
})();
