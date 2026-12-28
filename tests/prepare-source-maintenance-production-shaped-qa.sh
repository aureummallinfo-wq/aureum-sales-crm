#!/usr/bin/env bash
# DISPOSABLE GITHUB-HOSTED RUNNER ONLY. Uses production-shaped names and paths
# on an empty ephemeral host; never references the actual server or its data.
set -Eeuo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT DOCKER_CONFIG PGHOST PGDATABASE PGUSER PGPASSWORD
[[ "$(id -u)" == 0 && "$(uname -s)" == Linux && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] || { echo DISPOSABLE_GITHUB_HOST_REQUIRED >&2; exit 1; }
[[ $# == 6 && "$1" == DISPOSABLE_PRODUCTION_SHAPED_QA_ONLY && "$2" =~ ^sha256:[a-f0-9]{64}$ && "$3" =~ ^sha256:[a-f0-9]{64}$ && "$2" != "$3" && "$4" =~ ^[a-f0-9]{40}$ && "$5" =~ ^[a-f0-9]{40}$ && "$6" =~ ^[1-9][0-9]{0,19}$ ]] || { echo FIXTURE_ARGUMENT_INVALID >&2; exit 1; }
old_image="$2"; new_image="$3"; old_release="$4"; release="$5"; run_id="$6"
root=/root/aureum-crm-maintenance
fixture_dir=/root/aureum-source-tag-backups
approval_file=/root/source-production-shaped-qa.env
data_dir=/opt/aureum-db/pgdata
app_dir=/opt/aureum-sales-crm
pg=aureum-postgres; app=aureum-sales-crm; network=aureum-db
for p in "$root" "$fixture_dir" "$approval_file" /opt/aureum-db "$app_dir"; do
  [[ ! -e "$p" && ! -L "$p" ]] || { echo FIXTURE_PREEXISTING_PATH >&2; exit 1; }
done
for name in "$pg" "$app" "$app.source-private" "$app.source-final" "$app.previous" "$app.fixture-shape"; do
  [[ -z "$(docker ps -aq --filter "name=^/$name$")" ]] || { echo FIXTURE_PREEXISTING_CONTAINER >&2; exit 1; }
done
[[ -z "$(docker network ls -q --filter 'name=^aureum-db$')" ]] || { echo FIXTURE_PREEXISTING_NETWORK >&2; exit 1; }
[[ -z "$(ss -Hlnpt '( sport = :5432 or sport = :4173 or sport = :19173 )')" ]] || { echo FIXTURE_PREEXISTING_PORT >&2; exit 1; }
[[ "$(docker image inspect -f '{{.Id}}' "$new_image")" == "$new_image" && "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$new_image")" == "$release" && "$(docker image inspect -f '{{.Id}}' "$old_image")" == "$old_image" && "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$old_image")" == "$old_release" ]] || { echo FIXTURE_IMAGE_ID_INVALID >&2; exit 1; }
mkdir -m 0700 -- "$fixture_dir" /opt/aureum-db "$app_dir"
mkdir -m 0700 -- "$fixture_dir/initial-plan" "$data_dir" "$app_dir/data" "$app_dir/android-releases"
password="$(openssl rand -hex 24)"
session_secret="$(openssl rand -hex 32)"
workspace='10000000-0000-0000-0000-000000000001'
printf 'DATABASE_URL=postgresql://aureum_admin:%s@127.0.0.1:5432/aureum_crm?sslmode=disable\nAUREUM_DATABASE_DRIVER=postgres\nPORT=4173\nAUREUM_WORKSPACE_ID=source-freeze-qa\nAUREUM_SESSION_SECRET=%s\n' "$password" "$session_secret" > "$fixture_dir/db.env"
cp "$fixture_dir/db.env" "$app_dir/.env"
docker network create "$network" >/dev/null
pg_id="$(docker run -d --name "$pg" --network "$network" --restart unless-stopped -p 127.0.0.1:5432:5432 \
  --mount "type=bind,source=$data_dir,target=/var/lib/postgresql/data" \
  -e POSTGRES_USER=aureum_admin -e POSTGRES_DB=aureum_crm -e "POSTGRES_PASSWORD=$password" postgres:16-alpine)"
[[ "$pg_id" =~ ^[a-f0-9]{64}$ ]] || { echo FIXTURE_PG_ID_INVALID >&2; exit 1; }
for i in $(seq 1 90); do
  if docker exec "$pg_id" pg_isready -h 127.0.0.1 -U aureum_admin -d aureum_crm >/dev/null 2>&1 && docker exec "$pg_id" psql -X -U aureum_admin -d aureum_crm -Atqc 'select 1' >/dev/null 2>&1; then break; fi
  [[ "$i" != 90 ]] || { echo FIXTURE_PG_NOT_READY >&2; exit 1; }; sleep 1
done

# Recreate exactly the old migration history. Each migration is one transaction
# (the 040 historical migration uses ON COMMIT DROP temporary tables).
mapfile -t migration_names < <(docker run --rm --network none "$old_image" sh -c 'for f in /app/db/migrations/*.sql; do basename "$f"; done')
[[ "${#migration_names[@]}" -gt 30 && "${migration_names[0]}" == 001_* && "${migration_names[-1]}" == 058_* ]] || { echo FIXTURE_MIGRATION_SET_INVALID >&2; exit 1; }
for name in "${migration_names[@]}"; do
  [[ "$name" =~ ^[0-9]{3}_[a-z0-9_]+\.sql$ ]] || { echo FIXTURE_MIGRATION_FILENAME_INVALID >&2; exit 1; }
  docker run --rm --network none "$old_image" cat "/app/db/migrations/$name" | docker exec -i "$pg_id" psql -X -U aureum_admin -d aureum_crm -v ON_ERROR_STOP=1 --single-transaction -f - >/dev/null
  if [[ "$name" == 002_* ]]; then
    docker exec -i "$pg_id" psql -X -U aureum_admin -d aureum_crm -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
INSERT INTO crm.workspaces(id,legacy_id,name) VALUES('10000000-0000-0000-0000-000000000001','source-freeze-qa','Synthetic QA');
INSERT INTO crm.lead_statuses(workspace_id,name,slug,is_default,sort_order) VALUES
 ('10000000-0000-0000-0000-000000000001','New','new',true,1),
 ('10000000-0000-0000-0000-000000000001','Not Interested','not-interested',false,90),
 ('10000000-0000-0000-0000-000000000001','Closed Lost','closed-lost',false,91);
SQL
  fi
done
docker run --rm --network "container:$pg_id" --env-file "$fixture_dir/db.env" "$old_image" node scripts/apply-schema-migrations.js --baseline-through=058 >/dev/null
docker run --rm --network "container:$pg_id" --env-file "$fixture_dir/db.env" "$old_image" node scripts/apply-schema-migrations.js --require-current >/dev/null

# Artificial data: 3,850 Sui Gas rows and 58,029 Bahria rows, with independent
# synthetic hashes and source names. Review/claimed proportions deliberately
# exercise all states; they are NOT the real production distribution.
docker exec -i "$pg_id" psql -X -U aureum_admin -d aureum_crm -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
BEGIN;
INSERT INTO crm.teams(id,workspace_id,name) VALUES
 ('11000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Synthetic Team A'),
 ('11000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Synthetic Team B');
INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id) VALUES
 ('50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','qa-admin@example.invalid','Synthetic Admin','not-a-login-hash','super_admin',NULL),
 ('50000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','qa-manager@example.invalid','Synthetic Manager','not-a-login-hash','sales_manager','11000000-0000-0000-0000-000000000001'),
 ('50000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','qa-agent-a@example.invalid','Synthetic Agent A','not-a-login-hash','sales_agent','11000000-0000-0000-0000-000000000001'),
 ('50000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','qa-agent-b@example.invalid','Synthetic Agent B','not-a-login-hash','sales_agent','11000000-0000-0000-0000-000000000002');
CREATE TEMP TABLE qa_batches ON COMMIT DROP AS
 SELECT b::integer AS b, CASE WHEN b=1 THEN 3850 WHEN b<=10 THEN 3869 ELSE 3868 END AS n,
   CASE WHEN b=1 THEN 826 ELSE 387 END AS reviews,
   ('20000000-0000-0000-0000-'||lpad(b::text,12,'0'))::uuid AS batch_id,
   CASE WHEN b=1 THEN 'Member ph-2 (1).xlsx' ELSE 'BTL_Lead_Bank_Synthetic_'||lpad((b-1)::text,2,'0')||'.xlsx' END AS source_name,
   lpad(to_hex(b),64,'0') AS source_sha,
   ('30000000-0000-0000-0000-'||lpad(b::text,12,'0'))::uuid AS lead_id,
   CASE WHEN b%2=1 THEN '50000000-0000-0000-0000-000000000003'::uuid ELSE '50000000-0000-0000-0000-000000000004'::uuid END AS agent,
   CASE WHEN b%2=1 THEN '11000000-0000-0000-0000-000000000001'::uuid ELSE '11000000-0000-0000-0000-000000000002'::uuid END AS team
 FROM generate_series(1,16) b;
INSERT INTO crm.leads(id,workspace_id,full_name,assigned_agent_id,assigned_team_id)
 SELECT lead_id,'10000000-0000-0000-0000-000000000001'::uuid,'Synthetic Claimed Batch '||b,agent,team FROM qa_batches;
INSERT INTO crm.lead_bank_import_batches(id,workspace_id,source_name,source_sha256,status,total_rows,ready_rows,review_rows,created_by,published_at)
 SELECT batch_id,'10000000-0000-0000-0000-000000000001'::uuid,source_name,source_sha,'published',n,n-reviews,reviews,'50000000-0000-0000-0000-000000000001'::uuid,now() FROM qa_batches;
INSERT INTO crm.lead_bank_records(id,workspace_id,import_batch_id,membership_no,full_name,society_area,source_row_hash,qa_status,state,claimed_by,claimed_at,crm_lead_id,raw_row,version)
 SELECT ('40000000-0000-0000-0000-'||lpad((b*10000+i)::text,12,'0'))::uuid,
   '10000000-0000-0000-0000-000000000001'::uuid,batch_id,'QA-'||b||'-'||i,'Synthetic Member '||b||'-'||i,
   CASE WHEN b=1 THEN 'Sui Gas Housing Society' WHEN i%5=0 THEN 'Talha' WHEN i%3=0 THEN 'Golf View' ELSE 'Bahria Orchard' END,
   lpad(to_hex(b*10000+i),64,'0'),CASE WHEN i>n-reviews THEN 'review' ELSE 'ready' END,
   CASE WHEN i=1 THEN 'claimed' WHEN i>n-reviews THEN 'quarantined' ELSE 'available' END,
   CASE WHEN i=1 THEN '50000000-0000-0000-0000-000000000001'::uuid ELSE NULL END,
   CASE WHEN i=1 THEN now() ELSE NULL END,CASE WHEN i=1 THEN lead_id ELSE NULL END,
   '{}'::jsonb,CASE WHEN i=1 THEN 2 ELSE 1 END
 FROM qa_batches CROSS JOIN LATERAL generate_series(1,n) i;
DO $$ BEGIN
 IF (SELECT count(*) FROM crm.lead_bank_records)<>61879 OR (SELECT count(*) FROM crm.lead_bank_import_batches)<>16 THEN RAISE EXCEPTION 'Synthetic row count mismatch'; END IF;
END $$;
COMMIT;
SQL

python3 - "$fixture_dir/qa-manifest.json" <<'PY'
import json,sys
manifest=[dict(sha256=format(i,'064x'),datasetKey='sui_gas_register' if i==1 else 'btl_lahore_register',sourceName='Member ph-2 (1).xlsx' if i==1 else 'BTL_Lead_Bank_Synthetic_%02d.xlsx'%(i-1)) for i in range(1,17)]
with open(sys.argv[1],'x') as f: json.dump(manifest,f); f.write('\n')
PY
docker run --rm --network "container:$pg_id" --env-file "$fixture_dir/db.env" \
  --mount "type=bind,source=$fixture_dir/qa-manifest.json,target=/run/source-manifest.json,readonly" \
  --mount "type=bind,source=$fixture_dir/initial-plan,target=/run/source-plan" \
  "$new_image" node scripts/society-source-record-plan.js "$workspace" /run/source-manifest.json /run/source-plan/review.json > "$fixture_dir/initial-summary.json"
digest="$(python3 - "$fixture_dir/initial-summary.json" <<'PY'
import json,sys,re
p=json.load(open(sys.argv[1]))
assert p['candidateOnly'] is True and p['verifiedBatches']==16 and p['summary']=={'candidate':61879} and re.fullmatch('[a-f0-9]{64}',p['rowsDigestSha256'])
print(p['rowsDigestSha256'])
PY
)"
old_cmd=(node backend/crm-api-server.js)
for ((i=2;i<57;i++)); do old_cmd+=(''); done
shape_id="$(docker create --name "$app.fixture-shape" --network host --restart unless-stopped --env-file "$fixture_dir/db.env" \
  --mount "type=bind,source=$app_dir/android-releases,target=/var/lib/aureum/releases/android" \
  --mount "type=bind,source=$app_dir/data,target=/data" "$old_image" "${old_cmd[@]}")"
