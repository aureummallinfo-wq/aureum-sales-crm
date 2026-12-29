#!/usr/bin/env bash
set -Eeuo pipefail

release_dir="${1:-}"
release_sha="${2:-}"
die() { echo "deploy-vps-release: $*" >&2; exit 1; }
[[ "$release_sha" =~ ^[0-9a-f]{40}$ ]] || die 'Release commit must be a full 40-character lowercase hexadecimal SHA.'
test -n "$release_dir" || die 'Release directory is required.'

# Cooperative host lock shared by all reviewed VPS deploy/recovery paths.
lock_helper="$release_dir/scripts/maintenance-deploy-lock.py"
if [[ "${AUREUM_MAINTENANCE_LOCK_FD:-}" != 9 ]]; then
  exec python3 "$lock_helper" --exec bash "$0" "$release_dir" "$release_sha"
fi
python3 "$lock_helper" --check || die 'Exclusive maintenance host lock is unavailable.'

container_name="${AUREUM_CONTAINER_NAME:-aureum-sales-crm}"
health_url="${AUREUM_HEALTH_URL:-http://127.0.0.1:4173/api/health/ready}"
image_name="${AUREUM_IMAGE_NAME:-aureum-sales-crm}:${release_sha}"
candidate_name="${container_name}.candidate-${release_sha:0:12}"
backup_name="${container_name}.previous"
migration_mode="${AUREUM_MIGRATION_MODE:-require-current}"
manifest_sha="${AUREUM_RELEASE_MANIFEST_SHA256:-}"
maintenance_ack="${AUREUM_MAINTENANCE_ACKNOWLEDGEMENT:-}"
source_backfill_mode="${AUREUM_SOURCE_BACKFILL_MODE:-off}"
source_release_sha="${AUREUM_SOURCE_BACKFILL_RELEASE_SHA:-}"
source_manifest_path="${AUREUM_SOURCE_BACKFILL_MANIFEST_PATH:-}"
source_manifest_sha="${AUREUM_SOURCE_BACKFILL_MANIFEST_SHA256:-}"
source_plan_digest="${AUREUM_SOURCE_BACKFILL_PLAN_SHA256:-}"
source_workspace="${AUREUM_SOURCE_BACKFILL_WORKSPACE_ID:-}"
source_run_id="${AUREUM_DEPLOYMENT_RUN_ID:-}"
host_node='/root/aureum-crm-tools/node'
minimum_free_kb="${AUREUM_MIN_FREE_KB:-5242880}"
runtime_env_file=''
gate_env_file=''
actual_manifest_file=''
backup_result_file=''
source_env_file=''
built_image_id=''
candidate_created=0
cutover_armed=0
current_stopped=0
source_change_attempted=0
archive_source_rollback=0
archive_source_live_id=''
archive_source_previous_id=''

for command_name in awk cat chmod cmp curl df docker find mktemp sha256sum sort xargs; do
  command -v "$command_name" >/dev/null 2>&1 || die "Required command is unavailable: ${command_name}"
done

remove_owned_candidate() {
  local candidate_image=''
  if (( candidate_created == 0 )) || ! docker inspect "$candidate_name" >/dev/null 2>&1; then return 0; fi
  candidate_image="$(docker inspect -f '{{.Image}}' "$candidate_name" 2>/dev/null || true)"
  if [[ -n "$built_image_id" && "$candidate_image" = "$built_image_id" ]]; then
    docker rm -f "$candidate_name" >/dev/null 2>&1 || true
  else
    echo "deploy-vps-release: refusing to remove unexpected container ${candidate_name}; manual review is required." >&2
  fi
}

cleanup_files() {
  local path=''
  for path in "$runtime_env_file" "$gate_env_file" "$actual_manifest_file" "$backup_result_file" "$source_env_file"; do [[ -z "$path" ]] || rm -f -- "$path"; done
}

cleanup_on_exit() {
  local status=$?
  trap - EXIT
  set +e
  remove_owned_candidate
  cleanup_files
  exit "$status"
}

