const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../../..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('pull requests to main run verification but cannot enter the production deploy job', () => {
  const workflow = read('.github/workflows/deploy-production.yml');
  assert.match(workflow, /pull_request:\s*\n\s+branches: \[main\]/);
  assert.match(workflow, /deploy:\s*\n[\s\S]*?if: \$\{\{ github\.event_name == 'push' && contains\(github\.event\.head_commit\.message, '\[deploy-vps\]'\) \}\}/);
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

test('pending migrations require an independent SHA-bound write-freeze acknowledgement', () => {
  const script = read('scripts/deploy-vps-release.sh');
  const workflow = read('.github/workflows/deploy-production.yml');
  assert.match(script, /expected="writes-paused:\$\{release_sha\}"/);
  const applyMode = script.indexOf('  apply)');
  for (const status of ['3', '4']) {
    const branch = script.indexOf(`      ${status})`, applyMode);
    const arm = script.indexOf('require_write_freeze_ack', branch);
    assert.notEqual(branch, -1, `status ${status} branch must exist`);
    assert.notEqual(arm, -1, `status ${status} must require acknowledgement`);
    const backup = script.indexOf('backup_database', arm);
    const apply = script.indexOf('run_gate --apply', arm);
    assert.ok(arm < backup && arm < apply);
  }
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
  assert.match(script, /for dns_container in "\$container_name" "\$candidate_name"; do/);
  assert.match(script, /case "\$dns_value" in[\s\S]*?null\|'\[\]'/);
  assert.match(script, /explicit or unsupported DNS configuration/);
  assert.match(script, /current_host_config=.*Dns/);
  assert.match(script, /candidate_host_config=.*Dns/);
  for (const field of ['Entrypoint', 'Cmd', 'Healthcheck', 'Labels', 'StopSignal']) assert.match(script, new RegExp(`\\b${field}\\b`));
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

test('stale rollback cleanup is explicit, stopped-only, and guarded by active readiness and runtime parity', () => {
  const script = read('scripts/deploy-vps-release.sh');
  const workflow = read('.github/workflows/deploy-production.yml');
  assert.match(script, /clear_stale_previous="\$\{AUREUM_CLEAR_STALE_PREVIOUS:-0\}"/);
  assert.match(script, /case "\$clear_stale_previous" in 0\|1\)/);
  assert.match(script, /test "\$clear_stale_previous" = 1 \|\| die "Previous container already exists/);
  assert.match(script, /State\.Running\}\}' "\$backup_name"\)" = false/);
  assert.match(script, /State\.Status\}\}' "\$backup_name"\)" = exited/);
  assert.match(script, /State\.Running\}\}' "\$container_name"\)" = true/);
  const cleanup = script.indexOf('clear_stale_previous_container()');
  const activeReady = script.indexOf('curl --fail --silent --show-error --max-time 3 "$health_url"', cleanup);
  const networkParity = script.indexOf('test "$previous_network" = "$current_network"', cleanup);
  const bindParity = script.indexOf('test "$previous_binds" = "$current_binds"', cleanup);
  const mountParity = script.indexOf('test "$previous_mounts" = "$current_mounts"', cleanup);
  const activeImageCommand = script.indexOf('test "$active_image_cmd" = "$standard_cmd"', cleanup);
  const previousImageCommand = script.indexOf('test "$previous_image_cmd" = "$standard_cmd"', cleanup);
  const activeCommand = script.indexOf('assert_reviewed_crm_command "$container_name"', cleanup);
  const previousCommand = script.indexOf('assert_reviewed_crm_command "$backup_name"', cleanup);
  const environmentParity = script.indexOf('test "$previous_env" = "$current_env"', cleanup);
  const remove = script.indexOf('docker rm "$backup_name"', cleanup);
  const build = script.indexOf('docker build ');
  assert.ok(cleanup < activeReady && activeReady < networkParity && networkParity < bindParity && bindParity < mountParity && mountParity < activeImageCommand && activeImageCommand < previousImageCommand && previousImageCommand < activeCommand && activeCommand < previousCommand && previousCommand < environmentParity && environmentParity < remove && remove < build);
  assert.match(script.slice(cleanup, remove), /normalized_runtime_env "\$container_name"/);
  assert.match(script.slice(cleanup, remove), /normalized_runtime_env "\$backup_name"/);
  assert.match(script, /\$1 != "PATH" && \$1 != "NODE_VERSION" && \$1 != "YARN_VERSION"/);
  const liveRunning = script.indexOf("Existing CRM container must be running before deployment.");
  const cleanupCall = script.indexOf('\nclear_stale_previous_container\n', liveRunning);
  assert.ok(liveRunning < cleanupCall && cleanupCall < build);
  assert.doesNotMatch(script.slice(cleanup, build), /docker rm -f "\$backup_name"/);
  assert.match(workflow, /CLEAR_STALE_PREVIOUS: \$\{\{ contains\(github\.event\.head_commit\.message, '\[clear-stale-rollback\]'\) && '1' \|\| '0' \}\}/);
  assert.match(workflow, /AUREUM_CLEAR_STALE_PREVIOUS='\$CLEAR_STALE_PREVIOUS'/);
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
