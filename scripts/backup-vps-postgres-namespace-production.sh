#!/usr/bin/env bash
# Production handoff draft. Invoke only under the locked source maintenance
# coordinator; hard-coded CRM target and supplied pinned Docker IDs are required.
set -Eeuo pipefail

container_name="${1:-${AUREUM_CONTAINER_NAME:-aureum-sales-crm}}"
approved_root_input="${AUREUM_DB_BACKUP_APPROVED_ROOT:-/root/aureum-crm-maintenance/backups}"
backup_root_input="${AUREUM_DB_BACKUP_DIR:-$approved_root_input}"
pgdump_image="${AUREUM_PGDUMP_IMAGE:-postgres:16-alpine}"
space_safety_percent="${AUREUM_DB_BACKUP_SAFETY_PERCENT:-150}"
space_reserve_bytes="${AUREUM_DB_BACKUP_RESERVE_BYTES:-536870912}"
result_file_input="${AUREUM_DB_BACKUP_RESULT_FILE:-}"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_name="aureum-crm-${timestamp}.dump"

die() {
  echo "backup-vps-postgres: $*" >&2
  exit 1
}

[[ "$EUID" == 0 && "${AUREUM_BACKUP_NAMESPACE_PRODUCTION_ACK:-}" = 'PRODUCTION_SOURCE_TAG_MAINTENANCE' ]] || die 'Authorized locked maintenance invocation required.'
[[ "$container_name" = 'aureum-sales-crm' ]] || die 'The CRM container name is fixed.'
[[ "$approved_root_input" = '/root/aureum-crm-maintenance/backups' && "$backup_root_input" = "$approved_root_input" ]] || die 'The backup path is fixed.'
[[ "$pgdump_image" = 'postgres:16-alpine' ]] || die 'The PostgreSQL image is fixed.'
[[ "${AUREUM_MAINTENANCE_SESSION:-}" =~ ^release-[1-9][0-9]{0,19}-[a-f0-9]{12}$ && "${AUREUM_EXPECTED_PG_ID:-}" =~ ^[a-f0-9]{64}$ && "${AUREUM_EXPECTED_APP_ID:-}" =~ ^[a-f0-9]{64}$ ]] || die 'Pinned container identities and session are required.'
[[ "$result_file_input" =~ ^/root/aureum-crm-maintenance/${AUREUM_MAINTENANCE_SESSION}/result\.(online|frozen)$ ]] || die 'The result file must be session-private.'
prod_pg_container='aureum-postgres'
[[ "$(docker inspect -f '{{.Id}}' "$prod_pg_container")" == "$AUREUM_EXPECTED_PG_ID" && "$(docker inspect -f '{{.Id}}' "$container_name")" == "$AUREUM_EXPECTED_APP_ID" ]] || die 'Container identity changed.'

reject_symlink_components() {
  local path_value="$1" current='/' component
  local -a components=()
  IFS='/' read -r -a components <<< "${path_value#/}"
  for component in "${components[@]}"; do
    [[ -n "$component" ]] || continue
    [[ "$component" != '.' && "$component" != '..' ]] || die "Unsafe path component in: ${path_value}"
    current="${current%/}/${component}"
    [[ ! -L "$current" ]] || die "Backup paths may not contain symlinks: ${current}"
  done
}

for command_name in docker readlink mktemp df awk sync sha256sum basename cat chmod mkdir mv rm python3; do
  command -v "$command_name" >/dev/null 2>&1 || die "Required command is not available: ${command_name}"
done

