#!/usr/bin/env bash
# Ephemeral GitHub-hosted runner only. Uses synthetic journals; never run this on the VPS.
set -Eeuo pipefail
[[ "${1:-}" = DISPOSABLE_PRODUCTION_SHAPED_QA && "${GITHUB_ACTIONS:-}" = true && "${RUNNER_ENVIRONMENT:-}" = github-hosted && "$(id -u)" = 0 ]] || exit 90
[[ ! -e /opt/aureum-db/pgdata && ! -e /root/aureum-crm-maintenance ]] || { echo 'Disposable runner unexpectedly contains production-like state'; exit 91; }
[[ -z "$(docker ps -aq --filter 'name=^/aureum-postgres$' --filter 'name=^/aureum-sales-crm$')" ]] || exit 91
helper="$(realpath scripts/maintenance-deploy-lock.py)"
journal="$(realpath scripts/maintenance-phase-journal.py)"
root=/root/aureum-crm-maintenance
session=lock-test-qa-only
release=1111111111111111111111111111111111111111
plan=2222222222222222222222222222222222222222222222222222222222222222

# Inherit FD9 across Bash and command substitution, then test exclusion against
# a different open file description. The nested --check must never self-deadlock.
# shellcheck disable=SC2016
python3 "$helper" --exec bash -euc '
  python3 "$1" --check
  val="$(node -e '\''const f=require("node:fs"); const s=f.fstatSync(9); if(!s.isFile())process.exit(1); console.log("INHERITED_FD9")'\'')"
  test "$val" = INHERITED_FD9
  if python3 "$1" --exec bash -c "exit 0"; then echo "Second deployment obtained lock"; exit 1; fi
  python3 "$2" init --directory "$3/journal" --session "$4" --release "$5" --plan "$6" >/dev/null
' _ "$helper" "$journal" "$root" "$session" "$release" "$plan"

# A new deploy (different process after the original lock was released) must
# fail because the durable journal remains incomplete.
if python3 "$helper" --exec bash -c 'exit 0'; then echo 'Incomplete journal bypassed'; exit 1; fi

# Synthetic test fixture only: walk through every valid journal transition.
# This does not assert actual production writes or recovery.
phases=(PREPARED FREEZE_INTENT FROZEN WRITE_INTENT MUTATION_STARTED MIGRATED BACKFILLED PRIVATE_READY HBA_RESTORE_INTENT NETWORK_RESTORED LIVE_READY COMPLETED)
for ((i=1;i<${#phases[@]};i++)); do
  python3 "$journal" advance --directory "$root/journal" --session "$session" --release "$release" --plan "$plan" --from-phase "${phases[i-1]}" --to-phase "${phases[i]}" >/dev/null
done
# Orphaned controller state must also refuse ordinary/recovery deployments,
# even if every existing journal reports COMPLETED.
(umask 077; printf 'synthetic freeze marker\n' > "$root/state/orphan-fixture.hba.backup")
if python3 "$helper" --exec bash -c 'exit 0'; then echo 'Orphaned freeze state bypassed'; exit 1; fi
rm -- "$root/state/orphan-fixture.hba.backup"
# shellcheck disable=SC2016
python3 "$helper" --exec bash -euc 'python3 "$1" --check' _ "$helper"
echo 'Production-shaped disposable host lock, inherited FD, concurrency and incomplete journal tests passed.'
