(function createAureumContactPrivacy(global) {
  'use strict';

  if (global.AureumContactPrivacy) {
    global.AureumContactPrivacy.init?.();
    return;
  }

  const boundDocuments = new WeakSet();
  const twoDigitCallingCodes = new Set(['20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47', '48', '49', '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66', '81', '82', '84', '86', '90', '91', '92', '93', '94', '95', '98']);
  const escape = value => global.AureumUI?.escape
    ? global.AureumUI.escape(String(value ?? ''))
    : String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

  function normalize(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const digits = raw.replace(/\D/g, '');
    if (!digits) return '';
    if (raw.startsWith('+')) return `+${digits}`;
    if (digits.startsWith('00') && digits.length > 6) return `+${digits.slice(2)}`;
    return digits;
  }

  function internationalCallingCode(digits) {
    if (digits.startsWith('1') || digits.startsWith('7')) return digits.slice(0, 1);
    if (twoDigitCallingCodes.has(digits.slice(0, 2))) return digits.slice(0, 2);
    return digits.slice(0, Math.min(3, Math.max(1, digits.length - 4)));
  }

  function mask(value) {
    const normalized = normalize(value);
    const digits = normalized.replace(/\D/g, '');
    if (!digits) return 'Not available';
    if (digits.length <= 4) return '*'.repeat(Math.max(4, digits.length));
    const suffix = digits.slice(-4);
    const country = normalized.startsWith('+') ? `+${internationalCallingCode(digits)} ` : '';
    return `${country}*** *** ${suffix}`;
  }

  function contactFieldKey(value) {
    const key = String(value ?? '')
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!key || /(?:^|_)(?:validation|validity|status|reason|quality|format|country|type)(?:_|$)/.test(key)) return false;
    return /(?:^|_)(?:phone|phones|mobile|mobiles|telephone|tel|whatsapp)(?:_|$)/.test(key)
      || /(?:^|_)contact_(?:number|numbers|no)(?:_|$)/.test(key);
  }

  function redactPayload(source) {
    const seen = new WeakMap();
    const descriptorKeys = new Set(['name', 'key', 'field_name', 'fieldName']);
    const answerKeys = new Set(['value', 'values', 'answer', 'answers', 'data']);
    const redactValue = value => {
      const masked = mask(value);
      return masked === 'Not available' ? '[redacted]' : masked;
    };
    const clone = (value, sensitive = false) => {
      if (value === null || value === undefined) return value;
      if (typeof value !== 'object') return sensitive ? redactValue(value) : value;
      if (seen.has(value)) return '[Circular]';
      const output = Array.isArray(value) ? [] : {};
      seen.set(value, output);
      if (Array.isArray(value)) {
        value.forEach(item => output.push(clone(item, sensitive)));
        return output;
      }
      const descriptor = Object.entries(value).find(([key]) => descriptorKeys.has(key))?.[1];
      const descriptorIsContact = contactFieldKey(descriptor);
      Object.entries(value).forEach(([key, child]) => {
        const childIsContact = contactFieldKey(key)
          || (descriptorIsContact && answerKeys.has(key));
        output[key] = clone(child, sensitive || childIsContact);
      });
      return output;
    };
    return clone(source);
  }

  function permissions(record = {}) {
    const denied = value => value === false || value === 0 || String(value ?? '').trim().toLowerCase() === 'false' || String(value ?? '').trim() === '0';
    const canView = !denied(record?.can_view_phone) && !denied(record?.canViewPhone);
    return {
      canReveal: canView && !denied(record?.can_reveal_phone) && !denied(record?.canRevealPhone),
      canCopy: canView && !denied(record?.can_copy_phone) && !denied(record?.canCopyPhone)
    };
  }

  function render(value, options = {}) {
    const normalized = normalize(options.normalizedValue || value);
    if (!normalized) return `<span class="contact-private contact-private-empty">${escape(options.emptyLabel || 'Not available')}</span>`;
    const label = String(options.label || 'phone number').trim() || 'phone number';
    const visibleLabel = options.showLabel ? `<span class="contact-private-kind">${escape(label)}</span>` : '';
    const canReveal = options.canReveal !== false;
    const canCopy = options.canCopy !== false;
    if (!canReveal && !canCopy) return `<span class="contact-private contact-private-restricted">${visibleLabel}<span class="contact-private-display">${escape(mask(normalized))}</span></span>`;
    const reveal = canReveal ? `<button type="button" class="contact-private-action contact-private-reveal" data-contact-phone-reveal aria-pressed="false" aria-label="Show ${escape(label)}"><span aria-hidden="true">i</span></button>` : '';
    const copy = canCopy ? `<button type="button" class="contact-private-action contact-private-copy" data-contact-phone-copy aria-label="Copy ${escape(label)}">Copy</button>` : '';
    const actions = reveal || copy ? `<span class="contact-private-actions">${reveal}${copy}</span>` : '';
    return `<span class="contact-private${options.className ? ` ${escape(options.className)}` : ''}" data-contact-phone-private data-contact-phone="${escape(normalized)}" data-contact-phone-label="${escape(label)}" data-contact-phone-revealed="false">${visibleLabel}<span class="contact-private-display" data-contact-phone-display>${escape(mask(normalized))}</span>${actions}</span>`;
  }

  function renderList(entries, options = {}) {
    const source = Array.isArray(entries) ? entries : [];
    const seen = new Set();
    const contacts = source.map((entry, index) => {
      const item = entry && typeof entry === 'object' ? entry : { value: entry };
      const normalized = normalize(item.normalizedValue || item.value);
      if (!normalized || seen.has(normalized)) return null;
      seen.add(normalized);
      return { ...item, normalizedValue: normalized, label: item.label || `Phone ${index + 1}` };
    }).filter(Boolean);
    if (!contacts.length) return `<span class="contact-private contact-private-empty">${escape(options.emptyLabel || 'Not available')}</span>`;
    const showLabel = options.showLabels ?? contacts.length > 1;
    return `<span class="contact-private-list">${contacts.map(contact => render(contact.value, {
      ...options,
      ...contact,
      canReveal: contact.canReveal ?? options.canReveal,
      canCopy: contact.canCopy ?? options.canCopy,
      showLabel
    })).join('')}</span>`;
  }

  function temporaryStatus(message) {
    const document = global.document;
    if (!document?.body || !document.createElement) return;
    let status = document.querySelector?.('[data-contact-phone-status]');
    if (!status) {
      status = document.createElement('div');
      status.className = 'contact-private-status';
      status.dataset.contactPhoneStatus = '';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      status.setAttribute('aria-atomic', 'true');
      document.body.appendChild(status);
    }
    status.textContent = message;
    global.setTimeout?.(() => { if (status.textContent === message) status.textContent = ''; }, 2600);
  }

  function notify(message) {
    if (typeof global.showToast === 'function') global.showToast(message);
    else temporaryStatus(message);
  }

  function fallbackCopy(text) {
    const document = global.document;
    if (!document?.body || !document.createElement || typeof document.execCommand !== 'function') return false;
    const activeElement = document.activeElement;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.setAttribute('aria-hidden', 'true');
    textarea.tabIndex = -1;
    textarea.style.position = 'fixed';
    textarea.style.inset = '0 auto auto -9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange?.(0, text.length);
    let copied = false;
    try { copied = document.execCommand('copy') === true; } catch { copied = false; }
    textarea.remove?.();
    if (textarea.parentNode) textarea.parentNode.removeChild(textarea);
    activeElement?.focus?.({ preventScroll: true });
    return copied;
  }

  async function copyText(value) {
    const normalized = normalize(value);
    if (!normalized) return false;
    try {
      if (global.navigator?.clipboard?.writeText) {
        await global.navigator.clipboard.writeText(normalized);
        return true;
      }
    } catch {
      // Older browsers and non-secure contexts fall through to the temporary
      // textarea path. It is removed immediately after the copy attempt.
    }
    return fallbackCopy(normalized);
  }

  function setRevealed(root, revealed) {
    const phone = root?.dataset?.contactPhone || '';
    const display = root?.querySelector?.('[data-contact-phone-display]');
    const button = root?.querySelector?.('[data-contact-phone-reveal]');
    if (!phone || !display || !button) return;
    root.dataset.contactPhoneRevealed = String(revealed);
    display.textContent = revealed ? phone : mask(phone);
    button.setAttribute('aria-pressed', String(revealed));
    button.setAttribute('aria-label', `${revealed ? 'Hide' : 'Show'} ${root.dataset.contactPhoneLabel || 'phone number'}`);
  }

  async function handleClick(event) {
    const action = event.target?.closest?.('[data-contact-phone-reveal], [data-contact-phone-copy]');
    if (!action) return;
    const root = action.closest?.('[data-contact-phone-private]');
    if (!root) return;
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    event.stopPropagation?.();
    if (action.matches?.('[data-contact-phone-reveal]') || action.hasAttribute?.('data-contact-phone-reveal')) {
      setRevealed(root, root.dataset.contactPhoneRevealed !== 'true');
      return;
    }
    const copied = await copyText(root.dataset.contactPhone || '');
    notify(copied ? 'Number copied' : 'Unable to copy number');
  }

  function init(document = global.document) {
    if (!document?.addEventListener || boundDocuments.has(document)) return false;
    boundDocuments.add(document);
    document.addEventListener('click', handleClick);
    return true;
  }

  global.AureumContactPrivacy = { copyText, handleClick, init, mask, normalize, permissions, redactPayload, render, renderList, setRevealed };
  init();
}(window));