rollback_release() {
  local active_image=''
  echo 'deploy-vps-release: deployment failed after the write freeze; restoring the previous container.' >&2
  if docker inspect "$backup_name" >/dev/null 2>&1; then
    if docker inspect "$container_name" >/dev/null 2>&1; then
      active_image="$(docker inspect -f '{{.Image}}' "$container_name" 2>/dev/null || true)"
      if [[ -n "$built_image_id" && "$active_image" = "$built_image_id" ]]; then
        docker rm -f "$container_name" >/dev/null 2>&1 || true
      else
        echo "deploy-vps-release: refusing to remove unexpected container ${container_name}; previous container remains ${backup_name}." >&2
        return 1
      fi
    fi
    if ! docker inspect "$container_name" >/dev/null 2>&1; then docker rename "$backup_name" "$container_name" >/dev/null 2>&1 || true; fi
  fi
  if docker inspect "$container_name" >/dev/null 2>&1; then docker start "$container_name" >/dev/null 2>&1 || true; fi
  remove_owned_candidate
}

rollback_on_exit() {
  local status=$?
  trap - EXIT
  set +e
  if (( cutover_armed == 1 )); then
    if (( source_change_attempted == 1 )); then
      # Migration 060 intentionally disables the old source-free API. Once a
      # schema/backfill write may have happened, restarting the previous app
      # is unsafe. Keep the CRM offline for an explicitly reviewed recovery.
      local live_image=''
      live_image="$(docker inspect -f '{{.Image}}' "$container_name" 2>/dev/null || true)"
      if [[ -n "$built_image_id" && "$live_image" = "$built_image_id" ]]; then
        if ! docker stop "$container_name" >/dev/null 2>&1; then
          echo 'deploy-vps-release: could not stop the candidate; immediate operator action is required.' >&2
        fi
      fi
      echo 'deploy-vps-release: source migration or backfill may have committed; automatic rollback was skipped. Verify CRM is stopped and recover manually.' >&2
    else
      rollback_release
    fi
  fi
  cleanup_files
  exit "$status"
}

trap cleanup_on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

validate_release_source() {
  local marker_path="${release_dir}/.aureum-release-sha"
  local manifest_path="${release_dir}/.aureum-release-manifest.sha256"
  local observed_manifest_sha='' special_path='' writable_path=''
  test -d "$release_dir" || die "Release directory does not exist: ${release_dir}"
  [[ "$manifest_sha" =~ ^[0-9a-f]{64}$ ]] || die 'AUREUM_RELEASE_MANIFEST_SHA256 must be the trusted 64-character SHA-256 produced by CI.'
  test -f "$marker_path" || die 'Release SHA marker is missing.'
  test -f "$manifest_path" || die 'Release content manifest is missing.'
  test "$(cat "$marker_path")" = "$release_sha" || die 'Release SHA marker does not match the requested commit.'
  special_path="$(find "$release_dir" ! -type d ! -type f -print -quit)"
  test -z "$special_path" || die 'Release tree contains a symlink or another unsupported non-regular path.'
  writable_path="$(find "$release_dir" -perm /0222 -print -quit)"
  test -z "$writable_path" || die 'Release tree is writable; CI releases must be immutable before deployment.'
  observed_manifest_sha="$(sha256sum "$manifest_path" | awk '{print $1}')"
  test "$observed_manifest_sha" = "$manifest_sha" || die 'Release manifest checksum does not match the trusted CI checksum.'
  actual_manifest_file="$(mktemp)"
  chmod 600 "$actual_manifest_file"
  (cd "$release_dir"; find . -type f ! -path './.aureum-release-manifest.sha256' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) > "$actual_manifest_file"
  cmp -s "$manifest_path" "$actual_manifest_file" || die 'Release tree differs from the immutable CI manifest (missing, changed, or extra file).'
  (cd "$release_dir"; sha256sum --check --strict .aureum-release-manifest.sha256 >/dev/null) || die 'At least one release file failed its SHA-256 check.'
}

