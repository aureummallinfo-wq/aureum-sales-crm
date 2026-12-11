# CRM Goal-Based Further Implementation and Release Plan

## Decision and objective

The Follow-up, Sidebar, Reports, and Activity Report work is a tested local release candidate. The next objective is to move it to production without changing or losing live CRM data, creating duplicate tasks, exposing restricted records, or generating unwanted notifications. The repository defines the production source of truth as the VPS PostgreSQL database; Neon is permitted only for isolated preview/development environments.

This plan separates code release, database migration, data cleanup, and future features. Each phase has a measurable goal and a stop/go gate. Do not combine phases merely to deploy faster.

## Current baseline

- Automated suite: 395 tests, 392 passed, 0 failed, 3 environment-dependent skips.
- Browser QA: 30 checks passed, 0 failed, with desktop and 390×844 mobile coverage.
- Follow-up workflow: canonical task metadata, tags, next contact, history, manager remarks, and Not Interested closure are coherent.
- Reports: filters, ART%, hourly activity, agent drill-down, CSV, and coaching actions are coherent.
- Theme: Reports and Follow-ups use the shared Aureum navy, cream, and gold system.
- Deployment: no commit, push, live database migration, or production deployment has been performed for this release candidate.

## Non-negotiable release rules

1. Preserve leads, customers, notes, activity history, assignments, audits, and notification history.
2. Never delete or merge live records without a preview report, backup, and explicit approval.
3. Do not emit ring, browser, email, or automation notifications during a bulk status/data migration.
4. Do not deploy schema changes, bulk data cleanup, and a new external messaging provider in the same release window.
5. Keep all secrets outside Git. Never add `.env.local`, database URLs, tokens, or provider credentials to a commit.
6. Stop the rollout when a release gate fails. Fix, retest, and restart from the failed gate.
7. Keep a tested rollback path until the 72-hour monitoring gate is complete.
8. Never run `npm run db:migrate` or `scripts/migrate-database.js` against production. That path replays record-rewriting migrations and imports legacy snapshot data. Production migrations must use the guarded schema ledger in `scripts/apply-schema-migrations.js` through `scripts/deploy-vps-release.sh`.

## Goal 0 — Confirm the production architecture

**Outcome:** the running CRM, database driver, workspace, and migration ledger all point to the same verified production system before any write is attempted.

### Actions

1. Inspect only the names and host class of the running container configuration; never print secret values.
2. Confirm production uses `AUREUM_DATABASE_DRIVER=postgres` and a VPS PostgreSQL `DATABASE_URL`, as required by the repository runbook.
3. Confirm `AUREUM_WORKSPACE_ID` resolves to the intended production workspace.
4. Verify `/api/health/live` and `/api/health/ready` separately.
5. Confirm `crm.schema_migrations` exists and record the last applied migration.
6. If the live environment contradicts the repository and actually uses Neon, stop. Resolve the architecture and migration strategy before proceeding; the guarded production migration tool intentionally refuses Neon hosts.

### Done criteria

- Runtime, PostgreSQL host, workspace, and migration ledger agree.
- The last applied migration and pending list are known.
- No production secret is copied into chat, logs, Git, or QA files.

### Stop conditions

- Production is using an unexpected database driver or host.
- The migration ledger is absent or its baseline cannot be proven.
- The workspace cannot be resolved.
- Readiness does not pass against the expected PostgreSQL database.

### Verified status - 11 December 2026

**PASS.** The read-only production audit confirmed all Goal 0 conditions:

- public liveness is `ok` and readiness is `ready` with the database connected;
- the Hostinger VPS and `aureum-sales-crm` container are running;
- the application uses `AUREUM_DATABASE_DRIVER=postgres` and a non-Neon PostgreSQL host;
- the configured legacy workspace key resolves to exactly one active workspace;
- `crm.schema_migrations` exists with 40 applied entries;
- the last applied migration is `039_hourly_agent_activity_report.sql`;
- the exact local-candidate pending set is `040_merge_closed_lost_into_not_interested.sql`, `041_canonical_not_interested_notifications.sql`, and `042_manager_coaching_actions.sql`, in that order.

No live write, migration, restart, configuration change, or deployment was performed. Goal 1 is now the active release phase. See `docs/qa/CRM_PRODUCTION_GOAL_0_AUDIT_2026-12-11.md` for the evidence summary.

## Goal 1 — Freeze a reviewable release candidate

**Outcome:** one auditable source revision contains only the intended Follow-up, Reports, Sidebar, database-contract, test, and documentation changes.

