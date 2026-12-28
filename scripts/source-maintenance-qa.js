#!/usr/bin/env node
'use strict';

// End-to-end DISPOSABLE QA entry point. Never copy this into a production
// workflow or relax its fixed synthetic database/container/root restrictions.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const {NamespaceTransport,secureFile,secureDirectory,secureRead} = require('./source-namespace-transport');
const QA = '/tmp/aureum-source-freeze-qa';
const JOURNAL = '/root/aureum-source-freeze-qa-journal';
const CONFIG = QA+'/private/coordinator.json';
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
  const r = cp.spawnSync(program,args,{encoding:'utf8',timeout:900000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe'],env:{...CLI_ENV,...extraEnv}});
  if (r.error || r.status!==0) { const e=new Error('QA_COMMAND_FAILED_'+commandTag(program,args)); e.status=r.status;e.stdout=r.stdout;throw e; }
  return r.stdout;
}
function parseJson(raw) {try {return JSON.parse(raw);} catch {fail('QA_JSON_INVALID');}}
function assertSecureJournal() {
  for (const d of ['/','/root',JOURNAL]) {
    const s=fs.lstatSync(d);
    if (!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o022)!==0||(d===JOURNAL&&(s.mode&0o777)!==0o700)) fail('QA_JOURNAL_ROOT_INVALID');
  }
}
function acquireLock() {
  assertSecureJournal();
  // flock is held on our open file description, not on a short-lived child.
  // A second coordinator on this runner cannot enter the maintenance flow.
  const fd=fs.openSync(JOURNAL+'/coordinator.lock',fs.constants.O_CREAT|fs.constants.O_NOFOLLOW|fs.constants.O_RDWR,0o600);
  try {
    const s=fs.fstatSync(fd);
    if (!s.isFile()||s.uid!==0||(s.mode&0o777)!==0o600||s.nlink!==1) fail('QA_LOCK_INVALID');
    const r=cp.spawnSync('flock',['--nonblock','3'],{stdio:['ignore','ignore','ignore',fd],env:CLI_ENV});
    if (r.error||r.status!==0) fail('QA_COORDINATOR_BUSY');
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
    if (!Number.isSafeInteger(config.expectedTotal)||config.expectedTotal<=0||config.expectedTotal>10000||config.journalDir!==JOURNAL) fail('QA_EXPECTED_COUNT_INVALID');
    this.t=new NamespaceTransport(this.c,{run});
    const {CandidateTransport} = require('./source-candidate-qa');
    this.candidate=new CandidateTransport(this.c,{run:(program,args,input)=>{
      const r=cp.spawnSync(program,args,{input,encoding:'utf8',timeout:900000,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe'],env:CLI_ENV});
      if(r.error||r.status!==0)fail('QA_CANDIDATE_COMMAND_FAILED_'+commandTag(program,args));
      return r.stdout;
    }});
    this.evidence={session:config.session,release:config.releaseSha,reviewedDigest:config.planDigest,backups:[]};
    this.phase=null;
  }
  journal(action,extra=[]) {
    return parseJson(run('python3',[path.join(__dirname,'maintenance-phase-journal.py'),action,'--directory',JOURNAL,'--session',this.c.session,'--release',this.c.releaseSha,'--plan',this.c.planDigest,...extra]));
  }
  advance(next) {
    if (PHASES.indexOf(next)!==PHASES.indexOf(this.phase)+1) fail('QA_PHASE_SEQUENCE_INVALID');
    const r=this.journal('advance',['--from-phase',this.phase,'--to-phase',next]);
    if(r.phase!==next) fail('QA_PHASE_ADVANCE_INVALID');
    this.phase=next;
    statusMessage(next);
  }
  controller(action,extra=[]) {
    const c=this.c;
    this.t.verifyTarget(action==='freeze'?'running':'stopped');
    return run('python3',[path.join(__dirname,'hba_freeze_controller.py'),action,'--container',c.pgName,'--app-container',c.appName,'--data-dir',c.dataDir,'--state-dir',c.stateDir,'--database',c.database,'--role',c.role,'--session',c.session,'--scope','cluster','--approved-databases','postgres,source_freeze_qa,template1',...extra]);
  }
  rehearseBackup(label) {
    if(!['online','frozen'].includes(label)) fail('QA_BACKUP_KIND_INVALID');
    if(label==='online') this.t.verifyTarget('running'); else this.t.verifyNow();
    const file=QA+`/result.${this.c.session}.${label}`;
    fs.closeSync(fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW|fs.constants.O_WRONLY,0o600));
    run('bash',[path.join(__dirname,'backup-vps-postgres-namespace-qa.sh'),this.c.appName],{AUREUM_BACKUP_NAMESPACE_QA_ACK:'DISPOSABLE_QA_ONLY',AUREUM_DB_BACKUP_RESULT_FILE:file});
    secureFile(file,QA);
    const m=secureRead(file).toString('utf8').match(/^dump_path=(\/tmp\/aureum-source-freeze-qa\/backups\/aureum-crm-\d{8}T\d{6}Z\.dump)\nmanifest_path=(.+)\n$/);
    if(!m||m[2]!==m[1]+'.sha256') fail('QA_BACKUP_RESULT_INVALID');
    for(const f of [m[1],m[2]]) {secureFile(f,QA+'/backups');if(fs.realpathSync(f)!==f) fail('QA_BACKUP_FILE_INVALID');}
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
    if(![0,3].includes(schema.status)) fail('QA_SCHEMA_STATUS_INVALID');
    const r=parseJson(this.t.plan());
    if(r.candidateOnly!==true||r.rowsDigestSha256!==this.c.planDigest||r.summary?.candidate!==this.c.expectedTotal||Object.keys(r.summary).length!==1) fail('QA_REVIEWED_PLAN_MISMATCH');
    this.evidence.plan={digest:r.rowsDigestSha256,summary:r.summary,verifiedBatches:r.verifiedBatches};
    writeEvidence(JOURNAL+`/${this.c.session}.plan.json`,this.evidence.plan);
    statusMessage('REVIEWED_PLAN_MATCHED');
  }
  safetyRecovery() {
    // Actual durable status, not just the last known in-memory variable, drives
    // recovery after a possibly ambiguous journal advance.
    let r;
    try {r=this.journal('status');} catch {return 'MANUAL_JOURNAL_REVIEW_REQUIRED';}
    if(r.phase==='PREPARED') return 'NO_WRITE_OR_FREEZE_INTENT';
    if(r.phase==='FREEZE_INTENT'||r.phase==='FROZEN') {
      try {
        // Only a positive proof of original HBA restoration allows old app
        // restart. A partial freeze or uncertain restore results in hold.
        this.controller('restore');
        this.t.verifyTarget('stopped');
        run('docker',['start',this.c.appId]);
        this.t.verifyTarget('running');
        return 'HBA_RESTORED_OLD_APP_RESTARTED_BEFORE_WRITES';
      } catch {return 'HOLD_MANUAL_FREEZE_REVIEW';}
    }
    if(r.phase==='COMPLETED'||r.phase==='LIVE_READY') return 'FINAL_READY_REVIEW_EVIDENCE_ONLY';
    try {this.candidate.hold();} catch {return 'FORWARD_ONLY_MANUAL_HOLD_REQUIRED';}
    return 'FORWARD_ONLY_HOLD';
  }
  execute() {
    // This class never resumes a prior journal. Duplicate session init and
    // stale freeze state must be reviewed manually before any new attempt.
    this.t.verifyTarget('running');
    const init=this.journal('init');
    if(init.phase!=='PREPARED') fail('QA_JOURNAL_INIT_INVALID');
    this.phase='PREPARED';
    statusMessage(this.phase);
    try {
      this.rehearseBackup('online');
      this.advance('FREEZE_INTENT');
      this.t.verifyTarget('running');
      // Controller's initial rejection probe must execute in the RUNNING old
      // host-network app, with its exact connection environment. Freeze drains
      // existing clients; only then stop the old app and prove frozen state.
      this.controller('freeze',['--terminate-existing','--wait-seconds','30']);
      run('docker',['stop','--time','30',this.c.appId]);
      this.t.verifyTarget('stopped');
      this.t.verifyNow();
      this.advance('FROZEN');
      this.reconcilePlan();
      this.rehearseBackup('frozen');
      this.t.verifyNow();
      this.advance('WRITE_INTENT');
      this.controller('mark-cutover');
      this.t.verifyNow(true);
      this.advance('MUTATION_STARTED');
      this.t.schema('apply');
      this.advance('MIGRATED');
      if(this.t.schema('current').status!==0) fail('QA_MIGRATION_NOT_CURRENT');
      const b=parseJson(this.t.backfill());
      if(b.digest!==this.c.planDigest||b.total!==this.c.expectedTotal||!Number.isInteger(b.inserted)||!Number.isInteger(b.alreadyClassified)||b.inserted<0||b.alreadyClassified<0||b.inserted+b.alreadyClassified!==b.total) fail('QA_BACKFILL_RECONCILIATION_INVALID');
      this.evidence.backfill=b;
      this.advance('BACKFILLED');
      const counts=parseJson(this.t.reconcile());
      if(counts.digest!==this.c.planDigest||counts.total!==this.c.expectedTotal) fail('QA_POST_BACKFILL_RECONCILIATION_INVALID');
      this.evidence.reconciliation=counts;
      writeEvidence(JOURNAL+`/${this.c.session}.reconciliation.json`,{backfill:b,...counts});
      this.candidate.create();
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
      this.evidence.result='synthetic QA only; original app retained stopped';
      writeEvidence(JOURNAL+`/${this.c.session}.complete.json`,this.evidence);
      this.advance('COMPLETED');
      return this.evidence;
    } catch(e) {
      const recovery=this.safetyRecovery();
      process.stderr.write(JSON.stringify({status:'QA_FAILED',phase:this.phase,recovery,error:/^[A-Z0-9_]+$/.test(e.message)?e.message:'QA_REDACTED_FAILURE'})+'\n');
      throw Error('QA_MAINTENANCE_FAILED');
    }
  }
}
function main() {
  if(process.platform!=='linux'||process.getuid?.()!==0||process.argv.length!==3||process.argv[2]!=='DISPOSABLE_QA_ONLY') fail('QA_LINUX_ROOT_ACK_REQUIRED');
  const fd=acquireLock();
  try {
    secureDirectory(QA+'/private');secureFile(CONFIG,QA+'/private');
    const c=parseJson(secureRead(CONFIG).toString('utf8'));
    const result=new Coordinator(c).execute();
    process.stdout.write(JSON.stringify({status:'DISPOSABLE_QA_COMPLETE',result})+'\n');
  } finally {fs.closeSync(fd);}
}
if(require.main===module) {try {main();} catch(e){process.stderr.write((/^[A-Z0-9_]+$/.test(e.message)?e.message:'QA_MAINTENANCE_FAILED')+'\n');process.exitCode=1;}}
