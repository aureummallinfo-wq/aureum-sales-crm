const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../../../..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'frontend/shared/contact-phone-privacy.js'), 'utf8');

function loadPrivacy({ clipboard, fallbackCopy = true } = {}) {
  const listeners = {};
  const appended = [];
  const removed = [];
  let focusRestored = false;
  const activeElement = { focus() { focusRestored = true; } };
  const body = {
    appendChild(node) { appended.push(node); node.parentNode = body; },
    removeChild(node) { removed.push(node); node.parentNode = null; }
  };
  const document = {
    activeElement,
    body,
    addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
    querySelector() { return null; },
    createElement(tagName) {
      return {
        tagName: tagName.toUpperCase(), dataset: {}, style: {}, attributes: {}, parentNode: null,
        setAttribute(name, value) { this.attributes[name] = value; },
        select() { this.selected = true; },
        setSelectionRange(start, end) { this.selection = [start, end]; },
        remove() { if (this.parentNode) this.parentNode.removeChild(this); }
      };
    },
    execCommand(command) { return fallbackCopy && command === 'copy'; }
  };
  const copied = [];
  const toasts = [];
  const navigator = { clipboard: clipboard || { writeText: async value => { copied.push(value); } } };
  const window = {
    document, navigator,
    showToast(message) { toasts.push(message); },
    setTimeout() {},
    AureumUI: { escape: value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character])) }
  };
  const context = vm.createContext({ window, document, navigator });
  vm.runInContext(SOURCE, context);
  return {
    api: window.AureumContactPrivacy, window, document, listeners, copied, toasts, appended, removed,
    get focusRestored() { return focusRestored; },
    reload() { vm.runInContext(SOURCE, context); }
  };
}

function privateControl(api, phone = '+923001234567') {
  const display = { textContent: api.mask(phone) };
  const reveal = {
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    matches(selector) { return selector === '[data-contact-phone-reveal]'; },
    hasAttribute(name) { return name === 'data-contact-phone-reveal'; },
    querySelector() { return null; },
    closest(selector) {
      if (selector === '[data-contact-phone-reveal], [data-contact-phone-copy]') return reveal;
      if (selector === '[data-contact-phone-private]') return root;
      return null;
    }
  };
  const copy = {
    matches() { return false; },
    hasAttribute() { return false; },
    closest(selector) {
      if (selector === '[data-contact-phone-reveal], [data-contact-phone-copy]') return copy;
      if (selector === '[data-contact-phone-private]') return root;
      return null;
    }
  };
  const root = {
    dataset: { contactPhone: phone, contactPhoneLabel: 'phone number for Ahmed', contactPhoneRevealed: 'false' },
    querySelector(selector) {
      if (selector === '[data-contact-phone-display]') return display;
      if (selector === '[data-contact-phone-reveal]') return reveal;
      return null;
    }
  };
  return { root, display, reveal, copy };
}

function clickEvent(target) {
  return {
    target,
    prevented: false,
    propagationStopped: false,
    immediateStopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.propagationStopped = true; },
    stopImmediatePropagation() { this.immediateStopped = true; }
  };
}

test('phone privacy markup is masked, normalized, and contains no raw value in visible or accessible labels', () => {
  const { api } = loadPrivacy();
  assert.equal(api.normalize('+92 (300) 123-4567'), '+923001234567');
  assert.equal(api.normalize('00971 50 123 4567'), '+971501234567');
  assert.equal(api.mask('+971501234567'), '+971 *** *** 4567');
  assert.doesNotMatch(api.mask('+971501234567'), /[\u0000-\u001f\u007f]/, 'mask output must never contain control characters');

  const html = api.render('+92 (300) 123-4567', { label: 'phone number for Ahmed' });
  assert.match(html, /data-contact-phone="\+923001234567"/);
  assert.match(html, /data-contact-phone-display>\+92 \*\*\* \*\*\* 4567</);
  assert.match(html, /data-contact-phone-reveal/);
  assert.match(html, /aria-label="Show phone number for Ahmed"/);
  assert.match(html, /<span aria-hidden="true">i<\/span>/);
  assert.match(html, /aria-label="Copy phone number for Ahmed"/);
  assert.doesNotMatch(html, /title=/);
  assert.doesNotMatch(html, /aria-label="[^"]*923001234567/);
  assert.doesNotMatch(html.replace(/\sdata-contact-phone="[^"]*"/, ''), /\+923001234567/, 'full number belongs only in the action data attribute while masked');
});

