#!/usr/bin/env bash
# Disposable Linux/Docker integration test only. Never target a live CRM.
set -Eeuo pipefail

root='/tmp/aureum-source-freeze-qa'
db='aureum-source-freeze-qa-pg'
app='aureum-source-freeze-qa-app2'
restore='aureum-source-freeze-qa-restore'
repo_dir="$(cd -- "$(dirname -- "$0")/.." && pwd -P)"
backup_script="$repo_dir/scripts/backup-vps-postgres-namespace-qa.sh"
created_db=0
created_app=0
created_restore=0
created_root=0
cleanup() {
  local status=$?
  trap - EXIT
  (( created_app == 0 )) || docker rm -f "$app" >/dev/null 2>&1 || true
  (( created_restore == 0 )) || docker rm -f "$restore" >/dev/null 2>&1 || true
  (( created_db == 0 )) || docker rm -f "$db" >/dev/null 2>&1 || true
  if (( created_root == 1 )) && [[ "$root" = '/tmp/aureum-source-freeze-qa' && ! -L "$root" ]]; then
    rm -rf -- "$root"
  fi
  exit "$status"
}
trap cleanup EXIT
for c in "$db" "$app" "$restore"; do
  ! docker inspect "$c" >/dev/null 2>&1 || { echo 'A QA container name already exists.' >&2; exit 1; }
done
[[ ! -e "$root" && ! -L "$root" ]] || { echo 'The QA directory already exists.' >&2; exit 1; }
mkdir -m 700 "$root"
created_root=1
docker run -d --name "$db" -e POSTGRES_USER=qa_admin -e POSTGRES_PASSWORD=synthetic-only \
  -e POSTGRES_DB=source_freeze_qa postgres:16-alpine >/dev/null
created_db=1
for i in {1..60}; do
  if docker exec "$db" psql -Atq -U qa_admin -d source_freeze_qa -c 'SELECT 1' >/dev/null 2>&1; then break; fi
  [[ "$i" -lt 60 ]] || { echo 'QA PostgreSQL did not start.' >&2; exit 1; }
  sleep 1
done
docker exec "$db" psql -v ON_ERROR_STOP=1 -U qa_admin -d source_freeze_qa -c \
  'CREATE TABLE sample (id integer PRIMARY KEY); INSERT INTO sample VALUES (1),(2),(3)' >/dev/null
docker create --name "$app" --network none \
  -e 'DATABASE_URL=postgresql://qa_admin:synthetic-only@127.0.0.1:5432/source_freeze_qa?host=external.invalid' \
  postgres:16-alpine >/dev/null
created_app=1

if bash "$backup_script" "$app" >/dev/null 2>&1; then echo 'Missing opt-in was accepted.' >&2; exit 1; fi
if AUREUM_BACKUP_NAMESPACE_QA_ACK=DISPOSABLE_QA_ONLY bash "$backup_script" production >/dev/null 2>&1; then
  echo 'A non-QA app name was accepted.' >&2; exit 1
fi
if AUREUM_BACKUP_NAMESPACE_QA_ACK=DISPOSABLE_QA_ONLY AUREUM_DB_BACKUP_DIR=/tmp/not-qa \
  bash "$backup_script" "$app" >/dev/null 2>&1; then echo 'A non-QA path was accepted.' >&2; exit 1; fi
if AUREUM_BACKUP_NAMESPACE_QA_ACK=DISPOSABLE_QA_ONLY bash "$backup_script" "$app" >/dev/null 2>&1; then
  echo 'An unsafe connection override was accepted.' >&2; exit 1
fi
docker rm "$app" >/dev/null
created_app=0
docker create --name "$app" --network none \
  -e 'DATABASE_URL=postgresql://qa_admin:synthetic-only@127.0.0.1:5432/source_freeze_qa?sslmode=disable' \
  postgres:16-alpine >/dev/null
created_app=1