[[ "$shape_id" =~ ^[a-f0-9]{64}$ && "$(docker inspect -f '{{.State.Running}}' "$shape_id")" == false ]] || { echo FIXTURE_SHAPE_INVALID >&2; exit 1; }
# Reproduce the live container's reviewed historical null OOM-killer default
# via the Docker API. Current CLI writes false; both mean OOM killer enabled.
# All other runtime fields come from the exact current CLI shape, preserving
# mount ordering and the complete inspected host configuration.
docker inspect "$shape_id" | python3 -c 'import json,sys; x=json.load(sys.stdin)[0]; c=x["Config"]; c["Image"]=sys.argv[1]; c["Hostname"]=""; h=x["HostConfig"]; h["OomKillDisable"]=None; c["HostConfig"]=h; json.dump(c,sys.stdout)' "$old_image" > "$fixture_dir/old-create.json"
docker rm "$shape_id" >/dev/null
create_old() {
  local name="$1"
  curl --silent --show-error --max-time 60 --noproxy '*' --unix-socket /var/run/docker.sock -H 'Content-Type: application/json' --data-binary "@$fixture_dir/old-create.json" "http://localhost/containers/create?name=$name" \
    | python3 -c 'import json,sys,re; x=json.load(sys.stdin); i=x.get("Id",""); assert re.fullmatch("[a-f0-9]{64}",i),"Synthetic Docker create rejected"; print(i)'
}
app_id="$(create_old "$app")"
[[ "$app_id" =~ ^[a-f0-9]{64}$ ]] || { echo FIXTURE_APP_ID_INVALID >&2; exit 1; }
old_oom="$(docker inspect -f '{{json .HostConfig.OomKillDisable}}' "$app_id")"
[[ "$old_oom" == null || "$old_oom" == false ]] || { echo FIXTURE_OLD_OOM_DEFAULT_INVALID >&2; exit 1; }
[[ "$(docker inspect -f '{{len .Config.Cmd}}' "$app_id")" == 57 ]] || { echo FIXTURE_OLD_CMD_COUNT_INVALID >&2; exit 1; }
docker start "$app_id" >/dev/null
# Deliberately retain one stopped prior container for actual deploy archival
# verification. Not started; the production deployment must archive it safely.
previous_id="$(create_old "$app.previous")"
[[ "$previous_id" =~ ^[a-f0-9]{64}$ && "$(docker inspect -f '{{.State.Running}}' "$previous_id")" == false ]] || { echo FIXTURE_PREVIOUS_INVALID >&2; exit 1; }
for i in $(seq 1 90); do
  if curl --noproxy '*' -fsS --max-time 5 http://127.0.0.1:4173/api/health/ready | python3 -c 'import json,sys;x=json.load(sys.stdin);assert x=={"status":"ready","database":"connected"}' 2>/dev/null; then break; fi
  [[ "$i" != 90 ]] || { echo FIXTURE_OLD_APP_NOT_READY >&2; exit 1; }; sleep 1
done
manifest_sha="$(sha256sum "$fixture_dir/qa-manifest.json" | cut -d ' ' -f1)"
printf 'AUREUM_SOURCE_BACKFILL_MANIFEST_PATH=%s\nAUREUM_SOURCE_BACKFILL_MANIFEST_SHA256=%s\nAUREUM_SOURCE_BACKFILL_PLAN_SHA256=%s\nAUREUM_SOURCE_BACKFILL_WORKSPACE_ID=%s\n' "$fixture_dir/qa-manifest.json" "$manifest_sha" "$digest" "$workspace" > "$approval_file"
printf '{"status":"SYNTHETIC_PRODUCTION_SHAPE_READY","expectedTotal":61879,"reviewedPlanDigest":"%s","verifiedBatches":16,"synthetic":true,"runId":"%s"}\n' "$digest" "$run_id"