test('multiple contacts are independent, labelled and de-duplicated', () => {
  const { api } = loadPrivacy();
  const html = api.renderList([
    { label: 'Phone', value: '+92 300 1234567' },
    { label: 'WhatsApp', value: '+923001234567' },
    { label: 'Alternate', value: '+971 50 555 0199' }
  ]);
  assert.equal((html.match(/data-contact-phone-private/g) || []).length, 2);
  assert.match(html, /contact-private-kind">Phone</);
  assert.match(html, /contact-private-kind">Alternate</);
  assert.doesNotMatch(html, /contact-private-kind">WhatsApp</, 'duplicate WhatsApp value must not be repeated');
});

test('permission-denied contacts stay masked without putting the full value in the DOM', () => {
  const { api } = loadPrivacy();
  const permissions = api.permissions({ can_view_phone: false });
  const html = api.render('+923001234567', { label: 'Phone', ...permissions });
  assert.equal(permissions.canReveal, false);
  assert.equal(permissions.canCopy, false);
  assert.doesNotMatch(html, /data-contact-phone=/);
  assert.doesNotMatch(html, /data-contact-phone-reveal|data-contact-phone-copy/);
  assert.doesNotMatch(html, /\+923001234567/);
});

test('serialized false and zero permission values deny reveal and copy', () => {
  const { api } = loadPrivacy();
  for (const denied of [false, 'false', 0, '0']) {
    const permissions = api.permissions({ can_view_phone: denied });
    assert.equal(permissions.canReveal, false);
    assert.equal(permissions.canCopy, false);
    assert.equal(api.permissions({ can_reveal_phone: denied }).canReveal, false);
    assert.equal(api.permissions({ can_copy_phone: denied }).canCopy, false);
  }
});

test('Meta payload redaction clones direct and field-data contact values without changing source data', () => {
  const { api } = loadPrivacy();
  const source = {
    phone: '+92 300 1234567',
    normalized_phone: '+923001234567',
    phone_validation_status: 'valid',
    nested: {
      whatsappNumber: '+971 50 555 0199',
      field_data: [
        { name: 'phone_number', values: ['+44 7700 900123'] },
        { key: 'whatsapp_number', value: '+1 202 555 0198' },
        { name: 'campaign_name', values: ['Winter campaign'] }
      ]
    }
  };
  const snapshot = JSON.parse(JSON.stringify(source));
  const display = api.redactPayload(source);
  assert.deepEqual(source, snapshot, 'redaction must never mutate the editable/source payload');
  assert.equal(display.phone, '+92 *** *** 4567');
  assert.equal(display.normalized_phone, '+92 *** *** 4567');
  assert.equal(display.phone_validation_status, 'valid');
  assert.equal(display.nested.whatsappNumber, '+971 *** *** 0199');
  assert.equal(display.nested.field_data[0].values[0], '+44 *** *** 0123');
  assert.equal(display.nested.field_data[1].value, '+1 *** *** 0198');
  assert.equal(display.nested.field_data[2].values[0], 'Winter campaign');
  assert.doesNotMatch(JSON.stringify(display), /923001234567|971505550199|447700900123|12025550198/);
});

test('reveal and hide use the approved i control and stop the registry row click', async () => {
  const app = loadPrivacy();
  const controls = privateControl(app.api);
  const first = clickEvent(controls.reveal);
  await app.api.handleClick(first);
  assert.equal(controls.display.textContent, '+923001234567');
  assert.equal(controls.root.dataset.contactPhoneRevealed, 'true');
  assert.equal(controls.reveal.attributes['aria-pressed'], 'true');
  assert.equal(controls.reveal.attributes['aria-label'], 'Hide phone number for Ahmed');
  assert.equal(first.prevented, true);
  assert.equal(first.immediateStopped, true, 'row-level delegated click listeners must not run');

  const second = clickEvent(controls.reveal);
  await app.api.handleClick(second);
  assert.equal(controls.display.textContent, '+92 *** *** 4567');
  assert.equal(controls.reveal.attributes['aria-label'], 'Show phone number for Ahmed');
  assert.equal(second.immediateStopped, true);
});

test('copy uses the normalized full value without revealing it and stops the registry row click', async () => {
  const app = loadPrivacy();
  const controls = privateControl(app.api, '+92 (300) 123-4567');
  const event = clickEvent(controls.copy);
  await app.api.handleClick(event);
  assert.deepEqual(app.copied, ['+923001234567']);
  assert.equal(controls.display.textContent, app.api.mask('+92 (300) 123-4567'));
  assert.deepEqual(app.toasts, ['Number copied']);
  assert.equal(event.immediateStopped, true, 'copy must not open the containing registry row');
});

test('clipboard failure falls back to a temporary textarea and restores focus', async () => {
  const app = loadPrivacy({ clipboard: { writeText: async () => { throw new Error('blocked'); } } });
  assert.equal(await app.api.copyText('+92 (300) 123-4567'), true);
  assert.equal(app.appended.length, 1);
  assert.equal(app.appended[0].value, '+923001234567');
  assert.equal(app.appended[0].selected, true);
  assert.deepEqual(app.appended[0].selection, [0, 13]);
  assert.equal(app.removed.length, 1);
  assert.equal(app.focusRestored, true);
});

test('initialization is idempotent and never registers duplicate delegated listeners', () => {
  const app = loadPrivacy();
  assert.equal(app.listeners.click.length, 1);
  app.reload();
  app.api.init(app.document);
  assert.equal(app.listeners.click.length, 1);
});

test('active registry renderers and assets use the shared privacy controller', () => {
  const sources = {
    customers: fs.readFileSync(path.join(ROOT, 'frontend/features/customers/customers-module.js'), 'utf8'),
    leads: fs.readFileSync(path.join(ROOT, 'frontend/features/leads/leads-module.js'), 'utf8'),
    followups: fs.readFileSync(path.join(ROOT, 'frontend/features/follow-ups/followups-module.js'), 'utf8'),
    meta: fs.readFileSync(path.join(ROOT, 'frontend/meta-intake-runtime.js'), 'utf8'),
    dashboard: fs.readFileSync(path.join(ROOT, 'frontend/features/dashboard/dashboard-module.js'), 'utf8'),
    reportsUsers: fs.readFileSync(path.join(ROOT, 'frontend/reports-users-runtime.js'), 'utf8'),
    shell: fs.readFileSync(path.join(ROOT, 'frontend/app-shell.js'), 'utf8'),
    fallback: fs.readFileSync(path.join(ROOT, 'frontend/app-runtime.js'), 'utf8')
  };
  assert.match(sources.customers, /customerContactMarkup\(customer\)/);
  assert.match(sources.leads, /leadContactMarkup\(lead\)/);
  assert.match(sources.followups, /followupContactMarkup\(item\)/);
  assert.match(sources.meta, /metaContactMarkup\(item\)/);
  assert.match(sources.meta, /AureumContactPrivacy\?\.redactPayload/);
  assert.match(sources.meta, /JSON\.stringify\(displayPayload, null, 2\)/);
  assert.doesNotMatch(sources.meta, /JSON\.stringify\(p, null, 2\)/, 'Meta raw payload must never render unredacted phone fields');
  assert.match(sources.dashboard, /dashboardPrivatePhone\(item, leadName\)/);
  assert.match(sources.dashboard, /<\/button><div class="dashboard-private-phone">\$\{dashboardPrivatePhone\(item, leadName\)\}/, 'Dashboard privacy actions must sit outside the Open lead button');
  assert.match(sources.reportsUsers, /privatePhoneMarkup\(item\.phone, item, `phone number for \$\{item\.leadName/);
  assert.match(sources.reportsUsers, /privatePhoneMarkup\(item\.phone, item, `phone number for \$\{item\.customerName/);
  assert.match(sources.reportsUsers, /userIdentityMeta\(item\)/);
  assert.match(sources.reportsUsers, /<small>Phone<\/small><div>\$\{privatePhoneMarkup\(item\.phone/);
  assert.match(sources.leads, /const leadContactMarkup = lead => \{[\s\S]*?privacy\.renderList\(\[/);
  assert.match(sources.leads, /\{ label: 'Phone', value: lead\?\.phone, normalizedValue: lead\?\.normalized_phone \}/);
  assert.match(sources.leads, /\{ label: 'WhatsApp', value: lead\?\.whatsapp_number \}/);
  assert.match(sources.leads, /const overview = .*\$\{contactDetailItem\(lead\)\}/);
  assert.doesNotMatch(sources.shell, /function renderLeadDrawer\(|id="lead-note-form"/, 'The retired shell lead widget must not bypass the private contact renderer');
  assert.match(sources.shell, /protectedContactList\(c, c\.full_name\)/);
  assert.match(sources.followups, /function followupContactMarkup\(item\) \{[\s\S]*?privacy\.render\(entry\.number,/);
  assert.match(sources.followups, /data-label="Number" data-followup-phone>\$\{followupContactMarkup\(item\)\}/);
  assert.doesNotMatch(sources.shell, /<div class="detail-value">\$\{f\.phone\}<\/div>|0321-4829100/);
  assert.match(sources.fallback, /window\.renderFollowupDrawer \? window\.renderFollowupDrawer\(\) : renderFollowupUnavailable\(\)/);
  assert.doesNotMatch(sources.fallback, /function renderFollowupDrawer\(|function renderCreateFollowupDrawer\(/, 'The retired widget must not bypass the private follow-up renderer');
  assert.doesNotMatch(sources.followups, /title="\$\{esc\(item\.phone\)\}"|aria-label="Full number|data-followup-module-copy-phone/);
  assert.doesNotMatch(sources.reportsUsers, /AureumUI\.escape\(item\.phone \|\| ['"][-—]['"]\)/, 'report drilldowns must not expose raw phone text');

  const index = fs.readFileSync(path.join(ROOT, 'frontend/index.html'), 'utf8');
  const privacyPosition = index.indexOf('/shared/contact-phone-privacy.js?v=20261215-contact-privacy-1');
  assert.ok(privacyPosition > -1);
  for (const asset of ['/features/dashboard/dashboard-module.js', '/features/leads/leads-module.js', '/features/customers/customers-module.js', '/features/follow-ups/followups-module.js', '/reports-users-runtime.js', '/meta-intake-runtime.js']) {
    assert.ok(privacyPosition < index.indexOf(asset), `privacy controller must load before ${asset}`);
  }
  assert.match(index, /aureum-design-system\.css[^"\n]*contact-privacy=20261215-1/);
  assert.match(index, /app-shell\.js[^"\n]*contact-privacy=20261215-1/);
  assert.match(index, /app-runtime\.js[^"\n]*contact-privacy=20261215-1/);

  const css = fs.readFileSync(path.join(ROOT, 'frontend/aureum-design-system.css'), 'utf8');
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*?\.contact-private-action \{ min-width: 46px; min-height: 44px; \}/);
  assert.match(css, /\.contact-private-reveal \{ min-width: 44px; width: 44px; \}/);
});
