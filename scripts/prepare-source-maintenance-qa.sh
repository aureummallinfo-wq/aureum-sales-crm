#!/usr/bin/env bash
# Prepare an empty synthetic database from the exact old image; no production
# records, credentials, host names, or existing Docker resources are reused.
set -Eeuo pipefail
umask 077
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT DOCKER_CONFIG PGHOST PGDATABASE PGUSER PGPASSWORD
[[ "$(id -u)" == 0 && "$(uname -s)" == Linux ]] || { echo QA_ROOT_LINUX_REQUIRED >&2; exit 1; }
[[ $# == 4 && "$1" =~ ^sha256:[a-f0-9]{64}$ && "$2" =~ ^sha256:[a-f0-9]{64}$ && "$1" != "$2" && "$3" =~ ^[a-f0-9]{40}$ && "$4" =~ ^[1-9][0-9]{0,19}$ ]] || { echo QA_ARGUMENT_INVALID >&2; exit 1; }
old_image="$1"; new_image="$2"; release="$3"; run_id="$4"
qa=/tmp/aureum-source-freeze-qa
journal=/root/aureum-source-freeze-qa-journal
pg=aureum-source-freeze-qa-pg
app=aureum-source-freeze-qa-app2
[[ ! -e "$qa" && ! -L "$qa" && ! -e "$journal" && ! -L "$journal" ]] || { echo QA_PREEXISTING_PATH >&2; exit 1; }
for name in "$pg" "$app" "$app-private" "$app-candidate" "$app-previous"; do
  [[ -z "$(docker ps -aq --filter "name=^/$name$")" ]] || { echo QA_PREEXISTING_CONTAINER >&2; exit 1; }
done
[[ "$(docker image inspect -f '{{.Id}}' "$new_image")" == "$new_image" && "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$new_image")" == "$release" && "$(docker image inspect -f '{{.Id}}' "$old_image")" == "$old_image" ]] || { echo QA_IMAGE_IDENTITY_INVALID >&2; exit 1; }
mkdir -m 0700 -- "$qa" "$journal"
mkdir -m 0700 -- "$qa/private" "$qa/private/plan" "$qa/private/initial-plan" "$qa/state" "$qa/pgdata" "$qa/backups"
password="$(openssl rand -hex 24)"
session_secret="$(openssl rand -hex 32)"
session="qa_run_${run_id}_$(openssl rand -hex 6)"
workspace='10000000-0000-0000-0000-000000000001'
printf 'DATABASE_URL=postgresql://qa_admin:%s@127.0.0.1:5432/source_freeze_qa?sslmode=disable\nAUREUM_DATABASE_DRIVER=postgres\nPORT=19172\nAUREUM_WORKSPACE_ID=source-freeze-qa\nAUREUM_SESSION_SECRET=%s\n' "$password" "$session_secret" > "$qa/private/db.env"
pg_id="$(docker run -d --name "$pg" --label org.aureum.freeze.qa=disposable --restart=no -p 127.0.0.1:5432:5432 \
  --mount "type=bind,source=$qa/pgdata,target=/var/lib/postgresql/data" \
  -e POSTGRES_USER=qa_admin -e POSTGRES_DB=source_freeze_qa -e "POSTGRES_PASSWORD=$password" postgres:16-alpine)"
[[ "$pg_id" =~ ^[a-f0-9]{64}$ ]] || { echo QA_PG_ID_INVALID >&2; exit 1; }
for i in $(seq 1 90); do
  if docker exec "$pg_id" pg_isready -U qa_admin -d source_freeze_qa >/dev/null 2>&1 && docker exec "$pg_id" psql -X -U qa_admin -d source_freeze_qa -Atqc 'select 1' >/dev/null 2>&1; then
    # entrypoint's transient init server listens only on its Unix socket. Wait
    # for TCP through the actual namespace before accepting the final server.
    if docker exec "$pg_id" pg_isready -h 127.0.0.1 -U qa_admin -d source_freeze_qa >/dev/null 2>&1; then break; fi
  fi
  [[ "$i" != 90 ]] || { echo QA_PG_NOT_READY >&2; exit 1; }
  sleep 1
done

# Execute the real historical schema of the exact old app, not a hand-built
# stand-in. Empty synthetic databases cannot use --apply until a baseline.
mapfile -t migration_names < <(docker run --rm --network none "$old_image" sh -c 'for f in /app/db/migrations/*.sql; do basename "$f"; done')
[[ "${#migration_names[@]}" -gt 30 && "${migration_names[0]}" == 001_* && "${migration_names[-1]}" == 058_* ]] || { echo QA_OLD_MIGRATION_SET_INVALID >&2; exit 1; }
for name in "${migration_names[@]}"; do
  [[ "$name" =~ ^[0-9]{3}_[a-z0-9_]+\.sql$ ]] || { echo QA_MIGRATION_FILENAME_INVALID >&2; exit 1; }
  echo "Preparing old schema: $name"
  docker run --rm --network none "$old_image" cat "/app/db/migrations/$name" | docker exec -i "$pg_id" psql -X -U qa_admin -d source_freeze_qa -v ON_ERROR_STOP=1 --single-transaction -f - >/dev/null
  # These statuses are application data that historically predated migration
  # 013. Migration 040 also requires a per-workspace Not Interested status.
  # Provide only the minimum synthetic bootstrap rows, before either runs.
  if [[ "$name" == 002_* ]]; then
    docker exec -i "$pg_id" psql -X -U qa_admin -d source_freeze_qa -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
INSERT INTO crm.workspaces(id,legacy_id,name) VALUES('10000000-0000-0000-0000-000000000001','source-freeze-qa','Synthetic QA');
INSERT INTO crm.lead_statuses(workspace_id,name,slug,is_default,sort_order) VALUES
 ('10000000-0000-0000-0000-000000000001','New','new',true,1),
 ('10000000-0000-0000-0000-000000000001','Not Interested','not-interested',false,90),
 ('10000000-0000-0000-0000-000000000001','Closed Lost','closed-lost',false,91);
SQL
  fi
done
docker run --rm --network "container:$pg_id" --env-file "$qa/private/db.env" "$old_image" node scripts/apply-schema-migrations.js --baseline-through=058 >/dev/null
docker run --rm --network "container:$pg_id" --env-file "$qa/private/db.env" "$old_image" node scripts/apply-schema-migrations.js --require-current >/dev/null

# Artificial records only: one assigned, one available and one under review
# for each source. Assigned records deliberately include a preserved claimant
# and current agent; raw categories are retained and one conflict is present.
docker exec -i "$pg_id" psql -X -U qa_admin -d source_freeze_qa -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
BEGIN;
INSERT INTO crm.teams(id,workspace_id,name) VALUES
 ('11000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Synthetic Team A'),
 ('11000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Synthetic Team B');
INSERT INTO crm.users(id,workspace_id,email,full_name,password_hash,role_key,team_id) VALUES
 ('50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','qa-admin@example.invalid','Synthetic Admin','not-a-login-hash','super_admin',NULL),
 ('50000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','qa-manager@example.invalid','Synthetic Manager','not-a-login-hash','sales_manager','11000000-0000-0000-0000-000000000001'),
 ('50000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','qa-agent-a@example.invalid','Synthetic Agent A','not-a-login-hash','sales_agent','11000000-0000-0000-0000-000000000001'),
 ('50000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','qa-agent-b@example.invalid','Synthetic Agent B','not-a-login-hash','sales_agent','11000000-0000-0000-0000-000000000002');
INSERT INTO crm.leads(id,workspace_id,full_name,assigned_agent_id,assigned_team_id) VALUES
 ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Synthetic Claimed Sui Gas','50000000-0000-0000-0000-000000000003','11000000-0000-0000-0000-000000000001'),
 ('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Synthetic Claimed Bahria','50000000-0000-0000-0000-000000000004','11000000-0000-0000-0000-000000000002');
INSERT INTO crm.lead_bank_import_batches(id,workspace_id,source_name,source_sha256,status,total_rows,ready_rows,review_rows,created_by,published_at) VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Member ph-2 (1).xlsx',repeat('a',64),'published',3,2,1,'50000000-0000-0000-0000-000000000001',now()),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','BTL_Lead_Bank_Synthetic_QA.xlsx',repeat('b',64),'published',3,2,1,'50000000-0000-0000-0000-000000000001',now());
INSERT INTO crm.lead_bank_records(id,workspace_id,import_batch_id,membership_no,full_name,society_area,source_row_hash,qa_status,state,claimed_by,claimed_at,crm_lead_id,raw_row,version) VALUES
 ('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','QA-SG-1','Synthetic Sui Gas Assigned','Sui Gas Housing Society',repeat('1',64),'ready','claimed','50000000-0000-0000-0000-000000000002',now(),'30000000-0000-0000-0000-000000000001','{}',2),
 ('40000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','QA-SG-2','Synthetic Sui Gas Available','Sui Gas Housing Society',repeat('2',64),'ready','available',NULL,NULL,NULL,'{}',1),
 ('40000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','QA-SG-3','Synthetic Sui Gas Review',NULL,repeat('3',64),'review','quarantined',NULL,NULL,NULL,'{}',1),
 ('40000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002','QA-BT-1','Synthetic Bahria Assigned','Talha',repeat('4',64),'ready','claimed','50000000-0000-0000-0000-000000000001',now(),'30000000-0000-0000-0000-000000000002','{}',2),
 ('40000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002','QA-BT-2','Synthetic Bahria Available','Bahria Orchard',repeat('5',64),'ready','available',NULL,NULL,NULL,'{}',1),
 ('40000000-0000-0000-0000-000000000006','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002','QA-BT-3','Synthetic Bahria Review','Golf View',repeat('6',64),'review','quarantined',NULL,NULL,NULL,'{"Source Society / Area":"Bahria Orchard"}',1);
COMMIT;
SQL
cat > "$qa/private/manifest.json" <<'JSON'
[{"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","datasetKey":"sui_gas_register","sourceName":"Member ph-2 (1).xlsx"},{"sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","datasetKey":"btl_lahore_register","sourceName":"BTL_Lead_Bank_Synthetic_QA.xlsx"}]
JSON
docker run --rm --network "container:$pg_id" --env-file "$qa/private/db.env" \
  --mount "type=bind,source=$qa/private/manifest.json,target=/run/source-manifest.json,readonly" \
  --mount "type=bind,source=$qa/private/initial-plan,target=/run/source-plan" \
  "$new_image" node scripts/society-source-record-plan.js "$workspace" /run/source-manifest.json /run/source-plan/review.json > "$qa/private/initial-summary.json"
digest="$(python3 - "$qa/private/initial-summary.json" <<'PY'
import json,sys,re
p=json.load(open(sys.argv[1]))
assert p['candidateOnly'] is True and p['verifiedBatches']==2 and p['summary']=={'candidate':6} and re.fullmatch('[a-f0-9]{64}',p['rowsDigestSha256'])
print(p['rowsDigestSha256'])
PY
)"
app_id="$(docker run -d --name "$app" --label org.aureum.freeze.qa=disposable --network host --restart=no --env-file "$qa/private/db.env" "$old_image")"
[[ "$app_id" =~ ^[a-f0-9]{64}$ ]] || { echo QA_APP_ID_INVALID >&2; exit 1; }
for i in $(seq 1 90); do
  if curl --noproxy '*' -fsS --max-time 5 http://127.0.0.1:19172/api/health/ready | python3 -c 'import json,sys;x=json.load(sys.stdin);assert x=={"status":"ready","database":"connected"}' 2>/dev/null; then break; fi
  [[ "$i" != 90 ]] || { echo QA_OLD_APP_NOT_READY >&2; exit 1; }
  sleep 1
done
manifest_sha="$(sha256sum "$qa/private/manifest.json" | cut -d ' ' -f1)"
python3 - "$qa" "$journal" "$pg_id" "$app_id" "$new_image" "$session" "$workspace" "$release" "$digest" "$manifest_sha" "$run_id" <<'PY'
import json,sys,os
qa,journal,pg,app,img,session,workspace,release,digest,manifest_sha,run_id=sys.argv[1:]
c=dict(ack='DISPOSABLE_QA_ONLY',database='source_freeze_qa',role='qa_admin',pgName='aureum-source-freeze-qa-pg',appName='aureum-source-freeze-qa-app2',pgId=pg,appId=app,imageId=img,session=session,workspace=workspace,releaseSha=release,planDigest=digest,manifestSha=manifest_sha,runId=run_id,dataDir=qa+'/pgdata',stateDir=qa+'/state',journalDir=journal,envFile=qa+'/private/db.env',manifest=qa+'/private/manifest.json',planDir=qa+'/private/plan',privatePort=19173,expectedTotal=6)
with open(qa+'/private/coordinator.json','x') as f:
    json.dump(c,f); f.write('\n'); f.flush(); os.fsync(f.fileno())
print(json.dumps(dict(status='SYNTHETIC_QA_FIXTURE_READY',expectedTotal=6,reviewedPlanDigest=digest,verifiedBatches=2)))
PY
