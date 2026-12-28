'use strict';

// PRODUCTION HANDOFF DRAFT -- not deployed. Coordinator must hold the verified
// host-wide maintenance lock and retain the durable journal throughout.
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { verifyCandidate } = require('./maintenance-candidate-parity');
const { assertConnection, assertTarget } = require('./source-namespace-target');

const APP = 'aureum-sales-crm';
const PG = 'aureum-postgres';
const MARKER = 'org.aureum.freeze.production', SESSION = 'org.aureum.freeze.session', STAGE = 'org.aureum.freeze.stage';
const REV = 'org.opencontainers.image.revision';
const NAMES = { private: APP + '.source-private', final: APP + '.source-final', previous: APP + '.previous' };
const HEX = /^[a-f0-9]{64}$/;
const SHA = /^sha256:[a-f0-9]{64}$/;
const CLI_ENV = Object.freeze({PATH:'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/root',LANG:'C.UTF-8',DOCKER_HOST:'unix:///var/run/docker.sock'});
const EXPECTED_MOUNTS = Object.freeze({
  '/var/lib/aureum/releases/android':'/opt/aureum-sales-crm/android-releases',
  '/data':'/opt/aureum-sales-crm/data'
});

function command(program, args, input) {
  const r = cp.spawnSync(program, args, { input, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024, env:CLI_ENV,
    stdio: ['pipe','pipe','pipe'] });
  // Never emit Docker response or environment, even on failure.
  if (r.error || r.status !== 0) throw new Error('PROD_CANDIDATE_COMMAND_FAILED');
  return r.stdout;
}
function one(raw) {
  const result = JSON.parse(raw);
  if (!Array.isArray(result) || result.length !== 1) throw new Error('PROD_CANDIDATE_INSPECT_INVALID');
  return result[0];
}
function envValue(env, key) {
  const matches = (env || []).filter(line => line.startsWith(key+'='));
  if (matches.length !== 1) throw new Error('PROD_CANDIDATE_ENV_INVALID');
  return matches[0].slice(key.length + 1);
}
function portValue(raw) {
  if (!/^\d{4,5}$/.test(String(raw)) || Number(raw) < 1024 || Number(raw) > 65535) throw new Error('PROD_CANDIDATE_PORT_INVALID');
  return Number(raw);
}

