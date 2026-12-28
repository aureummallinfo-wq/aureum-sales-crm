#!/usr/bin/env node
'use strict';

// Production handoff draft. Invoke only from the approved, host-locked deploy
// workflow. The production CRM identities, reviewed plan, and exact count are
// pinned; neither the config nor a successful QA test authorizes cutover.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const {NamespaceTransport,secureFile,secureDirectory,secureRead} = require('./source-namespace-transport-production');
const ROOT = '/root/aureum-crm-maintenance';
const JOURNAL = '/root/aureum-crm-maintenance/journal';
const CLI_ENV = Object.freeze({PATH:'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/root',LANG:'C.UTF-8',DOCKER_HOST:'unix:///var/run/docker.sock'});
const PHASES = ['PREPARED','FREEZE_INTENT','FROZEN','WRITE_INTENT','MUTATION_STARTED','MIGRATED','BACKFILLED','PRIVATE_READY','HBA_RESTORE_INTENT','NETWORK_RESTORED','LIVE_READY','COMPLETED'];

function fail(code) {throw new Error(code);}
function commandTag(program,args) {
  const p=String(program).toUpperCase();
  if(program==='python3'||program==='bash'||program==='node') return `${p}_${path.basename(args[0]||'').replace(/[^a-z0-9]/gi,'_').toUpperCase()}${program==='python3'&&/^(init|advance|status|freeze|verify|mark-cutover|restore)$/.test(args[1])?'_'+args[1].replaceAll('-','_').toUpperCase():''}`;
  if(program==='docker') return `${p}_${/^(run|inspect|image|stop|start|container|ps|--host)$/.test(args[0])?args[0].replaceAll('-','_').toUpperCase():'COMMAND'}`;
  return /^[A-Z]+$/.test(p)?p:'COMMAND';
}
function run(program,args,extraEnv={}) {
  const r = cp.spawnSync(program==='node'?process.execPath:program,args,{encoding:'utf8',timeout:900000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe'],env:{...CLI_ENV,...extraEnv}});
  if (r.error || r.status!==0) { const e=new Error('PROD_COMMAND_FAILED_'+commandTag(program,args)); e.status=r.status;e.stdout=r.stdout;throw e; }
  return r.stdout;
}
function parseJson(raw) {try {return JSON.parse(raw);} catch {fail('PROD_JSON_INVALID');}}
function assertSecureJournal() {
  for (const d of ['/','/root',ROOT,JOURNAL]) {
    const s=fs.lstatSync(d);
    if (!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o022)!==0||([ROOT,JOURNAL].includes(d)&&(s.mode&0o777)!==0o700)) fail('PROD_JOURNAL_ROOT_INVALID');
  }
}
function acquireLock() {
  assertSecureJournal();
  // The host deploy lock is inherited from the parent. Reacquire on the same
  // open file description and verify its identity rather than creating a new,
  // independent lock that would not exclude normal deployments.
  if(process.env.AUREUM_MAINTENANCE_LOCK_FD!=='9') fail('PROD_LOCK_NOT_INHERITED');
  const fd=9;
  try {
    const s=fs.fstatSync(fd);
    const target=fs.lstatSync(ROOT+'/host-deploy.lock');
    if (!s.isFile()||s.uid!==0||(s.mode&0o777)!==0o600||s.nlink!==1||target.isSymbolicLink()||s.dev!==target.dev||s.ino!==target.ino) fail('PROD_LOCK_INVALID');
    const r=cp.spawnSync('flock',['--nonblock','3'],{stdio:['ignore','ignore','ignore',fd],env:CLI_ENV});
    if (r.error||r.status!==0) fail('PROD_COORDINATOR_BUSY');
    return fd;
  } catch(e) {fs.closeSync(fd);throw e;}
}
function writeEvidence(file,value) {
  const fd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
  try {fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  const dir=fs.openSync(path.dirname(file),fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try {fs.fsyncSync(dir);} finally {fs.closeSync(dir);}
}
function statusMessage(stage) {process.stdout.write(JSON.stringify({stage})+'\n');}

class Coordinator {
  constructor(config) {
    this.c=Object.freeze({...config});
    if (config.expectedTotal!==61879||config.journalDir!==JOURNAL) fail('PROD_EXPECTED_COUNT_INVALID');
    this.t=new NamespaceTransport(this.c,{run});
    const {CandidateTransport} = require('./source-candidate-production');
    this.candidate=new CandidateTransport(this.c,{run:(program,args,input)=>{
      const r=cp.spawnSync(program==='node'?process.execPath:program,args,{input,encoding:'utf8',timeout:900000,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe'],env:CLI_ENV});
      if(r.error||r.status!==0)fail('PROD_CANDIDATE_COMMAND_FAILED_'+commandTag(program,args));
      return r.stdout;
    }});
    this.evidence={session:config.session,release:config.releaseSha,reviewedDigest:config.planDigest,backups:[]};
    this.phase=null;
  }
  journal(action,extra=[]) {
    return parseJson(run('python3',[path.join(__dirname,'maintenance-phase-journal.py'),action,'--directory',JOURNAL,'--session',this.c.session,'--release',this.c.releaseSha,'--plan',this.c.planDigest,...extra]));
  }
  advance(next) {
    if (PHASES.indexOf(next)!==PHASES.indexOf(this.phase)+1) fail('PROD_PHASE_SEQUENCE_INVALID');
    const r=this.journal('advance',['--from-phase',this.phase,'--to-phase',next]);
    if(r.phase!==next) fail('PROD_PHASE_ADVANCE_INVALID');
    this.phase=next;
    statusMessage(next);
  }
  controller(action,extra=[],appState=action==='freeze'?'running':'stopped') {
    const c=this.c;
    this.t.verifyTarget(appState);
    return run('python3',[path.join(__dirname,'hba_freeze_controller.py'),action,'--container',c.pgName,'--app-container',c.appName,'--data-dir',c.dataDir,'--state-dir',c.stateDir,'--database',c.database,'--role',c.role,'--session',c.session,'--scope','cluster','--approved-databases','postgres,aureum_crm,template1',...extra]);
  }
  rehearseBackup(label) {
    if(!['online','frozen'].includes(label)) fail('PROD_BACKUP_KIND_INVALID');
    if(label==='online') this.t.verifyTarget('running'); else this.t.verifyNow();
    const privateRoot=ROOT+'/'+this.c.session;
    const file=privateRoot+`/result.${label}`;
    fs.closeSync(fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW|fs.constants.O_WRONLY,0o600));
    run('bash',[path.join(__dirname,'backup-vps-postgres-namespace-production.sh'),this.c.appName],{AUREUM_BACKUP_NAMESPACE_PRODUCTION_ACK:'PRODUCTION_SOURCE_TAG_MAINTENANCE',AUREUM_DB_BACKUP_RESULT_FILE:file,AUREUM_MAINTENANCE_SESSION:this.c.session,AUREUM_EXPECTED_PG_ID:this.c.pgId,AUREUM_EXPECTED_APP_ID:this.c.appId});
    secureFile(file,privateRoot);
    const m=secureRead(file).toString('utf8').match(/^dump_path=(\/root\/aureum-crm-maintenance\/backups\/aureum-crm-\d{8}T\d{6}Z\.dump)\nmanifest_path=(.+)\n$/);
    if(!m||m[2]!==m[1]+'.sha256') fail('PROD_BACKUP_RESULT_INVALID');
    for(const f of [m[1],m[2]]) {secureFile(f,ROOT+'/backups');if(fs.realpathSync(f)!==f) fail('PROD_BACKUP_FILE_INVALID');}
    run('bash',[path.join(__dirname,'verify-vps-postgres-restore.sh'),m[1],m[2],this.c.imageId]);
    if(label==='online') this.t.verifyTarget('running'); else this.t.verifyNow();
    this.evidence.backups.push({kind:label,dump:path.basename(m[1]),sha256:secureRead(m[2]).toString('utf8').slice(0,64),restoredAndMigrated:true});
    // Record evidence immediately/durably; do not claim a complete backup if
    // the checksum or restore rehearsal did not succeed.
    writeEvidence(JOURNAL+`/${this.c.session}.${label}.json`,this.evidence.backups.at(-1));
    statusMessage(label==='online'?'ONLINE_BACKUP_RESTORE_PASSED':'FROZEN_BACKUP_RESTORE_PASSED');
  }
  reconcilePlan() {
    const schema=this.t.schema('status');
    const s=parseJson(schema.output);
    if(schema.status!==3||s.baselined!==true||JSON.stringify(s.pending)!==JSON.stringify(['059_society_source_tags.sql','060_lead_bank_source_assignment.sql'])||
        ['unknownApplied','checksumMismatches','missingObjects','missingInvariants'].some(k=>!Array.isArray(s[k])||s[k].length!==0)) fail('PROD_SCHEMA_STATUS_INVALID');
    const r=parseJson(this.t.plan());
    if(r.candidateOnly!==true||r.verifiedBatches!==16||r.rowsDigestSha256!==this.c.planDigest||r.summary?.candidate!==this.c.expectedTotal||Object.keys(r.summary).length!==1) fail('PROD_REVIEWED_PLAN_MISMATCH');
    this.evidence.plan={digest:r.rowsDigestSha256,summary:r.summary,verifiedBatches:r.verifiedBatches};
    writeEvidence(JOURNAL+`/${this.c.session}.plan.json`,this.evidence.plan);
    statusMessage('REVIEWED_PLAN_MATCHED');
  }
  oldState() {
    const raw=parseJson(run('docker',['inspect',this.c.appId]));
    if(!Array.isArray(raw)||raw.length!==1||raw[0].Id!==this.c.appId||typeof raw[0].State?.Running!=='boolean'||raw[0].State?.Restarting) fail('PROD_OLD_APP_STATE_UNKNOWN');
    const state=raw[0].State.Running?'running':'stopped';
    this.t.verifyTarget(state);return state;
  }
  proveOriginalHba() {
    // Proof must bind the original bytes, expected metadata, session config,
    // and a NEW successful host-network connection. Do not infer recovery
    // from an old pooled connection or from a successful `docker start`.
    const c=this.c,base=c.stateDir+'/'+c.session,hash=b=>crypto.createHash('sha256').update(b).digest('hex');
    const state=parseJson(secureRead(base+'.json').toString('utf8'));
    const original=secureRead(base+'.hba.backup');
    const sc=state.config;
    if(state.phase!=='installed'||sc?.session!==c.session||sc.container!==c.pgName||sc.app_container!==c.appName||sc.data_dir!==c.dataDir||sc.state_dir!==c.stateDir||sc.database!==c.database||sc.role!==c.role||sc.scope!=='cluster'||hash(original)!==state.original_hash) fail('PROD_ORIGINAL_HBA_STATE_INVALID');
    const fd=fs.openSync(c.dataDir+'/pg_hba.conf',fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try {
      const info=fs.fstatSync(fd);
      if(!info.isFile()||info.nlink!==1||info.uid!==state.file.uid||info.gid!==state.file.gid||(info.mode&0o777)!==state.file.mode||hash(fs.readFileSync(fd))!==state.original_hash) fail('PROD_ORIGINAL_HBA_BYTES_NOT_PROVEN');
    } finally {fs.closeSync(fd);}
    const probe="const {Client}=require('pg');(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});await c.connect();try{await c.query('BEGIN READ ONLY');await c.query('SELECT 1');await c.query('ROLLBACK');process.stdout.write('ok')}finally{await c.end()}})().catch(()=>process.exit(1));";
    if(run('docker',['run','--rm','--network','host','--env-file',c.envFile,c.oldImageId,'node','-e',probe]).trim()!=='ok') fail('PROD_ORIGINAL_HBA_CONNECTION_NOT_PROVEN');
  }
  safetyRecovery() {
    // Actual durable status, not just the last known in-memory variable, drives
    // recovery after a possibly ambiguous journal advance.
    let r;
    try {r=this.journal('status');} catch {return 'MANUAL_JOURNAL_REVIEW_REQUIRED';}
    if(r.phase==='PREPARED') return 'NO_WRITE_OR_FREEZE_INTENT';
    if(r.phase==='FREEZE_INTENT'||r.phase==='FROZEN') {
      let appState;
      try {
        appState=this.oldState();
        // Stopped candidates were created only for pre-write parity. Remove
        // exact owned identities; an uncertain cleanup must not start another
        // application, and is left for reviewed recovery.
        this.candidate.discardPrepared();
        // A failed freeze may have auto-restored HBA already. Restore only
        // when possible and independently prove bytes/new connection after it.
        try {this.controller('restore',[],appState);} catch {}
        this.proveOriginalHba();
        if(appState==='running') return 'ORIGINAL_HBA_PROVEN_OLD_APP_STILL_RUNNING';
        run('docker',['start',this.c.appId]);
        this.t.verifyTarget('running');
        return 'HBA_RESTORED_OLD_APP_RESTARTED_BEFORE_WRITES';
      } catch {return appState==='running'?'OLD_APP_LEFT_RUNNING_MANUAL_HBA_REVIEW':'HOLD_MANUAL_FREEZE_REVIEW';}
    }
    if(r.phase==='COMPLETED'||r.phase==='LIVE_READY') return 'FINAL_READY_REVIEW_EVIDENCE_ONLY';
    try {this.candidate.hold();} catch {return 'FORWARD_ONLY_MANUAL_HOLD_REQUIRED';}
    return 'FORWARD_ONLY_HOLD';
  }
  execute() {
    // This class never resumes a prior journal. Duplicate session init and
    // stale freeze state must be reviewed manually before any new attempt.
    this.t.verifyTarget('running');
    this.candidate.preflight();
    const init=this.journal('init');
    if(init.phase!=='PREPARED') fail('PROD_JOURNAL_INIT_INVALID');
    this.phase='PREPARED';
    statusMessage(this.phase);
    try {
      this.rehearseBackup('online');
      this.advance('FREEZE_INTENT');
      this.t.verifyTarget('running');
      this.controller('freeze',['--terminate-existing','--wait-seconds','30']);
      run('docker',['stop','--time','30',this.c.appId]);
      this.t.verifyTarget('stopped');
      this.t.verifyNow();
      this.advance('FROZEN');
      this.reconcilePlan();
      this.rehearseBackup('frozen');
      this.t.verifyNow();
      // Container creation and runtime parity can fail independently of the
      // schema/backfill. Create both *stopped* candidates before write intent,
      // and prove the freeze again; private startup is still post-backfill.
      this.candidate.create();
      this.t.verifyNow();
      this.advance('WRITE_INTENT');
      this.controller('mark-cutover');
      this.t.verifyNow(true);
      this.advance('MUTATION_STARTED');
      this.t.schema('apply');
      this.advance('MIGRATED');
      if(this.t.schema('current').status!==0) fail('PROD_MIGRATION_NOT_CURRENT');
      const b=parseJson(this.t.backfill());
      if(b.digest!==this.c.planDigest||b.total!==this.c.expectedTotal||!Number.isInteger(b.inserted)||!Number.isInteger(b.alreadyClassified)||b.inserted<0||b.alreadyClassified<0||b.inserted+b.alreadyClassified!==b.total) fail('PROD_BACKFILL_RECONCILIATION_INVALID');
      this.evidence.backfill=b;
      this.advance('BACKFILLED');
      const counts=parseJson(this.t.reconcile());
      const gas=counts.sources?.sui_gas_housing_society, bahria=counts.sources?.bahria_town_lahore;
      if(counts.digest!==this.c.planDigest||counts.total!==this.c.expectedTotal||gas?.total!==3850||bahria?.total!==58029||gas.assigned+gas.available+gas.review!==gas.total||bahria.assigned+bahria.available+bahria.review!==bahria.total) fail('PROD_POST_BACKFILL_RECONCILIATION_INVALID');
      this.evidence.reconciliation=counts;
      writeEvidence(JOURNAL+`/${this.c.session}.reconciliation.json`,{backfill:b,...counts});
      this.t.verifyNow(true);
      this.candidate.privateReady();
      this.candidate.stopPrivate();
      this.t.verifyNow(true);
      this.advance('PRIVATE_READY');
      this.advance('HBA_RESTORE_INTENT');
      this.controller('restore',['--reviewed-recovery-ack']);
      this.t.verifyTarget('stopped');
      this.advance('NETWORK_RESTORED');
      this.candidate.startFinal();
      this.candidate.verifyFinal();
      this.advance('LIVE_READY');
      this.evidence.result='Production source maintenance completed; original app retained stopped';
      writeEvidence(JOURNAL+`/${this.c.session}.complete.json`,this.evidence);
      this.advance('COMPLETED');
      // The credential file is required for recovery until COMPLETED. Retain
      // it on a failure; after success remove the private staged copy only.
      try {
        const privateRoot=ROOT+'/'+this.c.session;
        secureFile(this.c.envFile,privateRoot);
        fs.unlinkSync(this.c.envFile);
        const fd=fs.openSync(privateRoot,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
        try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        this.evidence.stagedCredentialsRemoved=true;
      } catch {this.evidence.stagedCredentialsRemoved=false;statusMessage('COMPLETED_PRIVATE_CREDENTIAL_CLEANUP_REQUIRED');}
      return this.evidence;
    } catch(e) {
      const recovery=this.safetyRecovery();
      process.stderr.write(JSON.stringify({status:'PROD_FAILED',phase:this.phase,recovery,error:/^[A-Z0-9_]+$/.test(e.message)?e.message:'PROD_REDACTED_FAILURE'})+'\n');
      throw Error('PROD_MAINTENANCE_FAILED');
    }
  }
}
function main() {
  if(process.platform!=='linux'||process.getuid?.()!==0||process.argv.length!==3||!/^\/root\/aureum-crm-maintenance\/release-[1-9][0-9]{0,19}-[a-f0-9]{12}\/coordinator\.json$/.test(process.argv[2])) fail('PROD_LINUX_ROOT_CONFIG_REQUIRED');
  const fd=acquireLock();
  try {
    const configFile=process.argv[2], privateRoot=path.dirname(configFile);
    secureDirectory(privateRoot);secureFile(configFile,privateRoot);
    const c=parseJson(secureRead(configFile).toString('utf8'));
    if(privateRoot!==ROOT+'/'+c.session) fail('PROD_CONFIG_SESSION_INVALID');
    const result=new Coordinator(c).execute();
    process.stdout.write(JSON.stringify({status:'PRODUCTION_SOURCE_MAINTENANCE_COMPLETE',result})+'\n');
  } finally {fs.closeSync(fd);}
}
if(require.main===module) {try {main();} catch(e){process.stderr.write((/^[A-Z0-9_]+$/.test(e.message)?e.message:'PROD_MAINTENANCE_FAILED')+'\n');process.exitCode=1;}}