result_file=''
if [[ -n "$result_file_input" ]]; then
  [[ "$result_file_input" = /* ]] || die 'AUREUM_DB_BACKUP_RESULT_FILE must be an absolute caller-owned file.'
  [[ "$result_file_input" != *$'\n'* && "$result_file_input" != *$'\r'* && "$result_file_input" != *$'\t'* ]] || die 'The backup result-file path contains unsafe characters.'
  [[ ! -L "$result_file_input" && -f "$result_file_input" && -O "$result_file_input" && ! -s "$result_file_input" ]] || die 'The backup result file must be an empty, caller-owned, non-symlink regular file.'
  result_file="$(readlink -f -- "$result_file_input")"
  [[ -n "$result_file" ]] || die 'The backup result file could not be resolved.'
  chmod 600 -- "$result_file"
fi

[[ "$container_name" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || die 'The CRM container name is unsafe.'
[[ "$approved_root_input" = /* && "$backup_root_input" = /* ]] || die 'Backup paths must be absolute.'
[[ "$approved_root_input" != *$'\n'* && "$approved_root_input" != *$'\r'* && "$approved_root_input" != *$'\t'* && "$approved_root_input" != *','* ]] || die 'The approved backup root contains unsafe characters.'
[[ "$backup_root_input" != *$'\n'* && "$backup_root_input" != *$'\r'* && "$backup_root_input" != *$'\t'* && "$backup_root_input" != *','* ]] || die 'The backup directory contains unsafe characters.'
reject_symlink_components "$approved_root_input"
reject_symlink_components "$backup_root_input"

approved_root="$(readlink -m -- "$approved_root_input")"
backup_root="$(readlink -m -- "$backup_root_input")"
[[ "${approved_root#/}" == */* ]] || die 'The approved backup root is too broad.'
case "$approved_root" in
  /|/opt|/tmp|/var|/var/tmp|/home|/root|/usr|/etc|/srv) die 'The approved backup root is too broad.' ;;
