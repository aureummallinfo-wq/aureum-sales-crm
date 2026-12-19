#!/usr/bin/env bash
set -Eeuo pipefail

release_dir="${1:-}"
release_sha="${2:-}"
die() { echo "deploy-vps-release: $*" >&2; exit 1; }
[[ "$release_sha" =~ ^[0-9a-f]{40}$ ]] || die 'Release commit must be a full 40-character lowercase hexadecimal SHA.'
test -n "$release_dir" || die 'Release directory is required.'

container_name="${AUREUM_CONTAINER_NAME:-aureum-sales-crm}"
health_url="${AUREUM_HEALTH_URL:-http://127.0.0.1:4173/api/health/ready}"
image_name="${AUREUM_IMAGE_NAME:-aureum-sales-crm}:${release_sha}"
candidate_name="${container_name}.candidate-${release_sha:0:12}"
backup_name="${container_name}.previous"
migration_mode="${AUREUM_MIGRATION_MODE:-require-current}"
manifest_sha="${AUREUM_RELEASE_MANIFEST_SHA256:-}"
maintenance_ack="${AUREUM_MAINTENANCE_ACKNOWLEDGEMENT:-}"
clear_stale_previous="${AUREUM_CLEAR_STALE_PREVIOUS:-0}"
minimum_free_kb="${AUREUM_MIN_FREE_KB:-5242880}"
runtime_env_file=''
gate_env_file=''
actual_manifest_file=''
backup_result_file=''
built_image_id=''
candidate_created=0
cutover_armed=0
current_stopped=0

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
  for path in "$runtime_env_file" "$gate_env_file" "$actual_manifest_file" "$backup_result_file"; do [[ -z "$path" ]] || rm -f -- "$path"; done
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
  if (( cutover_armed == 1 )); then rollback_release; fi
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

clear_stale_previous_container() {
  local current_network='' previous_network='' current_binds='' previous_binds=''
  local current_mounts='' previous_mounts=''
  local current_env='' previous_env='' active_image_id='' previous_image_id=''
  local active_image_cmd='' previous_image_cmd='' standard_cmd='["node","backend/crm-api-server.js"]'
  if ! docker inspect "$backup_name" >/dev/null 2>&1; then return 0; fi
  test "$clear_stale_previous" = 1 || die "Previous container already exists: ${backup_name}; review it before deploying."
  test "$(docker inspect -f '{{.Name}}' "$backup_name")" = "/${backup_name}" || die 'The stale rollback container name could not be verified.'
  test "$(docker inspect -f '{{.State.Running}}' "$backup_name")" = false || die 'The previous rollback container is running; refusing to remove it.'
  test "$(docker inspect -f '{{.State.Status}}' "$backup_name")" = exited || die 'The previous rollback container is not in the expected exited state; manual review is required.'
  test "$(docker inspect -f '{{.State.Running}}' "$container_name")" = true || die 'The active CRM container is not running; refusing to remove rollback protection.'
  curl --fail --silent --show-error --max-time 3 "$health_url" >/dev/null || die 'The active CRM failed readiness; refusing to remove rollback protection.'
  current_network="$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container_name")"
  previous_network="$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$backup_name")"
  current_binds="$(docker inspect -f '{{json .HostConfig.Binds}}' "$container_name")"
  previous_binds="$(docker inspect -f '{{json .HostConfig.Binds}}' "$backup_name")"
  current_mounts="$(docker inspect -f '{{json .HostConfig.Mounts}}' "$container_name")"
  previous_mounts="$(docker inspect -f '{{json .HostConfig.Mounts}}' "$backup_name")"
  current_env="$(normalized_runtime_env "$container_name")"
  previous_env="$(normalized_runtime_env "$backup_name")"
  active_image_id="$(docker inspect -f '{{.Image}}' "$container_name")"
  previous_image_id="$(docker inspect -f '{{.Image}}' "$backup_name")"
  docker image inspect "$active_image_id" >/dev/null 2>&1 || die 'The active CRM image is unavailable for stale rollback verification.'
  docker image inspect "$previous_image_id" >/dev/null 2>&1 || die 'The previous CRM image is unavailable for stale rollback verification.'
  active_image_cmd="$(docker image inspect -f '{{json .Config.Cmd}}' "$active_image_id")"
  previous_image_cmd="$(docker image inspect -f '{{json .Config.Cmd}}' "$previous_image_id")"
  test "$previous_network" = "$current_network" || die 'The previous rollback container network differs from the active CRM; manual review is required.'
  test "$previous_binds" = "$current_binds" || die 'The previous rollback container binds differ from the active CRM; manual review is required.'
  test "$previous_mounts" = "$current_mounts" || die 'The previous rollback container mounts differ from the active CRM; manual review is required.'
  test "$active_image_cmd" = "$standard_cmd" || die 'The active image command is not the reviewed CRM command.'
  test "$previous_image_cmd" = "$standard_cmd" || die 'The previous image command is not the reviewed CRM command.'
  assert_reviewed_crm_command "$container_name"
  assert_reviewed_crm_command "$backup_name"
  test "$previous_env" = "$current_env" || die 'The previous rollback container environment differs from the active CRM; manual review is required.'
  docker rm "$backup_name" >/dev/null || die 'The reviewed stale rollback container could not be removed.'
  ! docker inspect "$backup_name" >/dev/null 2>&1 || die 'The stale rollback container still exists after removal.'
  echo "Removed stopped stale rollback container ${backup_name} after active CRM readiness and runtime checks."
}

