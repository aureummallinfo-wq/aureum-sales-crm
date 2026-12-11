# CRM Final Local Release Readiness - 11 December 2026

## Decision

**Local implementation and code-safety gate: PASS. Production operational gate: PENDING. Production deployment: NOT AUTHORIZED.**

The Lead-to-Customer, Follow-ups, task history, Sales Activity Report, hourly report, agent drill-down, manager coaching, sidebar, shared theme, and predefined-message workflows are implemented and coherent in the local release candidate. Automated and rendered-browser gates pass with no failures. Production still requires an exact commit freeze, Linux CI validation, a real backup/restore rehearsal, staging migration rehearsal, and an approved maintenance window.

## Screen and workflow completion

| Area | Local implementation status | Evidence |
| --- | --- | --- |
| Lead to Customer relationship | Complete | Relational ownership, assignment, conversion, duplicate, Meta-intake, and tenant-scope tests pass. |
| Follow-ups registry | Complete | Server-side global sorting, pagination, final filters, phone masking/copy, canonical task names, desktop and mobile containment pass. |
| Task drawer | Complete | Recent Task appears above Next Pending Task; date/time and notes are validated; Sales Agent manager-remark writes are denied. |
| History screen | Complete | Complete history, notes/remarks, follow-up activity, reschedule history, and Add Note are present and rendered. |
| Predefined message formats | Complete as CRM activity templates | WhatsApp, SMS, Email, and Catalogue create distinct canonical channel/note metadata with `Sale Remarks:`. They do not send through an external provider. |
| Not Interested lifecycle | Complete | Closed Lost is retired from active workflows; terminal updates, reminder cancellation, audit/history preservation, and notification safety are covered. |
| Sales Activity Report | Complete locally | Filters, KPI snapshot, ART%, activity source scope, agent table, CSV, hourly activity, drill-down, and empty states pass. |
| Manager coaching | Complete locally | Create, notification, acknowledgement, status transition, team scope, audit history, and transaction atomicity pass. |
| Sidebar and CRM theme | Complete locally | Active route, badges, role visibility, desktop collapse, mobile open/close/Escape/focus, navy/gold theme tokens, and responsive layout pass. |

## Final verification evidence

| Gate | Final result |
| --- | --- |
| `npm run check` | Passed |
| Full automated suite | **395 total, 392 passed, 0 failed, 3 expected environment-dependent skips** |
| Deployment/backup/restore safety contracts | **20 passed, 0 failed** |
| Rendered browser QA | **30 passed, 0 failed** |
| Browser evidence | `output/browser-qa/2026-12-11T17-21-20-782Z/` (**29 passed, 0 failed**) |
| `git diff --check` | Passed |
| Untracked text whitespace scan | Clean |
| Changed-file secret-value pattern scan | No hits |
| Suspicious changed filenames | None |

The three skipped checks require optional/live environment conditions. They are not failures; the corresponding isolated PostgreSQL, role, workflow, and browser paths executed elsewhere in the suite.

## Database and deployment safety completed in code

- `--status` and `--require-current` are read-only, including when the migration ledger is absent.
- Migration names and SHA-256 checksums are reconciled; drift or unknown/deleted ledger entries block all modes.
- Migration write modes use a bounded advisory lock.
- Required checks include migrations 040, 041, and 042.
- Backups are constrained to an approved path, capacity-checked, written as validated partial files, atomically published, and accompanied by a SHA-256 manifest.
- The exact pre-migration dump and adjacent manifest must pass a disposable PostgreSQL 16 restore before migration can start.
- The restore manifest must name the exact supplied dump and contain its freshly computed checksum.
- Restore resources are label/run-ID guarded, network-isolated, expose no port, and remove the anonymous PostgreSQL data volume so restored CRM data is not retained.
- Deployment verifies the full release SHA/manifest, uses private environment files, checks disk and image provenance, fails closed on container-configuration mismatch, and keeps rollback armed until readiness succeeds.
- CI shell validation includes deploy, backup, and restore scripts.

## Current release state

- Branch: `crm-lead-reconciliation-remote`
- Current HEAD: `fde4c4a`
- Local branch position: 11 commits ahead of `origin/main`
- Working tree: 34 tracked files modified and 33 untracked files in the complete candidate set
- Production audit baseline: live CRM healthy on VPS PostgreSQL; migration ledger previously verified through `039_hourly_agent_activity_report.sql`
- Candidate pending migration order: `040_merge_closed_lost_into_not_interested.sql`, `041_canonical_not_interested_notifications.sql`, `042_manager_coaching_actions.sql`

The current HEAD is **not** the final release identity because the reviewed changes are not yet committed. Do not deploy or label `fde4c4a` as the candidate release.

## Required next steps, in order

1. Review the complete changed-file set and freeze it into one exact release commit on a review branch; record candidate and rollback SHAs.
2. Let Linux CI run `shellcheck`, `npm run check`, `npm test`, and the browser gate against that exact commit.
3. Pin/pre-pull the approved PostgreSQL 16 backup/restore image by immutable digest.
4. Create a real VPS PostgreSQL custom-format backup and manifest, then restore that exact dump with the isolated drill and reconcile aggregate counts/latest ledger migration.
5. Recheck the production ledger; stop if it no longer ends at the audited migration 039 baseline.
6. Rehearse migrations 040, 041, and 042 in order on an isolated production-like database with CRM writes and notification/n8n delivery disabled.
7. Require the ledger current, validate zero live Closed Lost records, reconcile Lead/Customer/Follow-up counts, and rerun role plus browser smoke tests.
8. Approve the maintenance window, write-freeze owner, notification isolation, rollback owner, and backup retention location.
9. Deploy the exact reviewed commit, verify readiness/login/role scope, then smoke-test Leads, Customers, Follow-ups, task save/history, Reports, CSV, agent drill-down, coaching, and mobile navigation.

## Remaining operational risks

- Shell runtime/syntax cannot be executed in this Windows workspace; Linux CI `shellcheck` and staging execution remain mandatory.
- Backup/restore operations do not have an external hard timeout and may extend the maintenance window.
- Mutable Node/PostgreSQL image tags must be replaced or overridden with reviewed immutable digests for the production run.
- Stopping the CRM container pauses application writes but does not itself prove that no separate direct database writer is active; n8n and any other writer must be explicitly isolated.
- Legacy inactive report/Goals compatibility code remains as later cleanup; it is not on the active UI path.

## Production-change statement

No production database write, migration, backup, restore, container change, restart, configuration change, commit, push, merge, or deployment was performed during this local readiness work. Production remains unchanged.
