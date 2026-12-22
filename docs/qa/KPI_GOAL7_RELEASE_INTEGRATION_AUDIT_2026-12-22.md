# Goal 7 - Release integration, migration and rollback audit

22 December 2026, PKT. Read-only local audit of original repository and isolated KPI candidate. Nothing staged, committed, fetched, pushed, deployed or migrated. No live database, GitHub CI run or VPS consulted. Release authorization is separate from local verification.

## Lineage and isolation

| Evidence | Result |
|---|---|
| Original active branch | `codex/followup-action-hub-20261215` |
| Original HEAD | `6b778d597119f2304c55376fda84d6b04a754876` |
| Cached local `origin/main` (not a current remote or production proof) | `19a6c8256e0b9e0d5c58354b643e68e8a85d9c82` |
| Original HEAD vs cached `origin/main` | 2 commits ahead, 32 behind |
| Baseline archive vs exact local `git archive` commit | 560 of 560 files byte-identical, zero missing/extra/mismatched files |
| Goal 6 checkpoint patch | 8 modified tracked files, 40 added files; verified against exact baseline |
| Original checkout | Substantial staged, unstaged and untracked concurrent CRM work; not a safe integration target |
| Read-only `git apply --check` against original dirty checkout | FAIL: six context conflicts |
| Candidate active migration files vs exact baseline Git objects | 52 of 52 byte-identical; no new active migrations |

All eight Goal 6 shared tracked paths overlap both original HEAD drift from the baseline and the dirty changes: `backend/crm-api-server.js`, `backend/db/neon-repository.js`, `backend/db/relational-api.js`, `frontend/app-shell.js`, `frontend/index.html`, `frontend/reports-users-runtime.js`, `package.json`, `src/tests/unit/reports/sales-activity-ui.test.js`. The read-only patch check failed on neon repository, relational API, index, reports runtime, package and sales-activity UI test. No attempt was made to apply or force the patch there.

The concurrent HR premium worktree (`scratch/hr-portal-premium-saas-20261221`) is at `14780b6` (16 behind/1 ahead of candidate base), has 12 dirty tracked files, and overlaps six committed shared KPI files (`crm-api-server.js`, neon and relational API/repository, app shell, index, reports runtime), plus four dirty shared files (server, shell, index, reports runtime). Local security-only runtime-secrets code and associated tests exist in the dirty original checkout and are not in the archived baseline or this KPI candidate. No security or HR changes from those unmerged worktrees are implicitly included or tested by the KPI patch.

**Integration decision:** preserve the original worktrees and unrelated changes in place. Integrate this KPI patch into a clean, isolated review branch from a freshly verified remote main only after release authorization. If the remote main SHA differs from the cached baseline, assess the three-way delta, resolve the precise shared entrypoints against the new baseline, and rerun all tests from the merged tree. Do not overwrite or copy the old mixed checkout into main. A separate HR/security/Working Report/inventory merge must use its own clean, reviewed delta and tests.

## Migration and activation gate

The existing migration runner discovers only numbered SQL files in `db/migrations`. The only new SQL in the KPI patch is `db/proposals/verified-sales-ledger.sql` and `db/proposals/verified-sales-targets.sql`; both are deliberately review-only and do not enable live financial values. The proposal reader and dedicated report API require independently true constructor gates, authorized Super Admin DB identity, and source/snapshot checks. The production CRM server passes neither activation switch. Operational KPI metrics may be reviewed as code-only; actual sales/target facts remain unavailable pending approved source mapping and permissions.

The stale mixed original checkout has conflicting migration names/versions relative to the candidate base: `047_working_report_task_contract.sql` vs `047_lead_bank.sql`, `049_lead_bank.sql` vs `049_hr_attendance.sql`, `050_inventory_module.sql` vs `050_hr_payroll.sql`, plus legacy `048_office_schedule_versions.sql`; it lacks the base's `051_hr_screen_access_control.sql` and `052_first_task_centre_evidence.sql`. The concurrent security QA checkpoint documents incompatible stale Lead Bank DDL against canonical multi-phone storage, historical ledger filename/byte renames and checksum drift. The candidate does not touch that history. Never renumber or alter already deployed migration files, invent accepted checksums, skip required-object checks, or apply these proposal schemas as part of a KPI code-only release.

Financial activation requires its own reviewed migration identifiers following the actual deployed immutable ledger, canonical unit identity and booking/cancellation/source/coverage policy, approved target calendar and quantity/value version, recorder/verifier authority and least-privilege role review, audited real reconciliation, exact production DB backup and isolated restore/migration drill, and deliberate constructor activation. It must not be achieved by user-controlled query/headers or by inferring sales from Closed Won, lead budgets, or unverified goals. No production schema changes or backfill approved by this audit.