preflight_disk_space() {
  local stage="$1" docker_root='' available_kb=''
  [[ "$minimum_free_kb" =~ ^[1-9][0-9]*$ ]] || die 'AUREUM_MIN_FREE_KB must be a positive integer.'
  docker_root="$(docker info --format '{{.DockerRootDir}}')"
  test -n "$docker_root" || die 'Docker root directory could not be determined.'
  available_kb="$(df -Pk "$docker_root" | awk 'END {print $4}')"
  [[ "$available_kb" =~ ^[0-9]+$ ]] || die "Could not determine Docker disk space ${stage}."
  (( available_kb >= minimum_free_kb )) || die "Insufficient Docker disk space ${stage}: ${available_kb} KiB available, ${minimum_free_kb} KiB required."
}

assert_reviewed_crm_command() {
  local name="$1" count='' first='' second='' non_empty_tail=''
  count="$(docker inspect -f '{{len .Config.Cmd}}' "$name")"
  [[ "$count" =~ ^[0-9]+$ ]] || die "Could not determine the command length for ${name}."
  (( count >= 2 && count <= 64 )) || die "Container ${name} has an unsupported command length."
  first="$(docker inspect -f '{{index .Config.Cmd 0}}' "$name")"
  second="$(docker inspect -f '{{index .Config.Cmd 1}}' "$name")"
  test "$first" = node && test "$second" = backend/crm-api-server.js || die "Container ${name} does not use the reviewed CRM command."
  non_empty_tail="$(docker inspect -f '{{range $index, $value := .Config.Cmd}}{{if ge $index 2}}{{printf "%s" $value}}{{end}}{{end}}' "$name")"
  test -z "$non_empty_tail" || die "Container ${name} has an unsupported non-empty command override."
}

normalized_runtime_env() {
  local name="$1"
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$name" \
    | awk -F= '$1 != "PATH" && $1 != "NODE_VERSION" && $1 != "YARN_VERSION" && NF >= 2' \
    | LC_ALL=C sort
}

require_free_rollback_slot() {
  ! docker inspect "$backup_name" >/dev/null 2>&1 || die "Previous container already exists: ${backup_name}; preserve it and stop for manual review."
}

image_config_value() { docker image inspect -f "{{json .Config.$2}}" "$1"; }
container_config_value() { docker inspect -f "{{json .Config.$2}}" "$1"; }

assert_image_defaults() {
  local name="$1" image_id="$2" field='' from_container='' from_image=''
  for field in Entrypoint Healthcheck Labels StopSignal User WorkingDir ExposedPorts Volumes Shell; do
    from_container="$(container_config_value "$name" "$field")"
    from_image="$(image_config_value "$image_id" "$field")"
    # The completed source-maintenance final container intentionally has three
    # provenance labels. Only the live app in a migration-free ordinary release
    # may differ this way; the locked verifier binds the exact image, revision,
    # labels and completed protected session. Candidate labels remain strict.
    if [[ "$field" = Labels && "$name" = "$container_name" && "$name" = aureum-sales-crm && "$migration_mode" = require-current && "$source_backfill_mode" = off && "$from_container" != "$from_image" ]]; then
      printf '%s\n%s\n' "$from_container" "$from_image" | python3 "$lock_helper" --check-source-labels "$name" "$image_id" || die 'Unverified completed source-maintenance labels on the running app.'
      continue
    fi
    test "$from_container" = "$from_image" || die "Unsupported runtime override in Config.${field}; deployment cannot reproduce it safely."
  done
}

