const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const script = read('scripts/deploy-vps-release.sh');
const workflow = read('.github/workflows/deploy-production.yml');
const coordinator = read('scripts/source-maintenance-production.js');
const { NamespaceTransport } = require('../../../../scripts/source-namespace-transport-production');
const { verifyCandidate } = require('../../../../scripts/maintenance-candidate-parity');

function ordered(text, tokens) {
  let index = -1;
  for (const token of tokens) {
    const next = text.indexOf(token, index + 1);
    assert.ok(next > index, `missing or out of order: ${token}`);
    index = next;
  }
}

test('source release cannot use legacy host-network write path or skip namespace coordinator', () => {
  assert.doesNotMatch(script, /run_source_backfill\(\)/);
  ordered(script, ['maintenance-deploy-lock.py', 'python3 "$lock_helper" --check', 'validate_release_source\nvalidate_source_backfill', 'assert_supported_container_config "$current_image_id"', 'stage-source-maintenance-production.js', 'source-maintenance-production.js', 'exit 0', 'run_gate()']);
  assert.match(script, /Pending society source migrations require the reviewed source backfill/);
  assert.match(script, /059_society_source_tags\.sql/);
  assert.match(script, /060_lead_bank_source_assignment\.sql/);
});

test('exact protected release, manifest, plan, workspace and system actor remain required', () => {
  for (const name of ['RELEASE_SHA','MANIFEST_PATH','MANIFEST_SHA256','PLAN_SHA256','WORKSPACE_ID']) {
    assert.ok(workflow.includes(`AUREUM_SOURCE_BACKFILL_${name}`), name);
    assert.ok(script.includes(`AUREUM_SOURCE_BACKFILL_${name}`), name);
  }
  assert.match(script, /source_release_sha" = "\$release_sha/);
  assert.match(script, /sha256sum "\$source_manifest_path"/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && inputs\.deploy_source_tags/);
  assert.match(workflow, /AUREUM_DEPLOYMENT_RUN_ID='\$GITHUB_RUN_ID'/);
  const staging = read('scripts/stage-source-maintenance-production.js');
  assert.match(staging, /STAGE_MANIFEST_DIGEST_MISMATCH/);
  assert.match(staging, /O_EXCL/);
  assert.match(staging, /expectedTotal:61879/);
});

function fixture(phase = 'MIGRATED') {
  const session = 'release-123456-aaaaaaaaaaaa';
  const rootDir = '/root/aureum-crm-maintenance';
  const dir = `${rootDir}/${session}`;
  const manifest = Buffer.from('[{"synthetic":true}]\n');
  let manifestBytes = manifest;
  const url = 'DATABASE_URL=postgresql://aureum_admin:synthetic-only@127.0.0.1:5432/aureum_crm?sslmode=disable';
  const c = { ack:'PRODUCTION_SOURCE_TAG_MAINTENANCE',database:'aureum_crm',role:'aureum_admin',pgName:'aureum-postgres',appName:'aureum-sales-crm',pgId:'1'.repeat(64),appId:'2'.repeat(64),imageId:`sha256:${'3'.repeat(64)}`,oldImageId:`sha256:${'4'.repeat(64)}`,oldReleaseSha:'5'.repeat(40),session,workspace:'10000000-0000-0000-0000-000000000001',releaseSha:'a'.repeat(40),planDigest:'b'.repeat(64),manifestSha:crypto.createHash('sha256').update(manifest).digest('hex'),runId:'123456',dataDir:'/opt/aureum-db/pgdata',stateDir:`${rootDir}/state`,journalDir:`${rootDir}/journal`,envFile:`${dir}/db.env`,manifest:`${dir}/manifest.json`,planDir:`${dir}/plan` };
  const calls = [];
  let freezeOk = true;
  const stat = p => ({isDirectory:()=>!p.endsWith('.env')&&!p.endsWith('.json'),isFile:()=>p.endsWith('.env')||p.endsWith('.json'),isSymbolicLink:()=>false,uid:0,nlink:1,mode:p.endsWith('.env')||p.endsWith('.json')?0o600:0o700});
  const io = p => p===c.envFile ? Buffer.from(url+'\n') : manifestBytes;
  const run = (program,args) => {
    calls.push([program,...args]);
    if (program==='docker'&&args[0]==='inspect') {
      return JSON.stringify([args[1]===c.pgName?{Id:c.pgId,HostConfig:{NetworkMode:'aureum-db'}}:{Id:c.appId,Image:c.oldImageId,Config:{Env:[url],Labels:{'org.opencontainers.image.revision':c.oldReleaseSha}},HostConfig:{RestartPolicy:{Name:'unless-stopped',MaximumRetryCount:0}}}]);
    }
    if (program==='docker'&&args[0]==='image') return JSON.stringify([{Id:c.imageId,Config:{Labels:{'org.opencontainers.image.revision':c.releaseSha}}}]);
    if (program==='node') return `container:${c.pgId}\n`;
    if (args[0]?.endsWith('maintenance-phase-journal.py')) return JSON.stringify({phase});
    if (args[0]?.endsWith('hba_freeze_controller.py')) { if(!freezeOk)throw new Error('FREEZE_FAILED'); return ''; }
    if (args[0]?.endsWith('maintenance-netns-inventory.py')) return '';
    if (args[0]==='run') return '{"synthetic":true}';
    throw new Error('UNEXPECTED_COMMAND');
  };
  return { c,calls,url,transport:new NamespaceTransport(c,{run,stat,read:io}),changeManifest:()=>{manifestBytes=Buffer.from('changed');},loseFreeze:()=>{freezeOk=false;} };
}

