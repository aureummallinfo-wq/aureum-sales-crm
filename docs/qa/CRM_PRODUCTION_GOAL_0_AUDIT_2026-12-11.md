# CRM Production Goal 0 Read-Only Audit - 11 December 2026

## Decision

**Goal 0: PASS. Production deployment: NOT YET AUTHORIZED.**

The live CRM architecture matches the repository production runbook. The public application is live, the application container uses the VPS PostgreSQL driver, the database host is not Neon, the configured workspace resolves to one active workspace, and the schema migration ledger is present and readable.

No server configuration, database row, migration, container, secret, or deployed file was changed during this audit.

## Verified production facts

| Check | Verified result |
| --- | --- |
| Public liveness | `/api/health/live` returned `{"status":"ok"}`. |
| Database readiness | `/api/health/ready` returned `{"status":"ready","database":"connected"}`. |
| VPS state | Hostinger VPS reports Running. |
| CRM container | `aureum-sales-crm` is running. |
| Database driver | `AUREUM_DATABASE_DRIVER=postgres`. |
| Database host class | PostgreSQL and non-Neon. The database URL itself was not printed. |
| Workspace configuration | Configured. The configured legacy workspace key resolves to exactly one active `crm.workspaces` row. |
| Migration ledger | `crm.schema_migrations` exists with 40 applied entries. |
| Last applied migration | `039_hourly_agent_activity_report.sql`. |
| Local candidate migration tip | `042_manager_coaching_actions.sql`. |

## Exact pending migration set

The live ledger and local release candidate produce this ordered pending list:

1. `040_merge_closed_lost_into_not_interested.sql`
2. `041_canonical_not_interested_notifications.sql`
3. `042_manager_coaching_actions.sql`

Migration `040` rewrites current Closed Lost status/tag references while preserving history. Migration `041` changes notification configuration and explicitly creates no notification events or rings. Migration `042` adds manager-coaching tables, indexes, definitions, and user notification preferences. These files must be reviewed and rehearsed together, in order, against an isolated production-like PostgreSQL database.

## Release interpretation

Goal 0 removes the architecture uncertainty; it does not make the release ready for production. The release remains blocked until:

- the dirty worktree is reviewed and frozen as one auditable release candidate;
- a verified VPS PostgreSQL backup and restore drill exist;
- migrations `040` through `042` pass a staging rehearsal with pre/post count reconciliation;
- role-based UAT and the cross-screen smoke test pass on the exact candidate revision;
- the production maintenance window and rollback owner are confirmed.

Run the guarded migration status command again immediately before staging and production deployment because the live ledger can change after this audit.

## Safety boundary

Do not run `npm run db:migrate` or `scripts/migrate-database.js` against production. The only approved production migration path is the guarded schema ledger through `scripts/deploy-vps-release.sh` and `scripts/apply-schema-migrations.js` after backup and staging acceptance.