### Actions

1. Review the full Git diff and separate unrelated historical/user changes from this release.
2. Confirm no credentials, production exports, customer files, screenshots with sensitive data, or temporary browser profiles are staged.
3. Keep the work in logical commits:
   - canonical Follow-up workflow and database persistence;
   - Follow-up screen, drawer, filters, and templates;
   - Reports, Activity Report, coaching, and theme;
   - Sidebar/mobile integration;
   - regression tests, browser harness, migration, and QA documents.
4. Record the candidate commit SHA and generate a release tag only after staging acceptance.
5. Run:

```powershell
npm run check
npm test
node scripts/qa/browser-ui-check.js
git diff --check
```

### Done criteria

- Zero failed automated or browser checks.
- No secret or customer-data files are staged.
- Every changed production file belongs to the approved scope.
- Candidate SHA and rollback SHA are recorded.

### Stop conditions

- Unexplained changes overlap with the release files.
- Tests become order-dependent or intermittent.
- A build or browser check requires production credentials.

### Verified status - 11 December 2026

**Technical gate PASS; commit freeze pending.** The full history and worktree are in the approved CRM scope, all discovered High/Medium release defects were corrected, no changed secret/customer artifact was found, `npm run check` passed, `npm test` passed 392/395 with 3 environment-dependent skips, the reconciled browser harness passed 29/29, the final deployment/backup/restore contracts passed 20/20, and `git diff --check` passed.

The current history must remain intact: the branch is 11 commits ahead of `origin/main`, but the live production ledger already contains migration 039 while `origin/main` ends at migration 038. Do not reset to `origin/main` and do not push the historical stack to `main` in stages. Goal 1 completes only after the reviewed worktree is committed on a dedicated release/review branch without deployment markers and the candidate plus rollback SHAs are recorded. See `docs/qa/CRM_GOAL_1_RELEASE_CANDIDATE_REVIEW_2026-12-11.md`.

## Goal 2 — Prove VPS PostgreSQL and environment readiness

**Outcome:** the current code starts against an isolated production-like PostgreSQL database and every pending schema change is understood, backed up, and data-safe.

### Actions

1. Restore the required environment variables from the approved secret store to the deployment environment. Do not copy them into Git.
2. Verify the PostgreSQL URL, driver, workspace ID, session configuration, notification configuration, public origin, and API origin.
3. Create a timestamped custom-format PostgreSQL dump with `scripts/backup-vps-postgres.sh` and validate it with `pg_restore --list` plus a checksum.
4. Run `scripts/verify-vps-postgres-restore.sh` against the new custom-format dump. It must restore into its isolated disposable PostgreSQL container, verify the ledger/core tables, report aggregate counts only, and clean up its exact temporary resources before the release window.
5. Run `node scripts/apply-schema-migrations.js --status` and confirm the ledger baseline, required objects, aggregate counts, and exact pending files.
6. Review and apply the verified pending set on staging in ledger order: `040_merge_closed_lost_into_not_interested.sql`, `041_canonical_not_interested_notifications.sql`, then `042_manager_coaching_actions.sql`. Re-run status first and stop if the ledger has drifted since the Goal 0 audit.
7. Run `node scripts/apply-schema-migrations.js --require-current` after the guarded apply.
8. Confirm the migration is idempotent and that existing lead/customer/follow-up counts do not change unexpectedly.
9. Confirm manager-coaching tables, indexes, foreign keys, role scope, and audit history.
10. Verify the application can start, `/api/health/live` is available without the database, and `/api/health/ready` reports the actual database state.

### Done criteria

- PostgreSQL backup is non-empty, checksum-recorded, and restorable.
- The exact expected pending set is migrations 040, 041, and 042 in ledger order, unless a fresh pre-deployment status check proves otherwise.
- Migration completes without changing operational record counts.
- All role and relational tests pass against the staging database.
- No database credential appears in logs or error responses.

### Stop conditions

- Migration status or ledger baseline is ambiguous.
- Workspace/team identifiers do not match the intended production workspace.
- Any live count changes without an approved data-migration reason.
- Application pages fail when the database is temporarily unavailable.

## Goal 3 — Deploy an isolated staging candidate

**Outcome:** the exact candidate revision runs in the same architecture as production before any live promotion.

### Actions

1. Deploy the candidate to an isolated staging host, container, or alternate VPS port.
2. Use staging secrets and an isolated PostgreSQL database populated with sanitized production-like data.
3. Confirm reverse proxy, TLS, security headers, static assets, and API routing.
4. Clear only staging caches, then verify cache-busted CSS and JavaScript are served.
5. Run health checks and the full browser harness against staging.
6. Confirm browser notifications and n8n are disabled or routed to a staging endpoint.

