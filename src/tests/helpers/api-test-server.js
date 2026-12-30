const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '../../..');

function createFixturePassword() {
  return `Qa!${crypto.randomBytes(18).toString('base64url')}1a`;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function startApiServer(t, { env = {} } = {}) {
  // Managed Windows workspaces can deny TCP loopback connects while still
  // allowing named pipes. CI and other platforms keep using an ephemeral port.
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\aureum-crm-test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    : '';
  let port = 0;
  if (!socketPath) {
    const reservation = net.createServer();
    await new Promise((resolve,reject) => { reservation.once('error',reject); reservation.listen(0,'127.0.0.1',resolve); });
    port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
  }
  const base = `http://127.0.0.1:${port}`;
  let output = '';
  const server = spawn(process.execPath, ['backend/crm-api-server.js'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: '', AUREUM_PERSISTENCE: '0', PORT: String(port), AUREUM_TEST_SOCKET: socketPath, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  server.stdout.on('data', chunk => { output += chunk.toString(); });
  server.stderr.on('data', chunk => { output += chunk.toString(); });

  // Child startup can be CPU/IO bound in managed Windows workspaces. Bound
  // the complete elapsed wait (including connection attempts), rather than
  // counting retries that may expire before a healthy cold start completes.
  const startupTimeoutMs = process.platform === 'win32' ? 40000 : 10000;
  const deadline = performance.now() + startupTimeoutMs;
  let terminationReason = '';
  let resolveTermination;
  const terminated = new Promise(resolve => { resolveTermination = resolve; });
  const recordTermination = reason => {
    if (!terminationReason) {
      terminationReason = reason;
      resolveTermination(false);
    }
  };
  server.once('error', error => recordTermination('child process error: ' + error.message));
  server.once('exit', (code, signal) => recordTermination(
    'child exited before startup (code=' + code + ', signal=' + signal + ')'
  ));
  t.after(() => { if (!server.killed && server.exitCode === null && server.signalCode === null) server.kill(); });

  const startupFailure = reason => new Error(
    'API server did not start: ' + reason + '. Output: ' + (output || '(no child output captured)')
  );
  const checkListener = timeoutMs => new Promise(resolve => {
    const socket = socketPath ? net.createConnection(socketPath) : net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = connected => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (connected) socket.end();
      else socket.destroy();
      resolve(connected);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });

  let ready = false;
  while (performance.now() < deadline) {
    if (terminationReason) throw startupFailure(terminationReason);
    if (output.includes('Aureum CRM local server running at')) {
      ready = true;
      break;
    }
    const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
    ready = await Promise.race([checkListener(Math.min(500, remaining)), terminated]);
    if (terminationReason) throw startupFailure(terminationReason);
    if (ready) break;
    const nextWait = Math.min(80, deadline - performance.now());
    if (nextWait > 0) await Promise.race([wait(nextWait), terminated]);
  }
  if (terminationReason) throw startupFailure(terminationReason);
  if (!ready) throw startupFailure('startup deadline of ' + startupTimeoutMs + 'ms elapsed');

  function rawRequest(route, options = {}, callback) {
    return socketPath
      ? http.request({ ...options, socketPath, path: route }, callback)
      : http.request(`${base}${route}`, options, callback);
  }

  async function request(route, options = {}) {
    const { body: requestBody, ...requestOptions } = options;
    const response = await new Promise((resolve, reject) => {
      const req = rawRequest(route, requestOptions, incoming => {
        const chunks = [];
        incoming.on('data', chunk => chunks.push(chunk));
        incoming.on('end', () => {
          const responseText = Buffer.concat(chunks).toString();
          resolve({
            status: incoming.statusCode,
            headers: {
              get(name) {
                const value = incoming.headers[String(name || '').toLowerCase()];
                return Array.isArray(value) ? value.join(', ') : value ?? null;
              }
            },
            text: async () => responseText
          });
        });
      });
      req.once('error', reject);
      if (requestBody !== undefined && requestBody !== null) req.write(requestBody);
      req.end();
    });
    const text = await response.text();
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
    return { response, body, text };
  }

  async function login(identifier, password) {
    const defaultPasswords = {
      'saqib@aureum.com': 'Rao@1234',
      'waqas@aureum.com': 'Waqas@123',
      'dua@aureum.com': 'Rana@123',
      'adan@aureum.com': 'Rehman@123'
    };
    const resolvedPassword = password || defaultPasswords[String(identifier).toLowerCase()] || 'Aureum123!';
    const result = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier, password: resolvedPassword })
    });
    if (result.response.status !== 200) throw new Error(`Login failed for ${identifier}: ${result.text}`);
    return result.response.headers.get('set-cookie');
  }

  return { base, request, rawRequest, login, output: () => output };
}

module.exports = { ROOT, startApiServer, createFixturePassword };
