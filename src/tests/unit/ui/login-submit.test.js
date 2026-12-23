const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/app-shell.js'), 'utf8');
const handlers = source.slice(source.indexOf('let loginAttempt = null;'), source.indexOf('function renderLogin()'));

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function harness() {
  const requests = [], notifications = [], loadCalls = [];
  function element(fields = {}) {
    return { attributes: {}, textContent: '', disabled: false, hidden: false, setAttribute(name, value) { this.attributes[name] = value; }, ...fields };
  }
  function createForm() {
    const fields = {
      '#userIdentifier': element({ value: 'agent@example.test' }),
      '#userPassword': element({ value: 'test-only', type: 'password', focus() { this.focused = true; } }),
      '.login-submit-label': element(),
      '.login-submit-loading': element({ hidden: true }),
      '[data-toggle-password]': element(),
      '#login-error-msg': element({ replaceChildren(child) { this.children = [child]; } })
    };
    fields['.login-submit'] = element({ querySelector: selector => fields[selector] });
    return element({ fields, valid: true, reportValidity() { return this.valid; }, querySelector: selector => fields[selector] });
  }
  let form = createForm();
  let revision = 0;
  const progress = element();
  const state = { authUser: null, loginError: '', role: '', screen: 'login' };
  const sandbox = {
    state, document: { querySelector(selector) { return selector === '#login-form' ? form : selector === '#login-progress-msg' ? progress : null; }, createElement: () => element() },
    icons: { eye: '<svg></svg>' }, portalSessionKey: () => `${revision}:${state.authUser?.id || ''}`,
    apiFetch(url, options) { const request = { url, options, ...deferred() }; requests.push(request); return request.promise; },
    window: { aureumEnsurePresenceHeartbeat: () => notifications.push('presence'), aureumEnsureNotificationPolling: () => notifications.push('notifications') },
    render: () => loadCalls.push('render'), loadDashboard: () => loadCalls.push('dashboard'), loadFollowups: () => loadCalls.push('followups'),
    showToast: message => notifications.push(message)
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(handlers, ctx);
  return {
    get form() { return form; }, progress, state, requests, notifications, loadCalls,
    submit() { return ctx.submitLogin({ preventDefault() {}, currentTarget: form }); },
    active() { return ctx.currentLoginAttempt(); },
    replaceForm() { form = createForm(); ctx.setLoginBusy(form, Boolean(ctx.currentLoginAttempt())); },
    session(user) { revision++; state.authUser = user; state.screen = user ? 'dashboard' : 'login'; }
  };
}

test('invalid login form never starts the request', async () => {
  const h = harness(); h.form.valid = false;
  await h.submit();
  assert.equal(h.requests.length, 0);
  assert.equal(h.form.fields['.login-submit'].disabled, false);
});

test('pending login is announced immediately and duplicate submissions cannot start requests', async () => {
  const h = harness(); const pending = h.submit();
  assert.equal(h.requests.length, 1);
  assert.equal(h.form.attributes['aria-busy'], 'true');
  assert.equal(h.form.fields['.login-submit'].disabled, true);
  assert.equal(h.form.fields['.login-submit-loading'].hidden, false);
  assert.equal(h.form.fields['.login-submit-label'].hidden, true);
  assert.equal(h.progress.textContent, 'Signing in\u2026');
  await h.submit();
  h.replaceForm();
  await h.submit();
  assert.equal(h.requests.length, 1, 'a redraw must not reset the pending attempt latch');
  h.requests[0].resolve({ user: { id: 'one', role: 'sales_agent' } });
  await pending;
  assert.equal(h.state.authUser.id, 'one');
  assert.equal(h.state.role, 'SALES_AGENT');
  assert.deepEqual(h.loadCalls, ['render', 'dashboard', 'followups']);
  assert.deepEqual(h.notifications, ['presence', 'notifications', 'Welcome to the Aureum workspace']);
  assert.equal(h.active(), null);
});

test('failed sign-in restores a usable retry, identifier, masked empty password and live error', async () => {
  const h = harness();
  h.form.fields['#userPassword'].type = 'text';
  const pending = h.submit();
  h.requests[0].reject(new Error('<b>Invalid credentials</b>'));
  await pending;
  assert.equal(h.form.attributes['aria-busy'], 'false');
  assert.equal(h.form.fields['.login-submit'].disabled, false);
  assert.equal(h.form.fields['.login-submit-label'].hidden, false);
  assert.equal(h.form.fields['.login-submit-loading'].hidden, true);
  assert.equal(h.form.fields['#userIdentifier'].value, 'agent@example.test');
  assert.equal(h.form.fields['#userPassword'].value, '');
  assert.equal(h.form.fields['#userPassword'].type, 'password');
  assert.equal(h.form.fields['#userPassword'].focused, true);
  assert.equal(h.form.fields['[data-toggle-password]'].attributes['aria-pressed'], 'false');
  assert.equal(h.form.fields['#login-error-msg'].children[0].textContent, '<b>Invalid credentials</b>');
  assert.equal(h.progress.textContent, '');
  assert.equal(h.active(), null);
  h.form.fields['#userPassword'].value = 'retry-test-only';
  const retry = h.submit();
  assert.equal(h.requests.length, 2);
  h.requests[1].resolve({ user: { id: 'one', role: 'sales_agent' } }); await retry;
  assert.equal(h.state.authUser.id, 'one');
});

test('old attempt completion cannot repopulate another session or unlock its new request', async () => {
  const h = harness(); const stale = h.submit();
  h.session({ id: 'replacement' }); h.session(null);
  h.replaceForm(); const next = h.submit();
  assert.equal(h.requests.length, 2);
  h.requests[0].resolve({ user: { id: 'stale', role: 'sales_manager' } }); await stale;
  assert.equal(h.state.authUser, null);
  assert.equal(h.form.fields['.login-submit'].disabled, true);
  assert.equal(h.active().identifier, 'agent@example.test');
  h.requests[1].resolve({ user: { id: 'current', role: 'sales_agent' } }); await next;
  assert.equal(h.state.authUser.id, 'current');
  h.session(null); h.replaceForm();
  const afterLogout = h.submit();
  assert.equal(h.requests.length, 3);
  h.requests[2].reject(Object.assign(new Error('save error'), { code: 'SAVE_UNCONFIRMED' })); await afterLogout;
  assert.equal(h.form.fields['#login-error-msg'].children[0].textContent, 'Unable to confirm sign-in. Please try again.');
  assert.equal(h.active(), null);
});