assert_supported_container_config() {
  local current_image_id="$1" network_mode='' current_host_config='' candidate_host_config=''
  local field='' current_value='' candidate_value=''
  network_mode="$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container_name")"
  test "$network_mode" = host || die "Unsupported existing network mode: ${network_mode}"
  # The live CRM stores uploads and Android releases in these two host paths.
  # Require the exact Docker mount configuration before reproducing it below.
  local expected_mounts='[{"Type":"bind","Source":"/opt/aureum-sales-crm/android-releases","Target":"/var/lib/aureum/releases/android"},{"Type":"bind","Source":"/opt/aureum-sales-crm/data","Target":"/data"}]'
  test "$(docker inspect -f '{{json .HostConfig.Binds}}' "$container_name")" = null || die 'Unexpected legacy bind configuration; refusing to reinterpret mounts.'
  test "$(docker inspect -f '{{json .HostConfig.Mounts}}' "$container_name")" = "$expected_mounts" || die 'Existing mounts differ from the reviewed two-path contract.'
  assert_image_defaults "$container_name" "$current_image_id"
  assert_image_defaults "$candidate_name" "$built_image_id"
  current_host_config="$(docker inspect -f '{{json .HostConfig}}' "$container_name")"
  candidate_host_config="$(docker inspect -f '{{json .HostConfig}}' "$candidate_name")"
  # Docker daemon versions/API and CLI may represent the same enabled OOM
  # killer default as null or false in either old or candidate inspect. Never
  # accept true (disabling the killer); normalize only these two defaults.
  local old_oom='' new_oom=''
  old_oom="$(docker inspect -f '{{json .HostConfig.OomKillDisable}}' "$container_name")"
  new_oom="$(docker inspect -f '{{json .HostConfig.OomKillDisable}}' "$candidate_name")"
  [[ "$old_oom" = null || "$old_oom" = false ]] || die 'Unexpected live OOM-killer setting.'
  [[ "$new_oom" = null || "$new_oom" = false ]] || die 'Unexpected candidate OOM-killer setting.'
  current_host_config="${current_host_config/\"OomKillDisable\":null/\"OomKillDisable\":false}"
  candidate_host_config="${candidate_host_config/\"OomKillDisable\":null/\"OomKillDisable\":false}"
  # Docker can serialize the default (no custom DNS servers) as null or [].
  # Reject explicit DNS overrides; only normalize the two empty defaults.
  local old_dns='' new_dns=''
  old_dns="$(docker inspect -f '{{json .HostConfig.Dns}}' "$container_name")"
  new_dns="$(docker inspect -f '{{json .HostConfig.Dns}}' "$candidate_name")"
  [[ "$old_dns" = null || "$old_dns" = '[]' ]] || die 'Unexpected live custom DNS setting.'
  [[ "$new_dns" = null || "$new_dns" = '[]' ]] || die 'Unexpected candidate custom DNS setting.'
  current_host_config="${current_host_config/\"Dns\":null/\"Dns\":[]}"
  candidate_host_config="${candidate_host_config/\"Dns\":null/\"Dns\":[]}"
  test "$current_host_config" = "$candidate_host_config" || die 'Current HostConfig contains an unsupported security, resource, log, restart, mount, network, or runtime setting; candidate parity failed closed.'
  for field in Env Tty OpenStdin StdinOnce AttachStdin AttachStdout AttachStderr; do
    current_value="$(container_config_value "$container_name" "$field")"
    candidate_value="$(container_config_value "$candidate_name" "$field")"
    test "$current_value" = "$candidate_value" || die "Candidate does not reproduce supported runtime Config.${field}."
  done
}

write_runtime_env_files() {
  local env_line='' env_key='' have_database_url=0
  declare -A seen_env=()
  umask 077
  runtime_env_file="$(mktemp)"
  gate_env_file="$(mktemp)"
  chmod 600 "$runtime_env_file" "$gate_env_file"
  # Docker inspect adds a final blank line after the range template. Remove only
  # that serializer artifact; empty entries inside the list still fail below.
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container_name" | sed '${/^$/d;}' > "$runtime_env_file"
  while IFS= read -r env_line || [[ -n "$env_line" ]]; do
    [[ "$env_line" != *$'\r'* && "$env_line" != *$'\n'* && "$env_line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || die 'Current container has an environment entry that cannot be represented safely in a Docker env file.'
    env_key="${env_line%%=*}"
    [[ -z "${seen_env[$env_key]+present}" ]] || die "Current container has duplicate environment key ${env_key}; refusing ambiguous configuration."
    seen_env["$env_key"]=1
    case "$env_line" in
      DATABASE_URL=?*|DATABASE_URL_UNPOOLED=?*) have_database_url=1; printf '%s\n' "$env_line" >> "$gate_env_file" ;;
      AUREUM_SCHEMA_LOCK_TIMEOUT_MS=*) printf '%s\n' "$env_line" >> "$gate_env_file" ;;
    esac
  done < "$runtime_env_file"
  (( have_database_url == 1 )) || die 'Current container has no non-empty DATABASE_URL_UNPOOLED or DATABASE_URL for the schema gate.'
}

