'use strict';

// Disposable-release helper: identify a reviewed local PostgreSQL network
// namespace without printing the CRM environment or database credentials.
// This does NOT pause writers, inventory all namespace processes, or authorize
// production use. The deployment workflow remains deliberately disabled.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

function assertConnection(env, expected) {
  if (!Array.isArray(env)) throw new Error('NAMESPACE_ENV_INVALID');
  const values = new Map();
  for (const line of env) {
    if (typeof line !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*=/.test(line)) throw new Error('NAMESPACE_ENV_INVALID');
    const at = line.indexOf('='); const key = line.slice(0, at);
    if (values.has(key) || /^PG[A-Z0-9_]*$/.test(key)) throw new Error('NAMESPACE_ENV_INVALID');
    values.set(key, line.slice(at + 1));
  }
  const raw = values.get('DATABASE_URL');
  if (!raw || (values.has('DATABASE_URL_UNPOOLED') && values.get('DATABASE_URL_UNPOOLED') !== raw)) throw new Error('NAMESPACE_DB_URL_INVALID');
  let u, user, database;
  try { u = new URL(raw); user = decodeURIComponent(u.username); database = decodeURIComponent(u.pathname.slice(1)); }
  catch { throw new Error('NAMESPACE_DB_URL_INVALID'); }
  const params = [...u.searchParams.entries()];
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || u.hostname !== '127.0.0.1' || (u.port && u.port !== '5432') ||
      user !== expected.user || database !== expected.database || database.includes('/') ||
      params.length !== 1 || params[0][0] !== 'sslmode' || params[0][1] !== 'disable') {
    throw new Error('NAMESPACE_DB_URL_INVALID');
  }
  if ((values.get('AUREUM_DATABASE_DRIVER') || 'postgres') !== 'postgres') throw new Error('NAMESPACE_DB_DRIVER_INVALID');
}

function assertTarget(pg, app, expected, namespaces) {
  if (!pg || !app || !/^[a-f0-9]{64}$/.test(expected.pgId || '') || pg.Id !== expected.pgId ||
      !/^[a-f0-9]{64}$/.test(expected.appId || '') || app.Id !== expected.appId ||
      !pg.State?.Running || app.State?.Running !== (expected.appState !== 'stopped') || !Number.isInteger(pg.State.Pid) || pg.State.Pid < 2 ||
      app.HostConfig?.NetworkMode !== 'host') throw new Error('NAMESPACE_CONTAINER_INVALID');
  const ports = pg.NetworkSettings?.Ports?.['5432/tcp'];
  if (!Array.isArray(ports) || ports.length !== 1 || ports[0].HostIp !== '127.0.0.1' || ports[0].HostPort !== '5432') {
    throw new Error('NAMESPACE_PG_PORT_INVALID');
  }
  const mounts = (pg.Mounts || []).filter(m => m.Type === 'bind' && m.Source === expected.dataDir && m.RW === true);
  if (mounts.length !== 1 || mounts[0].Destination !== '/var/lib/postgresql/data') throw new Error('NAMESPACE_PG_MOUNT_INVALID');
  if (!/^net:\[\d+\]$/.test(namespaces.pg || '') || !/^net:\[\d+\]$/.test(namespaces.host || '') ||
      namespaces.pg === namespaces.host) throw new Error('NAMESPACE_NETWORK_INVALID');
  assertConnection(app.Config?.Env, expected);
  return `container:${pg.Id}`;
}

function inspect(id) {
  const raw = cp.execFileSync('docker', ['inspect', id], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const data = JSON.parse(raw);
  if (!Array.isArray(data) || data.length !== 1) throw new Error('NAMESPACE_INSPECT_INVALID');
  return data[0];
}

function main(args) {
  if (args.length !== 6 || args.some(v => typeof v !== 'string' || /[\r\n\0,]/.test(v)) ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(args[2]) || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(args[3]) ||
      !path.posix.isAbsolute(args[4]) || path.posix.normalize(args[4]) !== args[4] ||
      !['running', 'stopped'].includes(args[5])) throw new Error('NAMESPACE_ARGUMENT_INVALID');
  const [pgId, appId, database, user, dataDir, appState] = args;
  if (!/^[a-f0-9]{64}$/.test(pgId) || !/^[a-f0-9]{64}$/.test(appId)) throw new Error('NAMESPACE_ARGUMENT_INVALID');
  const pg = inspect(pgId), app = inspect(appId);
  const namespaces = { pg: fs.readlinkSync(`/proc/${pg.State.Pid}/ns/net`), host: fs.readlinkSync('/proc/1/ns/net') };
  const target = assertTarget(pg, app, { pgId, appId, database, user, dataDir, appState }, namespaces);
  // Reinspect PID and identity after reading /proc to catch a restart race.
  const pgAfter = inspect(pgId), appAfter = inspect(appId);
  if (pgAfter.Id !== pgId || !pgAfter.State?.Running || pgAfter.State.Pid !== pg.State.Pid ||
      appAfter.Id !== appId || appAfter.State?.Running !== app.State.Running ||
      fs.readlinkSync(`/proc/${pg.State.Pid}/ns/net`) !== namespaces.pg) throw new Error('NAMESPACE_CHANGED');
  process.stdout.write(target + '\n');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(/^[A-Z_]+$/.test(error.message) ? error.message : 'NAMESPACE_CHECK_FAILED'); process.exitCode = 1; }
}
module.exports = { assertConnection, assertTarget };