image_config_value() { docker image inspect -f "{{json .Config.$2}}" "$1"; }
container_config_value() { docker inspect -f "{{json .Config.$2}}" "$1"; }

assert_image_defaults() {
  local name="$1" image_id="$2" field='' from_container='' from_image=''
  for field in Entrypoint Healthcheck Labels StopSignal User WorkingDir ExposedPorts Volumes Shell; do
    from_container="$(container_config_value "$name" "$field")"
    from_image="$(image_config_value "$image_id" "$field")"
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
  # Docker records the old container's default as null and CLI-created
  # containers as false. Both leave the OOM killer enabled. Normalize only
  # this exact default representation before comparing every other setting.
  test "$(docker inspect -f '{{json .HostConfig.OomKillDisable}}' "$container_name")" = null || die 'Unexpected live OOM-killer setting.'
  test "$(docker inspect -f '{{json .HostConfig.OomKillDisable}}' "$candidate_name")" = false || die 'Unexpected candidate OOM-killer setting.'
  current_host_config="${current_host_config/\"OomKillDisable\":null/\"OomKillDisable\":false}"
  # Docker serializes an unset DNS configuration as [] or null, depending on
  # the container creation path. Both mean no explicit resolver. Reject every
  # other representation before normalizing only these no-resolver defaults.
  local dns_container='' dns_value=''
  for dns_container in "$container_name" "$candidate_name"; do
    dns_value="$(docker inspect -f '{{json .HostConfig.Dns}}' "$dns_container")"
    case "$dns_value" in
      null|'[]') ;;
      *) die "Container ${dns_container} has an explicit or unsupported DNS configuration; refusing to normalize it." ;;
    esac
  done
  current_host_config="$(printf '%s' "$current_host_config" | sed 's/\"Dns\":\[\]/\"Dns\":null/g')"
  candidate_host_config="$(printf '%s' "$candidate_host_config" | sed 's/\"Dns\":\[\]/\"Dns\":null/g')"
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

stop_current_for_change() {
  if (( current_stopped == 1 )); then return 0; fi
  cutover_armed=1
  trap rollback_on_exit EXIT
  docker stop "$container_name" >/dev/null
  current_stopped=1
}

validate_release_source
docker info >/dev/null 2>&1 || die 'Docker daemon is not available to the deploy user.'
case "$clear_stale_previous" in 0|1) ;; *) die 'AUREUM_CLEAR_STALE_PREVIOUS must be 0 or 1.' ;; esac
preflight_disk_space 'before the image build'
docker inspect "$container_name" >/dev/null 2>&1 || die "Existing container not found: ${container_name}"
test "$(docker inspect -f '{{.State.Running}}' "$container_name")" = true || die 'Existing CRM container must be running before deployment.'
! docker inspect "$candidate_name" >/dev/null 2>&1 || die "Candidate container already exists: ${candidate_name}"
clear_stale_previous_container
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
run_gate --status || gate_status=$?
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
      0) echo 'Database schema is current; no write freeze is needed for migration.' ;;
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
        run_gate --apply || die 'Schema migration failed while writes were paused.'
        ;;
      4)
        test -n "${AUREUM_SCHEMA_BASELINE_THROUGH:-}" || die 'The database has no migration baseline. Set AUREUM_SCHEMA_BASELINE_THROUGH only after confirming the existing schema.'
        require_write_freeze_ack
        stop_current_for_change
        backup_database
        run_gate "--baseline-through=${AUREUM_SCHEMA_BASELINE_THROUGH}" || die 'The existing schema did not pass baseline verification.'
        run_gate --apply || die 'Schema migration failed while writes were paused.'
        ;;
      *) die "Schema status check failed (exit ${gate_status})." ;;
    esac
    ;;
  *) die "Unsupported AUREUM_MIGRATION_MODE: ${migration_mode}" ;;
esac
run_gate --require-current || die 'Schema verification failed; the candidate was not promoted.'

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
docker rm "$backup_name" >/dev/null 2>&1 || echo "deploy-vps-release: warning: healthy release is active, but ${backup_name} could not be removed." >&2
echo "CRM deployed: ${release_sha}"