# Freeze non-loopback clients in the disposable cluster using the same pure
# HBA renderer used by the separate controller. This is not a test of the
# controller lifecycle or its recovery guarantees.
docker exec "$db" cat /var/lib/postgresql/data/pg_hba.conf > "$root/original.hba"
python3 - "$repo_dir" "$root/original.hba" "$root/frozen.hba" <<'PY'
import sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]) / 'scripts'))
from hba_freeze_controller import render_freeze
Path(sys.argv[3]).write_bytes(render_freeze(Path(sys.argv[2]).read_bytes(), 'source_freeze_qa', 'qa_backup_test', 'cluster'))
PY
docker exec -i "$db" sh -c 'cat > /var/lib/postgresql/data/pg_hba.conf' < "$root/frozen.hba"
docker exec "$db" psql -Atq -U qa_admin -d source_freeze_qa -c 'SELECT pg_reload_conf()' | grep -q '^t$'
qa_ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$db")"
[[ -n "$qa_ip" ]]
set +e
for i in {1..10}; do
  denied="$(docker run --rm --network bridge -e PGPASSWORD=synthetic-only postgres:16-alpine \
    psql -h "$qa_ip" -U qa_admin -d source_freeze_qa -c 'SELECT 1' 2>&1)"
  denied_status=$?
  if [[ "$denied_status" -ne 0 && "$denied" = *'pg_hba.conf rejects connection'* ]]; then break; fi
  sleep 1
done
set -e
[[ "$denied_status" -ne 0 && "$denied" = *'pg_hba.conf rejects connection'* ]] || {
  echo 'The synthetic external client was not rejected by HBA.' >&2; exit 1;
}

result_file="$(mktemp "$root/result.XXXXXX")"
AUREUM_BACKUP_NAMESPACE_QA_ACK=DISPOSABLE_QA_ONLY AUREUM_DB_BACKUP_RESULT_FILE="$result_file" \
  bash "$backup_script" "$app"
dump_path="$(awk -F= '$1 == "dump_path" {print $2}' "$result_file")"
manifest_path="$(awk -F= '$1 == "manifest_path" {print $2}' "$result_file")"
[[ "$dump_path" = "$root"/backups/*.dump && "$manifest_path" = "$dump_path.sha256" ]]
( cd "$root/backups" && sha256sum -c "$(basename "$manifest_path")" )

docker run -d --name "$restore" -e POSTGRES_USER=qa_admin -e POSTGRES_PASSWORD=synthetic-only \
  -e POSTGRES_DB=source_freeze_qa postgres:16-alpine >/dev/null
created_restore=1
for i in {1..60}; do
  if docker exec "$restore" psql -Atq -U qa_admin -d source_freeze_qa -c 'SELECT 1' >/dev/null 2>&1; then break; fi
  [[ "$i" -lt 60 ]] || { echo 'QA restore PostgreSQL did not start.' >&2; exit 1; }
  sleep 1
done
docker exec -i "$restore" pg_restore --no-owner --no-acl -U qa_admin -d source_freeze_qa < "$dump_path"
[[ "$(docker exec "$restore" psql -Atq -U qa_admin -d source_freeze_qa -c 'SELECT count(*) FROM sample')" = 3 ]]
docker exec -i "$db" sh -c 'cat > /var/lib/postgresql/data/pg_hba.conf' < "$root/original.hba"
docker exec "$db" psql -Atq -U qa_admin -d source_freeze_qa -c 'SELECT pg_reload_conf()' | grep -q '^t$'
docker exec "$db" cat /var/lib/postgresql/data/pg_hba.conf | cmp -s - "$root/original.hba"
for i in {1..10}; do
  if docker run --rm --network bridge -e PGPASSWORD=synthetic-only postgres:16-alpine \
    psql -h "$qa_ip" -U qa_admin -d source_freeze_qa -c 'SELECT 1' >/dev/null 2>&1; then break; fi
  [[ "$i" -lt 10 ]] || { echo 'Synthetic client failed to reconnect.' >&2; exit 1; }
  sleep 1
done
echo 'Disposable namespace backup and checksum restore test passed.'