require_write_freeze_ack() {
  local expected="writes-paused:${release_sha}"
  test "$maintenance_ack" = "$expected" || die "Pending migrations require AUREUM_MAINTENANCE_ACKNOWLEDGEMENT=${expected}."
}

validate_source_backfill() {
  local uuid_re='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  case "$source_backfill_mode" in off) return 0 ;; apply) ;; *) die 'Unsupported source backfill mode.' ;; esac
  [[ "$migration_mode" = apply ]] || die 'Source backfill requires migration mode apply.'
  [[ "$source_release_sha" = "$release_sha" ]] || die 'Source backfill approval is not bound to this release.'
  [[ "$source_manifest_sha" =~ ^[0-9a-f]{64}$ && "$source_plan_digest" =~ ^[0-9a-f]{64}$ ]] || die 'Source manifest and reviewed plan hashes are required.'
  [[ "$source_workspace" =~ $uuid_re && "$source_run_id" =~ ^[1-9][0-9]{0,19}$ ]] || die 'Source workspace and GitHub Actions run ID are required.'
  [[ "$source_manifest_path" =~ ^/root/aureum-source-tag-backups/[a-zA-Z0-9._-]+\.json$ ]] || die 'Source manifest must be a protected file in the approved directory.'
  command -v stat >/dev/null 2>&1 || die 'stat is required for source manifest validation.'
  [[ ! -L "$source_manifest_path" && -f "$source_manifest_path" && -s "$source_manifest_path" ]] || die 'Source manifest must be a non-empty regular file.'
  [[ "$(stat -c '%u:%a' /root/aureum-source-tag-backups)" = '0:700' && "$(stat -c '%u:%a' "$source_manifest_path")" = '0:600' ]] || die 'Source manifest and directory must be root-owned and private.'
  [[ "$(sha256sum "$source_manifest_path" | awk '{print $1}')" = "$source_manifest_sha" ]] || die 'Source manifest checksum differs from the reviewed checksum.'
  # The VPS need not have a global Node installation. Only the reviewed private
  # official executable is used, after owner, mode, checksum and compatibility.
  local node_hash=''
  [[ ! -L /root/aureum-crm-tools && -d /root/aureum-crm-tools && "$(stat -c '%u:%a' /root/aureum-crm-tools)" = '0:700' ]] || die 'Private host Node directory is missing or unsafe.'
  [[ ! -L "$host_node" && -f "$host_node" && "$(stat -c '%u:%a:%h' "$host_node")" = '0:500:1' ]] || die 'Private host Node executable is missing or unsafe.'
  [[ ! -L "${host_node}.sha256" && -f "${host_node}.sha256" && "$(stat -c '%u:%a:%h' "${host_node}.sha256")" = '0:600:1' ]] || die 'Private host Node checksum file is missing or unsafe.'
  node_hash="$(cat "${host_node}.sha256")"
  [[ "$node_hash" = '6295488653f0d93b0a157841746fef7e72cc4328cfb60c4bbe0ca2668a836ffd' && "$(sha256sum "$host_node" | awk '{print $1}')" = "$node_hash" ]] || die 'Private host Node integrity check failed.'
  [[ "$(env -i PATH=/usr/bin:/bin HOME=/root "$host_node" --version)" = 'v20.20.2' ]] || die 'Private host Node 20 runtime cannot execute safely.'
  # Source coordinator itself establishes the real freeze. A string cannot prove it.
}

stop_current_for_change() {
  if (( current_stopped == 1 )); then return 0; fi
  cutover_armed=1
  trap rollback_on_exit EXIT
  docker stop "$container_name" >/dev/null
  current_stopped=1
}