test('backfill uses verified DB namespace, private env file and real CI audit identity, not URL in args', () => {
  const f=fixture(); f.transport.backfill();
  const run=f.calls.find(a=>a[0]==='docker'&&a[1]==='run');
  assert.ok(run);
  assert.ok(run.includes(`container:${f.c.pgId}`));
  assert.ok(run.includes(f.c.envFile));
  assert.ok(run.includes('AUREUM_DEPLOYMENT_SYSTEM=github-actions'));
  assert.ok(run.includes('AUREUM_DEPLOYMENT_RUN_ID=123456'));
  assert.ok(run.includes(f.c.planDigest)&&run.includes('--system')&&run.includes('--apply'));
  assert.doesNotMatch(run.join(' '), /postgresql:\/\/|synthetic-only/);
  const verify=f.calls.find(a=>a.some(s=>s.endsWith('hba_freeze_controller.py')));
  assert.ok(verify?.includes('--require-cutover'));
});

test('changed manifest, wrong journal phase and lost freeze all abort before backfill command', () => {
  for (const [build,error] of [[()=>{const f=fixture();f.changeManifest();return f;},/PROD_MANIFEST_CHANGED/],[()=>fixture('FROZEN'),/PROD_JOURNAL_PHASE_INVALID/],[()=>{const f=fixture();f.loseFreeze();return f;},/FREEZE_FAILED/]]) {
    const f=build();assert.throws(()=>f.transport.backfill(),error);
    assert.equal(f.calls.some(a=>a[0]==='docker'&&a[1]==='run'),false);
  }
});

test('actual coordinator creates stopped candidates before write intent, and starts only post-reconciliation', () => {
  const execute=coordinator.slice(coordinator.indexOf('  execute() {'));
  ordered(execute,["this.rehearseBackup('online')","this.advance('FREEZE_INTENT')","this.controller('freeze'","['stop','--time','30'","this.advance('FROZEN')","this.reconcilePlan()","this.rehearseBackup('frozen')","this.candidate.create()","this.t.verifyNow()","this.advance('WRITE_INTENT')","this.controller('mark-cutover')","this.advance('MUTATION_STARTED')","this.t.schema('apply')","this.t.backfill()","this.advance('BACKFILLED')","this.t.reconcile()","this.candidate.privateReady()","this.candidate.stopPrivate()","this.t.verifyNow(true)","this.advance('HBA_RESTORE_INTENT')","this.controller('restore'","this.candidate.startFinal()","this.candidate.verifyFinal()","this.advance('COMPLETED')"]);
});

test('failed source writes hold forward-only and old restart is confined to verified prewrite recovery', () => {
  const recovery=coordinator.slice(coordinator.indexOf('  safetyRecovery() {'),coordinator.indexOf('  execute() {'));
  ordered(recovery,["if(r.phase==='FREEZE_INTENT'||r.phase==='FROZEN')","this.candidate.discardPrepared()","this.proveOriginalHba()","['start',this.c.appId]","this.candidate.hold()","FORWARD_ONLY_HOLD"]);
  assert.equal((recovery.match(/\['start',this\.c\.appId\]/g)||[]).length,1);
  assert.match(read('scripts/maintenance-deploy-lock.py'), /guard_journals/);
  assert.match(read('scripts/maintenance-deploy-lock.py'), /guard_freeze_states/);
});

test('OOM default null/false is equivalent, true remains unsafe', () => {
  const old={Config:{Env:['PORT=4173']},HostConfig:{NetworkMode:'host',RestartPolicy:{Name:'unless-stopped',MaximumRetryCount:0},OomKillDisable:null},Mounts:[]};
  const image=`sha256:${'a'.repeat(64)}`;
  const candidate={...old,Image:image,HostConfig:{...old.HostConfig,OomKillDisable:false}};
  assert.equal(verifyCandidate(old,candidate,{expectedImageId:image,stage:'final'}).ok,true);
  assert.throws(()=>verifyCandidate(old,{...candidate,HostConfig:{...candidate.HostConfig,OomKillDisable:true}},{expectedImageId:image,stage:'final'}),/OOMKILLDISABLE/i);
  assert.match(script,/"\$old_oom" = null \|\| "\$old_oom" = false/);
  assert.match(script,/"\$new_oom" = null \|\| "\$new_oom" = false/);
});