## Future reviewed deployment sequence (not executed)

1. Establish actual deployed SHA/image revision and actual remote main SHA using authorized read-only checks. Verify the production migration ledger by name, checksum and required object status, and compare candidate baselines; unknowns are blockers, not permission to change schema. Preserve the existing dirty and parallel worktrees.
2. Apply/reconcile the KPI candidate only in a clean isolated review branch of the verified latest main; preserve concurrent shared modules and tests. Check the patch forward/reverse, exact changed file manifest, absence of secrets, and unchanged existing migration bytes. Maintain the disabled financial proposal gates. PR review and approved merge, without deployment markers while review is underway.
3. Require full clean CI under Ubuntu / Node 20 / pnpm 9.15.4: frozen-lockfile install, syntax checks, shellcheck for reviewed deploy/backup/restore scripts, and recursive test runner. Local Windows Node is 24.20.0; local shellcheck was unavailable and Git Bash syntax probe was blocked by OS access. Do not report Node 20, Linux, shellcheck or actual GitHub CI as passed based on local tests.
4. Rehearse from an isolated representative/staging DB with scoped credentials, no live mutation, including the actual authenticated CRM shell, date and agent filters, lead/task history, role boundaries, HR/Activity/Working reports, export, network failures, and signed-off business metric reconciliation. Verify browser layout and compare source-backed KPI totals to independent SQL. Verify deployment script and backup/rollback infrastructure. Agree production maintenance window, exact current image/source/manifest, backup/restore readiness and post-cutover smoke checks.
5. For a separately authorized code-only rollout use reviewed main push commit with `[deploy-vps]` only; NOT `[migrate-vps]`. CI deploy job is gated behind verification and production environment; default `require-current` must stop if database migrations are pending/missing/mismatched. Do not opt into migration as a workaround. Exact source archive uses trusted commit marker and checksum manifest; VPS release script verifies immutability, minimum disk, runtime/mount/network compatibility and candidate image revision. Ensure current CRM health and reviewed rollback protection.
6. Monitor candidate start/readiness, then actual authorized read-only CRM smoke in admin/manager/HR and denied sales-agent paths; compare report totals, task workflows and old report behavior. Do not enable financial fields without independent release approval. Verify deployed image/source revision and health after release; report results with exact commit and elapsed cutover.

## Rollback strategy

The reviewed existing `scripts/deploy-vps-release.sh` arms rollback before stopping the current container, renames and retains `.previous` during cutover, and restores the former container if readiness fails. It only disarms automatic rollback after candidate readiness (`/api/health/ready`) succeeds, and then removes `.previous`. Do not assume that a post-readiness functional regression can be rolled back using `.previous`. The release archive path is exact commit and requires a previously absent release directory, so a blind rerun of an old SHA is not a reliable rollback path.

Before go-live record the exact last known good commit and source/image, reviewed runtime configuration identity excluding secret values, backup readiness and explicit post-readiness fallback. If a regression occurs after health succeeds, freeze further release activity, preserve evidence, review a fresh revert release based on the latest main or separately authorized restoration of a verified prior image/config. For code-only rollback avoid restoring data or losing user changes; migration mode remains `require-current`. Revalidate health and original reports after restoration. This audit did not perform any production operations.

A future migration release has a different gate: explicit `[migrate-vps]`, protected `AUREUM_MAINTENANCE_ACKNOWLEDGEMENT` equal to `writes-paused:<exact-release-sha>`, approved write freeze, pre-cutover consistent dump, candidate migration rehearsal with exact verified backup, restore-drill, final write-paused backup and reviewed migration plan. A code rollback does not automatically revert schema/database changes. Restore only under a separately reviewed data-loss/reconciliation plan with current user-write impact assessed; never revert database automatically merely because a new UI fails.

## Gate decision

- Archived base and migration integrity: PASS (local exact commit against candidate).
- Existing mixed checkout compatibility: BLOCKED (conflicts and incompatible concurrent migration lineage).
- KPI clean-lineage source viability: isolated local candidate; actual remote/latest production lineage, final combined QA and full staging/CI remain separate gates.
- Production sales/target activation: BLOCKED by authoritative source/permission/calendar/reconciliation approval.
- Linux/actual CI and production deployment verification: NOT RUN.
- No GitHub push, merge, migration, release marker, server command or production data change performed.