validate_release_source
validate_source_backfill
docker info >/dev/null 2>&1 || die 'Docker daemon is not available to the deploy user.'
preflight_disk_space 'before the image build'
docker inspect "$container_name" >/dev/null 2>&1 || die "Existing container not found: ${container_name}"
test "$(docker inspect -f '{{.State.Running}}' "$container_name")" = true || die 'Existing CRM container must be running before deployment.'
! docker inspect "$candidate_name" >/dev/null 2>&1 || die "Candidate container already exists: ${candidate_name}"
# Normal deploys continue to refuse any occupied rollback slot except the
# proven stopped predecessor of the active completed source-tag maintenance.
# This early exception is read-only; preflight never renames a container.
# Source staging retains its independently reviewed archive path.
if [[ "$source_backfill_mode" != apply ]]; then
  if [[ "$source_backfill_mode" = off && "$migration_mode" = require-current && "$container_name" = aureum-sales-crm ]] && docker inspect "$backup_name" >/dev/null 2>&1; then
    archive_source_live_id="$(docker inspect -f '{{.Id}}' "$container_name")"
    archive_source_previous_id="$(docker inspect -f '{{.Id}}' "$backup_name")"
    python3 "$release_dir/scripts/archive-completed-source-rollback.py" --check "$release_sha" "$archive_source_live_id" "$archive_source_previous_id" || die 'Occupied rollback slot is not the verified completed-source predecessor; preserve it for manual review.'
    archive_source_rollback=1
  else
    require_free_rollback_slot
  fi
fi
current_image_id="$(docker inspect -f '{{.Image}}' "$container_name")"
docker image inspect "$current_image_id" >/dev/null 2>&1 || die 'Existing container image is unavailable for configuration verification.'
write_runtime_env_files

# Preserve the active container's exact count of inert empty command arguments
# while rejecting any different executable, script, non-empty tail, or an
# unbounded command vector.
test "$(image_config_value "$current_image_id" Cmd)" = '["node","backend/crm-api-server.js"]' || die 'Unexpected current image command.'
assert_reviewed_crm_command "$container_name"
current_cmd_count="$(docker inspect -f '{{len .Config.Cmd}}' "$container_name")"
candidate_cmd=(node backend/crm-api-server.js)
for ((i=2; i<current_cmd_count; i++)); do candidate_cmd+=(''); done

docker build --label "org.opencontainers.image.revision=${release_sha}" --tag "$image_name" "$release_dir"
built_image_id="$(docker image inspect -f '{{.Id}}' "$image_name")"
test -n "$built_image_id" || die 'Built image could not be inspected.'
test "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image_name")" = "$release_sha" || die 'Built image revision label does not match the requested release SHA.'
test "$(image_config_value "$built_image_id" Cmd)" = '["node","backend/crm-api-server.js"]' || die 'Unexpected candidate image command.'
preflight_disk_space 'after the image build'

restart_name="$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$container_name")"
restart_maximum="$(docker inspect -f '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$container_name")"
create_args=(--name "$candidate_name" --network host --env-file "$runtime_env_file")
create_args+=(--mount 'type=bind,source=/opt/aureum-sales-crm/android-releases,target=/var/lib/aureum/releases/android')
create_args+=(--mount 'type=bind,source=/opt/aureum-sales-crm/data,target=/data')
case "$restart_name" in
  ''|no) test "$restart_maximum" = 0 || die 'Unsupported retry count for restart policy no.' ;;
  always|unless-stopped) test "$restart_maximum" = 0 || die "Unsupported retry count for restart policy ${restart_name}."; create_args+=(--restart "$restart_name") ;;
  on-failure)
    [[ "$restart_maximum" =~ ^[0-9]+$ ]] || die 'Invalid on-failure restart retry count.'
    restart_spec='on-failure'; (( restart_maximum == 0 )) || restart_spec+=":${restart_maximum}"
    create_args+=(--restart "$restart_spec")
    ;;
  *) die "Unsupported restart policy: ${restart_name}" ;;
esac
docker create "${create_args[@]}" "$image_name" "${candidate_cmd[@]}" >/dev/null
candidate_created=1
assert_supported_container_config "$current_image_id"

if [[ "${AUREUM_PREFLIGHT_ONLY:-0}" = 1 ]]; then
  echo 'Candidate image and runtime configuration parity passed; live CRM was not changed.'
  exit 0
fi

