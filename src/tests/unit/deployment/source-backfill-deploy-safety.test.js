const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../../..');
const script = fs.readFileSync(path.join(root, 'scripts/deploy-vps-release.sh'), 'utf8');
const workflow = fs.readFileSync(path.join(root, '.github/workflows/deploy-production.yml'), 'utf8');
const bashAvailable = process.platform !== 'win32' && fs.existsSync('/bin/bash');

function shellFunction(name) {
  const start = script.indexOf(`${name}() {`);
  assert.notEqual(start, -1, `${name} must exist`);
  const end = script.indexOf('\n}\n', start);
  assert.notEqual(end, -1, `${name} must end`);
  return script.slice(start, end + 3);
}
function runBash(body, env) {
  return spawnSync('/bin/bash', ['-c', body], { encoding: 'utf8', env: { ...process.env, ...env } });
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aureum-source-hook-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manifest = path.join(dir, 'manifest.json');
  const gate = path.join(dir, 'gate.env');
  fs.writeFileSync(manifest, '[{"synthetic":true}]\n');
  fs.writeFileSync(gate, 'DATABASE_URL=postgres://example/pooled\nDATABASE_URL_UNPOOLED=postgres://example/direct\n');
  return { dir, manifest, gate, sha: crypto.createHash('sha256').update(fs.readFileSync(manifest)).digest('hex') };
}

test('source migrations cannot bypass backfill; the hook runs before promotion', () => {
  const detection = script.indexOf('Pending society source migrations require the reviewed source backfill.');
  const apply = script.indexOf("run_gate --apply ||");
  const hook = script.lastIndexOf('if [[ "$source_backfill_mode" = apply ]]; then run_source_backfill; fi');
  const promote = script.lastIndexOf('docker rename "$candidate_name" "$container_name"');
  assert.ok(detection > 0 && detection < apply && apply < hook && hook < promote);
  assert.match(script, /059_society_source_tags\.sql/);
  assert.match(script, /060_lead_bank_source_assignment\.sql/);
  assert.match(script, /source_pending.*yes && "\$source_backfill_mode" != apply/);
  assert.match(script, /if \[\[ "\$source_backfill_mode" = apply \]\]; then source_change_attempted=1; fi\s*run_gate --apply/);
});

test('source release is bound to reviewed material and preflight precedes deployment', () => {
  for (const name of ['RELEASE_SHA', 'MANIFEST_PATH', 'MANIFEST_SHA256', 'PLAN_SHA256', 'WORKSPACE_ID']) {
    assert.ok(workflow.includes(`AUREUM_SOURCE_BACKFILL_${name}`), name);
    assert.ok(script.includes(`AUREUM_SOURCE_BACKFILL_${name}`), name);
  }
  assert.match(script, /source_release_sha" = "\$release_sha/);
  assert.match(script, /sha256sum "\$source_manifest_path"/);
  assert.match(script, /0:700.*0:600/);
  assert.match(workflow, /\[source-backfill-vps\]/);
  assert.ok(workflow.indexOf('Preflight the source-tag release') < workflow.indexOf('Build and switch the VPS container'));
  assert.match(workflow, /AUREUM_PREFLIGHT_ONLY=1/);
  assert.match(workflow, /AUREUM_DEPLOYMENT_RUN_ID='\$GITHUB_RUN_ID'/);
  assert.match(script, /AUREUM_DEPLOYMENT_SYSTEM=github-actions/);
});

