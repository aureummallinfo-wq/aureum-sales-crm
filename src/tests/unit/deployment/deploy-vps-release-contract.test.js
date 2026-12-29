const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('pull requests to main run verification but cannot enter the production deploy job', () => {
  const workflow = read('.github/workflows/deploy-production.yml');
  assert.match(workflow, /pull_request:\s*\n\s+branches: \[main\]/);
  assert.match(workflow, /push:\s*\n\s+branches: \[main\]/);
  assert.match(workflow, /workflow_dispatch:\s*\n\s+inputs:\s*\n\s+deploy_source_tags:\s*\n\s+description:[^\n]*\n\s+required: false\s*\n\s+type: boolean\s*\n\s+default: false/);
  const deploy = workflow.match(/^  deploy:\s*\n([\s\S]*)/m)?.[1] || '';
  assert.equal(deploy.match(/^    if: (.*)$/m)?.[1].trim(), "${{ (github.event_name == 'push' && contains(github.event.head_commit.message, '[deploy-vps]')) || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.deploy_source_tags) }}");
  assert.match(deploy, /^    needs: verify\s*$/m);
  assert.match(deploy, /^    environment: production\s*$/m);
  assert.match(workflow, /group: \$\{\{ github\.event_name == 'pull_request'[\s\S]*?'crm-production' \}\}/);
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
});

test('VPS deploy accepts only a full SHA and proves an immutable release archive', () => {
  const script = read('scripts/deploy-vps-release.sh');
  const workflow = read('.github/workflows/deploy-production.yml');
  assert.match(script, /\[\[ "\$release_sha" =~ \^\[0-9a-f\]\{40\}\$ \]\] \|\| die/);
  assert.match(script, /AUREUM_RELEASE_MANIFEST_SHA256/);
  assert.match(script, /sha256sum --check --strict \.aureum-release-manifest\.sha256/);
  assert.match(script, /cmp -s "\$manifest_path" "\$actual_manifest_file"/);
  assert.match(script, /find "\$release_dir" ! -type d ! -type f/);
  assert.match(script, /find "\$release_dir" -perm \/0222/);
  assert.match(workflow, /printf '%s\\n' "\$GITHUB_SHA" > "\$release_tree\/\.aureum-release-sha"/);
  assert.match(workflow, /RELEASE_MANIFEST_SHA256=\$manifest_sha/);
  assert.match(workflow, /test ! -e '\$release_dir'/);
  assert.match(workflow, /chmod -R a-w "\$release_tree"/);
});