if [[ "$source_backfill_mode" = apply ]]; then
  # The exact old-style candidate was created, compared and never started.
  # Remove only our owned parity probe before the coordinator creates its
  # separate private and final candidates. The original app has not stopped.
  remove_owned_candidate
  ! docker inspect "$candidate_name" >/dev/null 2>&1 || die 'Parity probe cleanup could not be verified.'
  candidate_created=0
  source_config="$("$host_node" "$release_dir/scripts/stage-source-maintenance-production.js" "$release_sha" "$built_image_id")" || die 'Source maintenance staging refused; no writes attempted.'
  [[ "$source_config" =~ ^/root/aureum-crm-maintenance/release-[1-9][0-9]{0,19}-[a-f0-9]{12}/coordinator\.json$ ]] || die 'Invalid protected maintenance configuration path.'
  # Coordinator alone owns recovery. Never arm this legacy rollback trap on
  # the source path, since old code may be incompatible after WRITE_INTENT.
  "$host_node" "$release_dir/scripts/source-maintenance-production.js" "$source_config" || die 'Source maintenance held or recovered; review durable journal before another release.'
  echo 'Source maintenance completed using verified namespace freeze.'
  exit 0
fi

run_gate() { docker run --rm --network host --env-file "$gate_env_file" "$image_name" node scripts/apply-schema-migrations.js "$@"; }
backup_database() {
  local rehearsal_image="${1:-}"
  local backup_command="${AUREUM_DB_BACKUP_COMMAND:-}"
  local restore_command="${AUREUM_DB_RESTORE_VERIFY_COMMAND:-}"
  local line='' key='' value='' dump_path='' manifest_path=''
  local dump_seen=0 manifest_seen=0
  backup_result_file="$(mktemp)"
  chmod 600 "$backup_result_file"
  if [[ -n "$rehearsal_image" && -n "$backup_command" ]]; then
    die 'A custom database backup cannot bypass the isolated candidate migration rehearsal.'
  fi
  if [[ -n "$backup_command" ]]; then
    test -n "$restore_command" || die 'A custom database backup command requires AUREUM_DB_RESTORE_VERIFY_COMMAND; migration is blocked without paired restore proof.'
    AUREUM_DB_BACKUP_RESULT_FILE="$backup_result_file" bash -c "$backup_command" || die 'Custom database backup failed; no migration was started.'
  else
    test -x "$release_dir/scripts/backup-vps-postgres.sh" || die 'Migrations are pending but the reviewed backup script is unavailable.'
    AUREUM_DB_BACKUP_RESULT_FILE="$backup_result_file" bash "$release_dir/scripts/backup-vps-postgres.sh" "$container_name" || die 'Database backup failed; no migration was started.'
  fi
  test -s "$backup_result_file" || die 'Database backup did not publish its exact dump and manifest paths.'
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" == *=* && "$line" != *$'\r'* && "$line" != *$'\n'* ]] || die 'Database backup returned an invalid result record.'
    key="${line%%=*}"
    value="${line#*=}"
    case "$key" in
      dump_path)
        (( dump_seen == 0 )) || die 'Database backup returned duplicate dump paths.'
        dump_path="$value"; dump_seen=1
        ;;
      manifest_path)
        (( manifest_seen == 0 )) || die 'Database backup returned duplicate manifest paths.'
        manifest_path="$value"; manifest_seen=1
        ;;
      *) die 'Database backup returned an unsupported result key.' ;;
    esac
  done < "$backup_result_file"
  (( dump_seen == 1 && manifest_seen == 1 )) || die 'Database backup result must contain one dump path and one manifest path.'
  [[ "$dump_path" = /* && "$manifest_path" = /* ]] || die 'Database backup result paths must be absolute.'
  [[ ! -L "$dump_path" && -f "$dump_path" && -s "$dump_path" ]] || die 'Database backup result does not identify a non-empty regular dump.'
  [[ ! -L "$manifest_path" && -f "$manifest_path" && -s "$manifest_path" ]] || die 'Database backup result does not identify a non-empty regular checksum manifest.'
  if [[ -n "$backup_command" ]]; then
    AUREUM_VERIFIED_BACKUP_PATH="$dump_path" \
      AUREUM_VERIFIED_BACKUP_MANIFEST_PATH="$manifest_path" \
      bash -c "$restore_command" || die 'Custom backup restore verification failed; no migration was started.'
  else
    test -f "$release_dir/scripts/verify-vps-postgres-restore.sh" || die 'The reviewed restore-drill script is unavailable.'
    bash "$release_dir/scripts/verify-vps-postgres-restore.sh" "$dump_path" "$manifest_path" "$rehearsal_image" || die 'The exact pre-migration backup failed its isolated restore or candidate migration rehearsal.'
  fi
  echo 'Exact pre-migration backup and isolated restore drill verified.'
}

gate_status=0
gate_output="$(run_gate --status)" || gate_status=$?
printf '%s\n' "$gate_output"
if [[ "$migration_mode" = apply && "$gate_status" = 3 ]]; then
  # A release containing pending source migrations must not skip the backfill.
  # Parse the gate's JSON inside the reviewed image, with no network access.
  source_pending="$(printf '%s' "$gate_output" | docker run --rm -i --network none --entrypoint node "$image_name" -e 'let s=""; process.stdin.setEncoding("utf8"); process.stdin.on("data",x=>s+=x); process.stdin.on("end",()=>{try { const p=JSON.parse(s).pending; if (!Array.isArray(p)) throw Error(); process.stdout.write(p.some(x=>x==="059_society_source_tags.sql" || x==="060_lead_bank_source_assignment.sql") ? "yes" : "no"); } catch { process.exitCode=1; }});')" || die 'Could not inspect pending source migrations.'
  if [[ "$source_pending" = yes && "$source_backfill_mode" != apply ]]; then
    die 'Pending society source migrations require the reviewed source backfill.'
  fi
fi
case "$migration_mode" in
  require-current)
    case "$gate_status" in
      0) echo 'Database schema is current; migration-free deployment may continue.' ;;
      3) die 'Database migrations are pending. Deployment stopped before changing the running container.' ;;
      4) die 'The database has no recorded migration baseline. Deployment stopped before changing the running container.' ;;
      *) die "Schema status check failed (exit ${gate_status})." ;;
    esac
    ;;
  apply)
    case "$gate_status" in
      0)
        if [[ "$source_backfill_mode" = apply ]]; then
          backup_database "$image_name"
          rm -f -- "$backup_result_file"
          backup_result_file=''
          # Source migration 060 is already present in this branch; the old
          # application may not be compatible even if a later backup fails.
          source_change_attempted=1
          stop_current_for_change
          backup_database
        else
          echo 'Database schema is current; no write freeze is needed for migration.'
        fi
        ;;
      3)
        # Rehearse the candidate against a fresh, consistent production dump
        # while the live container is still serving. A failure cannot cause
        # downtime or alter the production database.
        backup_database "$image_name"
        rm -f -- "$backup_result_file"
        backup_result_file=''
        require_write_freeze_ack
        stop_current_for_change
        backup_database
        if [[ "$source_backfill_mode" = apply ]]; then source_change_attempted=1; fi
        run_gate --apply || die 'Schema migration failed while writes were paused.'
        ;;
      4) die 'The database has no migration baseline. Deployment stopped before changing the running container.' ;;
      *) die "Schema status check failed (exit ${gate_status})." ;;
    esac
    ;;
  *) die "Unsupported AUREUM_MIGRATION_MODE: ${migration_mode}" ;;
esac
run_gate --require-current || die 'Schema verification failed; the candidate was not promoted.'

# Candidate parity, both read-only schema gates and all preflight checks passed.
# Rename only the exact verified stopped predecessor, by full ID, immediately
# before cutover; retain its image/container and private intent/evidence.
if (( archive_source_rollback == 1 )); then
  python3 "$release_dir/scripts/archive-completed-source-rollback.py" --archive "$release_sha" "$archive_source_live_id" "$archive_source_previous_id" || die 'Could not safely preserve completed-source predecessor; live CRM was not stopped.'
fi
if [[ "$migration_mode" = require-current ]]; then require_free_rollback_slot; fi
stop_current_for_change
docker rename "$container_name" "$backup_name"
docker rename "$candidate_name" "$container_name"
docker start "$container_name" >/dev/null
healthy=0
for _ in {1..30}; do
  if curl --fail --silent --show-error --max-time 3 "$health_url" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
test "$healthy" = 1 || die 'New container failed readiness.'

# Readiness is the only point at which rollback protection may be disarmed.
cutover_armed=0
trap cleanup_on_exit EXIT
candidate_created=0
echo "Rollback container preserved: ${backup_name}"
echo "CRM deployed: ${release_sha}"
