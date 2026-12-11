const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUTPUT_ROOT = path.resolve(ROOT, 'output', 'browser-qa');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
].filter(Boolean);

const QA_SERVER_OS_ENV_KEYS = [
  'PATH',
  'Path',
  'SystemRoot',
  'SYSTEMROOT',
  'WINDIR',
  'ComSpec',
  'COMSPEC',
  'PATHEXT',
  'TEMP',
  'TMP',
  'TMPDIR',
  'TZ',
  'LANG',
  'CI'
];

function createSafeQaServerEnv(sourceEnv = process.env, port) {
  const env = {};
  for (const key of QA_SERVER_OS_ENV_KEYS) {
    if (sourceEnv[key] !== undefined) env[key] = sourceEnv[key];
  }
  return {
    ...env,
    NODE_ENV: 'test',
    PORT: String(port),
    DATABASE_URL: '',
    DATABASE_URL_UNPOOLED: '',
    AUREUM_DATABASE_DRIVER: 'neon',
    AUREUM_PERSISTENCE: '0',
    AUREUM_WORKSPACE_ID: 'workspace_default',
    AUREUM_TEAM_COMMUNICATION: 'false',
    VERCEL_ENV: ''
  };
}

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

async function waitForHttp(url, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_500) });
      if (response.ok) return response;
      lastError = new Error(`${response.status} ${response.statusText}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError?.message || 'no response'}`);
}

class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const request = this.pending.get(message.id);
        if (!request) return;
        this.pending.delete(message.id);
        if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
        else request.resolve(message.result || {});
        return;
      }
      this.events.push(message);
    });
    socket.addEventListener('close', () => {
      for (const request of this.pending.values()) request.reject(new Error('Chrome DevTools connection closed.'));
      this.pending.clear();
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out connecting to Chrome DevTools.')), 10_000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', event => { clearTimeout(timer); reject(event.error || new Error('Chrome DevTools connection failed.')); }, { once: true });
    });
    return new CdpClient(socket);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket.close();
  }
}

async function waitForExpression(cdp, expression, description, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let lastValue;
  while (Date.now() < deadline) {
    const result = await cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (result.exceptionDetails) throw new Error(`Browser evaluation failed while waiting for ${description}.`);
    lastValue = result.result?.value;
    if (lastValue) return lastValue;
    await sleep(125);
  }
  throw new Error(`Timed out waiting for ${description}; last value: ${JSON.stringify(lastValue)}`);
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (result.exceptionDetails) {
    const description = result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Browser evaluation failed.';
    throw new Error(description);
  }
  return result.result?.value;
}

async function navigate(cdp, url, readyExpression, description) {
  await cdp.send('Page.navigate', { url });
  await waitForExpression(cdp, "document.readyState === 'complete'", `${description} document`);
  if (readyExpression) await waitForExpression(cdp, readyExpression, description);
}

async function setViewport(cdp, width, height, mobile = false) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
    screenWidth: width,
    screenHeight: height
  });
}

async function screenshot(cdp, outputPath) {
  const metrics = await cdp.send('Page.getLayoutMetrics');
  const width = Math.max(1, Math.ceil(metrics.cssContentSize?.width || metrics.contentSize?.width || 1440));
  const height = Math.max(1, Math.ceil(metrics.cssContentSize?.height || metrics.contentSize?.height || 900));
  const clippedHeight = Math.min(height, 16_000);
  const result = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height: clippedHeight, scale: 1 }
  });
  fs.writeFileSync(outputPath, Buffer.from(result.data, 'base64'));
  return { width, height: clippedHeight };
}

function createCheckCollector() {
  const checks = [];
  const check = (name, passed, details = '') => {
    checks.push({ name, passed: Boolean(passed), details });
  };
  return { checks, check };
}

