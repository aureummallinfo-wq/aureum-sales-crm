# CRM Goal 2 Safety Hardening - 11 December 2026

## Decision

**Code-safety gate: PASS. Operational readiness: NOT YET PROVEN. Production deployment: NOT AUTHORIZED.**

The migration gate, PostgreSQL backup path, isolated restore-drill path, and deployment cutover have been hardened and covered by automated contracts. The complete local source, regression, and browser gates pass. A real VPS backup, restore rehearsal, staging migration, release commit freeze, maintenance window, and production cutover have not been performed.

## Safety work completed

| Control | Implemented protection | Current proof |
| --- | --- | --- |
| Migration status | `--status` and `--require-current` remain read-only when the ledger is absent. | Functional contract covered. |
| Ledger integrity | Applied migration names and SHA-256 checksums are compared with local files. Checksum drift or an unknown/deleted ledger entry blocks status/current/apply with exit code 5. | Functional drift tests pass. |
| Migration ordering | `--through` accepts exactly three digits; pending files remain ordered; each apply is transactional. | Functional apply and argument tests pass. |
| Migration concurrency | Write modes use a bounded `pg_try_advisory_lock` loop instead of waiting indefinitely. | Busy-lock timeout test passes. |
| Required release schema | Gate checks cover the migration 040 transition function, migration 041 canonical notification invariant, and migration 042 coaching tables. | Missing-object/invariant tests pass without returning record contents. |
| Safe status output | Status output is limited to migration names, static invariant labels, and aggregate counts. | Covered by functional assertions. |
| Backup destination | Backup output must resolve under an approved root; broad, escaping, unsafe, symlinked, and existing output paths are rejected. | Static safety contracts pass. |
| Backup credentials | The database URL is supplied through a trapped mode-0600 temporary environment file, not a Docker command-line environment value. | Static safety contracts pass. |
| Backup capacity | Required space is calculated from `pg_database_size`, a configurable safety percentage, and a reserve. | Static safety contracts pass. |
| Backup publication | A same-directory `.partial` dump is validated, synced, and atomically renamed without overwrite; the mode-0600 SHA-256 manifest is published the same way. | Static safety contracts pass. |
| Client compatibility | Backup and restore default to PostgreSQL 16; an unpinned `latest` backup client is refused. | Cross-script contract passes. |
| Retention safety | The backup script does not delete or prune older backups. | Negative contract passes. |
| Restore isolation | Restore requires an explicit dump, never reads production database URLs, uses a unique internal Docker network, exposes no port, and mounts the dump read-only. | Static safety contracts pass. |
| Restore cleanup | Cleanup is limited to the exact temporary container/network after verifying its run ID and purpose labels; `docker rm -v` also removes the anonymous PostgreSQL data volume so restored CRM data is not retained. | Static safety contracts pass. |
| Restore verification | The drill binds the adjacent one-line manifest to the exact supplied dump filename and freshly computed SHA-256, checks archive readability, performs a full restore, verifies core CRM tables and the migration ledger, and reports aggregate counts/latest migration. | Static safety contracts pass. |
| Immutable release proof | Deployment accepts a full 40-character SHA and proves the transferred source manifest before any Docker operation. | Deployment contract passes. |
| Write-freeze gate | A SHA-bound acknowledgement from the protected production environment is required before pending migrations can run. | Deployment contract passes. |
| Secret-safe deployment | Runtime and migration-gate variables use separate mode-0600 temporary environment files; the gate receives only its explicit allowlist. | Deployment contract passes. |
| Reproducible container | Disk/image checks, revision-label validation, host configuration parity, and image-owned default checks fail closed before cutover. | Deployment contract passes. |
| Readiness-gated rollback | Rollback is armed immediately before the first live-container change and disarmed only after readiness succeeds. | Deployment contract passes. |

## Verification evidence

| Gate | Result |
| --- | --- |
| Focused migration/backup/restore/test-isolation contracts | **21 passed, 0 failed** |
| Goal 1 source check baseline | Passed before Goal 2 hardening |
| Goal 1 full automated baseline | 373 total, 370 passed, 0 failed, 3 environment-dependent skips |
| Goal 1 browser baseline | 30 passed, 0 failed |
| Final deployment/backup/restore safety contracts | **20 passed, 0 failed** |
| Final source check after deployment hardening | **Passed** |
| Final full automated suite after deployment hardening | **395 total, 392 passed, 0 failed, 3 environment-dependent skips** |
| Final browser smoke matrix after deployment hardening | **30 passed, 0 failed** |
| Final `git diff --check` | **Passed** |
| Bash runtime/syntax execution in this Windows workspace | Not available; must be exercised in the approved Linux/VPS rehearsal |

The completed 21-test focused command covers the schema migration gate, backup script, restore-drill script, browser-QA environment isolation, and generated test-user credentials. It does not replace a real PostgreSQL dump and restore.

## Deployment safeguards completed

`scripts/deploy-vps-release.sh` and its CI/release workflow now enforce the following:

1. Accept only a full 40-character commit SHA and prove the transferred read-only release tree matches the CI-generated manifest for that exact reviewed commit, with no missing, changed, or extra files.
2. Require an independently supplied maintenance/write-freeze acknowledgement before any pending migration, baseline, or backup-dependent cutover work.
3. Keep runtime and migration-gate secrets in separate mode-0600 temporary environment files and remove them on success, failure, and rollback.
4. Check free space in Docker's actual storage root before building and prove the current rollback image is available.
5. Verify the built image carries the exact release SHA before creating a candidate.
6. Fail closed when the live container configuration cannot be reproduced completely, including security settings, resources, logging, restart policy, mounts, ports, image-owned command/entrypoint, health check, labels, and stop signal.
7. Arm the rollback trap immediately before the first cutover mutation and disarm it only after the promoted container passes readiness.
8. Require the exact pre-migration dump and adjacent manifest to pass the isolated restore drill before baseline or migration apply; remove the disposable PostgreSQL data volume afterward.
9. Remove any default local outbox-delivery execution from release verification unless it uses an explicitly isolated endpoint.

## Operational blockers before production can proceed

1. Freeze the reviewed worktree as one exact release commit and record both candidate and rollback SHAs.
2. Let CI `shellcheck` the exact committed release and rerun the source, regression, and browser gates against that SHA.
3. On the approved VPS/Linux environment, execute the hardened shell paths without printing secrets.
4. Create a real custom-format VPS PostgreSQL backup, retain its SHA-256 manifest, and confirm it is non-empty and readable.
5. Restore that exact dump into the disposable isolated PostgreSQL 16 drill environment and reconcile core-table aggregate counts plus the latest ledger migration.
6. Recheck the production ledger immediately before rehearsal; stop if it differs from the audited baseline ending at migration 039.
7. Apply migrations 040, 041, and 042 in that order on an isolated production-like staging database while writes and notification delivery are disabled.
8. Run `--require-current`, role/relational tests, count reconciliation, application startup, and live/ready health checks on staging.
9. Approve a maintenance window, write freeze, rollback owner, backup retention location, and notification/n8n isolation before any production change.

## Production-change statement

This Goal 2 hardening work made **no production database write, migration, backup, restore, container action, restart, configuration change, commit, push, merge, or deployment**. All completed verification was local and non-production. Production remains unchanged, and the release remains blocked until every operational item above has evidence and explicit authorization.