esac
case "$backup_root" in
  "$approved_root"|"$approved_root"/*) ;;
  *) die "Backup directory must remain under the approved root: ${approved_root}" ;;
esac
[[ "$backup_root" != '/' ]] || die 'Refusing to use the filesystem root as a backup directory.'

umask 077
mkdir -p -- "$backup_root"
reject_symlink_components "$backup_root_input"
resolved_approved_root="$(readlink -f -- "$approved_root_input")"
resolved_backup_root="$(readlink -f -- "$backup_root_input")"
case "$resolved_backup_root" in
  "$resolved_approved_root"|"$resolved_approved_root"/*) ;;
  *) die 'The resolved backup directory escaped the approved root.' ;;
esac
backup_root="$resolved_backup_root"
chmod 700 -- "$backup_root"

[[ "$pgdump_image" =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]] || die 'The PostgreSQL client image reference is unsafe.'
case "$pgdump_image" in
  *:latest|*:latest@*) die 'Pin the PostgreSQL client to major version 16 or an approved image digest; latest is refused.' ;;
esac
[[ "$space_safety_percent" =~ ^[0-9]+$ && "${#space_safety_percent}" -le 4 ]] || die 'AUREUM_DB_BACKUP_SAFETY_PERCENT must be an integer from 100 to 1000.'
space_safety_percent=$((10#$space_safety_percent))
(( space_safety_percent >= 100 && space_safety_percent <= 1000 )) || die 'AUREUM_DB_BACKUP_SAFETY_PERCENT must be an integer from 100 to 1000.'
[[ "$space_reserve_bytes" =~ ^[0-9]+$ && "${#space_reserve_bytes}" -le 18 ]] || die 'AUREUM_DB_BACKUP_RESERVE_BYTES must be a non-negative integer no larger than 18 digits.'
space_reserve_bytes=$((10#$space_reserve_bytes))

backup_path="${backup_root}/${backup_name}"
partial_path="${backup_path}.partial"
manifest_path="${backup_path}.sha256"
manifest_partial="${manifest_path}.partial.$$"
env_file=''
partial_created=0
final_created=0
manifest_partial_created=0
manifest_created=0
backup_complete=0

cleanup() {
  local status=$?
  trap - EXIT
  [[ -z "$env_file" || ! -e "$env_file" ]] || rm -f -- "$env_file"
  [[ "$partial_created" = 0 || ! -e "$partial_path" ]] || rm -f -- "$partial_path"
  [[ "$manifest_partial_created" = 0 || ! -e "$manifest_partial" ]] || rm -f -- "$manifest_partial"
  if [[ "$backup_complete" != 1 ]]; then
    [[ "$manifest_created" = 0 || ! -e "$manifest_path" ]] || rm -f -- "$manifest_path"
    [[ "$final_created" = 0 || ! -e "$backup_path" ]] || rm -f -- "$backup_path"
  fi
  exit "$status"
}
trap cleanup EXIT

for output_path in "$backup_path" "$partial_path" "$manifest_path" "$manifest_partial"; do
  [[ ! -e "$output_path" && ! -L "$output_path" ]] || die "A backup output with this timestamp already exists: ${output_path}"
done

docker inspect "$container_name" >/dev/null 2>&1 || die "CRM container not found: ${container_name}"
[[ "$(docker inspect -f '{{.State.Running}}' "$prod_pg_container")" = true ]] || die 'Pinned PostgreSQL is not running.'
prod_pg_pid="$(docker inspect -f '{{.State.Pid}}' "$prod_pg_container")"
[[ "$prod_pg_pid" =~ ^[1-9][0-9]*$ && -e "/proc/${prod_pg_pid}/ns/net" ]] || die 'Pinned PostgreSQL network namespace is unavailable.'
prod_pg_ns="$(readlink "/proc/${prod_pg_pid}/ns/net")"
prod_host_ns="$(readlink /proc/1/ns/net)"
[[ "$prod_pg_ns" =~ ^net:\[[0-9]+\]$ && "$prod_pg_ns" != "$prod_host_ns" ]] || die 'Pinned PostgreSQL must use a separate network namespace.'

database_url=''
pooled_url=''
while IFS= read -r env_value; do
  case "$env_value" in
    DATABASE_URL_UNPOOLED=*) database_url="${env_value#DATABASE_URL_UNPOOLED=}" ;;
    DATABASE_URL=*) pooled_url="${env_value#DATABASE_URL=}" ;;
  esac
done < <(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container_name")
[[ -n "$database_url" ]] || database_url="$pooled_url"
[[ -n "$database_url" ]] || die 'The CRM container has no PostgreSQL connection string.'
[[ "$database_url" != *$'\n'* && "$database_url" != *$'\r'* ]] || die 'The PostgreSQL connection string contains invalid control characters.'
case "${database_url,,}" in
  *neon.tech*) die 'Refusing to back up Neon from the VPS release path.' ;;
esac

# The only accepted target is the explicitly named production database/user on
# namespace-local PostgreSQL. Parse privately, never put credentials in argv.
printf '%s' "$database_url" | python3 -c '
import sys
from urllib.parse import urlsplit, unquote, parse_qsl
try:
    u = urlsplit(sys.stdin.read())
    pairs = parse_qsl(u.query, keep_blank_values=True, strict_parsing=True)
    if (u.scheme not in ("postgres", "postgresql") or u.hostname not in ("127.0.0.1", "localhost")
        or u.port not in (None, 5432) or unquote(u.username or "") != "aureum_admin"
        or unquote(u.path) != "/aureum_crm" or u.fragment
        or len(pairs) != len(dict(pairs)) or any(k != "sslmode" or v != "disable" for k, v in pairs)):
        raise ValueError()
except (ValueError, UnicodeError):
    sys.exit(1)
' || die 'The connection must target only the pinned local CRM database.'

prod_network_args=(--network "container:${AUREUM_EXPECTED_PG_ID}")
verify_prod_namespace() {
  [[ "$(docker inspect -f '{{.Id}}' "$prod_pg_container")" == "$AUREUM_EXPECTED_PG_ID" && "$(docker inspect -f '{{.Id}}' "$container_name")" == "$AUREUM_EXPECTED_APP_ID" ]] || die 'Container identity changed.'
  local pid now_ns
  [[ "$(docker inspect -f '{{.State.Running}}' "$prod_pg_container")" = true ]] || die 'Pinned PostgreSQL stopped.'
  pid="$(docker inspect -f '{{.State.Pid}}' "$prod_pg_container")"
  [[ "$pid" = "$prod_pg_pid" ]] || die 'Pinned PostgreSQL process changed.'
  now_ns="$(readlink "/proc/${pid}/ns/net")"
  [[ "$now_ns" = "$prod_pg_ns" ]] || die 'Pinned PostgreSQL namespace changed.'
}

env_file="$(mktemp /tmp/aureum-crm-backup-env.XXXXXX)"
chmod 600 -- "$env_file"
printf 'DATABASE_URL=%s\nBACKUP_FILE=%s\n' "$database_url" "${backup_name}.partial" > "$env_file"
unset database_url pooled_url env_value

verify_prod_namespace
db_size_bytes="$(docker run --rm "${prod_network_args[@]}" \
  --env-file "$env_file" \
  "$pgdump_image" \
  sh -eu -c 'psql --dbname="$DATABASE_URL" --no-psqlrc --tuples-only --no-align --command="SELECT pg_database_size(current_database())"')"
db_size_bytes="${db_size_bytes//$'\r'/}"
db_size_bytes="${db_size_bytes//$'\n'/}"
[[ "$db_size_bytes" =~ ^[0-9]+$ ]] || die 'Could not determine the PostgreSQL database size for disk-space preflight.'
available_bytes="$(df -PB1 -- "$backup_root" | awk 'NR==2 { print $4 }')"
[[ "$available_bytes" =~ ^[0-9]+$ ]] || die 'Could not determine available backup disk space.'
required_bytes=$(( (db_size_bytes * space_safety_percent + 99) / 100 + space_reserve_bytes ))
(( available_bytes >= required_bytes )) || die "Insufficient backup space: need ${required_bytes} bytes, have ${available_bytes} bytes."

partial_created=1
verify_prod_namespace
docker run --rm "${prod_network_args[@]}" \
  --env-file "$env_file" \
  --mount "type=bind,source=${backup_root},destination=/backup" \
  "$pgdump_image" \
  sh -eu -c 'pg_dump --dbname="$DATABASE_URL" --format=custom --no-owner --no-acl --file="/backup/$BACKUP_FILE"; pg_restore --list "/backup/$BACKUP_FILE" >/dev/null'

[[ ! -L "$partial_path" && -f "$partial_path" && -s "$partial_path" ]] || die 'The PostgreSQL dump was not created as a non-empty regular file.'
chmod 600 -- "$partial_path"
sync -f -- "$partial_path"
mv -n -- "$partial_path" "$backup_path"
[[ ! -e "$partial_path" ]] || die 'The final backup path already exists; refusing to overwrite it.'
partial_created=0
final_created=1
[[ ! -L "$backup_path" && -f "$backup_path" && -s "$backup_path" ]] || die 'The finalized PostgreSQL dump is not a non-empty regular file.'
chmod 600 -- "$backup_path"
sync -f -- "$backup_path"

manifest_partial_created=1
(cd -- "$backup_root" && sha256sum -- "$backup_name" > "$(basename -- "$manifest_partial")")
[[ ! -L "$manifest_partial" && -f "$manifest_partial" && -s "$manifest_partial" ]] || die 'The checksum manifest was not created as a non-empty regular file.'
chmod 600 -- "$manifest_partial"
sync -f -- "$manifest_partial"
mv -n -- "$manifest_partial" "$manifest_path"
[[ ! -e "$manifest_partial" ]] || die 'The backup checksum manifest already exists; refusing to overwrite it.'
manifest_partial_created=0
manifest_created=1
[[ ! -L "$manifest_path" && -f "$manifest_path" && -s "$manifest_path" ]] || die 'The finalized checksum manifest is not a non-empty regular file.'
sync -f -- "$manifest_path"
sync -f -- "$backup_root"

if [[ -n "$result_file" ]]; then
  printf 'dump_path=%s\nmanifest_path=%s\n' "$backup_path" "$manifest_path" > "$result_file"
  chmod 600 -- "$result_file"
  sync -f -- "$result_file"
fi
backup_complete=1

cat -- "$manifest_path"
echo "PostgreSQL backup verified: ${backup_path}"
echo "SHA-256 manifest: ${manifest_path}"