class CandidateTransport {
  constructor(config, injected = {}) {
    if (config?.ack !== 'PRODUCTION_SOURCE_TAG_MAINTENANCE' || config?.database !== 'aureum_crm' || config?.role !== 'aureum_admin' ||
        config?.pgName !== PG || config?.appName !== APP || !HEX.test(config?.pgId || '') || !HEX.test(config?.appId || '') ||
        !SHA.test(config?.imageId || '') || !/^[a-f0-9]{40}$/.test(config?.releaseSha || '') || !HEX.test(config?.planDigest || '') ||
        !/^[a-z0-9][a-z0-9_-]{7,63}$/.test(config?.session || '') || config?.dataDir !== '/opt/aureum-db/pgdata' ||
        config?.stateDir !== '/root/aureum-crm-maintenance/state' || config?.journalDir !== '/root/aureum-crm-maintenance/journal' ||
        (config.privatePort !== undefined && config.privatePort !== 19173)) {
      throw new Error('PROD_CANDIDATE_CONFIG_INVALID');
    }
    this.c = Object.freeze({ ...config, privatePort: portValue(config.privatePort ?? 19173) });
    this.run = injected.run || command;
    this.readlink = injected.readlink || fs.readlinkSync;
    this.sleep = injected.sleep || (ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  }
  docker(args) { return this.run('docker', ['--host','unix:///var/run/docker.sock', ...args]); }
  inspect(id) { return one(this.docker(['container','inspect',id])); }
  named(name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const ids = this.docker(['ps','-aq','--no-trunc','--filter',`name=^/${escaped}$`]).trim().split('\n').filter(Boolean);
    if (ids.length > 1 || ids.some(id => !HEX.test(id))) throw new Error('PROD_CANDIDATE_NAME_INVALID');
    if (!ids.length) return null;
    const item = this.inspect(ids[0]);
    if (item.Name !== '/'+name) throw new Error('PROD_CANDIDATE_NAME_INVALID');
    return item;
  }
  journal(phases, recovery = 'FORWARD_ONLY') {
    const c = this.c;
    const r = JSON.parse(this.run('python3', [path.join(__dirname,'maintenance-phase-journal.py'),'status','--directory',c.journalDir,
      '--session',c.session,'--release',c.releaseSha,'--plan',c.planDigest]));
    if (r.recovery !== recovery || (phases && !phases.includes(r.phase))) throw new Error('PROD_CANDIDATE_JOURNAL_INVALID');
    return r;
  }
  verifyBase(requireOldStopped = true) {
    const c = this.c, old = this.inspect(c.appId), pg = this.inspect(c.pgId);
    if (old.Id !== c.appId || pg.Id !== c.pgId || (c.oldImageId && old.Image !== c.oldImageId) ||
        ![APP,NAMES.previous].includes(old.Name?.slice(1)) || pg.Name !== '/'+PG || old.HostConfig?.NetworkMode !== 'host' ||
        (requireOldStopped && (old.State?.Running !== false || old.State?.Restarting)) ||
        old.HostConfig?.RestartPolicy?.Name !== 'unless-stopped' || old.HostConfig?.RestartPolicy?.MaximumRetryCount !== 0) throw new Error('PROD_CANDIDATE_BASE_INVALID');
    assertConnection(old.Config?.Env, { user:c.role, database:c.database });
    const port = portValue(envValue(old.Config.Env,'PORT'));
    const mounts = old.Mounts || [];
    if (port !== 4173 || old.HostConfig?.PublishAllPorts || Object.keys(old.HostConfig?.PortBindings || {}).length || mounts.length !== 2 ||
        mounts.some(m => m.Type !== 'bind' || m.RW !== true || EXPECTED_MOUNTS[m.Destination] !== m.Source) ||
        new Set(mounts.map(m=>m.Destination)).size !== 2) throw new Error('PROD_CANDIDATE_BASE_INVALID');
    const image = one(this.docker(['image','inspect',c.imageId]));
    if (image.Id !== c.imageId || image.Config?.Labels?.[REV] !== c.releaseSha) throw new Error('PROD_CANDIDATE_IMAGE_INVALID');
    if (requireOldStopped) {
      assertTarget(pg, old, {pgId:c.pgId, appId:c.appId, database:c.database,user:c.role,dataDir:c.dataDir,appState:'stopped'},
        {pg:this.readlink(`/proc/${pg.State.Pid}/ns/net`),host:this.readlink('/proc/1/ns/net')});
    }
    return {old,pg,port};
  }
  preflight() {
    const c=this.c,{old,pg,port}=this.verifyBase(false);
    if (old.Name !== '/'+APP || old.State?.Running !== true || old.State?.Restarting || this.named(NAMES.previous) ||
        this.named(NAMES.private) || this.named(NAMES.final)) throw new Error('PROD_CANDIDATE_PREFLIGHT_INVALID');
    assertTarget(pg,old,{pgId:c.pgId,appId:c.appId,database:c.database,user:c.role,dataDir:c.dataDir,appState:'running'},
      {pg:this.readlink(`/proc/${pg.State.Pid}/ns/net`),host:this.readlink('/proc/1/ns/net')});
    this.assertPrivateUnreachable(pg);
    return {appId:old.Id,pgId:pg.Id,port};
  }
  stageContainer(stage, old, allowMissing = false) {
    const c = this.c;
    let item = this.named(NAMES[stage]);
    if (stage === 'final') {
      const live = this.named(APP);
      if (live && live.Id !== c.appId) {
        if (item) throw new Error('PROD_CANDIDATE_DUPLICATE_FINAL');
        item = live;
      }
    }
    if (!item && allowMissing) return null;
    if (!item || item.Id === c.appId || item.Id === c.pgId || !HEX.test(item.Id) || item.Config?.Labels?.[MARKER] !== 'source-tag-maintenance' ||
        item.Config?.Labels?.[SESSION] !== c.session || item.Config?.Labels?.[STAGE] !== stage || item.Config?.Labels?.[REV] !== c.releaseSha) {
      throw new Error('PROD_CANDIDATE_STAGE_INVALID');
    }
    verifyCandidate(old,item,{expectedImageId:c.imageId,stage,network:`container:${c.pgId}`,port:c.privatePort});
    return item;
  }
  createStage(stage, old) {
    const existing = this.stageContainer(stage,old,true);
    if (existing) { if (existing.State?.Running || existing.State?.Restarting) throw new Error('PROD_CANDIDATE_CREATE_RUNNING'); return existing; }
    const c = this.c, labels = {...old.Config.Labels,[MARKER]:'source-tag-maintenance',[SESSION]:c.session,[STAGE]:stage,[REV]:c.releaseSha};
    const payload = {...old.Config,Image:c.imageId,Hostname:'',Labels:labels,HostConfig:{...old.HostConfig}};
    if (stage === 'private') {
      payload.Env = old.Config.Env.map(line => line.startsWith('PORT=') ? `PORT=${c.privatePort}` : line);
      payload.HostConfig.NetworkMode = `container:${c.pgId}`;
      payload.HostConfig.RestartPolicy = {Name:'no',MaximumRetryCount:0};
      // Shared network cannot take explicitly supplied EXPOSE. The image
      // contributes inherited EXPOSE and inspect parity remains mandatory.
      delete payload.ExposedPorts;
    }
    // Copy the reviewed runtime Config directly through the local Docker daemon;
    // env values travel only over stdin and socket, never command line arguments.
    const response = JSON.parse(this.run('curl',['--silent','--show-error','--fail','--max-time','90','--noproxy','*','--unix-socket','/var/run/docker.sock',
      '-H','Content-Type: application/json','--data-binary','@-',`http://localhost/containers/create?name=${NAMES[stage]}`], JSON.stringify(payload)));
    if (!HEX.test(response.Id || '') || (response.Warnings || []).length) throw new Error('PROD_CANDIDATE_CREATE_INVALID');
    const actual = this.stageContainer(stage,old);
    if (actual.Id !== response.Id || actual.State?.Running || actual.State?.Restarting) throw new Error('PROD_CANDIDATE_CREATE_INVALID');
    return actual;
  }
  create() {
    // Creating STOPPED containers cannot connect to the database. Check
    // the exact real Docker API/runtime parity before durable write intent;
    // privateReady() independently requires BACKFILLED and forward-only.
    this.journal(['FROZEN'],'VERIFY_AND_RESTORE_ACCESS_BEFORE_RESTART');
    const {old} = this.verifyBase();
    if (old.Name !== '/'+APP || this.named(NAMES.previous)) throw new Error('PROD_CANDIDATE_UNEXPECTED_CUTOVER');
    const privateItem = this.createStage('private',old), final = this.createStage('final',old);
    return {privateId:privateItem.Id,finalId:final.Id};
  }
  discardPrepared() {
    // Only pre-write cleanup is allowed, and only exact owned, stopped
    // release/session/stage IDs. Parity may be the reason for rejection, so
    // labels and image identity are checked without trusting that parity.
    this.journal(['FREEZE_INTENT','FROZEN'],'VERIFY_AND_RESTORE_ACCESS_BEFORE_RESTART');
    const c=this.c,{old}=this.verifyBase(false);
    if (old.Name !== '/'+APP) throw new Error('PROD_CANDIDATE_UNEXPECTED_CUTOVER');
    const items=[];
    for (const stage of ['private','final']) {
      const item=this.named(NAMES[stage]);
      if (!item) continue;
      if (item.Id===old.Id || item.Id===c.pgId || !HEX.test(item.Id) || item.Image!==c.imageId ||
          item.Config?.Labels?.[MARKER]!=='source-tag-maintenance' || item.Config?.Labels?.[SESSION]!==c.session ||
          item.Config?.Labels?.[STAGE]!==stage || item.Config?.Labels?.[REV]!==c.releaseSha ||
          item.State?.Running!==false || item.State?.Restarting) throw new Error('PROD_CANDIDATE_PREWRITE_CLEANUP_INVALID');
      items.push({stage,id:item.Id});
    }
    for (const item of items) {
      this.docker(['rm',item.id]);
      if (this.named(NAMES[item.stage])) throw new Error('PROD_CANDIDATE_PREWRITE_CLEANUP_INVALID');
    }
    return {removed:items.length};
  }
  verifyFrozen() {
    const c = this.c;
    this.run('python3',[path.join(__dirname,'hba_freeze_controller.py'),'verify','--container',c.pgName,'--app-container',c.appName,
      '--data-dir',c.dataDir,'--state-dir',c.stateDir,'--database',c.database,'--role',c.role,'--session',c.session,
      '--scope','cluster','--approved-databases','postgres,aureum_crm,template1','--require-cutover']);
    this.run('python3',[path.join(__dirname,'maintenance-netns-inventory.py'),'--postgres-container',c.pgName]);
  }
  probe(item, port, stage) {
    const script = `const http=require('node:http');const r=http.get({host:'127.0.0.1',port:${port},path:'/api/health/ready',timeout:4000},res=>{let body='';res.setEncoding('utf8');res.on('data',chunk=>{body+=chunk;if(body.length>4096)process.exit(1)});res.on('end',()=>{try{const j=JSON.parse(body);process.exit(res.statusCode===200&&j.status==='ready'&&j.database==='connected'?0:1)}catch{process.exit(1)}});});r.on('error',()=>process.exit(1));r.on('timeout',()=>{r.destroy();process.exit(1)});`;
    for (let attempt=0; attempt<40; attempt++) {
      const current = this.inspect(item.Id);
      if (!current.State?.Running || current.State?.Restarting) throw new Error('PROD_CANDIDATE_NOT_RUNNING');
      const ns = this.readlink(`/proc/${current.State.Pid}/ns/net`), host = this.readlink('/proc/1/ns/net');
      const pg = this.inspect(this.c.pgId), pgNs = this.readlink(`/proc/${pg.State.Pid}/ns/net`);
      if (stage === 'private' ? ns !== pgNs || ns === host : ns !== host || ns === pgNs) throw new Error('PROD_CANDIDATE_NAMESPACE_INVALID');
      try { this.docker(['exec',item.Id,'node','-e',script]); return; }
      catch { this.sleep(1500); }
    }
    throw new Error('PROD_CANDIDATE_READINESS_FAILED');
  }
  assertPrivateUnreachable(pg) {
    // Check from the host while private readiness has succeeded. Host-loopback
    // and the PG bridge address must not expose the candidate's socket.
    const addresses = new Set(['127.0.0.1']);
    for (const network of Object.values(pg.NetworkSettings?.Networks || {})) {
      for (const ip of [network.IPAddress, network.GlobalIPv6Address]) {
        if (ip) { if (!net.isIP(ip)) throw new Error('PROD_CANDIDATE_ADDRESS_INVALID'); addresses.add(ip); }
      }
    }
    if (addresses.size < 2) throw new Error('PROD_CANDIDATE_BRIDGE_ADDRESS_MISSING');
    for (const host of addresses) {
      const script = `const net=require('node:net');const s=net.createConnection({host:${JSON.stringify(host)},port:${this.c.privatePort}});s.setTimeout(3000);s.on('connect',()=>process.exit(1));s.on('error',e=>process.exit(e.code==='ECONNREFUSED'?0:1));s.on('timeout',()=>process.exit(1));`;
      this.run(process.execPath,['-e',script]);
    }
  }
  privateReady() {
    this.journal(['BACKFILLED']);
    const {old,pg} = this.verifyBase(), item = this.stageContainer('private',old), final = this.stageContainer('final',old);
    if (item.State?.Running || final.State?.Running || final.State?.Restarting) throw new Error('PROD_CANDIDATE_UNEXPECTED_RUNNING');
    this.verifyFrozen();
    // Reviewed CRM candidate 3bc1d5a: no startup scheduler/background sender;
    // only the local readiness request initializes PG schema and rate budget.
    // Namespace isolation is inbound-only; do not reuse this startup flow for
    // an unreviewed app revision with outbound jobs. No firewall is modified.
    this.journal(['BACKFILLED']);
    this.docker(['start',item.Id]);
    this.probe(item,this.c.privatePort,'private');
    this.assertPrivateUnreachable(pg);
    return {privateId:item.Id,ready:true};
  }
  stopPrivate() {
    this.journal(['BACKFILLED','PRIVATE_READY']);
    const {old} = this.verifyBase(), item = this.stageContainer('private',old);
    if (item.State?.Running || item.State?.Restarting) this.docker(['stop','--time','20',item.Id]);
    if (this.inspect(item.Id).State?.Running !== false) throw new Error('PROD_CANDIDATE_PRIVATE_STILL_RUNNING');
    return {privateId:item.Id,stopped:true};
  }
  startFinal() {
    this.journal(['NETWORK_RESTORED']);
    const {old,port} = this.verifyBase(), item = this.stageContainer('final',old), privateItem = this.stageContainer('private',old);
    if (privateItem.State?.Running || privateItem.State?.Restarting) throw new Error('PROD_CANDIDATE_PRIVATE_STILL_RUNNING');
    if (!item.State?.Running) this.docker(['start',item.Id]);
    this.probe(item,port,'final');
    // Retry-safe rename sequence: source remains STOPPED; candidate ID is
    // discovered by reviewed session/stage labels and exact parity.
    const previous = this.named(NAMES.previous);
    if (previous && previous.Id !== old.Id) throw new Error('PROD_CANDIDATE_NAME_COLLISION');
    if (old.Name === '/'+APP) {
      if (previous) throw new Error('PROD_CANDIDATE_NAME_COLLISION');
      this.docker(['rename',old.Id,NAMES.previous]);
    }
    let live = this.named(APP);
    if (!live) this.docker(['rename',item.Id,APP]);
    else if (live.Id !== item.Id) throw new Error('PROD_CANDIDATE_NAME_COLLISION');
    return this.verifyFinal();
  }
  verifyFinal() {
    this.journal(['NETWORK_RESTORED','LIVE_READY','COMPLETED']);
    const {old,port} = this.verifyBase(), final = this.stageContainer('final',old), privateItem = this.stageContainer('private',old);
    if (old.Name !== '/'+NAMES.previous || final.Name !== '/'+APP || privateItem.State?.Running !== false || final.State?.Running !== true) {
      throw new Error('PROD_CANDIDATE_FINAL_INVALID');
    }
    this.probe(final,port,'final');
    return {finalId:final.Id,previousId:old.Id,ready:true};
  }
  hold() {
    const journal = this.journal();
    if (journal.phase === 'COMPLETED') throw new Error('PROD_CANDIDATE_HOLD_COMPLETED');
    const {old} = this.verifyBase(false);
    // Stop old first if unexpected, and stop only exact reviewed stage identity.
    if (old.State?.Running || old.State?.Restarting) this.docker(['stop','--time','20',old.Id]);
    const failures = [];
    for (const stage of ['private','final']) {
      try {
        const item = this.stageContainer(stage,old,true);
        if (item?.State?.Running || item?.State?.Restarting) this.docker(['stop','--time','20',item.Id]);
        if (item && this.inspect(item.Id).State?.Running !== false) throw new Error('PROD_CANDIDATE_HOLD_FAILED');
      } catch { failures.push(stage); }
    }
    if (failures.length || this.inspect(old.Id).State?.Running !== false) throw new Error('PROD_CANDIDATE_HOLD_FAILED');
    return {held:true,recovery:'FORWARD_ONLY',phase:journal.phase};
  }
}
module.exports = { CandidateTransport };