test('pending migrations require rehearsal and an independent SHA-bound write-freeze acknowledgement', () => {
  const script = read('scripts/deploy-vps-release.sh');
  const workflow = read('.github/workflows/deploy-production.yml');
  assert.match(script, /expected="writes-paused:\$\{release_sha\}"/);
  const applyMode = script.indexOf('  apply)');
  const pending = script.indexOf('      3)', applyMode);
  const missingBaseline = script.indexOf('      4)', pending);
  const unknownStatus = script.indexOf('      *)', missingBaseline);
  const branch = script.slice(pending, missingBaseline);
  assert.ok(pending !== -1 && missingBaseline > pending && unknownStatus > missingBaseline);
  const rehearsal = branch.indexOf('backup_database "$image_name"');
  const ack = branch.indexOf('require_write_freeze_ack');
  const pause = branch.indexOf('stop_current_for_change');
  const finalBackup = branch.indexOf('backup_database', pause);
  const migration = branch.indexOf('run_gate --apply');
  assert.ok(rehearsal < ack && ack < pause && pause < finalBackup && finalBackup < migration);
  assert.match(script.slice(missingBaseline, unknownStatus), /no migration baseline.*stopped before changing the running container/i);
  assert.doesNotMatch(script.slice(missingBaseline, unknownStatus), /stop_current_for_change|run_gate --apply/);
  assert.match(workflow, /MAINTENANCE_ACKNOWLEDGEMENT: \$\{\{ vars\.AUREUM_MAINTENANCE_ACKNOWLEDGEMENT \}\}/);
  assert.match(workflow, /expected_ack="writes-paused:\$\{GITHUB_SHA\}"/);
  assert.doesNotMatch(workflow, /MAINTENANCE_ACKNOWLEDGEMENT:.*contains\(/);
});

test('Docker secrets use locked env files and the schema gate has a narrow allowlist', () => {
  const script = read('scripts/deploy-vps-release.sh');
  assert.match(script, /runtime_env_file="\$\(mktemp\)"/);
  assert.match(script, /gate_env_file="\$\(mktemp\)"/);
  assert.match(script, /chmod 600 "\$runtime_env_file" "\$gate_env_file"/);
  assert.match(script, /docker inspect -f '\{\{range \.Config\.Env\}\}\{\{println \.\}\}\{\{end\}\}' "\$container_name" \| sed '\$\{\/\^\$\/d;\}' > "\$runtime_env_file"/);
  assert.match(script, /--env-file "\$runtime_env_file"/);
  assert.match(script, /--env-file "\$gate_env_file"/);
  assert.doesNotMatch(script, /--env "\$env_value"/);
  assert.match(script, /DATABASE_URL=\?\*\|DATABASE_URL_UNPOOLED=\?\*/);
  assert.match(script, /AUREUM_SCHEMA_LOCK_TIMEOUT_MS=/);
  assert.doesNotMatch(script, /AUREUM_DATABASE_DRIVER=.*gate_env_file/);
  assert.match(script, /rollback_on_exit\(\)[\s\S]*cleanup_files/);
});

test('preflight and candidate parity fail before the live container changes', () => {
  const script = read('scripts/deploy-vps-release.sh');
  const preflight = script.indexOf("preflight_disk_space 'before the image build'");
  const build = script.indexOf('docker build ');
  const create = script.indexOf('docker create ');
  const parity = script.indexOf('assert_supported_container_config "$current_image_id"');
  const cutover = script.lastIndexOf('\nstop_current_for_change\n');
  assert.match(script, /docker info --format '\{\{\.DockerRootDir\}\}'/);
  assert.match(script, /df -Pk "\$docker_root"/);
  assert.ok(preflight < build && build < create && create < parity && parity < cutover);
  assert.match(script, /docker image inspect "\$current_image_id"/);
  assert.match(script, /org\.opencontainers\.image\.revision/);
  assert.match(script, /current_host_config="\$\(docker inspect -f '\{\{json \.HostConfig\}\}'/);
  assert.match(script, /test "\$current_host_config" = "\$candidate_host_config"/);
  assert.match(script, /current_host_config="\$\{current_host_config\/\\"OomKillDisable\\":null\/\\"OomKillDisable\\":false\}"/);
  for (const field of ['Entrypoint', 'Cmd', 'Healthcheck', 'Labels', 'StopSignal']) assert.match(script, new RegExp(`\\b${field}\\b`));
});

test('HostConfig parity accepts only empty DNS and enabled OOM defaults; other settings still fail closed', () => {
  const script = read('scripts/deploy-vps-release.sh');
  const start = script.indexOf('  # Docker daemon versions/API');
  const end = script.indexOf('  for field in Env Tty OpenStdin', start);
  assert.ok(start >= 0 && end > start);
  const parity = script.slice(start, end);
  if (process.platform === 'win32') {
    // Linux production CI runs the executable Bash fixture; Windows may not
    // have a usable Bash runtime. Still assert the exact normalization here.
    assert.ok(parity.includes('Unexpected live custom DNS setting.'));
    assert.ok(parity.includes('Unexpected candidate custom DNS setting.'));
    for (const name of ['current', 'candidate']) {
      assert.ok(parity.includes(name + '_host_config="${' + name + '_host_config/\\"Dns\\":null/\\"Dns\\":[]}"'));
    }
    return;
  }
  const { spawnSync } = require('node:child_process');
  const bash = 'bash';
  const fixture = [
    'set -eu',
    'container_name=live; candidate_name=candidate',
    'die() { exit 17; }',
    'docker() { case "$3:$4" in',
    '  "{{json .HostConfig.OomKillDisable}}:live") printf "%s\\n" "$fixture_live_oom" ;;',
    '  "{{json .HostConfig.OomKillDisable}}:candidate") printf "%s\\n" "$fixture_candidate_oom" ;;',
    '  "{{json .HostConfig.Dns}}:live") printf "%s\\n" "$fixture_live_dns" ;;',
    '  "{{json .HostConfig.Dns}}:candidate") printf "%s\\n" "$fixture_candidate_dns" ;;',
    '  *) exit 99 ;; esac; }',
    'check() {', parity, '}', 'check'
  ].join('\n');
  const defaults = { Dns: null, OomKillDisable: false, NetworkMode: 'host', Privileged: false };
  const oldDefaults = { ...defaults, Dns: [], OomKillDisable: null };
  const verify = (live, candidate, accepted) => {
    const result = spawnSync(bash, ['-c', fixture], { encoding: 'utf8', env: {
      ...process.env, current_host_config: JSON.stringify(live), candidate_host_config: JSON.stringify(candidate),
      fixture_live_oom: JSON.stringify(live.OomKillDisable), fixture_candidate_oom: JSON.stringify(candidate.OomKillDisable),
      fixture_live_dns: JSON.stringify(live.Dns), fixture_candidate_dns: JSON.stringify(candidate.Dns)
    } });
    assert.ifError(result.error);
    assert.equal(result.status, accepted ? 0 : 17, JSON.stringify({ live, candidate }));
  };
  verify(oldDefaults, defaults, true);
  verify(defaults, oldDefaults, true);
  verify(defaults, defaults, true);
  verify(oldDefaults, oldDefaults, true);
  const customDns = { ...defaults, Dns: ['1.1.1.1'] };
  verify(customDns, defaults, false);
  verify(defaults, customDns, false);
  verify(customDns, customDns, false);
  verify(defaults, { ...defaults, Dns: 'invalid' }, false);
  verify(defaults, { ...defaults, OomKillDisable: true }, false);
  verify({ ...defaults, OomKillDisable: true }, defaults, false);
  verify(defaults, { ...defaults, NetworkMode: 'bridge' }, false);
  verify(defaults, { ...defaults, Privileged: true }, false);
  verify(defaults, { ...defaults, DnsSearch: ['example.invalid'] }, false);
});

test('candidate preserves only the two reviewed production bind mounts', () => {
  const script = read('scripts/deploy-vps-release.sh');
  assert.match(script, /existing mounts differ from the reviewed two-path contract/i);
  assert.match(script, /HostConfig\.Binds/);
  for (const [source, target] of [
    ['/opt/aureum-sales-crm/android-releases', '/var/lib/aureum/releases/android'],
    ['/opt/aureum-sales-crm/data', '/data']
  ]) {
    assert.match(script, new RegExp(`Source":"${source}","Target":"${target}"`));
    assert.ok(script.includes(`--mount 'type=bind,source=${source},target=${target}'`));
  }
  assert.match(script, /test "\$current_host_config" = "\$candidate_host_config"/);
  const parity = script.indexOf('assert_supported_container_config "$current_image_id"');
  const preview = script.indexOf('AUREUM_PREFLIGHT_ONLY', parity);
  const migration = script.indexOf('run_gate() {', parity);
  assert.ok(parity < preview && preview < migration, 'preflight returns before migration or cutover');
});

test('candidate reproduces the validated empty command tail and rejects other overrides', () => {
  const script = read('scripts/deploy-vps-release.sh');
  assert.match(script, /test "\$\(image_config_value "\$current_image_id" Cmd\)" = '\["node","backend\/crm-api-server\.js"\]'/);
  assert.match(script, /\(\( count >= 2 && count <= 64 \)\)/);
  assert.match(script, /index \.Config\.Cmd 0/);
  assert.match(script, /index \.Config\.Cmd 1/);
  assert.match(script, /range \$index, \$value := \.Config\.Cmd/);
  assert.match(script, /test -z "\$non_empty_tail"/);
  assert.match(script, /current_cmd_count="\$\(docker inspect -f '\{\{len \.Config\.Cmd\}\}' "\$container_name"\)"/);
  assert.match(script, /for \(\(i=2; i<current_cmd_count; i\+\+\)\); do candidate_cmd\+=\(''\); done/);
  assert.match(script, /docker create "\$\{create_args\[@\]\}" "\$image_name" "\$\{candidate_cmd\[@\]\}"/);
  assert.match(script, /for field in Env Tty OpenStdin StdinOnce AttachStdin AttachStdout AttachStderr/);
});

test('rollback is armed immediately before stop and disarmed only after readiness', () => {
  const script = read('scripts/deploy-vps-release.sh');
  assert.match(script, /cutover_armed=1\n  trap rollback_on_exit EXIT\n  docker stop "\$container_name"/);
  assert.match(script, /if docker inspect "\$backup_name"[\s\S]*docker rename "\$backup_name" "\$container_name"/);
  assert.match(script, /if docker inspect "\$container_name"[\s\S]*docker start "\$container_name"/);
  const renameOld = script.lastIndexOf('docker rename "$container_name" "$backup_name"');
  const renameNew = script.lastIndexOf('docker rename "$candidate_name" "$container_name"');
  const start = script.lastIndexOf('docker start "$container_name"');
  const ready = script.lastIndexOf("test \"$healthy\" = 1");
  const disarm = script.lastIndexOf('cutover_armed=0');
  assert.ok(renameOld < renameNew && renameNew < start && start < ready && ready < disarm);
});

test('normal deploy refuses arbitrary occupied rollback slots; the completed-source exception is exact and deferred until cutover', () => {
  const script = read('scripts/deploy-vps-release.sh');
  const workflow = read('.github/workflows/deploy-production.yml');
  const stage = read('scripts/stage-source-maintenance-production.js');
  const candidate = read('scripts/source-candidate-production.js');
  const liveRunning = script.indexOf('Existing CRM container must be running before deployment.');
  const slotCheck = script.indexOf('if [[ "$source_backfill_mode" != apply ]]; then', liveRunning);
  const build = script.indexOf('docker build ');
  const ready = script.lastIndexOf('test "$healthy" = 1');
  const disarm = script.lastIndexOf('cutover_armed=0');
  const retained = script.lastIndexOf('Rollback container preserved:');
  assert.match(script, /require_free_rollback_slot\(\) \{[\s\S]*docker inspect "\$backup_name"[\s\S]*Previous container already exists/);
  assert.ok(liveRunning >= 0 && liveRunning < slotCheck && slotCheck < build);
  const check = script.indexOf('archive-completed-source-rollback.py" --check', slotCheck);
  const archive = script.indexOf('archive-completed-source-rollback.py" --archive', check);
  const gate = script.indexOf('run_gate --require-current || die');
  const preview = script.indexOf('AUREUM_PREFLIGHT_ONLY');
  const promoted = script.lastIndexOf('\nstop_current_for_change\n');
  assert.match(script.slice(slotCheck, build), /"\$source_backfill_mode" = off && "\$migration_mode" = require-current && "\$container_name" = aureum-sales-crm/);
  assert.match(script.slice(slotCheck, build), /--check "\$release_sha" "\$archive_source_live_id" "\$archive_source_previous_id" \|\| die/);
  assert.match(script.slice(slotCheck, build), /else\s+require_free_rollback_slot/);
  assert.ok(slotCheck < check && check < build && build < preview && preview < gate && gate < archive && archive < promoted);
  assert.match(script.slice(gate, promoted), /--archive "\$release_sha" "\$archive_source_live_id" "\$archive_source_previous_id" \|\| die/);
  assert.match(script.slice(archive, promoted), /if \[\[ "\$migration_mode" = require-current \]\]; then require_free_rollback_slot; fi/);
  assert.ok(ready < disarm && disarm < retained);
  assert.doesNotMatch(script, /docker rm(?: -f)? "\$backup_name"/);
  assert.doesNotMatch(workflow, /CLEAR_STALE_PREVIOUS|clear-stale-rollback/);
  const lock = script.indexOf('exec python3 "$lock_helper" --exec bash');
  const staging = script.indexOf('scripts/stage-source-maintenance-production.js');
  const coordinator = script.indexOf('scripts/source-maintenance-production.js', staging);
  assert.ok(lock >= 0 && lock < slotCheck && slotCheck < staging && staging < coordinator);
  assert.match(stage, /process\.env\.AUREUM_MAINTENANCE_LOCK_FD==='9'/);
  assert.match(stage, /lock\.dev===actual\.dev&&lock\.ino===actual\.ino/);
  assert.match(stage, /id!==app\.Id&&id!==pg\.Id&&prev\.Id===id&&prev\.Name==='\/'\+oldName&&prev\.State\?\.Running===false&&prev\.State\?\.Restarting===false&&prev\.State\?\.Paused===false&&prev\.State\?\.Pid===0&&prev\.HostConfig\?\.NetworkMode==='host'&&IMAGE\.test\(prev\.Image\)&&image\.Id===prev\.Image&&H40\.test\(revision\|\|''\)/);
  assert.match(stage, /binds\(prev\)===binds\(app\)/);
  assert.match(stage, /archive=oldName\+'\.archive-'\+id\.slice\(0,12\);need\(!named\(archive\)/);
  const intent = stage.indexOf("write(sessionDir+'/previous-archive-intent.json'");
  const rename = stage.indexOf("docker(['rename',id,archive])");
  const verifyArchive = stage.indexOf("named(archive)===id&&!named(oldName)&&after.Id===id&&after.Image===prev.Image&&after.State?.Running===false");
  const evidence = stage.indexOf("write(sessionDir+'/previous-archive-evidence.json'");
  assert.ok(intent >= 0 && intent < rename && rename < verifyArchive && verifyArchive < evidence);
  assert.match(stage.slice(intent, rename), /syncDir\(sessionDir\)/);
  assert.match(stage.slice(evidence), /syncDir\(sessionDir\)/);
  assert.doesNotMatch(stage, /docker\(\[\s*['"](?:rm|rmi)['"]/);
  assert.match(candidate, /previous && previous\.Id !== old\.Id/);
  assert.match(candidate, /this\.docker\(\['rename',old\.Id,NAMES\.previous\]\)/);
  assert.match(candidate, /old\.Name !== '\/'\+NAMES\.previous/);
  assert.match(candidate, /return \{finalId:final\.Id,previousId:old\.Id,ready:true\}/);
});

test('every pre-migration backup must publish exact paths and pass an isolated restore drill', () => {
  const script = read('scripts/deploy-vps-release.sh');
  const workflow = read('.github/workflows/deploy-production.yml');
  assert.match(script, /backup_result_file="\$\(mktemp\)"/);
  assert.match(script, /AUREUM_DB_BACKUP_RESULT_FILE="\$backup_result_file" bash "\$release_dir\/scripts\/backup-vps-postgres\.sh"/);
  assert.match(script, /\n      dump_path\)/);
  assert.match(script, /\n      manifest_path\)/);
  assert.match(script, /verify-vps-postgres-restore\.sh" "\$dump_path" "\$manifest_path"/);
  assert.match(script, /test -f "\$release_dir\/scripts\/verify-vps-postgres-restore\.sh"/);
  assert.match(script, /exact pre-migration backup failed its isolated restore or candidate migration rehearsal/i);
  const restore = script.indexOf('verify-vps-postgres-restore.sh" "$dump_path" "$manifest_path"');
  const firstApply = script.indexOf('run_gate --apply');
  assert.ok(restore !== -1 && firstApply !== -1 && restore < firstApply);
  const rehearsal = script.indexOf('backup_database "$image_name"');
  const pause = script.indexOf('stop_current_for_change', rehearsal);
  assert.ok(rehearsal !== -1 && pause > rehearsal, 'candidate migration rehearsal must precede the live write pause');
  assert.match(script, /A custom database backup command requires AUREUM_DB_RESTORE_VERIFY_COMMAND/);
  assert.match(script, /AUREUM_VERIFIED_BACKUP_PATH="\$dump_path"/);
  assert.match(script, /AUREUM_VERIFIED_BACKUP_MANIFEST_PATH="\$manifest_path"/);
  assert.match(workflow, /shellcheck scripts\/deploy-vps-release\.sh scripts\/backup-vps-postgres\.sh scripts\/verify-vps-postgres-restore\.sh/);
  const restoreScript = read('scripts/verify-vps-postgres-restore.sh');
  assert.match(restoreScript, /pg_isready --host 127\.0\.0\.1 --username "\$restore_user" --dbname "\$restore_db"/);
  assert.match(restoreScript, /pg_restore[\s\S]*?--host 127\.0\.0\.1/);
});

test('normal local verification cannot deliver queued outbox events', () => {
  const runbook = read('docs/production/DEPLOYMENT-RUNBOOK.md');
  const block = runbook.match(/## Local verification[\s\S]*?```powershell([\s\S]*?)```/)?.[1] || '';
  assert.doesNotMatch(block, /outbox:process/);
  assert.match(runbook, /explicitly isolated test database and a non-production test endpoint/);
});