test('backfill uses the direct database connection and passes reviewed arguments without exposing it', { skip: !bashAvailable }, t => {
  const f = fixture(t);
  const marker = path.join(f.dir, 'called');
  const args = path.join(f.dir, 'args');
  const passedEnv = path.join(f.dir, 'passed.env');
  const body = `${shellFunction('run_source_backfill')}
    die() { echo "$*" >&2; exit 1; }
    docker() { printf called > "$MARKER"; printf '%s\\n' "$@" > "$ARGS"; cp "$source_env_file" "$PASSED_ENV"; return "${'${FAKE_DOCKER_RC:-0}'}"; }
    source_env_file=''; source_change_attempted=0; image_name=qa-image
    trap '[[ -z "$source_env_file" ]] || rm -f -- "$source_env_file"' EXIT
    gate_env_file="$GATE"; source_manifest_path="$MANIFEST"; source_manifest_sha="$MANIFEST_SHA"
    source_workspace=10000000-0000-0000-0000-000000000001; release_sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; source_run_id=123456
    source_plan_digest=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    run_source_backfill
    printf 'attempted=%s\\n' "$source_change_attempted"`;
  const result = runBash(body, { MARKER: marker, ARGS: args, PASSED_ENV: passedEnv, GATE: f.gate, MANIFEST: f.manifest, MANIFEST_SHA: f.sha });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'attempted=1');
  assert.equal(fs.readFileSync(passedEnv, 'utf8'), 'DATABASE_URL=postgres://example/direct\n');
  const actual = fs.readFileSync(args, 'utf8');
  assert.match(actual, /society-source-backfill\.js/);
  assert.match(actual, /\/run\/aureum-source-manifest\.json/);
  assert.match(actual, /AUREUM_DEPLOYMENT_SYSTEM=github-actions/);
  assert.match(actual, /AUREUM_DEPLOYMENT_RUN_ID=123456/);
  assert.match(actual, /--system/);
  assert.match(actual, /--apply/);
  assert.doesNotMatch(actual, /postgres:\/\/example/);
});

test('changed manifest aborts before invoking the backfill container', { skip: !bashAvailable }, t => {
  const f = fixture(t);
  const marker = path.join(f.dir, 'called');
  const body = `${shellFunction('run_source_backfill')}
    die() { echo "$*" >&2; exit 1; }
    docker() { printf called > "$MARKER"; }
    source_env_file=''; gate_env_file="$GATE"; source_manifest_path="$MANIFEST"
    trap '[[ -z "$source_env_file" ]] || rm -f -- "$source_env_file"' EXIT
    source_manifest_sha=0000000000000000000000000000000000000000000000000000000000000000
    run_source_backfill`;
  const result = runBash(body, { MARKER: marker, GATE: f.gate, MANIFEST: f.manifest });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /manifest changed/i);
  assert.equal(fs.existsSync(marker), false);
});

test('source write failures keep the old release stopped; generic failures still roll back', { skip: !bashAvailable }, t => {
  const f = fixture(t);
  const trace = path.join(f.dir, 'trace');
  const body = `${shellFunction('rollback_on_exit')}
    docker() { if [ "$1" = inspect ]; then echo candidate-image; elif [ "$1" = stop ]; then echo stop >> "$TRACE"; fi; }
    rollback_release() { echo rollback >> "$TRACE"; }
    cleanup_files() { echo cleanup >> "$TRACE"; }
    cutover_armed=1; source_change_attempted="$ATTEMPTED"; built_image_id=candidate-image; container_name=crm
    false; rollback_on_exit`;
  const source = runBash(body, { TRACE: trace, ATTEMPTED: '1' });
  assert.equal(source.status, 1);
  assert.equal(fs.readFileSync(trace, 'utf8'), 'stop\ncleanup\n');
  assert.match(source.stderr, /automatic rollback was skipped/i);
  fs.writeFileSync(trace, '');
  const generic = runBash(body, { TRACE: trace, ATTEMPTED: '0' });
  assert.equal(generic.status, 1);
  assert.equal(fs.readFileSync(trace, 'utf8'), 'rollback\ncleanup\n');
});

