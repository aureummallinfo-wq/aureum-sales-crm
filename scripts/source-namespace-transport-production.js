'use strict';

// Production handoff draft. Pinned CRM deployment target only; invoked by
// the locked/approved source maintenance coordinator, never standalone.
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertConnection } = require('./source-namespace-target');

const PROD_ROOT = '/root/aureum-crm-maintenance';
const PROD_JOURNAL_ROOT = '/root/aureum-crm-maintenance/journal';
const DB_NAME = 'aureum_crm', DB_ROLE = 'aureum_admin';
const PG_CONTAINER = 'aureum-postgres';
const APP_CONTAINER = 'aureum-sales-crm';
const HEX64 = /^[a-f0-9]{64}$/;
const HEX40 = /^[a-f0-9]{40}$/;
const SHA = /^sha256:[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function secureFile(file, root, stat = fs.lstatSync) {
  if (!file.startsWith(root + '/') || path.posix.normalize(file) !== file || /[\r\n\0,]/.test(file)) throw new Error('PROD_FILE_PATH_INVALID');
  const info = stat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o777) !== 0o600 || info.nlink !== 1) throw new Error('PROD_FILE_INVALID');
}
function secureDirectory(dir, stat = fs.lstatSync) {
  if (!dir.startsWith(PROD_ROOT + '/') || path.posix.normalize(dir) !== dir || /[\r\n\0,]/.test(dir)) throw new Error('PROD_DIRECTORY_INVALID');
  const info = stat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o777) !== 0o700) throw new Error('PROD_DIRECTORY_INVALID');
}
function secureRead(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== 0 || (info.mode & 0o777) !== 0o600 || info.nlink !== 1 || info.size > 8 * 1024 * 1024) throw new Error('PROD_FILE_INVALID');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
function runCommand(program, args) {
  // Outputs may contain database information; callers must not print them.
  const result = cp.spawnSync(program==='node'?process.execPath:program, args, { encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore','pipe','pipe'] });
  if (result.error || result.status !== 0) {
    const err = new Error('PROD_COMMAND_FAILED'); err.status = result.status; err.stdout = result.stdout;
    throw err;
  }
  return result.stdout;
}

class NamespaceTransport {
  constructor(config, injected = {}) {
    if (config?.ack !== 'PRODUCTION_SOURCE_TAG_MAINTENANCE' || config?.database !== DB_NAME || config?.role !== DB_ROLE ||
        config?.pgName !== PG_CONTAINER || config?.appName !== APP_CONTAINER ||
        !HEX64.test(config?.pgId || '') || !HEX64.test(config?.appId || '') || !SHA.test(config?.imageId || '') || !SHA.test(config?.oldImageId || '') || !HEX40.test(config?.oldReleaseSha || '') ||
        !/^[a-z0-9][a-z0-9_-]{7,63}$/.test(config?.session || '') || !UUID.test(config?.workspace || '') ||
        !HEX40.test(config?.releaseSha || '') || !HEX64.test(config?.planDigest || '') || !HEX64.test(config?.manifestSha || '') || !/^[1-9][0-9]{0,19}$/.test(config?.runId || '') ||
        config?.session !== `release-${config.runId}-${config.releaseSha.slice(0,12)}` || config?.dataDir !== '/opt/aureum-db/pgdata' || config?.stateDir !== PROD_ROOT + '/state' || config?.journalDir !== PROD_JOURNAL_ROOT ||
        config?.envFile !== PROD_ROOT + '/' + config.session + '/db.env' || config?.manifest !== PROD_ROOT + '/' + config.session + '/manifest.json' ||
        config?.planDir !== PROD_ROOT + '/' + config.session + '/plan') throw new Error('PROD_CONFIG_INVALID');
    this.c = Object.freeze({ ...config });
    this.run = injected.run || runCommand;
    this.stat = injected.stat || fs.lstatSync;
    this.read = injected.read || secureRead;
    this.verifyInputs();
  }
  verifyInputs() {
    const c = this.c;
    const rootInfo = this.stat(PROD_ROOT);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || rootInfo.uid !== 0 || (rootInfo.mode & 0o777) !== 0o700) throw new Error('PROD_DIRECTORY_INVALID');
    secureDirectory(PROD_ROOT + '/' + c.session, this.stat);
    secureDirectory(c.stateDir,this.stat);
    secureDirectory(c.journalDir,this.stat);
    secureFile(c.envFile, PROD_ROOT + '/' + c.session, this.stat);
    secureFile(c.manifest, PROD_ROOT + '/' + c.session, this.stat);
    const env = this.read(c.envFile).toString('utf8').split('\n').filter(Boolean);
    assertConnection(env, { user: DB_ROLE, database: DB_NAME });
    if (crypto.createHash('sha256').update(this.read(c.manifest)).digest('hex') !== c.manifestSha) throw new Error('PROD_MANIFEST_CHANGED');
    return env;
  }
  journal(expectedPhases) {
    const c = this.c;
    const raw = this.run('python3', [path.join(__dirname,'maintenance-phase-journal.py'), 'status', '--directory', c.journalDir,
      '--session', c.session, '--release', c.releaseSha, '--plan', c.planDigest]);
    const result = JSON.parse(raw);
    if (!expectedPhases.includes(result.phase)) throw new Error('PROD_JOURNAL_PHASE_INVALID');
  }
  verifyTarget(appState) {
    if (!['running','stopped'].includes(appState)) throw new Error('PROD_APP_STATE_INVALID');
    const c = this.c;
    const approvedEnv = this.verifyInputs();
    const inspect = name => JSON.parse(this.run('docker', ['inspect', name]));
    const pg = inspect(c.pgName), app = inspect(c.appName);
    if (!Array.isArray(pg) || !Array.isArray(app) || pg.length !== 1 || app.length !== 1 ||
        pg[0].Id !== c.pgId || app[0].Id !== c.appId || pg[0].HostConfig?.NetworkMode !== 'aureum-db' ||
        app[0].Image !== c.oldImageId || app[0].Config?.Labels?.['org.opencontainers.image.revision'] !== c.oldReleaseSha ||
        app[0].HostConfig?.RestartPolicy?.Name !== 'unless-stopped' || app[0].HostConfig?.RestartPolicy?.MaximumRetryCount !== 0) throw new Error('PROD_CONTAINER_IDENTITY_INVALID');
    const envDb = approvedEnv.find(x => x.startsWith('DATABASE_URL='));
    if (!app[0].Config?.Env?.includes(envDb)) throw new Error('PROD_ENVIRONMENT_CHANGED');
    const image = JSON.parse(this.run('docker', ['image','inspect',c.imageId]));
    if (!Array.isArray(image) || image.length !== 1 || image[0].Id !== c.imageId ||
        image[0].Config?.Labels?.['org.opencontainers.image.revision'] !== c.releaseSha) throw new Error('PROD_IMAGE_INVALID');
    const target = this.run('node', [path.join(__dirname,'source-namespace-target.js'), c.pgId, c.appId, DB_NAME, DB_ROLE, c.dataDir, appState]).trim();
    if (target !== `container:${c.pgId}`) throw new Error('PROD_TARGET_INVALID');
    return target;
  }
  verifyNow(requireCutover = false) {
    const c = this.c;
    const target = this.verifyTarget('stopped');
    const freezeArgs = [path.join(__dirname,'hba_freeze_controller.py'), 'verify', '--container', c.pgName,
      '--app-container', c.appName, '--data-dir', c.dataDir, '--state-dir', c.stateDir, '--database', DB_NAME,
      '--role', DB_ROLE, '--session', c.session, '--scope', 'cluster', '--approved-databases', 'postgres,aureum_crm,template1'];
    if (requireCutover) freezeArgs.push('--require-cutover');
    this.run('python3', freezeArgs);
    this.run('python3', [path.join(__dirname,'maintenance-netns-inventory.py'), '--postgres-container', c.pgName]);
    // Recheck target after probes to catch a PG restart/namespace change.
    if (this.run('node', [path.join(__dirname,'source-namespace-target.js'), c.pgId, c.appId, DB_NAME, DB_ROLE, c.dataDir, 'stopped']).trim() !== target) throw new Error('PROD_TARGET_CHANGED');
    return target;
  }
  schema(action) {
    const switches = { status: '--status', current: '--require-current', apply: '--apply' };
    if (!Object.hasOwn(switches, action)) throw new Error('PROD_OPERATION_INVALID');
    this.journal(action === 'apply' ? ['MUTATION_STARTED'] : action === 'current' ? ['MIGRATED','BACKFILLED'] : ['FROZEN']);
    const network = this.verifyNow(action !== 'status');
    this.journal(action === 'apply' ? ['MUTATION_STARTED'] : action === 'current' ? ['MIGRATED','BACKFILLED'] : ['FROZEN']);
    try { return { status: 0, output: this.run('docker', ['run','--rm','--network',network,'--env-file',this.c.envFile,this.c.imageId,
      'node','scripts/apply-schema-migrations.js',switches[action]]) }; }
    catch (err) { if (action === 'status' && err.status === 3) return { status: 3, output: err.stdout }; throw err; }
  }
  plan() {
    this.journal(['FROZEN']);
    const network = this.verifyNow(), c = this.c;
    secureDirectory(c.planDir, this.stat);
    this.journal(['FROZEN']);
    return this.run('docker', ['run','--rm','--network',network,'--env-file',c.envFile,
      '--mount',`type=bind,source=${c.manifest},target=/run/source-manifest.json,readonly`,
      '--mount',`type=bind,source=${c.planDir},target=/run/source-plan`,c.imageId,
      'node','scripts/society-source-record-plan.js',c.workspace,'/run/source-manifest.json','/run/source-plan/record-plan.json']);
  }
  backfill() {
    this.journal(['MIGRATED']);
    const network = this.verifyNow(true), c = this.c;
    this.journal(['MIGRATED']);
    return this.run('docker', ['run','--rm','--network',network,'--env-file',c.envFile,
      '-e','AUREUM_DEPLOYMENT_SYSTEM=github-actions','-e',`AUREUM_RELEASE_SHA=${c.releaseSha}`,
      '-e',`AUREUM_DEPLOYMENT_RUN_ID=${c.runId}`,'--mount',`type=bind,source=${c.manifest},target=/run/source-manifest.json,readonly`,
      c.imageId,'node','scripts/society-source-backfill.js',c.workspace,'/run/source-manifest.json',c.planDigest,'--system','--apply']);
  }
  reconcile() {
    this.journal(['BACKFILLED']);
    const network = this.verifyNow(true), c = this.c;
    this.journal(['BACKFILLED']);
    return this.run('docker', ['run','--rm','--network',network,'--env-file',c.envFile,
      '--mount',`type=bind,source=${c.manifest},target=/run/source-manifest.json,readonly`,
      '--mount',`type=bind,source=${path.join(__dirname,'source-reconcile-production.js')},target=/run/source-reconcile-production.js,readonly`,
      c.imageId,'node','/run/source-reconcile-production.js',c.workspace,'/run/source-manifest.json',c.planDigest]);
  }
}
module.exports = { NamespaceTransport, secureFile, secureDirectory, secureRead };
