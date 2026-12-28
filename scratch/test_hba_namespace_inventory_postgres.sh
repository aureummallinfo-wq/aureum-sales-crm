#!/usr/bin/env bash
# Disposable integration test only. Creates its own PostgreSQL and app probe;
# it never connects to or modifies the existing CRM or PostgreSQL containers.
set -Eeuo pipefail
[[ "${EUID}" == 0 ]] || { echo 'Run the disposable test as root.' >&2; exit 1; }
command -v docker >/dev/null
command -v python3 >/dev/null
[[ $# == 2 && -f "$1" && -n "$2" ]] || { echo 'Usage: test_hba_freeze_postgres.sh CONTROLLER_PY EXISTING_NODE_PG_IMAGE' >&2; exit 1; }
controller="$(realpath -e -- "$1")"
app_image="$2"
inventory="$(realpath -e scratch/maintenance-netns-inventory.py)"
docker image inspect "$app_image" >/dev/null
docker image inspect postgres:16-alpine >/dev/null
work="$(mktemp -d /tmp/aureum-hba-disposable-XXXXXXXX)"
suffix="$(basename "$work" | tr '[:upper:]' '[:lower:]')"
pg="${suffix}-postgres"
app="${suffix}-app"
candidate="${suffix}-candidate"
data="$work/data"
state="$work/state"
baseline="$work/original-hba"
mkdir -m 0700 "$data" "$state"
cleanup() {
  set +e
  local cleanup_ok=1
  if [[ "$candidate" =~ ^aureum-hba-disposable-[a-z0-9]+-candidate$ ]] &&
     [[ "$(docker inspect -f '{{index .Config.Labels "com.aureum.test-id"}}' "$candidate" 2>/dev/null)" == "$suffix" ]]; then
    docker rm -f "$candidate" >/dev/null 2>&1 || cleanup_ok=0
  elif docker inspect "$candidate" >/dev/null 2>&1; then
    cleanup_ok=0
  fi
  if [[ "$app" =~ ^aureum-hba-disposable-[a-z0-9]+-app$ ]] &&
     [[ "$(docker inspect -f '{{index .Config.Labels "com.aureum.test-id"}}' "$app" 2>/dev/null)" == "$suffix" ]]; then
    docker rm -f "$app" >/dev/null 2>&1 || cleanup_ok=0
  elif docker inspect "$app" >/dev/null 2>&1; then
    cleanup_ok=0
  fi
  if [[ "$pg" =~ ^aureum-hba-disposable-[a-z0-9]+-postgres$ ]] &&
     [[ "$(docker inspect -f '{{index .Config.Labels "com.aureum.test-id"}}' "$pg" 2>/dev/null)" == "$suffix" ]]; then
    docker rm -f -v "$pg" >/dev/null 2>&1 || cleanup_ok=0
  elif docker inspect "$pg" >/dev/null 2>&1; then
    cleanup_ok=0
  fi
  # Verify the exact mktemp-created directory before removing only test data.
  if [[ "$cleanup_ok" == 1 && "$work" =~ ^/tmp/aureum-hba-disposable-[A-Za-z0-9]+$ && "$(realpath -e -- "$work" 2>/dev/null)" == "$work" ]]; then
    rm -rf -- "$work"
  else
    echo 'Disposable test resources need manual cleanup; their directory was preserved.' >&2
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker run -d --name "$pg" -p '127.0.0.1:5432:5432' \
  --label "com.aureum.test-id=${suffix}" \
  -e POSTGRES_USER=qa_admin -e POSTGRES_PASSWORD=disposable-only-password \
  -e POSTGRES_DB=qa_crm -e 'POSTGRES_INITDB_ARGS=--auth-local=trust --auth-host=scram-sha-256' \
  --mount "type=bind,source=${data},target=/var/lib/postgresql/data" postgres:16-alpine >/dev/null
ready=0
for _ in {1..60}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U qa_admin -d qa_crm >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ "$ready" == 1 ]] || { echo 'Disposable PostgreSQL did not start.' >&2; exit 1; }
port_line="$(docker port "$pg" 5432/tcp)"
[[ "$port_line" =~ ^127\.0\.0\.1:([0-9]+)$ ]] || { echo 'Unexpected disposable database binding.' >&2; exit 1; }
port="${BASH_REMATCH[1]}"
docker run -d --name "$app" --network host \
  --label "com.aureum.test-id=${suffix}" \
  -e "DATABASE_URL=postgresql://qa_admin:disposable-only-password@127.0.0.1:${port}/qa_crm" \
  --entrypoint sleep "$app_image" 300 >/dev/null
cp -- "$data/pg_hba.conf" "$baseline"
before_stat="$(stat -c '%u:%g:%a' "$data/pg_hba.conf")"
common=(--container "$pg" --app-container "$app" --data-dir "$data" --state-dir "$state" \
  --database qa_crm --role qa_admin --scope cluster --approved-databases postgres,qa_crm,template1)

# Inventory mismatch must fail before the HBA file is changed.
if python3 "$controller" freeze "${common[@]}" --approved-databases postgres,qa_crm,template1,unexpected --session qa_inventory_01 --wait-seconds 0; then
  echo 'Inventory mismatch was incorrectly accepted.' >&2; exit 1
fi
cmp -s "$baseline" "$data/pg_hba.conf"

# Keep one real TCP session open. Without explicit termination the controller
# must fail closed, restore exact HBA bytes, and leave the connection alone.
docker exec -d "$app" node -e 'const {Client}=require("pg"); const c=new Client({connectionString:process.env.DATABASE_URL}); c.connect().then(()=>setInterval(()=>{},1000));c.on("error",()=>process.exit(0));' >/dev/null
hold_ready=0
for _ in {1..20}; do
  count="$(docker exec "$pg" psql -XAt -U qa_admin -d qa_crm -c "SELECT count(*) FROM pg_stat_activity WHERE datname='qa_crm' AND client_addr IS NOT NULL")"
  if [[ "$count" =~ ^[1-9][0-9]*$ ]]; then hold_ready=1; break; fi
  sleep 0.5
done
[[ "$hold_ready" == 1 ]] || { echo 'Disposable test client did not connect.' >&2; exit 1; }
if python3 "$controller" freeze "${common[@]}" --session qa_busy_01 --wait-seconds 0; then
  echo 'Busy client was incorrectly accepted.' >&2; exit 1
fi
cmp -s "$baseline" "$data/pg_hba.conf"
[[ "$(stat -c '%u:%g:%a' "$data/pg_hba.conf")" == "$before_stat" ]]

# Explicit termination must drain the test client; only the disposable server
# receives the command. mark-cutover prevents unacknowledged network reopening.
python3 "$controller" freeze "${common[@]}" --session qa_success_01 --wait-seconds 0 --terminate-existing
if cmp -s "$baseline" "$data/pg_hba.conf"; then echo 'Freeze rules were not installed.' >&2; exit 1; fi
docker exec "$pg" psql -XAt -U qa_admin -d qa_crm -c 'SELECT 1' | grep -qx 1

docker stop "$app" >/dev/null
python3 "$controller" verify "${common[@]}" --session qa_success_01
python3 "$controller" mark-cutover "${common[@]}" --session qa_success_01

python3 "$controller" verify "${common[@]}" --session qa_success_01
# A stable namespace containing only the database is approved.
docker top "$pg" -eo pid,args
python3 "$inventory" --postgres-container "$pg"
# A docker exec process must be identified as unexpected, even though it is
# inside the PostgreSQL container and shares its namespace.
docker exec -d "$pg" sh -c 'echo $$ >/tmp/aureum-ns-test.pid; exec sleep 300'
for _ in {1..20}; do
  if docker exec "$pg" test -s /tmp/aureum-ns-test.pid; then break; fi
  sleep 0.2
done
if python3 "$inventory" --postgres-container "$pg"; then
  echo 'Unexpected docker exec process was approved.' >&2; exit 1
fi
docker exec "$pg" sh -c 'kill "$(cat /tmp/aureum-ns-test.pid)"'
for _ in {1..20}; do
  if python3 "$inventory" --postgres-container "$pg"; then break; fi
  sleep 0.2
done
# A separately launched container in the same netns must be rejected unless
# its exact container identity is included as an approved root.
docker run -d --name "$candidate" --network "container:$pg" --label "com.aureum.test-id=${suffix}" --entrypoint sleep "$app_image" 300 >/dev/null
if python3 "$inventory" --postgres-container "$pg"; then
  echo 'Unexpected shared-netns container was approved.' >&2; exit 1
fi
python3 "$inventory" --postgres-container "$pg" --allow-container "$candidate"
docker rm -f "$candidate" >/dev/null
# Even an approved root must not make a different executable in its process
# tree implicitly trusted.  Wait until the child is visible before checking.
docker run -d --name "$candidate" --network "container:$pg" --label "com.aureum.test-id=${suffix}" --entrypoint sh "$app_image" -c 'sleep 300 & wait' >/dev/null
found_child=0
for _ in {1..20}; do
  if docker top "$candidate" -eo pid,comm | awk '$2 == "sleep" { found=1 } END { exit !found }'; then found_child=1; break; fi
  sleep 0.2
done
[[ "$found_child" == 1 ]] || { echo 'Approved-container child did not start.' >&2; exit 1; }
if python3 "$inventory" --postgres-container "$pg" --allow-container "$candidate"; then
  echo 'Different executable under an approved root was accepted.' >&2; exit 1
fi
docker rm -f "$candidate" >/dev/null

# Test the database-namespace alternative with a synthetic CRM image. This
# deliberately uses port 5432 inside the database namespace, independently of
# the arbitrary host-published port used by the external probe above.
qa_url='postgresql://qa_admin:disposable-only-password@127.0.0.1:5432/qa_crm?sslmode=disable'
docker run --rm --network "container:$pg" -e "DATABASE_URL=$qa_url" --entrypoint node "$app_image" -e 'const {Client}=require("pg");const c=new Client({connectionString:process.env.DATABASE_URL});c.connect().then(async()=>{await c.query("CREATE TABLE namespace_qa (n int)");await c.query("INSERT INTO namespace_qa VALUES (42)");await c.end()}).catch(e=>{console.error(e.message);process.exitCode=1})'
docker run --rm --network "container:$pg" -e "DATABASE_URL=$qa_url" --mount "type=bind,source=$work,target=/backup" postgres:16-alpine sh -eu -c 'pg_dump --dbname="$DATABASE_URL" --format=custom --file=/backup/test.dump; pg_restore --list /backup/test.dump >/dev/null'
docker run -d --name "$candidate" --network "container:$pg" --label "com.aureum.test-id=${suffix}" -e "DATABASE_URL=$qa_url" --entrypoint node "$app_image" -e 'const http=require("http");const {Client}=require("pg");http.createServer(async(req,res)=>{const c=new Client({connectionString:process.env.DATABASE_URL});try{await c.connect();const r=await c.query("SELECT n FROM namespace_qa");res.end(String(r.rows[0].n))}catch(e){res.statusCode=500;res.end("error")}finally{await c.end()}}).listen(19173,"127.0.0.1")' >/dev/null
probe=0
for _ in {1..20}; do
  if docker run --rm --network "container:$pg" --entrypoint node "$app_image" -e 'require("http").get("http://127.0.0.1:19173",r=>{let t="";r.on("data",x=>t+=x);r.on("end",()=>process.exit(t==="42"?0:1))}).on("error",()=>process.exit(1))'; then probe=1; break; fi
  sleep 0.5
done
[[ "$probe" == 1 ]] || { echo 'Private namespace candidate failed.' >&2; exit 1; }
pg_ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$pg")"
if curl --noproxy '*' -fsS --connect-timeout 2 "http://${pg_ip}:19173" >/dev/null 2>&1; then
  echo 'Private candidate was reachable from the host network.' >&2; exit 1
fi
echo 'PASS: namespace-routed node, backup, private candidate and host isolation.'
docker stop "$candidate" >/dev/null
if python3 "$controller" restore "${common[@]}" --session qa_success_01; then
  echo 'Post-cutover restoration was incorrectly accepted without acknowledgement.' >&2; exit 1
fi

prior_reload="$(docker exec "$pg" psql -XAt -U qa_admin -d qa_crm -c 'SELECT pg_conf_load_time()::text')"
docker exec "$pg" psql -XAt -U qa_admin -d qa_crm -c 'SELECT pg_reload_conf()' | grep -qx t
changed=0
for _ in {1..30}; do
  observed_reload="$(docker exec "$pg" psql -XAt -U qa_admin -d qa_crm -c 'SELECT pg_conf_load_time()::text')"
  if [[ "$observed_reload" != "$prior_reload" ]]; then changed=1; break; fi
  sleep 0.2
done
[[ "$changed" == 1 ]] || { echo 'Could not observe the config reload.' >&2; exit 1; }
if python3 "$controller" verify "${common[@]}" --session qa_success_01; then
  echo 'Unexpected config reload was not detected.' >&2; exit 1
fi
python3 "$controller" restore "${common[@]}" --session qa_success_01 --reviewed-recovery-ack
docker start "$app" >/dev/null
cmp -s "$baseline" "$data/pg_hba.conf"
[[ "$(stat -c '%u:%g:%a' "$data/pg_hba.conf")" == "$before_stat" ]]
docker exec "$app" node -e 'const {Client}=require("pg");const c=new Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});c.connect().then(()=>c.end()).catch(()=>process.exitCode=1)'
echo 'PASS: disposable PostgreSQL HBA freeze, drain, cutover guard, exact restoration and reconnect.'