// Run the entire deploy script on Linux with only test-owned files and mocked
// Docker/backup/health commands. Its sole substitutions are the protected root
// path and UID, so a non-root CI worker can exercise the private-file checks.
function cutoverFixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aureum-cutover-test-'));
  const release = path.join(dir, 'release');
  const privateDir = path.join(dir, 'private');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(path.join(release, 'scripts'), { recursive: true });
  fs.mkdirSync(privateDir, { mode: 0o700 });
  fs.mkdirSync(bin);
  const sourceManifest = path.join(privateDir, 'manifest.json');
  fs.writeFileSync(sourceManifest, '[{"synthetic":true}]\n', { mode: 0o600 });
  const sha = 'a'.repeat(40);
  const sourceSha = crypto.createHash('sha256').update(fs.readFileSync(sourceManifest)).digest('hex');
  const trace = path.join(dir, 'trace');
  fs.writeFileSync(path.join(dir, 'state'), 'old-running');
  fs.writeFileSync(path.join(dir, 'backup.dump'), 'synthetic');
  fs.writeFileSync(path.join(dir, 'backup.sha256'), 'synthetic');
  let fullScript = script.replaceAll('/root/aureum-source-tag-backups', privateDir)
    .replaceAll("'0:700'", `'${process.getuid()}:700'`).replaceAll("'0:600'", `'${process.getuid()}:600'`);
  assert.notEqual(fullScript, script, 'only the test fixture may redirect the protected path');
  const backup = `#!/bin/bash\nset -e\nif [ "$(cat "$TEST_ROOT/state")" = old-stopped ]; then echo backup-paused >> "$TEST_TRACE"; [ "${'${TEST_FAIL_PAUSED_BACKUP:-0}'}" != 1 ] || exit 42; else echo backup-live >> "$TEST_TRACE"; fi\nprintf 'dump_path=%s/backup.dump\\nmanifest_path=%s/backup.sha256\\n' "$TEST_ROOT" "$TEST_ROOT" > "$AUREUM_DB_BACKUP_RESULT_FILE"\n`;
  const restore = '#!/bin/bash\necho restore-verified >> "$TEST_TRACE"\n';
  const paths = {
    '.aureum-release-sha': sha + '\n',
    'scripts/deploy-vps-release.sh': fullScript,
    'scripts/backup-vps-postgres.sh': backup,
    'scripts/verify-vps-postgres-restore.sh': restore
  };
  for (const [name, content] of Object.entries(paths)) {
    const target = path.join(release, name);
    fs.writeFileSync(target, content);
    fs.chmodSync(target, name.includes('backup-vps') || name.includes('verify-vps') ? 0o555 : 0o444);
  }
  const fileManifest = Object.keys(paths).sort().map(name => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(release, name))).digest('hex')}  ./${name}\n`).join('');
  const fileManifestPath = path.join(release, '.aureum-release-manifest.sha256');
  fs.writeFileSync(fileManifestPath, fileManifest, { mode: 0o444 });
  fs.chmodSync(path.join(release, 'scripts'), 0o555);
  fs.chmodSync(release, 0o555);
  const docker = String.raw`#!/usr/bin/env node
