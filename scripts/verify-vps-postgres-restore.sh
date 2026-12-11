#!/usr/bin/env bash
set -Eeuo pipefail

dump_input="${1:-}"
manifest_input="${2:-}"
migration_image="${3:-}"
postgres_image="${AUREUM_RESTORE_DRILL_POSTGRES_IMAGE:-postgres:16-alpine}"
restore_user='aureum_restore_drill'
restore_db='aureum_restore_drill'

die() {
  echo "verify-vps-postgres-restore: $*" >&2
  exit 1
}

[[ -n "$dump_input" ]] || die 'Pass the explicit path to one custom-format PostgreSQL dump.'
[[ -n "$manifest_input" ]] || manifest_input="${dump_input}.sha256"
for command_name in awk basename date dirname docker od realpath sha256sum sleep tr wc; do
  command -v "$command_name" >/dev/null 2>&1 || die "Required command is not available: ${command_name}"
done
docker info >/dev/null 2>&1 || die 'The Docker daemon is not available.'

dump_path="$(realpath -e -- "$dump_input")" || die 'The dump path cannot be resolved.'
[[ -f "$dump_path" && -s "$dump_path" ]] || die 'The dump must be a non-empty regular file.'
manifest_path="$(realpath -e -- "$manifest_input")" || die 'The dump checksum manifest cannot be resolved.'
[[ -f "$manifest_path" && -s "$manifest_path" ]] || die 'The dump checksum manifest must be a non-empty regular file.'
dump_dir="$(dirname -- "$dump_path")"
dump_name="$(basename -- "$dump_path")"
manifest_dir="$(dirname -- "$manifest_path")"
manifest_name="$(basename -- "$manifest_path")"
manifest_line=''
expected_manifest_line=''
[[ "$dump_name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die 'The dump filename contains characters that cannot be bound safely to one checksum entry.'
[[ "$manifest_dir" == "$dump_dir" && "$manifest_name" == "${dump_name}.sha256" ]] || die 'The checksum manifest must be the adjacent <dump>.sha256 file.'
[[ "$(wc -l < "$manifest_path")" == 1 ]] || die 'The checksum manifest must contain exactly one entry.'
IFS= read -r manifest_line < "$manifest_path" || die 'The checksum manifest entry could not be read.'
expected_manifest_line="$(cd -- "$dump_dir" && sha256sum -- "$dump_name")"
[[ "$manifest_line" == "$expected_manifest_line" ]] || die 'The checksum manifest must contain the exact SHA-256 and filename of the supplied dump.'
(cd -- "$dump_dir" && sha256sum --check --strict "$manifest_name" >/dev/null) || die 'The dump does not match its SHA-256 manifest.'

random_suffix="$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
[[ "$random_suffix" =~ ^[a-f0-9]{8}$ ]] || die 'Could not generate a safe restore-drill identifier.'
run_id="$(date -u +%Y%m%dT%H%M%SZ)-$$-${random_suffix}"
resource_prefix="aureum-crm-restore-drill-${run_id}"
container_name="${resource_prefix}-pg"
network_name="${resource_prefix}-net"
restore_password="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
stage_env_file=''

safe_resource_name() {
  [[ "$1" =~ ^aureum-crm-restore-drill-[0-9]{8}T[0-9]{6}Z-[0-9]+-[a-f0-9]{8}-(pg|net)$ ]]
}

cleanup() {
  local status=$?
  set +e
  if [[ -n "$stage_env_file" && -f "$stage_env_file" && ! -L "$stage_env_file" ]]; then rm -f -- "$stage_env_file"; fi

  if safe_resource_name "$container_name" && docker inspect "$container_name" >/dev/null 2>&1; then
    local purpose container_run_id
    purpose="$(docker inspect -f '{{index .Config.Labels "com.aureum.purpose"}}' "$container_name" 2>/dev/null)"
    container_run_id="$(docker inspect -f '{{index .Config.Labels "com.aureum.run-id"}}' "$container_name" 2>/dev/null)"
    if [[ "$purpose" == 'restore-drill' && "$container_run_id" == "$run_id" ]]; then
      # The official PostgreSQL image declares PGDATA as an anonymous volume.
      # Remove that exact volume with the already label-verified container so a
      # disposable restore never leaves CRM data or PII behind on the host.
      docker rm -f -v "$container_name" >/dev/null 2>&1 || true
    fi
  fi

  if safe_resource_name "$network_name" && docker network inspect "$network_name" >/dev/null 2>&1; then
    local purpose network_run_id
    purpose="$(docker network inspect -f '{{index .Labels "com.aureum.purpose"}}' "$network_name" 2>/dev/null)"
    network_run_id="$(docker network inspect -f '{{index .Labels "com.aureum.run-id"}}' "$network_name" 2>/dev/null)"
    if [[ "$purpose" == 'restore-drill' && "$network_run_id" == "$run_id" ]]; then
      docker network rm "$network_name" >/dev/null 2>&1 || true
    fi
  fi

  exit "$status"
}

trap cleanup EXIT
trap 'exit 130' INT TERM

safe_resource_name "$container_name" || die 'Generated container name failed the restore-drill safety check.'
safe_resource_name "$network_name" || die 'Generated network name failed the restore-drill safety check.'

# Validate the archive without network access before creating any server.
docker run --rm --network none \
  --mount "type=bind,source=${dump_path},destination=/restore-source.dump,readonly" \
  "$postgres_image" \
  pg_restore --list /restore-source.dump >/dev/null \
  || die 'pg_restore could not read the custom-format dump.'

docker network create --internal \
  --label 'com.aureum.purpose=restore-drill' \
  --label "com.aureum.run-id=${run_id}" \
  "$network_name" >/dev/null

docker run -d \
  --name "$container_name" \
  --network "$network_name" \
  --label 'com.aureum.purpose=restore-drill' \
  --label "com.aureum.run-id=${run_id}" \
  --env "POSTGRES_USER=${restore_user}" \
  --env "POSTGRES_PASSWORD=${restore_password}" \
  --env "POSTGRES_DB=${restore_db}" \
  --mount "type=bind,source=${dump_path},destination=/restore-source.dump,readonly" \
  "$postgres_image" >/dev/null

ready=0
for _ in {1..30}; do
  # The official image first opens a temporary Unix-socket-only server while
  # initializing. Wait for the final TCP listener used by pg_restore below.
  if docker exec "$container_name" pg_isready --host 127.0.0.1 --username "$restore_user" --dbname "$restore_db" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[[ "$ready" == 1 ]] || die 'The disposable PostgreSQL container did not become ready.'

docker exec --env "PGPASSWORD=${restore_password}" "$container_name" \
  pg_restore \
  --host 127.0.0.1 \
  --username "$restore_user" \
  --dbname "$restore_db" \
  --no-owner \
  --no-acl \
  --exit-on-error \
  /restore-source.dump \
  || die 'The dump failed to restore into the disposable database.'

required_objects_sql="
WITH required(object_name) AS (
  VALUES
    ('crm.schema_migrations'),
    ('crm.workspaces'),
    ('crm.users'),
    ('crm.leads'),
    ('crm.customers'),
    ('crm.follow_ups')
)
SELECT object_name
FROM required
WHERE to_regclass(object_name) IS NULL
ORDER BY object_name;
"

missing_objects="$(docker exec --env "PGPASSWORD=${restore_password}" "$container_name" \
  psql --host 127.0.0.1 --username "$restore_user" --dbname "$restore_db" \
  --set ON_ERROR_STOP=1 --tuples-only --no-align --command "$required_objects_sql")"
[[ -z "$missing_objects" ]] || die "The restored database is missing required objects: $(echo "$missing_objects" | tr '\n' ' ')"

summary_sql="
SELECT 'schema_migrations', count(*) FROM crm.schema_migrations
UNION ALL SELECT 'workspaces', count(*) FROM crm.workspaces
UNION ALL SELECT 'users', count(*) FROM crm.users
UNION ALL SELECT 'leads', count(*) FROM crm.leads WHERE deleted_at IS NULL
UNION ALL SELECT 'customers', count(*) FROM crm.customers WHERE deleted_at IS NULL
UNION ALL SELECT 'follow_ups', count(*) FROM crm.follow_ups WHERE deleted_at IS NULL
ORDER BY 1;
"

summary="$(docker exec --env "PGPASSWORD=${restore_password}" "$container_name" \
  psql --host 127.0.0.1 --username "$restore_user" --dbname "$restore_db" \
  --set ON_ERROR_STOP=1 --tuples-only --no-align --field-separator='=' --command "$summary_sql")"

workspace_count="$(echo "$summary" | awk -F= '$1 == "workspaces" { print $2 }')"
migration_count="$(echo "$summary" | awk -F= '$1 == "schema_migrations" { print $2 }')"
[[ "$workspace_count" =~ ^[0-9]+$ && "$workspace_count" -ge 1 ]] || die 'The restored dump contains no CRM workspace.'
[[ "$migration_count" =~ ^[0-9]+$ && "$migration_count" -ge 1 ]] || die 'The restored dump contains no migration ledger entries.'

latest_migration="$(docker exec --env "PGPASSWORD=${restore_password}" "$container_name" \
  psql --host 127.0.0.1 --username "$restore_user" --dbname "$restore_db" \
  --set ON_ERROR_STOP=1 --tuples-only --no-align \
  --command 'SELECT name FROM crm.schema_migrations ORDER BY name DESC LIMIT 1;')"

if [[ -n "$migration_image" ]]; then
  [[ "$migration_image" =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]] || die 'The rehearsal image reference is unsafe.'
  docker image inspect "$migration_image" >/dev/null 2>&1 || die 'The exact candidate image is unavailable for migration rehearsal.'
  staging_url="postgresql://${restore_user}:${restore_password}@${container_name}:5432/${restore_db}"
  umask 077
  stage_env_file="$(mktemp)"
  chmod 600 "$stage_env_file"
  printf 'DATABASE_URL_UNPOOLED=%s\n' "$staging_url" > "$stage_env_file"
  docker run --rm --network "$network_name" \
    --env-file "$stage_env_file" \
    "$migration_image" node scripts/apply-schema-migrations.js --apply \
    || die 'Candidate migrations failed on the isolated production-data restore.'
  docker run --rm --network "$network_name" \
    --env-file "$stage_env_file" \
    "$migration_image" node scripts/apply-schema-migrations.js --require-current \
    || die 'Candidate schema checks failed after the isolated migration rehearsal.'
  summary_after="$(docker exec --env "PGPASSWORD=${restore_password}" "$container_name" \
    psql --host 127.0.0.1 --username "$restore_user" --dbname "$restore_db" \
    --set ON_ERROR_STOP=1 --tuples-only --no-align --field-separator='=' --command "$summary_sql")"
  [[ "$(echo "$summary" | awk -F= '$1 != "schema_migrations"')" == \
     "$(echo "$summary_after" | awk -F= '$1 != "schema_migrations"')" ]] \
    || die 'Business row counts changed during isolated migration rehearsal.'
  latest_after="$(docker exec --env "PGPASSWORD=${restore_password}" "$container_name" \
    psql --host 127.0.0.1 --username "$restore_user" --dbname "$restore_db" \
    --set ON_ERROR_STOP=1 --tuples-only --no-align \
    --command 'SELECT name FROM crm.schema_migrations ORDER BY name DESC LIMIT 1;')"
  echo "Isolated candidate migration rehearsal passed through ${latest_after}; business row counts preserved."
fi

sha256sum "$dump_path"
echo 'Restore-drill aggregate counts:'
echo "$summary"
echo "Latest recorded migration: ${latest_migration}"
echo 'PostgreSQL restore drill verified in an isolated disposable container.'