### Done criteria

- Login and session refresh work for every canonical CRM role.
- No browser console, CSP, CORS, or mixed-content errors.
- Static screens stay available during a simulated database outage.
- Reports and Follow-ups show the new assets rather than cached older code.

## Goal 4 — Complete role-based user acceptance testing

**Outcome:** real CRM workflows produce the same record, ownership, task, and report results across screens.

### Scenario A — Lead to customer and Follow-up

1. Create or select one staging lead with a unique phone number.
2. Assign it to an advisor.
3. Confirm the lead/customer relationship and owner/team remain aligned.
4. Add a Call task, save the outcome, and set the next date/time.
5. Confirm Recent Task, Next Pending Task, Last Activity, History, and the customer timeline agree.

### Scenario B — Message templates and task metadata

1. Test WhatsApp, SMS, Email, and Catalogue templates without sending real external messages.
2. Confirm every template contains `Sale Remarks:` and retains the selected channel.
3. Save a staging Message task and verify its task type, subtype, channel, outcome, tags, next contact, and history metadata.
4. Confirm the activity appears once in the agent Activity Report.

### Scenario C — Meetings and Not Interested

1. Test Arrange meeting and Meet client separately.
2. Verify only the approved outcomes appear.
3. Mark one test opportunity Not Interested with a detailed reason.
4. Confirm the active reminder is cancelled, history remains, Closed Lost is not exposed, and no migration notification is emitted.

### Scenario D — Filters and privacy

1. Verify Today, Yesterday, Tomorrow, custom range, and Overdue.
2. Verify Arrange meeting, Meet client, and Follow-ups overdue divisions.
3. Verify agent, status, priority, client type, city, Local, and International filters.
4. Confirm Clear Filter resets all criteria.
5. Confirm phone numbers remain masked, the information control is accessible, and Copy works.

### Scenario E — Reports and Activity Report

1. Compare report totals with the staging source records.
2. Verify ART%, activity mix, Follow-up health, next-contact queue, pipeline movement, hourly totals, and Not Interested.
3. Open an agent drill-down and compare its activities and next contact with the Follow-up screen.
4. Export CSV and confirm it uses the same filters and row scope as the screen.
5. Verify manager remarks/coaching creation and status transitions.

### Scenario F — Mobile and permissions

1. Test 390×844 and a second common phone viewport.
2. Confirm the sidebar opens above the page, locks background scrolling, closes with X/Escape, and restores focus.
3. Verify Sales Agent cannot view Reports or write manager remarks.
4. Verify Sales Manager and Project Manager remain team-scoped.
5. Verify Super Admin, HR, and restricted custom-screen access follow the approved matrix.

### Done criteria

- Every scenario is signed off by the CRM business owner and release owner.
- No duplicate reminder or customer is created.
- All screens show the same owner, status, tags, due date/time, and activity.
- Reports reconcile with the source records used in the scenarios.

## Goal 5 — Validate live data before cleanup

**Outcome:** production data is understood before any duplicate removal, reassignment, or count reconciliation.

### Actions

1. Capture read-only counts for All Leads, Customers, Unassigned, Meta leads, manual leads, duplicate-phone candidates, Not Interested, and Closed Lost.
2. Compare current counts with the previously discussed targets of 912 leads and 552 customers, but do not treat old targets as deletion authority.
3. Produce a preview list for each proposed deletion or merge containing record ID, source, phone match, owner, notes count, activity count, and Meta identity.
4. Preserve every Meta lead, every record with notes/history, and every customer-linked lead unless a separate approved rule says otherwise.
5. Review equal assignment separately from deletion so ownership changes can be audited.
6. Require explicit approval before executing cleanup.

### Done criteria

- Preview totals equal the proposed action totals.
- Duplicate matching normalizes Pakistani and international numbers safely.
- No Meta lead or history-bearing record is in a delete set.
- Cleanup and reassignment each have their own rollback record.

## Goal 6 — Prove performance, security, and observability

**Outcome:** the new screens remain stable during normal sales-floor use and failures are diagnosable.

### Actions

1. Test paginated Follow-up and report queries with production-like data volume.
2. Measure dashboard/report response time, database query time, and browser render time.
3. Confirm 30-second aggregate caching does not cross users, teams, or workspaces.
4. Recheck IDOR, role bypass, CSRF, XSS, rate limiting, request timeouts, and error redaction.
5. Verify notification outbox retries, idempotency, dead-letter behavior, and duplicate suppression.
6. Prepare monitoring for HTTP errors, database failures, slow reports, login failures, notification backlog, and n8n delivery failures.

