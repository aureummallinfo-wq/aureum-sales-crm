(function initializeFollowUpMessageFormat(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AureumFollowUpMessageFormat = api;
}(typeof window !== 'undefined' ? window : globalThis, function createFollowUpMessageFormat() {
  const SALES_REMARKS_LABEL = 'Sales Remarks:';
  const CHANNELS = Object.freeze(['WhatsApp', 'SMS', 'Email', 'Catalogue']);
  const CHANNEL_ALIASES = Object.freeze({
    whatsapp: 'WhatsApp',
    sms: 'SMS',
    email: 'Email',
    catalogue: 'Catalogue',
    'catalogue sent': 'Catalogue'
  });
  const PREFIXES = Object.freeze({
    WhatsApp: Object.freeze({
      Sent: 'WhatsApp message was sent to the customer via WhatsApp.',
      Delivered: 'WhatsApp message was delivered to the customer.',
      Read: 'Customer read the WhatsApp message.',
      'Customer replied': 'Customer replied on WhatsApp.',
      'No reply': 'No reply was received on WhatsApp.',
      Failed: 'WhatsApp message failed to send.'
    }),
    SMS: Object.freeze({
      Sent: 'SMS was sent to the customer via SMS.',
      Delivered: 'SMS was delivered to the customer.',
      'Customer replied': 'Customer replied to the SMS.',
      'No reply': 'No reply was received to the SMS.',
      'Delivery failed': 'SMS could not be delivered to the customer.'
    }),
    Email: Object.freeze({
      Sent: 'Email was sent to the customer.',
      Opened: 'Customer opened the email.',
      'Customer replied': 'Customer replied to the email.',
      'No reply': 'No reply was received by email.',
      Bounced: 'The email bounced and was not delivered.'
    }),
    Catalogue: Object.freeze({
      'Sent/shared': 'Catalogue was shared with the customer.',
      'Customer requested details': 'Customer requested more catalogue details.',
      'Customer replied': 'Customer replied after receiving the catalogue.',
      'Not delivered': 'The catalogue could not be delivered to the customer.'
    })
  });

  const clean = value => String(value ?? '').trim().replace(/\r\n?/g, '\n');
  const canonicalChannel = value => CHANNEL_ALIASES[clean(value).toLowerCase()] || '';
  const exactOutcome = (channel, value) => {
    const normalized = clean(value).toLowerCase();
    return Object.keys(PREFIXES[channel] || {}).find(item => item.toLowerCase() === normalized) || '';
  };
  const canonicalOutcome = (channelValue, outcomeValue) => {
    const channel = canonicalChannel(channelValue);
    return channel ? exactOutcome(channel, outcomeValue) : '';
  };
  const defaultOutcome = channelValue => {
    const channel = canonicalChannel(channelValue);
    return channel ? Object.keys(PREFIXES[channel] || {})[0] || '' : '';
  };
  const messagePrefix = (channelValue, outcomeValue) => {
    const channel = canonicalChannel(channelValue);
    if (!channel) return '';
    const requestedOutcome = clean(outcomeValue);
    const outcome = canonicalOutcome(channel, requestedOutcome) || (requestedOutcome ? '' : defaultOutcome(channel));
    if (!outcome) return '';
    return PREFIXES[channel][outcome] || `${channel} message was recorded for the customer.`;
  };
  const allPrefixes = () => Object.values(PREFIXES).flatMap(group => Object.values(group));
  const extractSalesRemarks = rawNote => {
    const note = clean(rawNote);
    if (!note) return '';
    const marker = /(?:^|\n)Sales?\s+Remarks\s*:\s*/i.exec(note);
    if (marker) return note.slice(marker.index + marker[0].length).trim();
    const prefix = allPrefixes().find(value => note === value || note.startsWith(`${value}\n`));
    return prefix ? note.slice(prefix.length).trim() : note;
  };
  const formatTaskMessage = ({ channel, outcome, salesRemarks, note } = {}) => {
    const canonical = canonicalChannel(channel);
    if (!canonical) return clean(note ?? salesRemarks);
    const prefix = messagePrefix(canonical, outcome);
    if (!prefix) return clean(note ?? salesRemarks);
    const remarks = extractSalesRemarks(salesRemarks !== undefined ? salesRemarks : note);
    return `${prefix}\n${SALES_REMARKS_LABEL}${remarks ? ` ${remarks}` : ''}`;
  };
  const normalizeTaskNote = (context = {}, note = '') => {
    const taskType = clean(context.task_type ?? context.activity_type ?? context.follow_up_type ?? context.type).toLowerCase();
    const channel = canonicalChannel(context.task_channel ?? context.task_subtype ?? context.channel ?? (taskType === 'message' ? context.follow_up_type ?? context.type : ''));
    if (taskType !== 'message' && !channel) return clean(note);
    return formatTaskMessage({ channel, outcome: context.task_outcome ?? context.outcome, note });
  };

  return { SALES_REMARKS_LABEL, CHANNELS, PREFIXES, canonicalChannel, canonicalOutcome, defaultOutcome, messagePrefix, extractSalesRemarks, formatTaskMessage, normalizeTaskNote };
}));