async function main() {
  const startedAt = new Date();
  const runId = startedAt.toISOString().replaceAll(':', '-').replaceAll('.', '-');
  const outputDir = path.join(OUTPUT_ROOT, runId);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aureum-browser-qa-'));
  fs.mkdirSync(outputDir, { recursive: true });

  const appPort = Number(process.env.CRM_BROWSER_QA_PORT || await freePort());
  const debugPort = Number(process.env.CRM_BROWSER_QA_DEBUG_PORT || await freePort());
  const origin = `http://127.0.0.1:${appPort}`;
  const chromePath = CHROME_CANDIDATES.find(candidate => fs.existsSync(candidate));
  assert.ok(chromePath, 'Chrome or Edge is required for browser UI QA. Set CHROME_PATH when it is installed elsewhere.');

  const serverLog = [];
  const browserLog = [];
  const server = spawn(process.execPath, ['backend/crm-api-server.js'], {
    cwd: ROOT,
    env: createSafeQaServerEnv(process.env, appPort),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  server.stdout.on('data', chunk => serverLog.push(String(chunk)));
  server.stderr.on('data', chunk => serverLog.push(String(chunk)));

  let browser;
  let cdp;
  const { checks, check } = createCheckCollector();
  const result = {
    startedAt: startedAt.toISOString(),
    origin,
    chromePath,
    outputDir,
    checks,
    screenshots: {},
    pages: {},
    browserErrors: []
  };

  try {
    await waitForHttp(`${origin}/api/health/live`);
    browser = spawn(chromePath, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--disable-crashpad',
      '--disable-dev-shm-usage',
      '--disable-features=Crashpad',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-extensions',
      '--disable-sync',
      '--no-first-run',
      '--no-default-browser-check',
      '--noerrdialogs',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1440,1000',
      'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    browser.stdout.on('data', chunk => browserLog.push(String(chunk)));
    browser.stderr.on('data', chunk => browserLog.push(String(chunk)));

    const version = await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`).then(response => response.json());
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(response => response.json());
    const target = targets.find(item => item.type === 'page' && item.webSocketDebuggerUrl);
    assert.ok(target, `No Chrome page target was available. Browser: ${version.Browser || 'unknown'}`);
    cdp = await CdpClient.connect(target.webSocketDebuggerUrl);
    await Promise.all([
      cdp.send('Page.enable'),
      cdp.send('Runtime.enable'),
      cdp.send('Network.enable'),
      cdp.send('Log.enable')
    ]);
    await setViewport(cdp, 1440, 1000, false);

    await navigate(cdp, `${origin}/login`, "Boolean(document.querySelector('#login-form'))", 'login screen');
    await evaluate(cdp, `(() => {
      const assign = (selector, value) => {
        const input = document.querySelector(selector);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      assign('#userIdentifier', 'dua@aureum.com');
      assign('#userPassword', 'Rana@123');
      document.querySelector('#login-form').requestSubmit();
      return true;
    })()`);
    await waitForExpression(cdp, "Boolean(document.querySelector('.app-shell') && document.querySelector('.sidebar'))", 'authenticated CRM shell');
    check('Sales Manager login', true, 'The seeded Sales Manager reached the authenticated CRM shell.');
    const crmEventStart = cdp.events.length;

    await navigate(cdp, `${origin}/reports`, "Boolean(document.querySelector('.report-goal-header') && document.querySelector('.report-goal-table'))", 'Sales Activity Report');
    await waitForExpression(cdp, "!document.body.innerText.includes('Loading Sales Activity Report')", 'report data');
    const reports = await evaluate(cdp, `(() => {
      const text = document.body.innerText;
      const style = getComputedStyle(document.documentElement);
      const sidebar = document.querySelector('.sidebar');
      const main = document.querySelector('.main');
      const rect = element => element ? ({ x: element.getBoundingClientRect().x, y: element.getBoundingClientRect().y, width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height }) : null;
      return {
        title: document.querySelector('.report-goal-header h2')?.textContent?.trim() || '',
        headings: [...document.querySelectorAll('h2,h3')].map(item => item.textContent.trim()),
        headers: [...document.querySelectorAll('.report-goal-table thead th')].map(item => item.textContent.trim().replace(/[↑↓↕]/g, '').replace(/\\s+/g, ' ').trim()),
        filterLabels: [...document.querySelectorAll('.report-filter-grid label')].map(item => item.childNodes[0]?.textContent?.trim() || ''),
        cardLabels: [...document.querySelectorAll('.report-goal-metrics .report-metric-label')].map(item => item.textContent.trim()),
        activeNav: document.querySelector('.nav-item.active')?.textContent?.trim().replace(/\\s+/g, ' ') || '',
        hasHourly: [...document.querySelectorAll('h3')].some(item => /hourly activity report/i.test(item.textContent)),
        hasManagerCoaching: Boolean(document.querySelector('#manager-coaching-form')),
        hasCsv: Boolean(document.querySelector('[data-report-export="agent_report"]')),
        theme: {
          sidebar: sidebar ? getComputedStyle(sidebar).backgroundColor : '',
          gold: style.getPropertyValue('--gold').trim(),
          paper: style.getPropertyValue('--paper').trim(),
          body: getComputedStyle(document.body).backgroundColor
        },
        layout: {
          viewportWidth: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          sidebar: rect(sidebar),
          main: rect(main)
        },
        badCharacter: /[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F\\uFFFD]/.test(text),
        errorText: /unable to load|something went wrong|database is temporarily unavailable/i.test(text)
      };
    })()`);
    result.pages.reportsDesktop = reports;
    const expectedReportHeaders = ['Agent', 'Assigned', 'Contacted', 'ART%', 'Overdue', 'Closed', 'Not Interested', 'Last Activity', 'Action'];
    check('Reports title', reports.title === 'Sales Activity Report', reports.title);
    check('Reports table columns', JSON.stringify(reports.headers) === JSON.stringify(expectedReportHeaders), reports.headers.join(' | '));
    check('Reports filters', ['Date', 'Team', 'Agent', 'Lead status', 'Lead source', 'Follow-up status', 'Client type', 'City'].every(label => reports.filterLabels.includes(label)), reports.filterLabels.join(' | '));
    check('Reports activity sections', reports.hasHourly && reports.headings.includes('Recorded sales activity') && reports.headings.includes('Next contact queue'), reports.headings.join(' | '));
    check('Reports manager coaching', reports.hasManagerCoaching, 'Manager coaching form is rendered for Sales Manager.');
    check('Reports CSV control', reports.hasCsv, 'CSV export control is visible.');
    check('Reports sidebar state', /^Reports\b/.test(reports.activeNav), reports.activeNav);
    check('Reports theme tokens', Boolean(reports.theme.gold && reports.theme.sidebar && reports.theme.paper), JSON.stringify(reports.theme));
    check('Reports desktop overflow', reports.layout.documentWidth <= reports.layout.viewportWidth + 2, JSON.stringify(reports.layout));
    check('Reports rendered without error state', !reports.errorText, reports.errorText ? 'Visible error text was found.' : 'No visible report error state.');
    check('Reports text encoding', !reports.badCharacter, reports.badCharacter ? 'A replacement/control character is visible.' : 'No replacement/control characters are visible.');
    const reportDesktopPath = path.join(outputDir, 'reports-desktop.png');
    result.screenshots.reportsDesktop = { path: reportDesktopPath, ...(await screenshot(cdp, reportDesktopPath)) };

    const firstAgentId = await evaluate(cdp, "document.querySelector('[data-report-agent]')?.getAttribute('data-report-agent') || ''");
    if (firstAgentId) {
      await evaluate(cdp, "document.querySelector('[data-report-agent]').click(); true");
      await waitForExpression(cdp, "Boolean(document.querySelector('.report-activity-drawer') && !document.querySelector('.report-activity-drawer h2')?.textContent.includes('Loading'))", 'agent activity drawer');
      await sleep(350);
      const drawer = await evaluate(cdp, `(() => ({
        title: document.querySelector('.report-activity-drawer h2')?.textContent?.trim() || '',
        tabs: [...document.querySelectorAll('.report-activity-drawer [data-report-tab]')].map(item => item.textContent.trim()),
        hasQueue: [...document.querySelectorAll('.report-activity-drawer h3')].some(item => item.textContent.trim() === 'Next contact queue'),
        hasManagerRemarks: [...document.querySelectorAll('.report-activity-drawer h3')].some(item => item.textContent.trim() === 'Guidance and action plan'),
        visible: (() => { const item = document.querySelector('.report-activity-drawer'); const style = item && getComputedStyle(item); return Boolean(item && item.getBoundingClientRect().width > 0 && style.visibility !== 'hidden' && Number(style.opacity || 1) >= 0.95); })()
      }))()`);
      result.pages.reportAgentDrawer = drawer;
      check('Report agent drilldown', /Activity Report$/.test(drawer.title) && drawer.tabs.includes('Activity') && drawer.hasQueue && drawer.hasManagerRemarks && drawer.visible, JSON.stringify(drawer));
      const drawerPath = path.join(outputDir, 'report-agent-drawer.png');
      result.screenshots.reportAgentDrawer = { path: drawerPath, ...(await screenshot(cdp, drawerPath)) };
    } else {
      check('Report agent drilldown', false, 'No report agent row was available.');
    }

    await navigate(cdp, `${origin}/follow-ups`, "Boolean(document.querySelector('.followup-registry-card'))", 'Follow-ups screen');
    await waitForExpression(cdp, "!document.body.innerText.includes('Refreshing the permitted follow-up schedule')", 'follow-up data');
    const followups = await evaluate(cdp, `(() => {
      const text = document.body.innerText;
      const dateOptions = [...document.querySelectorAll('[data-followup-module-date] option')].map(item => item.textContent.trim());
      const taskOptions = [...document.querySelectorAll('[data-followup-module-task-type] option')].map(item => item.textContent.trim());
      const overdueOptions = [...document.querySelectorAll('[data-followup-module-overdue-type] option')].map(item => item.textContent.trim());
      return {
        title: [...document.querySelectorAll('h1,h2')].map(item => item.textContent.trim()).find(value => value === 'Follow-ups') || '',
        headers: [...document.querySelectorAll('.followup-approved-table thead th')].map(item => item.textContent.trim().replace(/\\s+/g, ' ')),
        dateOptions,
        taskOptions,
        overdueOptions,
        maskedPhone: document.querySelector('[data-followup-phone-mask]')?.textContent?.trim() || '',
        hasCopy: Boolean(document.querySelector('[data-followup-module-copy-phone]')),
        hasAddTask: Boolean(document.querySelector('[data-followup-module-add-task]')),
        activeNav: document.querySelector('.nav-item.active')?.textContent?.trim().replace(/\\s+/g, ' ') || '',
        layout: { viewportWidth: innerWidth, documentWidth: document.documentElement.scrollWidth },
        badCharacter: /[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F\\uFFFD]/.test(text),
        errorText: /unable to load follow-ups|something went wrong|database is temporarily unavailable/i.test(text)
      };
    })()`);
    result.pages.followupsDesktop = followups;
    const expectedFollowupHeaders = ['Name', 'Number', 'Recent Task', 'Next Pending Task', 'Last Activity Date', 'Status', 'Last Activity', 'Assigned Agent', 'Add New Task'];
    check('Follow-ups table columns', JSON.stringify(followups.headers) === JSON.stringify(expectedFollowupHeaders), followups.headers.join(' | '));
    check('Follow-ups date filters', followups.dateOptions.includes('Yesterday') && !followups.dateOptions.some(value => /Today.*Pending/i.test(value)), followups.dateOptions.join(' | '));
    check('Follow-ups task taxonomy', ['Call', 'Message', 'Arrange meeting', 'Meet client', 'Follow-ups'].every(value => followups.taskOptions.includes(value)), followups.taskOptions.join(' | '));
    check('Follow-ups overdue taxonomy', ['Arrange meeting', 'Meet client', 'Follow-ups'].every(value => followups.overdueOptions.includes(value)), followups.overdueOptions.join(' | '));
    check('Follow-ups privacy/actions', /^[-+\u2022*xX0-9() ]*$/.test(followups.maskedPhone) && followups.hasCopy && followups.hasAddTask, JSON.stringify({ maskedPhone: followups.maskedPhone, hasCopy: followups.hasCopy, hasAddTask: followups.hasAddTask }));
    check('Follow-ups sidebar state', followups.activeNav.startsWith('Follow-ups'), followups.activeNav);
    check('Follow-ups desktop overflow', followups.layout.documentWidth <= followups.layout.viewportWidth + 2, JSON.stringify(followups.layout));
    check('Follow-ups rendered without error state', !followups.errorText, followups.errorText ? 'Visible error text was found.' : 'No visible follow-up error state.');
    check('Follow-ups text encoding', !followups.badCharacter, followups.badCharacter ? 'A replacement/control character is visible.' : 'No replacement/control characters are visible.');
    const followupDesktopPath = path.join(outputDir, 'followups-desktop.png');
    result.screenshots.followupsDesktop = { path: followupDesktopPath, ...(await screenshot(cdp, followupDesktopPath)) };

    const firstFollowupId = await evaluate(cdp, "document.querySelector('[data-followup-module-add-task]')?.getAttribute('data-followup-module-add-task') || ''");
    if (firstFollowupId) {
      await evaluate(cdp, "document.querySelector('[data-followup-module-add-task]').click(); true");
      await waitForExpression(cdp, "Boolean(document.querySelector('.followup-detail-drawer [data-followup-drawer-screen=\"task\"]'))", 'follow-up task drawer');
      const taskDrawer = await evaluate(cdp, `(() => {
        const recent = document.querySelector('.followup-task-panel.is-recent');
        const next = document.querySelector('.followup-task-panel.is-next');
        return {
          tabs: [...document.querySelectorAll('[data-followup-module-drawer-view]')].map(item => item.textContent.trim()),
          recentTitle: recent?.querySelector('.eyebrow')?.textContent?.trim() || '',
          nextTitle: next?.querySelector('.eyebrow')?.textContent?.trim() || '',
          orderCorrect: Boolean(recent && next && recent.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING),
          saveButton: [...document.querySelectorAll('.followup-detail-drawer button')].some(item => item.textContent.trim() === 'Save Next Task'),
          requiredDate: Boolean(document.querySelector('[name=next_due_date][required]')),
          requiredTime: Boolean(document.querySelector('[name=next_due_time][required]'))
        };
      })()`);
      result.pages.followupTaskDrawer = taskDrawer;
      check('Follow-up Task/History drawer', JSON.stringify(taskDrawer.tabs) === JSON.stringify(['Task', 'History']) && taskDrawer.recentTitle === 'Recent Task' && taskDrawer.nextTitle === 'Next Pending Task' && taskDrawer.orderCorrect && taskDrawer.saveButton && taskDrawer.requiredDate && taskDrawer.requiredTime, JSON.stringify(taskDrawer));

      await evaluate(cdp, `(() => {
        const type = document.querySelector('[data-followup-task-type]');
        type.value = 'Message';
        type.dispatchEvent(new Event('change', { bubbles: true }));
        const channel = document.querySelector('[data-followup-task-channel]');
        channel.value = 'WhatsApp';
        channel.dispatchEvent(new Event('change', { bubbles: true }));
        document.querySelector('[data-followup-note-template="WhatsApp"]')?.click();
        return true;
      })()`);
      const messageTemplates = await evaluate(cdp, `(() => {
        const form = document.querySelector('#followup-module-reschedule-form');
        const channel = form?.querySelector('[data-followup-task-channel]');
        const textarea = form?.querySelector('textarea[name=note]');
        const values = {};
        for (const name of ['WhatsApp', 'SMS', 'Email', 'Catalogue']) {
          if (textarea) { textarea.value = ''; textarea.dataset.followupTemplate = ''; }
          if (channel) {
            channel.value = name;
            channel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          form?.querySelector('[data-followup-note-template="' + name + '"]')?.click();
          values[name] = {
            note: textarea?.value || '',
            channel: channel?.value || '',
            legacyType: form?.querySelector('[data-followup-legacy-type]')?.value || ''
          };
        }
        return {
          type: form?.querySelector('[data-followup-task-type]')?.value || '',
          values
        };
      })()`);
      result.pages.followupMessageTemplates = messageTemplates;
      const templateValues = Object.values(messageTemplates.values || {});
      check('Predefined message formats', messageTemplates.type === 'Message' && templateValues.length === 4 && templateValues.every(item => item.note.includes('Sale Remarks:')) && new Set(templateValues.map(item => item.note)).size === 4 && messageTemplates.values.Catalogue?.legacyType === 'Catalogue sent', JSON.stringify(messageTemplates));

      await evaluate(cdp, "document.querySelector('[data-followup-module-drawer-view=\"history\"]').click(); true");
      await waitForExpression(cdp, "Boolean(document.querySelector('[data-followup-drawer-screen=\"history\"]'))", 'follow-up history drawer');
      await sleep(350);
      const historyDrawer = await evaluate(cdp, `(() => ({
        sections: [...document.querySelectorAll('[data-followup-drawer-screen="history"] .drawer-section-label')].map(item => item.textContent.trim()),
        activeTab: document.querySelector('[data-followup-module-drawer-view][aria-selected="true"]')?.textContent?.trim() || '',
        hasAddNote: Boolean(document.querySelector('#followup-module-note-form')),
        visible: (() => { const item = document.querySelector('.followup-detail-drawer'); const style = item && getComputedStyle(item); return Boolean(item && item.getBoundingClientRect().width > 0 && style.visibility !== 'hidden' && Number(style.opacity || 1) >= 0.95); })()
      }))()`);
      result.pages.followupHistoryDrawer = historyDrawer;
      const expectedHistorySections = ['Complete customer history', 'Notes & remarks', 'Add note'];
      const removedHistoryPanels = ['Follow-up activity', 'Reschedule history'];
      check('Follow-up history screen', historyDrawer.activeTab === 'History' && expectedHistorySections.every(value => historyDrawer.sections.includes(value)) && removedHistoryPanels.every(value => !historyDrawer.sections.includes(value)) && historyDrawer.hasAddNote && historyDrawer.visible, JSON.stringify(historyDrawer));
      const drawerPath = path.join(outputDir, 'followup-history-drawer.png');
      result.screenshots.followupHistoryDrawer = { path: drawerPath, ...(await screenshot(cdp, drawerPath)) };
    } else {
      check('Follow-up Task/History drawer', false, 'No follow-up row was available.');
      check('Predefined message formats', false, 'No follow-up row was available.');
      check('Follow-up history screen', false, 'No follow-up row was available.');
    }

    await setViewport(cdp, 390, 844, true);
    await navigate(cdp, `${origin}/reports`, "Boolean(document.querySelector('.report-goal-header') && document.querySelector('.report-goal-table'))", 'mobile Sales Activity Report');
    const reportsMobile = await evaluate(cdp, `(() => ({
      viewportWidth: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      mobileMenuVisible: (() => { const item = document.querySelector('[data-mobile-menu-toggle], .mobile-menu-toggle'); return Boolean(item && getComputedStyle(item).display !== 'none'); })(),
      sidebarOffCanvas: (() => { const item = document.querySelector('.sidebar'); if (!item) return false; const rect = item.getBoundingClientRect(); return rect.right <= 1 || getComputedStyle(item).transform !== 'none'; })(),
      reportTableScrolls: (() => { const item = document.querySelector('.report-table-wrap'); return Boolean(item && item.scrollWidth >= item.clientWidth); })()
    }))()`);
    result.pages.reportsMobile = reportsMobile;
    check('Reports mobile containment', reportsMobile.viewportWidth === 390 && reportsMobile.documentWidth <= reportsMobile.viewportWidth + 2 && reportsMobile.mobileMenuVisible && reportsMobile.sidebarOffCanvas && reportsMobile.reportTableScrolls, JSON.stringify(reportsMobile));
    const mobileDrawerOpened = await evaluate(cdp, `(() => {
      const toggle = document.querySelector('[data-mobile-sidebar-toggle]');
      toggle?.click();
      const sidebar = document.querySelector('.sidebar');
      const close = document.querySelector('[data-mobile-sidebar-close]');
      return {
        opened: Boolean(sidebar?.classList.contains('mobile-sidebar-open')),
        focusMovedToClose: document.activeElement === close,
        bodyLocked: getComputedStyle(document.body).overflow === 'hidden' || document.body.style.overflow === 'hidden'
      };
    })()`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await sleep(50);
    const mobileDrawerClosed = await evaluate(cdp, `(() => {
      const toggle = document.querySelector('[data-mobile-sidebar-toggle]');
      const sidebar = document.querySelector('.sidebar');
      return {
        closedByEscape: !sidebar?.classList.contains('mobile-sidebar-open'),
        focusReturnedToToggle: document.activeElement === toggle,
        bodyUnlocked: document.body.style.overflow !== 'hidden'
      };
    })()`);
    const mobileDrawer = { ...mobileDrawerOpened, ...mobileDrawerClosed };
    result.pages.mobileSidebar = mobileDrawer;
    check('Mobile sidebar toggle and Escape', Object.values(mobileDrawer).every(Boolean), JSON.stringify(mobileDrawer));
    const reportMobilePath = path.join(outputDir, 'reports-mobile.png');
    result.screenshots.reportsMobile = { path: reportMobilePath, ...(await screenshot(cdp, reportMobilePath)) };

    await navigate(cdp, `${origin}/follow-ups`, "Boolean(document.querySelector('.followup-registry-card'))", 'mobile Follow-ups screen');
    const followupsMobile = await evaluate(cdp, `(() => ({
      viewportWidth: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      mobileMenuVisible: (() => { const item = document.querySelector('[data-mobile-menu-toggle], .mobile-menu-toggle'); return Boolean(item && getComputedStyle(item).display !== 'none'); })(),
      sidebarOffCanvas: (() => { const item = document.querySelector('.sidebar'); if (!item) return false; const rect = item.getBoundingClientRect(); return rect.right <= 1 || getComputedStyle(item).transform !== 'none'; })(),
      tableScrolls: (() => { const item = document.querySelector('.followup-table-wrap'); return Boolean(item && item.scrollWidth >= item.clientWidth); })(),
      filterVisible: Boolean(document.querySelector('.followup-filter-bar'))
    }))()`);
    result.pages.followupsMobile = followupsMobile;
    check('Follow-ups mobile containment', followupsMobile.viewportWidth === 390 && followupsMobile.documentWidth <= followupsMobile.viewportWidth + 2 && followupsMobile.mobileMenuVisible && followupsMobile.sidebarOffCanvas && followupsMobile.tableScrolls && followupsMobile.filterVisible, JSON.stringify(followupsMobile));
    const followupMobilePath = path.join(outputDir, 'followups-mobile.png');
    result.screenshots.followupsMobile = { path: followupMobilePath, ...(await screenshot(cdp, followupMobilePath)) };

    const crmEventEnd = cdp.events.length;
    const crmEvents = cdp.events.slice(crmEventStart, crmEventEnd);
    const eventErrors = crmEvents.filter(event => event.method === 'Runtime.exceptionThrown' || (event.method === 'Runtime.consoleAPICalled' && event.params?.type === 'error') || (event.method === 'Log.entryAdded' && event.params?.entry?.level === 'error' && event.params?.entry?.source !== 'network'));
    result.browserErrors = eventErrors.map(event => ({
      method: event.method,
      text: event.params?.entry?.text || event.params?.exceptionDetails?.exception?.description || event.params?.exceptionDetails?.text || event.params?.args?.map(item => item.value || item.description).join(' ') || 'Browser error'
    }));
    check('Browser runtime errors', result.browserErrors.length === 0, JSON.stringify(result.browserErrors));

    const referencePath = process.env.CRM_REPORT_REFERENCE || path.resolve(ROOT, '..', 'sales_activity_report.html');
    if (fs.existsSync(referencePath)) {
      await setViewport(cdp, 1440, 1000, false);
      await navigate(cdp, pathToFileURL(referencePath).href, "document.readyState === 'complete'", 'reference Sales Activity Report');
      const reference = await evaluate(cdp, `(() => {
        const style = getComputedStyle(document.documentElement);
        const sidebar = document.querySelector('.sidebar, aside');
        return {
          title: document.title,
          gold: style.getPropertyValue('--gold').trim(),
          sidebar: sidebar ? getComputedStyle(sidebar).backgroundColor : '',
          body: getComputedStyle(document.body).backgroundColor,
          width: document.documentElement.scrollWidth
        };
      })()`);
      result.pages.referenceReport = reference;
      const referencePathImage = path.join(outputDir, 'reference-report.png');
      result.screenshots.referenceReport = { path: referencePathImage, ...(await screenshot(cdp, referencePathImage)) };
      check('Reference report captured', Boolean(reference.gold && reference.sidebar), JSON.stringify(reference));
    }

  } finally {
    if (cdp) cdp.close();
    if (browser && !browser.killed) browser.kill();
    if (!server.killed) server.kill();
    await sleep(500);
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    } catch (error) {
      result.cleanupWarning = `Temporary Chrome profile could not be removed: ${error.code || error.message}`;
    }
    result.serverLog = serverLog.join('').trim().split(/\r?\n/).filter(Boolean).slice(-30);
    result.browserLog = browserLog.join('').trim().split(/\r?\n/).filter(Boolean).slice(-30);
    result.finishedAt = new Date().toISOString();
    result.summary = {
      passed: checks.filter(item => item.passed).length,
      failed: checks.filter(item => !item.passed).length,
      total: checks.length
    };
    fs.writeFileSync(path.join(outputDir, 'results.json'), `${JSON.stringify(result, null, 2)}\n`);
  }

  console.log(JSON.stringify({ outputDir, ...result.summary, failures: checks.filter(item => !item.passed) }, null, 2));
  if (result.summary.failed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.stack || error.message || error);
    process.exitCode = 1;
  });
}

module.exports = { createSafeQaServerEnv };