### Done criteria

- No cross-user, cross-team, or cross-workspace data leak.
- Repeated reads remain responsive and repeated writes do not duplicate work.
- Errors include a request ID without exposing secrets.
- Operational dashboards and logs identify the failing layer.

## Goal 7 — Execute a controlled production release

**Outcome:** the tested candidate becomes live with a clear rollback path and a short interruption window.

### Recommended release order

1. Announce the maintenance window and pause CRM writes.
2. Confirm the candidate and rollback SHAs.
3. Take the final database backup.
4. Deploy the candidate code without enabling new external providers.
5. Run the approved `scripts/deploy-vps-release.sh` path, which takes/verifies a backup and invokes the guarded schema migration gate before switching containers.
6. Verify its output shows only ledger-pending, explicitly approved migrations applied through `scripts/apply-schema-migrations.js`, followed by `--require-current`.
7. Restart the application and workers.
8. Check liveness, readiness, login, and static assets.
9. Run the production smoke list.
10. Re-enable CRM access.
11. Monitor closely for two hours.

### Production smoke list

- Login and logout.
- Dashboard.
- All Leads and one lead detail.
- Customers and one customer detail.
- Follow-ups list, filters, Task drawer, History, and one controlled task save.
- Reports, hourly activity, agent drill-down, and CSV.
- Mobile sidebar open/close.
- Meta Intake read-only check.
- Notification/outbox check without generating bulk alerts.

### Immediate rollback triggers

- Login/session failure for more than one role.
- Database migration error or unexpected count change.
- Cross-user/team data exposure.
- Follow-up save creates duplicates or loses history.
- Report totals materially disagree with the source records.
- Sustained API/database error rate or unavailable core screens.
- Notification storm or repeated n8n deliveries.

Container rollback does not reverse an already applied database migration. Freeze writes before any database restoration and use the verified PostgreSQL backup only through the approved rollback procedure.

## Goal 8 — Monitor and close the release

**Outcome:** the deployment is stable enough to become the new baseline.

### Monitoring windows

| Window | Required checks |
| --- | --- |
| First 30 minutes | Login, API errors, database readiness, static assets, one read path per core screen. |
| First 2 hours | Follow-up saves, report queries, notification outbox, n8n, response time, mobile access. |
| First 24 hours | Duplicate reminders, ownership drift, report reconciliation, user feedback, slow queries. |
| 72 hours | Final error review, rollback closure, baseline tag, release notes, deferred issue list. |

### Done criteria

- No release-blocking errors during 72 hours.
- Business owner confirms Follow-ups and Reports are usable.
- Backup and rollback artifacts are retained according to policy.
- Release tag and final QA evidence are recorded.

## Goal 9 — Start the next feature cycle only after stabilization

### Priority 0 — Operational reliability

1. Fix and verify Meta Intake browser notifications, badge refresh, and duplicate suppression.
2. Complete production duplicate-phone and international-number preview reporting.
3. Add production monitoring for reminder, notification, and n8n queues.
4. Remove any remaining release-specific defects found during the 72-hour window.

### Priority 1 — Sales workflow improvements

1. Add the Today Follow-up quick action wherever advisors create the next task.
2. Bold newly assigned leads until the assigned advisor records the first activity.
3. Add a clear Reassigned event showing the previous owner and clear the highlight after new work.
4. Build real WhatsApp/SMS/email delivery only as a separate provider project with consent, delivery status, retry, cost, and audit controls.
5. Reconcile report activity with provider delivery receipts after real messaging is introduced.

### Priority 2 — Maintainability and cleanup

1. Remove overridden legacy report declarations after a dedicated regression pass.
2. Remove remaining unused Goals compatibility code only after confirming no route, link, automation, or audit dependency.
3. Consolidate remaining task/status compatibility mappings into one shared contract.
4. Add automated screenshot-diff baselines for Reports, Follow-ups, login, and mobile navigation.

## Final release definition

The release is complete only when:

- the intended source revision is committed and tagged;
- the live VPS PostgreSQL database is backed up and its guarded migration ledger is current;
- staging and production smoke tests pass;
- Follow-up and Report data reconcile across roles and screens;
- no bulk notification is triggered by migration;
- no critical issue appears during the 72-hour monitoring period;
- the rollback window is formally closed.