const fs=require('fs'), path=require('path');
const a=process.argv.slice(2), base=process.env.TEST_ROOT, trace=process.env.TEST_TRACE;
const statePath=path.join(base,'state'), candidatePath=path.join(base,'candidate');
const state=()=>fs.readFileSync(statePath,'utf8'), set=s=>fs.writeFileSync(statePath,s), log=s=>fs.appendFileSync(trace,s+'\n');
const out=s=>fs.writeSync(1,s+'\n');
if(a[0]==='info'){if(a.includes('--format'))out(base); process.exit(0);}
if(a[0]==='build'){log('build'); process.exit(0);}
if(a[0]==='create'){fs.writeFileSync(candidatePath,'yes');log('create-candidate');process.exit(0);}
if(a[0]==='image'&&a[1]==='inspect'){
 if(a.includes('-f')){const f=a[a.indexOf('-f')+1]; if(f.includes('.Id'))out('new-image'); else if(f.includes('org.opencontainers.image.revision'))out(process.env.TEST_SHA); else if(f.includes('Config.Cmd'))out('["node","backend/crm-api-server.js"]'); else out('null');}
 process.exit(0);
}
if(a[0]==='inspect'){
 if(a[1]!=='-f'){
   const name=a[1]; if(name.endsWith('.previous'))process.exit(fs.existsSync(path.join(base,'previous'))?0:1);
   if(name.includes('.candidate-'))process.exit(fs.existsSync(candidatePath)?0:1);
   process.exit(state()==='absent'?1:0);
 }
 const f=a[2], name=a[3], isCandidate=name.includes('.candidate-');
 if(f.includes('.State.Running'))out(state()==='old-running'?'true':'false');
 else if(f==='{{.Image}}')out(isCandidate?'new-image':state().startsWith('new')?'new-image':'old-image');
 else if(f.includes('range .Config.Env'))out('DATABASE_URL=postgres://example/direct\n');
 else if(f.includes('len .Config.Cmd'))out('2');
 else if(f.includes('index .Config.Cmd 0'))out('node');
 else if(f.includes('index .Config.Cmd 1'))out('backend/crm-api-server.js');
 else if(f.includes('range $index'))out('');
 else if(f.includes('RestartPolicy.MaximumRetryCount'))out('0');
 else if(f.includes('RestartPolicy.Name'))out('no');
 else if(f.includes('NetworkMode'))out('host');
 else if(f.includes('HostConfig.Binds'))out('null');
 else if(f.includes('HostConfig.Mounts'))out('[{"Type":"bind","Source":"/opt/aureum-sales-crm/android-releases","Target":"/var/lib/aureum/releases/android"},{"Type":"bind","Source":"/opt/aureum-sales-crm/data","Target":"/data"}]');
 else if(f.includes('OomKillDisable'))out(isCandidate?'false':'null');
 else if(f.includes('json .HostConfig'))out(isCandidate?'{"OomKillDisable":false}':'{"OomKillDisable":null}');
 else out('null');
 process.exit(0);
}
if(a[0]==='run'){
 if(a.includes('--entrypoint')){const data=fs.readFileSync(0,'utf8');out(JSON.parse(data).pending.some(x=>x.startsWith('059_')||x.startsWith('060_'))?'yes':'no');process.exit(0);}
 if(a.includes('scripts/apply-schema-migrations.js')){
   if(a.includes('--status')){log('gate-status');out(JSON.stringify({pending:process.env.TEST_GATE_CURRENT==='1'?[]:['059_society_source_tags.sql','060_lead_bank_source_assignment.sql']}));process.exit(process.env.TEST_GATE_CURRENT==='1'?0:3);}
   if(a.includes('--apply')){log('migration-apply');process.exit(0);}
   if(a.includes('--require-current')){log('schema-current');process.exit(0);}
 }
 if(a.includes('scripts/society-source-backfill.js')){
   log('backfill');if(state()!=='old-stopped')process.exit(91);
   if(!a.includes('AUREUM_DEPLOYMENT_SYSTEM=github-actions')||!a.includes('--system')||!a.includes('--apply'))process.exit(92);
   process.exit(process.env.TEST_FAIL_BACKFILL==='1'?42:0);
 }
 process.exit(90);
}
if(a[0]==='stop'){log('stop-current');if(state()==='old-running')set('old-stopped');else if(state()==='new-running')set('new-stopped');process.exit(0);}
if(a[0]==='rename'){if(a[1].endsWith('.candidate-aaaaaaaaaaaa')){log('promote-candidate');set('new-stopped');}else {log('preserve-old');fs.writeFileSync(path.join(base,'previous'),'yes');set('absent');}process.exit(0);}
if(a[0]==='start'){log(state().startsWith('new')?'start-candidate':'start-old');set(state().startsWith('new')?'new-running':'old-running');process.exit(0);}
if(a[0]==='rm'){log('remove-candidate');process.exit(0);}
process.exit(89);
`;
  fs.writeFileSync(path.join(bin, 'docker'), docker, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/bash\necho readiness >> "$TEST_TRACE"\n', { mode: 0o755 });
  t.after(() => { fs.chmodSync(release, 0o755); fs.chmodSync(path.join(release, 'scripts'), 0o755); fs.rmSync(dir, { recursive: true, force: true }); });
  const env = {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_ROOT: dir, TEST_TRACE: trace, TEST_SHA: sha,
    TEST_FAIL_BACKFILL: options.failBackfill ? '1' : '0', TEST_GATE_CURRENT: options.currentSchema ? '1' : '0',
    TEST_FAIL_PAUSED_BACKUP: options.failPausedBackup ? '1' : '0', AUREUM_MIN_FREE_KB: '1',
    AUREUM_RELEASE_MANIFEST_SHA256: crypto.createHash('sha256').update(fileManifest).digest('hex'),
    AUREUM_MIGRATION_MODE: 'apply', AUREUM_MAINTENANCE_ACKNOWLEDGEMENT: `writes-paused:${sha}`,
    AUREUM_SOURCE_BACKFILL_MODE: 'apply', AUREUM_SOURCE_BACKFILL_RELEASE_SHA: sha,
    AUREUM_SOURCE_BACKFILL_MANIFEST_PATH: sourceManifest, AUREUM_SOURCE_BACKFILL_MANIFEST_SHA256: sourceSha,
    AUREUM_SOURCE_BACKFILL_PLAN_SHA256: 'b'.repeat(64), AUREUM_SOURCE_BACKFILL_WORKSPACE_ID: '10000000-0000-0000-0000-000000000001',
    AUREUM_DEPLOYMENT_RUN_ID: '123456'
  };
  const result = spawnSync('/bin/bash', [path.join(release, 'scripts/deploy-vps-release.sh'), release, sha], { env, encoding: 'utf8', timeout: 30000 });
  return { result, trace: fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n') : [], state: fs.readFileSync(path.join(dir, 'state'), 'utf8') };
}

test('full mocked cutover keeps CRM stopped until migrations and backfill succeed', { skip: !bashAvailable }, t => {
  const f = cutoverFixture(t);
  assert.equal(f.result.status, 0, `${f.result.stdout}\n${f.result.stderr}\n${f.trace.join(',')}`);
  const stop = f.trace.indexOf('stop-current'), migration = f.trace.indexOf('migration-apply');
  const backfill = f.trace.indexOf('backfill'), promote = f.trace.indexOf('promote-candidate');
  const start = f.trace.indexOf('start-candidate');
  assert.ok(stop >= 0 && stop < migration && migration < backfill && backfill < promote && promote < start, f.trace.join(','));
  assert.ok(f.trace.indexOf('backup-live') < stop && f.trace.indexOf('backup-paused') > stop);
  assert.equal(f.state, 'new-running');
});

test('full mocked cutover leaves CRM stopped if backfill fails', { skip: !bashAvailable }, t => {
  const f = cutoverFixture(t, { failBackfill: true });
  assert.notEqual(f.result.status, 0);
  assert.ok(f.trace.includes('migration-apply') && f.trace.includes('backfill'), f.trace.join(','));
  assert.equal(f.trace.includes('promote-candidate'), false);
  assert.equal(f.trace.includes('start-old'), false);
  assert.equal(f.state, 'old-stopped');
  assert.match(f.result.stderr, /automatic rollback was skipped/i);
});

test('full mocked cutover does not restart old CRM if a paused backup fails with schema already current', { skip: !bashAvailable }, t => {
  const f = cutoverFixture(t, { currentSchema: true, failPausedBackup: true });
  assert.notEqual(f.result.status, 0);
  assert.ok(f.trace.includes('stop-current') && f.trace.includes('backup-paused'), f.trace.join(','));
  assert.equal(f.trace.includes('start-old'), false);
  assert.equal(f.trace.includes('backfill'), false);
  assert.equal(f.state, 'old-stopped');
});
